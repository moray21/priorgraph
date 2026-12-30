import { MarkerType, Position, type Edge, type Node } from "@xyflow/react";
import type { NodeLearningStatus, StudyPlanResult } from "../../domain/dag";
import type { CanonicalId, ConceptNode, PrerequisiteEdge, PriorGraph } from "../../domain/schema";
import type { LayoutScope } from "../../store/graphStore";
import { DEFAULT_LAYOUT_OPTIONS, type LayoutResult } from "../../workers/layoutTypes";

/** React Flow カスタムノードが受け取るデータ */
export interface ConceptFlowNodeData extends Record<string, unknown> {
  concept: ConceptNode;
  status: NodeLearningStatus;
  studyStep: number | null;
  depth: number | null;
  isSelected: boolean;
  onToggleKnown: (concept: ConceptNode) => void;
}

/** 概念カスタムノードの React Flow 型 */
export type ConceptFlowNodeType = Node<ConceptFlowNodeData, "concept">;

/** 現在マップ内の状態別件数サマリ */
export interface GraphMapCounts {
  total: number;
  target: number;
  unlearned: number;
  known: number;
  pruned: number;
  remainingSteps: number;
  masteredCount: number;
  masteredPercent: number;
}

/** React Flow 要素生成の入力パラメータ */
export interface BuildReactFlowElementsParams {
  graph: PriorGraph | null;
  studyPlan: StudyPlanResult<ConceptNode, PrerequisiteEdge> | null;
  layout: LayoutResult | null;
  layoutScope: LayoutScope;
  selectedNodeId: CanonicalId | null;
  onToggleKnown: (concept: ConceptNode) => void;
}

/** React Flow 要素生成の結果 */
export interface BuildReactFlowElementsResult {
  nodes: ConceptFlowNodeType[];
  edges: Edge[];
  hasElkLayout: boolean;
}

function compareIds(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

/**
 * 現在マップ内のノード件数・状態別内訳・残り学習ステップ数を集計する。
 */
export function summarizeGraphCounts(
  graph: PriorGraph | null,
  studyPlan: StudyPlanResult<ConceptNode, PrerequisiteEdge> | null,
): GraphMapCounts {
  if (graph === null || graph.nodes.length === 0) {
    return {
      total: 0,
      target: 0,
      unlearned: 0,
      known: 0,
      pruned: 0,
      remainingSteps: 0,
      masteredCount: 0,
      masteredPercent: 0,
    };
  }

  let target = 0;
  let unlearned = 0;
  let known = 0;
  let pruned = 0;

  for (const node of graph.nodes) {
    const status: NodeLearningStatus =
      studyPlan?.nodeStatuses.get(node.id) ??
      (node.id === graph.targetNodeId ? "target" : "unlearned");
    switch (status) {
      case "target":
        target += 1;
        break;
      case "unlearned":
        unlearned += 1;
        break;
      case "known":
        known += 1;
        break;
      case "pruned":
        pruned += 1;
        break;
    }
  }

  const total = graph.nodes.length;
  const remainingSteps = studyPlan ? studyPlan.studyOrder.length : target + unlearned;
  const masteredCount = known + pruned;
  const masteredPercent = Math.round((masteredCount / total) * 100);

  return {
    total,
    target,
    unlearned,
    known,
    pruned,
    remainingSteps,
    masteredCount,
    masteredPercent,
  };
}

/**
 * ELK 座標未到着時に用いる決定論的な左→右フォールバック座標を計算する。
 * depth が大きい前提ほど左側（小さい x）、目標（depth=0）ほど右側に配置する。
 */
function buildFallbackPositions(
  nodes: readonly ConceptNode[],
  studyPlan: StudyPlanResult<ConceptNode, PrerequisiteEdge> | null,
  stepById: ReadonlyMap<CanonicalId, number>,
): Map<CanonicalId, { x: number; y: number; width: number; height: number }> {
  const positions = new Map<CanonicalId, { x: number; y: number; width: number; height: number }>();
  if (nodes.length === 0) {
    return positions;
  }

  const depthOf = (node: ConceptNode): number => studyPlan?.depths.get(node.id) ?? node.depth ?? 0;

  let maxDepth = 0;
  for (const node of nodes) {
    const d = depthOf(node);
    if (d > maxDepth) {
      maxDepth = d;
    }
  }

  const columns = new Map<number, ConceptNode[]>();
  for (const node of nodes) {
    const col = maxDepth - depthOf(node);
    const list = columns.get(col) ?? [];
    list.push(node);
    columns.set(col, list);
  }

  const colWidth = DEFAULT_LAYOUT_OPTIONS.defaultNodeWidth + DEFAULT_LAYOUT_OPTIONS.layerSpacing;
  const rowHeight =
    DEFAULT_LAYOUT_OPTIONS.defaultNodeHeight + DEFAULT_LAYOUT_OPTIONS.nodeNodeSpacing;

  for (const [col, columnNodes] of columns.entries()) {
    const sorted = [...columnNodes].sort((a, b) => {
      const stepA = stepById.get(a.id);
      const stepB = stepById.get(b.id);
      if (stepA !== undefined && stepB !== undefined && stepA !== stepB) {
        return stepA - stepB;
      }
      if (stepA !== undefined && stepB === undefined) {
        return -1;
      }
      if (stepA === undefined && stepB !== undefined) {
        return 1;
      }
      return compareIds(a.id, b.id);
    });

    sorted.forEach((node, row) => {
      positions.set(node.id, {
        x: col * colWidth,
        y: row * rowHeight,
        width: DEFAULT_LAYOUT_OPTIONS.defaultNodeWidth,
        height: DEFAULT_LAYOUT_OPTIONS.defaultNodeHeight,
      });
    });
  }

  return positions;
}

/**
 * PriorGraph / StudyPlanResult / ELK LayoutResult を React Flow の nodes・edges へ変換する。
 */
export function buildReactFlowElements(
  params: BuildReactFlowElementsParams,
): BuildReactFlowElementsResult {
  const { graph, studyPlan, layout, layoutScope, selectedNodeId, onToggleKnown } = params;
  if (graph === null) {
    return { nodes: [], edges: [], hasElkLayout: false };
  }

  const targetNodes =
    layoutScope === "active" && studyPlan !== null ? studyPlan.activeNodes : graph.nodes;
  const targetEdges =
    layoutScope === "active" && studyPlan !== null ? studyPlan.activeEdges : graph.edges;

  const activeEdgeIdSet = new Set<string>(
    (studyPlan !== null ? studyPlan.activeEdges : graph.edges).map((edge) => edge.id),
  );

  const stepById = new Map<CanonicalId, number>();
  if (studyPlan !== null) {
    studyPlan.studyOrder.forEach((id, index) => {
      stepById.set(id, index + 1);
    });
  }

  const hasElkLayout =
    targetNodes.length > 0 &&
    layout !== null &&
    Object.keys(layout.nodes).length === targetNodes.length &&
    targetNodes.every((node) => layout.nodes[node.id] !== undefined);

  const fallbackPositions = hasElkLayout
    ? null
    : buildFallbackPositions(targetNodes, studyPlan, stepById);

  const visibleNodeIds = new Set<CanonicalId>();
  const nodes: ConceptFlowNodeType[] = targetNodes.map((concept) => {
    visibleNodeIds.add(concept.id);
    const elkPos = hasElkLayout && layout !== null ? layout.nodes[concept.id] : undefined;
    const pos = elkPos ??
      fallbackPositions?.get(concept.id) ?? {
        x: 0,
        y: 0,
        width: DEFAULT_LAYOUT_OPTIONS.defaultNodeWidth,
        height: DEFAULT_LAYOUT_OPTIONS.defaultNodeHeight,
      };
    const status: NodeLearningStatus =
      studyPlan?.nodeStatuses.get(concept.id) ??
      (concept.id === graph.targetNodeId ? "target" : "unlearned");
    const isSelected = concept.id === selectedNodeId;
    const depth = studyPlan?.depths.get(concept.id) ?? null;

    return {
      id: concept.id,
      type: "concept",
      position: { x: pos.x, y: pos.y },
      initialWidth: pos.width,
      initialHeight: pos.height,
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
      selected: isSelected,
      data: {
        concept,
        status,
        studyStep: stepById.get(concept.id) ?? null,
        depth,
        isSelected,
        onToggleKnown,
      },
    };
  });

  const edges: Edge[] = targetEdges
    .filter((edge) => visibleNodeIds.has(edge.source) && visibleNodeIds.has(edge.target))
    .map((edge) => {
      const isActive = activeEdgeIdSet.has(edge.id);
      const isConnectedToSelected =
        selectedNodeId !== null &&
        (edge.source === selectedNodeId || edge.target === selectedNodeId);

      const stroke = isActive ? (isConnectedToSelected ? "#2563eb" : "#475569") : "#cbd5e1";
      const strokeWidth = isActive ? (isConnectedToSelected ? 2.5 : 2) : 1.5;

      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: "smoothstep",
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 16,
          height: 16,
          color: stroke,
        },
        style: isActive
          ? {
              stroke,
              strokeWidth,
              opacity: 1,
            }
          : {
              stroke,
              strokeWidth,
              strokeDasharray: "5 4",
              opacity: 0.7,
            },
        zIndex: isConnectedToSelected ? 20 : isActive ? 10 : 0,
      };
    });

  return { nodes, edges, hasElkLayout };
}
