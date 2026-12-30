import { describe, expect, it } from "vitest";
import { buildStudyPlan } from "../../domain/dag";
import type { CanonicalId, KnownConcept, PriorGraph } from "../../domain/schema";
import { SAMPLE_GRAPHS } from "../../fixtures/sampleGraphs";
import {
  buildKnownUsageMap,
  computeGraphProgress,
  filterAndSortHistoryGraphs,
  filterKnownConcepts,
  formatNodeAsMarkdown,
  getAdjacentNodes,
  isSafeHttpUrl,
  resolveKnownConceptInput,
} from "./rightPanelUtils";

describe("rightPanelUtils", () => {
  const transformer = SAMPLE_GRAPHS[0];
  const grover = SAMPLE_GRAPHS[1];

  describe("computeGraphProgress", () => {
    it("空グラフはすべて 0 を返す", () => {
      const emptyGraph: PriorGraph = {
        ...transformer,
        nodes: [],
        edges: [],
      };
      expect(computeGraphProgress(emptyGraph, new Set())).toEqual({
        total: 0,
        known: 0,
        pruned: 0,
        remainingSteps: 0,
        masteredCount: 0,
        masteredPercent: 0,
      });
    });

    it("既知ノード追加で逆方向 BFS 枝刈りと進捗率を正確に計算する", () => {
      expect(computeGraphProgress(transformer, new Set())).toEqual({
        total: 11,
        known: 0,
        pruned: 0,
        remainingSteps: 11,
        masteredCount: 0,
        masteredPercent: 0,
      });

      // Multi-Head Attention を既知にすると、その上流 6 ノード（Positional Encoding 迂回経路にない枝）が枝刈りされる
      const mhaKnown = computeGraphProgress(
        transformer,
        new Set<CanonicalId>(["custom:multi_head_attention"]),
      );
      expect(mhaKnown).toEqual({
        total: 11,
        known: 1,
        pruned: 6,
        remainingSteps: 4,
        masteredCount: 7,
        masteredPercent: 64,
      });

      // 目標ノードを既知にすると残り 0 ステップ・100% になる
      const targetKnown = computeGraphProgress(
        transformer,
        new Set<CanonicalId>([transformer.targetNodeId]),
      );
      expect(targetKnown.remainingSteps).toBe(0);
      expect(targetKnown.masteredPercent).toBe(100);
    });
  });

  describe("filterAndSortHistoryGraphs", () => {
    it("ピン留めと通常履歴を分離し、それぞれ updatedAt 降順・ID 昇順で並べる", () => {
      const pinnedOlder: PriorGraph = {
        ...grover,
        id: "11111111-1111-4111-8111-111111111103",
        pinned: true,
        updatedAt: "2026-01-12T00:00:00.000Z",
      };
      const pinnedNewer: PriorGraph = {
        ...transformer,
        id: "11111111-1111-4111-8111-111111111104",
        pinned: true,
        updatedAt: "2026-01-20T00:00:00.000Z",
      };
      const regularSameA: PriorGraph = {
        ...grover,
        id: "11111111-1111-4111-8111-111111111105",
        pinned: false,
        updatedAt: "2026-01-18T00:00:00.000Z",
      };
      const regularSameB: PriorGraph = {
        ...transformer,
        id: "11111111-1111-4111-8111-111111111106",
        pinned: false,
        updatedAt: "2026-01-18T00:00:00.000Z",
      };

      const grouped = filterAndSortHistoryGraphs(
        [regularSameB, pinnedOlder, regularSameA, pinnedNewer],
        "",
      );
      expect(grouped.pinned.map((g) => g.id)).toEqual([pinnedNewer.id, pinnedOlder.id]);
      expect(grouped.regular.map((g) => g.id)).toEqual([regularSameA.id, regularSameB.id]);
    });

    it("全角・半角や大文字小文字を正規化してタイトル・モード・DOI・ノード名に一致させる", () => {
      expect(
        filterAndSortHistoryGraphs([transformer, grover], "ＴＲＡＮＳＦＯＲＭＥＲ").regular.map(
          (g) => g.id,
        ),
      ).toEqual([transformer.id]);
      expect(
        filterAndSortHistoryGraphs([transformer, grover], "概念").regular.map((g) => g.id),
      ).toEqual([grover.id]);
      expect(
        filterAndSortHistoryGraphs([transformer, grover], "1706.03762").regular.map((g) => g.id),
      ).toEqual([transformer.id]);
      expect(
        filterAndSortHistoryGraphs([transformer, grover], "振幅増幅").regular.map((g) => g.id),
      ).toEqual([grover.id]);
    });
  });

  describe("filterKnownConcepts / buildKnownUsageMap", () => {
    const concepts: KnownConcept[] = [
      {
        canonicalId: "wd:Q82571",
        label: "線形代数（行列積・内積）",
        aliases: ["Linear Algebra", "custom:linear_algebra"],
        status: "known",
        updatedAt: "2026-01-20T00:00:00.000Z",
        deletedAt: null,
      },
      {
        canonicalId: "wd:Q999999",
        label: "カテゴリ理論",
        aliases: ["custom:word_embedding"],
        status: "known",
        updatedAt: "2026-01-19T00:00:00.000Z",
        deletedAt: null,
      },
    ];

    it("ラベル・Canonical ID・別名で絞り込める", () => {
      expect(filterKnownConcepts(concepts, "ｌｉｎｅａｒ")).toHaveLength(1);
      expect(filterKnownConcepts(concepts, "wd:q999999")).toHaveLength(1);
      expect(filterKnownConcepts(concepts, "存在しない語")).toEqual([]);
    });

    it("aliases に含まれる旧 Canonical ID も含めてマップ使用件数とアクティブノード ID を逆引きする", () => {
      const usage = buildKnownUsageMap([transformer, grover], transformer, concepts);
      expect(usage.get("wd:Q82571")).toEqual({
        graphCount: 2,
        activeGraphNodeId: "wd:Q82571",
      });
      expect(usage.get("wd:Q999999")).toEqual({
        graphCount: 1,
        activeGraphNodeId: "custom:word_embedding",
      });
    });
  });

  describe("resolveKnownConceptInput", () => {
    it("空文字は null を返す", () => {
      expect(resolveKnownConceptInput("   ", [transformer, grover])).toBeNull();
    });

    it("既存マップのラベルや ID に一致する場合はそのノードへ紐づける", () => {
      expect(resolveKnownConceptInput("線形代数（行列積・内積）", [transformer, grover])).toEqual({
        canonicalId: "wd:Q82571",
        label: "線形代数（行列積・内積）",
      });
      expect(resolveKnownConceptInput("WD:Q82571", [transformer, grover])).toEqual({
        canonicalId: "wd:Q82571",
        label: "線形代数（行列積・内積）",
      });
    });

    it("既存ノードにない Canonical ID や任意ラベルを適切に正規化する", () => {
      expect(resolveKnownConceptInput("wd:Q42", [transformer])).toEqual({
        canonicalId: "wd:Q42",
        label: "wd:Q42",
      });
      expect(resolveKnownConceptInput("ベイズ統計", [transformer])).toEqual({
        canonicalId: "custom:ベイズ統計",
        label: "ベイズ統計",
      });
    });
  });

  describe("getAdjacentNodes", () => {
    it("前提・依存ノードを抽出し、学習ステップ順・ID 順で決定論的にソートする", () => {
      const studyPlan = buildStudyPlan({
        nodes: transformer.nodes,
        edges: transformer.edges,
        targetNodeId: transformer.targetNodeId,
        knownIds: new Set(),
      });

      const { prerequisites, dependents } = getAdjacentNodes(
        transformer,
        "custom:scaled_dot_product_attention",
        studyPlan,
      );
      expect(prerequisites.map((item) => item.node.id)).toEqual([
        "wd:Q11190057",
        "custom:word_embedding",
      ]);
      expect(dependents.map((item) => item.node.id)).toEqual(["custom:multi_head_attention"]);

      // 重複エッジがある場合は weight が最大のエッジを代表に採用する
      const duplicateEdgeGraph: PriorGraph = {
        ...transformer,
        edges: [
          ...transformer.edges,
          {
            id: "dup-edge",
            source: "wd:Q11190057",
            target: "custom:scaled_dot_product_attention",
            weight: 0.99,
            evidence: "manual",
            reason: "最優先エッジ理由",
          },
        ],
      };
      const dupResult = getAdjacentNodes(
        duplicateEdgeGraph,
        "custom:scaled_dot_product_attention",
        studyPlan,
      );
      expect(dupResult.prerequisites.find((item) => item.node.id === "wd:Q11190057")?.reason).toBe(
        "最優先エッジ理由",
      );
    });

    it("graph または nodeId が null の場合は空配列を返す", () => {
      expect(getAdjacentNodes(null, "wd:Q82571", null)).toEqual({
        prerequisites: [],
        dependents: [],
      });
      expect(getAdjacentNodes(transformer, null, null)).toEqual({
        prerequisites: [],
        dependents: [],
      });
    });
  });

  describe("isSafeHttpUrl / formatNodeAsMarkdown", () => {
    it("http / https のみ許可し javascript: や data: を拒否する", () => {
      expect(isSafeHttpUrl("https://arxiv.org/abs/1706.03762")).toBe(true);
      expect(isSafeHttpUrl("http://localhost:5173/priorgraph/")).toBe(true);
      expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
      expect(isSafeHttpUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
      expect(isSafeHttpUrl(undefined)).toBe(false);
    });

    it("数式・前提・依存あり/なしの Markdown を正しく整形し、危険な URL を除外する", () => {
      const studyPlan = buildStudyPlan({
        nodes: transformer.nodes,
        edges: transformer.edges,
        targetNodeId: transformer.targetNodeId,
        knownIds: new Set(),
      });
      const attentionNode = transformer.nodes.find(
        (node) => node.id === "custom:scaled_dot_product_attention",
      )!;
      const adjacent = getAdjacentNodes(transformer, attentionNode.id, studyPlan);

      const fullMarkdown = formatNodeAsMarkdown({
        graphTitle: transformer.title,
        node: { ...attentionNode, sourceUrl: "https://example.com/attention" },
        status: "unlearned",
        prerequisites: adjacent.prerequisites,
        dependents: adjacent.dependents,
      });

      expect(fullMarkdown).toContain("## Scaled Dot-Product Attention");
      expect(fullMarkdown).toContain(`- マップ: ${transformer.title}`);
      expect(fullMarkdown).toContain("- ステータス: 未学習");
      expect(fullMarkdown).toContain("- ID: `custom:scaled_dot_product_attention`");
      expect(fullMarkdown).toContain("- 参照: https://example.com/attention");
      expect(fullMarkdown).toContain("### 要約");
      expect(fullMarkdown).toContain("### なぜ必要か");
      expect(fullMarkdown).toContain("### 数式\n$$\n\\operatorname{Attention}");
      expect(fullMarkdown).toContain("### 前提知識");
      expect(fullMarkdown).toContain("Softmax 関数（未学習）");
      expect(fullMarkdown).toContain("### 依存先");
      expect(fullMarkdown).toContain("Multi-Head Attention（未学習）");

      const minimalMarkdown = formatNodeAsMarkdown({
        graphTitle: null,
        node: { ...attentionNode, formulaLatex: undefined, sourceUrl: "javascript:alert(1)" },
        status: "target",
        prerequisites: [],
        dependents: [],
      });
      expect(minimalMarkdown).not.toContain("javascript:");
      expect(minimalMarkdown).not.toContain("### 数式");
      expect(minimalMarkdown).not.toContain("### 前提知識");
      expect(minimalMarkdown).not.toContain("### 依存先");
      expect(minimalMarkdown).not.toContain("- マップ:");
    });
  });
});
