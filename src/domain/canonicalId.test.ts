import { describe, expect, it } from "vitest";
import {
  getCanonicalIdNamespace,
  isCanonicalId,
  normalizeCustomSlug,
  normalizeOpenAlexWorkId,
  normalizeWikipediaId,
  normalizeWikidataId,
  resolveCanonicalId,
  toCustomCanonicalId,
} from "./canonicalId";
import { CanonicalIdSchema } from "./schema";

describe("isCanonicalId / getCanonicalIdNamespace", () => {
  it("4種類の名前空間を正しく判定する", () => {
    expect(isCanonicalId("wd:Q1039404")).toBe(true);
    expect(getCanonicalIdNamespace("wd:Q1039404")).toBe("wd");

    expect(isCanonicalId("openalex:W2626778328")).toBe(true);
    expect(getCanonicalIdNamespace("openalex:W2626778328")).toBe("openalex");

    expect(isCanonicalId("wiki:ja:注意機構")).toBe(true);
    expect(getCanonicalIdNamespace("wiki:ja:注意機構")).toBe("wiki");

    expect(isCanonicalId("custom:自己注意機構")).toBe(true);
    expect(getCanonicalIdNamespace("custom:自己注意機構")).toBe("custom");
  });

  it("不正な文字列に対して false を返す", () => {
    expect(isCanonicalId("invalid:123")).toBe(false);
    expect(isCanonicalId("wiki:ja:   ")).toBe(false);
    expect(isCanonicalId("custom:")).toBe(false);
  });
});

describe("normalizeWikidataId", () => {
  it.each([
    ["Q1039404", "wd:Q1039404"],
    ["  q42  ", "wd:Q42"],
    ["wd:Q1039404", "wd:Q1039404"],
    ["WD:q99", "wd:Q99"],
    ["https://www.wikidata.org/wiki/Q1039404", "wd:Q1039404"],
    ["http://wikidata.org/entity/q12345", "wd:Q12345"],
  ])("Wikidata ID を正規化する: %s -> %s", (input, expected) => {
    const result = normalizeWikidataId(input);
    expect(result).toBe(expected);
    expect(CanonicalIdSchema.safeParse(result).success).toBe(true);
  });

  it.each(["", "12345", "Q", "P123", "https://example.com/Q123"])(
    "不正な Wikidata ID に対して null を返す: %s",
    (input) => {
      expect(normalizeWikidataId(input)).toBeNull();
    },
  );
});

describe("normalizeOpenAlexWorkId", () => {
  it.each([
    ["W2626778328", "openalex:W2626778328"],
    ["  w123  ", "openalex:W123"],
    ["openalex:W2626778328", "openalex:W2626778328"],
    ["OPENALEX:w456", "openalex:W456"],
    ["https://openalex.org/W2626778328", "openalex:W2626778328"],
    ["https://api.openalex.org/works/w2626778328", "openalex:W2626778328"],
  ])("OpenAlex Work ID を正規化する: %s -> %s", (input, expected) => {
    const result = normalizeOpenAlexWorkId(input);
    expect(result).toBe(expected);
    expect(CanonicalIdSchema.safeParse(result).success).toBe(true);
  });

  it.each(["", "2626778328", "W", "A123", "https://example.com/W123"])(
    "不正な OpenAlex Work ID に対して null を返す: %s",
    (input) => {
      expect(normalizeOpenAlexWorkId(input)).toBeNull();
    },
  );
});

describe("normalizeWikipediaId", () => {
  it("言語コードを小文字化し、タイトルの連続空白をアンダースコアへ置換する", () => {
    expect(normalizeWikipediaId("JA", "  注意機構  ")).toBe("wiki:ja:注意機構");
    expect(normalizeWikipediaId("en", "Linear  algebra")).toBe("wiki:en:Linear_algebra");
    expect(normalizeWikipediaId("Simple", "Neural network")).toBe("wiki:simple:Neural_network");
    expect(normalizeWikipediaId("zh-yue", "線性代數")).toBe("wiki:zh-yue:線性代數");
  });

  it("不正な言語コードや空タイトルに対して null を返す", () => {
    expect(normalizeWikipediaId("a", "Title")).toBeNull();
    expect(normalizeWikipediaId("en_US", "Title")).toBeNull();
    expect(normalizeWikipediaId("ja", "   ")).toBeNull();
    expect(normalizeWikipediaId("", "Title")).toBeNull();
  });
});

describe("normalizeCustomSlug / toCustomCanonicalId", () => {
  it("日本語・NFKC・記号混在・ハイフン/アンダースコアを正規化する", () => {
    expect(normalizeCustomSlug("自己注意機構")).toBe("自己注意機構");
    expect(normalizeCustomSlug("Ｔｒａｎｓｆｏｒｍｅｒ　ﾃｽﾄ１")).toBe("transformer_テスト1");
    expect(normalizeCustomSlug("Attention (ML): 2017!")).toBe("attention_ml_2017");
    expect(normalizeCustomSlug("Scaled Dot-Product_Attention")).toBe(
      "scaled_dot-product_attention",
    );
    expect(normalizeCustomSlug("___leading---and---trailing___")).toBe("leading---and---trailing");
    expect(toCustomCanonicalId("自己注意機構")).toBe("custom:自己注意機構");
    expect(toCustomCanonicalId("Ｔｒａｎｓｆｏｒｍｅｒ　ﾃｽﾄ１")).toBe("custom:transformer_テスト1");
  });

  it("記号・絵文字のみでスラッグが空になる場合は決定論的ハッシュへフォールバックする", () => {
    const first = toCustomCanonicalId("!!!???");
    const second = toCustomCanonicalId("!!!???");
    const other = toCustomCanonicalId("∑∏");

    expect(first).toMatch(/^custom:hash_[0-9a-f]{8}$/);
    expect(first).toBe(second);
    expect(other).toMatch(/^custom:hash_[0-9a-f]{8}$/);
    expect(other).not.toBe(first);
    expect(isCanonicalId(first ?? "")).toBe(true);
    expect(isCanonicalId(other ?? "")).toBe(true);
  });

  it("空文字または空白のみに対して null を返す", () => {
    expect(normalizeCustomSlug("   ")).toBeNull();
    expect(normalizeCustomSlug("!!!")).toBeNull();
    expect(toCustomCanonicalId("")).toBeNull();
    expect(toCustomCanonicalId("   ")).toBeNull();
  });
});

describe("resolveCanonicalId", () => {
  it("wd > openalex > wiki > custom の4段階優先度で解決する", () => {
    expect(
      resolveCanonicalId({
        wikidataQid: "Q1039404",
        openAlexWorkId: "W2626778328",
        wikipedia: { lang: "ja", title: "注意機構" },
        label: "注意機構",
      }),
    ).toBe("wd:Q1039404");

    expect(
      resolveCanonicalId({
        wikidataQid: "invalid",
        openAlexWorkId: "https://openalex.org/W2626778328",
        wikipedia: { lang: "ja", title: "注意機構" },
        label: "Attention Is All You Need",
      }),
    ).toBe("openalex:W2626778328");

    expect(
      resolveCanonicalId({
        wikidataQid: null,
        openAlexWorkId: "bad",
        wikipedia: { lang: "zh-yue", title: "線性代數" },
        label: "線形代数",
      }),
    ).toBe("wiki:zh-yue:線性代數");

    expect(
      resolveCanonicalId({
        wikidataQid: null,
        openAlexWorkId: null,
        wikipedia: { lang: "ja", title: "   " },
        label: "自己注意機構",
      }),
    ).toBe("custom:自己注意機構");
  });

  it("すべての候補が空または不正な場合は例外を送出する", () => {
    expect(() => resolveCanonicalId({})).toThrow("Canonical ID");
    expect(() =>
      resolveCanonicalId({
        wikidataQid: "bad",
        openAlexWorkId: "bad",
        wikipedia: { lang: "x", title: "" },
        label: "   ",
      }),
    ).toThrow("Canonical ID");
  });
});
