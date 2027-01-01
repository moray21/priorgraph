import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  GitBranchPlus,
  Loader2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CanonicalId } from "../../domain/schema";
import {
  expandNodeOneHopPipeline,
  PipelineError,
  type ExpandNodeOptions,
  type ExpandNodeResult,
} from "../../infra/pipeline";
import { useGraphStore } from "../../store/graphStore";
import { useHistoryStore } from "../../store/historyStore";
import { useUiStore } from "../../store/uiStore";
import { FormulaBlock } from "./FormulaBlock";
import { NODE_STATUS_META } from "./modeMeta";
import { applyCanonicalPromotions, showPipelineToast } from "./pipelineActions";
import {
  formatNodeAsMarkdown,
  getAdjacentNodes,
  isSafeHttpUrl,
  type AdjacentNodeItem,
} from "./rightPanelUtils";
import { toggleKnownWithUndoToast } from "./toastActions";

/** NodeDetailPanel のプロパティ */
export interface NodeDetailPanelProps {
  /** パネルを閉じるコールバック */
  onClose: () => void;
  /** 操作結果をライブリージョンへ通知するコールバック */
  onAnnounce?: (message: string) => void;
  /** テスト・拡張用の 1 ホップ遅延展開実行関数 */
  expandNode?: (
    graph: NonNullable<ReturnType<typeof useGraphStore.getState>["activeGraph"]>,
    nodeId: CanonicalId,
    options?: ExpandNodeOptions,
  ) => Promise<ExpandNodeResult>;
}

type CopyState = "idle" | "copied" | "failed";

function legacyCopyText(text: string): boolean {
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  document.body.append(textarea);
  textarea.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return legacyCopyText(text);
    }
  }
  return legacyCopyText(text);
}

interface AdjacentNodeListProps {
  items: readonly AdjacentNodeItem[];
  direction: "prerequisite" | "dependent";
  emptyMessage: string;
  onNavigate: (item: AdjacentNodeItem) => void;
}

function AdjacentNodeList({ items, direction, emptyMessage, onNavigate }: AdjacentNodeListProps) {
  if (items.length === 0) {
    return <p className="text-xs text-slate-500">{emptyMessage}</p>;
  }

  return (
    <ul className="space-y-1.5">
      {items.map((item) => {
        const meta = NODE_STATUS_META[item.status];
        return (
          <li key={item.node.id}>
            <button
              type="button"
              onClick={() => onNavigate(item)}
              className="flex w-full items-start gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-left transition-colors hover:border-indigo-300 hover:bg-indigo-50/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              <span
                className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${meta.dotClassName}`}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="flex flex-wrap items-center justify-between gap-1">
                  <span className="text-xs leading-snug font-medium text-slate-900">
                    {item.node.label}
                  </span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium whitespace-nowrap ${meta.badgeClassName}`}
                  >
                    {meta.label}
                  </span>
                </span>
                {item.reason && (
                  <span className="block text-[11px] leading-snug text-slate-600">
                    {item.reason}
                  </span>
                )}
              </span>
              {direction === "prerequisite" ? (
                <ArrowLeft
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400"
                  aria-hidden="true"
                />
              ) : (
                <ArrowRight
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400"
                  aria-hidden="true"
                />
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 右側パネルに表示するノード詳細パネル。
 * 要約・なぜ必要か・KaTeX 数式・前提/依存クリック移動・Markdown コピーを提供する。
 */
export function NodeDetailPanel({
  onClose,
  onAnnounce,
  expandNode = expandNodeOneHopPipeline,
}: NodeDetailPanelProps) {
  const selectedNodeId = useUiStore((state) => state.selectedNodeId);
  const selectNode = useUiStore((state) => state.selectNode);

  const activeGraph = useGraphStore((state) => state.activeGraph);
  const activeGraphId = activeGraph?.id ?? null;
  const studyPlan = useGraphStore((state) => state.studyPlan);
  const mergeExpandedSubgraph = useGraphStore((state) => state.mergeExpandedSubgraph);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const nodeHeadingRef = useRef<HTMLHeadingElement>(null);
  const pendingFocusNodeIdRef = useRef<CanonicalId | null>(null);
  const isMountedRef = useRef(true);
  const copyRequestSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expandAbortRef = useRef<AbortController | null>(null);
  const [expandingTarget, setExpandingTarget] = useState<{
    graphId: string;
    nodeId: CanonicalId;
  } | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<{
    nodeId: CanonicalId | null;
    state: CopyState;
  }>({ nodeId: null, state: "idle" });

  const clearCopyTimer = () => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  };

  // ノード切替時にスクロール位置とコピー世代をリセットし、パネル内移動時のみ見出しへフォーカスを移す
  useEffect(() => {
    if (scrollContainerRef.current !== null) {
      scrollContainerRef.current.scrollTop = 0;
    }
    copyRequestSeqRef.current += 1;
    clearCopyTimer();
    if (selectedNodeId !== null && pendingFocusNodeIdRef.current === selectedNodeId) {
      pendingFocusNodeIdRef.current = null;
      nodeHeadingRef.current?.focus({ preventScroll: true });
    }
  }, [selectedNodeId]);

  // マップ切替またはアンマウント時に進行中の遅延展開リクエストを中断する
  useEffect(() => {
    return () => {
      expandAbortRef.current?.abort();
      expandAbortRef.current = null;
    };
  }, [activeGraphId]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      copyRequestSeqRef.current += 1;
      clearCopyTimer();
    };
  }, []);

  const copyState: CopyState = copyFeedback.nodeId === selectedNodeId ? copyFeedback.state : "idle";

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

  const studyStep = useMemo(() => {
    if (selectedNode === null || studyPlan === null) {
      return null;
    }
    const index = studyPlan.studyOrder.indexOf(selectedNode.id);
    return index === -1 ? null : index + 1;
  }, [selectedNode, studyPlan]);

  const depth = selectedNode !== null ? (studyPlan?.depths.get(selectedNode.id) ?? null) : null;

  const { prerequisites, dependents } = useMemo(
    () => getAdjacentNodes(activeGraph, selectedNode?.id ?? null, studyPlan),
    [activeGraph, selectedNode, studyPlan],
  );

  const handleCopyMarkdown = () => {
    if (selectedNode === null || status === null) {
      return;
    }
    const targetNodeId = selectedNode.id;
    const targetNodeLabel = selectedNode.label;
    const markdown = formatNodeAsMarkdown({
      graphTitle: activeGraph?.title ?? null,
      node: selectedNode,
      status,
      prerequisites,
      dependents,
    });

    clearCopyTimer();
    copyRequestSeqRef.current += 1;
    const requestSeq = copyRequestSeqRef.current;

    void copyTextToClipboard(markdown).then((ok) => {
      if (!isMountedRef.current || copyRequestSeqRef.current !== requestSeq) {
        return;
      }
      setCopyFeedback({ nodeId: targetNodeId, state: ok ? "copied" : "failed" });
      onAnnounce?.(
        ok
          ? `${targetNodeLabel}の詳細を Markdown 形式でコピーしました`
          : "Markdown のコピーに失敗しました",
      );
      clearCopyTimer();
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        if (!isMountedRef.current || copyRequestSeqRef.current !== requestSeq) {
          return;
        }
        setCopyFeedback((current) =>
          current.nodeId === targetNodeId ? { nodeId: targetNodeId, state: "idle" } : current,
        );
      }, 2000);
    });
  };

  const handleNavigate = (item: AdjacentNodeItem) => {
    pendingFocusNodeIdRef.current = item.node.id;
    selectNode(item.node.id);
    onAnnounce?.(`${item.node.label}の詳細を表示しました`);
  };

  const isExpandingSelected =
    selectedNode !== null &&
    activeGraph !== null &&
    expandingTarget?.graphId === activeGraph.id &&
    expandingTarget.nodeId === selectedNode.id;

  const handleExpandNode = () => {
    if (selectedNode === null || activeGraph === null || selectedNode.expanded) {
      return;
    }
    if (expandAbortRef.current !== null) {
      return;
    }

    const targetGraph = activeGraph;
    const targetGraphId = targetGraph.id;
    const targetNodeId = selectedNode.id;
    const targetNodeLabel = selectedNode.label;
    const controller = new AbortController();
    expandAbortRef.current = controller;
    setExpandingTarget({ graphId: targetGraphId, nodeId: targetNodeId });
    onAnnounce?.(`${targetNodeLabel}の前提知識を展開しています`);

    void (async () => {
      try {
        const result = await expandNode(targetGraph, targetNodeId, {
          signal: controller.signal,
        });

        // マップ切替やアンマウント後に古い結果を別マップへ誤マージしない
        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          useGraphStore.getState().activeGraphId !== targetGraphId
        ) {
          return;
        }

        await applyCanonicalPromotions(result.promotions);

        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          useGraphStore.getState().activeGraphId !== targetGraphId
        ) {
          return;
        }

        const beforeRevision = useHistoryStore.getState().revision;
        const mergePromise = mergeExpandedSubgraph(targetNodeId, result.newNodes, result.newEdges);
        const afterRevision = useHistoryStore.getState().revision;
        await mergePromise;

        const isLatestHistory = useHistoryStore.getState().revision === afterRevision;
        const undoRevision =
          afterRevision > beforeRevision && isLatestHistory ? afterRevision : undefined;

        if (result.addedNodeCount === 0) {
          showPipelineToast({
            message:
              result.warnings[0] ?? `${targetNodeLabel}の追加できる前提候補は見つかりませんでした`,
            variant: "info",
            undoRevision,
            onAnnounce,
          });
          return;
        }

        if (result.partialFailure && result.warnings.length > 0) {
          showPipelineToast({
            message: `${targetNodeLabel}の前提を ${result.addedNodeCount} 件追加しました（${result.warnings[0]}）`,
            variant: "warning",
            undoRevision,
            onAnnounce,
          });
          return;
        }

        showPipelineToast({
          message: `${targetNodeLabel}の前提を ${result.addedNodeCount} 件追加しました`,
          variant: "success",
          undoRevision,
          onAnnounce,
        });
      } catch (error) {
        if (
          controller.signal.aborted ||
          !isMountedRef.current ||
          useGraphStore.getState().activeGraphId !== targetGraphId ||
          (error instanceof DOMException && error.name === "AbortError") ||
          (error instanceof Error && error.name === "AbortError")
        ) {
          return;
        }
        const message =
          error instanceof PipelineError
            ? error.message
            : error instanceof Error && error.message.length > 0
              ? error.message
              : "前提知識の展開に失敗しました。通信状況を確認して再試行してください。";
        showPipelineToast({
          message,
          variant: "error",
          onAnnounce,
        });
      } finally {
        if (expandAbortRef.current === controller) {
          expandAbortRef.current = null;
        }
        if (isMountedRef.current) {
          setExpandingTarget((current) =>
            current?.graphId === targetGraphId && current.nodeId === targetNodeId ? null : current,
          );
        }
      }
    })();
  };

  const trimmedLatex = selectedNode?.formulaLatex?.trim() ?? "";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 px-4">
        <h2 className="text-sm font-semibold text-slate-900">ノード詳細</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="ノード詳細パネルを閉じる"
          className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-y-auto p-4">
        {selectedNode === null || statusMeta === null ? (
          <p className="text-xs text-slate-500">ノードを選択すると詳細が表示されます。</p>
        ) : (
          <div className="space-y-5">
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusMeta.badgeClassName}`}
                >
                  {statusMeta.label}
                </span>
                {studyStep !== null && (
                  <span className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700 tabular-nums">
                    ステップ #{studyStep}
                  </span>
                )}
                {depth !== null && (
                  <span className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 tabular-nums">
                    深さ {depth}
                  </span>
                )}
              </div>

              <h3
                ref={nodeHeadingRef}
                tabIndex={-1}
                className="rounded text-base leading-snug font-semibold text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                {selectedNode.label}
              </h3>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-mono text-[11px] break-all text-slate-500">
                  {selectedNode.id}
                </span>
                {isSafeHttpUrl(selectedNode.sourceUrl) && (
                  <a
                    href={selectedNode.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                  >
                    <span>参照を開く</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  aria-pressed={isKnown}
                  onClick={() => {
                    void toggleKnownWithUndoToast(
                      { canonicalId: selectedNode.id, label: selectedNode.label },
                      onAnnounce,
                    );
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

                {!selectedNode.expanded && (
                  <button
                    type="button"
                    disabled={activeGraph !== null && expandingTarget?.graphId === activeGraph.id}
                    onClick={handleExpandNode}
                    className="inline-flex min-h-8 items-center gap-1.5 rounded-md border border-indigo-300 bg-indigo-50 px-2.5 text-xs font-medium text-indigo-900 transition-colors hover:bg-indigo-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isExpandingSelected ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <GitBranchPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{isExpandingSelected ? "展開中..." : "さらに前提を展開"}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleCopyMarkdown}
                  className={`inline-flex min-h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
                    copyState === "copied"
                      ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                      : copyState === "failed"
                        ? "border-rose-300 bg-rose-50 text-rose-800"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {copyState === "copied" ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : copyState === "failed" ? (
                    <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {copyState === "copied"
                      ? "コピーしました"
                      : copyState === "failed"
                        ? "コピーに失敗しました"
                        : "Markdown コピー"}
                  </span>
                </button>
              </div>
            </div>

            <section className="space-y-1">
              <h4 className="text-xs font-semibold text-slate-700">要約</h4>
              <p className="text-xs leading-relaxed text-slate-600">{selectedNode.summary}</p>
            </section>

            <section className="space-y-1">
              <h4 className="text-xs font-semibold text-slate-700">なぜ必要か</h4>
              <p className="text-xs leading-relaxed text-slate-600">{selectedNode.whyNeeded}</p>
            </section>

            {trimmedLatex.length > 0 && (
              <section className="space-y-1.5">
                <h4 className="text-xs font-semibold text-slate-700">数式</h4>
                <FormulaBlock latex={trimmedLatex} />
              </section>
            )}

            <section className="space-y-2">
              <h4 className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <span>前提知識</span>
                <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-slate-600 tabular-nums">
                  {prerequisites.length}
                </span>
              </h4>
              <AdjacentNodeList
                items={prerequisites}
                direction="prerequisite"
                emptyMessage="前提知識ノードはありません。"
                onNavigate={handleNavigate}
              />
            </section>

            <section className="space-y-2">
              <h4 className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <span>依存先（次に学ぶ概念）</span>
                <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] leading-none font-semibold text-slate-600 tabular-nums">
                  {dependents.length}
                </span>
              </h4>
              <AdjacentNodeList
                items={dependents}
                direction="dependent"
                emptyMessage="このノードに依存する後続ノードはありません。"
                onNavigate={handleNavigate}
              />
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
