import { describe, expect, it } from "vitest";
import { parseShareTargetSearch, stripShareTargetParamsFromUrl } from "./shareTarget";

describe("shareTarget", () => {
  it("共有パラメータが空の場合は null を返す", () => {
    expect(parseShareTargetSearch("")).toBeNull();
    expect(parseShareTargetSearch("?foo=bar")).toBeNull();
    expect(parseShareTargetSearch("?title=%20&text=&url=")).toBeNull();
  });

  it("DOI URL や arXiv URL を論文モードへ振り分ける", () => {
    expect(
      parseShareTargetSearch("?url=https%3A%2F%2Fdoi.org%2F10.1038%2Fs41586-021-03819-2"),
    ).toEqual({
      mode: "paper",
      paperIdentifier: "10.1038/s41586-021-03819-2",
    });

    expect(
      parseShareTargetSearch(
        "?title=Attention%20Is%20All%20You%20Need&url=https%3A%2F%2Farxiv.org%2Fabs%2F1706.03762v7",
      ),
    ).toEqual({
      mode: "paper",
      paperIdentifier: "1706.03762",
    });
  });

  it("Android 共有のように text 内に含まれた URL も抽出して振り分ける", () => {
    expect(
      parseShareTargetSearch(
        "?title=解説記事&text=参考リンク%20https%3A%2F%2Fexample.com%2Farticle%2Ftransformer。",
      ),
    ).toEqual({
      mode: "article",
      articleInputKind: "url",
      articleUrl: "https://example.com/article/transformer",
    });

    expect(
      parseShareTargetSearch("?text=読んでる論文%20https%3A%2F%2Farxiv.org%2Fpdf%2F2301.00001.pdf"),
    ).toEqual({
      mode: "paper",
      paperIdentifier: "2301.00001",
    });
  });

  it("一般 URL 共有時は title/text に DOI が混ざっていても記事 URL モードを優先する", () => {
    expect(
      parseShareTargetSearch(
        "?title=10.1038%2Fs41586-021-03819-2%20の解説&url=https%3A%2F%2Fblog.example.com%2Freview",
      ),
    ).toEqual({
      mode: "article",
      articleInputKind: "url",
      articleUrl: "https://blog.example.com/review",
    });
  });

  it("URL が無く本文・タイトルのみの場合は記事テキスト貼付モードへ振り分ける", () => {
    expect(parseShareTargetSearch("?title=線形代数メモ&text=固有値と固有ベクトルの解説")).toEqual({
      mode: "article",
      articleInputKind: "text",
      articleTitle: "線形代数メモ",
      articleText: "固有値と固有ベクトルの解説",
    });

    expect(parseShareTargetSearch("?title=共有された見出しのみ")).toEqual({
      mode: "article",
      articleInputKind: "text",
      articleTitle: undefined,
      articleText: "共有された見出しのみ",
    });
  });

  it("javascript: 等の非 HTTP URL は URL モードとして採用しない", () => {
    expect(parseShareTargetSearch("?url=javascript%3Aalert(1)&text=メモ本文")).toEqual({
      mode: "article",
      articleInputKind: "text",
      articleTitle: undefined,
      articleText: "メモ本文",
    });
    expect(parseShareTargetSearch("?url=javascript%3Aalert(1)")).toBeNull();
    expect(parseShareTargetSearch("?url=not-a-valid-url")).toBeNull();
  });

  it("テキストのみに DOI が含まれる場合は論文モードへ振り分ける", () => {
    expect(parseShareTargetSearch("?text=doi%3A10.48550%2FarXiv.1706.03762")).toEqual({
      mode: "paper",
      paperIdentifier: "10.48550/arxiv.1706.03762",
    });
  });

  it("stripShareTargetParamsFromUrl は共有クエリのみ除去し他パラメータとハッシュを保持する", () => {
    expect(stripShareTargetParamsFromUrl("https://moray21.github.io/priorgraph/?foo=1")).toBeNull();
    expect(
      stripShareTargetParamsFromUrl(
        "https://moray21.github.io/priorgraph/?title=T&url=https%3A%2F%2Fexample.com&keep=1#section",
      ),
    ).toBe("/priorgraph/?keep=1#section");
    expect(
      stripShareTargetParamsFromUrl(
        "https://moray21.github.io/priorgraph/?text=hello&url=https%3A%2F%2Fexample.com",
      ),
    ).toBe("/priorgraph/");
  });
});
