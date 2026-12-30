import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PriorGraphDB, SYNC_STATE_SINGLETON_KEY } from "./db";
import { registerSyncHandler, useSyncStore } from "./syncStore";

function createTestDb(): PriorGraphDB {
  return new PriorGraphDB(`priorgraph_db_test_${crypto.randomUUID()}`);
}

describe("useSyncStore", () => {
  let testDb: PriorGraphDB;

  beforeEach(() => {
    testDb = createTestDb();
    useSyncStore.getState().reset();
  });

  afterEach(async () => {
    useSyncStore.getState().reset();
    await testDb.delete();
  });

  it("初期状態は disconnected で dirty フラグは空である", () => {
    const state = useSyncStore.getState();
    expect(state.status).toBe("disconnected");
    expect(state.isSignedIn).toBe(false);
    expect(state.dirtyKnown).toBe(false);
    expect(state.dirtyGraphIds).toEqual([]);
    expect(state.lastSyncAt).toBeNull();
    expect(state.isHydrated).toBe(false);
  });

  it("hydrate で singleton レコードを初期作成し、再読み込み時に復元する", async () => {
    await useSyncStore.getState().hydrate(testDb);
    expect(useSyncStore.getState().isHydrated).toBe(true);
    expect(await testDb.syncState.get(SYNC_STATE_SINGLETON_KEY)).toMatchObject({
      key: SYNC_STATE_SINGLETON_KEY,
      dirtyKnown: false,
      dirtyGraphIds: [],
    });

    await testDb.syncState.update(SYNC_STATE_SINGLETON_KEY, {
      lastSyncAt: "2026-12-30T01:00:00.000Z",
      dirtyKnown: true,
      dirtyGraphIds: ["g-1"],
    });

    useSyncStore.getState().reset();
    await useSyncStore.getState().hydrate(testDb);

    expect(useSyncStore.getState()).toMatchObject({
      lastSyncAt: "2026-12-30T01:00:00.000Z",
      dirtyKnown: true,
      dirtyGraphIds: ["g-1"],
      isHydrated: true,
    });
  });

  it("markKnownDirty / markGraphDirty の並行呼び出しでもロストせず重複排除される", async () => {
    await Promise.all([
      useSyncStore.getState().markKnownDirty(testDb),
      useSyncStore.getState().markGraphDirty("graph-1", testDb),
      useSyncStore.getState().markGraphDirty("graph-2", testDb),
      useSyncStore.getState().markGraphDirty("graph-1", testDb),
    ]);

    expect(useSyncStore.getState().dirtyKnown).toBe(true);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual(["graph-1", "graph-2"]);

    const persisted = await testDb.syncState.get(SYNC_STATE_SINGLETON_KEY);
    expect(persisted?.dirtyKnown).toBe(true);
    expect(persisted?.dirtyGraphIds).toEqual(["graph-1", "graph-2"]);

    await useSyncStore.getState().clearDirtyFlags({ known: true, graphIds: ["graph-1"] }, testDb);

    expect(useSyncStore.getState().dirtyKnown).toBe(false);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual(["graph-2"]);

    const afterClear = await testDb.syncState.get(SYNC_STATE_SINGLETON_KEY);
    expect(afterClear?.dirtyKnown).toBe(false);
    expect(afterClear?.dirtyGraphIds).toEqual(["graph-2"]);
  });

  it("setStatus / setSignedIn / triggerSync モックが安全に動作する", async () => {
    const handler = vi.fn(async () => {
      useSyncStore.getState().setStatus("synced");
    });
    registerSyncHandler(handler);

    // 未サインイン時はハンドラを呼ばず disconnected を維持する
    await useSyncStore.getState().triggerSync();
    expect(handler).not.toHaveBeenCalled();
    expect(useSyncStore.getState().status).toBe("disconnected");

    useSyncStore.getState().setSignedIn(true);
    expect(useSyncStore.getState().status).toBe("idle");

    await useSyncStore.getState().triggerSync();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(useSyncStore.getState().status).toBe("synced");

    useSyncStore.getState().setStatus("auth_required", "再認証が必要です");
    expect(useSyncStore.getState().status).toBe("auth_required");
    expect(useSyncStore.getState().errorMessage).toBe("再認証が必要です");

    useSyncStore.getState().setSignedIn(false);
    expect(useSyncStore.getState().status).toBe("disconnected");
    expect(useSyncStore.getState().errorMessage).toBeNull();
  });
});
