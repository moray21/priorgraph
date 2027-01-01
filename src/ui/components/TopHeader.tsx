import {
  AlertTriangle,
  Cloud,
  CloudOff,
  History,
  Plus,
  Redo2,
  RefreshCw,
  Undo2,
  WifiOff,
} from "lucide-react";
import { useGraphStore } from "../../store/graphStore";
import { useSyncStore, type SyncStatus } from "../../store/syncStore";
import { useUiStore } from "../../store/uiStore";
import { useUndoRedo } from "../../store/undoRedo";
import { GRAPH_MODE_META, getSyncStatusView } from "./modeMeta";

/** TopHeader のプロパティ */
export interface TopHeaderProps {
  /** DEV 限定サンプル切替 UI を表示するか（本番では必ず false） */
  showDevTools?: boolean;
  /** 操作結果をライブリージョンへ通知するコールバック */
  onAnnounce?: (message: string) => void;
}

function renderSyncIcon(status: SyncStatus) {
  switch (status) {
    case "disconnected":
      return <CloudOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "syncing":
      return <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />;
    case "offline":
      return <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "auth_required":
    case "error":
      return <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "idle":
    case "synced":
      return <Cloud className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  }
}

/**
 * アプリ最上部のトップヘッダー。
 * プリセットプルダウンおよびスマホプレビュー切替ボタンは本番ヘッダーから除外する。
 */
export function TopHeader({ showDevTools = import.meta.env.DEV, onAnnounce }: TopHeaderProps) {
  const graphs = useGraphStore((state) => state.graphs);
  const activeGraphId = useGraphStore((state) => state.activeGraphId);
  const activeGraph = useGraphStore((state) => state.activeGraph);
  const selectGraph = useGraphStore((state) => state.selectGraph);

  const syncStatus = useSyncStore((state) => state.status);
  const isSignedIn = useSyncStore((state) => state.isSignedIn);
  const dirtyKnown = useSyncStore((state) => state.dirtyKnown);
  const dirtyGraphIds = useSyncStore((state) => state.dirtyGraphIds);
  const errorMessage = useSyncStore((state) => state.errorMessage);
  const triggerSync = useSyncStore((state) => state.triggerSync);
  const connectSync = useSyncStore((state) => state.connectSync);

  const rightPanel = useUiStore((state) => state.rightPanel);
  const toggleHistoryPanel = useUiStore((state) => state.toggleHistoryPanel);
  const openNewMapModal = useUiStore((state) => state.openNewMapModal);
  const dismissUndoToast = useUiStore((state) => state.dismissUndoToast);

  const { canUndo, canRedo, undo, redo } = useUndoRedo();

  const dirtyCount = (dirtyKnown ? 1 : 0) + dirtyGraphIds.length;
  const syncView = getSyncStatusView(syncStatus, dirtyCount, errorMessage);
  const isAuthRequired = syncStatus === "auth_required";
  const isSyncError = syncStatus === "error";
  const modeMeta = activeGraph ? GRAPH_MODE_META[activeGraph.mode] : null;
  const displayTitle = activeGraph?.title ?? "PriorGraph";

  const handleUndo = () => {
    void undo().then((applied) => {
      if (applied) {
        dismissUndoToast();
        onAnnounce?.("直前の操作を取り消しました");
      }
    });
  };

  const handleRedo = () => {
    void redo().then((applied) => {
      if (applied) {
        dismissUndoToast();
        onAnnounce?.("取り消した操作をやり直しました");
      }
    });
  };

  return (
    <header className="flex h-14 shrink-0 items-center gap-1.5 border-b border-slate-200 bg-white px-2.5 sm:gap-3 sm:px-4">
      <div className="flex shrink-0 items-center gap-1.5">
        <svg className="h-6 w-6 text-indigo-600" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="5" cy="12" r="2.5" fill="currentColor" opacity="0.55" />
          <circle cx="12" cy="6" r="2.5" fill="currentColor" opacity="0.8" />
          <circle cx="12" cy="18" r="2.5" fill="currentColor" opacity="0.8" />
          <circle cx="19" cy="12" r="3" fill="currentColor" />
          <path
            d="M7.2 10.6L9.9 7.8M7.2 13.4L9.9 16.2M14.1 7.8L16.6 10.2M14.1 16.2L16.6 13.8"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
        <span className="hidden text-sm font-bold tracking-tight text-slate-900 md:inline">
          PriorGraph
        </span>
      </div>

      <span className="hidden h-5 w-px shrink-0 bg-slate-200 md:inline-block" aria-hidden="true" />

      <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
        <h1
          className="min-w-0 truncate text-sm font-semibold text-slate-900 sm:text-base"
          title={displayTitle}
        >
          {displayTitle}
        </h1>
        {modeMeta !== null && (
          <span
            className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[11px] font-medium sm:px-2 sm:text-xs ${modeMeta.badgeClassName}`}
          >
            {modeMeta.label}
          </span>
        )}
      </div>

      {showDevTools && graphs.length > 1 && (
        <select
          aria-label="DEV サンプル切替"
          value={activeGraphId ?? ""}
          onChange={(event) => {
            void selectGraph(event.target.value);
          }}
          className="hidden h-8 max-w-44 shrink-0 rounded-md border border-dashed border-amber-400 bg-amber-50 px-2 text-xs text-amber-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 lg:block"
          title="開発ビルド限定のサンプルマップ切替"
        >
          {graphs.map((graph) => (
            <option key={graph.id} value={graph.id}>
              {graph.title}
            </option>
          ))}
        </select>
      )}

      <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
        <div className="flex items-center gap-1" role="group" aria-label="履歴操作">
          <button
            type="button"
            onClick={handleUndo}
            disabled={!canUndo}
            aria-label="元に戻す"
            title="元に戻す (⌘/Ctrl+Z)"
            className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white"
          >
            <Undo2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={!canRedo}
            aria-label="やり直す"
            title="やり直す (⌘/Ctrl+Shift+Z)"
            className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white"
          >
            <Redo2 className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            if (syncStatus === "disconnected" || (isAuthRequired && !isSignedIn)) {
              void connectSync();
              return;
            }
            void triggerSync();
          }}
          aria-label={`同期ステータス: ${syncView.label}（${syncView.detail}）`}
          title={syncView.detail}
          className={`inline-flex min-h-8 min-w-8 items-center justify-center gap-1 rounded-md border px-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 sm:gap-1.5 sm:px-2 ${syncView.toneClassName} ${
            isAuthRequired || isSyncError ? "ring-1 ring-rose-400/70" : ""
          }`}
        >
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${syncView.dotClassName} ${
              isAuthRequired ? "motion-safe:animate-pulse" : ""
            }`}
            aria-hidden="true"
          />
          {renderSyncIcon(syncStatus)}
          <span className="hidden whitespace-nowrap sm:inline">{syncView.label}</span>
        </button>

        <button
          type="button"
          onClick={openNewMapModal}
          aria-label="新規マップを作成"
          title="新規マップを作成"
          className="inline-flex min-h-8 min-w-8 items-center justify-center gap-1 rounded-md bg-indigo-600 px-2 text-xs font-medium text-white transition-colors hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 sm:px-2.5"
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="hidden whitespace-nowrap sm:inline">新規作成</span>
        </button>

        <button
          type="button"
          onClick={toggleHistoryPanel}
          aria-pressed={rightPanel === "history"}
          aria-controls="priorgraph-right-panel"
          aria-label="履歴パネルを切り替え"
          title="履歴パネルを切り替え (H)"
          className={`inline-flex min-h-8 min-w-8 items-center justify-center gap-1 rounded-md border px-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 sm:px-2 ${
            rightPanel === "history"
              ? "border-indigo-300 bg-indigo-50 text-indigo-900"
              : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          <History className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="hidden whitespace-nowrap md:inline">履歴</span>
        </button>
      </div>
    </header>
  );
}
