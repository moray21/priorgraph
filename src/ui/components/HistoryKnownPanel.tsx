import { ArrowUpRight, BookOpen, Pin, PinOff, Plus, Search, Trash2, Undo2, X } from "lucide-react";
import { useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { PriorGraph } from "../../domain/schema";
import { useGraphStore } from "../../store/graphStore";
import { useKnownStore } from "../../store/knownStore";
import { useUiStore, type HistoryPanelTab } from "../../store/uiStore";
import { GRAPH_MODE_META } from "./modeMeta";
import { HistorySyncSection } from "./HistorySyncSection";
import {
  buildKnownUsageMap,
  computeGraphProgress,
  filterAndSortHistoryGraphs,
  filterKnownConcepts,
  resolveKnownConceptInput,
  type HistoryGraphProgress,
} from "./rightPanelUtils";

/** HistoryKnownPanel のプロパティ */
export interface HistoryKnownPanelProps {
  /** パネルを閉じるコールバック */
  onClose: () => void;
  /** 操作結果をライブリージョンへ通知するコールバック */
  onAnnounce?: (message: string) => void;
}

const TAB_ORDER: readonly HistoryPanelTab[] = ["graphs", "known"];

interface HistoryGraphRowProps {
  graph: PriorGraph;
  isActive: boolean;
  isConfirmingDelete: boolean;
  progress: HistoryGraphProgress;
  onSelect: (graphId: string) => void;
  onTogglePin: (graph: PriorGraph) => void;
  onRequestDelete: (graphId: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (graph: PriorGraph) => void;
}

function HistoryGraphRow({
  graph,
  isActive,
  isConfirmingDelete,
  progress,
  onSelect,
  onTogglePin,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: HistoryGraphRowProps) {
  const modeMeta = GRAPH_MODE_META[graph.mode];
  const allMastered = progress.total > 0 && progress.remainingSteps === 0;

  return (
    <li
      className={`space-y-2 rounded-lg border p-2 transition-colors ${
        isActive
          ? "border-indigo-300 bg-indigo-50/70"
          : "border-slate-200 bg-white hover:bg-slate-50/80"
      }`}
    >
      <div className="flex items-start gap-1.5">
        <button
          type="button"
          onClick={() => onSelect(graph.id)}
          aria-current={isActive ? "true" : undefined}
          className={`flex min-w-0 flex-1 flex-col items-start gap-1.5 rounded-md p-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
            isActive ? "text-indigo-950" : "text-slate-800"
          }`}
        >
          <span className="line-clamp-2 w-full text-xs leading-snug font-semibold">
            {graph.title}
          </span>

          <span className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
            <span
              className={`rounded-full border px-1.5 py-0.5 text-[10px] leading-none font-medium ${modeMeta.badgeClassName}`}
            >
              {modeMeta.label}
            </span>
            <span className="tabular-nums">{progress.total} ノード</span>
            <span
              className={`tabular-nums ${allMastered ? "font-medium text-emerald-700" : "text-slate-600"}`}
            >
              {allMastered ? "すべて習得済み" : `残り ${progress.remainingSteps} ステップ`}
            </span>
          </span>

          <span className="flex w-full items-center justify-between text-[10px] text-slate-600 tabular-nums">
            <span>
              習得 {progress.masteredCount} / {progress.total}（{progress.masteredPercent}%）
            </span>
            {progress.pruned > 0 && (
              <span className="text-slate-500">
                既知 {progress.known}・枝刈り {progress.pruned}
              </span>
            )}
          </span>

          <span
            role="progressbar"
            aria-valuenow={progress.masteredPercent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`${graph.title}の学習進捗`}
            data-graph-progress={graph.id}
            className="block h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80"
          >
            <span
              className={`block h-full rounded-full motion-safe:transition-[width] motion-safe:duration-200 ${
                allMastered ? "bg-emerald-500" : "bg-indigo-600"
              }`}
              style={{ width: `${progress.masteredPercent}%` }}
            />
          </span>
        </button>

        <div className="flex shrink-0 flex-col gap-1">
          <button
            type="button"
            aria-pressed={graph.pinned}
            aria-label={graph.pinned ? `ピン留め解除: ${graph.title}` : `ピン留め: ${graph.title}`}
            title={graph.pinned ? "ピン留めを解除" : "ピン留め"}
            onClick={() => onTogglePin(graph)}
            className={`inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-md border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
              graph.pinned
                ? "border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100"
                : "border-transparent text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            }`}
          >
            {graph.pinned ? (
              <PinOff className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Pin className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            aria-expanded={isConfirmingDelete}
            aria-label={`削除: ${graph.title}`}
            title="マップを削除"
            onClick={() => (isConfirmingDelete ? onCancelDelete() : onRequestDelete(graph.id))}
            className={`inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-md border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600 ${
              isConfirmingDelete
                ? "border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100"
                : "border-transparent text-slate-400 hover:bg-rose-50 hover:text-rose-700"
            }`}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {isConfirmingDelete && (
        <div
          role="group"
          aria-label={`${graph.title}の削除確認`}
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rose-200 bg-rose-50/90 px-2.5 py-2 text-[11px] text-rose-950"
        >
          <span>このマップを削除しますか？</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onCancelDelete}
              className="inline-flex min-h-7 items-center rounded-md border border-slate-300 bg-white px-2 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              キャンセル
            </button>
            <button
              type="button"
              onClick={() => onConfirmDelete(graph)}
              className="inline-flex min-h-7 items-center rounded-md bg-rose-600 px-2 text-[11px] font-semibold text-white transition-colors hover:bg-rose-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600"
            >
              削除する
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * 右側パネルに表示する「過去履歴・既知辞書」サイドバー。
 * 履歴検索・ピン留め・リアルタイム進捗バー、およびマップ横断の既知辞書（SSOT）管理を提供する。
 */
export function HistoryKnownPanel({ onClose, onAnnounce }: HistoryKnownPanelProps) {
  const historyTab = useUiStore((state) => state.historyTab);
  const historySearchQuery = useUiStore((state) => state.historySearchQuery);
  const knownSearchQuery = useUiStore((state) => state.knownSearchQuery);
  const setHistoryTab = useUiStore((state) => state.setHistoryTab);
  const setHistorySearchQuery = useUiStore((state) => state.setHistorySearchQuery);
  const setKnownSearchQuery = useUiStore((state) => state.setKnownSearchQuery);
  const selectNode = useUiStore((state) => state.selectNode);

  const graphs = useGraphStore((state) => state.graphs);
  const activeGraphId = useGraphStore((state) => state.activeGraphId);
  const activeGraph = useGraphStore((state) => state.activeGraph);
  const selectGraph = useGraphStore((state) => state.selectGraph);
  const togglePinGraph = useGraphStore((state) => state.togglePinGraph);
  const deleteGraph = useGraphStore((state) => state.deleteGraph);

  const activeConcepts = useKnownStore((state) => state.activeConcepts);
  const knownIds = useKnownStore((state) => state.knownIds);
  const markKnown = useKnownStore((state) => state.markKnown);
  const markUnknown = useKnownStore((state) => state.markUnknown);

  const [newConceptInput, setNewConceptInput] = useState("");
  const [pendingDeleteGraphId, setPendingDeleteGraphId] = useState<string | null>(null);
  const graphsTabRef = useRef<HTMLButtonElement>(null);
  const knownTabRef = useRef<HTMLButtonElement>(null);

  const groupedGraphs = useMemo(
    () => filterAndSortHistoryGraphs(graphs, historySearchQuery),
    [graphs, historySearchQuery],
  );

  const progressByGraphId = useMemo(() => {
    const map = new Map<string, HistoryGraphProgress>();
    for (const graph of graphs) {
      map.set(graph.id, computeGraphProgress(graph, knownIds));
    }
    return map;
  }, [graphs, knownIds]);

  const filteredConcepts = useMemo(
    () => filterKnownConcepts(activeConcepts, knownSearchQuery),
    [activeConcepts, knownSearchQuery],
  );

  const usageMap = useMemo(
    () => buildKnownUsageMap(graphs, activeGraph, filteredConcepts),
    [graphs, activeGraph, filteredConcepts],
  );

  // 保存済みマップ内で未既知の概念ラベルを datalist 候補として提示する
  const suggestionLabels = useMemo(() => {
    const seen = new Set<string>();
    const labels: string[] = [];
    for (const graph of graphs) {
      for (const node of graph.nodes) {
        if (knownIds.has(node.id) || seen.has(node.label)) {
          continue;
        }
        seen.add(node.label);
        labels.push(node.label);
      }
    }
    return labels;
  }, [graphs, knownIds]);

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = TAB_ORDER.indexOf(historyTab);
    let nextIndex: number | null = null;

    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % TAB_ORDER.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = TAB_ORDER.length - 1;
    }

    if (nextIndex === null) {
      return;
    }

    event.preventDefault();
    const nextTab = TAB_ORDER[nextIndex];
    setHistoryTab(nextTab);
    if (nextTab === "graphs") {
      graphsTabRef.current?.focus();
    } else {
      knownTabRef.current?.focus();
    }
  };

  const handleTogglePin = (graph: PriorGraph) => {
    void togglePinGraph(graph.id).then((updated) => {
      if (!updated) {
        return;
      }
      onAnnounce?.(
        updated.pinned
          ? `${updated.title}をピン留めしました`
          : `${updated.title}のピン留めを解除しました`,
      );
    });
  };

  const handleConfirmDelete = (graph: PriorGraph) => {
    setPendingDeleteGraphId(null);
    void deleteGraph(graph.id).then(() => {
      onAnnounce?.(`${graph.title}を削除しました`);
    });
  };

  const handleAddKnownSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const resolved = resolveKnownConceptInput(newConceptInput, graphs);
    if (resolved === null) {
      return;
    }
    const alreadyKnown = useKnownStore.getState().isKnown(resolved.canonicalId);
    setNewConceptInput("");
    if (alreadyKnown) {
      onAnnounce?.(`${resolved.label}は既に既知に登録されています`);
      return;
    }
    void markKnown(resolved).then((record) => {
      onAnnounce?.(`${record.label}を既知に追加しました`);
    });
  };

  const totalMatchedGraphs = groupedGraphs.pinned.length + groupedGraphs.regular.length;
  const hasHistoryQuery = historySearchQuery.trim().length > 0;
  const hasKnownQuery = knownSearchQuery.trim().length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 px-4">
        <h2 className="text-sm font-semibold text-slate-900">履歴・既知辞書</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="履歴パネルを閉じる"
          className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div
        role="tablist"
        aria-label="履歴と既知辞書の切替"
        onKeyDown={handleTabKeyDown}
        className="flex shrink-0 border-b border-slate-200 bg-slate-50/70 px-2"
      >
        <button
          ref={graphsTabRef}
          id="history-tab-graphs"
          type="button"
          role="tab"
          aria-selected={historyTab === "graphs"}
          aria-controls="history-tabpanel-graphs"
          tabIndex={historyTab === "graphs" ? 0 : -1}
          onClick={() => setHistoryTab("graphs")}
          className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 px-2 py-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600 ${
            historyTab === "graphs"
              ? "border-indigo-600 text-indigo-700"
              : "border-transparent text-slate-600 hover:text-slate-900"
          }`}
        >
          <span>保存済みマップ</span>
          <span className="rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-slate-700 tabular-nums">
            {graphs.length}
          </span>
        </button>

        <button
          ref={knownTabRef}
          id="history-tab-known"
          type="button"
          role="tab"
          aria-selected={historyTab === "known"}
          aria-controls="history-tabpanel-known"
          tabIndex={historyTab === "known" ? 0 : -1}
          onClick={() => setHistoryTab("known")}
          className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 px-2 py-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600 ${
            historyTab === "known"
              ? "border-indigo-600 text-indigo-700"
              : "border-transparent text-slate-600 hover:text-slate-900"
          }`}
        >
          <span>既知辞書</span>
          <span className="rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-slate-700 tabular-nums">
            {activeConcepts.length}
          </span>
        </button>
      </div>

      <div
        id="history-tabpanel-graphs"
        role="tabpanel"
        aria-labelledby="history-tab-graphs"
        hidden={historyTab !== "graphs"}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="space-y-3 p-3">
          <div className="relative">
            <label htmlFor="history-search-input" className="sr-only">
              保存済みマップを検索
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              id="history-search-input"
              type="search"
              value={historySearchQuery}
              onChange={(event) => setHistorySearchQuery(event.target.value)}
              placeholder="マップ名・概念・DOI で検索"
              className="h-8 w-full rounded-md border border-slate-200 bg-white pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus-visible:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-indigo-600"
            />
            {historySearchQuery.length > 0 && (
              <button
                type="button"
                onClick={() => setHistorySearchQuery("")}
                aria-label="マップ検索をクリア"
                className="absolute top-1/2 right-1 inline-flex min-h-6 min-w-6 -translate-y-1/2 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {graphs.length === 0 ? (
            <p className="px-1 py-6 text-center text-xs text-slate-500">
              保存済みのマップはありません。
            </p>
          ) : totalMatchedGraphs === 0 ? (
            <div className="space-y-2 rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-6 text-center">
              <p className="text-xs text-slate-600">一致するマップが見つかりませんでした。</p>
              {hasHistoryQuery && (
                <button
                  type="button"
                  onClick={() => setHistorySearchQuery("")}
                  className="inline-flex min-h-7 items-center rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                >
                  検索をクリア
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {groupedGraphs.pinned.length > 0 && (
                <section aria-label="ピン留めしたマップ" className="space-y-2">
                  <h3 className="flex items-center gap-1 px-1 text-[11px] font-semibold tracking-wide text-amber-800">
                    <Pin className="h-3 w-3" aria-hidden="true" />
                    ピン留め
                  </h3>
                  <ul className="space-y-2">
                    {groupedGraphs.pinned.map((graph) => (
                      <HistoryGraphRow
                        key={graph.id}
                        graph={graph}
                        isActive={graph.id === activeGraphId}
                        isConfirmingDelete={pendingDeleteGraphId === graph.id}
                        progress={
                          progressByGraphId.get(graph.id) ?? computeGraphProgress(graph, knownIds)
                        }
                        onSelect={(id) => {
                          setPendingDeleteGraphId(null);
                          void selectGraph(id);
                        }}
                        onTogglePin={handleTogglePin}
                        onRequestDelete={setPendingDeleteGraphId}
                        onCancelDelete={() => setPendingDeleteGraphId(null)}
                        onConfirmDelete={handleConfirmDelete}
                      />
                    ))}
                  </ul>
                </section>
              )}

              {groupedGraphs.regular.length > 0 && (
                <section aria-label="履歴マップ" className="space-y-2">
                  {groupedGraphs.pinned.length > 0 && (
                    <h3 className="px-1 text-[11px] font-semibold tracking-wide text-slate-500">
                      履歴
                    </h3>
                  )}
                  <ul className="space-y-2">
                    {groupedGraphs.regular.map((graph) => (
                      <HistoryGraphRow
                        key={graph.id}
                        graph={graph}
                        isActive={graph.id === activeGraphId}
                        isConfirmingDelete={pendingDeleteGraphId === graph.id}
                        progress={
                          progressByGraphId.get(graph.id) ?? computeGraphProgress(graph, knownIds)
                        }
                        onSelect={(id) => {
                          setPendingDeleteGraphId(null);
                          void selectGraph(id);
                        }}
                        onTogglePin={handleTogglePin}
                        onRequestDelete={setPendingDeleteGraphId}
                        onCancelDelete={() => setPendingDeleteGraphId(null)}
                        onConfirmDelete={handleConfirmDelete}
                      />
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
        </div>
      </div>

      <div
        id="history-tabpanel-known"
        role="tabpanel"
        aria-labelledby="history-tab-known"
        hidden={historyTab !== "known"}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="space-y-3 p-3">
          <div className="relative">
            <label htmlFor="known-search-input" className="sr-only">
              既知の概念を検索
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              id="known-search-input"
              type="search"
              value={knownSearchQuery}
              onChange={(event) => setKnownSearchQuery(event.target.value)}
              placeholder="ラベル・ID・別名で検索"
              className="h-8 w-full rounded-md border border-slate-200 bg-white pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus-visible:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-indigo-600"
            />
            {knownSearchQuery.length > 0 && (
              <button
                type="button"
                onClick={() => setKnownSearchQuery("")}
                aria-label="既知検索をクリア"
                className="absolute top-1/2 right-1 inline-flex min-h-6 min-w-6 -translate-y-1/2 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <form onSubmit={handleAddKnownSubmit} className="flex items-center gap-1.5">
            <label htmlFor="known-add-input" className="sr-only">
              既知の概念を追加
            </label>
            <input
              id="known-add-input"
              type="text"
              list="known-concept-suggestions"
              value={newConceptInput}
              onChange={(event) => setNewConceptInput(event.target.value)}
              placeholder="既知に追加する概念名・ID"
              className="h-8 min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus-visible:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-indigo-600"
            />
            <datalist id="known-concept-suggestions">
              {suggestionLabels.map((label) => (
                <option key={label} value={label} />
              ))}
            </datalist>
            <button
              type="submit"
              disabled={newConceptInput.trim().length === 0}
              className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-xs font-medium text-white transition-colors hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              追加
            </button>
          </form>

          <p className="flex items-start gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-[11px] leading-relaxed text-slate-600">
            <BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
            <span>ここでの変更は全マップと履歴進捗バーに即時反映されます。</span>
          </p>

          {activeConcepts.length === 0 ? (
            <p className="px-1 py-6 text-center text-xs text-slate-500">
              登録済みの既知概念はありません。ノードまたは上のフォームから追加できます。
            </p>
          ) : filteredConcepts.length === 0 ? (
            <div className="space-y-2 rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-6 text-center">
              <p className="text-xs text-slate-600">一致する既知概念が見つかりませんでした。</p>
              {hasKnownQuery && (
                <button
                  type="button"
                  onClick={() => setKnownSearchQuery("")}
                  className="inline-flex min-h-7 items-center rounded-md border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                >
                  検索をクリア
                </button>
              )}
            </div>
          ) : (
            <ul className="space-y-2">
              {filteredConcepts.map((concept) => {
                const usage = usageMap.get(concept.canonicalId) ?? {
                  graphCount: 0,
                  activeGraphNodeId: null,
                };
                const isInActiveGraph = usage.activeGraphNodeId !== null;
                return (
                  <li
                    key={concept.canonicalId}
                    className="space-y-2 rounded-lg border border-slate-200 bg-white p-2.5"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-xs leading-snug font-semibold text-slate-900">
                          {concept.label}
                        </span>
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium whitespace-nowrap ${
                            isInActiveGraph
                              ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                              : "bg-slate-100 text-slate-600 border border-slate-200"
                          }`}
                        >
                          {isInActiveGraph
                            ? "現在のマップで使用中"
                            : usage.graphCount > 0
                              ? `${usage.graphCount} マップ`
                              : "共通辞書"}
                        </span>
                      </div>

                      <p className="font-mono text-[10px] break-all text-slate-500">
                        {concept.canonicalId}
                      </p>

                      {concept.aliases.length > 0 && (
                        <p className="text-[10px] text-slate-500">
                          別名: {concept.aliases.join(" / ")}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {isInActiveGraph && (
                        <button
                          type="button"
                          onClick={() => {
                            if (usage.activeGraphNodeId !== null) {
                              selectNode(usage.activeGraphNodeId);
                            }
                          }}
                          aria-label={`${concept.label}の詳細を表示`}
                          className="inline-flex min-h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                        >
                          <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                          詳細
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          void markUnknown(concept.canonicalId).then(() => {
                            onAnnounce?.(`${concept.label}を未学習に戻しました`);
                          });
                        }}
                        aria-label={`${concept.label}を未学習に戻す`}
                        className="inline-flex min-h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-700 transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                      >
                        <Undo2 className="h-3 w-3" aria-hidden="true" />
                        未学習に戻す
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <HistorySyncSection />
    </div>
  );
}
