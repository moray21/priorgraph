import { SAMPLE_GRAPHS } from "../fixtures/sampleGraphs";
import { db, type PriorGraphDB } from "./db";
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
export { registerSyncAuthHandlers, registerSyncHandler, useSyncStore } from "./syncStore";
export type {
  ClearDirtyFlagsOptions,
  SyncAuthHandlers,
  SyncMetadataPatch,
  SyncStatus,
  SyncStoreState,
} from "./syncStore";
export { useUiStore } from "./uiStore";
export type {
  HistoryPanelTab,
  RightPanelMode,
  UiStoreState,
  UiToast,
  UiToastVariant,
} from "./uiStore";
export { redo, undo, useUndoRedo } from "./undoRedo";

/** hydrateStores の実行オプション */
export interface HydrateStoresOptions {
  seedSamplesIfEmpty?: boolean;
}

/**
 * graphs テーブルが完全に空（論理削除 tombstone も 0 件）のときのみ同梱サンプルマップを投入する。
 * updatedAt の改変や dirtyGraphIds への登録は行わない。
 */
export async function seedSampleGraphsIfEmpty(targetDb: PriorGraphDB = db): Promise<boolean> {
  const existingCount = await targetDb.graphs.count();
  if (existingCount > 0) {
    return false;
  }
  await targetDb.graphs.bulkPut([...SAMPLE_GRAPHS]);
  return true;
}

/**
 * アプリ起動時に syncState・既知辞書・学習マップを順に IndexedDB から読み込む。
 * 既知辞書を先にハイドレートすることで、初回グラフ描画から正確な枝刈りを行う。
 */
export async function hydrateStores(
  targetDb?: PriorGraphDB,
  options?: HydrateStoresOptions,
): Promise<void> {
  if (options?.seedSamplesIfEmpty === true) {
    await seedSampleGraphsIfEmpty(targetDb);
  }
  await Promise.all([
    useSyncStore.getState().hydrate(targetDb),
    useKnownStore.getState().hydrate(targetDb),
  ]);
  await useGraphStore.getState().hydrate(targetDb);
}
