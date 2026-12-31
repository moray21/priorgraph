import { Check, CheckCircle2, ChevronDown, ChevronUp, Circle, GitFork, Target } from "lucide-react";
import { useMemo, useState } from "react";
import type { NodeLearningStatus } from "../../domain/dag";
import type { ConceptNode } from "../../domain/schema";
import { useGraphStore } from "../../store/graphStore";
import { useUiStore } from "../../store/uiStore";
import { summarizeGraphCounts } from "./graphFlowMapper";
import { NODE_STATUS_META } from "./modeMeta";
import { toggleKnownWithUndoToast } from "./toastActions";

/** StudyListView のプロパティ */
export interface StudyListViewProps {
  /** 操作結果を単一ライブリージョンへ通知するコールバック */
  onAnnounce?: (message: string) => void;
}

function renderStatusIcon(status: NodeLearningStatus) {
  switch (status) {
    case "target":
      return <Target className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "known":
      return <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "pruned":
      return <GitFork className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />;
    case "unlearned":
      return <Circle className="h-3 w-3 shrink-0" aria-hidden="true" />;
  }
}

/**
 * モバイル幅（768px 未満）の既定表示として用いるトポロジカルソート済み縦型予習リスト。
 * - `studyPlan.studyOrder` の順序を `<ol>` で提示し、親指で押しやすい `min-h-11 min-w-11` の操作領域を確保
 * - 既知チェック時は誤タップ救済の Undo トーストを発火
 * - ノードタップでボトムシート詳細パネルを開く
 */
export function StudyListView({ onAnnounce }: StudyListViewProps) {
  const activeGraph = useGraphStore((state) => state.activeGraph);
  const studyPlan = useGraphStore((state) => state.studyPlan);
  const layoutScope = useGraphStore((state) => state.layoutScope);
  const isHydrated = useGraphStore((state) => state.isHydrated);
  const setLayoutScope = useGraphStore((state) => state.setLayoutScope);

  const selectedNodeId = useUiStore((state) => state.selectedNodeId);
  const selectNode = useUiStore((state) => state.selectNode);
  const openNewMapModal = useUiStore((state) => state.openNewMapModal);

  const [isCompletedExpanded, setIsCompletedExpanded] = useState(true);

  const counts = useMemo(
    () => summarizeGraphCounts(activeGraph, studyPlan),
    [activeGraph, studyPlan],
  );

  const { studyItems, completedItems } = useMemo(() => {
    if (activeGraph === null) {
      return {
        studyItems: [] as Array<{ node: ConceptNode; status: NodeLearningStatus; step: number }>,
        completedItems: [] as Array<{ node: ConceptNode; status: NodeLearningStatus }>,
      };
    }

    const nodeById = new Map(activeGraph.nodes.map((node) => [node.id, node]));
    const activeOrder = studyPlan?.studyOrder ?? activeGraph.nodes.map((node) => node.id);
    const activeSet = new Set(activeOrder);

    const orderedStudy: Array<{ node: ConceptNode; status: NodeLearningStatus; step: number }> = [];
    activeOrder.forEach((nodeId, index) => {
      const node = nodeById.get(nodeId);
      if (!node) {
        return;
      }
      const status =
        studyPlan?.nodeStatuses.get(nodeId) ??
        (nodeId === activeGraph.targetNodeId ? "target" : "unlearned");
      orderedStudy.push({ node, status, step: index + 1 });
    });

    const completed: Array<{ node: ConceptNode; status: NodeLearningStatus }> = [];
    for (const node of activeGraph.nodes) {
      if (activeSet.has(node.id)) {
        continue;
      }
      const status = studyPlan?.nodeStatuses.get(node.id) ?? "pruned";
      completed.push({ node, status });
    }
    // 既知ノードを先、枝刈りノードを後に並べて誤タップ確認しやすくする
    completed.sort((a, b) => {
      if (a.status === b.status) {
        return a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0;
      }
      return a.status === "known" ? -1 : 1;
    });

    return { studyItems: orderedStudy, completedItems: completed };
  }, [activeGraph, studyPlan]);

  if (!isHydrated) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-slate-50 p-6 text-sm text-slate-500">
        マップを読み込んでいます...
      </div>
    );
  }

  if (activeGraph === null) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-slate-50 px-6 text-center">
        <h2 className="text-base font-semibold text-slate-900">表示できるマップがありません</h2>
        <p className="max-w-sm text-sm text-slate-600">
          新しいマップを作成して、論文や技術書の前提知識を予習リストで確認しましょう。
        </p>
        <button
          type="button"
          onClick={openNewMapModal}
          className="inline-flex min-h-11 items-center rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white transition-colors hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          新規マップを作成
        </button>
      </div>
    );
  }

  const allCompleted = counts.total > 0 && counts.remainingSteps === 0;

  return (
    <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-slate-50 px-3 pt-3 pb-24">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
        <section
          aria-label="学習進捗サマリ"
          className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3.5 shadow-xs"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">予習ルート</h2>
            <span
              className={`text-xs font-semibold tabular-nums ${
                allCompleted ? "text-emerald-700" : "text-indigo-700"
              }`}
            >
              {allCompleted ? "すべて習得済み" : `残り ${counts.remainingSteps} ステップ`}
            </span>
          </div>

          <div
            role="progressbar"
            aria-valuenow={counts.masteredPercent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="現在のマップの学習進捗"
            className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200"
          >
            <div
              className={`h-full rounded-full motion-safe:transition-[width] motion-safe:duration-200 ${
                allCompleted ? "bg-emerald-500" : "bg-indigo-600"
              }`}
              style={{ width: `${counts.masteredPercent}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-slate-600 tabular-nums">
            <span>
              習得 {counts.masteredCount} / {counts.total}（{counts.masteredPercent}%）
            </span>
            <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
              <span>目標 {counts.target}</span>
              <span>未学習 {counts.unlearned}</span>
              <span>既知 {counts.known}</span>
              <span>枝刈り {counts.pruned}</span>
            </span>
          </div>
        </section>

        {studyItems.length === 0 ? (
          <section className="flex flex-col items-center gap-3 rounded-xl border border-emerald-200 bg-white p-6 text-center shadow-xs">
            <CheckCircle2 className="h-8 w-8 text-emerald-600" aria-hidden="true" />
            <h3 className="text-base font-semibold text-slate-900">
              すべての前提知識を習得済みです
            </h3>
            <p className="text-xs leading-relaxed text-slate-600">
              {layoutScope === "active"
                ? "「学習対象のみ」表示では未学習のステップはありません。"
                : "下の「既知・枝刈り済み」から学習状態を見直すこともできます。"}
            </p>
            {layoutScope === "active" && (
              <button
                type="button"
                onClick={() => {
                  void setLayoutScope("all");
                }}
                className="inline-flex min-h-11 items-center rounded-lg bg-slate-900 px-4 text-xs font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                すべて表示に戻す
              </button>
            )}
          </section>
        ) : (
          <section aria-label="学習順序リスト" className="space-y-2">
            <ol className="space-y-2">
              {studyItems.map(({ node, status, step }) => {
                const meta = NODE_STATUS_META[status];
                const isSelected = selectedNodeId === node.id;
                return (
                  <li
                    key={node.id}
                    data-study-item-id={node.id}
                    data-study-item-status={status}
                    className={`flex items-stretch gap-2 rounded-xl border bg-white p-2.5 shadow-xs transition-colors ${
                      status === "target" ? "border-indigo-400 bg-indigo-50/40" : "border-slate-200"
                    } ${isSelected ? "ring-2 ring-sky-500 ring-offset-1" : ""}`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        selectNode(node.id);
                      }}
                      aria-label={`ステップ ${step}: ${node.label}（${meta.label}）の詳細を表示`}
                      className="flex min-h-11 min-w-0 flex-1 flex-col items-start gap-1 rounded-lg px-1.5 py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                    >
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center rounded bg-slate-900/5 px-1.5 py-0.5 text-[11px] leading-none font-bold text-slate-700 tabular-nums">
                          #{step}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] leading-none font-semibold ${meta.badgeClassName}`}
                        >
                          {renderStatusIcon(status)}
                          {meta.label}
                        </span>
                      </span>
                      <span className="w-full text-sm leading-snug font-semibold text-slate-900 break-words">
                        {node.label}
                      </span>
                      {node.summary.trim().length > 0 && (
                        <span className="line-clamp-2 w-full text-xs leading-relaxed text-slate-600">
                          {node.summary}
                        </span>
                      )}
                    </button>

                    <button
                      type="button"
                      aria-pressed={false}
                      aria-label={`${node.label}を既知にする`}
                      title="既知にする"
                      onClick={() => {
                        void toggleKnownWithUndoToast(
                          { canonicalId: node.id, label: node.label },
                          onAnnounce,
                        );
                      }}
                      className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center self-center rounded-lg border border-slate-300 bg-white text-slate-500 transition-colors hover:border-emerald-500 hover:bg-emerald-50 hover:text-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
                    >
                      <Check className="h-5 w-5" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        )}

        {layoutScope === "all" && completedItems.length > 0 && (
          <section className="space-y-2 rounded-xl border border-slate-200 bg-white/80 p-2.5">
            <h3 className="text-xs font-semibold text-slate-700">
              <button
                type="button"
                aria-expanded={isCompletedExpanded}
                aria-controls="study-completed-list"
                onClick={() => setIsCompletedExpanded((current) => !current)}
                className="flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-1.5 text-left transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                <span>既知・枝刈り済み（{completedItems.length} 件）</span>
                {isCompletedExpanded ? (
                  <ChevronUp className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                )}
              </button>
            </h3>

            {isCompletedExpanded && (
              <ul id="study-completed-list" className="space-y-2 pt-1">
                {completedItems.map(({ node, status }) => {
                  const meta = NODE_STATUS_META[status];
                  const isKnown = status === "known";
                  const isSelected = selectedNodeId === node.id;
                  return (
                    <li
                      key={node.id}
                      data-study-item-id={node.id}
                      data-study-item-status={status}
                      className={`flex items-center gap-2 rounded-lg border p-2 ${
                        isKnown
                          ? "border-emerald-200 bg-emerald-50/70"
                          : "border-dashed border-slate-300 bg-slate-100/70"
                      } ${isSelected ? "ring-2 ring-sky-500 ring-offset-1" : ""}`}
                    >
                      <button
                        type="button"
                        onClick={() => selectNode(node.id)}
                        aria-label={`${node.label}（${meta.label}）の詳細を表示`}
                        className="flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center gap-1 rounded-md px-1.5 py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                      >
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] leading-none font-semibold ${meta.badgeClassName}`}
                        >
                          {renderStatusIcon(status)}
                          {meta.label}
                        </span>
                        <span
                          className={`w-full text-sm leading-snug break-words ${meta.labelClassName}`}
                        >
                          {node.label}
                        </span>
                      </button>

                      <button
                        type="button"
                        aria-pressed={isKnown}
                        aria-label={
                          isKnown ? `${node.label}を未学習に戻す` : `${node.label}を既知にする`
                        }
                        title={isKnown ? "未学習に戻す" : "既知にする"}
                        onClick={() => {
                          void toggleKnownWithUndoToast(
                            { canonicalId: node.id, label: node.label },
                            onAnnounce,
                          );
                        }}
                        className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 ${
                          isKnown
                            ? "border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700"
                            : "border-slate-300 bg-white text-slate-500 hover:border-emerald-500 hover:text-emerald-700"
                        }`}
                      >
                        <Check className="h-5 w-5" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
