import { temporal } from "zundo";
import { create } from "zustand";
import { buildStudyPlan, normalizeDag, type StudyPlanResult } from "../domain/dag";
import {
  PriorGraphSchema,
  SCHEMA_VERSION,
  type CanonicalId,
  type ConceptNode,
  type GraphMode,
  type PrerequisiteEdge,
  type PriorGraph,
  type SourceMeta,
} from "../domain/schema";
import { createLayoutClient, type LayoutClientLike } from "../workers/layoutClient";
import type { LayoutEdgeInput, LayoutNodeInput, LayoutResult } from "../workers/layoutTypes";
import { db, listActiveGraphs, type PriorGraphDB } from "./db";
import { MAX_GRAPH_HISTORY_LIMIT, useHistoryStore } from "./historyStore";
import { useKnownStore } from "./knownStore";
import { useSyncStore } from "./syncStore";
import { createSerialQueue, latestIsoTimestamp, nextMonotonicIsoTimestamp } from "./timestamp";

/** レイアウト計算対象スコープ */
export type LayoutScope = "all" | "active";

/** 新規マップ作成時の入力パラメータ */
export interface CreateGraphInput {
  id?: string;
  title: string;
  mode: GraphMode;
  sourceMeta: SourceMeta;
  targetNodeId: CanonicalId;
  nodes: ConceptNode[];
  edges: PrerequisiteEdge[];
  pinned?: boolean;
}

/** マップ作成時のオプション */
export interface CreateGraphOptions {
  activate?: boolean;
  targetDb?: PriorGraphDB;
}

/** グラフ更新・削除系のオプション */
export interface GraphMutationOptions {
  targetDb?: PriorGraphDB;
}

/** GraphStore の状態とアクション */
export interface GraphStoreState {
  graphs: PriorGraph[];
  activeGraphId: string | null;
  activeGraph: PriorGraph | null;
  studyPlan: StudyPlanResult<ConceptNode, PrerequisiteEdge> | null;
  layout: LayoutResult | null;
  layoutScope: LayoutScope;
  isLayouting: boolean;
  layoutError: string | null;
  latestLayoutRequestId: number;
  isHydrated: boolean;

  hydrate: (targetDb?: PriorGraphDB) => Promise<void>;
  selectGraph: (graphId: string | null) => Promise<LayoutResult | null>;
  createGraph: (input: CreateGraphInput, options?: CreateGraphOptions) => Promise<PriorGraph>;
  deleteGraph: (graphId: string, options?: GraphMutationOptions) => Promise<void>;
  togglePinGraph: (graphId: string, options?: GraphMutationOptions) => Promise<PriorGraph | null>;
  updateActiveGraph: (
    updater: (current: PriorGraph) => PriorGraph,
    targetDb?: PriorGraphDB,
  ) => Promise<PriorGraph | null>;
  addNode: (
    node: ConceptNode,
    edges?: PrerequisiteEdge[],
    targetDb?: PriorGraphDB,
  ) => Promise<PriorGraph | null>;
  updateNode: (
    nodeId: CanonicalId,
    patch: Partial<Omit<ConceptNode, "id" | "isTarget">>,
    targetDb?: PriorGraphDB,
  ) => Promise<PriorGraph | null>;
  removeNode: (nodeId: CanonicalId, targetDb?: PriorGraphDB) => Promise<PriorGraph | null>;
  addEdge: (edge: PrerequisiteEdge, targetDb?: PriorGraphDB) => Promise<PriorGraph | null>;
  removeEdge: (edgeId: string, targetDb?: PriorGraphDB) => Promise<PriorGraph | null>;
  setTargetNode: (targetNodeId: CanonicalId, targetDb?: PriorGraphDB) => Promise<PriorGraph | null>;
  mergeExpandedSubgraph: (
    parentNodeId: CanonicalId,
    newNodes: ConceptNode[],
    newEdges: PrerequisiteEdge[],
    targetDb?: PriorGraphDB,
  ) => Promise<PriorGraph | null>;
  applyTemporalStep: (
    direction: "undo" | "redo",
    targetDb?: PriorGraphDB,
  ) => Promise<PriorGraph | null>;
  applyRemoteGraphChanges: (changes: {
    upserted: PriorGraph[];
    deletedIds: string[];
  }) => Promise<boolean>;
  recomputeStudyPlanAndLayout: (
    knownIds?: ReadonlySet<CanonicalId>,
  ) => Promise<LayoutResult | null>;
  setLayoutScope: (scope: LayoutScope) => Promise<LayoutResult | null>;
  setLayoutClient: (client: LayoutClientLike) => void;
  reset: () => void;
}

const graphWriteQueue = createSerialQueue();
let activeLayoutClient: LayoutClientLike = createLayoutClient();

function compareIds(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function sortGraphsByUpdatedAtDesc(graphs: PriorGraph[]): PriorGraph[] {
  return [...graphs].sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) {
      return a.updatedAt > b.updatedAt ? -1 : 1;
    }
    return compareIds(a.id, b.id);
  });
}

function upsertGraphInList(graphs: PriorGraph[], graph: PriorGraph): PriorGraph[] {
  const filtered = graphs.filter((item) => item.id !== graph.id);
  return sortGraphsByUpdatedAtDesc([graph, ...filtered]);
}

function buildLayoutInputs(
  graph: PriorGraph,
  studyPlan: StudyPlanResult<ConceptNode, PrerequisiteEdge>,
  scope: LayoutScope,
): { nodes: LayoutNodeInput[]; edges: LayoutEdgeInput[] } {
  if (scope === "active") {
    return {
      nodes: studyPlan.activeNodes.map((node) => ({ id: node.id })),
      edges: studyPlan.activeEdges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
      })),
    };
  }

  // 全ノード描画時は予習順序を先頭にし、残りノードは ID 昇順で決定論的に並べる
  const nodeById = new Map<CanonicalId, ConceptNode>();
  for (const node of graph.nodes) {
    nodeById.set(node.id, node);
  }

  const orderedNodes: LayoutNodeInput[] = [];
  const addedIds = new Set<CanonicalId>();

  for (const id of studyPlan.studyOrder) {
    if (nodeById.has(id) && !addedIds.has(id)) {
      orderedNodes.push({ id });
      addedIds.add(id);
    }
  }

  const remainingIds = graph.nodes
    .map((node) => node.id)
    .filter((id) => !addedIds.has(id))
    .sort(compareIds);
  for (const id of remainingIds) {
    orderedNodes.push({ id });
  }

  return {
    nodes: orderedNodes,
    edges: graph.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
    })),
  };
}

function getInitialGraphSlice() {
  return {
    graphs: [] as PriorGraph[],
    activeGraphId: null as string | null,
    activeGraph: null as PriorGraph | null,
    studyPlan: null as StudyPlanResult<ConceptNode, PrerequisiteEdge> | null,
    layout: null as LayoutResult | null,
    layoutScope: "all" as LayoutScope,
    isLayouting: false,
    layoutError: null as string | null,
    latestLayoutRequestId: 0,
    isHydrated: false,
  };
}

/**
 * zundo の履歴トラッキングを一時停止して状態更新を行うヘルパー。
 * 復元後のタイムスタンプ再付与やマップ切替が余分な Undo 履歴を積まないようにする。
 */
function runWithoutTracking(fn: () => void): void {
  const temporal = useGraphStore.temporal.getState();
  temporal.pause();
  try {
    fn();
  } finally {
    temporal.resume();
  }
}

async function persistGraphAndMarkDirty(graph: PriorGraph, targetDb: PriorGraphDB): Promise<void> {
  await graphWriteQueue.enqueue(async () => {
    await targetDb.graphs.put(graph);
    await useSyncStore.getState().markGraphDirty(graph.id, targetDb);
  });
}

function commitActiveGraphEdit(
  nextGraph: PriorGraph,
  set: (partial: Partial<GraphStoreState>) => void,
  get: () => GraphStoreState,
  targetDb: PriorGraphDB,
): Promise<PriorGraph> {
  const normalized = normalizeDag(nextGraph.nodes, nextGraph.edges);
  const validated = PriorGraphSchema.parse({
    ...nextGraph,
    edges: normalized.edges,
  });

  // zundo が activeGraph の参照変化を検知して変更前状態を pastStates へ積む
  set({
    activeGraph: validated,
    activeGraphId: validated.id,
    graphs: upsertGraphInList(get().graphs, validated),
  });

  useHistoryStore.getState().pushGraphEntry(validated.id);
  void get().recomputeStudyPlanAndLayout();

  return persistGraphAndMarkDirty(validated, targetDb).then(() => validated);
}

/**
 * 学習マップ一覧・アクティブマップ（zundo Undo/Redo 付き）・予習プラン・ELK レイアウト結果を管理するストア。
 */
export const useGraphStore = create<GraphStoreState>()(
  temporal(
    (set, get) => ({
      ...getInitialGraphSlice(),

      async hydrate(targetDb: PriorGraphDB = db): Promise<void> {
        const activeGraphs = await listActiveGraphs(targetDb);
        const firstGraph = activeGraphs[0] ?? null;

        runWithoutTracking(() => {
          set({
            graphs: activeGraphs,
            activeGraphId: firstGraph?.id ?? null,
            activeGraph: firstGraph,
            isHydrated: true,
          });
        });

        useGraphStore.temporal.getState().clear();
        useHistoryStore.getState().clearGraphEntries();
        await get().recomputeStudyPlanAndLayout();
      },

      async selectGraph(graphId: string | null): Promise<LayoutResult | null> {
        const state = get();
        if (graphId === state.activeGraphId) {
          return state.layout;
        }

        // マップ閲覧・選択切替のみでは updatedAt を一切更新しない
        const nextGraph =
          graphId === null ? null : (state.graphs.find((item) => item.id === graphId) ?? null);

        if (graphId !== null && nextGraph === null) {
          return state.layout;
        }

        runWithoutTracking(() => {
          set({
            activeGraphId: nextGraph?.id ?? null,
            activeGraph: nextGraph,
            layout: null,
          });
        });

        useGraphStore.temporal.getState().clear();
        useHistoryStore.getState().clearGraphEntries();
        return get().recomputeStudyPlanAndLayout();
      },

      async createGraph(
        input: CreateGraphInput,
        options: CreateGraphOptions = {},
      ): Promise<PriorGraph> {
        const targetDb = options.targetDb ?? db;
        const activate = options.activate ?? true;
        const nowIso = nextMonotonicIsoTimestamp();
        const normalized = normalizeDag(input.nodes, input.edges);

        const graph = PriorGraphSchema.parse({
          schemaVersion: SCHEMA_VERSION,
          id: input.id ?? crypto.randomUUID(),
          title: input.title,
          mode: input.mode,
          sourceMeta: input.sourceMeta,
          targetNodeId: input.targetNodeId,
          nodes: input.nodes,
          edges: normalized.edges,
          pinned: input.pinned ?? false,
          createdAt: nowIso,
          updatedAt: nowIso,
        });

        const nextGraphs = upsertGraphInList(get().graphs, graph);
        runWithoutTracking(() => {
          set(
            activate
              ? {
                  graphs: nextGraphs,
                  activeGraphId: graph.id,
                  activeGraph: graph,
                }
              : { graphs: nextGraphs },
          );
        });

        if (activate) {
          useGraphStore.temporal.getState().clear();
          useHistoryStore.getState().clearGraphEntries();
          void get().recomputeStudyPlanAndLayout();
        }

        await persistGraphAndMarkDirty(graph, targetDb);
        return graph;
      },

      async deleteGraph(graphId: string, options: GraphMutationOptions = {}): Promise<void> {
        const targetDb = options.targetDb ?? db;
        const state = get();
        const target = state.graphs.find((item) => item.id === graphId);
        if (!target) {
          return;
        }

        const deletedAt = nextMonotonicIsoTimestamp(target.updatedAt);
        const tombstone = PriorGraphSchema.parse({
          ...target,
          updatedAt: deletedAt,
          deletedAt,
        });

        const remaining = state.graphs.filter((item) => item.id !== graphId);
        const wasActive = state.activeGraphId === graphId;
        const nextActive = wasActive ? (remaining[0] ?? null) : state.activeGraph;

        runWithoutTracking(() => {
          set({
            graphs: remaining,
            activeGraphId: nextActive?.id ?? null,
            activeGraph: nextActive,
          });
        });

        if (wasActive) {
          useGraphStore.temporal.getState().clear();
          useHistoryStore.getState().clearGraphEntries();
          void get().recomputeStudyPlanAndLayout();
        }

        await persistGraphAndMarkDirty(tombstone, targetDb);
      },

      async togglePinGraph(
        graphId: string,
        options: GraphMutationOptions = {},
      ): Promise<PriorGraph | null> {
        const targetDb = options.targetDb ?? db;
        const state = get();
        const target = state.graphs.find((item) => item.id === graphId);
        if (!target) {
          return null;
        }

        const updated = PriorGraphSchema.parse({
          ...target,
          pinned: !target.pinned,
          updatedAt: nextMonotonicIsoTimestamp(target.updatedAt),
        });

        runWithoutTracking(() => {
          set({
            graphs: upsertGraphInList(get().graphs, updated),
            activeGraph: state.activeGraphId === graphId ? updated : state.activeGraph,
          });
        });

        await persistGraphAndMarkDirty(updated, targetDb);
        return updated;
      },

      async updateActiveGraph(
        updater: (current: PriorGraph) => PriorGraph,
        targetDb: PriorGraphDB = db,
      ): Promise<PriorGraph | null> {
        const current = get().activeGraph;
        if (current === null) {
          return null;
        }

        const updated = updater(current);
        const stamped: PriorGraph = {
          ...updated,
          id: current.id,
          createdAt: current.createdAt,
          updatedAt: nextMonotonicIsoTimestamp(current.updatedAt),
        };

        return commitActiveGraphEdit(stamped, set, get, targetDb);
      },

      async addNode(
        node: ConceptNode,
        edges: PrerequisiteEdge[] = [],
        targetDb: PriorGraphDB = db,
      ): Promise<PriorGraph | null> {
        const current = get().activeGraph;
        if (current === null) {
          return null;
        }

        const exists = current.nodes.some((item) => item.id === node.id);
        const nextNodes = exists
          ? current.nodes.map((item) => (item.id === node.id ? node : item))
          : [...current.nodes, node];

        return commitActiveGraphEdit(
          {
            ...current,
            nodes: nextNodes,
            edges: [...current.edges, ...edges],
            updatedAt: nextMonotonicIsoTimestamp(current.updatedAt),
          },
          set,
          get,
          targetDb,
        );
      },

      async updateNode(
        nodeId: CanonicalId,
        patch: Partial<Omit<ConceptNode, "id" | "isTarget">>,
        targetDb: PriorGraphDB = db,
      ): Promise<PriorGraph | null> {
        const current = get().activeGraph;
        if (current === null) {
          return null;
        }

        const index = current.nodes.findIndex((item) => item.id === nodeId);
        if (index === -1) {
          return current;
        }

        const nextNodes = current.nodes.map((item) =>
          item.id === nodeId ? { ...item, ...patch, id: item.id, isTarget: item.isTarget } : item,
        );

        return commitActiveGraphEdit(
          {
            ...current,
            nodes: nextNodes,
            updatedAt: nextMonotonicIsoTimestamp(current.updatedAt),
          },
          set,
          get,
          targetDb,
        );
      },

      async removeNode(
        nodeId: CanonicalId,
        targetDb: PriorGraphDB = db,
      ): Promise<PriorGraph | null> {
        const current = get().activeGraph;
        if (current === null) {
          return null;
        }

        if (nodeId === current.targetNodeId) {
          throw new Error("到達目標ノードは削除できません。");
        }

        const exists = current.nodes.some((item) => item.id === nodeId);
        if (!exists) {
          return current;
        }

        const nextNodes = current.nodes.filter((item) => item.id !== nodeId);
        const nextEdges = current.edges.filter(
          (edge) => edge.source !== nodeId && edge.target !== nodeId,
        );

        return commitActiveGraphEdit(
          {
            ...current,
            nodes: nextNodes,
            edges: nextEdges,
            updatedAt: nextMonotonicIsoTimestamp(current.updatedAt),
          },
          set,
          get,
          targetDb,
        );
      },

      async addEdge(
        edge: PrerequisiteEdge,
        targetDb: PriorGraphDB = db,
      ): Promise<PriorGraph | null> {
        const current = get().activeGraph;
        if (current === null) {
          return null;
        }

        if (edge.source === edge.target) {
          throw new Error("自己ループエッジは追加できません。");
        }

        const nodeIds = new Set(current.nodes.map((node) => node.id));
        if (!nodeIds.has(edge.source) || !nodeIds.has(edge.target)) {
          throw new Error("存在しないノードを参照するエッジは追加できません。");
        }

        return commitActiveGraphEdit(
          {
            ...current,
            edges: [...current.edges, edge],
            updatedAt: nextMonotonicIsoTimestamp(current.updatedAt),
          },
          set,
          get,
          targetDb,
        );
      },

      async removeEdge(edgeId: string, targetDb: PriorGraphDB = db): Promise<PriorGraph | null> {
        const current = get().activeGraph;
        if (current === null) {
          return null;
        }

        const nextEdges = current.edges.filter((edge) => edge.id !== edgeId);
        if (nextEdges.length === current.edges.length) {
          return current;
        }

        return commitActiveGraphEdit(
          {
            ...current,
            edges: nextEdges,
            updatedAt: nextMonotonicIsoTimestamp(current.updatedAt),
          },
          set,
          get,
          targetDb,
        );
      },

      async setTargetNode(
        targetNodeId: CanonicalId,
        targetDb: PriorGraphDB = db,
      ): Promise<PriorGraph | null> {
        const current = get().activeGraph;
        if (current === null) {
          return null;
        }

        const exists = current.nodes.some((node) => node.id === targetNodeId);
        if (!exists) {
          throw new Error(`存在しない到達目標ノードです: ${targetNodeId}`);
        }

        if (current.targetNodeId === targetNodeId) {
          return current;
        }

        const nextNodes = current.nodes.map((node) => ({
          ...node,
          isTarget: node.id === targetNodeId,
        }));

        return commitActiveGraphEdit(
          {
            ...current,
            targetNodeId,
            nodes: nextNodes,
            updatedAt: nextMonotonicIsoTimestamp(current.updatedAt),
          },
          set,
          get,
          targetDb,
        );
      },

      async mergeExpandedSubgraph(
        parentNodeId: CanonicalId,
        newNodes: ConceptNode[],
        newEdges: PrerequisiteEdge[],
        targetDb: PriorGraphDB = db,
      ): Promise<PriorGraph | null> {
        const current = get().activeGraph;
        if (current === null) {
          return null;
        }

        const nodeMap = new Map<CanonicalId, ConceptNode>();
        for (const node of current.nodes) {
          nodeMap.set(node.id, node.id === parentNodeId ? { ...node, expanded: true } : node);
        }

        for (const node of newNodes) {
          if (!nodeMap.has(node.id)) {
            nodeMap.set(node.id, {
              ...node,
              isTarget: node.id === current.targetNodeId,
            });
          }
        }

        const edgeMap = new Map<string, PrerequisiteEdge>();
        for (const edge of current.edges) {
          edgeMap.set(edge.id, edge);
        }
        for (const edge of newEdges) {
          if (!edgeMap.has(edge.id)) {
            edgeMap.set(edge.id, edge);
          }
        }

        return commitActiveGraphEdit(
          {
            ...current,
            nodes: Array.from(nodeMap.values()),
            edges: Array.from(edgeMap.values()),
            updatedAt: nextMonotonicIsoTimestamp(current.updatedAt),
          },
          set,
          get,
          targetDb,
        );
      },

      async applyTemporalStep(
        direction: "undo" | "redo",
        targetDb: PriorGraphDB = db,
      ): Promise<PriorGraph | null> {
        const previousActive = get().activeGraph;
        if (previousActive === null) {
          return null;
        }

        const temporal = useGraphStore.temporal.getState();
        const stack = direction === "undo" ? temporal.pastStates : temporal.futureStates;
        if (stack.length === 0) {
          return null;
        }

        runWithoutTracking(() => {
          temporal[direction]();
        });

        const restored = get().activeGraph;
        if (restored === null) {
          return null;
        }

        // LWW 同期と整合させるため、Undo/Redo 後も必ず新しい単調増加 updatedAt を発行して再保存する
        const latestPrevious = latestIsoTimestamp(previousActive.updatedAt, restored.updatedAt);
        const stamped = PriorGraphSchema.parse({
          ...restored,
          updatedAt: nextMonotonicIsoTimestamp(latestPrevious),
        });

        runWithoutTracking(() => {
          set({
            activeGraph: stamped,
            activeGraphId: stamped.id,
            graphs: upsertGraphInList(get().graphs, stamped),
          });
        });

        void get().recomputeStudyPlanAndLayout();
        await persistGraphAndMarkDirty(stamped, targetDb);
        return stamped;
      },

      async applyRemoteGraphChanges(changes: {
        upserted: PriorGraph[];
        deletedIds: string[];
      }): Promise<boolean> {
        if (changes.upserted.length === 0 && changes.deletedIds.length === 0) {
          return false;
        }

        const state = get();
        const graphMap = new Map<string, PriorGraph>();
        for (const graph of state.graphs) {
          graphMap.set(graph.id, graph);
        }

        const removedIds = new Set<string>(changes.deletedIds);
        for (const id of removedIds) {
          graphMap.delete(id);
        }

        let activeGraphUpdated = false;
        let activeGraphDeleted =
          state.activeGraphId !== null && removedIds.has(state.activeGraphId);

        for (const remoteGraph of changes.upserted) {
          if (remoteGraph.deletedAt != null) {
            graphMap.delete(remoteGraph.id);
            removedIds.add(remoteGraph.id);
            if (remoteGraph.id === state.activeGraphId) {
              activeGraphDeleted = true;
            }
          } else {
            graphMap.set(remoteGraph.id, remoteGraph);
            if (remoteGraph.id === state.activeGraphId) {
              activeGraphUpdated = true;
            }
          }
        }

        const nextGraphs = sortGraphsByUpdatedAtDesc(Array.from(graphMap.values()));

        // 閲覧中マップが無影響の場合は activeGraph と Undo 履歴を一切変更しない
        if (!activeGraphDeleted && !activeGraphUpdated) {
          runWithoutTracking(() => {
            set({ graphs: nextGraphs });
          });
          return false;
        }

        if (activeGraphDeleted) {
          const nextActive = nextGraphs[0] ?? null;
          runWithoutTracking(() => {
            set({
              graphs: nextGraphs,
              activeGraphId: nextActive?.id ?? null,
              activeGraph: nextActive,
              layout: null,
            });
          });
          useGraphStore.temporal.getState().clear();
          useHistoryStore.getState().clearGraphEntries();
          await get().recomputeStudyPlanAndLayout();
          return true;
        }

        const nextActiveGraph =
          state.activeGraphId !== null ? (graphMap.get(state.activeGraphId) ?? null) : null;
        runWithoutTracking(() => {
          set({
            graphs: nextGraphs,
            activeGraph: nextActiveGraph,
            layout: null,
          });
        });
        await get().recomputeStudyPlanAndLayout();
        return true;
      },

      async recomputeStudyPlanAndLayout(
        knownIds?: ReadonlySet<CanonicalId>,
      ): Promise<LayoutResult | null> {
        const state = get();
        const activeGraph = state.activeGraph;

        if (activeGraph === null) {
          activeLayoutClient.cancelPending();
          runWithoutTracking(() => {
            set({
              studyPlan: null,
              layout: null,
              isLayouting: false,
              layoutError: null,
              latestLayoutRequestId: activeLayoutClient.getLatestRequestId(),
            });
          });
          return null;
        }

        const effectiveKnownIds = knownIds ?? useKnownStore.getState().knownIds;
        // 枝刈りとトポロジカルソートは UI 即応性のため同期的に計算して即時反映する
        const studyPlan = buildStudyPlan({
          nodes: activeGraph.nodes,
          edges: activeGraph.edges,
          targetNodeId: activeGraph.targetNodeId,
          knownIds: effectiveKnownIds,
        });

        const layoutInputs = buildLayoutInputs(activeGraph, studyPlan, state.layoutScope);
        const layoutPromise = activeLayoutClient.requestLayout(layoutInputs);
        const requestId = activeLayoutClient.getLatestRequestId();

        runWithoutTracking(() => {
          set({
            studyPlan,
            isLayouting: true,
            layoutError: null,
            latestLayoutRequestId: requestId,
          });
        });

        try {
          const result = await layoutPromise;
          // 古い世代のレスポンスまたはキャンセル済み結果は破棄する
          if (result === null || result.requestId !== get().latestLayoutRequestId) {
            return null;
          }

          runWithoutTracking(() => {
            set({
              layout: result,
              isLayouting: false,
              layoutError: null,
            });
          });
          return result;
        } catch (error) {
          if (requestId !== get().latestLayoutRequestId) {
            return null;
          }
          const message = error instanceof Error ? error.message : String(error);
          runWithoutTracking(() => {
            set({
              isLayouting: false,
              layoutError: message,
            });
          });
          return null;
        }
      },

      async setLayoutScope(scope: LayoutScope): Promise<LayoutResult | null> {
        if (get().layoutScope === scope) {
          return get().layout;
        }
        runWithoutTracking(() => {
          set({ layoutScope: scope, layout: null });
        });
        return get().recomputeStudyPlanAndLayout();
      },

      setLayoutClient(client: LayoutClientLike): void {
        if (activeLayoutClient !== client) {
          activeLayoutClient.dispose();
        }
        activeLayoutClient = client;
      },

      reset(): void {
        activeLayoutClient.dispose();
        activeLayoutClient = createLayoutClient();
        runWithoutTracking(() => {
          set(getInitialGraphSlice());
        });
        useGraphStore.temporal.getState().clear();
      },
    }),
    {
      partialize: (state) => ({ activeGraph: state.activeGraph }),
      // activeGraph の参照が変わった編集操作のみ履歴へ積み、studyPlan/layout 等の派生値更新を除外する
      equality: (past, current) => past.activeGraph === current.activeGraph,
      limit: MAX_GRAPH_HISTORY_LIMIT,
    },
  ),
);

// 既知辞書が変化したら即座に枝刈り・ソート・Worker レイアウトを再計算する
useKnownStore.subscribe((state, prev) => {
  if (state.knownIds !== prev.knownIds && useGraphStore.getState().activeGraph !== null) {
    void useGraphStore.getState().recomputeStudyPlanAndLayout(state.knownIds);
  }
});

// 既知トグル等の非グラフ操作で未来履歴が消えたとき zundo 側の futureStates も同期クリアする
useHistoryStore.subscribe((state, prev) => {
  if (state.clearGraphFutureNonce !== prev.clearGraphFutureNonce) {
    useGraphStore.temporal.setState({ futureStates: [] });
  }
});
