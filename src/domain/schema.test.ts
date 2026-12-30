import { describe, expect, it } from "vitest";
import {
  ApiCacheEntrySchema,
  CanonicalIdSchema,
  ConceptNodeSchema,
  DriveKnownConceptsFileSchema,
  HttpUrlSchema,
  IsoDateTimeSchema,
  KnownConceptSchema,
  PriorGraphSchema,
  PrerequisiteEdgeSchema,
  SCHEMA_VERSION,
} from "./schema";

const SAMPLE_TIMESTAMP = "2026-12-29T12:00:00.000Z";
const SAMPLE_UUID = "550e8400-e29b-41d4-a716-446655440000";

describe("HttpUrlSchema", () => {
  it.each([
    "https://example.com",
    "http://example.com/path?a=1#b",
    "HTTPS://EXAMPLE.COM/docs",
    "https://ja.wikipedia.org/wiki/%E6%B3%A8%E6%84%8F%E6%A9%9F%E6%A7%8B",
    "http://localhost:5173/test",
  ])("http/https URL を許可する: %s", (url) => {
    expect(HttpUrlSchema.safeParse(url).success).toBe(true);
  });

  it.each([
    "javascript:alert(1)",
    "JAVASCRIPT:void(0)",
    "data:text/html,<script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "ftp://example.com",
    "mailto:a@b.com",
    "//example.com",
    "/relative",
    "",
  ])("http/https 以外の URL を拒否する: %s", (url) => {
    expect(HttpUrlSchema.safeParse(url).success).toBe(false);
  });
});

describe("IsoDateTimeSchema", () => {
  it.each(["2026-12-29T12:00:00.000Z", "2026-12-29T12:00:00.500Z"])(
    "ミリ秒3桁の ISO 8601 UTC 日時を許可する: %s",
    (value) => {
      expect(IsoDateTimeSchema.safeParse(value).success).toBe(true);
    },
  );

  it.each(["2026-12-29T12:00:00Z", "2026-12-29T12:00:00.123456Z", "2026-12-29T12:00:00.000+09:00"])(
    "ミリ秒3桁 UTC 以外の日時を拒否する: %s",
    (value) => {
      expect(IsoDateTimeSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe("CanonicalIdSchema", () => {
  it.each([
    "wd:Q1039404",
    "openalex:W2626778328",
    "wiki:ja:注意機構",
    "wiki:simple:Linear_algebra",
    "wiki:zh-yue:線性代數",
    "custom:自己注意機構",
    "custom:my_custom_term",
    "custom:scaled-dot-product_2",
  ])("有効な Canonical ID を許可する: %s", (id) => {
    expect(CanonicalIdSchema.safeParse(id).success).toBe(true);
  });

  it.each([
    "wd:1039404",
    "wd:Q",
    "openalex:123",
    "wiki:EN:Test",
    "wiki:a:Test",
    "wiki:ja:",
    "wiki:ja:   ",
    "custom:",
    "custom:foo bar",
    "custom:foo/bar",
    "unknown:123",
  ])("不正な Canonical ID を拒否する: %s", (id) => {
    expect(CanonicalIdSchema.safeParse(id).success).toBe(false);
  });
});

describe("KnownConceptSchema", () => {
  it("status が known の正常データを許可する", () => {
    const valid = {
      canonicalId: "wd:Q1039404",
      label: "注意機構",
      aliases: ["Attention", "Self-Attention"],
      status: "known",
      updatedAt: SAMPLE_TIMESTAMP,
    };

    expect(KnownConceptSchema.safeParse(valid).success).toBe(true);
    expect(KnownConceptSchema.safeParse({ ...valid, deletedAt: null }).success).toBe(true);
    expect(KnownConceptSchema.safeParse({ ...valid, deletedAt: SAMPLE_TIMESTAMP }).success).toBe(
      true,
    );
  });

  it("status が learning の場合は拒否する", () => {
    const invalid = {
      canonicalId: "wd:Q1039404",
      label: "注意機構",
      aliases: [],
      status: "learning",
      updatedAt: SAMPLE_TIMESTAMP,
    };

    expect(KnownConceptSchema.safeParse(invalid).success).toBe(false);
  });

  it("タイムゾーンオフセット付き日時や空ラベルを拒否する", () => {
    expect(
      KnownConceptSchema.safeParse({
        canonicalId: "wd:Q1039404",
        label: "注意機構",
        aliases: [],
        status: "known",
        updatedAt: "2026-12-29T12:00:00+09:00",
      }).success,
    ).toBe(false);

    expect(
      KnownConceptSchema.safeParse({
        canonicalId: "wd:Q1039404",
        label: "",
        aliases: [],
        status: "known",
        updatedAt: SAMPLE_TIMESTAMP,
      }).success,
    ).toBe(false);
  });
});

describe("ConceptNodeSchema", () => {
  it("必須項目のみ・任意項目すべてありの両方を許可する", () => {
    const minimal = {
      id: "wd:Q1039404",
      label: "Attention",
      summary: "入力列の重要部分に重み付けを行う機構",
      whyNeeded: "Transformer の理解に不可欠",
      expanded: false,
      isTarget: false,
    };

    expect(ConceptNodeSchema.safeParse(minimal).success).toBe(true);
    expect(
      ConceptNodeSchema.safeParse({
        ...minimal,
        formulaLatex: "\\text{softmax}(QK^T/\\sqrt{d_k})V",
        sourceUrl: "https://en.wikipedia.org/wiki/Attention_(machine_learning)",
        depth: 0,
      }).success,
    ).toBe(true);
  });

  it("不正な sourceUrl や負・小数の depth を拒否する", () => {
    const base = {
      id: "wd:Q1039404",
      label: "Attention",
      summary: "",
      whyNeeded: "",
      expanded: false,
      isTarget: false,
    };

    expect(ConceptNodeSchema.safeParse({ ...base, sourceUrl: "javascript:alert(1)" }).success).toBe(
      false,
    );
    expect(ConceptNodeSchema.safeParse({ ...base, depth: -1 }).success).toBe(false);
    expect(ConceptNodeSchema.safeParse({ ...base, depth: 1.5 }).success).toBe(false);
  });
});

describe("PrerequisiteEdgeSchema", () => {
  it.each(["refd", "citation", "toc_order", "manual"])(
    "全 evidence と境界 weight を許可する: %s",
    (evidence) => {
      for (const weight of [0, 1]) {
        expect(
          PrerequisiteEdgeSchema.safeParse({
            id: "wd:Q1->wd:Q2",
            source: "wd:Q1",
            target: "wd:Q2",
            weight,
            evidence,
            reason: "前提概念",
          }).success,
        ).toBe(true);
      }
    },
  );

  it("範囲外の weight や不正な evidence を拒否する", () => {
    const base = {
      id: "wd:Q1->wd:Q2",
      source: "wd:Q1",
      target: "wd:Q2",
      weight: 0.5,
      evidence: "refd",
    };

    expect(PrerequisiteEdgeSchema.safeParse({ ...base, weight: -0.01 }).success).toBe(false);
    expect(PrerequisiteEdgeSchema.safeParse({ ...base, weight: 1.01 }).success).toBe(false);
    expect(PrerequisiteEdgeSchema.safeParse({ ...base, evidence: "unknown" }).success).toBe(false);
  });

  it("自己ループエッジ（source === target）を拒否する", () => {
    const result = PrerequisiteEdgeSchema.safeParse({
      id: "wd:Q1->wd:Q1",
      source: "wd:Q1",
      target: "wd:Q1",
      weight: 0.5,
      evidence: "manual",
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toContain("target");
    }
  });
});

describe("PriorGraphSchema", () => {
  const baseGraph = {
    schemaVersion: SCHEMA_VERSION,
    id: SAMPLE_UUID,
    title: "Transformer 入門",
    mode: "concept",
    sourceMeta: {
      inputType: "keyword",
      rawInput: "Transformer",
    },
    targetNodeId: "wd:Q1039404",
    nodes: [
      {
        id: "wd:Q1039404",
        label: "Transformer",
        summary: "注意機構に基づく深層学習モデル",
        whyNeeded: "到達目標",
        expanded: true,
        isTarget: true,
      },
    ],
    edges: [],
    pinned: false,
    createdAt: SAMPLE_TIMESTAMP,
    updatedAt: SAMPLE_TIMESTAMP,
  };

  it("4モードすべてと7種類の inputType を許可する", () => {
    for (const mode of ["concept", "paper", "article", "book"]) {
      expect(PriorGraphSchema.safeParse({ ...baseGraph, mode }).success).toBe(true);
    }

    for (const inputType of ["keyword", "doi", "arxiv", "url", "pdf", "text", "toc"]) {
      expect(
        PriorGraphSchema.safeParse({
          ...baseGraph,
          sourceMeta: { inputType },
        }).success,
      ).toBe(true);
    }
  });

  it("不正な schemaVersion・UUID・sourceMeta.url を拒否する", () => {
    expect(PriorGraphSchema.safeParse({ ...baseGraph, schemaVersion: 2 }).success).toBe(false);
    expect(PriorGraphSchema.safeParse({ ...baseGraph, id: "not-a-uuid" }).success).toBe(false);
    expect(
      PriorGraphSchema.safeParse({
        ...baseGraph,
        sourceMeta: { inputType: "url", url: "javascript:alert(1)" },
      }).success,
    ).toBe(false);
  });
});

describe("ApiCacheEntrySchema", () => {
  it("openalex / wikipedia と任意の payload を許可する", () => {
    for (const provider of ["openalex", "wikipedia"]) {
      for (const payload of [{ ok: true }, [1, 2, 3], null]) {
        expect(
          ApiCacheEntrySchema.safeParse({
            key: `${provider}:attention`,
            provider,
            payload,
            fetchedAt: SAMPLE_TIMESTAMP,
            expiresAt: "2027-01-12T12:00:00.000Z",
          }).success,
        ).toBe(true);
      }
    }
  });

  it("空 key・不正 provider・不正日時を拒否する", () => {
    const base = {
      key: "wikipedia:attention",
      provider: "wikipedia",
      payload: {},
      fetchedAt: SAMPLE_TIMESTAMP,
      expiresAt: "2027-01-12T12:00:00.000Z",
    };

    expect(ApiCacheEntrySchema.safeParse({ ...base, key: "" }).success).toBe(false);
    expect(ApiCacheEntrySchema.safeParse({ ...base, provider: "other" }).success).toBe(false);
    expect(ApiCacheEntrySchema.safeParse({ ...base, fetchedAt: "2026-12-29" }).success).toBe(false);
  });
});

describe("DriveKnownConceptsFileSchema", () => {
  const validConcept = {
    canonicalId: "wd:Q1039404",
    label: "注意機構",
    aliases: ["Attention"],
    status: "known",
    updatedAt: SAMPLE_TIMESTAMP,
  };

  it("正常な Drive 同期ファイルを許可する", () => {
    expect(
      DriveKnownConceptsFileSchema.safeParse({
        schemaVersion: SCHEMA_VERSION,
        updatedAt: SAMPLE_TIMESTAMP,
        items: {
          "wd:Q1039404": validConcept,
        },
      }).success,
    ).toBe(true);
  });

  it("items に不正なキーが含まれる場合は拒否する", () => {
    expect(
      DriveKnownConceptsFileSchema.safeParse({
        schemaVersion: SCHEMA_VERSION,
        updatedAt: SAMPLE_TIMESTAMP,
        items: {
          "invalid-key": validConcept,
        },
      }).success,
    ).toBe(false);
  });

  it("items のキーと値の canonicalId が一致しない場合は拒否する", () => {
    const result = DriveKnownConceptsFileSchema.safeParse({
      schemaVersion: SCHEMA_VERSION,
      updatedAt: SAMPLE_TIMESTAMP,
      items: {
        "wd:Q1039404": {
          ...validConcept,
          canonicalId: "wd:Q999999",
        },
      },
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(["items", "wd:Q1039404", "canonicalId"]);
    }
  });
});
