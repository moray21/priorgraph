import { create } from "zustand";
import type { CanonicalId } from "../domain/schema";

/** 右側フルハイトパネルの排他状態 */
export type RightPanelMode = "closed" | "history" | "nodeDetail";

/** 履歴パネル内のタブ */
export type HistoryPanelTab = "graphs" | "known";

/** モバイル幅時のメイン領域表示モード（既定は縦型予習リスト） */
export type MobileViewMode = "list" | "graph";

/** トースト通知の種別 */
export type UiToastVariant = "info" | "success" | "warning" | "error";

/** トースト通知データ */
export interface UiToast {
  id: string;
  message: string;
  variant: UiToastVariant;
  actionLabel?: string;
  actionType?: "undo";
  /** Undo トースト生成時点の historyStore.revision（別操作の誤巻き戻し防止用） */
  undoRevision?: number;
}

/** Web Share Target 等から新規マップ作成モーダルへ渡す事前入力データ */
export type NewMapPrefill =
  | {
      mode: "paper";
      paperIdentifier: string;
    }
  | {
      mode: "article";
      articleInputKind: "url";
      articleUrl: string;
    }
  | {
      mode: "article";
      articleInputKind: "text";
      articleTitle?: string;
      articleText: string;
    };

/** UI 状態管理ストアの型 */
export interface UiStoreState {
  rightPanel: RightPanelMode;
  selectedNodeId: CanonicalId | null;
  historyTab: HistoryPanelTab;
  mobileViewMode: MobileViewMode;
  historySearchQuery: string;
  knownSearchQuery: string;
  isNewMapModalOpen: boolean;
  newMapPrefill: NewMapPrefill | null;
  toast: UiToast | null;

  openHistoryPanel: (tab?: HistoryPanelTab) => void;
  toggleHistoryPanel: () => void;
  selectNode: (nodeId: CanonicalId | null) => void;
  closeRightPanel: () => void;
  setHistoryTab: (tab: HistoryPanelTab) => void;
  setMobileViewMode: (mode: MobileViewMode) => void;
  setHistorySearchQuery: (query: string) => void;
  setKnownSearchQuery: (query: string) => void;
  openNewMapModal: () => void;
  openNewMapModalWithPrefill: (prefill: NewMapPrefill) => void;
  clearNewMapPrefill: () => void;
  closeNewMapModal: () => void;
  showToast: (toast: UiToast) => void;
  dismissToast: (id?: string) => void;
  dismissUndoToast: () => void;
  reset: () => void;
}

function getInitialUiSlice() {
  return {
    rightPanel: "closed" as RightPanelMode,
    selectedNodeId: null as CanonicalId | null,
    historyTab: "graphs" as HistoryPanelTab,
    mobileViewMode: "list" as MobileViewMode,
    historySearchQuery: "",
    knownSearchQuery: "",
    isNewMapModalOpen: false,
    newMapPrefill: null as NewMapPrefill | null,
    toast: null as UiToast | null,
  };
}

/**
 * 右側パネル排他状態・モバイル表示モード・検索クエリ・モーダル・トーストを管理する UI ストア。
 * 「過去履歴・既知辞書」と「ノード詳細」が同時表示されない不変条件を保持する。
 */
export const useUiStore = create<UiStoreState>((set) => ({
  ...getInitialUiSlice(),

  openHistoryPanel(tab?: HistoryPanelTab): void {
    set((state) => ({
      rightPanel: "history",
      selectedNodeId: null,
      historyTab: tab ?? state.historyTab,
    }));
  },

  toggleHistoryPanel(): void {
    set((state) =>
      state.rightPanel === "history"
        ? { rightPanel: "closed", selectedNodeId: null }
        : { rightPanel: "history", selectedNodeId: null },
    );
  },

  selectNode(nodeId: CanonicalId | null): void {
    if (nodeId !== null) {
      set({
        selectedNodeId: nodeId,
        rightPanel: "nodeDetail",
      });
      return;
    }

    set((state) => ({
      selectedNodeId: null,
      rightPanel: state.rightPanel === "nodeDetail" ? "closed" : state.rightPanel,
    }));
  },

  closeRightPanel(): void {
    set({
      rightPanel: "closed",
      selectedNodeId: null,
    });
  },

  setHistoryTab(tab: HistoryPanelTab): void {
    set({ historyTab: tab });
  },

  setMobileViewMode(mode: MobileViewMode): void {
    set({ mobileViewMode: mode });
  },

  setHistorySearchQuery(query: string): void {
    set({ historySearchQuery: query });
  },

  setKnownSearchQuery(query: string): void {
    set({ knownSearchQuery: query });
  },

  openNewMapModal(): void {
    set({
      isNewMapModalOpen: true,
      newMapPrefill: null,
    });
  },

  openNewMapModalWithPrefill(prefill: NewMapPrefill): void {
    set({
      isNewMapModalOpen: true,
      newMapPrefill: prefill,
    });
  },

  clearNewMapPrefill(): void {
    set({ newMapPrefill: null });
  },

  closeNewMapModal(): void {
    set({
      isNewMapModalOpen: false,
      newMapPrefill: null,
    });
  },

  showToast(toast: UiToast): void {
    set({ toast });
  },

  dismissToast(id?: string): void {
    set((state) => {
      if (state.toast === null) {
        return state;
      }
      if (id !== undefined && state.toast.id !== id) {
        return state;
      }
      return { toast: null };
    });
  },

  dismissUndoToast(): void {
    set((state) => (state.toast?.actionType === "undo" ? { toast: null } : state));
  },

  reset(): void {
    set(getInitialUiSlice());
  },
}));
