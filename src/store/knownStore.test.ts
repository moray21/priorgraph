import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KnownConceptSchema } from "../domain/schema";
import { PriorGraphDB, SYNC_STATE_SINGLETON_KEY } from "./db";
import { useHistoryStore } from "./historyStore";
import { useKnownStore } from "./knownStore";
import { useSyncStore } from "./syncStore";

function createTestDb(): PriorGraphDB {
  return new PriorGraphDB(`priorgraph_db_test_${crypto.randomUUID()}`);
}

describe("useKnownStore", () => {
  let testDb: PriorGraphDB;

  beforeEach(() => {
    testDb = createTestDb();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
  });

  afterEach(async () => {
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    await testDb.delete();
  });

  it("markKnown / markUnknown / toggleKnown が単調増加 updatedAt・tombstone・dirtyKnown を維持する", async () => {
    const added = await useKnownStore.getState().markKnown(
      {
        canonicalId: "wd:Q1039404",
        label: "注意機構",
        aliases: ["Attention"],
      },
      { targetDb: testDb },
    );

    expect(useKnownStore.getState().isKnown("wd:Q1039404")).toBe(true);
    expect(useKnownStore.getState().activeConcepts).toHaveLength(1);
    expect(useSyncStore.getState().dirtyKnown).toBe(true);
    expect((await testDb.syncState.get(SYNC_STATE_SINGLETON_KEY))?.dirtyKnown).toBe(true);

    // 既に既知なので no-op（履歴も重複記録しない）
    const duplicate = await useKnownStore
      .getState()
      .markKnown({ canonicalId: "wd:Q1039404", label: "注意機構" }, { targetDb: testDb });
    expect(duplicate.updatedAt).toBe(added.updatedAt);
    expect(useHistoryStore.getState().past).toHaveLength(1);

    const removed = await useKnownStore.getState().markUnknown("wd:Q1039404", { targetDb: testDb });

    expect(removed).not.toBeNull();
    expect(removed!.deletedAt).toBe(removed!.updatedAt);
    expect(removed!.updatedAt > added.updatedAt).toBe(true);
    expect(useKnownStore.getState().isKnown("wd:Q1039404")).toBe(false);
    expect(useKnownStore.getState().activeConcepts).toHaveLength(0);

    // 既に tombstone なので no-op
    expect(
      await useKnownStore.getState().markUnknown("wd:Q1039404", { targetDb: testDb }),
    ).toBeNull();
    expect(useHistoryStore.getState().past).toHaveLength(2);

    // toggleKnown で再登録するとさらに新しい updatedAt が発行される
    const toggledOn = await useKnownStore
      .getState()
      .toggleKnown({ canonicalId: "wd:Q1039404", label: "注意機構" }, { targetDb: testDb });
    expect(toggledOn).toBe(true);
    const restored = await testDb.knownConcepts.get("wd:Q1039404");
    expect(restored?.deletedAt).toBeNull();
    expect(restored!.updatedAt > removed!.updatedAt).toBe(true);
  });

  it("昇格済みレコードの aliases 逆引きで旧 ID を透過判定・未学習化できる", async () => {
    const promoted = KnownConceptSchema.parse({
      canonicalId: "wd:Q1039404",
      label: "注意機構",
      aliases: ["wiki:ja:注意機構", "Attention"],
      status: "known",
      updatedAt: "2026-12-30T01:00:00.000Z",
      deletedAt: null,
    });
    await testDb.knownConcepts.put(promoted);

    await useKnownStore.getState().hydrate(testDb);

    expect(useKnownStore.getState().isKnown("wd:Q1039404")).toBe(true);
    expect(useKnownStore.getState().isKnown("wiki:ja:注意機構")).toBe(true);
    expect(useKnownStore.getState().knownIds.has("wiki:ja:注意機構")).toBe(true);

    // 旧 ID で toggleKnown しても昇格先レコードが tombstone 化される
    const nextState = await useKnownStore
      .getState()
      .toggleKnown({ canonicalId: "wiki:ja:注意機構", label: "注意機構" }, { targetDb: testDb });

    expect(nextState).toBe(false);
    expect(useKnownStore.getState().isKnown("wd:Q1039404")).toBe(false);
    expect(useKnownStore.getState().isKnown("wiki:ja:注意機構")).toBe(false);
    expect((await testDb.knownConcepts.get("wd:Q1039404"))?.deletedAt).not.toBeNull();
  });

  it("promoteCanonicalId で旧 ID を aliases に保持したまま昇格し旧レコードを tombstone 化する", async () => {
    await useKnownStore
      .getState()
      .markKnown(
        { canonicalId: "custom:attention", label: "Attention", aliases: ["注意"] },
        { targetDb: testDb },
      );

    const promoted = await useKnownStore
      .getState()
      .promoteCanonicalId("custom:attention", "wd:Q1039404", "注意機構", {
        targetDb: testDb,
      });

    expect(promoted?.canonicalId).toBe("wd:Q1039404");
    expect(promoted?.aliases).toEqual(expect.arrayContaining(["custom:attention", "注意"]));
    expect(useKnownStore.getState().isKnown("wd:Q1039404")).toBe(true);
    expect(useKnownStore.getState().isKnown("custom:attention")).toBe(true);

    const oldRow = await testDb.knownConcepts.get("custom:attention");
    expect(oldRow?.deletedAt).not.toBeNull();
  });

  it("昇格後に旧 ID で markUnknown → markKnown しても旧レコードは復活せず昇格先が再アクティブ化される", async () => {
    await useKnownStore
      .getState()
      .markKnown({ canonicalId: "custom:attention", label: "Attention" }, { targetDb: testDb });

    await useKnownStore
      .getState()
      .promoteCanonicalId("custom:attention", "wd:Q1039404", "注意機構", {
        targetDb: testDb,
      });

    const oldAfterPromote = await testDb.knownConcepts.get("custom:attention");
    expect(oldAfterPromote?.deletedAt).not.toBeNull();

    // 旧 ID で未学習化すると昇格先が tombstone 化される
    await useKnownStore.getState().markUnknown("custom:attention", { targetDb: testDb });
    expect((await testDb.knownConcepts.get("wd:Q1039404"))?.deletedAt).not.toBeNull();
    expect(useKnownStore.getState().isKnown("wd:Q1039404")).toBe(false);
    expect(useKnownStore.getState().isKnown("custom:attention")).toBe(false);

    // 旧 ID で再既知化しても廃止済み旧レコードは tombstone のままで、昇格先のみ復活する
    const reactivated = await useKnownStore
      .getState()
      .markKnown({ canonicalId: "custom:attention", label: "Attention" }, { targetDb: testDb });

    expect(reactivated.canonicalId).toBe("wd:Q1039404");
    expect(reactivated.deletedAt).toBeNull();
    expect(useKnownStore.getState().activeConcepts.map((c) => c.canonicalId)).toEqual([
      "wd:Q1039404",
    ]);
    expect(useKnownStore.getState().isKnown("wd:Q1039404")).toBe(true);
    expect(useKnownStore.getState().isKnown("custom:attention")).toBe(true);
    expect((await testDb.knownConcepts.get("custom:attention"))?.deletedAt).toBe(
      oldAfterPromote?.deletedAt,
    );
  });
});
