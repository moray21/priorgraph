import { describe, expect, it } from "vitest";
import refdGraphFixture from "../fixtures/wikipedia/refdGraph.json";
import revisionsBatchFixture from "../fixtures/wikipedia/revisionsBatch.json";
import type { CanonicalId } from "./schema";
import {
  REFD_MIN_WEIGHT,
  REFD_STUB_SMOOTHING,
  buildRefdEdges,
  extractWikiLinks,
  normalizeWikiTitle,
  scoreRefdPair,
  type RefdConceptInput,
} from "./refd";

describe("normalizeWikiTitle", () => {
  it("空白・アンダースコア・アンカー・先頭ASCII小文字を正規化する", () => {
    expect(normalizeWikiTitle("  linear   algebra#History ")).toBe("Linear_algebra");
    expect(normalizeWikiTitle("matrix_(mathematics)")).toBe("Matrix_(mathematics)");
    expect(normalizeWikiTitle("注意機構#定義")).toBe("注意機構");
    expect(normalizeWikiTitle("Re:ゼロから始める異世界生活")).toBe("Re:ゼロから始める異世界生活");
    expect(normalizeWikiTitle("   #only-anchor  ")).toBe("");
  });
});

describe("extractWikiLinks", () => {
  it("revisionsBatch フィクスチャの wikitext からノイズと終端セクションを除いて抽出する", () => {
    const pcaPage = revisionsBatchFixture.query.pages[0];
    const wikitext = pcaPage.revisions?.[0]?.slots.main.content ?? "";

    const result = extractWikiLinks(wikitext, {
      selfTitle: pcaPage.title,
      aliasTitles: ["PCA", "Self link"],
    });

    expect(result.leadLinks).toEqual(["Linear_algebra", "Matrix_(mathematics)"]);
    expect(result.bodyLinks).toEqual([
      "Covariance_matrix",
      "Eigenvalues_and_eigenvectors",
      "Linear_algebra",
      "Matrix_(mathematics)",
    ]);
  });

  it("コロンを含む一般記事タイトルを保持しつつ、名前空間・言語間リンク・自己リンクを除外する", () => {
    const wikitext = [
      "[[Re:ゼロから始める異世界生活]] [[2001: A Space Odyssey]]",
      "[[en:Matrix]] [[zh-yue:線性代數]] [[simple:Vector]]",
      "[[カテゴリ:数学]] [[ファイル:Sample.png]] [[Template:Infobox]] [[Help:Contents]]",
      "[[#Local section]] [[:Category:Math]] [[Self]]",
    ].join(" ");

    const result = extractWikiLinks(wikitext, { selfTitle: "Self" });
    expect(result.leadLinks).toEqual(["2001:_A_Space_Odyssey", "Re:ゼロから始める異世界生活"]);
    expect(result.bodyLinks).toEqual(result.leadLinks);
  });

  it("レベル2見出しがない記事や終端セクションから始まる記事でも L_lead ⊆ L を満たす", () => {
    const leadOnly = extractWikiLinks("[[Vector space]] and [[Matrix]].");
    expect(leadOnly.leadLinks).toEqual(["Matrix", "Vector_space"]);
    expect(leadOnly.bodyLinks).toEqual(["Matrix", "Vector_space"]);

    const immediateTerminal = extractWikiLinks("== 関連項目 ==\n* [[Ignored]]");
    expect(immediateTerminal.leadLinks).toEqual([]);
    expect(immediateTerminal.bodyLinks).toEqual([]);
  });
});

describe("scoreRefdPair", () => {
  const concepts = refdGraphFixture.concepts as RefdConceptInput[];
  const byId = new Map(concepts.map((concept) => [concept.id, concept]));

  it("基礎概念 -> 応用概念の向きをリード・本文リンクと非対称包含率で正しく判定する", () => {
    const linearAlgebra = byId.get("wd:Q82571" as CanonicalId)!;
    const matrix = byId.get("wd:Q44337" as CanonicalId)!;

    const score = scoreRefdPair(linearAlgebra, matrix);
    expect(score.gatePassed).toBe(true);
    expect(score.bLeadLinksA).toBe(true);
    expect(score.aLeadLinksB).toBe(false);
    expect(score.asymmetricCoverage).toBeGreaterThan(0);
    expect(score.direction).toBe("a_to_b");
    expect(score.evidence).toBe("refd");
    expect(score.weight).toBeGreaterThanOrEqual(REFD_MIN_WEIGHT);
    expect(score.weight).toBeLessThanOrEqual(1);
  });

  it("スタブ記事の包含率分母に +10 のスムージングを適用する", () => {
    const stubA: RefdConceptInput = {
      id: "wiki:en:Stub_a",
      title: "Stub_a",
      leadLinks: ["Shared"],
      bodyLinks: ["Shared"],
    };
    const stubB: RefdConceptInput = {
      id: "wiki:en:Stub_b",
      title: "Stub_b",
      leadLinks: ["Stub_a"],
      bodyLinks: ["Stub_a", "Shared"],
    };

    const score = scoreRefdPair(stubA, stubB);
    // overlapCount = 1 ("Shared"), |L(A)| = 1, |L(B)| = 2
    expect(score.coverageAInB).toBeCloseTo(1 / (1 + REFD_STUB_SMOOTHING), 10);
    expect(score.coverageBInA).toBeCloseTo(1 / (2 + REFD_STUB_SMOOTHING), 10);
  });

  it("直接リンクも目次順ヒントもないペアは共通リンクが多くてもゲートで除外する", () => {
    const linearAlgebra = byId.get("wd:Q82571" as CanonicalId)!;
    const unlinked = byId.get("wiki:en:Unlinked_overlap" as CanonicalId)!;

    const score = scoreRefdPair(linearAlgebra, unlinked);
    expect(score.overlapCount).toBeGreaterThan(0);
    expect(score.gatePassed).toBe(false);
    expect(score.direction).toBeNull();
    expect(score.weight).toBe(0);
    expect(score.evidence).toBeNull();
  });

  it("直接リンクがなくても目次順ヒントがあればゲートを通過し evidence=toc_order となる", () => {
    const linearAlgebra = byId.get("wd:Q82571" as CanonicalId)!;
    const unlinked = byId.get("wiki:en:Unlinked_overlap" as CanonicalId)!;

    const score = scoreRefdPair(linearAlgebra, unlinked, { tocOrderHint: 1 });
    expect(score.gatePassed).toBe(true);
    expect(score.direction).toBe("a_to_b");
    expect(score.evidence).toBe("toc_order");
    expect(score.weight).toBeGreaterThan(0);
  });

  it("個別項を早期クリップせず未クリップで合算後に最終クリップする", () => {
    // B のリードと本文に A があり（+0.65）、目次順も A -> B（+0.25）で、
    // さらに逆向き A のリードに B がある（-0.45）かつ本文にも B（-0.20）のケース。
    // 早期クリップすると逆方向打ち消しが壊れるが、未クリップ合算では正確に相殺される。
    const conceptA: RefdConceptInput = {
      id: "wiki:en:Concept_a",
      title: "Concept_a",
      leadLinks: ["Concept_b", "Common_1", "Common_2"],
      bodyLinks: ["Concept_b", "Common_1", "Common_2"],
    };
    const conceptB: RefdConceptInput = {
      id: "wiki:en:Concept_b",
      title: "Concept_b",
      leadLinks: ["Concept_a", "Common_1", "Common_2"],
      bodyLinks: ["Concept_a", "Common_1", "Common_2", "Extra_1", "Extra_2", "Extra_3"],
    };

    const score = scoreRefdPair(conceptA, conceptB, { tocOrderHint: 1 });
    const expectedCoverageDiff = 2 / (3 + 10) - 2 / (6 + 10);
    const expectedRaw = 0 + 0 + expectedCoverageDiff * 0.35 + 1 * 0.25;
    expect(score.rawDirectionScore).toBeCloseTo(expectedRaw, 10);
    expect(score.directionScore).toBeCloseTo(expectedRaw, 10);
    expect(score.weight).toBeCloseTo(Math.abs(expectedRaw), 10);
  });

  it("合算スコアが 1.0 を超える場合のみ最終段階で [0, 1] へクリップする", () => {
    const conceptA: RefdConceptInput = {
      id: "wiki:en:Base",
      title: "Base",
      leadLinks: ["C1", "C2", "C3"],
      bodyLinks: ["C1", "C2", "C3"],
    };
    const conceptB: RefdConceptInput = {
      id: "wiki:en:Advanced",
      title: "Advanced",
      leadLinks: ["Base", "C1", "C2", "C3"],
      bodyLinks: ["Base", "C1", "C2", "C3", ...Array.from({ length: 20 }, (_, i) => `Detail_${i}`)],
    };

    const score = scoreRefdPair(conceptA, conceptB, {
      tocOrderHint: 1,
      weights: { leadLink: 0.6, bodyLink: 0.3, asymmetricCoverage: 0.4, tocOrder: 0.4 },
    });
    expect(score.rawDirectionScore).toBeGreaterThan(1);
    expect(score.directionScore).toBe(1);
    expect(score.weight).toBe(1);
  });
});

describe("buildRefdEdges", () => {
  const concepts = refdGraphFixture.concepts as RefdConceptInput[];

  it("入力配列の並び順に依存しない決定論的な前提エッジ配列を生成する", () => {
    const forward = buildRefdEdges(concepts);
    const reversed = buildRefdEdges([...concepts].reverse());

    expect(reversed).toEqual(forward);
    expect(forward.some((edge) => edge.id === "wd:Q82571->wd:Q44337")).toBe(true);
    expect(forward.some((edge) => edge.id === "wd:Q190524->wd:Q2873")).toBe(true);
    // 直接リンクがない Unlinked_overlap はエッジに含まれない
    expect(
      forward.some(
        (edge) =>
          edge.source === "wiki:en:Unlinked_overlap" || edge.target === "wiki:en:Unlinked_overlap",
      ),
    ).toBe(false);
  });

  it("tocOrderIndex 指定時は目次順ヒントのみのペアを evidence=toc_order で追加する", () => {
    const tocOrderIndex = new Map<CanonicalId, number>([
      ["wd:Q82571", 1],
      ["wiki:en:Unlinked_overlap", 2],
    ]);

    const edges = buildRefdEdges(concepts, { tocOrderIndex });
    const tocEdge = edges.find((edge) => edge.id === "wd:Q82571->wiki:en:Unlinked_overlap");
    expect(tocEdge).toBeDefined();
    expect(tocEdge?.evidence).toBe("toc_order");
  });

  it("重複する Canonical ID が含まれる場合は例外を送出する", () => {
    const duplicated = [concepts[0], concepts[0]];
    expect(() => buildRefdEdges(duplicated)).toThrow("概念 ID が重複しています");
  });
});
