import type { CanonicalId, ConceptNode, PrerequisiteEdge } from "./schema";

/** DAG アルゴリズムが要求する最小ノード型（ConceptNode はこれを満たす） */
export interface DagNodeLike {
  readonly id: CanonicalId;
}

/** DAG アルゴリズムが要求する最小エッジ型（PrerequisiteEdge はこれを満たす） */
export interface DagEdgeLike {
  readonly id: string;
  readonly source: CanonicalId;
  readonly target: CanonicalId;
  readonly weight: number;
}

/** UI 4状態（未学習・既知・枝刈り・目標）に対応するノード学習状態 */
export type NodeLearningStatus = "unlearned" | "known" | "pruned" | "target";

/** 閉路除去（Greedy FAS）の実行結果 */
export interface RemoveCyclesResult<TEdge extends DagEdgeLike = PrerequisiteEdge> {
  edges: TEdge[];
  removedEdges: TEdge[];
}

/** 推移簡約の実行結果 */
export interface TransitiveReductionResult<TEdge extends DagEdgeLike = PrerequisiteEdge> {
  edges: TEdge[];
  removedEdges: TEdge[];
}

/** 閉路除去と推移簡約を一括適用した正規化結果 */
export interface NormalizeDagResult<TEdge extends DagEdgeLike = PrerequisiteEdge> {
  edges: TEdge[];
  removedCycleEdges: TEdge[];
  removedTransitiveEdges: TEdge[];
}

/** 逆方向 BFS による既知枝刈りの入力 */
export interface PruneKnownInput<
  TNode extends DagNodeLike = ConceptNode,
  TEdge extends DagEdgeLike = PrerequisiteEdge,
> {
  nodes: readonly TNode[];
  edges: readonly TEdge[];
  targetNodeId: CanonicalId;
  knownIds: ReadonlySet<CanonicalId>;
}

/** 逆方向 BFS による既知枝刈りの出力 */
export interface PruneKnownResult<
  TNode extends DagNodeLike = ConceptNode,
  TEdge extends DagEdgeLike = PrerequisiteEdge,
> {
  activeNodeIds: Set<CanonicalId>;
  activeNodes: TNode[];
  activeEdges: TEdge[];
  knownNodeIds: Set<CanonicalId>;
  prunedNodeIds: Set<CanonicalId>;
  depths: Map<CanonicalId, number>;
  nodeStatuses: Map<CanonicalId, NodeLearningStatus>;
}

/** Kahn 法トポロジカルソートの入力 */
export interface KahnSortInput<
  TNode extends DagNodeLike = ConceptNode,
  TEdge extends Pick<DagEdgeLike, "source" | "target"> = PrerequisiteEdge,
> {
  nodes: readonly TNode[];
  edges: readonly TEdge[];
  depths?: ReadonlyMap<CanonicalId, number>;
}

/** 既知枝刈りと学習順算出を統合した予習プラン結果 */
export interface StudyPlanResult<
  TNode extends DagNodeLike = ConceptNode,
  TEdge extends DagEdgeLike = PrerequisiteEdge,
> extends PruneKnownResult<TNode, TEdge> {
  studyOrder: CanonicalId[];
}

// 浮動小数点重みの加減算誤差によるタイブレーク揺らぎを防ぐ許容幅
const WEIGHT_EPSILON = 1e-12;

/**
 * ロケールに依存しない UTF-16 コード単位での決定論的文字列比較。
 */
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
 * 重みの降順比較（差が WEIGHT_EPSILON 以下の場合は同値として 0 を返す）。
 */
function compareWeightsDesc(a: number, b: number): number {
  const diff = b - a;
  if (Math.abs(diff) <= WEIGHT_EPSILON) {
    return 0;
  }
  return diff;
}

/**
 * ノード ID の重複を検査し、有効なノード ID 集合を返す。
 */
function assertUniqueNodeIds(nodes: readonly DagNodeLike[]): Set<CanonicalId> {
  const nodeIdSet = new Set<CanonicalId>();
  for (const node of nodes) {
    if (nodeIdSet.has(node.id)) {
      throw new Error(`ノード ID が重複しています: ${node.id}`);
    }
    nodeIdSet.add(node.id);
  }
  return nodeIdSet;
}

/**
 * 決定論的タイブレーク付き Kahn 法で用いる汎用最小バイナリヒープ。
 */
class MinHeap<T> {
  private readonly items: T[] = [];

  constructor(private readonly compare: (a: T, b: T) => number) {}

  get size(): number {
    return this.items.length;
  }

  push(value: T): void {
    this.items.push(value);
    this.siftUp(this.items.length - 1);
  }

  pop(): T | undefined {
    if (this.items.length === 0) {
      return undefined;
    }
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0 && last !== undefined) {
      this.items[0] = last;
      this.siftDown(0);
    }
    return top;
  }

  private siftUp(index: number): void {
    let current = index;
    while (current > 0) {
      const parent = (current - 1) >> 1;
      if (this.compare(this.items[current], this.items[parent]) >= 0) {
        break;
      }
      const temp = this.items[current];
      this.items[current] = this.items[parent];
      this.items[parent] = temp;
      current = parent;
    }
  }

  private siftDown(index: number): void {
    let current = index;
    const length = this.items.length;
    while (true) {
      const left = (current << 1) + 1;
      const right = left + 1;
      let smallest = current;

      if (left < length && this.compare(this.items[left], this.items[smallest]) < 0) {
        smallest = left;
      }
      if (right < length && this.compare(this.items[right], this.items[smallest]) < 0) {
        smallest = right;
      }
      if (smallest === current) {
        break;
      }
      const temp = this.items[current];
      this.items[current] = this.items[smallest];
      this.items[smallest] = temp;
      current = smallest;
    }
  }
}

interface TarjanFrame {
  node: CanonicalId;
  neighborIndex: number;
  neighbors: readonly CanonicalId[];
}

/**
 * 反復版 Tarjan アルゴリズムで強連結成分（SCC）を算出する。
 * 再帰を用いないため、深いグラフでもコールスタック超過を起こさない。
 */
function computeStronglyConnectedComponents(
  vertexIds: readonly CanonicalId[],
  adjacency: ReadonlyMap<CanonicalId, readonly CanonicalId[]>,
): CanonicalId[][] {
  const sortedVertices = [...vertexIds].sort(compareIds);
  let nextIndex = 0;
  const indices = new Map<CanonicalId, number>();
  const lowlinks = new Map<CanonicalId, number>();
  const onStack = new Set<CanonicalId>();
  const tarjanStack: CanonicalId[] = [];
  const sccs: CanonicalId[][] = [];

  for (const root of sortedVertices) {
    if (indices.has(root)) {
      continue;
    }

    indices.set(root, nextIndex);
    lowlinks.set(root, nextIndex);
    nextIndex += 1;
    tarjanStack.push(root);
    onStack.add(root);

    const callStack: TarjanFrame[] = [
      { node: root, neighborIndex: 0, neighbors: adjacency.get(root) ?? [] },
    ];

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      if (frame.neighborIndex < frame.neighbors.length) {
        const neighbor = frame.neighbors[frame.neighborIndex];
        frame.neighborIndex += 1;

        if (!indices.has(neighbor)) {
          indices.set(neighbor, nextIndex);
          lowlinks.set(neighbor, nextIndex);
          nextIndex += 1;
          tarjanStack.push(neighbor);
          onStack.add(neighbor);
          callStack.push({
            node: neighbor,
            neighborIndex: 0,
            neighbors: adjacency.get(neighbor) ?? [],
          });
        } else if (onStack.has(neighbor)) {
          const currentLow = lowlinks.get(frame.node) ?? 0;
          const neighborIdx = indices.get(neighbor) ?? 0;
          if (neighborIdx < currentLow) {
            lowlinks.set(frame.node, neighborIdx);
          }
        }
      } else {
        callStack.pop();
        const nodeIdx = indices.get(frame.node) ?? 0;
        const nodeLow = lowlinks.get(frame.node) ?? 0;

        if (nodeLow === nodeIdx) {
          const component: CanonicalId[] = [];
          while (tarjanStack.length > 0) {
            const member = tarjanStack.pop();
            if (member === undefined) {
              break;
            }
            onStack.delete(member);
            component.push(member);
            if (member === frame.node) {
              break;
            }
          }
          sccs.push(component);
        }

        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1].node;
          const parentLow = lowlinks.get(parent) ?? 0;
          if (nodeLow < parentLow) {
            lowlinks.set(parent, nodeLow);
          }
        }
      }
    }
  }

  return sccs;
}

/**
 * 反復版 BFS により start から goal へ到達可能かを判定する。
 */
function canReach(
  start: CanonicalId,
  goal: CanonicalId,
  adjacency: ReadonlyMap<CanonicalId, readonly CanonicalId[]>,
): boolean {
  if (start === goal) {
    return true;
  }

  const visited = new Set<CanonicalId>([start]);
  const queue: CanonicalId[] = [start];
  let head = 0;

  while (head < queue.length) {
    const current = queue[head];
    head += 1;

    for (const next of adjacency.get(current) ?? []) {
      if (next === goal) {
        return true;
      }
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  return false;
}

interface IndexedEdge<TEdge extends DagEdgeLike> {
  edgeIndex: number;
  edge: TEdge;
}

/**
 * 単一の非自明 SCC（頂点数 2 以上）に対して、
 * 重み付き Eades-Lin-Smyth Greedy FAS と極小 FAS 復元パスを適用し、除去対象エッジ添字を返す。
 */
function computeRemovedEdgeIndicesForScc<TEdge extends DagEdgeLike>(
  sccNodes: readonly CanonicalId[],
  sccEdges: readonly IndexedEdge<TEdge>[],
): number[] {
  const sortedNodes = [...sccNodes].sort(compareIds);
  // 重み加算順を ID 昇順に固定し、浮動小数点誤差を含め決定論化する
  const sortedEdges = [...sccEdges].sort((a, b) => compareIds(a.edge.id, b.edge.id));

  const active = new Set<CanonicalId>(sortedNodes);
  const inCount = new Map<CanonicalId, number>();
  const outCount = new Map<CanonicalId, number>();
  const inWeight = new Map<CanonicalId, number>();
  const outWeight = new Map<CanonicalId, number>();
  const incoming = new Map<CanonicalId, IndexedEdge<TEdge>[]>();
  const outgoing = new Map<CanonicalId, IndexedEdge<TEdge>[]>();

  for (const id of sortedNodes) {
    inCount.set(id, 0);
    outCount.set(id, 0);
    inWeight.set(id, 0);
    outWeight.set(id, 0);
    incoming.set(id, []);
    outgoing.set(id, []);
  }

  for (const item of sortedEdges) {
    const { source, target, weight } = item.edge;
    outCount.set(source, (outCount.get(source) ?? 0) + 1);
    inCount.set(target, (inCount.get(target) ?? 0) + 1);
    outWeight.set(source, (outWeight.get(source) ?? 0) + weight);
    inWeight.set(target, (inWeight.get(target) ?? 0) + weight);
    outgoing.get(source)?.push(item);
    incoming.get(target)?.push(item);
  }

  const removeActiveVertex = (vertex: CanonicalId): void => {
    active.delete(vertex);
    for (const item of outgoing.get(vertex) ?? []) {
      const target = item.edge.target;
      if (!active.has(target)) {
        continue;
      }
      const nextCount = (inCount.get(target) ?? 0) - 1;
      inCount.set(target, nextCount);
      inWeight.set(target, nextCount === 0 ? 0 : (inWeight.get(target) ?? 0) - item.edge.weight);
    }
    for (const item of incoming.get(vertex) ?? []) {
      const source = item.edge.source;
      if (!active.has(source)) {
        continue;
      }
      const nextCount = (outCount.get(source) ?? 0) - 1;
      outCount.set(source, nextCount);
      outWeight.set(source, nextCount === 0 ? 0 : (outWeight.get(source) ?? 0) - item.edge.weight);
    }
  };

  const s1: CanonicalId[] = [];
  const s2: CanonicalId[] = [];

  while (active.size > 0) {
    // シンク判定は浮動小数点誤差を避けるため整数 outCount === 0 を使用する
    let removedSink = false;
    while (active.size > 0) {
      const sink = sortedNodes.find((id) => active.has(id) && (outCount.get(id) ?? 0) === 0);
      if (sink === undefined) {
        break;
      }
      s2.push(sink);
      removeActiveVertex(sink);
      removedSink = true;
    }
    if (removedSink) {
      continue;
    }

    // ソース判定も同様に整数 inCount === 0 を使用する
    let removedSource = false;
    while (active.size > 0) {
      const source = sortedNodes.find((id) => active.has(id) && (inCount.get(id) ?? 0) === 0);
      if (source === undefined) {
        break;
      }
      s1.push(source);
      removeActiveVertex(source);
      removedSource = true;
    }
    if (removedSource) {
      continue;
    }

    let bestVertex: CanonicalId | undefined;
    let bestDeltaWeight = -Infinity;
    let bestDeltaDeg = -Infinity;
    let bestOutWeight = -Infinity;

    for (const id of sortedNodes) {
      if (!active.has(id)) {
        continue;
      }
      const candOutW = outWeight.get(id) ?? 0;
      const candInW = inWeight.get(id) ?? 0;
      const candDeltaW = candOutW - candInW;
      const candDeltaD = (outCount.get(id) ?? 0) - (inCount.get(id) ?? 0);

      if (bestVertex === undefined) {
        bestVertex = id;
        bestDeltaWeight = candDeltaW;
        bestDeltaDeg = candDeltaD;
        bestOutWeight = candOutW;
        continue;
      }

      const deltaWeightCmp = compareWeightsDesc(candDeltaW, bestDeltaWeight);
      if (deltaWeightCmp < 0) {
        bestVertex = id;
        bestDeltaWeight = candDeltaW;
        bestDeltaDeg = candDeltaD;
        bestOutWeight = candOutW;
        continue;
      }
      if (deltaWeightCmp > 0) {
        continue;
      }

      if (candDeltaD > bestDeltaDeg) {
        bestVertex = id;
        bestDeltaWeight = candDeltaW;
        bestDeltaDeg = candDeltaD;
        bestOutWeight = candOutW;
        continue;
      }
      if (candDeltaD < bestDeltaDeg) {
        continue;
      }

      if (compareWeightsDesc(candOutW, bestOutWeight) < 0) {
        bestVertex = id;
        bestDeltaWeight = candDeltaW;
        bestDeltaDeg = candDeltaD;
        bestOutWeight = candOutW;
      }
    }

    if (bestVertex !== undefined) {
      s1.push(bestVertex);
      removeActiveVertex(bestVertex);
    }
  }

  const linearOrder = [...s1, ...s2.reverse()];
  const position = new Map<CanonicalId, number>();
  for (let i = 0; i < linearOrder.length; i += 1) {
    position.set(linearOrder[i], i);
  }

  const keptAdjacency = new Map<CanonicalId, CanonicalId[]>();
  const keptNeighborSets = new Map<CanonicalId, Set<CanonicalId>>();
  for (const id of sortedNodes) {
    keptAdjacency.set(id, []);
    keptNeighborSets.set(id, new Set<CanonicalId>());
  }

  const candidates: IndexedEdge<TEdge>[] = [];
  for (const item of sortedEdges) {
    const srcPos = position.get(item.edge.source) ?? 0;
    const dstPos = position.get(item.edge.target) ?? 0;
    if (srcPos < dstPos) {
      const neighbors = keptNeighborSets.get(item.edge.source);
      if (neighbors && !neighbors.has(item.edge.target)) {
        neighbors.add(item.edge.target);
        keptAdjacency.get(item.edge.source)?.push(item.edge.target);
      }
    } else {
      candidates.push(item);
    }
  }

  // 極小 FAS 復元パス: 重みの大きいエッジから優先し、再追加しても閉路を作らない辺を復元する
  candidates.sort((a, b) => {
    const weightCmp = compareWeightsDesc(a.edge.weight, b.edge.weight);
    if (weightCmp !== 0) {
      return weightCmp;
    }
    return compareIds(a.edge.id, b.edge.id);
  });

  const removedIndices: number[] = [];
  for (const item of candidates) {
    if (!canReach(item.edge.target, item.edge.source, keptAdjacency)) {
      const neighbors = keptNeighborSets.get(item.edge.source);
      if (neighbors && !neighbors.has(item.edge.target)) {
        neighbors.add(item.edge.target);
        keptAdjacency.get(item.edge.source)?.push(item.edge.target);
      }
    } else {
      removedIndices.push(item.edgeIndex);
    }
  }

  return removedIndices;
}

/**
 * SCC 分解と重み付き Greedy FAS（Eades-Lin-Smyth）により閉路を除去する。
 * 複数 SCC 間のブリッジエッジは閉路に関与しないため、重みに関わらず保持する。
 * 自己ループは除去し removedEdges に含め、未登録ノード参照エッジは無視する。
 */
export function removeCycles<TEdge extends DagEdgeLike>(
  nodes: readonly DagNodeLike[],
  edges: readonly TEdge[],
): RemoveCyclesResult<TEdge> {
  const nodeIdSet = assertUniqueNodeIds(nodes);
  const removedIndexSet = new Set<number>();
  const validEdgeIndices = new Set<number>();
  const sccAdjacencySets = new Map<CanonicalId, Set<CanonicalId>>();

  for (const id of nodeIdSet) {
    sccAdjacencySets.set(id, new Set<CanonicalId>());
  }

  for (let i = 0; i < edges.length; i += 1) {
    const edge = edges[i];
    if (!nodeIdSet.has(edge.source) || !nodeIdSet.has(edge.target)) {
      continue;
    }
    validEdgeIndices.add(i);

    if (edge.source === edge.target) {
      removedIndexSet.add(i);
      continue;
    }
    sccAdjacencySets.get(edge.source)?.add(edge.target);
  }

  const sccAdjacency = new Map<CanonicalId, CanonicalId[]>();
  for (const [id, targets] of sccAdjacencySets) {
    sccAdjacency.set(id, [...targets].sort(compareIds));
  }

  const sccs = computeStronglyConnectedComponents([...nodeIdSet], sccAdjacency);
  const sccIdByNode = new Map<CanonicalId, number>();
  for (let sccIndex = 0; sccIndex < sccs.length; sccIndex += 1) {
    for (const nodeId of sccs[sccIndex]) {
      sccIdByNode.set(nodeId, sccIndex);
    }
  }

  const edgesByScc = new Map<number, IndexedEdge<TEdge>[]>();
  for (const edgeIndex of validEdgeIndices) {
    if (removedIndexSet.has(edgeIndex)) {
      continue;
    }
    const edge = edges[edgeIndex];
    const sourceScc = sccIdByNode.get(edge.source);
    const targetScc = sccIdByNode.get(edge.target);
    if (sourceScc === undefined || sourceScc !== targetScc) {
      continue;
    }
    if (sccs[sourceScc].length < 2) {
      continue;
    }
    let list = edgesByScc.get(sourceScc);
    if (list === undefined) {
      list = [];
      edgesByScc.set(sourceScc, list);
    }
    list.push({ edgeIndex, edge });
  }

  for (const [sccIndex, sccEdges] of edgesByScc) {
    const removed = computeRemovedEdgeIndicesForScc(sccs[sccIndex], sccEdges);
    for (const idx of removed) {
      removedIndexSet.add(idx);
    }
  }

  const keptEdges: TEdge[] = [];
  const removedEdges: TEdge[] = [];
  for (let i = 0; i < edges.length; i += 1) {
    if (!validEdgeIndices.has(i)) {
      continue;
    }
    if (removedIndexSet.has(i)) {
      removedEdges.push(edges[i]);
    } else {
      keptEdges.push(edges[i]);
    }
  }

  return { edges: keptEdges, removedEdges };
}

/**
 * DAG に対して推移簡約を行い、迂回経路で到達可能な冗長エッジおよび重複平行エッジを除去する。
 * 対象グラフに循環依存や自己ループが含まれる場合は例外を送出する。
 */
export function transitiveReduction<TEdge extends DagEdgeLike>(
  nodes: readonly DagNodeLike[],
  edges: readonly TEdge[],
): TransitiveReductionResult<TEdge> {
  assertUniqueNodeIds(nodes);

  const indexById = new Map<CanonicalId, number>();
  for (let i = 0; i < nodes.length; i += 1) {
    indexById.set(nodes[i].id, i);
  }

  const removedIndexSet = new Set<number>();
  const validEdgeIndices = new Set<number>();
  const representativeByPair = new Map<string, IndexedEdge<TEdge>>();

  for (let i = 0; i < edges.length; i += 1) {
    const edge = edges[i];
    const u = indexById.get(edge.source);
    const v = indexById.get(edge.target);
    if (u === undefined || v === undefined) {
      continue;
    }
    if (u === v) {
      throw new Error("推移簡約の対象グラフに循環依存が含まれています。");
    }
    validEdgeIndices.add(i);

    const pairKey = `${u}:${v}`;
    const existing = representativeByPair.get(pairKey);
    if (existing === undefined) {
      representativeByPair.set(pairKey, { edgeIndex: i, edge });
      continue;
    }

    const weightCmp = compareWeightsDesc(edge.weight, existing.edge.weight);
    const shouldReplace =
      weightCmp < 0 || (weightCmp === 0 && compareIds(edge.id, existing.edge.id) < 0);

    if (shouldReplace) {
      removedIndexSet.add(existing.edgeIndex);
      representativeByPair.set(pairKey, { edgeIndex: i, edge });
    } else {
      removedIndexSet.add(i);
    }
  }

  const nodeCount = nodes.length;
  const inDegree: number[] = Array.from({ length: nodeCount }, () => 0);
  const outgoing: number[][] = Array.from({ length: nodeCount }, () => []);
  const representatives: Array<{ u: number; v: number; edgeIndex: number }> = [];

  for (const item of representativeByPair.values()) {
    const u = indexById.get(item.edge.source);
    const v = indexById.get(item.edge.target);
    if (u === undefined || v === undefined) {
      continue;
    }
    outgoing[u].push(v);
    inDegree[v] += 1;
    representatives.push({ u, v, edgeIndex: item.edgeIndex });
  }

  const queue: number[] = [];
  for (let i = 0; i < nodeCount; i += 1) {
    if (inDegree[i] === 0) {
      queue.push(i);
    }
  }

  const topoOrder: number[] = [];
  let head = 0;
  while (head < queue.length) {
    const u = queue[head];
    head += 1;
    topoOrder.push(u);

    for (const v of outgoing[u]) {
      inDegree[v] -= 1;
      if (inDegree[v] === 0) {
        queue.push(v);
      }
    }
  }

  if (topoOrder.length !== nodeCount) {
    throw new Error("推移簡約の対象グラフに循環依存が含まれています。");
  }

  // BigInt ビットマスク DP で各頂点からの全到達集合・長さ2以上の間接到達集合を求める
  const reachableMask: bigint[] = Array.from({ length: nodeCount }, () => 0n);
  const indirectMask: bigint[] = Array.from({ length: nodeCount }, () => 0n);

  for (let i = topoOrder.length - 1; i >= 0; i -= 1) {
    const u = topoOrder[i];
    let reach = 0n;
    let indirect = 0n;

    for (const v of outgoing[u]) {
      reach |= (1n << BigInt(v)) | reachableMask[v];
      indirect |= reachableMask[v];
    }

    reachableMask[u] = reach;
    indirectMask[u] = indirect;
  }

  for (const rep of representatives) {
    if ((indirectMask[rep.u] & (1n << BigInt(rep.v))) !== 0n) {
      removedIndexSet.add(rep.edgeIndex);
    }
  }

  const keptEdges: TEdge[] = [];
  const removedEdges: TEdge[] = [];
  for (let i = 0; i < edges.length; i += 1) {
    if (!validEdgeIndices.has(i)) {
      continue;
    }
    if (removedIndexSet.has(i)) {
      removedEdges.push(edges[i]);
    } else {
      keptEdges.push(edges[i]);
    }
  }

  return { edges: keptEdges, removedEdges };
}

/**
 * 閉路除去（Greedy FAS）と推移簡約を順に実行してグラフを正規化 DAG に変換する。
 */
export function normalizeDag<TEdge extends DagEdgeLike>(
  nodes: readonly DagNodeLike[],
  edges: readonly TEdge[],
): NormalizeDagResult<TEdge> {
  const cycleResult = removeCycles(nodes, edges);
  const reducedResult = transitiveReduction(nodes, cycleResult.edges);

  return {
    edges: reducedResult.edges,
    removedCycleEdges: cycleResult.removedEdges,
    removedTransitiveEdges: reducedResult.removedEdges,
  };
}

/**
 * 到達目標ノードから逆方向 BFS を行い、既知ノードで探索を打ち切って
 * 実際に予習が必要なサブグラフ・目標からの最短ホップ数・UI 4状態を算出する。
 */
export function pruneKnownByReverseBfs<
  TNode extends DagNodeLike = ConceptNode,
  TEdge extends DagEdgeLike = PrerequisiteEdge,
>(input: PruneKnownInput<TNode, TEdge>): PruneKnownResult<TNode, TEdge> {
  const { nodes, edges, targetNodeId, knownIds } = input;
  const nodeIdSet = assertUniqueNodeIds(nodes);

  const knownNodeIds = new Set<CanonicalId>();
  for (const node of nodes) {
    if (knownIds.has(node.id)) {
      knownNodeIds.add(node.id);
    }
  }

  const prerequisitesByTarget = new Map<CanonicalId, CanonicalId[]>();
  for (const edge of edges) {
    if (edge.source === edge.target) {
      continue;
    }
    if (!nodeIdSet.has(edge.source) || !nodeIdSet.has(edge.target)) {
      continue;
    }
    let list = prerequisitesByTarget.get(edge.target);
    if (list === undefined) {
      list = [];
      prerequisitesByTarget.set(edge.target, list);
    }
    list.push(edge.source);
  }

  const activeNodeIds = new Set<CanonicalId>();
  const depths = new Map<CanonicalId, number>();

  if (nodeIdSet.has(targetNodeId) && !knownIds.has(targetNodeId)) {
    activeNodeIds.add(targetNodeId);
    depths.set(targetNodeId, 0);
    const queue: CanonicalId[] = [targetNodeId];
    let head = 0;

    while (head < queue.length) {
      const current = queue[head];
      head += 1;
      const nextDepth = (depths.get(current) ?? 0) + 1;

      for (const prereqId of prerequisitesByTarget.get(current) ?? []) {
        if (knownIds.has(prereqId)) {
          continue;
        }
        if (!activeNodeIds.has(prereqId)) {
          activeNodeIds.add(prereqId);
          depths.set(prereqId, nextDepth);
          queue.push(prereqId);
        }
      }
    }
  }

  const activeNodes = nodes.filter((node) => activeNodeIds.has(node.id));
  const activeEdges = edges.filter(
    (edge) => activeNodeIds.has(edge.source) && activeNodeIds.has(edge.target),
  );

  const prunedNodeIds = new Set<CanonicalId>();
  const nodeStatuses = new Map<CanonicalId, NodeLearningStatus>();

  for (const node of nodes) {
    if (knownNodeIds.has(node.id)) {
      nodeStatuses.set(node.id, "known");
    } else if (activeNodeIds.has(node.id)) {
      nodeStatuses.set(node.id, node.id === targetNodeId ? "target" : "unlearned");
    } else {
      prunedNodeIds.add(node.id);
      nodeStatuses.set(node.id, "pruned");
    }
  }

  return {
    activeNodeIds,
    activeNodes,
    activeEdges,
    knownNodeIds,
    prunedNodeIds,
    depths,
    nodeStatuses,
  };
}

/**
 * 決定論的タイブレーク（depth 降順 → 出次数降順 → ID 昇順）付き Kahn 法で
 * トポロジカルソートを行う。循環依存が含まれる場合は例外を送出する。
 */
export function kahnTopologicalSort<
  TNode extends DagNodeLike = ConceptNode,
  TEdge extends Pick<DagEdgeLike, "source" | "target"> = PrerequisiteEdge,
>(input: KahnSortInput<TNode, TEdge>): CanonicalId[] {
  const { nodes, edges, depths } = input;
  const nodeIdSet = assertUniqueNodeIds(nodes);

  const inDegree = new Map<CanonicalId, number>();
  const outDegree = new Map<CanonicalId, number>();
  const dependents = new Map<CanonicalId, CanonicalId[]>();
  const seenEdgeKeys = new Set<string>();

  for (const node of nodes) {
    inDegree.set(node.id, 0);
    outDegree.set(node.id, 0);
    dependents.set(node.id, []);
  }

  for (const edge of edges) {
    if (!nodeIdSet.has(edge.source) || !nodeIdSet.has(edge.target)) {
      continue;
    }
    const edgeKey = `${edge.source}\0${edge.target}`;
    if (seenEdgeKeys.has(edgeKey)) {
      continue;
    }
    seenEdgeKeys.add(edgeKey);

    // 自己ループも含め入次数に加算することで循環依存として確実に検知する
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
    outDegree.set(edge.source, (outDegree.get(edge.source) ?? 0) + 1);
    dependents.get(edge.source)?.push(edge.target);
  }

  const comparePriority = (a: CanonicalId, b: CanonicalId): number => {
    const depthA = depths?.get(a) ?? -1;
    const depthB = depths?.get(b) ?? -1;
    if (depthA !== depthB) {
      return depthB - depthA;
    }

    const outA = outDegree.get(a) ?? 0;
    const outB = outDegree.get(b) ?? 0;
    if (outA !== outB) {
      return outB - outA;
    }

    return compareIds(a, b);
  };

  const heap = new MinHeap<CanonicalId>(comparePriority);
  for (const [id, degree] of inDegree) {
    if (degree === 0) {
      heap.push(id);
    }
  }

  const orderedIds: CanonicalId[] = [];
  while (heap.size > 0) {
    const currentId = heap.pop();
    if (currentId === undefined) {
      break;
    }
    orderedIds.push(currentId);

    for (const nextId of dependents.get(currentId) ?? []) {
      const nextDegree = (inDegree.get(nextId) ?? 0) - 1;
      inDegree.set(nextId, nextDegree);
      if (nextDegree === 0) {
        heap.push(nextId);
      }
    }
  }

  if (orderedIds.length !== nodes.length) {
    throw new Error("前提知識グラフに循環依存が含まれています。");
  }

  return orderedIds;
}

/**
 * 逆方向 BFS による既知枝刈りと決定論的 Kahn 法ソートを組み合わせて予習プランを算出する。
 */
export function buildStudyPlan<
  TNode extends DagNodeLike = ConceptNode,
  TEdge extends DagEdgeLike = PrerequisiteEdge,
>(input: PruneKnownInput<TNode, TEdge>): StudyPlanResult<TNode, TEdge> {
  const pruned = pruneKnownByReverseBfs(input);
  const studyOrder = kahnTopologicalSort({
    nodes: pruned.activeNodes,
    edges: pruned.activeEdges,
    depths: pruned.depths,
  });

  return {
    ...pruned,
    studyOrder,
  };
}
