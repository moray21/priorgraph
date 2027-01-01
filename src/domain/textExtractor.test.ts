import { describe, expect, it } from "vitest";
import samples from "../fixtures/extractor/samples.json";
import { normalizeDag } from "./dag";
import { PrerequisiteEdgeSchema } from "./schema";
import { buildArticleSeedDag, extractSeedConceptsFromText } from "./textExtractor";

describe("extractSeedConceptsFromText", () => {
  it("日本語記事テキストからストップワード・URL を除いた日英シード概念を決定論的に抽出する", () => {
    const concepts = extractSeedConceptsFromText(samples.japaneseArticleText, { limit: 12 });
    expect(concepts.length).toBeGreaterThanOrEqual(5);
    expect(concepts.length).toBeLessThanOrEqual(12);

    const labels = concepts.map((c) => c.label);
    expect(labels).toContain("Transformer");
    expect(labels).toContain("自己注意機構");
    expect(labels).toContain("Self-Attention");
    expect(labels).not.toContain("こと");
    expect(labels).not.toContain("です");
    expect(labels).not.toContain("https");
    expect(labels.every((label) => !/^[ぁ-んー]+$/.test(label))).toBe(true);

    // 同一入力で常に完全一致する順序・スコア
    const secondRun = extractSeedConceptsFromText(samples.japaneseArticleText, { limit: 12 });
    expect(secondRun).toEqual(concepts);
  });

  it("重複排除と英語大文字表記優先を行う", () => {
    const concepts = extractSeedConceptsFromText("transformer と Transformer と self-attention");
    expect(concepts.map((c) => c.label)).toEqual(["Transformer", "self-attention"]);
    expect(concepts[0]?.count).toBe(2);
    expect(concepts[0]?.script).toBe("en");
  });

  it("空文字・記号のみ・ストップワードのみの場合は空配列を返す", () => {
    expect(extractSeedConceptsFromText("   ... 12345 これは です ます ")).toEqual([]);
  });
});

describe("buildArticleSeedDag", () => {
  it("日本語記事シード概念から循環・自己ループのない前提 DAG を生成する", () => {
    const concepts = extractSeedConceptsFromText(samples.japaneseArticleText, { limit: 10 });
    const dag = buildArticleSeedDag(concepts, { targetTitle: "Transformer 入門記事" });

    expect(dag.nodes.length).toBeGreaterThanOrEqual(2);
    expect(dag.nodes.some((n) => n.id === dag.targetNodeId && n.isTarget)).toBe(true);
    expect(dag.edges.length).toBeGreaterThanOrEqual(1);
    expect(dag.removedCycleEdges).toEqual([]);

    for (const edge of dag.edges) {
      expect(PrerequisiteEdgeSchema.safeParse(edge).success).toBe(true);
      expect(edge.target).toBe(dag.targetNodeId);
    }

    const renormalized = normalizeDag(dag.nodes, dag.edges);
    expect(renormalized.removedCycleEdges).toEqual([]);
    expect(renormalized.removedTransitiveEdges).toEqual([]);
  });

  it("RefD コンセプトが渡された場合は buildRefdEdges を優先利用する", () => {
    const concepts = extractSeedConceptsFromText("行列積 自己注意機構", { limit: 5 });
    const dag = buildArticleSeedDag(concepts, {
      targetTitle: "自己注意機構",
      refdConcepts: [
        {
          id: "wd:Q2",
          title: "自己注意機構",
          leadLinks: ["行列積"],
          bodyLinks: ["行列積", "線形代数"],
        },
        {
          id: "wd:Q1",
          title: "行列積",
          leadLinks: [],
          bodyLinks: ["線形代数"],
        },
      ],
    });
    expect(dag.edges.some((e) => e.evidence === "refd")).toBe(true);

    // 直接リンクが無いペアにはスコア順位由来の toc_order エッジを生成しない
    const noLinkDag = buildArticleSeedDag(concepts, {
      targetTitle: "自己注意機構",
      refdConcepts: [
        { id: "wd:Q1", title: "行列積", leadLinks: [], bodyLinks: [] },
        { id: "wd:Q2", title: "自己注意機構", leadLinks: [], bodyLinks: [] },
      ],
    });
    expect(noLinkDag.edges).toEqual([]);
  });

  it("シード概念と目標タイトルの両方が空なら例外を送出する", () => {
    expect(() => buildArticleSeedDag([])).toThrow();
  });
});
