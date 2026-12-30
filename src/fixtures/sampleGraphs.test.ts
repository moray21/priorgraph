import { describe, expect, it } from "vitest";
import { buildStudyPlan, normalizeDag } from "../domain/dag";
import { PriorGraphSchema } from "../domain/schema";
import { DEFAULT_SAMPLE_GRAPH_ID, SAMPLE_GRAPHS } from "./sampleGraphs";

describe("SAMPLE_GRAPHS フィクスチャ", () => {
  it("全サンプルが PriorGraphSchema を通過し、DAG 正規化でエッジが一切削られない", () => {
    expect(SAMPLE_GRAPHS.length).toBeGreaterThanOrEqual(2);
    expect(SAMPLE_GRAPHS.some((graph) => graph.id === DEFAULT_SAMPLE_GRAPH_ID)).toBe(true);

    for (const graph of SAMPLE_GRAPHS) {
      const parsed = PriorGraphSchema.parse(graph);
      expect(parsed.nodes.some((node) => node.id === parsed.targetNodeId && node.isTarget)).toBe(
        true,
      );

      const normalized = normalizeDag(parsed.nodes, parsed.edges);
      expect(normalized.removedCycleEdges).toHaveLength(0);
      expect(normalized.removedTransitiveEdges).toHaveLength(0);
      expect(normalized.edges).toHaveLength(parsed.edges.length);
    }
  });

  it("Transformer サンプルで multi_head_attention を既知にするとダイヤモンド合流により6ノードが枝刈りされる", () => {
    const transformer = SAMPLE_GRAPHS.find((graph) => graph.id === DEFAULT_SAMPLE_GRAPH_ID);
    expect(transformer).toBeDefined();
    if (!transformer) {
      return;
    }

    const plan = buildStudyPlan({
      nodes: transformer.nodes,
      edges: transformer.edges,
      targetNodeId: transformer.targetNodeId,
      knownIds: new Set(["custom:multi_head_attention"]),
    });

    expect(plan.knownNodeIds).toEqual(new Set(["custom:multi_head_attention"]));
    expect(plan.prunedNodeIds).toEqual(
      new Set([
        "wd:Q149972",
        "wd:Q141495",
        "wd:Q192776",
        "wd:Q11190057",
        "custom:layer_norm_residual",
        "custom:scaled_dot_product_attention",
      ]),
    );
    expect(plan.nodeStatuses.get("custom:word_embedding")).toBe("unlearned");
    expect(plan.nodeStatuses.get("wd:Q82571")).toBe("unlearned");
    expect(plan.nodeStatuses.get("custom:positional_encoding")).toBe("unlearned");
    expect(plan.nodeStatuses.get("openalex:W2626778328")).toBe("target");
    expect(plan.studyOrder).toEqual([
      "wd:Q82571",
      "custom:word_embedding",
      "custom:positional_encoding",
      "openalex:W2626778328",
    ]);
  });

  it("両サンプルが線形代数 (wd:Q82571) を共有してマップ横断既知判定に利用できる", () => {
    for (const graph of SAMPLE_GRAPHS) {
      expect(graph.nodes.some((node) => node.id === "wd:Q82571")).toBe(true);
    }
  });
});
