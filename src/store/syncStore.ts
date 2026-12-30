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
  setStatus: (status: SyncStatus, errorMessage?: string | null) => void;
  setSignedIn: (signedIn: boolean) => void;
  triggerSync: () => Promise<void>;
  reset: () => void;
}

const syncWriteQueue = createSerialQueue();

// #13 の Google Drive 同期実装を後から接続するためのフック
let registeredSyncHandler: (() => Promise<void>) | null = null;

/** 外部同期エンジン（#13）から triggerSync の実処理を登録する */
export function registerSyncHandler(handler: (() => Promise<void>) | null): void {
  registeredSyncHandler = handler;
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
    // #13 実装前のモック動作：未サインイン時は disconnected を維持し、ローカル操作を妨げない
    if (!get().isSignedIn) {
      set({ status: "disconnected", errorMessage: null });
      return;
    }
    if (registeredSyncHandler === null) {
      return;
    }
    await registeredSyncHandler();
  },

  reset(): void {
    registeredSyncHandler = null;
    set(getInitialSyncSlice());
  },
}));
