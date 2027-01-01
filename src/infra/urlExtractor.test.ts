import { describe, expect, it, vi } from "vitest";
import samples from "../fixtures/extractor/samples.json";
import { extractFromUrl, parseHtmlArticle } from "./urlExtractor";

describe("parseHtmlArticle", () => {
  it("script/nav/footer 等を除外してタイトルと本文を抽出する", () => {
    const parsed = parseHtmlArticle(samples.sampleArticleHtml, "https://example.com/article");
    expect(parsed.title).toBe("自己注意機構の解説");
    expect(parsed.text).toContain("自己注意機構はTransformerの核となる仕組みである");
    expect(parsed.text).not.toContain("メニュー");
    expect(parsed.text).not.toContain("console.log");
    expect(parsed.text).not.toContain("Copyright");
  });
});

describe("extractFromUrl", () => {
  it("doi.org / arxiv.org URL は HTML fetch を行わず論文識別子を短絡検出する", async () => {
    const fetchFn = vi.fn<typeof fetch>();

    const arxivResult = await extractFromUrl("https://arxiv.org/pdf/1706.03762v7.pdf", { fetchFn });
    expect(arxivResult.kind).toBe("paper_identifier");
    if (arxivResult.kind === "paper_identifier") {
      expect(arxivResult.identifiers.arxivId).toBe("1706.03762");
    }

    const doiResult = await extractFromUrl("https://doi.org/10.1038/nature14539", { fetchFn });
    expect(doiResult.kind).toBe("paper_identifier");
    if (doiResult.kind === "paper_identifier") {
      expect(doiResult.identifiers.doi).toBe("10.1038/nature14539");
    }

    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("HTML 応答からシード概念と前提 DAG を生成する", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => {
      return new Response(samples.sampleArticleHtml, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });

    const result = await extractFromUrl("https://example.com/post", { fetchFn });
    expect(result.kind).toBe("article");
    if (result.kind === "article") {
      expect(result.title).toBe("自己注意機構の解説");
      expect(result.seedConcepts.map((c) => c.label)).toContain("Transformer");
      expect(result.dag.nodes.length).toBeGreaterThanOrEqual(2);
      expect(result.dag.edges.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("CORS 拒否（TypeError）時はテキスト貼り付け / PDF 選択のフォールバック案内を返す", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });

    const htmlCors = await extractFromUrl("https://blocked.example.com/article", { fetchFn });
    expect(htmlCors.kind).toBe("cors_fallback");
    if (htmlCors.kind === "cors_fallback") {
      expect(htmlCors.reason).toBe("cors");
      expect(htmlCors.recommendedMode).toBe("text");
      expect(htmlCors.message).toContain("CORS");
    }

    const pdfCors = await extractFromUrl("https://blocked.example.com/paper.pdf", { fetchFn });
    expect(pdfCors.kind).toBe("cors_fallback");
    if (pdfCors.kind === "cors_fallback") {
      expect(pdfCors.recommendedMode).toBe("pdf");
    }
  });

  it("application/pdf 応答・HTTP エラー・非 http(s) URL を適切に分類する", async () => {
    const pdfFetch = vi.fn<typeof fetch>(async () => {
      return new Response("binary", {
        status: 200,
        headers: { "content-type": "application/pdf" },
      });
    });
    const pdfResult = await extractFromUrl("https://example.com/doc", { fetchFn: pdfFetch });
    expect(pdfResult.kind).toBe("pdf_url");

    const errFetch = vi.fn<typeof fetch>(async () => new Response("nope", { status: 403 }));
    const errResult = await extractFromUrl("https://example.com/secret", { fetchFn: errFetch });
    expect(errResult.kind).toBe("fetch_error");
    if (errResult.kind === "fetch_error") {
      expect(errResult.reason).toBe("http_error");
      expect(errResult.status).toBe(403);
    }

    const invalidResult = await extractFromUrl("javascript:alert(1)");
    expect(invalidResult.kind).toBe("fetch_error");
    if (invalidResult.kind === "fetch_error") {
      expect(invalidResult.reason).toBe("invalid_url");
    }
  });

  it("response.text() 読み取り中のタイムアウト・切断でも未処理例外にせず構造化結果を返す", async () => {
    const streamTimeoutFetch = vi.fn<typeof fetch>(async (_input, init) => {
      return {
        ok: true,
        status: 200,
        type: "basic",
        headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
        text: () =>
          new Promise<string>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => {
                const err = new Error("Aborted");
                err.name = "AbortError";
                reject(err);
              },
              { once: true },
            );
          }),
      } as unknown as Response;
    });

    const timeoutResult = await extractFromUrl("https://slow.example.com/article", {
      fetchFn: streamTimeoutFetch,
      timeoutMs: 20,
    });
    expect(timeoutResult.kind).toBe("fetch_error");
    if (timeoutResult.kind === "fetch_error") {
      expect(timeoutResult.reason).toBe("timeout");
    }

    const streamDisconnectFetch = vi.fn<typeof fetch>(async () => {
      return {
        ok: true,
        status: 200,
        type: "basic",
        headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
        text: async () => {
          throw new TypeError("network error");
        },
      } as unknown as Response;
    });

    const disconnectResult = await extractFromUrl("https://drop.example.com/article", {
      fetchFn: streamDisconnectFetch,
    });
    expect(disconnectResult.kind).toBe("cors_fallback");
    if (disconnectResult.kind === "cors_fallback") {
      expect(disconnectResult.reason).toBe("cors");
    }
  });
});
