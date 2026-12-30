import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SAMPLE_GRAPH_ID, SAMPLE_GRAPHS } from "../fixtures/sampleGraphs";
import type { LayoutClientLike } from "../workers/layoutClient";
import { PriorGraphDB } from "./db";
import { useGraphStore } from "./graphStore";
import { useHistoryStore } from "./historyStore";
import { hydrateStores, seedSampleGraphsIfEmpty } from "./index";
import { useKnownStore } from "./knownStore";
import { useSyncStore } from "./syncStore";

function createTestDb(): PriorGraphDB {
  return new PriorGraphDB(`priorgraph_db_seed_test_${crypto.randomUUID()}`);
}

function createImmediateLayoutClient(): LayoutClientLike {
  let latestId = 0;
  return {
    async requestLayout(input) {
      latestId += 1;
      const nodes: Record<
        string,
        { id: string; x: number; y: number; width: number; height: number }
      > = {};
      input.nodes.forEach((node, index) => {
        nodes[node.id] = { id: node.id, x: index * 280, y: 0, width: 220, height: 76 };
      });
      return {
        requestId: latestId,
        nodes,
        edges: {},
        width: input.nodes.length * 280,
        height: 76,
      };
    },
    cancelPending() {
      latestId += 1;
    },
    dispose() {
      latestId += 1;
    },
    getLatestRequestId() {
      return latestId;
    },
  };
}

describe("seedSampleGraphsIfEmpty & hydrateStores", () => {
  let testDb: PriorGraphDB;

  beforeEach(() => {
    testDb = createTestDb();
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    useGraphStore.getState().setLayoutClient(createImmediateLayoutClient());
  });

  afterEach(async () => {
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    await testDb.delete();
  });

  it("空 DB への初回シードで 2 件登録され、Transformer マップがアクティブかつ dirtyGraphIds が空になる", async () => {
    await hydrateStores(testDb, { seedSamplesIfEmpty: true });

    expect(useGraphStore.getState().graphs).toHaveLength(SAMPLE_GRAPHS.length);
    expect(useGraphStore.getState().activeGraphId).toBe(DEFAULT_SAMPLE_GRAPH_ID);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual([]);
    expect(await testDb.graphs.count()).toBe(SAMPLE_GRAPHS.length);
  });

  it("selectGraph によるマップ切替ではメモリ・IndexedDB の updatedAt および dirtyGraphIds が変化しない", async () => {
    await hydrateStores(testDb, { seedSamplesIfEmpty: true });

    const sample1 = SAMPLE_GRAPHS[0];
    const sample2 = SAMPLE_GRAPHS[1];

    await useGraphStore.getState().selectGraph(sample2.id);
    expect(useGraphStore.getState().activeGraphId).toBe(sample2.id);
    expect(useGraphStore.getState().activeGraph?.updatedAt).toBe(sample2.updatedAt);
    expect((await testDb.graphs.get(sample2.id))?.updatedAt).toBe(sample2.updatedAt);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual([]);

    await useGraphStore.getState().selectGraph(sample1.id);
    expect(useGraphStore.getState().activeGraphId).toBe(sample1.id);
    expect(useGraphStore.getState().activeGraph?.updatedAt).toBe(sample1.updatedAt);
    expect((await testDb.graphs.get(sample1.id))?.updatedAt).toBe(sample1.updatedAt);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual([]);
  });

  it("全マップを削除して tombstone のみが残っている場合は再シードしない", async () => {
    await hydrateStores(testDb, { seedSamplesIfEmpty: true });

    for (const graph of SAMPLE_GRAPHS) {
      await useGraphStore.getState().deleteGraph(graph.id, { targetDb: testDb });
    }
    expect(useGraphStore.getState().graphs).toHaveLength(0);
    expect(await testDb.graphs.count()).toBe(SAMPLE_GRAPHS.length);

    const seededAgain = await seedSampleGraphsIfEmpty(testDb);
    expect(seededAgain).toBe(false);

    await hydrateStores(testDb, { seedSamplesIfEmpty: true });
    expect(useGraphStore.getState().graphs).toHaveLength(0);
    expect(useGraphStore.getState().activeGraph).toBeNull();
  });
});
