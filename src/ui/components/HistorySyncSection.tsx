import { AlertTriangle, Cloud, CloudOff, RefreshCw, WifiOff } from "lucide-react";
import { isGoogleAuthConfigured } from "../../infra/googleAuth";
import { useSyncStore, type SyncStatus } from "../../store/syncStore";
import { getSyncStatusView } from "./modeMeta";

function renderStatusIcon(status: SyncStatus) {
  switch (status) {
    case "disconnected":
      return <CloudOff className="h-4 w-4 shrink-0" aria-hidden="true" />;
    case "syncing":
      return <RefreshCw className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />;
    case "offline":
      return <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />;
    case "auth_required":
    case "error":
      return <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />;
    case "idle":
    case "synced":
      return <Cloud className="h-4 w-4 shrink-0" aria-hidden="true" />;
  }
}

function formatLastSyncAt(iso: string | null): string | null {
  if (iso === null) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toLocaleString("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getActionLabel(status: SyncStatus, isConfigured: boolean): string {
  switch (status) {
    case "auth_required":
      return "再認証する";
    case "error":
      return "再試行";
    case "syncing":
      return "同期中...";
    case "disconnected":
      return isConfigured ? "接続する" : "同期を確認";
    case "idle":
    case "synced":
    case "offline":
      return "今すぐ同期";
  }
}

/**
 * 履歴ドロワー下部に配置する Google Drive 同期・再認証エリア。
 * スマホ幅でも同期状態・未同期件数・401 再認証導線・連携解除へ確実に到達できるようにする。
 */
export function HistorySyncSection() {
  const status = useSyncStore((state) => state.status);
  const isSignedIn = useSyncStore((state) => state.isSignedIn);
  const dirtyKnown = useSyncStore((state) => state.dirtyKnown);
  const dirtyGraphIds = useSyncStore((state) => state.dirtyGraphIds);
  const lastSyncAt = useSyncStore((state) => state.lastSyncAt);
  const errorMessage = useSyncStore((state) => state.errorMessage);
  const triggerSync = useSyncStore((state) => state.triggerSync);
  const connectSync = useSyncStore((state) => state.connectSync);
  const disconnectSync = useSyncStore((state) => state.disconnectSync);

  const isConfigured = isGoogleAuthConfigured();
  const dirtyCount = (dirtyKnown ? 1 : 0) + dirtyGraphIds.length;
  const syncView = getSyncStatusView(status, dirtyCount, errorMessage);
  const formattedLastSync = formatLastSyncAt(lastSyncAt);
  const isAuthRequired = status === "auth_required";
  const isError = status === "error";
  const isSyncing = status === "syncing";

  const handlePrimaryAction = () => {
    if (status === "disconnected" || (isAuthRequired && !isSignedIn)) {
      void connectSync();
      return;
    }
    void triggerSync();
  };

  return (
    <section
      aria-label="Google Drive 同期"
      className={`shrink-0 border-t px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] ${
        isAuthRequired || isError
          ? "border-rose-200 bg-rose-50/80"
          : "border-slate-200 bg-slate-50/90"
      }`}
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${syncView.dotClassName}`}
              aria-hidden="true"
            />
            {renderStatusIcon(status)}
            <span className="truncate">{syncView.label}</span>
          </p>
          <p className="text-[11px] leading-snug text-slate-600">{syncView.detail}</p>
          {status === "disconnected" && !isConfigured && (
            <p className="text-[10px] leading-snug text-slate-500">
              Google Client ID 未設定のためローカル保存のみで動作します。
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-slate-500 tabular-nums">
            {formattedLastSync !== null && <span>最終同期: {formattedLastSync}</span>}
            {dirtyCount > 0 && <span>未同期: {dirtyCount} 件</span>}
          </div>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1">
          <button
            type="button"
            disabled={isSyncing}
            aria-label={isAuthRequired ? "Google Drive を再認証する" : "Google Drive と同期する"}
            onClick={handlePrimaryAction}
            className={`inline-flex min-h-9 shrink-0 items-center justify-center rounded-lg border px-2.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60 ${
              isAuthRequired
                ? "border-rose-600 bg-rose-600 text-white hover:bg-rose-700 focus-visible:outline-rose-600"
                : isError
                  ? "border-rose-300 bg-white text-rose-800 hover:bg-rose-50 focus-visible:outline-rose-600"
                  : "border-slate-300 bg-white text-slate-800 hover:bg-slate-100 focus-visible:outline-indigo-600"
            }`}
          >
            {getActionLabel(status, isConfigured)}
          </button>

          {isSignedIn && !isSyncing && (
            <button
              type="button"
              onClick={() => {
                void disconnectSync();
              }}
              aria-label="Google Drive 連携を解除する"
              className="rounded px-1.5 py-0.5 text-[10px] text-slate-500 underline-offset-2 hover:text-slate-800 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              連携解除
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
