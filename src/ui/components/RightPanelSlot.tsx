import { Check, X } from "lucide-react";
import { useGraphStore } from "../../store/graphStore";
import { useKnownStore } from "../../store/knownStore";
import { useUiStore } from "../../store/uiStore";
import { GRAPH_MODE_META, NODE_STATUS_META } from "./modeMeta";

/** RightPanelSlot のプロパティ */
export interface RightPanelSlotProps {
  /** 操作結果をライブリージョンへ通知するコールバック */
  onAnnounce?: (message: string) => void;
}

/**
 * Issue #7 本実装まで用いる右側フルハイト排他パネルの軽量スロット。
 * 履歴とノード詳細が同時表示されない排他制御とマップ閲覧切替（updatedAt 非更新）を提供する。
 */
export function RightPanelSlot({ onAnnounce }: RightPanelSlotProps) {
  const rightPanel = useUiStore((state) => state.rightPanel);
  const selectedNodeId = useUiStore((state) => state.selectedNodeId);
  const closeRightPanel = useUiStore((state) => state.closeRightPanel);

  const graphs = useGraphStore((state) => state.graphs);
  const activeGraphId = useGraphStore((state) => state.activeGraphId);
  const activeGraph = useGraphStore((state) => state.activeGraph);
  const studyPlan = useGraphStore((state) => state.studyPlan);
  const selectGraph = useGraphStore((state) => state.selectGraph);

  if (rightPanel === "closed") {
    return null;
  }

  if (rightPanel === "history") {
    return (
      <aside
        id="priorgraph-right-panel"
        aria-label="履歴パネル"
        className="flex h-full w-80 max-w-full shrink-0 flex-col border-l border-slate-200 bg-white"
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 px-4">
          <h2 className="text-sm font-semibold text-slate-900">保存済みマップ一覧</h2>
          <button
            type="button"
            onClick={closeRightPanel}
            aria-label="履歴パネルを閉じる"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          {graphs.length === 0 ? (
            <p className="px-1 py-4 text-xs text-slate-500">保存済みのマップはありません。</p>
          ) : (
            <ul className="space-y-2">
              {graphs.map((graph) => {
                const isActive = graph.id === activeGraphId;
                const modeMeta = GRAPH_MODE_META[graph.mode];
                return (
                  <li key={graph.id}>
                    <button
                      type="button"
                      onClick={() => {
                        void selectGraph(graph.id);
                      }}
                      aria-current={isActive ? "true" : undefined}
                      className={`flex w-full flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
                        isActive
                          ? "border-indigo-300 bg-indigo-50/70 text-indigo-950"
                          : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                      }`}
                    >
                      <span className="line-clamp-2 text-xs font-semibold leading-snug">
                        {graph.title}
                      </span>
                      <span className="flex items-center gap-2 text-[11px] text-slate-600">
                        <span
                          className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${modeMeta.badgeClassName}`}
                        >
                          {modeMeta.label}
                        </span>
                        <span className="tabular-nums">{graph.nodes.length} ノード</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <p className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-2.5 text-[11px] leading-relaxed text-slate-600">
            検索・ピン留め・進捗バー・既知辞書タブは #7 で実装予定です。
          </p>
        </div>
      </aside>
    );
  }

  const selectedNode =
    selectedNodeId !== null && activeGraph !== null
      ? (activeGraph.nodes.find((node) => node.id === selectedNodeId) ?? null)
      : null;

  const status =
    selectedNode !== null
      ? (studyPlan?.nodeStatuses.get(selectedNode.id) ??
        (selectedNode.id === activeGraph?.targetNodeId ? "target" : "unlearned"))
      : null;
  const statusMeta = status !== null ? NODE_STATUS_META[status] : null;
  const isKnown = status === "known";

  return (
    <aside
      id="priorgraph-right-panel"
      aria-label="ノード詳細パネル"
      className="flex h-full w-80 max-w-full shrink-0 flex-col border-l border-slate-200 bg-white"
    >
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 px-4">
        <h2 className="text-sm font-semibold text-slate-900">ノード詳細</h2>
        <button
          type="button"
          onClick={closeRightPanel}
          aria-label="ノード詳細パネルを閉じる"
          className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {selectedNode === null || statusMeta === null ? (
          <p className="text-xs text-slate-500">ノードを選択すると詳細が表示されます。</p>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusMeta.badgeClassName}`}
              >
                {statusMeta.label}
              </span>
              <h3 className="text-sm font-semibold leading-snug text-slate-900">
                {selectedNode.label}
              </h3>
              <button
                type="button"
                aria-pressed={isKnown}
                onClick={() => {
                  void useKnownStore
                    .getState()
                    .toggleKnown({ canonicalId: selectedNode.id, label: selectedNode.label })
                    .then((nowKnown) => {
                      onAnnounce?.(
                        nowKnown
                          ? `${selectedNode.label}を既知にしました`
                          : `${selectedNode.label}を未学習に戻しました`,
                      );
                    });
                }}
                className={`inline-flex min-h-8 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
                  isKnown
                    ? "border-emerald-500 bg-emerald-600 text-white hover:bg-emerald-700"
                    : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
                }`}
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                {isKnown ? "既知（未学習に戻す）" : "既知としてマーク"}
              </button>
            </div>

            <div className="space-y-1">
              <h4 className="text-xs font-semibold text-slate-700">概要</h4>
              <p className="text-xs leading-relaxed text-slate-600">{selectedNode.summary}</p>
            </div>

            <div className="space-y-1">
              <h4 className="text-xs font-semibold text-slate-700">必要な理由</h4>
              <p className="text-xs leading-relaxed text-slate-600">{selectedNode.whyNeeded}</p>
            </div>

            <p className="rounded-md border border-slate-200 bg-slate-50 p-2.5 text-[11px] leading-relaxed text-slate-600">
              KaTeX 数式・前提/依存移動・Markdown コピーは #7 で実装予定です。
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}
