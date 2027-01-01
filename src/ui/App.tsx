import { useCallback, useEffect, useRef, useState } from "react";
import { startDefaultDriveSyncEngine } from "../infra/driveSyncEngine";
import { hydrateStores, useGraphStore, useUiStore } from "../store";
import { GraphCanvas } from "./components/GraphCanvas";
import { NewMapModal } from "./components/NewMapModal";
import { RightPanelDrawer } from "./components/RightPanelDrawer";
import { StudyListView } from "./components/StudyListView";
import { SubToolbar } from "./components/SubToolbar";
import { ToastViewport } from "./components/ToastViewport";
import { TopHeader } from "./components/TopHeader";
import { parseShareTargetSearch, stripShareTargetParamsFromUrl } from "./components/shareTarget";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { MOBILE_MEDIA_QUERY, useMediaQuery } from "./hooks/useMediaQuery";

// アプリケーションのルートコンポーネント
export function App() {
  const activeGraphId = useGraphStore((state) => state.activeGraphId);
  const activeGraph = useGraphStore((state) => state.activeGraph);
  const selectedNodeId = useUiStore((state) => state.selectedNodeId);
  const selectNode = useUiStore((state) => state.selectNode);
  const mobileViewMode = useUiStore((state) => state.mobileViewMode);
  const dismissUndoToast = useUiStore((state) => state.dismissUndoToast);

  const isMobile = useMediaQuery(MOBILE_MEDIA_QUERY);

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

  useGlobalShortcuts({ onAnnounce: handleAnnounce });

  useEffect(() => {
    return () => {
      if (announceFrameRef.current !== null) {
        cancelAnimationFrame(announceFrameRef.current);
      }
    };
  }, []);

  // 初回マウント時に永続ストアを読み込み、完了後に Google Drive 同期エンジンを起動する
  useEffect(() => {
    let disposed = false;
    let disposeSync: (() => void) | null = null;
    void hydrateStores(undefined, { seedSamplesIfEmpty: true }).then(() => {
      if (disposed) {
        return;
      }
      disposeSync = startDefaultDriveSyncEngine();
    });
    return () => {
      disposed = true;
      disposeSync?.();
    };
  }, []);

  // GET Web Share Target の共有クエリを起動時に読み取り、URL を掃除してモーダルへ事前入力する
  useEffect(() => {
    const prefill = parseShareTargetSearch(window.location.search);
    if (prefill === null) {
      return;
    }
    const cleanedUrl = stripShareTargetParamsFromUrl(window.location.href);
    if (cleanedUrl !== null) {
      window.history.replaceState(null, "", cleanedUrl);
    }
    useUiStore.getState().openNewMapModalWithPrefill(prefill);
    const frameId = requestAnimationFrame(() => {
      handleAnnounce("共有された内容を読み込みました");
    });
    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [handleAnnounce]);

  // アクティブマップ切替時のみ旧マップ向け Undo トーストを破棄する
  useEffect(() => {
    dismissUndoToast();
  }, [activeGraphId, dismissUndoToast]);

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

  const showStudyList = isMobile && mobileViewMode === "list";

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-slate-50 text-slate-900">
      <TopHeader onAnnounce={handleAnnounce} />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <SubToolbar isMobile={isMobile} />
          <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {showStudyList ? (
              <StudyListView onAnnounce={handleAnnounce} />
            ) : (
              <GraphCanvas onAnnounce={handleAnnounce} />
            )}
          </main>
        </div>
        <RightPanelDrawer onAnnounce={handleAnnounce} />
      </div>

      <ToastViewport onAnnounce={handleAnnounce} />
      <NewMapModal onAnnounce={handleAnnounce} />

      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
