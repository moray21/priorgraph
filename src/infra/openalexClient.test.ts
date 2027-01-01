import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPENALEX_SELECT_FIELDS } from "../domain/openalex";
import referencedWorksBatchFixture from "../fixtures/openalex/referencedWorksBatch.json";
import workByDoiFixture from "../fixtures/openalex/workByDoi.json";
import { DEFAULT_API_CACHE_TTL_MS, PriorGraphDB } from "../store/db";
import {
  OPENALEX_BATCH_SIZE,
  OpenAlexApiError,
  createOpenAlexClient,
  splitOpenAlexIdBatches,
  type OpenAlexRateLimitInfo,
} from "./openalexClient";

function createJsonResponse(body: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("splitOpenAlexIdBatches", () => {
  it("最大件数（100）と URL 長上限の両制約を満たすバッチへ分割する", () => {
    const ids = Array.from({ length: 205 }, (_, i) => `W${1000 + i}`);
    const byCount = splitOpenAlexIdBatches(
      ids,
      OPENALEX_BATCH_SIZE,
      (batch) => `https://api.openalex.org/works?filter=ids.openalex:${batch.join("|")}`,
      4000,
    );
    expect(byCount.map((batch) => batch.length)).toEqual([100, 100, 5]);

    const byLength = splitOpenAlexIdBatches(
      ids.slice(0, 10),
      100,
      (batch) => `https://api.openalex.org/works?filter=ids.openalex:${batch.join("|")}`,
      75,
    );
    expect(byLength.length).toBeGreaterThan(1);
    expect(byLength.every((batch) => batch.length > 0)).toBe(true);
  });
});

describe("createOpenAlexClient", () => {
  let testDb: PriorGraphDB;
  let dbCounter = 0;

  beforeEach(() => {
    dbCounter += 1;
    testDb = new PriorGraphDB(`priorgraph_openalex_test_${Date.now()}_${dbCounter}`);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it("mailto を送らず select= を最小化し、オフラインフィクスチャから抄録・シード概念・引用DAGを構築する", async () => {
    const requestedUrls: string[] = [];
    const requestedHeaders: Array<HeadersInit | undefined> = [];
    const rateLimitEvents: OpenAlexRateLimitInfo[] = [];

    const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      requestedHeaders.push(init?.headers);

      if (url.includes("filter=ids.openalex")) {
        return createJsonResponse(referencedWorksBatchFixture, 200, {
          "X-RateLimit-Limit-USD": "0.1",
          "X-RateLimit-Remaining-USD": "0.0999",
          "X-RateLimit-Cost-USD": "0.0001",
          "X-RateLimit-Reset": "43200",
        });
      }
      return createJsonResponse(workByDoiFixture, 200, {
        "X-RateLimit-Limit-USD": "0.1",
        "X-RateLimit-Remaining-USD": "0.1",
        "X-RateLimit-Cost-USD": "0",
        "X-RateLimit-Reset": "43200",
      });
    });

    const client = createOpenAlexClient({
      db: testDb,
      fetchFn,
      onRateLimitInfo: (info) => rateLimitEvents.push(info),
    });

    const graph = await client.buildCitationGraphFromDoi(
      "https://doi.org/10.48550/arXiv.1706.03762",
    );

    expect(graph).not.toBeNull();
    expect(requestedUrls.length).toBe(2);
    for (const url of requestedUrls) {
      const parsed = new URL(url);
      expect(parsed.searchParams.has("mailto")).toBe(false);
      expect(parsed.searchParams.has("api_key")).toBe(false);
      expect(parsed.searchParams.get("select")).toBe(OPENALEX_SELECT_FIELDS);
      expect(parsed.searchParams.get("select")).not.toContain("concepts");
    }
    // キー未設定時はカスタムヘッダーなし（CORS 単純 GET）
    expect(requestedHeaders.every((h) => h === undefined)).toBe(true);
    expect(rateLimitEvents.at(-1)?.dailyRemainingUsd).toBe(0.0999);
    expect(rateLimitEvents.at(-1)?.resetInSeconds).toBe(43200);

    // 欠損 ID (W2999999999) は結果に含まれずネガティブキャッシュされる
    expect(graph?.targetNodeId).toBe("openalex:W2626778328");
    expect(graph?.nodes.map((n) => n.id)).toEqual([
      "openalex:W2626778328",
      "openalex:W2130942839",
      "openalex:W2153579005",
    ]);
    // W2153579005 -> W2130942839 -> W2626778328 があるため直接の W2153579005 -> W2626778328 は推移簡約される
    expect(graph?.edges.map((e) => `${e.source}->${e.target}`)).toEqual([
      "openalex:W2153579005->openalex:W2130942839",
      "openalex:W2130942839->openalex:W2626778328",
    ]);
    expect(graph?.edges.every((e) => e.evidence === "citation")).toBe(true);
    expect(graph?.nodes[0].summary).toBe(
      "We propose a new simple network architecture, the Transformer, based solely on attention mechanisms.",
    );
    expect(graph?.seedConcepts.map((s) => s.label)).toEqual([
      "Transformer",
      "Neural machine translation",
      "Attention mechanism",
      "Natural Language Processing Techniques",
    ]);

    // 2回目はすべて 14日キャッシュヒットで fetch が呼ばれない
    const cachedGraph = await client.buildCitationGraphFromDoi("10.48550/arXiv.1706.03762");
    expect(cachedGraph?.nodes.length).toBe(3);
    expect(fetchFn).toHaveBeenCalledTimes(2);

    // 生 abstract_inverted_index はキャッシュ保存されない
    const cachedEntry = await testDb.apiCache.get("openalex:work:W2626778328");
    expect(cachedEntry?.provider).toBe("openalex");
    expect(JSON.stringify(cachedEntry?.payload)).not.toContain("abstract_inverted_index");

    // 欠損 ID のネガティブキャッシュ確認
    const missingEntry = await testDb.apiCache.get("openalex:work:W2999999999");
    expect(missingEntry?.payload).toEqual({ status: "missing", requestedId: "W2999999999" });
  });

  it("任意 API キーは Authorization: Bearer ヘッダーで送り、URL とキャッシュに含めない", async () => {
    const secretKey = "test-openalex-secret-key";
    let capturedUrl = "";
    let capturedAuth: string | null = null;

    const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
      capturedUrl = typeof input === "string" ? input : input.toString();
      capturedAuth = new Headers(init?.headers).get("authorization");
      return createJsonResponse(workByDoiFixture);
    });

    const client = createOpenAlexClient({
      db: testDb,
      fetchFn,
      apiKey: secretKey,
    });

    await client.fetchWorkById("W2626778328");

    expect(capturedAuth).toBe(`Bearer ${secretKey}`);
    expect(capturedUrl).not.toContain(secretKey);
    expect(capturedUrl).not.toContain("api_key=");

    const allCache = await testDb.apiCache.toArray();
    expect(JSON.stringify(allCache)).not.toContain(secretKey);
  });

  it("同時実行数を 3 以下に制限し、TTL 14日切れでは再取得する", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let currentTime = new Date("2027-01-01T00:00:00.000Z");

    const ids = Array.from({ length: 6 }, (_, i) => `W${100 + i}`);
    const fetchFn = vi.fn<typeof fetch>(async (input) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;

      const url = typeof input === "string" ? input : input.toString();
      const parsed = new URL(url);
      const filter = parsed.searchParams.get("filter") ?? "";
      const batchIds = filter
        .replace(/^ids\.openalex:/, "")
        .split("|")
        .filter(Boolean);
      return createJsonResponse({
        results: batchIds.map((id) => ({
          id: `https://openalex.org/${id}`,
          display_name: `Paper ${id}`,
        })),
      });
    });

    const client = createOpenAlexClient({
      db: testDb,
      fetchFn,
      now: () => currentTime,
      maxUrlLength: 140,
    });

    const result = await client.fetchWorksByIds(ids);
    expect(result.size).toBe(6);
    expect(maxInFlight).toBeLessThanOrEqual(3);

    const callsAfterFirst = fetchFn.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(3);

    // 14日超過後は再取得する
    currentTime = new Date(currentTime.getTime() + DEFAULT_API_CACHE_TTL_MS + 1);
    await client.fetchWorksByIds(ids.slice(0, 1));
    expect(fetchFn.mock.calls.length).toBe(callsAfterFirst + 1);
  });

  it("429 秒間制限はリトライし、daily_budget 枯渇・key_not_activated・plan_upgrade_required は即時エラーにする", async () => {
    // 1. requests_per_second -> リトライして成功
    const retryFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        createJsonResponse({ reason: "requests_per_second", message: "Slow down" }, 429, {
          "Retry-After": "0",
        }),
      )
      .mockResolvedValueOnce(createJsonResponse(workByDoiFixture));

    const retryClient = createOpenAlexClient({
      db: testDb,
      fetchFn: retryFetch,
      retryBaseDelayMs: 0,
    });
    const work = await retryClient.fetchWorkById("W2626778328");
    expect(work?.workId).toBe("W2626778328");
    expect(retryFetch).toHaveBeenCalledTimes(2);

    // 2. daily_budget -> リトライせず即時エラー
    const budgetFetch = vi.fn<typeof fetch>().mockResolvedValue(
      createJsonResponse({ reason: "daily_budget", message: "Insufficient budget" }, 429, {
        "Retry-After": "3600",
        "X-RateLimit-Reset": "3600",
      }),
    );
    const budgetClient = createOpenAlexClient({
      db: testDb,
      fetchFn: budgetFetch,
      retryBaseDelayMs: 0,
    });
    await expect(budgetClient.fetchWorkById("W1")).rejects.toMatchObject({
      name: "OpenAlexApiError",
      code: "daily_budget",
      retryable: false,
      retryAfterSeconds: 3600,
    });
    expect(budgetFetch).toHaveBeenCalledTimes(1);

    // 3. key_not_activated (403) -> リトライせず即時エラー
    const unactivatedFetch = vi.fn<typeof fetch>(async () =>
      createJsonResponse({ reason: "key_not_activated", message: "Click activation link" }, 403),
    );
    const unactivatedClient = createOpenAlexClient({
      db: testDb,
      fetchFn: unactivatedFetch,
      apiKey: "unactivated-key",
    });
    await expect(unactivatedClient.fetchWorkById("W2")).rejects.toBeInstanceOf(OpenAlexApiError);
    await expect(unactivatedClient.fetchWorkById("W2")).rejects.toMatchObject({
      code: "key_not_activated",
      retryable: false,
    });
    expect(unactivatedFetch).toHaveBeenCalledTimes(2);

    // 4. Plan upgrade required -> リトライせず即時エラー
    const planFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(createJsonResponse({ message: "Plan upgrade required" }, 429));
    const planClient = createOpenAlexClient({
      db: testDb,
      fetchFn: planFetch,
    });
    await expect(planClient.fetchWorkById("W3")).rejects.toMatchObject({
      code: "plan_upgrade_required",
      retryable: false,
    });
    expect(planFetch).toHaveBeenCalledTimes(1);
  });

  it("404 の単一 DOI 取得は null を返しネガティブキャッシュする", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(createJsonResponse({ error: "Not found" }, 404));

    const client = createOpenAlexClient({
      db: testDb,
      fetchFn,
    });

    expect(await client.fetchWorkByDoi("10.9999/does-not-exist")).toBeNull();
    expect(await client.fetchWorkByDoi("10.9999/does-not-exist")).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const entry = await testDb.apiCache.get("openalex:doi:10.9999/does-not-exist");
    expect(entry?.payload).toEqual({
      status: "missing",
      requestedId: "10.9999/does-not-exist",
    });
  });

  it("fetchWorkByArxivId が /works/arxiv:<id> で解決・キャッシュし、404 をネガティブキャッシュする", async () => {
    const requestedUrls: string[] = [];
    const fetchFn = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes("missing")) {
        return createJsonResponse({ error: "Not found" }, 404);
      }
      if (url.includes("hep-th")) {
        return createJsonResponse({ error: "Not found" }, 404);
      }
      return createJsonResponse(workByDoiFixture, 200);
    });

    const client = createOpenAlexClient({
      db: testDb,
      fetchFn,
    });

    // 1回目: API 呼び出し（バージョン付き・URL 形式でも正規化してキャッシュ）
    const first = await client.fetchWorkByArxivId("https://arxiv.org/abs/1706.03762v7");
    expect(first?.workId).toBeTruthy();
    expect(requestedUrls[0]).toContain("/works/arxiv%3A1706.03762");

    // 2回目: キャッシュヒット
    const second = await client.fetchWorkByArxivId("1706.03762");
    expect(second?.workId).toBe(first?.workId);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // 旧形式 ID（hep-th/9901001）の 404 ネガティブキャッシュ
    expect(await client.fetchWorkByArxivId("arXiv:hep-th/9901001v2")).toBeNull();
    expect(await client.fetchWorkByArxivId("hep-th/9901001")).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(requestedUrls[1]).toContain("/works/arxiv%3Ahep-th%2F9901001");

    const missingEntry = await testDb.apiCache.get("openalex:arxiv:hep-th/9901001");
    expect(missingEntry?.payload).toEqual({
      status: "missing",
      requestedId: "hep-th/9901001",
    });

    // 不正 ID はネットワーク送信せず null
    expect(await client.fetchWorkByArxivId("invalid-id")).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});
