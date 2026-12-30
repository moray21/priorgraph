import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Check, Circle, GitFork, Target } from "lucide-react";
import { memo } from "react";
import type { ConceptFlowNodeType } from "./graphFlowMapper";
import { NODE_STATUS_META } from "./modeMeta";

function renderStatusIcon(status: ConceptFlowNodeType["data"]["status"]) {
  switch (status) {
    case "target":
      return <Target className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case "known":
      return <Check className="h-3 w-3 shrink-0" aria-hidden="true" />;
    case "pruned":
      return <GitFork className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />;
    case "unlearned":
      return <Circle className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />;
  }
}

/**
 * React Flow 用の概念カスタムノード。
 * 未学習・既知・枝刈り・目標の4状態を色・枠線種別・アイコン・ラベルで表現し、
 * 右上のボタンから既知状態を即座に切り替えられる。
 */
function ConceptFlowNodeComponent({ id, data }: NodeProps<ConceptFlowNodeType>) {
  const { concept, status, studyStep, isSelected, onToggleKnown } = data;
  const meta = NODE_STATUS_META[status];
  const isKnown = status === "known";

  return (
    <div
      data-node-id={id}
      data-node-status={status}
      className={`relative flex min-h-[76px] w-[220px] flex-col justify-between rounded-xl px-3 py-2.5 transition-colors ${meta.cardClassName} ${
        isSelected ? "ring-2 ring-sky-500 ring-offset-2" : ""
      }`}
    >
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={false}
        className="!h-2 !w-2 !border-2 !border-white !bg-slate-400"
      />

      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] leading-none font-semibold ${meta.badgeClassName}`}
          >
            {renderStatusIcon(status)}
            {meta.label}
          </span>
          {studyStep !== null && (
            <span className="inline-flex items-center rounded bg-slate-900/5 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-slate-700 tabular-nums">
              #{studyStep}
            </span>
          )}
        </div>

        <button
          type="button"
          aria-pressed={isKnown}
          aria-label={`${concept.label}を${isKnown ? "未学習に戻す" : "既知にする"}`}
          title={isKnown ? "未学習に戻す" : "既知にする"}
          onMouseDown={(event) => {
            event.stopPropagation();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.stopPropagation();
            }
          }}
          onClick={(event) => {
            event.stopPropagation();
            onToggleKnown(concept);
          }}
          className={`nodrag nopan inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 ${
            isKnown
              ? "border-emerald-500 bg-emerald-600 text-white hover:bg-emerald-700"
              : "border-slate-300 bg-white text-slate-500 hover:border-emerald-400 hover:text-emerald-700"
          }`}
        >
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <p className={`mt-1.5 line-clamp-2 text-xs leading-snug ${meta.labelClassName}`}>
        {concept.label}
      </p>

      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
        className="!h-2 !w-2 !border-2 !border-white !bg-slate-400"
      />
    </div>
  );
}

/** React Flow 再描画を抑止するためメモ化したカスタムノード */
export const ConceptFlowNode = memo(ConceptFlowNodeComponent);
