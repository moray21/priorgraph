import { isCanonicalId, resolveCanonicalId } from "../../domain/canonicalId";
import {
  pruneKnownByReverseBfs,
  type NodeLearningStatus,
  type StudyPlanResult,
} from "../../domain/dag";
import type {
  CanonicalId,
  ConceptNode,
  KnownConcept,
  PrerequisiteEdge,
  PriorGraph,
} from "../../domain/schema";
import type { MarkKnownInput } from "../../store/knownStore";
import { GRAPH_MODE_META, NODE_STATUS_META } from "./modeMeta";

/** 履歴サイドバーに表示するマップごとの学習進捗 */
export interface HistoryGraphProgress {
  total: number;
  known: number;
  pruned: number;
  remainingSteps: number;
  masteredCount: number;
  masteredPercent: number;
}

/** ピン留め・通常履歴へ分離・ソート済みのマップ一覧 */
export interface GroupedHistoryGraphs {
  pinned: PriorGraph[];
  regular: PriorGraph[];
}

/** 既知辞書内の概念が各マップでどのように使われているか */
export interface KnownConceptUsage {
  graphCount: number;
  activeGraphNodeId: CanonicalId | null;
}

/** ノード詳細パネルに表示する前提・依存隣接ノード項目 */
export interface AdjacentNodeItem {
  node: ConceptNode;
  status: NodeLearningStatus;
  reason?: string;
  weight: number;
  studyStep: number | null;
}

/** ノード詳細の Markdown 整形入力パラメータ */
export interface FormatNodeAsMarkdownParams {
  graphTitle: string | null;
  node: ConceptNode;
  status: NodeLearningStatus;
  prerequisites: readonly AdjacentNodeItem[];
  dependents: readonly AdjacentNodeItem[];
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

function normalizeSearchText(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

function sortGraphsDesc(graphs: readonly PriorGraph[]): PriorGraph[] {
  return [...graphs].sort((a, b) => {
    if (a.updatedAt !== b.updatedAt) {
      return a.updatedAt > b.updatedAt ? -1 : 1;
    }
    return compareIds(a.id, b.id);
  });
}

/**
 * 現在の既知 ID 集合に対するマップの学習進捗（逆方向 BFS 枝刈り反映済み）を計算する。
 */
export function computeGraphProgress(
  graph: PriorGraph,
  knownIds: ReadonlySet<CanonicalId>,
): HistoryGraphProgress {
  const total = graph.nodes.length;
  if (total === 0) {
    return {
      total: 0,
      known: 0,
      pruned: 0,
      remainingSteps: 0,
      masteredCount: 0,
      masteredPercent: 0,
    };
  }

  const prunedResult = pruneKnownByReverseBfs({
    nodes: graph.nodes,
    edges: graph.edges,
    targetNodeId: graph.targetNodeId,
    knownIds,
  });

  const known = prunedResult.knownNodeIds.size;
  const pruned = prunedResult.prunedNodeIds.size;
  const remainingSteps = prunedResult.activeNodes.length;
  const masteredCount = known + pruned;
  const masteredPercent = Math.round((masteredCount / total) * 100);

  return {
    total,
    known,
    pruned,
    remainingSteps,
    masteredCount,
    masteredPercent,
  };
}

/**
 * 履歴マップ一覧を検索クエリで絞り込み、ピン留めと通常履歴に分けて決定論的にソートする。
 */
export function filterAndSortHistoryGraphs(
  graphs: readonly PriorGraph[],
  query: string,
): GroupedHistoryGraphs {
  const normalizedQuery = normalizeSearchText(query);

  const matched =
    normalizedQuery.length === 0
      ? graphs
      : graphs.filter((graph) => {
          const candidates: Array<string | undefined> = [
            graph.title,
            GRAPH_MODE_META[graph.mode].label,
            graph.mode,
            graph.sourceMeta.rawInput,
            graph.sourceMeta.doi,
            graph.sourceMeta.arxivId,
            ...graph.nodes.map((node) => node.label),
          ];
          return candidates.some(
            (candidate) =>
              candidate !== undefined && normalizeSearchText(candidate).includes(normalizedQuery),
          );
        });

  const pinned = sortGraphsDesc(matched.filter((graph) => graph.pinned));
  const regular = sortGraphsDesc(matched.filter((graph) => !graph.pinned));

  return { pinned, regular };
}

/**
 * 既知概念一覧を検索クエリ（NFKC 正規化・大文字小文字無視）で絞り込む。
 */
export function filterKnownConcepts(
  concepts: readonly KnownConcept[],
  query: string,
): KnownConcept[] {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length === 0) {
    return [...concepts];
  }

  return concepts.filter((concept) => {
    const candidates = [concept.label, concept.canonicalId, ...concept.aliases];
    return candidates.some((candidate) => normalizeSearchText(candidate).includes(normalizedQuery));
  });
}

/**
 * 各既知概念が保存済みマップ何件で使用されているか、およびアクティブマップ内の対応ノード ID を集計する。
 * `aliases` に保持された昇格前の旧 Canonical ID も照合対象に含める。
 */
export function buildKnownUsageMap(
  graphs: readonly PriorGraph[],
  activeGraph: PriorGraph | null,
  concepts: readonly KnownConcept[],
): Map<CanonicalId, KnownConceptUsage> {
  const usageMap = new Map<CanonicalId, KnownConceptUsage>();
  const graphNodeIdSets = graphs.map((graph) => new Set(graph.nodes.map((node) => node.id)));
  const activeNodeIds = activeGraph?.nodes.map((node) => node.id) ?? [];

  for (const concept of concepts) {
    const matchKeys = new Set<CanonicalId>([concept.canonicalId]);
    for (const alias of concept.aliases) {
      if (isCanonicalId(alias)) {
        matchKeys.add(alias);
      }
    }

    let graphCount = 0;
    for (const nodeIdSet of graphNodeIdSets) {
      for (const key of matchKeys) {
        if (nodeIdSet.has(key)) {
          graphCount += 1;
          break;
        }
      }
    }

    let activeGraphNodeId: CanonicalId | null = null;
    for (const nodeId of activeNodeIds) {
      if (matchKeys.has(nodeId)) {
        activeGraphNodeId = nodeId;
        break;
      }
    }

    usageMap.set(concept.canonicalId, { graphCount, activeGraphNodeId });
  }

  return usageMap;
}

/**
 * 既知辞書フォームの入力文字列を `markKnown` 用の入力へ解決する。
 * 既存マップに ID またはラベルが一致するノードがあれば優先的に紐づける。
 */
export function resolveKnownConceptInput(
  rawInput: string,
  graphs: readonly PriorGraph[],
): MarkKnownInput | null {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const lowerTrimmed = trimmed.toLowerCase();
  const normalizedTrimmed = normalizeSearchText(trimmed);

  for (const graph of graphs) {
    for (const node of graph.nodes) {
      if (
        node.id.toLowerCase() === lowerTrimmed ||
        normalizeSearchText(node.label) === normalizedTrimmed
      ) {
        return { canonicalId: node.id, label: node.label };
      }
    }
  }

  if (isCanonicalId(trimmed)) {
    return { canonicalId: trimmed, label: trimmed };
  }

  return {
    canonicalId: resolveCanonicalId({ label: trimmed }),
    label: trimmed,
  };
}

function compareAdjacentItems(a: AdjacentNodeItem, b: AdjacentNodeItem): number {
  if (a.studyStep !== null && b.studyStep !== null && a.studyStep !== b.studyStep) {
    return a.studyStep - b.studyStep;
  }
  if (a.studyStep !== null && b.studyStep === null) {
    return -1;
  }
  if (a.studyStep === null && b.studyStep !== null) {
    return 1;
  }
  return compareIds(a.node.id, b.node.id);
}

/**
 * 指定ノードの前提ノード（source -> nodeId）と依存先ノード（nodeId -> target）を決定論的に抽出する。
 * 重複エッジがある場合は weight が最大のものを代表として採用する。
 */
export function getAdjacentNodes(
  graph: PriorGraph | null,
  nodeId: CanonicalId | null,
  studyPlan: StudyPlanResult<ConceptNode, PrerequisiteEdge> | null,
): { prerequisites: AdjacentNodeItem[]; dependents: AdjacentNodeItem[] } {
  if (graph === null || nodeId === null) {
    return { prerequisites: [], dependents: [] };
  }

  const nodeById = new Map<CanonicalId, ConceptNode>();
  for (const node of graph.nodes) {
    nodeById.set(node.id, node);
  }

  const stepById = new Map<CanonicalId, number>();
  if (studyPlan !== null) {
    studyPlan.studyOrder.forEach((id, index) => {
      stepById.set(id, index + 1);
    });
  }

  const buildItem = (neighbor: ConceptNode, edge: PrerequisiteEdge): AdjacentNodeItem => ({
    node: neighbor,
    status:
      studyPlan?.nodeStatuses.get(neighbor.id) ??
      (neighbor.id === graph.targetNodeId ? "target" : "unlearned"),
    reason: edge.reason,
    weight: edge.weight,
    studyStep: stepById.get(neighbor.id) ?? null,
  });

  const prerequisiteMap = new Map<CanonicalId, AdjacentNodeItem>();
  const dependentMap = new Map<CanonicalId, AdjacentNodeItem>();

  for (const edge of graph.edges) {
    if (edge.target === nodeId) {
      const sourceNode = nodeById.get(edge.source);
      if (sourceNode === undefined) {
        continue;
      }
      const existing = prerequisiteMap.get(sourceNode.id);
      if (existing === undefined || edge.weight > existing.weight) {
        prerequisiteMap.set(sourceNode.id, buildItem(sourceNode, edge));
      }
    } else if (edge.source === nodeId) {
      const targetNode = nodeById.get(edge.target);
      if (targetNode === undefined) {
        continue;
      }
      const existing = dependentMap.get(targetNode.id);
      if (existing === undefined || edge.weight > existing.weight) {
        dependentMap.set(targetNode.id, buildItem(targetNode, edge));
      }
    }
  }

  return {
    prerequisites: Array.from(prerequisiteMap.values()).sort(compareAdjacentItems),
    dependents: Array.from(dependentMap.values()).sort(compareAdjacentItems),
  };
}

/**
 * URL が安全な http / https スキームかどうかを判定する。
 */
export function isSafeHttpUrl(url: string | undefined): url is string {
  if (!url) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function formatAdjacentList(items: readonly AdjacentNodeItem[]): string[] {
  return items.map((item) => {
    const statusLabel = NODE_STATUS_META[item.status].label;
    const reasonText = item.reason ? ` — ${item.reason}` : "";
    return `- ${item.node.label}（${statusLabel}）${reasonText}`;
  });
}

/**
 * ノード詳細パネルの内容をクリップボードコピー用の Markdown 文字列へ整形する。
 */
export function formatNodeAsMarkdown(params: FormatNodeAsMarkdownParams): string {
  const { graphTitle, node, status, prerequisites, dependents } = params;
  const metaLines: string[] = [];
  if (graphTitle) {
    metaLines.push(`- マップ: ${graphTitle}`);
  }
  metaLines.push(`- ステータス: ${NODE_STATUS_META[status].label}`);
  metaLines.push(`- ID: \`${node.id}\``);
  if (isSafeHttpUrl(node.sourceUrl)) {
    metaLines.push(`- 参照: ${node.sourceUrl}`);
  }

  const sections: string[] = [
    `## ${node.label}`,
    metaLines.join("\n"),
    `### 要約\n${node.summary}`,
    `### なぜ必要か\n${node.whyNeeded}`,
  ];

  const trimmedLatex = node.formulaLatex?.trim();
  if (trimmedLatex) {
    sections.push(`### 数式\n$$\n${trimmedLatex}\n$$`);
  }

  if (prerequisites.length > 0) {
    sections.push(`### 前提知識\n${formatAdjacentList(prerequisites).join("\n")}`);
  }

  if (dependents.length > 0) {
    sections.push(`### 依存先\n${formatAdjacentList(dependents).join("\n")}`);
  }

  return sections.join("\n\n");
}
