import { resolveCanonicalId } from "../domain/canonicalId";
import { extractWikiLinks, normalizeWikiTitle } from "../domain/refd";
import type { ApiCacheEntry, CanonicalId } from "../domain/schema";
import { DEFAULT_API_CACHE_TTL_MS, db as defaultDb, type PriorGraphDB } from "../store/db";
import { DEFAULT_API_CONCURRENCY, runWithConcurrency } from "./concurrency";

/** デフォルトの Wikipedia 言語コード */
export const WIKIPEDIA_DEFAULT_LANG = "ja";

/** メタ・QID・要約バッチ取得の最大タイトル数（exintro=1&exlimit=max の匿名上限） */
export const WIKIPEDIA_META_BATCH_SIZE = 20;

/** 本文リビジョン取得バッチの最大タイトル数（ペイロード肥大化防止） */
export const WIKIPEDIA_REVISIONS_BATCH_SIZE = 10;

/** MediaWiki API のデフォルト同時実行数上限 */
export const WIKIPEDIA_MAX_CONCURRENCY = DEFAULT_API_CONCURRENCY;

/** GET リクエスト URL 長の安全上限（日本語 URL エンコード膨張対策） */
export const WIKIPEDIA_MAX_URL_LENGTH = 4000;

/** 429 / 503 リトライのデフォルト最大回数 */
export const WIKIPEDIA_DEFAULT_MAX_RETRIES = 2;

/** リトライ指数バックオフのデフォルト基準遅延（ms） */
export const WIKIPEDIA_DEFAULT_RETRY_BASE_DELAY_MS = 300;

/** MediaWiki API continue トークン追跡の安全上限回数 */
export const WIKIPEDIA_MAX_CONTINUATIONS = 5;

/** タイトル検索（list=search）のデフォルト件数上限 */
export const WIKIPEDIA_DEFAULT_SEARCH_LIMIT = 5;

// HTTP 200 OK の error.code で返り得る一時的な再試行可能エラー
const RETRYABLE_MEDIAWIKI_ERROR_CODES = new Set(["ratelimited", "maxlag", "readonly"]);

/** Wikipedia ページの解決ステータス */
export type WikipediaPageStatus = "ok" | "missing" | "disambiguation";

/** Wikipedia メタ情報（API キャッシュ保存対象） */
export interface WikipediaPageMeta {
  status: WikipediaPageStatus;
  requestedTitle: string;
  title: string;
  lang: string;
  pageId?: number;
  wikidataQid?: string;
  canonicalId?: CanonicalId;
  summary: string;
  sourceUrl?: string;
}

/** Wikipedia 記事リンク集合（生 wikitext ではなく抽出済みのみキャッシュ保存） */
export interface WikipediaPageLinks {
  status: WikipediaPageStatus;
  requestedTitle: string;
  title: string;
  lang: string;
  leadLinks: string[];
  bodyLinks: string[];
}

/** メタ情報とリンク集合を統合した Wikipedia ページ情報 */
export interface WikipediaPageData extends WikipediaPageMeta {
  leadLinks: string[];
  bodyLinks: string[];
}

/** Wikipedia クライアント生成オプション */
export interface WikipediaClientOptions {
  lang?: string;
  endpoint?: string;
  db?: PriorGraphDB;
  fetchFn?: typeof fetch;
  now?: () => Date;
  ttlMs?: number;
  concurrency?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  maxUrlLength?: number;
}

/** 個別メソッド呼び出しオプション */
export interface WikipediaCallOptions {
  signal?: AbortSignal;
}

/** タイトル検索呼び出しオプション */
export interface WikipediaSearchOptions extends WikipediaCallOptions {
  limit?: number;
}

/** Wikipedia クライアントの公開インターフェース */
export interface WikipediaClient {
  fetchPageMetas: (
    titles: readonly string[],
    options?: WikipediaCallOptions,
  ) => Promise<Map<string, WikipediaPageMeta>>;
  fetchPageLinks: (
    titles: readonly string[],
    options?: WikipediaCallOptions,
  ) => Promise<Map<string, WikipediaPageLinks>>;
  fetchPages: (
    titles: readonly string[],
    options?: WikipediaCallOptions,
  ) => Promise<Map<string, WikipediaPageData>>;
  searchTitles?: (query: string, options?: WikipediaSearchOptions) => Promise<string[]>;
}

// MediaWiki API（formatversion=2）の最小レスポンス型
interface MediaWikiMappingEntry {
  from?: string;
  to?: string;
}

interface MediaWikiRevisionSlot {
  content?: string;
}

interface MediaWikiRevision {
  slots?: {
    main?: MediaWikiRevisionSlot;
  };
}

interface MediaWikiApiError {
  code?: string;
  info?: string;
}

interface MediaWikiSearchItem {
  title?: string;
}

interface MediaWikiPage {
  pageid?: number;
  ns?: number;
  title?: string;
  missing?: boolean;
  invalid?: boolean;
  invalidreason?: string;
  extract?: string;
  pageprops?: Record<string, unknown>;
  revisions?: MediaWikiRevision[];
}

interface MediaWikiQueryResponse {
  error?: MediaWikiApiError;
  continue?: Record<string, string>;
  query?: {
    normalized?: MediaWikiMappingEntry[];
    redirects?: MediaWikiMappingEntry[];
    pages?: MediaWikiPage[];
    search?: MediaWikiSearchItem[];
  };
}

function isUnavailablePage(page: MediaWikiPage): boolean {
  return page.missing === true || page.invalid === true;
}

function mergeMediaWikiPage(
  existing: MediaWikiPage | undefined,
  incoming: MediaWikiPage,
): MediaWikiPage {
  if (!existing) {
    return incoming;
  }
  const mergedPageprops =
    existing.pageprops || incoming.pageprops
      ? { ...existing.pageprops, ...incoming.pageprops }
      : undefined;
  return {
    ...existing,
    ...incoming,
    pageprops: mergedPageprops,
    extract: incoming.extract ?? existing.extract,
    revisions: incoming.revisions ?? existing.revisions,
  };
}

function buildMetaCacheKey(lang: string, normalizedTitle: string): string {
  return `wikipedia:${lang}:meta:${normalizedTitle}`;
}

function buildLinksCacheKey(lang: string, normalizedTitle: string): string {
  return `wikipedia:${lang}:links:${normalizedTitle}`;
}

function normalizeSearchQuery(query: string): string {
  return query.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function buildSearchCacheKey(lang: string, normalizedQuery: string, limit: number): string {
  return `wikipedia:${lang}:search:${normalizedQuery}:${limit}`;
}

interface WikipediaSearchCachePayload {
  query: string;
  titles: string[];
}

function buildSourceUrl(lang: string, title: string): string {
  const pathTitle = normalizeWikiTitle(title);
  return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(pathTitle)}`;
}

function isDisambiguationPage(page: MediaWikiPage): boolean {
  // formatversion=2 では disambiguation が空文字 "" で返るため truthy 判定ではなくキー存在で判定する
  return page.pageprops !== undefined && Object.hasOwn(page.pageprops, "disambiguation");
}

function extractWikidataQid(page: MediaWikiPage): string | undefined {
  const raw = page.pageprops?.wikibase_item;
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  return /^Q\d+$/i.test(trimmed) ? trimmed.toUpperCase() : undefined;
}

/**
 * normalized と redirects の両方を辿り、入力タイトル -> 最終解決タイトルの関数を構築する。
 */
function createTitleResolver(query?: MediaWikiQueryResponse["query"]): (title: string) => string {
  const map = new Map<string, string>();
  const register = (entries?: MediaWikiMappingEntry[]) => {
    if (!entries) {
      return;
    }
    for (const entry of entries) {
      if (typeof entry.from !== "string" || typeof entry.to !== "string") {
        continue;
      }
      const fromKey = normalizeWikiTitle(entry.from);
      const toKey = normalizeWikiTitle(entry.to);
      if (fromKey.length > 0 && toKey.length > 0 && fromKey !== toKey) {
        map.set(fromKey, toKey);
      }
    }
  };
  register(query?.normalized);
  register(query?.redirects);

  return (rawTitle: string): string => {
    let current = normalizeWikiTitle(rawTitle);
    const visited = new Set<string>();
    while (map.has(current) && !visited.has(current)) {
      visited.add(current);
      current = map.get(current) as string;
    }
    return current;
  };
}

/**
 * タイトル群を最大件数と URL 長上限の両制約を満たすバッチへ分割する。
 */
export function splitTitleBatches(
  titles: readonly string[],
  maxCount: number,
  buildUrl: (batch: readonly string[]) => string,
  maxUrlLength: number = WIKIPEDIA_MAX_URL_LENGTH,
): string[][] {
  if (titles.length === 0) {
    return [];
  }
  const batches: string[][] = [];
  let current: string[] = [];

  for (const title of titles) {
    if (current.length === 0) {
      current.push(title);
      continue;
    }
    const candidate = [...current, title];
    if (candidate.length > maxCount || buildUrl(candidate).length > maxUrlLength) {
      batches.push(current);
      current = [title];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

function isValidCachedMeta(payload: unknown): payload is WikipediaPageMeta {
  if (typeof payload !== "object" || payload === null) {
    return false;
  }
  const record = payload as Partial<WikipediaPageMeta>;
  return (
    (record.status === "ok" || record.status === "missing" || record.status === "disambiguation") &&
    typeof record.requestedTitle === "string" &&
    typeof record.title === "string" &&
    typeof record.lang === "string" &&
    typeof record.summary === "string"
  );
}

function isValidCachedLinks(payload: unknown): payload is WikipediaPageLinks {
  if (typeof payload !== "object" || payload === null) {
    return false;
  }
  const record = payload as Partial<WikipediaPageLinks>;
  return (
    (record.status === "ok" || record.status === "missing" || record.status === "disambiguation") &&
    typeof record.requestedTitle === "string" &&
    typeof record.title === "string" &&
    typeof record.lang === "string" &&
    Array.isArray(record.leadLinks) &&
    Array.isArray(record.bodyLinks)
  );
}

function isValidCachedSearch(payload: unknown): payload is WikipediaSearchCachePayload {
  if (typeof payload !== "object" || payload === null) {
    return false;
  }
  const record = payload as Partial<WikipediaSearchCachePayload>;
  return (
    typeof record.query === "string" &&
    Array.isArray(record.titles) &&
    record.titles.every((item) => typeof item === "string")
  );
}

function createAbortError(): Error {
  if (typeof DOMException === "function") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

function parseRetryAfterMs(headerValue: string | null, nowMs: number): number | null {
  if (!headerValue) {
    return null;
  }
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const parsedDateMs = Date.parse(headerValue);
  if (!Number.isNaN(parsedDateMs)) {
    return Math.max(0, parsedDateMs - nowMs);
  }
  return null;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(createAbortError());
    };

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function groupInputTitles(titles: readonly string[]): {
  normalizedToInputs: Map<string, string[]>;
  uniqueNormalizedTitles: string[];
} {
  const normalizedToInputs = new Map<string, string[]>();
  const uniqueNormalizedTitles: string[] = [];

  for (const rawInput of titles) {
    const normalized = normalizeWikiTitle(rawInput);
    if (normalized.length === 0) {
      continue;
    }
    const existing = normalizedToInputs.get(normalized);
    if (existing) {
      existing.push(rawInput);
    } else {
      normalizedToInputs.set(normalized, [rawInput]);
      uniqueNormalizedTitles.push(normalized);
    }
  }

  return { normalizedToInputs, uniqueNormalizedTitles };
}

function buildCacheEntry(
  key: string,
  payload: WikipediaPageMeta | WikipediaPageLinks | WikipediaSearchCachePayload,
  nowDate: Date,
  ttlMs: number,
): ApiCacheEntry {
  return {
    key,
    provider: "wikipedia",
    payload,
    fetchedAt: nowDate.toISOString(),
    expiresAt: new Date(nowDate.getTime() + ttlMs).toISOString(),
  };
}

/**
 * `origin=*` 付き Wikipedia MediaWiki API クライアントを生成する。
 * IndexedDB `apiCache`（TTL 14日既定）・バッチ分割・同時実行数 3 制限・曖昧さ回避除外を備える。
 */
export function createWikipediaClient(options: WikipediaClientOptions = {}): WikipediaClient {
  const lang = (options.lang ?? WIKIPEDIA_DEFAULT_LANG).trim().toLowerCase();
  const endpoint = options.endpoint ?? `https://${lang}.wikipedia.org/w/api.php`;
  const targetDb = options.db ?? defaultDb;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const nowFn = options.now ?? (() => new Date());
  const ttlMs = options.ttlMs ?? DEFAULT_API_CACHE_TTL_MS;
  const concurrency = options.concurrency ?? WIKIPEDIA_MAX_CONCURRENCY;
  const maxRetries = options.maxRetries ?? WIKIPEDIA_DEFAULT_MAX_RETRIES;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? WIKIPEDIA_DEFAULT_RETRY_BASE_DELAY_MS;
  const maxUrlLength = options.maxUrlLength ?? WIKIPEDIA_MAX_URL_LENGTH;

  function buildMetaUrl(batch: readonly string[]): string {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      formatversion: "2",
      origin: "*",
      prop: "extracts|pageprops",
      exintro: "1",
      exlimit: "max",
      explaintext: "1",
      ppprop: "wikibase_item|disambiguation",
      redirects: "1",
      titles: batch.join("|"),
    });
    return `${endpoint}?${params.toString()}`;
  }

  function buildRevisionsUrl(batch: readonly string[]): string {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      formatversion: "2",
      origin: "*",
      prop: "revisions|pageprops",
      ppprop: "disambiguation",
      rvprop: "content",
      rvslots: "main",
      redirects: "1",
      titles: batch.join("|"),
    });
    return `${endpoint}?${params.toString()}`;
  }

  function buildSearchUrl(query: string, limit: number): string {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      formatversion: "2",
      origin: "*",
      list: "search",
      srnamespace: "0",
      srlimit: String(limit),
      srsearch: query,
    });
    return `${endpoint}?${params.toString()}`;
  }

  async function fetchJsonWithRetry(
    url: string,
    signal?: AbortSignal,
  ): Promise<MediaWikiQueryResponse> {
    if (signal?.aborted) {
      throw createAbortError();
    }

    let attempt = 0;
    while (true) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      const response = await fetchFn(url, { method: "GET", signal });
      if (response.ok) {
        const json = (await response.json()) as MediaWikiQueryResponse;
        if (!json.error) {
          return json;
        }
        const errorCode = typeof json.error.code === "string" ? json.error.code : "unknown";
        const errorInfo = typeof json.error.info === "string" ? json.error.info : "";
        const retryableApiError = RETRYABLE_MEDIAWIKI_ERROR_CODES.has(errorCode);
        if (!retryableApiError || attempt >= maxRetries) {
          const detail = errorInfo ? `: ${errorInfo}` : "";
          throw new Error(`Wikipedia MediaWiki API エラー (${errorCode})${detail}`);
        }
        const retryAfterMs = parseRetryAfterMs(
          response.headers.get("retry-after"),
          nowFn().getTime(),
        );
        const delayMs = retryAfterMs ?? retryBaseDelayMs * 2 ** attempt;
        attempt += 1;
        await sleepWithAbort(delayMs, signal);
        continue;
      }

      const retryable = response.status === 429 || response.status === 503;
      if (!retryable || attempt >= maxRetries) {
        throw new Error(`Wikipedia MediaWiki API エラー: HTTP ${response.status}`);
      }

      const retryAfterMs = parseRetryAfterMs(
        response.headers.get("retry-after"),
        nowFn().getTime(),
      );
      const delayMs = retryAfterMs ?? retryBaseDelayMs * 2 ** attempt;
      attempt += 1;
      await sleepWithAbort(delayMs, signal);
    }
  }

  async function fetchQueryWithContinue(
    baseUrl: string,
    signal?: AbortSignal,
  ): Promise<MediaWikiQueryResponse> {
    const normalized: MediaWikiMappingEntry[] = [];
    const redirects: MediaWikiMappingEntry[] = [];
    const mergedPages = new Map<string, MediaWikiPage>();

    let nextUrl = baseUrl;
    let prevContinueKey: string | null = null;
    let lastContinue: Record<string, string> | undefined;

    for (let step = 0; step <= WIKIPEDIA_MAX_CONTINUATIONS; step += 1) {
      const json = await fetchJsonWithRetry(nextUrl, signal);
      if (json.query?.normalized) {
        normalized.push(...json.query.normalized);
      }
      if (json.query?.redirects) {
        redirects.push(...json.query.redirects);
      }
      for (const page of json.query?.pages ?? []) {
        if (typeof page.title !== "string") {
          continue;
        }
        const key = normalizeWikiTitle(page.title);
        mergedPages.set(key, mergeMediaWikiPage(mergedPages.get(key), page));
      }

      lastContinue = json.continue;
      if (!lastContinue || Object.keys(lastContinue).length === 0) {
        break;
      }
      const continueKey = JSON.stringify(
        Object.entries(lastContinue).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      );
      if (continueKey === prevContinueKey || step === WIKIPEDIA_MAX_CONTINUATIONS) {
        break;
      }
      prevContinueKey = continueKey;

      const continuedUrl = new URL(baseUrl);
      for (const [paramKey, paramValue] of Object.entries(lastContinue)) {
        continuedUrl.searchParams.set(paramKey, paramValue);
      }
      nextUrl = continuedUrl.toString();
    }

    return {
      continue: lastContinue,
      query: {
        normalized,
        redirects,
        pages: [...mergedPages.values()],
      },
    };
  }

  async function readCacheMap<T>(
    keys: readonly string[],
    validator: (payload: unknown) => payload is T,
    nowIso: string,
  ): Promise<Map<string, T>> {
    const entries = await targetDb.apiCache.bulkGet([...keys]);
    const hits = new Map<string, T>();

    for (let i = 0; i < keys.length; i += 1) {
      const entry = entries[i];
      if (!entry || entry.provider !== "wikipedia") {
        continue;
      }
      // purgeExpiredApiCache の契約と揃え、expiresAt < nowIso のみ期限切れ扱い
      if (entry.expiresAt < nowIso) {
        continue;
      }
      if (!validator(entry.payload)) {
        continue;
      }
      hits.set(keys[i], entry.payload);
    }

    return hits;
  }

  async function fetchPageMetas(
    titles: readonly string[],
    callOptions: WikipediaCallOptions = {},
  ): Promise<Map<string, WikipediaPageMeta>> {
    const { normalizedToInputs, uniqueNormalizedTitles } = groupInputTitles(titles);
    const result = new Map<string, WikipediaPageMeta>();
    if (uniqueNormalizedTitles.length === 0) {
      return result;
    }

    const nowDate = nowFn();
    const nowIso = nowDate.toISOString();
    const cacheKeys = uniqueNormalizedTitles.map((title) => buildMetaCacheKey(lang, title));
    const cacheHits = await readCacheMap(cacheKeys, isValidCachedMeta, nowIso);

    const resolvedByNormalized = new Map<string, WikipediaPageMeta>();
    const misses: string[] = [];

    for (const normalizedTitle of uniqueNormalizedTitles) {
      const hit = cacheHits.get(buildMetaCacheKey(lang, normalizedTitle));
      if (hit) {
        resolvedByNormalized.set(normalizedTitle, hit);
      } else {
        misses.push(normalizedTitle);
      }
    }

    if (misses.length > 0) {
      const batches = splitTitleBatches(
        misses,
        WIKIPEDIA_META_BATCH_SIZE,
        buildMetaUrl,
        maxUrlLength,
      );
      const cacheEntriesToWrite: ApiCacheEntry[] = [];

      const batchResults = await runWithConcurrency(batches, concurrency, async (batch) => {
        const json = await fetchQueryWithContinue(buildMetaUrl(batch), callOptions.signal);
        return { batch, json };
      });

      const writeDate = nowFn();
      for (const { batch, json } of batchResults) {
        const resolveTitle = createTitleResolver(json.query);
        const pageByNormalizedTitle = new Map<string, MediaWikiPage>();
        for (const page of json.query?.pages ?? []) {
          if (typeof page.title === "string") {
            pageByNormalizedTitle.set(normalizeWikiTitle(page.title), page);
          }
        }

        for (const requestedTitle of batch) {
          const finalTitle = resolveTitle(requestedTitle);
          const page = pageByNormalizedTitle.get(finalTitle);

          let meta: WikipediaPageMeta;
          if (!page || isUnavailablePage(page)) {
            meta = {
              status: "missing",
              requestedTitle,
              title: page?.title ?? finalTitle,
              lang,
              summary: "",
            };
          } else if (isDisambiguationPage(page)) {
            meta = {
              status: "disambiguation",
              requestedTitle,
              title: page.title ?? finalTitle,
              lang,
              pageId: page.pageid,
              wikidataQid: extractWikidataQid(page),
              summary: "",
            };
          } else {
            const pageTitle = page.title ?? finalTitle;
            const wikidataQid = extractWikidataQid(page);
            const canonicalId = resolveCanonicalId({
              wikidataQid,
              wikipedia: { lang, title: pageTitle },
              label: pageTitle,
            });
            meta = {
              status: "ok",
              requestedTitle,
              title: pageTitle,
              lang,
              pageId: page.pageid,
              wikidataQid,
              canonicalId,
              summary: typeof page.extract === "string" ? page.extract.trim() : "",
              sourceUrl: buildSourceUrl(lang, pageTitle),
            };
          }

          resolvedByNormalized.set(requestedTitle, meta);
          cacheEntriesToWrite.push(
            buildCacheEntry(buildMetaCacheKey(lang, requestedTitle), meta, writeDate, ttlMs),
          );
          if (finalTitle !== requestedTitle) {
            const canonicalMeta: WikipediaPageMeta = {
              ...meta,
              requestedTitle: finalTitle,
            };
            cacheEntriesToWrite.push(
              buildCacheEntry(buildMetaCacheKey(lang, finalTitle), canonicalMeta, writeDate, ttlMs),
            );
          }
        }
      }

      if (cacheEntriesToWrite.length > 0) {
        await targetDb.apiCache.bulkPut(cacheEntriesToWrite);
      }
    }

    for (const [normalizedTitle, rawInputs] of normalizedToInputs.entries()) {
      const meta = resolvedByNormalized.get(normalizedTitle);
      if (!meta) {
        continue;
      }
      for (const rawInput of rawInputs) {
        result.set(rawInput, meta);
      }
    }

    return result;
  }

  async function fetchPageLinks(
    titles: readonly string[],
    callOptions: WikipediaCallOptions = {},
  ): Promise<Map<string, WikipediaPageLinks>> {
    const { normalizedToInputs, uniqueNormalizedTitles } = groupInputTitles(titles);
    const result = new Map<string, WikipediaPageLinks>();
    if (uniqueNormalizedTitles.length === 0) {
      return result;
    }

    const nowDate = nowFn();
    const nowIso = nowDate.toISOString();
    const cacheKeys = uniqueNormalizedTitles.map((title) => buildLinksCacheKey(lang, title));
    const cacheHits = await readCacheMap(cacheKeys, isValidCachedLinks, nowIso);

    const resolvedByNormalized = new Map<string, WikipediaPageLinks>();
    const misses: string[] = [];

    for (const normalizedTitle of uniqueNormalizedTitles) {
      const hit = cacheHits.get(buildLinksCacheKey(lang, normalizedTitle));
      if (hit) {
        resolvedByNormalized.set(normalizedTitle, hit);
      } else {
        misses.push(normalizedTitle);
      }
    }

    if (misses.length > 0) {
      const batches = splitTitleBatches(
        misses,
        WIKIPEDIA_REVISIONS_BATCH_SIZE,
        buildRevisionsUrl,
        maxUrlLength,
      );
      const cacheEntriesToWrite: ApiCacheEntry[] = [];

      const batchResults = await runWithConcurrency(batches, concurrency, async (batch) => {
        const json = await fetchQueryWithContinue(buildRevisionsUrl(batch), callOptions.signal);
        return { batch, json };
      });

      const writeDate = nowFn();
      for (const { batch, json } of batchResults) {
        const resolveTitle = createTitleResolver(json.query);
        const pageByNormalizedTitle = new Map<string, MediaWikiPage>();
        for (const page of json.query?.pages ?? []) {
          if (typeof page.title === "string") {
            pageByNormalizedTitle.set(normalizeWikiTitle(page.title), page);
          }
        }

        for (const requestedTitle of batch) {
          const finalTitle = resolveTitle(requestedTitle);
          const page = pageByNormalizedTitle.get(finalTitle);

          let links: WikipediaPageLinks;
          if (!page || isUnavailablePage(page)) {
            links = {
              status: "missing",
              requestedTitle,
              title: page?.title ?? finalTitle,
              lang,
              leadLinks: [],
              bodyLinks: [],
            };
          } else if (isDisambiguationPage(page)) {
            links = {
              status: "disambiguation",
              requestedTitle,
              title: page.title ?? finalTitle,
              lang,
              leadLinks: [],
              bodyLinks: [],
            };
          } else {
            // continue 打ち切り等で revisions が欠落しているページを空リンクの ok としてキャッシュしない
            if (!Array.isArray(page.revisions)) {
              continue;
            }
            const pageTitle = page.title ?? finalTitle;
            const wikitext = page.revisions[0]?.slots?.main?.content ?? "";
            // 生 wikitext はキャッシュせず、抽出済みリード/本文リンクのみ保存する
            const extracted = extractWikiLinks(wikitext, {
              selfTitle: pageTitle,
              aliasTitles: [requestedTitle, finalTitle],
            });
            links = {
              status: "ok",
              requestedTitle,
              title: pageTitle,
              lang,
              leadLinks: extracted.leadLinks,
              bodyLinks: extracted.bodyLinks,
            };
          }

          resolvedByNormalized.set(requestedTitle, links);
          cacheEntriesToWrite.push(
            buildCacheEntry(buildLinksCacheKey(lang, requestedTitle), links, writeDate, ttlMs),
          );
          if (finalTitle !== requestedTitle) {
            const canonicalLinks: WikipediaPageLinks = {
              ...links,
              requestedTitle: finalTitle,
            };
            cacheEntriesToWrite.push(
              buildCacheEntry(
                buildLinksCacheKey(lang, finalTitle),
                canonicalLinks,
                writeDate,
                ttlMs,
              ),
            );
          }
        }
      }

      if (cacheEntriesToWrite.length > 0) {
        await targetDb.apiCache.bulkPut(cacheEntriesToWrite);
      }
    }

    for (const [normalizedTitle, rawInputs] of normalizedToInputs.entries()) {
      const links = resolvedByNormalized.get(normalizedTitle);
      if (!links) {
        continue;
      }
      for (const rawInput of rawInputs) {
        result.set(rawInput, links);
      }
    }

    return result;
  }

  async function fetchPages(
    titles: readonly string[],
    callOptions: WikipediaCallOptions = {},
  ): Promise<Map<string, WikipediaPageData>> {
    const metas = await fetchPageMetas(titles, callOptions);
    const okTitles: string[] = [];
    for (const [rawInput, meta] of metas.entries()) {
      if (meta.status === "ok") {
        okTitles.push(rawInput);
      }
    }

    const linksMap =
      okTitles.length > 0
        ? await fetchPageLinks(okTitles, callOptions)
        : new Map<string, WikipediaPageLinks>();

    const merged = new Map<string, WikipediaPageData>();
    for (const [rawInput, meta] of metas.entries()) {
      const links = linksMap.get(rawInput);
      merged.set(rawInput, {
        ...meta,
        leadLinks: links?.leadLinks ?? [],
        bodyLinks: links?.bodyLinks ?? [],
      });
    }
    return merged;
  }

  async function searchTitles(
    query: string,
    callOptions: WikipediaSearchOptions = {},
  ): Promise<string[]> {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      return [];
    }
    const rawLimit = callOptions.limit ?? WIKIPEDIA_DEFAULT_SEARCH_LIMIT;
    const limit = Math.max(1, Math.min(20, Math.floor(rawLimit)));
    const normalizedQuery = normalizeSearchQuery(trimmed);
    const cacheKey = buildSearchCacheKey(lang, normalizedQuery, limit);
    const nowDate = nowFn();
    const cacheHits = await readCacheMap([cacheKey], isValidCachedSearch, nowDate.toISOString());
    const hit = cacheHits.get(cacheKey);
    if (hit) {
      return [...hit.titles];
    }

    const json = await fetchJsonWithRetry(buildSearchUrl(trimmed, limit), callOptions.signal);
    const titles: string[] = [];
    const seen = new Set<string>();
    for (const item of json.query?.search ?? []) {
      if (typeof item.title !== "string") {
        continue;
      }
      const candidate = item.title.trim();
      const key = normalizeWikiTitle(candidate);
      if (candidate.length === 0 || key.length === 0 || seen.has(key)) {
        continue;
      }
      seen.add(key);
      titles.push(candidate);
    }

    const entry = buildCacheEntry(cacheKey, { query: normalizedQuery, titles }, nowFn(), ttlMs);
    await targetDb.apiCache.put(entry);
    return titles;
  }

  return {
    fetchPageMetas,
    fetchPageLinks,
    fetchPages,
    searchTitles,
  };
}
