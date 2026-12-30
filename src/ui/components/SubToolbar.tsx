import { AlertCircle, Loader2, RotateCcw } from "lucide-react";
import type { NodeLearningStatus } from "../../domain/dag";
import { useGraphStore } from "../../store/graphStore";
import { summarizeGraphCounts } from "./graphFlowMapper";
import { NODE_STATUS_META } from "./modeMeta";

const STATUS_ORDER: readonly NodeLearningStatus[] = ["target", "unlearned", "known", "pruned"];

/**
 * 現在マップ内の件数サマリ（4状態・残りステップ数）と表示範囲切替を提供するサブツールバー。
 */
export function SubToolbar() {
  const activeGraph = useGraphStore((state) => state.activeGraph);
  const studyPlan = useGraphStore((state) => state.studyPlan);
  const layoutScope = useGraphStore((state) => state.layoutScope);
  const isLayouting = useGraphStore((state) => state.isLayouting);
  const layoutError = useGraphStore((state) => state.layoutError);
  const setLayoutScope = useGraphStore((state) => state.setLayoutScope);
  const recomputeStudyPlanAndLayout = useGraphStore((state) => state.recomputeStudyPlanAndLayout);

  const counts = summarizeGraphCounts(activeGraph, studyPlan);
  const allCompleted = counts.total > 0 && counts.remainingSteps === 0;

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/90 px-3 py-1.5 text-xs text-slate-700 sm:px-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold text-slate-900 tabular-nums">全 {counts.total} 件</span>

        <span className="hidden h-3.5 w-px bg-slate-300 sm:inline-block" aria-hidden="true" />

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          {STATUS_ORDER.map((status) => {
            const meta = NODE_STATUS_META[status];
            const value = counts[status];
            return (
              <span
                key={status}
                className="inline-flex items-center gap-1 whitespace-nowrap"
                data-count-status={status}
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${meta.dotClassName}`}
                  aria-hidden="true"
                />
                <span>{meta.label}</span>
                <span className={`font-semibold tabular-nums ${meta.countClassName}`}>{value}</span>
              </span>
            );
          })}
        </div>

        <span className="hidden h-3.5 w-px bg-slate-300 md:inline-block" aria-hidden="true" />

        <span
          className={`font-medium whitespace-nowrap tabular-nums ${
            allCompleted ? "text-emerald-700" : "text-indigo-700"
          }`}
        >
          {allCompleted ? "すべて習得済み" : `学習ルート ${counts.remainingSteps} ステップ`}
        </span>

        {isLayouting && (
          <span className="inline-flex items-center gap-1 text-slate-500 whitespace-nowrap">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            配置計算中...
          </span>
        )}

        {layoutError !== null && (
          <span
            role="alert"
            className="inline-flex items-center gap-1.5 rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-rose-800"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="max-w-60 truncate" title={layoutError}>
              配置エラー: {layoutError}
            </span>
            <button
              type="button"
              onClick={() => {
                void recomputeStudyPlanAndLayout();
              }}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-rose-900 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              再計算
            </button>
          </span>
        )}
      </div>

      <div
        role="group"
        aria-label="表示範囲"
        className="inline-flex shrink-0 items-center rounded-md border border-slate-200 bg-white p-0.5"
      >
        <button
          type="button"
          onClick={() => {
            void setLayoutScope("all");
          }}
          aria-pressed={layoutScope === "all"}
          className={`min-h-6 rounded px-2 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
            layoutScope === "all" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"
          }`}
        >
          すべて表示
        </button>
        <button
          type="button"
          onClick={() => {
            void setLayoutScope("active");
          }}
          aria-pressed={layoutScope === "active"}
          className={`min-h-6 rounded px-2 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
            layoutScope === "active"
              ? "bg-slate-900 text-white"
              : "text-slate-700 hover:bg-slate-100"
          }`}
        >
          学習対象のみ
        </button>
      </div>
    </div>
  );
}
