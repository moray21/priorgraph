import { afterEach, describe, expect, it } from "vitest";
import {
  ApiCacheEntrySchema,
  KnownConceptSchema,
  PriorGraphSchema,
  SCHEMA_VERSION,
  type ApiCacheEntry,
  type KnownConcept,
  type PriorGraph,
} from "../domain/schema";
import {
  DB_NAME,
  DEFAULT_API_CACHE_TTL_MS,
  PriorGraphDB,
  SYNC_STATE_SINGLETON_KEY,
  createDefaultSyncState,
  db,
  listActiveGraphs,
  purgeExpiredApiCache,
} from "./db";

function createTestDb(): PriorGraphDB {
  return new PriorGraphDB(`priorgraph_db_test_${crypto.randomUUID()}`);
}

const SAMPLE_GRAPH_ID_1 = "550e8400-e29b-41d4-a716-446655440001";
const SAMPLE_GRAPH_ID_2 = "550e8400-e29b-41d4-a716-446655440002";
const SAMPLE_GRAPH_ID_3 = "550e8400-e29b-41d4-a716-446655440003";

function makeGraph(overrides: Partial<PriorGraph> = {}): PriorGraph {
  return PriorGraphSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    id: SAMPLE_GRAPH_ID_1,
    title: "Transformer 入門",
    mode: "concept",
    sourceMeta: { inputType: "keyword", rawInput: "Transformer" },
    targetNodeId: "wd:Q1039404",
    nodes: [
      {
        id: "wd:Q1039404",
        label: "Transformer",
        summary: "注意機構に基づくモデル",
        whyNeeded: "到達目標",
        expanded: true,
        isTarget: true,
      },
    ],
    edges: [],
    pinned: false,
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T01:00:00.000Z",
    ...overrides,
  });
}

describe("PriorGraphDB", () => {
  const testDbs: PriorGraphDB[] = [];

  function trackDb(): PriorGraphDB {
    const testDb = createTestDb();
    testDbs.push(testDb);
    return testDb;
  }

  afterEach(async () => {
    for (const testDb of testDbs.splice(0)) {
      await testDb.delete();
    }
    await db.apiCache.clear();
  });

  it("デフォルト DB 名が priorgraph_db であり4テーブルを持つ", () => {
    expect(DB_NAME).toBe("priorgraph_db");
    expect(db.name).toBe("priorgraph_db");
    expect(DEFAULT_API_CACHE_TTL_MS).toBe(14 * 24 * 60 * 60 * 1000);
    expect(db.tables.map((table) => table.name).sort()).toEqual([
      "apiCache",
      "graphs",
      "knownConcepts",
      "syncState",
    ]);
  });

  it("knownConcepts の CRUD と status/updatedAt クエリが動作する", async () => {
    const testDb = trackDb();
    const concept: KnownConcept = KnownConceptSchema.parse({
      canonicalId: "wd:Q1039404",
      label: "注意機構",
      aliases: ["Attention"],
      status: "known",
      updatedAt: "2026-12-29T01:00:00.000Z",
    });

    await testDb.knownConcepts.put(concept);
    const fetched = await testDb.knownConcepts.get("wd:Q1039404");
    expect(fetched).toEqual(concept);
    expect(KnownConceptSchema.safeParse(fetched).success).toBe(true);

    const updated = KnownConceptSchema.parse({
      ...concept,
      aliases: ["Attention", "Self-Attention"],
      updatedAt: "2026-12-29T02:00:00.000Z",
      deletedAt: "2026-12-29T02:00:00.000Z",
    });
    await testDb.knownConcepts.put(updated);

    const byStatus = await testDb.knownConcepts.where("status").equals("known").toArray();
    expect(byStatus).toEqual([updated]);

    const second: KnownConcept = KnownConceptSchema.parse({
      canonicalId: "custom:線形代数",
      label: "線形代数",
      aliases: [],
      status: "known",
      updatedAt: "2026-12-29T00:30:00.000Z",
    });
    await testDb.knownConcepts.put(second);

    const ordered = await testDb.knownConcepts.orderBy("updatedAt").toArray();
    expect(ordered.map((item) => item.canonicalId)).toEqual(["custom:線形代数", "wd:Q1039404"]);

    await testDb.knownConcepts.delete("wd:Q1039404");
    expect(await testDb.knownConcepts.get("wd:Q1039404")).toBeUndefined();
  });

  it("graphs の CRUD・mode 検索・論理削除除外一覧が動作する", async () => {
    const testDb = trackDb();
    const older = makeGraph({
      id: SAMPLE_GRAPH_ID_1,
      title: "古いマップ",
      mode: "concept",
      updatedAt: "2026-12-29T01:00:00.000Z",
    });
    const newer = makeGraph({
      id: SAMPLE_GRAPH_ID_2,
      title: "新しい論文マップ",
      mode: "paper",
      sourceMeta: { inputType: "doi", doi: "10.1000/test" },
      pinned: true,
      updatedAt: "2026-12-29T03:00:00.000Z",
    });
    const deleted = makeGraph({
      id: SAMPLE_GRAPH_ID_3,
      title: "削除済みマップ",
      mode: "paper",
      updatedAt: "2026-12-29T04:00:00.000Z",
      deletedAt: "2026-12-29T04:00:00.000Z",
    });

    await testDb.graphs.bulkPut([older, newer, deleted]);

    const read = await testDb.graphs.get(SAMPLE_GRAPH_ID_2);
    expect(PriorGraphSchema.safeParse(read).success).toBe(true);
    expect(read?.pinned).toBe(true);

    const paperGraphs = await testDb.graphs.where("mode").equals("paper").toArray();
    expect(paperGraphs.map((g) => g.id).sort()).toEqual([SAMPLE_GRAPH_ID_2, SAMPLE_GRAPH_ID_3]);

    const active = await listActiveGraphs(testDb);
    expect(active.map((g) => g.id)).toEqual([SAMPLE_GRAPH_ID_2, SAMPLE_GRAPH_ID_1]);

    await testDb.graphs.update(SAMPLE_GRAPH_ID_1, { pinned: true });
    expect((await testDb.graphs.get(SAMPLE_GRAPH_ID_1))?.pinned).toBe(true);

    await testDb.graphs.delete(SAMPLE_GRAPH_ID_1);
    expect(await testDb.graphs.get(SAMPLE_GRAPH_ID_1)).toBeUndefined();
  });

  it("graphs テーブルは boolean の pinned をインデックスに含めず filter で絞り込める", async () => {
    const testDb = trackDb();
    expect(testDb.graphs.schema.indexes.map((index) => index.name).sort()).toEqual([
      "mode",
      "updatedAt",
    ]);

    const unpinned = makeGraph({
      id: SAMPLE_GRAPH_ID_1,
      pinned: false,
      updatedAt: "2026-12-29T12:00:00.000Z",
    });
    const pinned = makeGraph({
      id: SAMPLE_GRAPH_ID_2,
      pinned: true,
      updatedAt: "2026-12-29T12:00:00.500Z",
    });
    await testDb.graphs.bulkPut([unpinned, pinned]);

    const pinnedGraphs = await testDb.graphs.filter((graph) => graph.pinned).toArray();
    expect(pinnedGraphs.map((graph) => graph.id)).toEqual([SAMPLE_GRAPH_ID_2]);

    const active = await listActiveGraphs(testDb);
    expect(active.map((graph) => graph.id)).toEqual([SAMPLE_GRAPH_ID_2, SAMPLE_GRAPH_ID_1]);
  });

  it("apiCache の CRUD と期限切れエントリのみ削除する purgeExpiredApiCache が動作する", async () => {
    const testDb = trackDb();
    const now = new Date("2026-12-29T12:00:00.000Z");

    const expired: ApiCacheEntry = ApiCacheEntrySchema.parse({
      key: "wikipedia:en:expired",
      provider: "wikipedia",
      payload: { title: "expired" },
      fetchedAt: "2026-12-10T12:00:00.000Z",
      expiresAt: "2026-12-29T11:59:59.999Z",
    });
    const boundary: ApiCacheEntry = ApiCacheEntrySchema.parse({
      key: "wikipedia:en:boundary",
      provider: "wikipedia",
      payload: { title: "boundary" },
      fetchedAt: "2026-12-15T12:00:00.000Z",
      expiresAt: "2026-12-29T12:00:00.000Z",
    });
    const valid: ApiCacheEntry = ApiCacheEntrySchema.parse({
      key: "openalex:W1",
      provider: "openalex",
      payload: { id: "W1" },
      fetchedAt: "2026-12-29T12:00:00.000Z",
      expiresAt: "2027-01-12T12:00:00.000Z",
    });

    await testDb.apiCache.bulkPut([expired, boundary, valid]);
    expect(ApiCacheEntrySchema.safeParse(await testDb.apiCache.get("openalex:W1")).success).toBe(
      true,
    );

    const deletedCount = await purgeExpiredApiCache(testDb, now);
    expect(deletedCount).toBe(1);
    expect(await testDb.apiCache.get("wikipedia:en:expired")).toBeUndefined();
    expect(await testDb.apiCache.get("wikipedia:en:boundary")).toEqual(boundary);
    expect(await testDb.apiCache.get("openalex:W1")).toEqual(valid);

    await testDb.apiCache.delete("openalex:W1");
    expect(await testDb.apiCache.get("openalex:W1")).toBeUndefined();
  });

  it("同一秒内のミリ秒差でも purgeExpiredApiCache が期限切れのみを削除する", async () => {
    const testDb = trackDb();
    const now = new Date("2026-12-29T12:00:00.500Z");

    const expiredAtSecond = ApiCacheEntrySchema.parse({
      key: "wikipedia:en:expired-ms",
      provider: "wikipedia",
      payload: { ok: true },
      fetchedAt: "2026-12-15T12:00:00.000Z",
      expiresAt: "2026-12-29T12:00:00.000Z",
    });
    const activeAtNow = ApiCacheEntrySchema.parse({
      key: "wikipedia:en:active-ms",
      provider: "wikipedia",
      payload: { ok: true },
      fetchedAt: "2026-12-15T12:00:00.500Z",
      expiresAt: "2026-12-29T12:00:00.500Z",
    });

    await testDb.apiCache.bulkPut([expiredAtSecond, activeAtNow]);

    const deletedCount = await purgeExpiredApiCache(testDb, now);
    expect(deletedCount).toBe(1);
    expect(await testDb.apiCache.get("wikipedia:en:expired-ms")).toBeUndefined();
    expect(await testDb.apiCache.get("wikipedia:en:active-ms")).toEqual(activeAtNow);
  });

  it("引数なしの purgeExpiredApiCache がデフォルト db に対して動作する", async () => {
    const expired: ApiCacheEntry = ApiCacheEntrySchema.parse({
      key: "wikipedia:ja:old",
      provider: "wikipedia",
      payload: null,
      fetchedAt: "2020-01-01T00:00:00.000Z",
      expiresAt: "2020-01-15T00:00:00.000Z",
    });
    await db.apiCache.put(expired);

    const deletedCount = await purgeExpiredApiCache();
    expect(deletedCount).toBe(1);
    expect(await db.apiCache.get("wikipedia:ja:old")).toBeUndefined();
  });

  it("syncState の singleton レコードの保存・更新・削除が動作する", async () => {
    const testDb = trackDb();
    const initial = createDefaultSyncState();
    expect(initial.key).toBe(SYNC_STATE_SINGLETON_KEY);

    await testDb.syncState.put(initial);
    expect(await testDb.syncState.get(SYNC_STATE_SINGLETON_KEY)).toEqual(initial);

    await testDb.syncState.update(SYNC_STATE_SINGLETON_KEY, {
      dirtyKnown: true,
      dirtyGraphIds: [SAMPLE_GRAPH_ID_1],
      graphFileMap: { [SAMPLE_GRAPH_ID_1]: "drive-file-1" },
      remoteModifiedTimeMap: { [SAMPLE_GRAPH_ID_1]: "2026-12-29T05:00:00.000Z" },
    });

    const updated = await testDb.syncState.get(SYNC_STATE_SINGLETON_KEY);
    expect(updated).toEqual({
      ...initial,
      dirtyKnown: true,
      dirtyGraphIds: [SAMPLE_GRAPH_ID_1],
      graphFileMap: { [SAMPLE_GRAPH_ID_1]: "drive-file-1" },
      remoteModifiedTimeMap: { [SAMPLE_GRAPH_ID_1]: "2026-12-29T05:00:00.000Z" },
    });

    await testDb.syncState.delete(SYNC_STATE_SINGLETON_KEY);
    expect(await testDb.syncState.get(SYNC_STATE_SINGLETON_KEY)).toBeUndefined();
  });
});
