import type { PriorGraphDB } from "./db";
import { useGraphStore } from "./graphStore";
import { useKnownStore } from "./knownStore";
import { useSyncStore } from "./syncStore";

export { useGraphStore } from "./graphStore";
export type {
  CreateGraphInput,
  CreateGraphOptions,
  GraphMutationOptions,
  GraphStoreState,
  LayoutScope,
} from "./graphStore";
export { MAX_GRAPH_HISTORY_LIMIT, useHistoryStore } from "./historyStore";
export type { HistoryEntry, HistoryStoreState, KnownHistoryEntryInput } from "./historyStore";
export { useKnownStore } from "./knownStore";
export type { KnownMutationOptions, KnownStoreState, MarkKnownInput } from "./knownStore";
export { registerSyncHandler, useSyncStore } from "./syncStore";
export type { ClearDirtyFlagsOptions, SyncStatus, SyncStoreState } from "./syncStore";
export { useUiStore } from "./uiStore";
export type {
  HistoryPanelTab,
  RightPanelMode,
  UiStoreState,
  UiToast,
  UiToastVariant,
} from "./uiStore";
export { redo, undo, useUndoRedo } from "./undoRedo";

/**
 * アプリ起動時に syncState・既知辞書・学習マップを順に IndexedDB から読み込む。
 * 既知辞書を先にハイドレートすることで、初回グラフ描画から正確な枝刈りを行う。
 */
export async function hydrateStores(targetDb?: PriorGraphDB): Promise<void> {
  await Promise.all([
    useSyncStore.getState().hydrate(targetDb),
    useKnownStore.getState().hydrate(targetDb),
  ]);
  await useGraphStore.getState().hydrate(targetDb);
}
