import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import metaBatchFixture from "../fixtures/wikipedia/metaBatch.json";
import revisionsBatchFixture from "../fixtures/wikipedia/revisionsBatch.json";
import { DEFAULT_API_CACHE_TTL_MS, PriorGraphDB } from "../store/db";
import {
  WIKIPEDIA_META_BATCH_SIZE,
  WIKIPEDIA_REVISIONS_BATCH_SIZE,
  createWikipediaClient,
  splitTitleBatches,
} from "./wikipediaClient";

function createJsonResponse(body: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("splitTitleBatches", () => {
  it("最大件数と URL 長上限の両制約を満たすバッチへ分割する", () => {
    const titles = Array.from({ length: 45 }, (_, i) => `Concept_${i}`);
    const byCount = splitTitleBatches(
      titles,
      WIKIPEDIA_META_BATCH_SIZE,
      (batch) => `https://example.org/?titles=${batch.join("|")}`,
      4000,
    );
    expect(byCount.map((batch) => batch.length)).toEqual([20, 20, 5]);

    const byLength = splitTitleBatches(
      titles.slice(0, 10),
      20,
      (batch) => `https://example.org/?titles=${batch.join("|")}`,
      55,
    );
    expect(byLength.length).toBeGreaterThan(1);
    for (const batch of byLength) {
      expect(batch.length).toBeGreaterThan(0);
    }
  });
});

describe("createWikipediaClient", () => {
  let testDb: PriorGraphDB;
  let dbCounter = 0;

  beforeEach(() => {
    dbCounter += 1;
    testDb = new PriorGraphDB(`priorgraph_wiki_test_${dbCounter}`);
  });

  afterEach(async () => {
    await testDb.delete();
  });

  it("origin=* 付きでメタ・QID・要約を取得し、normalized/redirects・disambiguation・missing・wikiフォールバックを解決する", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => createJsonResponse(metaBatchFixture));
    const client = createWikipediaClient({
      lang: "en",
      db: testDb,
      fetchFn: fetchMock,
      now: () => new Date("2026-12-31T00:00:00.000Z"),
    });

    const result = await client.fetchPageMetas([
      "linear algebra",
      "Matrix alias",
      "Local concept",
      "Kernel",
      "Nonexistent article",
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestedUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestedUrl.searchParams.get("origin")).toBe("*");
    expect(requestedUrl.searchParams.get("formatversion")).toBe("2");
    expect(requestedUrl.searchParams.get("exintro")).toBe("1");
    expect(requestedUrl.searchParams.get("exlimit")).toBe("max");
    expect(requestedUrl.searchParams.get("explaintext")).toBe("1");
    expect(requestedUrl.searchParams.get("redirects")).toBe("1");

    const linear = result.get("linear algebra");
    expect(linear?.status).toBe("ok");
    expect(linear?.title).toBe("Linear algebra");
    expect(linear?.wikidataQid).toBe("Q82571");
    expect(linear?.canonicalId).toBe("wd:Q82571");

    // 多段リダイレクト Matrix alias -> Matrix -> Matrix (mathematics)
    const matrix = result.get("Matrix alias");
    expect(matrix?.status).toBe("ok");
    expect(matrix?.title).toBe("Matrix (mathematics)");
    expect(matrix?.canonicalId).toBe("wd:Q44337");

    // QID 未取得は wiki:<lang>:<title> フォールバック
    const local = result.get("Local concept");
    expect(local?.status).toBe("ok");
    expect(local?.wikidataQid).toBeUndefined();
    expect(local?.canonicalId).toBe("wiki:en:Local_concept");

    // formatversion=2 の disambiguation: "" も確実に除外
    const kernel = result.get("Kernel");
    expect(kernel?.status).toBe("disambiguation");
    expect(kernel?.canonicalId).toBeUndefined();

    const missing = result.get("Nonexistent article");
    expect(missing?.status).toBe("missing");
  });

  it("ページ単位キャッシュが TTL 14日以内でヒットし、リダイレクト先・ネガティブ結果も再取得しない", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => createJsonResponse(metaBatchFixture));
    let currentTime = new Date("2026-12-31T00:00:00.000Z");

    const client = createWikipediaClient({
      lang: "en",
      db: testDb,
      fetchFn: fetchMock,
      now: () => currentTime,
    });

    await client.fetchPageMetas([
      "linear algebra",
      "Matrix alias",
      "Kernel",
      "Nonexistent article",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 13日後はキャッシュヒット（別名・解決後タイトル・ネガティブキャッシュ含む）
    currentTime = new Date(currentTime.getTime() + 13 * 24 * 60 * 60 * 1000);
    const cached = await client.fetchPageMetas([
      "linear algebra",
      "Matrix (mathematics)",
      "Kernel",
      "Nonexistent article",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cached.get("Matrix (mathematics)")?.canonicalId).toBe("wd:Q44337");
    expect(cached.get("Kernel")?.status).toBe("disambiguation");

    // TTL 14日を超過すると再取得する
    currentTime = new Date(
      new Date("2026-12-31T00:00:00.000Z").getTime() + DEFAULT_API_CACHE_TTL_MS + 1,
    );
    await client.fetchPageMetas(["linear algebra"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("revisions バッチは生 wikitext を保存せず抽出済み L_lead / L のみ apiCache へ保存する", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => createJsonResponse(revisionsBatchFixture));
    const client = createWikipediaClient({
      lang: "en",
      db: testDb,
      fetchFn: fetchMock,
      now: () => new Date("2026-12-31T00:00:00.000Z"),
    });

    const links = await client.fetchPageLinks([
      "PCA",
      "Linear algebra",
      "Kernel",
      "Missing links page",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const pca = links.get("PCA");
    expect(pca?.status).toBe("ok");
    expect(pca?.title).toBe("Principal component analysis");
    // [[Self link|Principal component analysis]] はリンク先 Target が Self_link であり、
    // 自己タイトル（Principal component analysis / PCA）とは別リンクとして残るのが正しい挙動
    expect(pca?.leadLinks).toEqual(["Linear_algebra", "Matrix_(mathematics)", "Self_link"]);
    expect(pca?.bodyLinks).toEqual([
      "Covariance_matrix",
      "Eigenvalues_and_eigenvectors",
      "Linear_algebra",
      "Matrix_(mathematics)",
      "Self_link",
    ]);
    expect(links.get("Kernel")?.status).toBe("disambiguation");
    expect(links.get("Kernel")?.bodyLinks).toEqual([]);
    expect(links.get("Missing links page")?.status).toBe("missing");

    // キャッシュに生 wikitext が混入していないことを確認
    const allCache = await testDb.apiCache.toArray();
    expect(allCache.length).toBeGreaterThan(0);
    expect(JSON.stringify(allCache)).not.toContain("Hidden comment link");
    expect(JSON.stringify(allCache)).not.toContain("Ignored Japanese see also");
  });

  it("fetchPages はメタで disambiguation / missing と判明したページを revisions 取得からスキップする", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("prop=extracts")) {
        return createJsonResponse(metaBatchFixture);
      }
      return createJsonResponse(revisionsBatchFixture);
    });

    const client = createWikipediaClient({
      lang: "en",
      db: testDb,
      fetchFn: fetchMock,
    });

    const pages = await client.fetchPages(["linear algebra", "Kernel", "Nonexistent article"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const revisionsUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
    expect(revisionsUrl.searchParams.get("titles")).toBe("Linear_algebra");
    expect(pages.get("linear algebra")?.leadLinks).toEqual([
      "Matrix_(mathematics)",
      "Vector_space",
    ]);
    expect(pages.get("Kernel")?.status).toBe("disambiguation");
    expect(pages.get("Nonexistent article")?.status).toBe("missing");
  });

  it("大量タイトルを 20件 / 10件バッチに分割し、同時実行数を 3 以内に制限する", async () => {
    let active = 0;
    let maxActive = 0;
    const batchSizes: number[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const url = new URL(String(input));
      const titles = (url.searchParams.get("titles") ?? "").split("|").filter(Boolean);
      batchSizes.push(titles.length);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;

      return createJsonResponse({
        batchcomplete: true,
        query: {
          pages: titles.map((title, index) => ({
            pageid: index + 1,
            ns: 0,
            title: title.replace(/_/g, " "),
            extract: `Summary of ${title}`,
            pageprops: { wikibase_item: `Q${100 + index}` },
            revisions: [{ slots: { main: { content: "[[Linear algebra]]" } } }],
          })),
        },
      });
    });

    const client = createWikipediaClient({
      lang: "en",
      db: testDb,
      fetchFn: fetchMock,
    });

    const titles = Array.from({ length: 85 }, (_, i) => `Topic_${i}`);
    await client.fetchPageMetas(titles);
    expect(batchSizes).toEqual([20, 20, 20, 20, 5]);
    expect(maxActive).toBeLessThanOrEqual(3);

    batchSizes.length = 0;
    maxActive = 0;
    await client.fetchPageLinks(titles.slice(0, 35));
    expect(batchSizes).toEqual([
      WIKIPEDIA_REVISIONS_BATCH_SIZE,
      WIKIPEDIA_REVISIONS_BATCH_SIZE,
      WIKIPEDIA_REVISIONS_BATCH_SIZE,
      5,
    ]);
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it("429 レスポンス時にリトライし、AbortSignal で中断できる", async () => {
    let attempts = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      attempts += 1;
      if (attempts === 1) {
        return createJsonResponse({ error: "rate limited" }, 429, { "retry-after": "0" });
      }
      return createJsonResponse(metaBatchFixture);
    });

    const client = createWikipediaClient({
      lang: "en",
      db: testDb,
      fetchFn: fetchMock,
      retryBaseDelayMs: 0,
    });

    const metas = await client.fetchPageMetas(["linear algebra"]);
    expect(attempts).toBe(2);
    expect(metas.get("linear algebra")?.canonicalId).toBe("wd:Q82571");

    const controller = new AbortController();
    controller.abort();
    await expect(
      client.fetchPageMetas(["Local concept"], { signal: controller.signal }),
    ).rejects.toThrow();
  });

  it("HTTP 200 OK で返る MediaWiki error（ratelimited）をリトライし、非リトライエラーは例外送出してキャッシュしない", async () => {
    let attempts = 0;
    const retryMock = vi.fn<typeof fetch>(async () => {
      attempts += 1;
      if (attempts === 1) {
        return createJsonResponse({
          error: { code: "ratelimited", info: "You've exceeded your rate limit." },
        });
      }
      return createJsonResponse(metaBatchFixture);
    });

    const retryClient = createWikipediaClient({
      lang: "en",
      db: testDb,
      fetchFn: retryMock,
      retryBaseDelayMs: 0,
    });

    const metas = await retryClient.fetchPageMetas(["linear algebra"]);
    expect(attempts).toBe(2);
    expect(metas.get("linear algebra")?.canonicalId).toBe("wd:Q82571");

    const errorDb = new PriorGraphDB(`priorgraph_wiki_err_${dbCounter}`);
    try {
      const nonRetryMock = vi.fn<typeof fetch>(async () =>
        createJsonResponse({
          error: { code: "badvalue", info: "Invalid parameter." },
        }),
      );
      const errorClient = createWikipediaClient({
        lang: "en",
        db: errorDb,
        fetchFn: nonRetryMock,
        retryBaseDelayMs: 0,
      });

      await expect(errorClient.fetchPageMetas(["linear algebra"])).rejects.toThrow(
        "Wikipedia MediaWiki API エラー (badvalue)",
      );
      expect(await errorDb.apiCache.count()).toBe(0);
    } finally {
      await errorDb.delete();
    }
  });

  it("page.invalid === true を fetchPageMetas / fetchPageLinks 双方で missing 扱いする", async () => {
    const invalidPayload = {
      batchcomplete: true,
      query: {
        pages: [
          {
            ns: -1,
            title: "Bad[Title]",
            invalid: true,
            invalidreason: "The requested page title contains invalid characters.",
          },
        ],
      },
    };
    const fetchMock = vi.fn<typeof fetch>(async () => createJsonResponse(invalidPayload));
    const client = createWikipediaClient({
      lang: "en",
      db: testDb,
      fetchFn: fetchMock,
    });

    const metas = await client.fetchPageMetas(["Bad[Title]"]);
    const meta = metas.get("Bad[Title]");
    expect(meta?.status).toBe("missing");
    expect(meta?.canonicalId).toBeUndefined();
    expect(meta?.sourceUrl).toBeUndefined();

    const links = await client.fetchPageLinks(["Bad[Title]"]);
    const link = links.get("Bad[Title]");
    expect(link?.status).toBe("missing");
    expect(link?.leadLinks).toEqual([]);
    expect(link?.bodyLinks).toEqual([]);
  });

  it("json.continue を追跡して分割された revisions をマージし、欠落したままのページは ok としてキャッシュしない", async () => {
    const requests: URL[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      requests.push(url);
      if (!url.searchParams.has("rvcontinue")) {
        return createJsonResponse({
          continue: { rvcontinue: "20261231|999", continue: "||" },
          query: {
            pages: [
              {
                pageid: 1,
                ns: 0,
                title: "Page one",
                revisions: [{ slots: { main: { content: "[[Linear algebra]]" } } }],
              },
              {
                pageid: 2,
                ns: 0,
                title: "Page two",
              },
            ],
          },
        });
      }
      return createJsonResponse({
        batchcomplete: true,
        query: {
          pages: [
            {
              pageid: 2,
              ns: 0,
              title: "Page two",
              revisions: [{ slots: { main: { content: "[[Matrix (mathematics)]]" } } }],
            },
          ],
        },
      });
    });

    const client = createWikipediaClient({
      lang: "en",
      db: testDb,
      fetchFn: fetchMock,
    });

    const result = await client.fetchPageLinks(["Page one", "Page two"]);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.searchParams.get("rvcontinue")).toBe("20261231|999");
    expect(result.get("Page one")?.leadLinks).toEqual(["Linear_algebra"]);
    expect(result.get("Page two")?.leadLinks).toEqual(["Matrix_(mathematics)"]);

    // 同一 continue トークン等で revisions が欠落したままの場合、空リンクの ok としてキャッシュしない
    const truncatedDb = new PriorGraphDB(`priorgraph_wiki_trunc_${dbCounter}`);
    try {
      const truncatedMock = vi.fn<typeof fetch>(async () =>
        createJsonResponse({
          continue: { rvcontinue: "stuck", continue: "||" },
          query: {
            pages: [
              {
                pageid: 10,
                ns: 0,
                title: "Complete page",
                revisions: [{ slots: { main: { content: "[[Vector space]]" } } }],
              },
              {
                pageid: 11,
                ns: 0,
                title: "Truncated page",
              },
            ],
          },
        }),
      );
      const truncatedClient = createWikipediaClient({
        lang: "en",
        db: truncatedDb,
        fetchFn: truncatedMock,
      });

      const truncatedResult = await truncatedClient.fetchPageLinks([
        "Complete page",
        "Truncated page",
      ]);
      expect(truncatedResult.get("Complete page")?.status).toBe("ok");
      expect(truncatedResult.get("Truncated page")).toBeUndefined();
      expect(await truncatedDb.apiCache.get("wikipedia:en:links:Complete_page")).toBeDefined();
      expect(await truncatedDb.apiCache.get("wikipedia:en:links:Truncated_page")).toBeUndefined();
    } finally {
      await truncatedDb.delete();
    }
  });

  it("searchTitles が origin=* 付きでタイトルを検索・重複排除し 14 日キャッシュする", async () => {
    const requests: URL[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      requests.push(url);
      return createJsonResponse({
        query: {
          search: [
            { title: "注意機構" },
            { title: "注意機構" },
            { title: "Transformer (機械学習)" },
            { title: "  " },
          ],
        },
      });
    });

    const client = createWikipediaClient({
      lang: "ja",
      db: testDb,
      fetchFn: fetchMock,
    });

    const first = await client.searchTitles?.("Transformer", { limit: 3 });
    expect(first).toEqual(["注意機構", "Transformer (機械学習)"]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.searchParams.get("origin")).toBe("*");
    expect(requests[0]?.searchParams.get("list")).toBe("search");
    expect(requests[0]?.searchParams.get("srlimit")).toBe("3");

    // 2 回目は apiCache ヒットで fetch が増えない
    const second = await client.searchTitles?.("  transformer ", { limit: 3 });
    expect(second).toEqual(["注意機構", "Transformer (機械学習)"]);
    expect(requests).toHaveLength(1);

    const cached = await testDb.apiCache.get("wikipedia:ja:search:transformer:3");
    expect(cached?.provider).toBe("wikipedia");
  });
});
