import { describe, expect, it, vi } from "vitest";
import samples from "../fixtures/extractor/samples.json";
import {
  extractFromPdfBytes,
  PdfExtractionError,
  resolveDefaultPdfCMapUrl,
  type PdfDocumentLike,
} from "./pdfExtractor";

function createMockPdfDoc(
  pages: readonly string[],
  title?: string,
): {
  doc: PdfDocumentLike;
  destroy: ReturnType<typeof vi.fn>;
} {
  const destroy = vi.fn(async () => undefined);
  const doc: PdfDocumentLike = {
    numPages: pages.length,
    getPage: vi.fn(async (pageNumber: number) => {
      const text = pages[pageNumber - 1] ?? "";
      return {
        getTextContent: async () => ({
          items: text.split("\n").map((line) => ({ str: line, hasEOL: true })),
        }),
      };
    }),
    getMetadata: title
      ? async () => ({
          info: { Title: title },
        })
      : undefined,
    destroy,
  };
  return { doc, destroy };
}

describe("resolveDefaultPdfCMapUrl", () => {
  it("BASE_URL 配下の pdfjs/cmaps/ を返す", () => {
    const url = resolveDefaultPdfCMapUrl();
    expect(url.endsWith("/pdfjs/cmaps/")).toBe(true);
  });
});

describe("extractFromPdfBytes", () => {
  it("先頭 2 ページから DOI / arXiv ID を自動検出し paper モードを返す（CMap オプション付き）", async () => {
    const { doc, destroy } = createMockPdfDoc(samples.paperPdfWithDoiPages);
    const loadDocument = vi.fn(async () => doc);

    const result = await extractFromPdfBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
      loadDocument,
      cMapUrl: "/priorgraph/pdfjs/cmaps/",
    });

    expect(loadDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        cMapUrl: "/priorgraph/pdfjs/cmaps/",
        cMapPacked: true,
      }),
    );
    expect(result.kind).toBe("paper_identifier");
    if (result.kind === "paper_identifier") {
      expect(result.mode).toBe("paper");
      expect(result.identifiers.doi).toBe("10.48550/arxiv.1706.03762");
      expect(result.identifiers.arxivId).toBe("1706.03762");
    }
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("ID 未ヒット時は記事モードへフォールバックし、日本語シード概念と前提 DAG を生成する", async () => {
    const { doc, destroy } = createMockPdfDoc(
      samples.japanesePdfFallbackPages,
      "量子計算入門スライド",
    );
    const result = await extractFromPdfBytes(new Uint8Array([1, 2, 3]), {
      loadDocument: async () => doc,
      fileName: "quantum-intro.pdf",
    });

    expect(result.kind).toBe("article_fallback");
    if (result.kind === "article_fallback") {
      expect(result.mode).toBe("article");
      expect(result.title).toBe("量子計算入門スライド");
      expect(result.extractedPages).toBe(3);
      expect(result.truncated).toBe(false);
      expect(result.seedConcepts.map((c) => c.label)).toContain("量子ゲート");
      expect(result.dag.nodes.length).toBeGreaterThanOrEqual(2);
      expect(result.dag.edges.length).toBeGreaterThanOrEqual(1);
      expect(result.dag.removedCycleEdges).toEqual([]);
    }
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("暗号化・破損・テキスト層なし・キャンセルを構造化エラーコードへ分類する", async () => {
    const passwordErr = new Error("No password given");
    passwordErr.name = "PasswordException";
    await expect(
      extractFromPdfBytes(new Uint8Array([1]), {
        loadDocument: async () => {
          throw passwordErr;
        },
      }),
    ).rejects.toMatchObject({ code: "encrypted" });

    const invalidErr = new Error("Invalid PDF structure");
    invalidErr.name = "InvalidPDFException";
    await expect(
      extractFromPdfBytes(new Uint8Array([1]), {
        loadDocument: async () => {
          throw invalidErr;
        },
      }),
    ).rejects.toMatchObject({ code: "invalid_pdf" });

    const emptyDoc = createMockPdfDoc(["   ", ""]);
    await expect(
      extractFromPdfBytes(new Uint8Array([1]), {
        loadDocument: async () => emptyDoc.doc,
      }),
    ).rejects.toMatchObject({ code: "no_text_layer" });
    expect(emptyDoc.destroy).toHaveBeenCalledTimes(1);

    const controller = new AbortController();
    controller.abort();
    await expect(
      extractFromPdfBytes(new Uint8Array([1]), {
        signal: controller.signal,
        loadDocument: async () => createMockPdfDoc(["hello"]).doc,
      }),
    ).rejects.toBeInstanceOf(PdfExtractionError);

    // ロード中に外部 signal が abort され、pdfjs 側が汎用 Error で reject した場合も aborted に分類される
    const midLoadController = new AbortController();
    await expect(
      extractFromPdfBytes(new Uint8Array([1]), {
        signal: midLoadController.signal,
        loadDocument: async () => {
          midLoadController.abort();
          throw new Error("Worker was destroyed");
        },
      }),
    ).rejects.toMatchObject({ code: "aborted" });
  });
});
