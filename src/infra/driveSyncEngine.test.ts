// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCHEMA_VERSION, type KnownConcept, type PriorGraph } from "../domain/schema";
import { TOMBSTONE_RETENTION_MS } from "../domain/syncMerge";
import { PriorGraphDB, SYNC_STATE_SINGLETON_KEY } from "../store/db";
import { useGraphStore } from "../store/graphStore";
import { useKnownStore } from "../store/knownStore";
import { useSyncStore } from "../store/syncStore";
import type { LayoutClientLike } from "../workers/layoutClient";
import { AUTO_SYNC_DEBOUNCE_MS, createDriveSyncEngine } from "./driveSyncEngine";
import type { GoogleAuthClient } from "./googleAuth";
import { DriveApiError, type DriveFileMeta, type GoogleDriveClient } from "./googleDriveClient";

function createTestDb(): PriorGraphDB {
  return new PriorGraphDB(`priorgraph_sync_test_${crypto.randomUUID()}`);
}

function createNoopLayoutClient(): LayoutClientLike {
  let id = 0;
  return {
    async requestLayout() {
      id += 1;
      return { requestId: id, nodes: {}, edges: {}, width: 0, height: 0 };
    },
    cancelPending() {
      id += 1;
    },
    dispose() {
      id += 1;
    },
    getLatestRequestId() {
      return id;
    },
  };
}

function makeGraph(id: string, overrides: Partial<PriorGraph> = {}): PriorGraph {
  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    title: `Graph ${id}`,
    mode: "concept",
    sourceMeta: { inputType: "keyword", rawInput: "線形代数" },
    targetNodeId: "wd:Q82571",
    nodes: [
      {
        id: "wd:Q82571",
        label: "線形代数",
        summary: "基礎",
        whyNeeded: "必要",
        expanded: false,
        isTarget: true,
      },
    ],
    edges: [],
    pinned: false,
    createdAt: "2026-12-30T09:00:00.000Z",
    updatedAt: "2026-12-30T10:00:00.000Z",
    deletedAt: null,
    ...overrides,
  };
}

function makeKnown(id: string, overrides: Partial<KnownConcept> = {}): KnownConcept {
  return {
    canonicalId: id,
    label: id,
    aliases: [],
    status: "known",
    updatedAt: "2026-12-30T10:00:00.000Z",
    deletedAt: null,
    ...overrides,
  };
}

/** PC・スマホ 2 端末シミュレーション用のインメモリ Google Drive モック */
function createInMemoryDrive() {
  let seq = 0;
  const files = new Map<string, { meta: DriveFileMeta; data: unknown }>();
  const downloads: string[] = [];
  const uploads: string[] = [];
  const trashed: string[] = [];
  let forceNextError: Error | null = null;

  const nextId = (prefix: string) => {
    seq += 1;
    return `${prefix}-${seq}`;
  };
  const nextModifiedTime = () => {
    seq += 1;
    return `2026-12-31T00:00:${String(seq).padStart(2, "0")}.000Z`;
  };

  const checkError = () => {
    if (forceNextError) {
      const err = forceNextError;
      forceNextError = null;
      throw err;
    }
  };

  const client: GoogleDriveClient = {
    async getFileMetadata(fileId) {
      checkError();
      const entry = files.get(fileId);
      if (!entry) {
        throw new DriveApiError("not_found", 404, "not found");
      }
      return entry.meta;
    },
    async findOrCreateRootFolder(cachedId) {
      checkError();
      if (cachedId && files.has(cachedId) && !files.get(cachedId)?.meta.trashed) {
        return files.get(cachedId)!.meta;
      }
      for (const entry of files.values()) {
        if (entry.meta.appProperties?.priorgraphKind === "root_folder" && !entry.meta.trashed) {
          return entry.meta;
        }
      }
      const id = nextId("root");
      const meta: DriveFileMeta = {
        id,
        name: "priorgraph",
        createdTime: nextModifiedTime(),
        modifiedTime: nextModifiedTime(),
        appProperties: { priorgraphApp: "priorgraph", priorgraphKind: "root_folder" },
      };
      files.set(id, { meta, data: null });
      return meta;
    },
    async findOrCreateGraphsFolder(rootFolderId, cachedId) {
      checkError();
      if (cachedId && files.has(cachedId) && !files.get(cachedId)?.meta.trashed) {
        return files.get(cachedId)!.meta;
      }
      for (const entry of files.values()) {
        if (entry.meta.appProperties?.priorgraphKind === "graphs_folder" && !entry.meta.trashed) {
          return entry.meta;
        }
      }
      const id = nextId("graphs");
      const meta: DriveFileMeta = {
        id,
        name: "graphs",
        parents: [rootFolderId],
        createdTime: nextModifiedTime(),
        modifiedTime: nextModifiedTime(),
        appProperties: { priorgraphApp: "priorgraph", priorgraphKind: "graphs_folder" },
      };
      files.set(id, { meta, data: null });
      return meta;
    },
    async findKnownConceptsFile(rootFolderId, cachedId) {
      checkError();
      if (cachedId && files.has(cachedId) && !files.get(cachedId)?.meta.trashed) {
        return files.get(cachedId)!.meta;
      }
      for (const entry of files.values()) {
        if (
          entry.meta.appProperties?.priorgraphKind === "known_concepts" &&
          entry.meta.parents?.includes(rootFolderId) &&
          !entry.meta.trashed
        ) {
          return entry.meta;
        }
      }
      return null;
    },
    async listGraphFiles(graphsFolderId) {
      checkError();
      const map = new Map<string, DriveFileMeta>();
      for (const entry of files.values()) {
        if (
          entry.meta.appProperties?.priorgraphKind === "graph" &&
          entry.meta.parents?.includes(graphsFolderId) &&
          !entry.meta.trashed
        ) {
          const graphId = entry.meta.appProperties.priorgraphGraphId;
          if (graphId) {
            map.set(graphId, entry.meta);
          }
        }
      }
      return map;
    },
    async downloadJsonFile(fileId) {
      checkError();
      downloads.push(fileId);
      const entry = files.get(fileId);
      if (!entry) {
        throw new DriveApiError("not_found", 404, "not found");
      }
      return structuredClone(entry.data);
    },
    async createJsonFile(params) {
      checkError();
      const id = nextId(params.kind);
      uploads.push(params.name);
      const meta: DriveFileMeta = {
        id,
        name: params.name,
        parents: [params.parentId],
        createdTime: nextModifiedTime(),
        modifiedTime: nextModifiedTime(),
        appProperties: {
          priorgraphApp: "priorgraph",
          priorgraphKind: params.kind,
          ...(params.graphId ? { priorgraphGraphId: params.graphId } : {}),
        },
      };
      files.set(id, { meta, data: structuredClone(params.data) });
      return meta;
    },
    async updateJsonFile(fileId, data) {
      checkError();
      const entry = files.get(fileId);
      if (!entry) {
        throw new DriveApiError("not_found", 404, "not found");
      }
      uploads.push(entry.meta.name);
      const updatedMeta: DriveFileMeta = {
        ...entry.meta,
        modifiedTime: nextModifiedTime(),
      };
      files.set(fileId, { meta: updatedMeta, data: structuredClone(data) });
      return updatedMeta;
    },
    async trashFile(fileId) {
      checkError();
      trashed.push(fileId);
      const entry = files.get(fileId);
      if (entry) {
        files.set(fileId, { ...entry, meta: { ...entry.meta, trashed: true } });
      }
    },
  };

  return {
    client,
    files,
    downloads,
    uploads,
    trashed,
    setNextError(err: Error | null) {
      forceNextError = err;
    },
    overrideModifiedTime(fileId: string, modifiedTime: string) {
      const entry = files.get(fileId);
      if (entry) {
        files.set(fileId, { ...entry, meta: { ...entry.meta, modifiedTime } });
      }
    },
  };
}

function createMockAuth(initialToken: string | null = "valid-token"): GoogleAuthClient & {
  setToken: (t: string | null) => void;
  invalidateToken: ReturnType<typeof vi.fn>;
  requestAccessToken: ReturnType<typeof vi.fn>;
  signOut: ReturnType<typeof vi.fn>;
} {
  let token = initialToken;
  return {
    isConfigured: () => true,
    getAccessToken: () => token,
    hasValidAccessToken: () => token !== null,
    requestAccessToken: vi.fn(async () => {
      token = "reauth-token";
      return token;
    }),
    invalidateToken: vi.fn(() => {
      token = null;
    }),
    signOut: vi.fn(async () => {
      token = null;
    }),
    setToken(t: string | null) {
      token = t;
    },
  };
}

describe("driveSyncEngine", () => {
  let dbA: PriorGraphDB;
  let dbB: PriorGraphDB;

  beforeEach(() => {
    dbA = createTestDb();
    dbB = createTestDb();
    useSyncStore.getState().reset();
    useKnownStore.getState().reset();
    useGraphStore.getState().reset();
    useGraphStore.getState().setLayoutClient(createNoopLayoutClient());
  });

  afterEach(async () => {
    vi.useRealTimers();
    useSyncStore.getState().reset();
    useKnownStore.getState().reset();
    useGraphStore.getState().reset();
    await dbA.delete();
    await dbB.delete();
  });

  it("PC とスマホの 2 端末間で既知切替・マップ作成・削除を双方向 LWW 同期し、差分スキップを行う", async () => {
    const drive = createInMemoryDrive();
    const graphId1 = "11111111-1111-4111-8111-111111111111";
    const graphId2 = "22222222-2222-4222-8222-222222222222";

    await dbA.knownConcepts.put(makeKnown("wd:Q1", { label: "線形代数" }));
    await dbA.graphs.put(makeGraph(graphId1, { title: "PC作成マップ" }));
    await dbA.syncState.put({
      key: SYNC_STATE_SINGLETON_KEY,
      lastSyncAt: null,
      driveFolderId: null,
      graphsFolderId: null,
      knownFileId: null,
      knownRemoteModifiedTime: null,
      graphFileMap: {},
      remoteModifiedTimeMap: {},
      dirtyKnown: true,
      dirtyGraphIds: [graphId1],
    });

    const engineA = createDriveSyncEngine({
      targetDb: dbA,
      authClient: createMockAuth(),
      driveClient: drive.client,
    });
    await engineA.syncNow({ interactive: true });
    expect(useSyncStore.getState().status).toBe("synced");
    expect(useSyncStore.getState().dirtyKnown).toBe(false);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual([]);

    // 端末 B（スマホ）の初期化と初回同期で PC 側データを受信
    useSyncStore.getState().reset();
    await dbB.knownConcepts.put(makeKnown("wd:Q2", { label: "確率論" }));
    await dbB.graphs.put(makeGraph(graphId2, { title: "スマホ作成マップ" }));
    await dbB.syncState.put({
      key: SYNC_STATE_SINGLETON_KEY,
      lastSyncAt: null,
      driveFolderId: null,
      graphsFolderId: null,
      knownFileId: null,
      knownRemoteModifiedTime: null,
      graphFileMap: {},
      remoteModifiedTimeMap: {},
      dirtyKnown: true,
      dirtyGraphIds: [graphId2],
    });

    const engineB = createDriveSyncEngine({
      targetDb: dbB,
      authClient: createMockAuth(),
      driveClient: drive.client,
    });
    await engineB.syncNow({ interactive: true });

    expect((await dbB.knownConcepts.get("wd:Q1"))?.label).toBe("線形代数");
    expect((await dbB.graphs.get(graphId1))?.title).toBe("PC作成マップ");

    // 端末 A で再同期するとスマホ側追加分を取得し、未変更グラフは再ダウンロードしない
    useSyncStore.getState().reset();
    await useSyncStore.getState().hydrate(dbA);
    drive.downloads.length = 0;
    await engineA.syncNow({ interactive: true });
    expect((await dbA.knownConcepts.get("wd:Q2"))?.label).toBe("確率論");
    expect((await dbA.graphs.get(graphId2))?.title).toBe("スマホ作成マップ");
    const graph1MetaId = (await dbA.syncState.get(SYNC_STATE_SINGLETON_KEY))?.graphFileMap[
      graphId1
    ];
    expect(drive.downloads).not.toContain(graph1MetaId);

    // 端末 B が graphId1 を削除（tombstone）し、見かけ上古い modifiedTime でも文字列不一致で A が受信
    const deletedGraph1 = makeGraph(graphId1, {
      title: "PC作成マップ",
      updatedAt: "2026-12-30T15:00:00.000Z",
      deletedAt: "2026-12-30T15:00:00.000Z",
    });
    await dbB.graphs.put(deletedGraph1);
    await dbB.syncState.update(SYNC_STATE_SINGLETON_KEY, { dirtyGraphIds: [graphId1] });
    useSyncStore.getState().reset();
    await useSyncStore.getState().hydrate(dbB);
    await engineB.syncNow({ interactive: true });

    // 時計ズレを模擬し、modifiedTime を以前より古い文字列へ変更
    drive.overrideModifiedTime(graph1MetaId!, "2025-01-01T00:00:00.000Z");
    useSyncStore.getState().reset();
    await useSyncStore.getState().hydrate(dbA);
    await engineA.syncNow({ interactive: true });
    expect((await dbA.graphs.get(graphId1))?.deletedAt).toBe("2026-12-30T15:00:00.000Z");
  });

  it("90日経過した tombstone を known / graphs 双方から GC し、Drive 側マップもゴミ箱へ移す", async () => {
    const drive = createInMemoryDrive();
    const nowMs = Date.parse("2027-01-01T00:00:00.000Z");
    const expiredIso = new Date(nowMs - TOMBSTONE_RETENTION_MS - 1000).toISOString();
    const graphId = "33333333-3333-4333-8333-333333333333";

    const engine = createDriveSyncEngine({
      targetDb: dbA,
      authClient: createMockAuth(),
      driveClient: drive.client,
      now: () => nowMs,
    });

    // 先に Drive 上へ期限切れ tombstone を含むマップ・既知辞書を作成
    const root = await drive.client.findOrCreateRootFolder();
    const graphsFolder = await drive.client.findOrCreateGraphsFolder(root.id);
    const oldGraph = makeGraph(graphId, { updatedAt: expiredIso, deletedAt: expiredIso });
    const graphFile = await drive.client.createJsonFile({
      parentId: graphsFolder.id,
      name: `${graphId}.json`,
      kind: "graph",
      graphId,
      data: oldGraph,
    });

    await dbA.knownConcepts.put(
      makeKnown("wd:Q9", { updatedAt: expiredIso, deletedAt: expiredIso }),
    );
    await dbA.graphs.put(oldGraph);
    await dbA.syncState.put({
      key: SYNC_STATE_SINGLETON_KEY,
      lastSyncAt: null,
      driveFolderId: root.id,
      graphsFolderId: graphsFolder.id,
      knownFileId: null,
      knownRemoteModifiedTime: null,
      graphFileMap: { [graphId]: graphFile.id },
      remoteModifiedTimeMap: { [graphId]: graphFile.modifiedTime ?? "" },
      dirtyKnown: true,
      dirtyGraphIds: [graphId],
    });

    await useSyncStore.getState().hydrate(dbA);
    await engine.syncNow({ interactive: true });

    expect(await dbA.knownConcepts.get("wd:Q9")).toBeUndefined();
    expect(await dbA.graphs.get(graphId)).toBeUndefined();
    expect(drive.trashed).toContain(graphFile.id);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual([]);
    expect(useSyncStore.getState().dirtyKnown).toBe(false);
  });

  it("401 失効時は auth_required へ遷移してトークンを破棄し、dirty フラグを保持する", async () => {
    const drive = createInMemoryDrive();
    const auth = createMockAuth("expired-token");
    await dbA.syncState.put({
      key: SYNC_STATE_SINGLETON_KEY,
      lastSyncAt: "2026-12-30T00:00:00.000Z",
      driveFolderId: "root-1",
      graphsFolderId: null,
      knownFileId: null,
      knownRemoteModifiedTime: null,
      graphFileMap: {},
      remoteModifiedTimeMap: {},
      dirtyKnown: true,
      dirtyGraphIds: ["g-1"],
    });
    await useSyncStore.getState().hydrate(dbA);

    drive.setNextError(new DriveApiError("auth_required", 401, "Invalid Credentials"));
    const engine = createDriveSyncEngine({
      targetDb: dbA,
      authClient: auth,
      driveClient: drive.client,
    });

    await engine.syncNow({ interactive: false });
    expect(auth.invalidateToken).toHaveBeenCalledTimes(1);
    expect(useSyncStore.getState().status).toBe("auth_required");
    expect(useSyncStore.getState().dirtyKnown).toBe(true);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual(["g-1"]);
  });

  it("オフライン中は送信を保留して offline 表示にし、復帰時およびデバウンス後に自動同期する", async () => {
    let online = false;
    const drive = createInMemoryDrive();
    const auth = createMockAuth("valid-token");

    const engine = createDriveSyncEngine({
      targetDb: dbA,
      authClient: auth,
      driveClient: drive.client,
      debounceMs: 60,
      isOnline: () => online,
    });
    engine.start();

    try {
      useSyncStore.getState().setSignedIn(true);
      await useSyncStore.getState().markKnownDirty(dbA);
      expect(useSyncStore.getState().status).toBe("offline");
      expect(drive.uploads).toHaveLength(0);

      // オンライン復帰で蓄積済み dirty が即時同期される
      online = true;
      window.dispatchEvent(new Event("online"));
      await vi.waitFor(() => {
        expect(useSyncStore.getState().status).toBe("synced");
      });
      expect(useSyncStore.getState().dirtyKnown).toBe(false);

      // 新しい編集からデバウンス時間経過後に自動同期が起動する
      drive.uploads.length = 0;
      await useSyncStore.getState().markKnownDirty(dbA);
      expect(drive.uploads).toHaveLength(0);

      await vi.waitFor(
        () => {
          expect(useSyncStore.getState().status).toBe("synced");
          expect(drive.uploads.length).toBeGreaterThanOrEqual(1);
        },
        { timeout: 2000 },
      );

      // デバウンス定数が仕様通り 3 秒であることを確認
      expect(AUTO_SYNC_DEBOUNCE_MS).toBe(3000);
    } finally {
      engine.dispose();
    }
  });

  it("別マップのリモート更新反映時は閲覧中アクティブマップと Undo 履歴を維持する", async () => {
    const drive = createInMemoryDrive();
    const activeId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const otherId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    const activeGraph = makeGraph(activeId, { title: "編集中マップ" });
    await dbA.graphs.put(activeGraph);
    await useGraphStore.getState().hydrate(dbA);
    await useGraphStore.getState().updateNode("wd:Q82571", { summary: "ローカル編集済み" }, dbA);
    expect(useGraphStore.temporal.getState().pastStates.length).toBeGreaterThan(0);

    const root = await drive.client.findOrCreateRootFolder();
    const graphsFolder = await drive.client.findOrCreateGraphsFolder(root.id);
    await drive.client.createJsonFile({
      parentId: graphsFolder.id,
      name: `${otherId}.json`,
      kind: "graph",
      graphId: otherId,
      data: makeGraph(otherId, { title: "他端末追加マップ" }),
    });

    const engine = createDriveSyncEngine({
      targetDb: dbA,
      authClient: createMockAuth(),
      driveClient: drive.client,
    });
    await engine.syncNow({ interactive: true });

    expect(useGraphStore.getState().activeGraphId).toBe(activeId);
    expect(useGraphStore.getState().graphs.some((g) => g.id === otherId)).toBe(true);
    expect(useGraphStore.temporal.getState().pastStates.length).toBeGreaterThan(0);
  });

  it("remote 勝利時に dirtyGraphIds がクリアされ、download 中のローカル編集も上書きせずマージされる", async () => {
    const drive = createInMemoryDrive();
    const gRemoteWinId = "44444444-4444-4444-8444-444444444444";
    const gRaceId = "55555555-5555-4555-8555-555555555555";

    const root = await drive.client.findOrCreateRootFolder();
    const graphsFolder = await drive.client.findOrCreateGraphsFolder(root.id);
    const remoteWinFile = await drive.client.createJsonFile({
      parentId: graphsFolder.id,
      name: `${gRemoteWinId}.json`,
      kind: "graph",
      graphId: gRemoteWinId,
      data: makeGraph(gRemoteWinId, {
        title: "リモート最新",
        updatedAt: "2026-12-30T12:00:00.000Z",
      }),
    });
    const raceFile = await drive.client.createJsonFile({
      parentId: graphsFolder.id,
      name: `${gRaceId}.json`,
      kind: "graph",
      graphId: gRaceId,
      data: makeGraph(gRaceId, {
        title: "リモート中間",
        updatedAt: "2026-12-30T11:00:00.000Z",
      }),
    });

    await dbA.graphs.bulkPut([
      makeGraph(gRemoteWinId, {
        title: "ローカル旧版",
        updatedAt: "2026-12-30T10:00:00.000Z",
      }),
      makeGraph(gRaceId, {
        title: "ローカル初期",
        updatedAt: "2026-12-30T10:00:00.000Z",
      }),
    ]);
    await dbA.syncState.put({
      key: SYNC_STATE_SINGLETON_KEY,
      lastSyncAt: "2026-12-30T09:00:00.000Z",
      driveFolderId: root.id,
      graphsFolderId: graphsFolder.id,
      knownFileId: null,
      knownRemoteModifiedTime: null,
      graphFileMap: { [gRemoteWinId]: remoteWinFile.id, [gRaceId]: raceFile.id },
      remoteModifiedTimeMap: { [gRemoteWinId]: "old-1", [gRaceId]: "old-2" },
      dirtyKnown: false,
      dirtyGraphIds: [gRemoteWinId, gRaceId],
    });
    await useSyncStore.getState().hydrate(dbA);

    // gRaceId のダウンロード中にローカルでさらに新しい編集を書き込む
    const originalDownload = drive.client.downloadJsonFile.bind(drive.client);
    drive.client.downloadJsonFile = async (fileId: string) => {
      const result = await originalDownload(fileId);
      if (fileId === raceFile.id) {
        await dbA.graphs.put(
          makeGraph(gRaceId, {
            title: "ダウンロード中ローカル最新",
            updatedAt: "2026-12-30T15:00:00.000Z",
          }),
        );
      }
      return result;
    };

    const engine = createDriveSyncEngine({
      targetDb: dbA,
      authClient: createMockAuth(),
      driveClient: drive.client,
    });
    await engine.syncNow({ interactive: true });

    // remote 勝利した gRemoteWinId は dirtyGraphIds から確実にクリアされる
    expect(useSyncStore.getState().dirtyGraphIds).not.toContain(gRemoteWinId);
    expect((await dbA.graphs.get(gRemoteWinId))?.title).toBe("リモート最新");

    // ダウンロード中に編集された gRaceId は巻き戻らず Drive へも反映される
    expect((await dbA.graphs.get(gRaceId))?.title).toBe("ダウンロード中ローカル最新");
    expect((drive.files.get(raceFile.id)?.data as PriorGraph | undefined)?.title).toBe(
      "ダウンロード中ローカル最新",
    );
  });

  it("known 更新と閲覧中以外の別マップ更新が同時発生しても閲覧中マップの studyPlan が再計算される", async () => {
    const drive = createInMemoryDrive();
    const activeId = "66666666-6666-4666-8666-666666666666";
    const otherId = "77777777-7777-4777-8777-777777777777";

    const activeGraph = makeGraph(activeId, {
      title: "閲覧中",
      targetNodeId: "wd:Q82571",
      nodes: [
        {
          id: "wd:Q82571",
          label: "目標概念",
          summary: "目標",
          whyNeeded: "目標",
          expanded: false,
          isTarget: true,
        },
        {
          id: "wd:Q100",
          label: "前提概念",
          summary: "前提",
          whyNeeded: "必要",
          expanded: false,
          isTarget: false,
        },
      ],
      edges: [
        {
          id: "wd:Q100->wd:Q82571",
          source: "wd:Q100",
          target: "wd:Q82571",
          weight: 0.8,
          evidence: "refd",
        },
      ],
    });
    await dbA.graphs.put(activeGraph);
    await useKnownStore.getState().hydrate(dbA);
    await useGraphStore.getState().hydrate(dbA);
    expect(useGraphStore.getState().studyPlan?.nodeStatuses.get("wd:Q100")).toBe("unlearned");

    const root = await drive.client.findOrCreateRootFolder();
    const graphsFolder = await drive.client.findOrCreateGraphsFolder(root.id);
    await drive.client.createJsonFile({
      parentId: root.id,
      name: "known_concepts.json",
      kind: "known_concepts",
      data: {
        schemaVersion: SCHEMA_VERSION,
        updatedAt: "2026-12-30T12:00:00.000Z",
        items: {
          "wd:Q100": makeKnown("wd:Q100", { label: "前提概念" }),
        },
      },
    });
    await drive.client.createJsonFile({
      parentId: graphsFolder.id,
      name: `${otherId}.json`,
      kind: "graph",
      graphId: otherId,
      data: makeGraph(otherId, { title: "別マップ更新" }),
    });

    const engine = createDriveSyncEngine({
      targetDb: dbA,
      authClient: createMockAuth(),
      driveClient: drive.client,
    });
    await engine.syncNow({ interactive: true });

    expect(useGraphStore.getState().activeGraphId).toBe(activeId);
    expect(useGraphStore.getState().graphs.some((g) => g.id === otherId)).toBe(true);
    expect(useGraphStore.getState().studyPlan?.nodeStatuses.get("wd:Q100")).toBe("known");
  });

  it("明示的な連携解除後は syncState の連携メタデータがリセットされ、再起動時も auth_required にならない", async () => {
    const drive = createInMemoryDrive();
    const graphId = "88888888-8888-4888-8888-888888888888";
    await dbA.graphs.put(makeGraph(graphId, { title: "ローカル保持マップ" }));
    await dbA.knownConcepts.put(makeKnown("wd:Q1", { label: "線形代数" }));

    const auth = createMockAuth("valid-token");
    const engine = createDriveSyncEngine({
      targetDb: dbA,
      authClient: auth,
      driveClient: drive.client,
    });
    engine.start();
    await engine.syncNow({ interactive: true });
    expect(useSyncStore.getState().lastSyncAt).not.toBeNull();

    await engine.disconnect();
    engine.dispose();

    // ローカルデータは保持し、連携メタデータはクリアされている
    expect((await dbA.graphs.get(graphId))?.title).toBe("ローカル保持マップ");
    expect((await dbA.knownConcepts.get("wd:Q1"))?.label).toBe("線形代数");
    const stored = await dbA.syncState.get(SYNC_STATE_SINGLETON_KEY);
    expect(stored?.lastSyncAt).toBeNull();
    expect(stored?.driveFolderId).toBeNull();
    expect(stored?.graphFileMap).toEqual({});
    expect(stored?.remoteModifiedTimeMap).toEqual({});

    // リロード相当の再起動でも auth_required ではなく disconnected を維持する
    useSyncStore.getState().reset();
    await useSyncStore.getState().hydrate(dbA);
    const restarted = createDriveSyncEngine({
      targetDb: dbA,
      authClient: createMockAuth(null),
      driveClient: drive.client,
    });
    restarted.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(useSyncStore.getState().status).toBe("disconnected");
    restarted.dispose();
  });
});
