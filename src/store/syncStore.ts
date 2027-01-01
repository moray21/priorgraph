import { create } from "zustand";
import {
  SYNC_STATE_SINGLETON_KEY,
  createDefaultSyncState,
  db,
  type PriorGraphDB,
  type SyncStateRecord,
} from "./db";
import { createSerialQueue } from "./timestamp";

/** ヘッダー同期バッジ等で扱う同期ステータス */
export type SyncStatus =
  | "disconnected"
  | "idle"
  | "syncing"
  | "synced"
  | "offline"
  | "auth_required"
  | "error";

/** dirty フラグクリア時の対象指定 */
export interface ClearDirtyFlagsOptions {
  known?: boolean;
  graphIds?: string[];
}

/** syncState テーブルのメタデータ部分更新パラメータ */
export interface SyncMetadataPatch {
  lastSyncAt?: string | null;
  driveFolderId?: string | null;
  graphsFolderId?: string | null;
  knownFileId?: string | null;
  knownRemoteModifiedTime?: string | null;
  graphFileMap?: Record<string, string>;
  remoteModifiedTimeMap?: Record<string, string>;
}

/** Google Drive 接続・解除ハンドラ */
export interface SyncAuthHandlers {
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
}

/** SyncStore の状態とアクション */
export interface SyncStoreState {
  status: SyncStatus;
  isSignedIn: boolean;
  lastSyncAt: string | null;
  dirtyKnown: boolean;
  dirtyGraphIds: string[];
  errorMessage: string | null;
  isHydrated: boolean;

  hydrate: (targetDb?: PriorGraphDB) => Promise<void>;
  markKnownDirty: (targetDb?: PriorGraphDB) => Promise<void>;
  markGraphDirty: (graphId: string, targetDb?: PriorGraphDB) => Promise<void>;
  clearDirtyFlags: (options?: ClearDirtyFlagsOptions, targetDb?: PriorGraphDB) => Promise<void>;
  updateSyncMetadata: (
    patch: SyncMetadataPatch,
    targetDb?: PriorGraphDB,
  ) => Promise<SyncStateRecord>;
  setStatus: (status: SyncStatus, errorMessage?: string | null) => void;
  setSignedIn: (signedIn: boolean) => void;
  triggerSync: () => Promise<void>;
  connectSync: () => Promise<void>;
  disconnectSync: () => Promise<void>;
  reset: () => void;
}

const syncWriteQueue = createSerialQueue();

// #13 の Google Drive 同期実装を後から接続するためのフック
let registeredSyncHandler: (() => Promise<void>) | null = null;
let registeredAuthHandlers: SyncAuthHandlers | null = null;

/** 外部同期エンジン（#13）から triggerSync の実処理を登録する */
export function registerSyncHandler(handler: (() => Promise<void>) | null): void {
  registeredSyncHandler = handler;
}

/** 外部同期エンジン（#13）から Google Drive 接続・解除ハンドラを登録する */
export function registerSyncAuthHandlers(handlers: SyncAuthHandlers | null): void {
  registeredAuthHandlers = handlers;
}

async function mutateSyncStateInDb(
  targetDb: PriorGraphDB,
  updater: (current: SyncStateRecord) => SyncStateRecord,
): Promise<SyncStateRecord> {
  return targetDb.transaction("rw", targetDb.syncState, async () => {
    const existing = await targetDb.syncState.get(SYNC_STATE_SINGLETON_KEY);
    const next = updater(existing ?? createDefaultSyncState());
    await targetDb.syncState.put(next);
    return next;
  });
}

function getInitialSyncSlice() {
  return {
    status: "disconnected" as SyncStatus,
    isSignedIn: false,
    lastSyncAt: null as string | null,
    dirtyKnown: false,
    dirtyGraphIds: [] as string[],
    errorMessage: null as string | null,
    isHydrated: false,
  };
}

/**
 * 同期状態・dirty フラグを管理するストア。
 * #6 のヘッダー同期バッジおよび #13 の Google Drive 差分同期から参照される。
 */
export const useSyncStore = create<SyncStoreState>((set, get) => ({
  ...getInitialSyncSlice(),

  async hydrate(targetDb: PriorGraphDB = db): Promise<void> {
    const record = await syncWriteQueue.enqueue(async () => {
      const existing = await targetDb.syncState.get(SYNC_STATE_SINGLETON_KEY);
      if (existing) {
        return existing;
      }
      const initial = createDefaultSyncState();
      await targetDb.syncState.put(initial);
      return initial;
    });

    set({
      lastSyncAt: record.lastSyncAt,
      dirtyKnown: record.dirtyKnown,
      dirtyGraphIds: [...record.dirtyGraphIds],
      isHydrated: true,
    });
  },

  async markKnownDirty(targetDb: PriorGraphDB = db): Promise<void> {
    set({ dirtyKnown: true });
    await syncWriteQueue.enqueue(async () => {
      await mutateSyncStateInDb(targetDb, (current) => ({
        ...current,
        dirtyKnown: true,
      }));
    });
  },

  async markGraphDirty(graphId: string, targetDb: PriorGraphDB = db): Promise<void> {
    set((state) =>
      state.dirtyGraphIds.includes(graphId)
        ? state
        : { dirtyGraphIds: [...state.dirtyGraphIds, graphId] },
    );
    await syncWriteQueue.enqueue(async () => {
      await mutateSyncStateInDb(targetDb, (current) =>
        current.dirtyGraphIds.includes(graphId)
          ? current
          : {
              ...current,
              dirtyGraphIds: [...current.dirtyGraphIds, graphId],
            },
      );
    });
  },

  async clearDirtyFlags(
    options: ClearDirtyFlagsOptions = {},
    targetDb: PriorGraphDB = db,
  ): Promise<void> {
    const clearKnown = options.known ?? false;
    const clearGraphSet = new Set(options.graphIds ?? []);

    if (!clearKnown && clearGraphSet.size === 0) {
      return;
    }

    set((state) => ({
      dirtyKnown: clearKnown ? false : state.dirtyKnown,
      dirtyGraphIds:
        clearGraphSet.size > 0
          ? state.dirtyGraphIds.filter((id) => !clearGraphSet.has(id))
          : state.dirtyGraphIds,
    }));

    await syncWriteQueue.enqueue(async () => {
      await mutateSyncStateInDb(targetDb, (current) => ({
        ...current,
        dirtyKnown: clearKnown ? false : current.dirtyKnown,
        dirtyGraphIds:
          clearGraphSet.size > 0
            ? current.dirtyGraphIds.filter((id) => !clearGraphSet.has(id))
            : current.dirtyGraphIds,
      }));
    });
  },

  async updateSyncMetadata(
    patch: SyncMetadataPatch,
    targetDb: PriorGraphDB = db,
  ): Promise<SyncStateRecord> {
    const updated = await syncWriteQueue.enqueue(async () => {
      return mutateSyncStateInDb(targetDb, (current) => ({
        ...current,
        ...(patch.lastSyncAt !== undefined ? { lastSyncAt: patch.lastSyncAt } : {}),
        ...(patch.driveFolderId !== undefined ? { driveFolderId: patch.driveFolderId } : {}),
        ...(patch.graphsFolderId !== undefined ? { graphsFolderId: patch.graphsFolderId } : {}),
        ...(patch.knownFileId !== undefined ? { knownFileId: patch.knownFileId } : {}),
        ...(patch.knownRemoteModifiedTime !== undefined
          ? { knownRemoteModifiedTime: patch.knownRemoteModifiedTime }
          : {}),
        ...(patch.graphFileMap !== undefined ? { graphFileMap: { ...patch.graphFileMap } } : {}),
        ...(patch.remoteModifiedTimeMap !== undefined
          ? { remoteModifiedTimeMap: { ...patch.remoteModifiedTimeMap } }
          : {}),
      }));
    });

    if (patch.lastSyncAt !== undefined) {
      set({ lastSyncAt: updated.lastSyncAt });
    }
    return updated;
  },

  setStatus(status: SyncStatus, errorMessage: string | null = null): void {
    set({ status, errorMessage });
  },

  setSignedIn(signedIn: boolean): void {
    set((state) => ({
      isSignedIn: signedIn,
      status: signedIn ? (state.status === "disconnected" ? "idle" : state.status) : "disconnected",
      errorMessage: signedIn ? state.errorMessage : null,
    }));
  },

  async triggerSync(): Promise<void> {
    // 未サインイン時は disconnected を維持し、ローカル操作を妨げない
    if (!get().isSignedIn) {
      set({ status: "disconnected", errorMessage: null });
      return;
    }
    if (registeredSyncHandler === null) {
      return;
    }
    await registeredSyncHandler();
  },

  async connectSync(): Promise<void> {
    if (registeredAuthHandlers !== null) {
      await registeredAuthHandlers.connect();
      return;
    }
    await get().triggerSync();
  },

  async disconnectSync(): Promise<void> {
    if (registeredAuthHandlers !== null) {
      await registeredAuthHandlers.disconnect();
      return;
    }
    get().setSignedIn(false);
  },

  reset(): void {
    registeredSyncHandler = null;
    registeredAuthHandlers = null;
    set(getInitialSyncSlice());
  },
}));
