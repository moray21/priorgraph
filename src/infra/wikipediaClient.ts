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

interface MediaWikiPage {
  pageid?: number;
  ns?: number;
  title?: string;
  missing?: boolean;
  extract?: string;
  pageprops?: Record<string, unknown>;
  revisions?: MediaWikiRevision[];
}

interface MediaWikiQueryResponse {
  query?: {
    normalized?: MediaWikiMappingEntry[];
    redirects?: MediaWikiMappingEntry[];
    pages?: MediaWikiPage[];
  };
}

function buildMetaCacheKey(lang: string, normalizedTitle: string): string {
  return `wikipedia:${lang}:meta:${normalizedTitle}`;
}

function buildLinksCacheKey(lang: string, normalizedTitle: string): string {
  return `wikipedia:${lang}:links:${normalizedTitle}`;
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
  payload: WikipediaPageMeta | WikipediaPageLinks,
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
        return (await response.json()) as MediaWikiQueryResponse;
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
        const json = await fetchJsonWithRetry(buildMetaUrl(batch), callOptions.signal);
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
          if (!page || page.missing === true) {
            meta = {
              status: "missing",
              requestedTitle,
              title: finalTitle,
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
        const json = await fetchJsonWithRetry(buildRevisionsUrl(batch), callOptions.signal);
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
          if (!page || page.missing === true) {
            links = {
              status: "missing",
              requestedTitle,
              title: finalTitle,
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
            const pageTitle = page.title ?? finalTitle;
            const wikitext = page.revisions?.[0]?.slots?.main?.content ?? "";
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

  return {
    fetchPageMetas,
    fetchPageLinks,
    fetchPages,
  };
}
