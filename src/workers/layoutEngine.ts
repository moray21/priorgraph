import ELK, { type ElkExtendedEdge, type ElkNode } from "elkjs/lib/elk.bundled.js";
import type { CanonicalId } from "../domain/schema";
import {
  DEFAULT_LAYOUT_OPTIONS,
  type LayoutEdgePoint,
  type LayoutEdgeRoute,
  type LayoutNodePosition,
  type LayoutResult,
  type LayoutWorkerRequest,
} from "./layoutTypes";

// バンドル版 ELK インスタンスを遅延生成して再利用する（Worker 内でネスト Worker を作らない）
let sharedElkInstance: InstanceType<typeof ELK> | null = null;

function getElkInstance(): InstanceType<typeof ELK> {
  if (sharedElkInstance === null) {
    sharedElkInstance = new ELK();
  }
  return sharedElkInstance;
}

/**
 * elkjs の layered アルゴリズム（既定 RIGHT 方向）で DAG の座標とエッジ経路を計算する。
 */
export async function computeElkLayout(request: LayoutWorkerRequest): Promise<LayoutResult> {
  if (request.nodes.length === 0) {
    return {
      requestId: request.requestId,
      nodes: {},
      edges: {},
      width: 0,
      height: 0,
    };
  }

  const direction = request.options?.direction ?? DEFAULT_LAYOUT_OPTIONS.direction;
  const nodeNodeSpacing =
    request.options?.nodeNodeSpacing ?? DEFAULT_LAYOUT_OPTIONS.nodeNodeSpacing;
  const layerSpacing = request.options?.layerSpacing ?? DEFAULT_LAYOUT_OPTIONS.layerSpacing;
  const defaultNodeWidth =
    request.options?.defaultNodeWidth ?? DEFAULT_LAYOUT_OPTIONS.defaultNodeWidth;
  const defaultNodeHeight =
    request.options?.defaultNodeHeight ?? DEFAULT_LAYOUT_OPTIONS.defaultNodeHeight;

  const nodeIdSet = new Set<string>();
  const children: ElkNode[] = request.nodes.map((node) => {
    nodeIdSet.add(node.id);
    return {
      id: node.id,
      width: node.width ?? defaultNodeWidth,
      height: node.height ?? defaultNodeHeight,
    };
  });

  // 未登録ノード参照や自己ループは ELK 側エラーの原因になるため除外する
  const validEdges = request.edges.filter(
    (edge) =>
      edge.source !== edge.target && nodeIdSet.has(edge.source) && nodeIdSet.has(edge.target),
  );

  const edgeMetaById = new Map<string, { source: CanonicalId; target: CanonicalId }>();
  const elkEdges: ElkExtendedEdge[] = validEdges.map((edge) => {
    edgeMetaById.set(edge.id, { source: edge.source, target: edge.target });
    return {
      id: edge.id,
      sources: [edge.source],
      targets: [edge.target],
    };
  });

  const graph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": direction,
      "elk.spacing.nodeNode": String(nodeNodeSpacing),
      "elk.layered.spacing.nodeNodeBetweenLayers": String(layerSpacing),
      "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
    },
    children,
    edges: elkEdges,
  };

  const laidOut = await getElkInstance().layout(graph);

  const nodes: Record<CanonicalId, LayoutNodePosition> = {};
  for (const child of laidOut.children ?? []) {
    const id = child.id as CanonicalId;
    nodes[id] = {
      id,
      x: child.x ?? 0,
      y: child.y ?? 0,
      width: child.width ?? defaultNodeWidth,
      height: child.height ?? defaultNodeHeight,
    };
  }

  const edges: Record<string, LayoutEdgeRoute> = {};
  for (const edge of laidOut.edges ?? []) {
    const meta = edgeMetaById.get(edge.id);
    if (!meta) {
      continue;
    }
    const section = edge.sections?.[0];
    const points: LayoutEdgePoint[] = [];
    if (section) {
      points.push({ x: section.startPoint.x, y: section.startPoint.y });
      for (const bend of section.bendPoints ?? []) {
        points.push({ x: bend.x, y: bend.y });
      }
      points.push({ x: section.endPoint.x, y: section.endPoint.y });
    }
    edges[edge.id] = {
      id: edge.id,
      source: meta.source,
      target: meta.target,
      points,
    };
  }

  return {
    requestId: request.requestId,
    nodes,
    edges,
    width: laidOut.width ?? 0,
    height: laidOut.height ?? 0,
  };
}
