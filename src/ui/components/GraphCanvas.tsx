import {
  Background,
  BackgroundVariant,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  type NodeTypes,
  type OnNodesChange,
} from "@xyflow/react";
import { CheckCircle2, Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { CanonicalId, ConceptNode } from "../../domain/schema";
import { useGraphStore } from "../../store/graphStore";
import { useKnownStore } from "../../store/knownStore";
import { useUiStore } from "../../store/uiStore";
import { ConceptFlowNode } from "./ConceptFlowNode";
import { buildReactFlowElements, type ConceptFlowNodeType } from "./graphFlowMapper";

// 再レンダリングごとのノード種別再登録を避けるためモジュール定数で保持する
const nodeTypes: NodeTypes = {
  concept: ConceptFlowNode,
};

const FIT_VIEW_PADDING = 0.16;

function getAnimationDuration(): number {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return 0;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200;
}

/** GraphCanvas のプロパティ */
export interface GraphCanvasProps {
  /** 操作結果をライブリージョンへ通知するコールバック */
  onAnnounce?: (message: string) => void;
}

function CanvasZoomToolbar({ onAnnounce }: { onAnnounce?: (message: string) => void }) {
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  const { zoom } = useViewport();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const handleToolbarKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const container = toolbarRef.current;
    if (container === null) {
      return;
    }
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button"));
    if (buttons.length === 0) {
      return;
    }
    const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (currentIndex === -1) {
      return;
    }

    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % buttons.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = buttons.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      setActiveIndex(nextIndex);
      buttons[nextIndex].focus();
    }
  }, []);

  const zoomPercent = Math.round(zoom * 100);

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="キャンバス操作"
      onKeyDown={handleToolbarKeyDown}
      className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white/95 p-1 shadow-sm backdrop-blur-xs"
    >
      <div role="group" aria-label="ズーム倍率" className="flex items-center gap-0.5">
        <button
          type="button"
          tabIndex={activeIndex === 0 ? 0 : -1}
          onFocus={() => setActiveIndex(0)}
          onClick={() => {
            void zoomOut({ duration: getAnimationDuration() });
          }}
          aria-label="ズームアウト"
          title="ズームアウト"
          className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-md text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          <ZoomOut className="h-4 w-4" aria-hidden="true" />
        </button>
        <span
          className="min-w-12 px-1 text-center text-xs font-medium text-slate-700 tabular-nums select-none"
          title="現在のズーム倍率"
        >
          {zoomPercent}%
        </span>
        <button
          type="button"
          tabIndex={activeIndex === 1 ? 0 : -1}
          onFocus={() => setActiveIndex(1)}
          onClick={() => {
            void zoomIn({ duration: getAnimationDuration() });
          }}
          aria-label="ズームイン"
          title="ズームイン"
          className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-md text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          <ZoomIn className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <span
        role="separator"
        aria-orientation="vertical"
        className="mx-0.5 h-5 w-px border-l border-slate-200"
      />

      <button
        type="button"
        tabIndex={activeIndex === 2 ? 0 : -1}
        onFocus={() => setActiveIndex(2)}
        onClick={() => {
          void fitView({ padding: FIT_VIEW_PADDING, duration: getAnimationDuration() });
          onAnnounce?.("グラフ全体を表示しました");
        }}
        aria-label="全体を表示"
        title="全体を表示"
        className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
      >
        <Maximize2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="hidden sm:inline">フィット</span>
      </button>
    </div>
  );
}

function GraphCanvasInner({ onAnnounce }: GraphCanvasProps) {
  const activeGraphId = useGraphStore((state) => state.activeGraphId);
  const activeGraph = useGraphStore((state) => state.activeGraph);
  const studyPlan = useGraphStore((state) => state.studyPlan);
  const layout = useGraphStore((state) => state.layout);
  const layoutScope = useGraphStore((state) => state.layoutScope);
  const isHydrated = useGraphStore((state) => state.isHydrated);
  const setLayoutScope = useGraphStore((state) => state.setLayoutScope);

  const selectedNodeId = useUiStore((state) => state.selectedNodeId);
  const selectNode = useUiStore((state) => state.selectNode);
  const openNewMapModal = useUiStore((state) => state.openNewMapModal);

  const { fitView } = useReactFlow();
  const lastFittedKeyRef = useRef<string | null>(null);

  const handleToggleKnown = useCallback(
    (concept: ConceptNode) => {
      void useKnownStore
        .getState()
        .toggleKnown({ canonicalId: concept.id, label: concept.label })
        .then((nowKnown) => {
          onAnnounce?.(
            nowKnown ? `${concept.label}を既知にしました` : `${concept.label}を未学習に戻しました`,
          );
        });
    },
    [onAnnounce],
  );

  const { nodes, edges, hasElkLayout } = useMemo(
    () =>
      buildReactFlowElements({
        graph: activeGraph,
        studyPlan,
        layout,
        layoutScope,
        selectedNodeId,
        onToggleKnown: handleToggleKnown,
      }),
    [activeGraph, studyPlan, layout, layoutScope, selectedNodeId, handleToggleKnown],
  );

  // キーボード操作（Enter / Space / Escape）によるノード選択・解除を UI ストアへ同期する
  const handleNodesChange: OnNodesChange<ConceptFlowNodeType> = useCallback(
    (changes) => {
      const selectChanges = changes.getByType("select");
      if (selectChanges.length === 0) {
        return;
      }

      const lastSelected = [...selectChanges].reverse().find((change) => change.selected);
      if (lastSelected !== undefined) {
        selectNode(lastSelected.id as CanonicalId);
        return;
      }

      const currentSelectedId = useUiStore.getState().selectedNodeId;
      if (
        currentSelectedId !== null &&
        selectChanges.some((change) => !change.selected && change.id === currentSelectedId)
      ) {
        selectNode(null);
      }
    },
    [selectNode],
  );

  // 初回描画およびマップ/表示範囲切替時のみ自動 fitView し、既知トグル時はズーム・パン位置を保持する
  useEffect(() => {
    if (activeGraphId === null) {
      lastFittedKeyRef.current = null;
      return;
    }
    if (!hasElkLayout || nodes.length === 0) {
      return;
    }
    const fitKey = `${activeGraphId}:${layoutScope}`;
    if (lastFittedKeyRef.current === fitKey) {
      return;
    }

    const frameId = requestAnimationFrame(() => {
      // StrictMode 等で予約後にキャンセルされた場合は再実行時に確実にフィットできるよう直前で確定する
      lastFittedKeyRef.current = fitKey;
      void fitView({ padding: FIT_VIEW_PADDING, duration: getAnimationDuration() });
    });
    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [activeGraphId, layoutScope, hasElkLayout, nodes.length, fitView]);

  if (!isHydrated) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-slate-50 text-sm text-slate-500">
        マップを読み込んでいます...
      </div>
    );
  }

  if (activeGraph === null) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-slate-50 px-6 text-center">
        <h2 className="text-base font-semibold text-slate-900">表示できるマップがありません</h2>
        <p className="max-w-md text-sm text-slate-600">
          新しいマップを作成して、論文や技術書の前提知識 DAG を可視化しましょう。
        </p>
        <button
          type="button"
          onClick={openNewMapModal}
          className="inline-flex min-h-9 items-center rounded-md bg-indigo-600 px-4 text-sm font-medium text-white transition-colors hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          新規マップを作成
        </button>
      </div>
    );
  }

  const allCompletedInActiveScope = layoutScope === "active" && nodes.length === 0;

  return (
    <div className="relative h-full w-full min-h-0 flex-1 bg-slate-50">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={true}
        minZoom={0.2}
        maxZoom={2}
        onNodesChange={handleNodesChange}
        onNodeClick={(_event, node) => {
          selectNode(node.id as CanonicalId);
        }}
        onPaneClick={() => {
          selectNode(null);
        }}
        proOptions={{ hideAttribution: false }}
        className="h-full w-full"
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#cbd5e1" />
        <Panel position="bottom-left">
          <CanvasZoomToolbar onAnnounce={onAnnounce} />
        </Panel>
      </ReactFlow>

      {allCompletedInActiveScope && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
          <div className="pointer-events-auto flex max-w-sm flex-col items-center gap-3 rounded-xl border border-emerald-200 bg-white/95 p-6 text-center shadow-sm backdrop-blur-xs">
            <CheckCircle2 className="h-8 w-8 text-emerald-600" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900">
              すべての前提知識を習得済みです
            </h2>
            <p className="text-xs leading-relaxed text-slate-600">
              「学習対象のみ」表示では未学習ノードがありません。全ノードを確認するには表示範囲を切り替えてください。
            </p>
            <button
              type="button"
              onClick={() => {
                void setLayoutScope("all");
              }}
              className="inline-flex min-h-8 items-center rounded-md bg-slate-900 px-3 text-xs font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              すべて表示に戻す
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * React Flow を用いた階層 DAG キャンバスコンポーネント。
 */
export function GraphCanvas({ onAnnounce }: GraphCanvasProps) {
  return (
    <ReactFlowProvider>
      <GraphCanvasInner onAnnounce={onAnnounce} />
    </ReactFlowProvider>
  );
}
