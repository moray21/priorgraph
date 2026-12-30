import { describe, expect, it, vi } from "vitest";
import { buildStudyPlan } from "../../domain/dag";
import { DEFAULT_SAMPLE_GRAPH_ID, SAMPLE_GRAPHS } from "../../fixtures/sampleGraphs";
import type { LayoutResult } from "../../workers/layoutTypes";
import { buildReactFlowElements, summarizeGraphCounts } from "./graphFlowMapper";

function getTransformerSample() {
  const graph = SAMPLE_GRAPHS.find((item) => item.id === DEFAULT_SAMPLE_GRAPH_ID);
  if (!graph) {
    throw new Error("Transformer サンプルが見つかりません");
  }
  return graph;
}

describe("summarizeGraphCounts", () => {
  it("null グラフでは全件数を 0 で返す", () => {
    expect(summarizeGraphCounts(null, null)).toEqual({
      total: 0,
      target: 0,
      unlearned: 0,
      known: 0,
      pruned: 0,
      remainingSteps: 0,
      masteredCount: 0,
      masteredPercent: 0,
    });
  });

  it("初期状態・既知トグル後・目標既知（全完了）時の件数を正確に集計する", () => {
    const graph = getTransformerSample();

    const initialPlan = buildStudyPlan({
      nodes: graph.nodes,
      edges: graph.edges,
      targetNodeId: graph.targetNodeId,
      knownIds: new Set(),
    });
    expect(summarizeGraphCounts(graph, initialPlan)).toEqual({
      total: 11,
      target: 1,
      unlearned: 10,
      known: 0,
      pruned: 0,
      remainingSteps: 11,
      masteredCount: 0,
      masteredPercent: 0,
    });

    const prunedPlan = buildStudyPlan({
      nodes: graph.nodes,
      edges: graph.edges,
      targetNodeId: graph.targetNodeId,
      knownIds: new Set(["custom:multi_head_attention"]),
    });
    expect(summarizeGraphCounts(graph, prunedPlan)).toEqual({
      total: 11,
      target: 1,
      unlearned: 3,
      known: 1,
      pruned: 6,
      remainingSteps: 4,
      masteredCount: 7,
      masteredPercent: 64,
    });

    const completedPlan = buildStudyPlan({
      nodes: graph.nodes,
      edges: graph.edges,
      targetNodeId: graph.targetNodeId,
      knownIds: new Set([graph.targetNodeId]),
    });
    expect(summarizeGraphCounts(graph, completedPlan)).toEqual({
      total: 11,
      target: 0,
      unlearned: 0,
      known: 1,
      pruned: 10,
      remainingSteps: 0,
      masteredCount: 11,
      masteredPercent: 100,
    });
  });
});

describe("buildReactFlowElements", () => {
  it("ELK 未到着時はフォールバックで左→右座標を算出し、4状態とエッジスタイルを反映する", () => {
    const graph = getTransformerSample();
    const studyPlan = buildStudyPlan({
      nodes: graph.nodes,
      edges: graph.edges,
      targetNodeId: graph.targetNodeId,
      knownIds: new Set(["custom:multi_head_attention"]),
    });
    const onToggleKnown = vi.fn();

    const result = buildReactFlowElements({
      graph,
      studyPlan,
      layout: null,
      layoutScope: "all",
      selectedNodeId: "custom:positional_encoding",
      onToggleKnown,
    });

    expect(result.hasElkLayout).toBe(false);
    expect(result.nodes).toHaveLength(11);
    expect(result.edges).toHaveLength(12);

    const nodeById = new Map(result.nodes.map((node) => [node.id, node]));
    expect(nodeById.get("openalex:W2626778328")?.data.status).toBe("target");
    expect(nodeById.get("custom:multi_head_attention")?.data.status).toBe("known");
    expect(nodeById.get("custom:scaled_dot_product_attention")?.data.status).toBe("pruned");
    expect(nodeById.get("custom:positional_encoding")?.data.status).toBe("unlearned");
    expect(nodeById.get("custom:positional_encoding")?.selected).toBe(true);

    // 左→右配置（前提ノードの x < 目標ノードの x）
    expect(nodeById.get("wd:Q82571")!.position.x).toBeLessThan(
      nodeById.get("custom:positional_encoding")!.position.x,
    );
    expect(nodeById.get("custom:positional_encoding")!.position.x).toBeLessThan(
      nodeById.get("openalex:W2626778328")!.position.x,
    );

    const edgeById = new Map(result.edges.map((edge) => [edge.id, edge]));
    // 選択中ノードに接続するアクティブエッジは青色で強調される
    expect(edgeById.get("custom:positional_encoding->openalex:W2626778328")?.style?.stroke).toBe(
      "#2563eb",
    );
    expect(
      edgeById.get("custom:positional_encoding->openalex:W2626778328")?.style?.strokeDasharray,
    ).toBeUndefined();
    // 枝刈り側の非アクティブエッジは破線で薄く表示される
    expect(edgeById.get("wd:Q149972->wd:Q192776")?.style?.strokeDasharray).toBe("5 4");
    expect(edgeById.get("wd:Q149972->wd:Q192776")?.style?.stroke).toBe("#cbd5e1");
  });

  it("ELK 座標が全対象ノードに揃っている場合は ELK 座標をそのまま採用する", () => {
    const graph = getTransformerSample();
    const studyPlan = buildStudyPlan({
      nodes: graph.nodes,
      edges: graph.edges,
      targetNodeId: graph.targetNodeId,
      knownIds: new Set(),
    });

    const layout: LayoutResult = {
      requestId: 1,
      nodes: Object.fromEntries(
        graph.nodes.map((node, index) => [
          node.id,
          { id: node.id, x: index * 300, y: index * 40, width: 220, height: 76 },
        ]),
      ),
      edges: {},
      width: 3300,
      height: 500,
    };

    const result = buildReactFlowElements({
      graph,
      studyPlan,
      layout,
      layoutScope: "all",
      selectedNodeId: null,
      onToggleKnown: vi.fn(),
    });

    expect(result.hasElkLayout).toBe(true);
    expect(result.nodes[2].position).toEqual({ x: 600, y: 80 });
    expect(result.nodes[2].initialWidth).toBe(220);
    expect(result.nodes[2].initialHeight).toBe(76);
  });

  it("layoutScope が active の場合は学習対象ノード・エッジのみ抽出する", () => {
    const graph = getTransformerSample();
    const studyPlan = buildStudyPlan({
      nodes: graph.nodes,
      edges: graph.edges,
      targetNodeId: graph.targetNodeId,
      knownIds: new Set(["custom:multi_head_attention"]),
    });

    const result = buildReactFlowElements({
      graph,
      studyPlan,
      layout: null,
      layoutScope: "active",
      selectedNodeId: null,
      onToggleKnown: vi.fn(),
    });

    expect(result.nodes).toHaveLength(4);
    expect(result.edges).toHaveLength(3);
    expect(result.nodes.map((n) => n.id)).not.toContain("custom:multi_head_attention");
  });

  it("旧 all レイアウトの余剰ノードが残っている場合は active スコープで hasElkLayout が false になる", () => {
    const graph = getTransformerSample();
    const studyPlan = buildStudyPlan({
      nodes: graph.nodes,
      edges: graph.edges,
      targetNodeId: graph.targetNodeId,
      knownIds: new Set(["custom:multi_head_attention"]),
    });

    const staleAllLayout: LayoutResult = {
      requestId: 1,
      nodes: Object.fromEntries(
        graph.nodes.map((node, index) => [
          node.id,
          { id: node.id, x: index * 300, y: 0, width: 220, height: 76 },
        ]),
      ),
      edges: {},
      width: 3300,
      height: 100,
    };

    const result = buildReactFlowElements({
      graph,
      studyPlan,
      layout: staleAllLayout,
      layoutScope: "active",
      selectedNodeId: null,
      onToggleKnown: vi.fn(),
    });

    expect(result.nodes).toHaveLength(4);
    expect(result.hasElkLayout).toBe(false);
  });
});
