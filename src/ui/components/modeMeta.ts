import type { NodeLearningStatus } from "../../domain/dag";
import type { GraphMode } from "../../domain/schema";
import type { SyncStatus } from "../../store/syncStore";

/** マップ生成モードの表示メタデータ */
export interface GraphModeMeta {
  label: string;
  badgeClassName: string;
}

/** 4モードの日本語ラベル・バッジスタイル */
export const GRAPH_MODE_META: Record<GraphMode, GraphModeMeta> = {
  concept: {
    label: "概念",
    badgeClassName: "border-sky-200 bg-sky-50 text-sky-800",
  },
  paper: {
    label: "論文",
    badgeClassName: "border-indigo-200 bg-indigo-50 text-indigo-800",
  },
  article: {
    label: "記事",
    badgeClassName: "border-teal-200 bg-teal-50 text-teal-800",
  },
  book: {
    label: "書籍",
    badgeClassName: "border-amber-200 bg-amber-50 text-amber-800",
  },
};

/** ノード4状態の表示メタデータ */
export interface NodeStatusMeta {
  label: string;
  dotClassName: string;
  cardClassName: string;
  badgeClassName: string;
  labelClassName: string;
  countClassName: string;
}

/** ノード4状態（目標・未学習・既知・枝刈り）の視覚定義 */
export const NODE_STATUS_META: Record<NodeLearningStatus, NodeStatusMeta> = {
  target: {
    label: "目標",
    dotClassName: "bg-indigo-600",
    cardClassName: "border-2 border-indigo-600 bg-indigo-50 text-indigo-950 shadow-sm",
    badgeClassName: "bg-indigo-600 text-white",
    labelClassName: "text-indigo-950 font-semibold",
    countClassName: "text-indigo-800",
  },
  unlearned: {
    label: "未学習",
    dotClassName: "bg-slate-600",
    cardClassName: "border border-slate-300 bg-white text-slate-900 shadow-sm",
    badgeClassName: "bg-slate-100 text-slate-700 border border-slate-200",
    labelClassName: "text-slate-900 font-medium",
    countClassName: "text-slate-700",
  },
  known: {
    label: "既知",
    dotClassName: "bg-emerald-600",
    cardClassName: "border border-emerald-400 bg-emerald-50 text-emerald-950 shadow-sm",
    badgeClassName: "bg-emerald-100 text-emerald-800 border border-emerald-200",
    labelClassName: "text-emerald-950 font-medium",
    countClassName: "text-emerald-800",
  },
  pruned: {
    label: "枝刈り",
    dotClassName: "bg-slate-400",
    cardClassName:
      "border border-dashed border-slate-300 bg-slate-100/90 text-slate-600 opacity-70",
    badgeClassName: "bg-slate-200/80 text-slate-600",
    labelClassName: "text-slate-600 line-through decoration-slate-400",
    countClassName: "text-slate-600",
  },
};

/** 同期ステータスボタン向けの表示情報 */
export interface SyncStatusView {
  label: string;
  detail: string;
  toneClassName: string;
  dotClassName: string;
}

/**
 * SyncStore の状態からヘッダー表示用のラベル・詳細・色クラスを生成する。
 */
export function getSyncStatusView(
  status: SyncStatus,
  dirtyCount: number,
  errorMessage: string | null,
): SyncStatusView {
  switch (status) {
    case "disconnected":
      return {
        label: "ローカル保存",
        detail: "Google Drive 未連携（ブラウザ内の IndexedDB に保存）",
        toneClassName: "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
        dotClassName: "bg-slate-400",
      };
    case "idle":
      if (dirtyCount > 0) {
        return {
          label: `未同期あり（${dirtyCount}件）`,
          detail: `未同期の変更が ${dirtyCount} 件あります`,
          toneClassName: "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100",
          dotClassName: "bg-amber-500",
        };
      }
      return {
        label: "同期待機",
        detail: "Google Drive 同期の待機中です",
        toneClassName: "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
        dotClassName: "bg-sky-500",
      };
    case "syncing":
      return {
        label: "同期中...",
        detail: "Google Drive と同期しています",
        toneClassName: "border-sky-300 bg-sky-50 text-sky-900",
        dotClassName: "bg-sky-600",
      };
    case "synced":
      if (dirtyCount > 0) {
        return {
          label: `未同期あり（${dirtyCount}件）`,
          detail: `未同期の変更が ${dirtyCount} 件あります`,
          toneClassName: "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100",
          dotClassName: "bg-amber-500",
        };
      }
      return {
        label: "同期済み",
        detail: "Google Drive と最新状態で同期されています",
        toneClassName: "border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100",
        dotClassName: "bg-emerald-600",
      };
    case "offline":
      return {
        label: "オフライン",
        detail: "ネットワーク未接続のためローカル保存で継続中です",
        toneClassName: "border-slate-300 bg-slate-100 text-slate-700 hover:bg-slate-200/70",
        dotClassName: "bg-slate-500",
      };
    case "auth_required":
      return {
        label: "再認証が必要",
        detail: "Google Drive の認証有効期限が切れました。再認証してください",
        toneClassName: "border-rose-300 bg-rose-50 text-rose-900 hover:bg-rose-100",
        dotClassName: "bg-rose-600",
      };
    case "error":
      return {
        label: "同期エラー",
        detail: errorMessage ?? "Google Drive との同期中にエラーが発生しました",
        toneClassName: "border-rose-300 bg-rose-50 text-rose-900 hover:bg-rose-100",
        dotClassName: "bg-rose-600",
      };
  }
}
