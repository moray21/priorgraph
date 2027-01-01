import { normalizeArxivId } from "../domain/identifier";
import {
  buildCitationGraph,
  extractShortOpenAlexWorkId,
  normalizeDoi,
  normalizeOpenAlexWork,
  OPENALEX_DEFAULT_MAX_REFERENCED_FETCH,
  OPENALEX_SELECT_FIELDS,
  type BuildCitationGraphOptions,
  type CitationGraphResult,
  type OpenAlexRawWork,
  type OpenAlexWorkSummary,
} from "../domain/openalex";
import type { ApiCacheEntry } from "../domain/schema";
import { DEFAULT_API_CACHE_TTL_MS, db as defaultDb, type PriorGraphDB } from "../store/db";
import { DEFAULT_API_CONCURRENCY, runWithConcurrency } from "./concurrency";

/** OpenAlex REST API ベース URL */
export const OPENALEX_API_BASE_URL = "https://api.openalex.org";

/** OpenAlex フィルタ OR 結合の上限件数 */
export const OPENALEX_BATCH_SIZE = 100;

/** OpenAlex クライアントのデフォルト同時実行数上限 */
export const OPENALEX_MAX_CONCURRENCY = DEFAULT_API_CONCURRENCY;

/** GET リクエスト URL 長の安全上限（公式 8190 bytes 未満に余裕を持たせる） */
export const OPENALEX_MAX_URL_LENGTH = 4000;

/** 秒間制限 429 / 503 リトライのデフォルト最大回数 */
export const OPENALEX_DEFAULT_MAX_RETRIES = 2;

/** リトライ指数バックオフのデフォルト基準遅延（ms） */
export const OPENALEX_DEFAULT_RETRY_BASE_DELAY_MS = 300;

// 秒間制限超過と判定する OpenAlex 429 reason
const RETRYABLE_RATE_LIMIT_REASONS = new Set([
  "requests_per_second",
  "broad_boolean_query",
  "wide_or_filter",
  "semantic_search",
]);

/** OpenAlex API エラー分類コード */
export type OpenAlexApiErrorCode =
  | "requests_per_second"
  | "broad_boolean_query"
  | "wide_or_filter"
  | "semantic_search"
  | "daily_budget"
  | "new_account_pace"
  | "plan_upgrade_required"
  | "key_not_activated"
  | "unauthorized"
  | "bad_request"
  | "not_found"
  | "http_error";

/** OpenAlex API レスポンスヘッダーから抽出した利用予算情報 */
export interface OpenAlexRateLimitInfo {
  dailyBudgetUsd?: number;
  dailyRemainingUsd?: number;
  costUsd?: number;
  prepaidRemainingUsd?: number;
  /** 次回リセットまでの秒数（2026-12-16 以降は UTC 0時固定ではなくアカウント/IP 固有） */
  resetInSeconds?: number;
}

/** OpenAlex API キーの送信方式（デフォルトは URL 非露出の header） */
export type OpenAlexAuthMode = "header" | "query";

/** 種別判定可能な OpenAlex API エラー */
export class OpenAlexApiError extends Error {
  readonly status: number;
  readonly code: OpenAlexApiErrorCode;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;
  readonly rateLimit?: OpenAlexRateLimitInfo;

  constructor(params: {
    message: string;
    status: number;
    code: OpenAlexApiErrorCode;
    retryable: boolean;
    retryAfterSeconds?: number;
    rateLimit?: OpenAlexRateLimitInfo;
  }) {
    super(params.message);
    this.name = "OpenAlexApiError";
    this.status = params.status;
    this.code = params.code;
    this.retryable = params.retryable;
    this.retryAfterSeconds = params.retryAfterSeconds;
    this.rateLimit = params.rateLimit;
  }
}

/** OpenAlex クライアント生成オプション */
export interface OpenAlexClientOptions {
  baseUrl?: string;
  /** 任意のユーザー提供 OpenAlex API キー（未設定時はキーなしでリクエスト） */
  apiKey?: string;
  /** API キー送信方式（既定: "header" = Authorization: Bearer、CORS 非対応時は "query"） */
  authMode?: OpenAlexAuthMode;
  db?: PriorGraphDB;
  fetchFn?: typeof fetch;
  now?: () => Date;
  ttlMs?: number;
  concurrency?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  maxUrlLength?: number;
  onRateLimitInfo?: (info: OpenAlexRateLimitInfo) => void;
}

/** 個別メソッド呼び出しオプション */
export interface OpenAlexCallOptions {
  signal?: AbortSignal;
}

/** 引用論文グラフ構築メソッド呼び出しオプション */
export interface BuildCitationGraphCallOptions
  extends OpenAlexCallOptions, BuildCitationGraphOptions {
  maxReferencedFetch?: number;
}

/** OpenAlex クライアントの公開インターフェース */
export interface OpenAlexClient {
  fetchWorkById: (
    rawId: string,
    options?: OpenAlexCallOptions,
  ) => Promise<OpenAlexWorkSummary | null>;
  fetchWorkByDoi: (
    rawDoi: string,
    options?: OpenAlexCallOptions,
  ) => Promise<OpenAlexWorkSummary | null>;
  fetchWorkByArxivId: (
    rawArxivId: string,
    options?: OpenAlexCallOptions,
  ) => Promise<OpenAlexWorkSummary | null>;
  fetchWorksByIds: (
    rawIds: readonly string[],
    options?: OpenAlexCallOptions,
  ) => Promise<Map<string, OpenAlexWorkSummary | null>>;
  buildCitationGraphFromDoi: (
    rawDoi: string,
    options?: BuildCitationGraphCallOptions,
  ) => Promise<CitationGraphResult | null>;
  buildCitationGraphFromArxivId: (
    rawArxivId: string,
    options?: BuildCitationGraphCallOptions,
  ) => Promise<CitationGraphResult | null>;
  buildCitationGraphFromWorkId: (
    rawWorkId: string,
    options?: BuildCitationGraphCallOptions,
  ) => Promise<CitationGraphResult | null>;
}

// IndexedDB apiCache 保存用の軽量ペイロード型
type CachedWorkPayload =
  | { status: "ok"; work: OpenAlexWorkSummary }
  | { status: "missing"; requestedId: string };

type CachedDoiPayload =
  | { status: "ok"; workId: string }
  | { status: "missing"; requestedId: string };

interface OpenAlexListResponse {
  results?: OpenAlexRawWork[];
}

interface OpenAlexErrorBody {
  error?: string;
  reason?: string;
  message?: string;
}

function buildWorkCacheKey(workId: string): string {
  return `openalex:work:${workId}`;
}

function buildDoiCacheKey(normalizedDoi: string): string {
  return `openalex:doi:${normalizedDoi}`;
}

function buildArxivCacheKey(normalizedArxivId: string): string {
  return `openalex:arxiv:${normalizedArxivId}`;
}

function isValidCachedWork(payload: unknown): payload is CachedWorkPayload {
  if (typeof payload !== "object" || payload === null) {
    return false;
  }
  const record = payload as Partial<CachedWorkPayload>;
  if (record.status === "missing") {
    return typeof record.requestedId === "string";
  }
  if (record.status === "ok" && typeof record.work === "object" && record.work !== null) {
    const work = record.work as Partial<OpenAlexWorkSummary>;
    return (
      typeof work.id === "string" &&
      typeof work.workId === "string" &&
      typeof work.title === "string" &&
      typeof work.abstract === "string" &&
      Array.isArray(work.referencedWorkIds) &&
      Array.isArray(work.topics) &&
      Array.isArray(work.keywords)
    );
  }
  return false;
}

function isValidCachedDoi(payload: unknown): payload is CachedDoiPayload {
  if (typeof payload !== "object" || payload === null) {
    return false;
  }
  const record = payload as Partial<CachedDoiPayload>;
  if (record.status === "missing") {
    return typeof record.requestedId === "string";
  }
  if (record.status === "ok") {
    return typeof record.workId === "string" && /^W\d+$/.test(record.workId);
  }
  return false;
}

function createAbortError(): Error {
  if (typeof DOMException === "function") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

function parseFiniteNumberHeader(headers: Headers, name: string): number | undefined {
  const raw = headers.get(name);
  if (raw === null || raw.trim().length === 0) {
    return undefined;
  }
  const num = Number(raw.trim());
  return Number.isFinite(num) ? num : undefined;
}

function parseRateLimitHeaders(headers: Headers): OpenAlexRateLimitInfo | undefined {
  const info: OpenAlexRateLimitInfo = {
    dailyBudgetUsd: parseFiniteNumberHeader(headers, "x-ratelimit-limit-usd"),
    dailyRemainingUsd: parseFiniteNumberHeader(headers, "x-ratelimit-remaining-usd"),
    costUsd: parseFiniteNumberHeader(headers, "x-ratelimit-cost-usd"),
    prepaidRemainingUsd: parseFiniteNumberHeader(headers, "x-ratelimit-prepaid-remaining-usd"),
    resetInSeconds: parseFiniteNumberHeader(headers, "x-ratelimit-reset"),
  };

  if (
    info.dailyBudgetUsd === undefined &&
    info.dailyRemainingUsd === undefined &&
    info.costUsd === undefined &&
    info.prepaidRemainingUsd === undefined &&
    info.resetInSeconds === undefined
  ) {
    return undefined;
  }
  return info;
}

function parseRetryAfterSeconds(headerValue: string | null, nowMs: number): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds;
  }
  const parsedDateMs = Date.parse(headerValue);
  if (!Number.isNaN(parsedDateMs)) {
    return Math.max(0, Math.ceil((parsedDateMs - nowMs) / 1000));
  }
  return undefined;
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

async function readErrorBody(response: Response): Promise<OpenAlexErrorBody> {
  try {
    const parsed = (await response.json()) as unknown;
    if (typeof parsed === "object" && parsed !== null) {
      const record = parsed as Record<string, unknown>;
      return {
        error: typeof record.error === "string" ? record.error : undefined,
        reason: typeof record.reason === "string" ? record.reason : undefined,
        message: typeof record.message === "string" ? record.message : undefined,
      };
    }
  } catch {
    // 非 JSON 応答はステータスコードのみで分類する
  }
  return {};
}

function classifyOpenAlexError(
  status: number,
  body: OpenAlexErrorBody,
  retryAfterSeconds: number | undefined,
  rateLimit: OpenAlexRateLimitInfo | undefined,
): OpenAlexApiError {
  const combinedText = [body.error, body.reason, body.message].filter(Boolean).join(" ");
  const detailSuffix = body.message ? `: ${body.message}` : body.error ? `: ${body.error}` : "";

  if (status === 429) {
    if (/plan upgrade required/i.test(combinedText)) {
      return new OpenAlexApiError({
        message: `OpenAlex API エラー (plan_upgrade_required)${detailSuffix}`,
        status,
        code: "plan_upgrade_required",
        retryable: false,
        retryAfterSeconds,
        rateLimit,
      });
    }
    if (
      body.reason === "daily_budget" ||
      /insufficient budget|daily budget|shared day/i.test(combinedText)
    ) {
      return new OpenAlexApiError({
        message: `OpenAlex API 日次予算枯渇 (daily_budget)${detailSuffix}`,
        status,
        code: "daily_budget",
        retryable: false,
        retryAfterSeconds,
        rateLimit,
      });
    }
    if (/first \$1|new account|every 5 minutes/i.test(combinedText)) {
      return new OpenAlexApiError({
        message: `OpenAlex API 新規アカウント初回ペース制限 (new_account_pace)${detailSuffix}`,
        status,
        code: "new_account_pace",
        retryable: false,
        retryAfterSeconds,
        rateLimit,
      });
    }
    if (body.reason && RETRYABLE_RATE_LIMIT_REASONS.has(body.reason)) {
      return new OpenAlexApiError({
        message: `OpenAlex API レート制限 (${body.reason})${detailSuffix}`,
        status,
        code: body.reason as OpenAlexApiErrorCode,
        retryable: true,
        retryAfterSeconds,
        rateLimit,
      });
    }
    // reason 未指定で長時間の Retry-After が来た場合は日次制限扱いで待機を避ける
    if (retryAfterSeconds !== undefined && retryAfterSeconds > 10) {
      return new OpenAlexApiError({
        message: `OpenAlex API レート制限 (daily_budget)${detailSuffix}`,
        status,
        code: "daily_budget",
        retryable: false,
        retryAfterSeconds,
        rateLimit,
      });
    }
    return new OpenAlexApiError({
      message: `OpenAlex API レート制限 (requests_per_second)${detailSuffix}`,
      status,
      code: "requests_per_second",
      retryable: true,
      retryAfterSeconds,
      rateLimit,
    });
  }

  if (status === 403) {
    if (
      body.reason === "key_not_activated" ||
      /key_not_activated|not activated/i.test(combinedText)
    ) {
      return new OpenAlexApiError({
        message: `OpenAlex API キーが未有効化です (key_not_activated)${detailSuffix}`,
        status,
        code: "key_not_activated",
        retryable: false,
        rateLimit,
      });
    }
    if (/plan upgrade required/i.test(combinedText)) {
      return new OpenAlexApiError({
        message: `OpenAlex API エラー (plan_upgrade_required)${detailSuffix}`,
        status,
        code: "plan_upgrade_required",
        retryable: false,
        rateLimit,
      });
    }
    return new OpenAlexApiError({
      message: `OpenAlex API 認証エラー (HTTP 403)${detailSuffix}`,
      status,
      code: "unauthorized",
      retryable: false,
      rateLimit,
    });
  }

  if (status === 401) {
    return new OpenAlexApiError({
      message: `OpenAlex API 認証エラー (HTTP 401)${detailSuffix}`,
      status,
      code: "unauthorized",
      retryable: false,
      rateLimit,
    });
  }

  if (status === 400) {
    return new OpenAlexApiError({
      message: `OpenAlex API リクエストエラー (HTTP 400)${detailSuffix}`,
      status,
      code: "bad_request",
      retryable: false,
      rateLimit,
    });
  }

  if (status === 404) {
    return new OpenAlexApiError({
      message: `OpenAlex API リソースが見つかりません (HTTP 404)${detailSuffix}`,
      status,
      code: "not_found",
      retryable: false,
      rateLimit,
    });
  }

  if (status === 503) {
    return new OpenAlexApiError({
      message: `OpenAlex API 一時障害 (HTTP 503)${detailSuffix}`,
      status,
      code: "http_error",
      retryable: true,
      retryAfterSeconds,
      rateLimit,
    });
  }

  return new OpenAlexApiError({
    message: `OpenAlex API エラー (HTTP ${status})${detailSuffix}`,
    status,
    code: "http_error",
    retryable: false,
    rateLimit,
  });
}

/**
 * OpenAlex ID 群を最大件数と URL 長上限の両制約を満たすバッチへ分割する。
 */
export function splitOpenAlexIdBatches(
  workIds: readonly string[],
  maxCount: number,
  buildUrl: (batch: readonly string[]) => string,
  maxUrlLength: number = OPENALEX_MAX_URL_LENGTH,
): string[][] {
  if (workIds.length === 0) {
    return [];
  }
  const batches: string[][] = [];
  let current: string[] = [];

  for (const id of workIds) {
    if (current.length === 0) {
      current.push(id);
      continue;
    }
    const candidate = [...current, id];
    if (candidate.length > maxCount || buildUrl(candidate).length > maxUrlLength) {
      batches.push(current);
      current = [id];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

function buildCacheEntry(
  key: string,
  payload: CachedWorkPayload | CachedDoiPayload,
  nowDate: Date,
  ttlMs: number,
): ApiCacheEntry {
  return {
    key,
    provider: "openalex",
    payload,
    fetchedAt: nowDate.toISOString(),
    expiresAt: new Date(nowDate.getTime() + ttlMs).toISOString(),
  };
}

/**
 * 2026年仕様対応（`mailto` 廃止・キーなし既定・任意 API キー・`select=` 最小化・
 * 429 種別分岐・同時実行数 3 制限・14日 IndexedDB キャッシュ）の OpenAlex API クライアントを生成する。
 */
export function createOpenAlexClient(options: OpenAlexClientOptions = {}): OpenAlexClient {
  const baseUrl = (options.baseUrl ?? OPENALEX_API_BASE_URL).replace(/\/+$/, "");
  const trimmedApiKey = options.apiKey?.trim() ?? "";
  const apiKey = trimmedApiKey.length > 0 ? trimmedApiKey : undefined;
  const authMode: OpenAlexAuthMode = options.authMode ?? "header";
  const targetDb = options.db ?? defaultDb;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const nowFn = options.now ?? (() => new Date());
  const ttlMs = options.ttlMs ?? DEFAULT_API_CACHE_TTL_MS;
  const concurrency = options.concurrency ?? OPENALEX_MAX_CONCURRENCY;
  const maxRetries = options.maxRetries ?? OPENALEX_DEFAULT_MAX_RETRIES;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? OPENALEX_DEFAULT_RETRY_BASE_DELAY_MS;
  const maxUrlLength = options.maxUrlLength ?? OPENALEX_MAX_URL_LENGTH;
  const onRateLimitInfo = options.onRateLimitInfo;

  function appendAuthQuery(params: URLSearchParams): void {
    if (apiKey && authMode === "query") {
      params.set("api_key", apiKey);
    }
  }

  function buildRequestHeaders(): HeadersInit | undefined {
    if (apiKey && authMode === "header") {
      return { Authorization: `Bearer ${apiKey}` };
    }
    // キー未設定時はカスタムヘッダーを付けず CORS 単純 GET に保つ
    return undefined;
  }

  function buildSingletonUrl(pathIdentifier: string): string {
    const params = new URLSearchParams({ select: OPENALEX_SELECT_FIELDS });
    appendAuthQuery(params);
    return `${baseUrl}/works/${pathIdentifier}?${params.toString()}`;
  }

  function buildBatchUrl(batch: readonly string[]): string {
    const params = new URLSearchParams({
      filter: `ids.openalex:${batch.join("|")}`,
      per_page: String(OPENALEX_BATCH_SIZE),
      select: OPENALEX_SELECT_FIELDS,
    });
    appendAuthQuery(params);
    return `${baseUrl}/works?${params.toString()}`;
  }

  async function readCacheMap<T>(
    keys: readonly string[],
    validator: (payload: unknown) => payload is T,
    nowIso: string,
  ): Promise<Map<string, T>> {
    if (keys.length === 0) {
      return new Map();
    }
    const entries = await targetDb.apiCache.bulkGet([...keys]);
    const hits = new Map<string, T>();

    for (let i = 0; i < keys.length; i += 1) {
      const entry = entries[i];
      if (!entry || entry.provider !== "openalex") {
        continue;
      }
      // purgeExpiredApiCache と揃え、expiresAt < nowIso のみ期限切れ扱い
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

  async function fetchJsonWithRetry<T>(
    url: string,
    signal: AbortSignal | undefined,
    allowNotFoundNull: boolean,
  ): Promise<T | null> {
    if (signal?.aborted) {
      throw createAbortError();
    }

    const headers = buildRequestHeaders();
    let attempt = 0;

    while (true) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      const response = await fetchFn(
        url,
        headers ? { method: "GET", headers, signal } : { method: "GET", signal },
      );
      const rateLimit = parseRateLimitHeaders(response.headers);
      if (rateLimit && onRateLimitInfo) {
        onRateLimitInfo(rateLimit);
      }

      if (response.ok) {
        return (await response.json()) as T;
      }

      if (allowNotFoundNull && response.status === 404) {
        return null;
      }

      const errorBody = await readErrorBody(response);
      const retryAfterSeconds = parseRetryAfterSeconds(
        response.headers.get("retry-after"),
        nowFn().getTime(),
      );
      const apiError = classifyOpenAlexError(
        response.status,
        errorBody,
        retryAfterSeconds,
        rateLimit,
      );

      if (!apiError.retryable || attempt >= maxRetries) {
        throw apiError;
      }

      const delayMs =
        retryAfterSeconds !== undefined
          ? Math.round(retryAfterSeconds * 1000)
          : retryBaseDelayMs * 2 ** attempt;
      attempt += 1;
      await sleepWithAbort(delayMs, signal);
    }
  }

  async function fetchWorkById(
    rawId: string,
    callOptions: OpenAlexCallOptions = {},
  ): Promise<OpenAlexWorkSummary | null> {
    const workId = extractShortOpenAlexWorkId(rawId);
    if (!workId) {
      return null;
    }

    const nowDate = nowFn();
    const cacheKey = buildWorkCacheKey(workId);
    const cacheHits = await readCacheMap([cacheKey], isValidCachedWork, nowDate.toISOString());
    const cached = cacheHits.get(cacheKey);
    if (cached) {
      return cached.status === "ok" ? cached.work : null;
    }

    const raw = await fetchJsonWithRetry<OpenAlexRawWork>(
      buildSingletonUrl(workId),
      callOptions.signal,
      true,
    );

    const writeDate = nowFn();
    if (!raw) {
      await targetDb.apiCache.put(
        buildCacheEntry(cacheKey, { status: "missing", requestedId: workId }, writeDate, ttlMs),
      );
      return null;
    }

    const work = normalizeOpenAlexWork(raw);
    if (!work) {
      await targetDb.apiCache.put(
        buildCacheEntry(cacheKey, { status: "missing", requestedId: workId }, writeDate, ttlMs),
      );
      return null;
    }

    const entries: ApiCacheEntry[] = [
      buildCacheEntry(buildWorkCacheKey(work.workId), { status: "ok", work }, writeDate, ttlMs),
    ];
    if (work.workId !== workId) {
      entries.push(buildCacheEntry(cacheKey, { status: "ok", work }, writeDate, ttlMs));
    }
    if (work.doi) {
      entries.push(
        buildCacheEntry(
          buildDoiCacheKey(work.doi),
          { status: "ok", workId: work.workId },
          writeDate,
          ttlMs,
        ),
      );
    }
    await targetDb.apiCache.bulkPut(entries);

    return work;
  }

  async function fetchWorkByDoi(
    rawDoi: string,
    callOptions: OpenAlexCallOptions = {},
  ): Promise<OpenAlexWorkSummary | null> {
    const normalizedDoi = normalizeDoi(rawDoi);
    if (!normalizedDoi) {
      return null;
    }

    const nowDate = nowFn();
    const nowIso = nowDate.toISOString();
    const doiCacheKey = buildDoiCacheKey(normalizedDoi);
    const doiCacheHits = await readCacheMap([doiCacheKey], isValidCachedDoi, nowIso);
    const cachedDoi = doiCacheHits.get(doiCacheKey);

    if (cachedDoi) {
      if (cachedDoi.status === "missing") {
        return null;
      }
      const workCacheKey = buildWorkCacheKey(cachedDoi.workId);
      const workCacheHits = await readCacheMap([workCacheKey], isValidCachedWork, nowIso);
      const cachedWork = workCacheHits.get(workCacheKey);
      if (cachedWork) {
        return cachedWork.status === "ok" ? cachedWork.work : null;
      }
      return fetchWorkById(cachedDoi.workId, callOptions);
    }

    const doiIdentifier = encodeURIComponent(`https://doi.org/${normalizedDoi}`);
    const raw = await fetchJsonWithRetry<OpenAlexRawWork>(
      buildSingletonUrl(doiIdentifier),
      callOptions.signal,
      true,
    );

    const writeDate = nowFn();
    if (!raw) {
      await targetDb.apiCache.put(
        buildCacheEntry(
          doiCacheKey,
          { status: "missing", requestedId: normalizedDoi },
          writeDate,
          ttlMs,
        ),
      );
      return null;
    }

    const work = normalizeOpenAlexWork(raw);
    if (!work) {
      await targetDb.apiCache.put(
        buildCacheEntry(
          doiCacheKey,
          { status: "missing", requestedId: normalizedDoi },
          writeDate,
          ttlMs,
        ),
      );
      return null;
    }

    const entries: ApiCacheEntry[] = [
      buildCacheEntry(buildWorkCacheKey(work.workId), { status: "ok", work }, writeDate, ttlMs),
      buildCacheEntry(doiCacheKey, { status: "ok", workId: work.workId }, writeDate, ttlMs),
    ];
    if (work.doi && work.doi !== normalizedDoi) {
      entries.push(
        buildCacheEntry(
          buildDoiCacheKey(work.doi),
          { status: "ok", workId: work.workId },
          writeDate,
          ttlMs,
        ),
      );
    }
    await targetDb.apiCache.bulkPut(entries);

    return work;
  }

  async function fetchWorkByArxivId(
    rawArxivId: string,
    callOptions: OpenAlexCallOptions = {},
  ): Promise<OpenAlexWorkSummary | null> {
    const normalizedArxivId = normalizeArxivId(rawArxivId);
    if (!normalizedArxivId) {
      return null;
    }

    const nowDate = nowFn();
    const nowIso = nowDate.toISOString();
    const arxivCacheKey = buildArxivCacheKey(normalizedArxivId);
    const arxivCacheHits = await readCacheMap([arxivCacheKey], isValidCachedDoi, nowIso);
    const cachedArxiv = arxivCacheHits.get(arxivCacheKey);

    if (cachedArxiv) {
      if (cachedArxiv.status === "missing") {
        return null;
      }
      const workCacheKey = buildWorkCacheKey(cachedArxiv.workId);
      const workCacheHits = await readCacheMap([workCacheKey], isValidCachedWork, nowIso);
      const cachedWork = workCacheHits.get(workCacheKey);
      if (cachedWork) {
        return cachedWork.status === "ok" ? cachedWork.work : null;
      }
      return fetchWorkById(cachedArxiv.workId, callOptions);
    }

    // OpenAlex は /works/arxiv:<id> で新形式・旧形式・arXiv DOI を解決可能
    const arxivIdentifier = encodeURIComponent(`arxiv:${normalizedArxivId}`);
    const raw = await fetchJsonWithRetry<OpenAlexRawWork>(
      buildSingletonUrl(arxivIdentifier),
      callOptions.signal,
      true,
    );

    const writeDate = nowFn();
    if (!raw) {
      await targetDb.apiCache.put(
        buildCacheEntry(
          arxivCacheKey,
          { status: "missing", requestedId: normalizedArxivId },
          writeDate,
          ttlMs,
        ),
      );
      return null;
    }

    const work = normalizeOpenAlexWork(raw);
    if (!work) {
      await targetDb.apiCache.put(
        buildCacheEntry(
          arxivCacheKey,
          { status: "missing", requestedId: normalizedArxivId },
          writeDate,
          ttlMs,
        ),
      );
      return null;
    }

    const entries: ApiCacheEntry[] = [
      buildCacheEntry(buildWorkCacheKey(work.workId), { status: "ok", work }, writeDate, ttlMs),
      buildCacheEntry(arxivCacheKey, { status: "ok", workId: work.workId }, writeDate, ttlMs),
    ];
    if (work.doi) {
      entries.push(
        buildCacheEntry(
          buildDoiCacheKey(work.doi),
          { status: "ok", workId: work.workId },
          writeDate,
          ttlMs,
        ),
      );
    }
    if (work.arxivId) {
      const canonicalArxiv = normalizeArxivId(work.arxivId);
      if (canonicalArxiv && canonicalArxiv !== normalizedArxivId) {
        entries.push(
          buildCacheEntry(
            buildArxivCacheKey(canonicalArxiv),
            { status: "ok", workId: work.workId },
            writeDate,
            ttlMs,
          ),
        );
      }
    }
    await targetDb.apiCache.bulkPut(entries);

    return work;
  }

  async function fetchWorksByIds(
    rawIds: readonly string[],
    callOptions: OpenAlexCallOptions = {},
  ): Promise<Map<string, OpenAlexWorkSummary | null>> {
    const uniqueWorkIds: string[] = [];
    const seen = new Set<string>();
    for (const rawId of rawIds) {
      const workId = extractShortOpenAlexWorkId(rawId);
      if (workId && !seen.has(workId)) {
        seen.add(workId);
        uniqueWorkIds.push(workId);
      }
    }

    const results = new Map<string, OpenAlexWorkSummary | null>();
    if (uniqueWorkIds.length === 0) {
      return results;
    }

    const nowDate = nowFn();
    const cacheKeys = uniqueWorkIds.map((workId) => buildWorkCacheKey(workId));
    const cacheHits = await readCacheMap(cacheKeys, isValidCachedWork, nowDate.toISOString());

    const misses: string[] = [];
    for (const workId of uniqueWorkIds) {
      const hit = cacheHits.get(buildWorkCacheKey(workId));
      if (hit) {
        results.set(workId, hit.status === "ok" ? hit.work : null);
      } else {
        misses.push(workId);
      }
    }

    if (misses.length > 0) {
      const batches = splitOpenAlexIdBatches(
        misses,
        OPENALEX_BATCH_SIZE,
        buildBatchUrl,
        maxUrlLength,
      );
      const batchResponses = await runWithConcurrency(batches, concurrency, async (batch) => {
        const json = await fetchJsonWithRetry<OpenAlexListResponse>(
          buildBatchUrl(batch),
          callOptions.signal,
          false,
        );
        return { batch, results: json?.results ?? [] };
      });

      const writeDate = nowFn();
      const cacheEntriesToWrite: ApiCacheEntry[] = [];

      for (const { batch, results: rawWorks } of batchResponses) {
        const returnedById = new Map<string, OpenAlexWorkSummary>();
        for (const rawWork of rawWorks) {
          const normalized = normalizeOpenAlexWork(rawWork);
          if (normalized) {
            returnedById.set(normalized.workId, normalized);
          }
        }

        for (const requestedId of batch) {
          const work = returnedById.get(requestedId);
          if (work) {
            results.set(requestedId, work);
            cacheEntriesToWrite.push(
              buildCacheEntry(
                buildWorkCacheKey(work.workId),
                { status: "ok", work },
                writeDate,
                ttlMs,
              ),
            );
            if (work.doi) {
              cacheEntriesToWrite.push(
                buildCacheEntry(
                  buildDoiCacheKey(work.doi),
                  { status: "ok", workId: work.workId },
                  writeDate,
                  ttlMs,
                ),
              );
            }
          } else {
            results.set(requestedId, null);
            cacheEntriesToWrite.push(
              buildCacheEntry(
                buildWorkCacheKey(requestedId),
                { status: "missing", requestedId },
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

    return results;
  }

  async function buildGraphFromRoot(
    rootWork: OpenAlexWorkSummary | null,
    callOptions: BuildCitationGraphCallOptions,
  ): Promise<CitationGraphResult | null> {
    if (!rootWork) {
      return null;
    }
    const maxReferencedFetch =
      callOptions.maxReferencedFetch ?? OPENALEX_DEFAULT_MAX_REFERENCED_FETCH;
    const refIdsToFetch = rootWork.referencedWorkIds.slice(0, Math.max(0, maxReferencedFetch));
    const refMap = await fetchWorksByIds(refIdsToFetch, { signal: callOptions.signal });

    const referencedWorks: OpenAlexWorkSummary[] = [];
    for (const work of refMap.values()) {
      if (work) {
        referencedWorks.push(work);
      }
    }

    return buildCitationGraph(rootWork, referencedWorks, callOptions);
  }

  async function buildCitationGraphFromDoi(
    rawDoi: string,
    callOptions: BuildCitationGraphCallOptions = {},
  ): Promise<CitationGraphResult | null> {
    const rootWork = await fetchWorkByDoi(rawDoi, { signal: callOptions.signal });
    return buildGraphFromRoot(rootWork, callOptions);
  }

  async function buildCitationGraphFromArxivId(
    rawArxivId: string,
    callOptions: BuildCitationGraphCallOptions = {},
  ): Promise<CitationGraphResult | null> {
    const rootWork = await fetchWorkByArxivId(rawArxivId, { signal: callOptions.signal });
    return buildGraphFromRoot(rootWork, callOptions);
  }

  async function buildCitationGraphFromWorkId(
    rawWorkId: string,
    callOptions: BuildCitationGraphCallOptions = {},
  ): Promise<CitationGraphResult | null> {
    const rootWork = await fetchWorkById(rawWorkId, { signal: callOptions.signal });
    return buildGraphFromRoot(rootWork, callOptions);
  }

  return {
    fetchWorkById,
    fetchWorkByDoi,
    fetchWorkByArxivId,
    fetchWorksByIds,
    buildCitationGraphFromDoi,
    buildCitationGraphFromArxivId,
    buildCitationGraphFromWorkId,
  };
}
