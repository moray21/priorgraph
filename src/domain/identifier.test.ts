import { describe, expect, it } from "vitest";
import {
  detectPaperIdentifiers,
  extractArxivIdFromText,
  extractDoiFromText,
  normalizeArxivId,
  normalizePdfTextForIdDetection,
} from "./identifier";

describe("normalizeArxivId", () => {
  it("新形式（4桁・5桁・バージョン付き・URL・arXiv DOI）を bare ID へ正規化する", () => {
    expect(normalizeArxivId("1706.03762")).toBe("1706.03762");
    expect(normalizeArxivId("arXiv:1706.03762v7")).toBe("1706.03762");
    expect(normalizeArxivId("0706.0001v2")).toBe("0706.0001");
    expect(normalizeArxivId("https://arxiv.org/abs/2401.00396v1")).toBe("2401.00396");
    expect(normalizeArxivId("https://export.arxiv.org/pdf/1706.03762v7.pdf?ref=1")).toBe(
      "1706.03762",
    );
    expect(normalizeArxivId("https://doi.org/10.48550/arXiv.1706.03762")).toBe("1706.03762");
    expect(normalizeArxivId("doi:10.48550/arxiv.2305.18290")).toBe("2305.18290");
  });

  it("旧形式（アーカイブ名・サブジェクトクラス付き・URL）を受理し正規化する", () => {
    expect(normalizeArxivId("hep-th/9901001")).toBe("hep-th/9901001");
    expect(normalizeArxivId("arXiv:HEP-TH/9901001v3")).toBe("hep-th/9901001");
    expect(normalizeArxivId("math.gt/0309136v1")).toBe("math.GT/0309136");
    expect(normalizeArxivId("https://www.arxiv.org/abs/quant-ph/0102034")).toBe("quant-ph/0102034");
  });

  it("不正な月・未知アーカイブ・非 ID 文字列を拒否する", () => {
    expect(normalizeArxivId("2413.00001")).toBeNull();
    expect(normalizeArxivId("2400.00001")).toBeNull();
    expect(normalizeArxivId("foo/9901001")).toBeNull();
    expect(normalizeArxivId("9107.1234")).toBeNull();
    expect(normalizeArxivId("not-an-arxiv-id")).toBeNull();
  });
});

describe("extractDoiFromText / extractArxivIdFromText / detectPaperIdentifiers", () => {
  it("PDF 改行・空白分断や末尾句読点・日本語直結を含んでも DOI を正確に抽出する", () => {
    const normalized = normalizePdfTextForIdDetection("DOI: 10.1038 / nature14539。\n参照");
    expect(normalized).toContain("10.1038/nature14539");
    expect(extractDoiFromText("詳細はhttps://doi.org/10.1145/3292500.3330919を参照。")).toEqual({
      doi: "10.1145/3292500.3330919",
      source: "doi_url",
    });
    expect(extractDoiFromText("doi: 10.1000/xyz123, next")).toEqual({
      doi: "10.1000/xyz123",
      source: "doi",
    });
  });

  it("10.48550/arXiv.<id> は DOI と arXiv ID の両方を検出する", () => {
    const detected = detectPaperIdentifiers("DOI: https://doi.org/10.48550/arXiv.1706.03762");
    expect(detected).toEqual({
      doi: "10.48550/arxiv.1706.03762",
      doiSource: "arxiv_doi",
      arxivId: "1706.03762",
      arxivSource: "arxiv_doi",
    });
  });

  it("文脈のない単なる小数を arXiv ID と誤検知しない", () => {
    expect(extractArxivIdFromText("温度は 1205.1234 ケルビンで測定された。")).toBeNull();
    expect(extractArxivIdFromText("preprint 1706.03762v5")).toEqual({
      arxivId: "1706.03762",
      source: "arxiv_id",
    });
    expect(extractArxivIdFromText("参照: hep-th/9901001")).toEqual({
      arxivId: "hep-th/9901001",
      source: "arxiv_id",
    });
  });

  it("DOI も arXiv ID も無い通常テキストでは空オブジェクトを返す", () => {
    expect(detectPaperIdentifiers("これは日本語の技術記事テキストです。")).toEqual({});
  });
});
