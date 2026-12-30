import { useCallback, useEffect, useRef, useState } from "react";
import { hydrateStores, useGraphStore, useUiStore } from "../store";
import { GraphCanvas } from "./components/GraphCanvas";
import { NewMapModalPlaceholder } from "./components/NewMapModalPlaceholder";
import { RightPanelDrawer } from "./components/RightPanelDrawer";
import { SubToolbar } from "./components/SubToolbar";
import { TopHeader } from "./components/TopHeader";

// アプリケーションのルートコンポーネント
export function App() {
  const activeGraphId = useGraphStore((state) => state.activeGraphId);
  const activeGraph = useGraphStore((state) => state.activeGraph);
  const selectedNodeId = useUiStore((state) => state.selectedNodeId);
  const selectNode = useUiStore((state) => state.selectNode);

  const [announcement, setAnnouncement] = useState("");
  const announceFrameRef = useRef<number | null>(null);
  const handleAnnounce = useCallback((message: string) => {
    if (announceFrameRef.current !== null) {
      cancelAnimationFrame(announceFrameRef.current);
    }
    // 同一文言の連続通知でも DOM 変更を発生させてスクリーンリーダーへ再通知する
    setAnnouncement("");
    announceFrameRef.current = requestAnimationFrame(() => {
      announceFrameRef.current = null;
      setAnnouncement(message);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (announceFrameRef.current !== null) {
        cancelAnimationFrame(announceFrameRef.current);
      }
    };
  }, []);

  // 初回マウント時に永続ストアを読み込み、DB が空であればサンプルマップをシードする
  useEffect(() => {
    void hydrateStores(undefined, { seedSamplesIfEmpty: true });
  }, []);

  // アクティブマップ切替時に存在しない選択ノードを解除して整合性を保つ
  useEffect(() => {
    if (selectedNodeId === null) {
      return;
    }
    const existsInActiveGraph =
      activeGraph?.nodes.some((node) => node.id === selectedNodeId) ?? false;
    if (!existsInActiveGraph) {
      selectNode(null);
    }
  }, [activeGraphId, activeGraph, selectedNodeId, selectNode]);

  // SPA のドキュメントタイトルをアクティブマップ名に同期する
  useEffect(() => {
    document.title = activeGraph ? `${activeGraph.title} | PriorGraph` : "PriorGraph";
  }, [activeGraph]);

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-slate-50 text-slate-900">
      <TopHeader onAnnounce={handleAnnounce} />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <SubToolbar />
          <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <GraphCanvas onAnnounce={handleAnnounce} />
          </main>
        </div>
        <RightPanelDrawer onAnnounce={handleAnnounce} />
      </div>

      <NewMapModalPlaceholder />

      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
