import {
  DriveKnownConceptsFileSchema,
  PriorGraphSchema,
  type CanonicalId,
  type KnownConcept,
  type PriorGraph,
} from "../domain/schema";
import {
  buildDriveKnownConceptsFile,
  hasRemoteModifiedTimeChanged,
  isExpiredTombstone,
  mergeKnownConcepts,
  mergePriorGraphRecord,
  pruneExpiredKnownTombstones,
} from "../domain/syncMerge";
import {
  SYNC_STATE_SINGLETON_KEY,
  createDefaultSyncState,
  db,
  type PriorGraphDB,
} from "../store/db";
import { useGraphStore } from "../store/graphStore";
import { useKnownStore } from "../store/knownStore";
import { registerSyncAuthHandlers, registerSyncHandler, useSyncStore } from "../store/syncStore";
import { runWithConcurrency } from "./concurrency";
import { GoogleAuthError, createGoogleAuthClient, type GoogleAuthClient } from "./googleAuth";
import {
  DriveApiError,
  KNOWN_CONCEPTS_FILE_NAME,
  createGoogleDriveClient,
  type DriveFileMeta,
  type GoogleDriveClient,
} from "./googleDriveClient";

/** 変更検知後の自動同期デバウンス時間（ミリ秒） */
export const AUTO_SYNC_DEBOUNCE_MS = 3000;

/** グラフ個別ファイル同期の並列数上限 */
export const SYNC_GRAPH_CONCURRENCY = 3;

/** 同期実行オプション */
export interface SyncRunOptions {
  /** ユーザー操作起点で再認証ポップアップを許可するか（自動同期時は必ず false） */
  interactive?: boolean;
}

/** 同期エンジンの依存注入オプション */
export interface DriveSyncEngineOptions {
  targetDb?: PriorGraphDB;
  authClient?: GoogleAuthClient;
  driveClient?: GoogleDriveClient;
  debounceMs?: number;
  now?: () => number;
  isOnline?: () => boolean;
}

function getDefaultIsOnline(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.onLine !== "boolean") {
    return true;
  }
  return navigator.onLine;
}

function buildKnownFingerprint(items: Record<CanonicalId, KnownConcept>): Map<string, string> {
  const map = new Map<string, string>();
  for (const [id, item] of Object.entries(items)) {
    map.set(id, `${item.updatedAt}|${item.deletedAt ?? ""}|${item.aliases.join("\0")}`);
  }
  return map;
}

function hasKnownChangedSinceSnapshot(
  currentRows: readonly KnownConcept[],
  snapshot: ReadonlyMap<string, string>,
): boolean {
  if (currentRows.length !== snapshot.size) {
    return true;
  }
  for (const row of currentRows) {
    const key = `${row.updatedAt}|${row.deletedAt ?? ""}|${row.aliases.join("\0")}`;
    if (snapshot.get(row.canonicalId) !== key) {
      return true;
    }
  }
  return false;
}

function toKnownRecord(rows: readonly KnownConcept[]): Record<CanonicalId, KnownConcept> {
  const record: Record<CanonicalId, KnownConcept> = {};
  for (const row of rows) {
    const parsed = row;
    record[parsed.canonicalId] = parsed;
  }
  return record;
}

function toAuthErrorMessage(error: GoogleAuthError): string {
  return error.message;
}

/**
 * Google Identity Services と Google Drive REST API v3 を統合した
 * 双方向 LWW 差分同期エンジンを生成する。
 */
export function createDriveSyncEngine(options: DriveSyncEngineOptions = {}) {
  const targetDb = options.targetDb ?? db;
  const authClient = options.authClient ?? createGoogleAuthClient();
  const driveClient =
    options.driveClient ??
    createGoogleDriveClient({
      getAccessToken: () => authClient.getAccessToken(),
    });
  const debounceMs = options.debounceMs ?? AUTO_SYNC_DEBOUNCE_MS;
  const now = options.now ?? (() => Date.now());
  const isOnline = options.isOnline ?? getDefaultIsOnline;

  let inFlightSync: Promise<void> | null = null;
  let debounceTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let unsubscribeSyncStore: (() => void) | null = null;
  let started = false;
  let lastObservedDirtySignature = "";

  const clearDebounce = () => {
    if (debounceTimer !== null) {
      globalThis.clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const computeDirtySignature = (dirtyKnown: boolean, dirtyGraphIds: readonly string[]): string => {
    if (!dirtyKnown && dirtyGraphIds.length === 0) {
      return "";
    }
    return `${dirtyKnown ? "K" : ""}:${[...dirtyGraphIds].sort().join(",")}`;
  };

  const scheduleDebouncedSync = () => {
    clearDebounce();
    const state = useSyncStore.getState();
    if (!state.isSignedIn) {
      return;
    }
    if (!isOnline()) {
      useSyncStore.getState().setStatus("offline");
      return;
    }
    if (state.status === "auth_required") {
      return;
    }
    debounceTimer = globalThis.setTimeout(() => {
      debounceTimer = null;
      void syncNow({ interactive: false });
    }, debounceMs);
  };

  async function ensureToken(interactive: boolean): Promise<boolean> {
    if (authClient.hasValidAccessToken()) {
      return true;
    }
    if (!interactive) {
      useSyncStore
        .getState()
        .setStatus(
          "auth_required",
          "Google Drive の認証有効期限が切れました。再認証してください。",
        );
      return false;
    }

    if (!authClient.isConfigured()) {
      useSyncStore
        .getState()
        .setStatus("disconnected", "Google Client ID（VITE_GOOGLE_CLIENT_ID）が未設定です。");
      return false;
    }

    try {
      await authClient.requestAccessToken();
      useSyncStore.getState().setSignedIn(true);
      return true;
    } catch (error) {
      if (error instanceof GoogleAuthError) {
        const hadLink =
          useSyncStore.getState().lastSyncAt !== null || useSyncStore.getState().isSignedIn;
        if (error.code === "cancelled" || error.code === "access_denied") {
          useSyncStore
            .getState()
            .setStatus(hadLink ? "auth_required" : "disconnected", toAuthErrorMessage(error));
        } else {
          useSyncStore.getState().setStatus("error", toAuthErrorMessage(error));
        }
      } else {
        const message = error instanceof Error ? error.message : String(error);
        useSyncStore.getState().setStatus("error", `Google 認証に失敗しました: ${message}`);
      }
      return false;
    }
  }

  async function uploadKnownConceptsFile(params: {
    rootFolderId: string;
    existingFileId: string | null;
    data: unknown;
  }): Promise<DriveFileMeta> {
    if (params.existingFileId) {
      try {
        return await driveClient.updateJsonFile(params.existingFileId, params.data);
      } catch (error) {
        if (!(error instanceof DriveApiError && error.code === "not_found")) {
          throw error;
        }
      }
    }
    return driveClient.createJsonFile({
      parentId: params.rootFolderId,
      name: KNOWN_CONCEPTS_FILE_NAME,
      kind: "known_concepts",
      data: params.data,
    });
  }

  async function uploadGraphFile(params: {
    graphsFolderId: string;
    existingFileId: string | null;
    graph: PriorGraph;
  }): Promise<DriveFileMeta> {
    if (params.existingFileId) {
      try {
        return await driveClient.updateJsonFile(params.existingFileId, params.graph);
      } catch (error) {
        if (!(error instanceof DriveApiError && error.code === "not_found")) {
          throw error;
        }
      }
    }
    return driveClient.createJsonFile({
      parentId: params.graphsFolderId,
      name: `${params.graph.id}.json`,
      kind: "graph",
      graphId: params.graph.id,
      data: params.graph,
    });
  }

  async function runSyncCycle(): Promise<void> {
    const syncStore = useSyncStore.getState();
    syncStore.setStatus("syncing", null);

    const nowMs = now();
    const nowIso = new Date(nowMs).toISOString();
    const storedState =
      (await targetDb.syncState.get(SYNC_STATE_SINGLETON_KEY)) ?? createDefaultSyncState();

    const dirtyKnownSnapshot = storedState.dirtyKnown || syncStore.dirtyKnown;
    const dirtyGraphIdsSnapshot = Array.from(
      new Set([...storedState.dirtyGraphIds, ...syncStore.dirtyGraphIds]),
    );
    const dirtyGraphSet = new Set(dirtyGraphIdsSnapshot);

    // 1. priorgraph / graphs フォルダの検証・自動作成（appProperties + 最古 createdTime）
    const rootFolder = await driveClient.findOrCreateRootFolder(storedState.driveFolderId);
    const graphsFolder = await driveClient.findOrCreateGraphsFolder(
      rootFolder.id,
      storedState.graphsFolderId,
    );

    const nextGraphFileMap: Record<string, string> = { ...storedState.graphFileMap };
    const nextRemoteModifiedTimeMap: Record<string, string> = {
      ...storedState.remoteModifiedTimeMap,
    };
    let nextKnownFileId = storedState.knownFileId;
    let nextKnownRemoteModifiedTime = storedState.knownRemoteModifiedTime ?? null;

    await syncStore.updateSyncMetadata(
      {
        driveFolderId: rootFolder.id,
        graphsFolderId: graphsFolder.id,
      },
      targetDb,
    );

    // 2. known_concepts.json の双方向 LWW マージ + 90日 tombstone GC
    const remoteKnownMeta = await driveClient.findKnownConceptsFile(rootFolder.id, nextKnownFileId);
    const remoteKnownChanged =
      remoteKnownMeta !== null &&
      hasRemoteModifiedTimeChanged(nextKnownRemoteModifiedTime, remoteKnownMeta.modifiedTime);

    let knownKeptMap: Record<CanonicalId, KnownConcept> = {};
    let knownFingerprint = new Map<string, string>();
    let knownNeedsUpload = remoteKnownMeta === null;
    let knownChangedLocally = false;
    const knownRemoteFileId = remoteKnownMeta?.id ?? null;

    const shouldDownloadKnown =
      remoteKnownMeta !== null &&
      (remoteKnownChanged || dirtyKnownSnapshot || nextKnownRemoteModifiedTime === null);

    if (shouldDownloadKnown && remoteKnownMeta !== null) {
      const rawRemote = await driveClient.downloadJsonFile(remoteKnownMeta.id);
      const parsedRemote = DriveKnownConceptsFileSchema.safeParse(rawRemote);
      if (!parsedRemote.success) {
        throw new DriveApiError(
          "invalid_response",
          200,
          "Google Drive の known_concepts.json 形式が不正です。",
        );
      }

      // 通信中のローカル編集を上書きしないよう、download 完了後にトランザクション内で再取得・マージする
      await targetDb.transaction("rw", targetDb.knownConcepts, async () => {
        const latestLocalMap = toKnownRecord(await targetDb.knownConcepts.toArray());
        const mergeResult = mergeKnownConcepts(latestLocalMap, parsedRemote.data.items);
        const pruned = pruneExpiredKnownTombstones(mergeResult.merged, nowMs);
        const prunedIdSet = new Set(pruned.prunedIds);
        const toPut = mergeResult.upsertedLocal.filter(
          (item) => !prunedIdSet.has(item.canonicalId),
        );

        if (toPut.length > 0) {
          await targetDb.knownConcepts.bulkPut(toPut);
          knownChangedLocally = true;
        }
        if (pruned.prunedIds.length > 0) {
          await targetDb.knownConcepts.bulkDelete(pruned.prunedIds);
          knownChangedLocally = true;
          knownNeedsUpload = true;
        }
        if (mergeResult.changedFromRemote || dirtyKnownSnapshot) {
          knownNeedsUpload = true;
        }

        knownKeptMap = pruned.kept;
        knownFingerprint = buildKnownFingerprint(pruned.kept);
      });
    } else {
      await targetDb.transaction("rw", targetDb.knownConcepts, async () => {
        const latestLocalMap = toKnownRecord(await targetDb.knownConcepts.toArray());
        const pruned = pruneExpiredKnownTombstones(latestLocalMap, nowMs);
        if (pruned.prunedIds.length > 0) {
          await targetDb.knownConcepts.bulkDelete(pruned.prunedIds);
          knownChangedLocally = true;
          knownNeedsUpload = true;
        }
        if (dirtyKnownSnapshot) {
          knownNeedsUpload = true;
        }
        knownKeptMap = pruned.kept;
        knownFingerprint = buildKnownFingerprint(pruned.kept);
      });
    }

    if (knownNeedsUpload) {
      const payload = buildDriveKnownConceptsFile(knownKeptMap, nowIso);
      const uploadedMeta = await uploadKnownConceptsFile({
        rootFolderId: rootFolder.id,
        existingFileId: knownRemoteFileId,
        data: payload,
      });
      nextKnownFileId = uploadedMeta.id;
      nextKnownRemoteModifiedTime = uploadedMeta.modifiedTime ?? nextKnownRemoteModifiedTime;
    } else if (remoteKnownMeta !== null) {
      nextKnownFileId = remoteKnownMeta.id;
      nextKnownRemoteModifiedTime = remoteKnownMeta.modifiedTime ?? nextKnownRemoteModifiedTime;
    }

    const latestKnownRows = await targetDb.knownConcepts.toArray();
    const knownMutatedMidFlight = hasKnownChangedSinceSnapshot(latestKnownRows, knownFingerprint);

    if (knownChangedLocally) {
      await useKnownStore.getState().hydrate(targetDb);
    }

    // 3. graphs/<id>.json の差分双方向 LWW マージ + 90日 tombstone GC
    const remoteGraphFiles = await driveClient.listGraphFiles(graphsFolder.id);
    const localGraphs = await targetDb.graphs.toArray();
    const localGraphMap = new Map<string, PriorGraph>();
    for (const graph of localGraphs) {
      localGraphMap.set(graph.id, graph);
    }

    const candidateGraphIds = new Set<string>([
      ...dirtyGraphIdsSnapshot,
      ...remoteGraphFiles.keys(),
    ]);
    for (const localGraph of localGraphs) {
      // 初回同期前・オフライン作成済みで未アップロードのローカルマップも対象に含める
      if (!nextGraphFileMap[localGraph.id] && !remoteGraphFiles.has(localGraph.id)) {
        candidateGraphIds.add(localGraph.id);
      }
    }

    const graphIdsToClearDirty: string[] = [];
    const upsertedGraphsForStore: PriorGraph[] = [];
    const deletedGraphIdsForStore: string[] = [];

    const clearGraphIfUnchanged = async (graphId: string, expectedUpdatedAt: string | null) => {
      const latest = await targetDb.graphs.get(graphId);
      if (expectedUpdatedAt === null) {
        if (!latest) {
          graphIdsToClearDirty.push(graphId);
        }
        return;
      }
      if (latest && latest.updatedAt === expectedUpdatedAt) {
        graphIdsToClearDirty.push(graphId);
      }
    };

    await runWithConcurrency(
      Array.from(candidateGraphIds).sort(),
      SYNC_GRAPH_CONCURRENCY,
      async (graphId) => {
        const remoteFile = remoteGraphFiles.get(graphId) ?? null;
        const localGraph = localGraphMap.get(graphId) ?? null;
        const isDirty = dirtyGraphSet.has(graphId);
        const remoteChanged =
          remoteFile !== null &&
          hasRemoteModifiedTimeChanged(nextRemoteModifiedTimeMap[graphId], remoteFile.modifiedTime);

        // リモートにファイルが無くローカルにも無い場合（既に消滅済み）
        if (remoteFile === null && localGraph === null) {
          delete nextGraphFileMap[graphId];
          delete nextRemoteModifiedTimeMap[graphId];
          if (isDirty) {
            graphIdsToClearDirty.push(graphId);
          }
          return;
        }

        // リモートにファイルが無くローカルのみ存在
        if (remoteFile === null && localGraph !== null) {
          if (localGraph.deletedAt != null) {
            const expired = isExpiredTombstone(localGraph.deletedAt, nowMs);
            if (expired) {
              const deleted = await targetDb.transaction("rw", targetDb.graphs, async () => {
                const latest = await targetDb.graphs.get(graphId);
                if (!latest || latest.updatedAt !== localGraph.updatedAt) {
                  return false;
                }
                await targetDb.graphs.delete(graphId);
                return true;
              });
              if (deleted) {
                deletedGraphIdsForStore.push(graphId);
                delete nextGraphFileMap[graphId];
                delete nextRemoteModifiedTimeMap[graphId];
                if (isDirty) {
                  await clearGraphIfUnchanged(graphId, null);
                }
              }
              return;
            }

            delete nextGraphFileMap[graphId];
            delete nextRemoteModifiedTimeMap[graphId];
            if (isDirty) {
              await clearGraphIfUnchanged(graphId, localGraph.updatedAt);
            }
            return;
          }

          const uploaded = await uploadGraphFile({
            graphsFolderId: graphsFolder.id,
            existingFileId: nextGraphFileMap[graphId] ?? null,
            graph: localGraph,
          });
          nextGraphFileMap[graphId] = uploaded.id;
          if (uploaded.modifiedTime) {
            nextRemoteModifiedTimeMap[graphId] = uploaded.modifiedTime;
          }
          if (isDirty) {
            await clearGraphIfUnchanged(graphId, localGraph.updatedAt);
          }
          return;
        }

        // ここ以降は remoteFile !== null
        const fileMeta = remoteFile as DriveFileMeta;
        const shouldDownload = remoteChanged || localGraph === null || isDirty;
        if (!shouldDownload) {
          // 変更なし・非 dirty：差分同期のため通信をスキップ
          nextGraphFileMap[graphId] = fileMeta.id;
          return;
        }

        const rawRemote = await driveClient.downloadJsonFile(fileMeta.id);
        const parsedRemote = PriorGraphSchema.safeParse(rawRemote);
        if (!parsedRemote.success) {
          throw new DriveApiError(
            "invalid_response",
            200,
            `Google Drive の学習マップ (${graphId}.json) 形式が不正です。`,
          );
        }
        const remoteGraph = parsedRemote.data;

        // 通信中のローカル編集を上書きしないよう、download 完了後にトランザクション内で再取得・マージする
        type GraphMergeOutcome =
          | { kind: "remote_expired_only" }
          | { kind: "remote_inserted"; graph: PriorGraph }
          | { kind: "gc_both" }
          | { kind: "remote_won"; graph: PriorGraph }
          | { kind: "local_won"; graph: PriorGraph }
          | { kind: "equal"; expectedUpdatedAt: string };

        const outcome = await targetDb.transaction(
          "rw",
          targetDb.graphs,
          async (): Promise<GraphMergeOutcome> => {
            const latestLocal = (await targetDb.graphs.get(graphId)) ?? null;
            if (latestLocal === null) {
              if (isExpiredTombstone(remoteGraph.deletedAt, nowMs)) {
                return { kind: "remote_expired_only" };
              }
              await targetDb.graphs.put(remoteGraph);
              return { kind: "remote_inserted", graph: remoteGraph };
            }

            const mergeResult = mergePriorGraphRecord(latestLocal, remoteGraph);
            const merged = mergeResult.merged;

            if (isExpiredTombstone(merged.deletedAt, nowMs)) {
              await targetDb.graphs.delete(graphId);
              return { kind: "gc_both" };
            }

            if (mergeResult.winner === "remote") {
              await targetDb.graphs.put(merged);
              return { kind: "remote_won", graph: merged };
            }

            if (mergeResult.winner === "local") {
              return { kind: "local_won", graph: merged };
            }

            return { kind: "equal", expectedUpdatedAt: latestLocal.updatedAt };
          },
        );

        if (outcome.kind === "remote_expired_only") {
          try {
            await driveClient.trashFile(fileMeta.id);
          } catch (error) {
            if (!(error instanceof DriveApiError && error.code === "not_found")) {
              throw error;
            }
          }
          delete nextGraphFileMap[graphId];
          delete nextRemoteModifiedTimeMap[graphId];
          return;
        }

        if (outcome.kind === "remote_inserted") {
          nextGraphFileMap[graphId] = fileMeta.id;
          if (fileMeta.modifiedTime) {
            nextRemoteModifiedTimeMap[graphId] = fileMeta.modifiedTime;
          }
          if (outcome.graph.deletedAt == null) {
            upsertedGraphsForStore.push(outcome.graph);
          }
          if (isDirty) {
            await clearGraphIfUnchanged(graphId, outcome.graph.updatedAt);
          }
          return;
        }

        if (outcome.kind === "gc_both") {
          deletedGraphIdsForStore.push(graphId);
          try {
            await driveClient.trashFile(fileMeta.id);
          } catch (error) {
            if (!(error instanceof DriveApiError && error.code === "not_found")) {
              throw error;
            }
          }
          delete nextGraphFileMap[graphId];
          delete nextRemoteModifiedTimeMap[graphId];
          if (isDirty) {
            await clearGraphIfUnchanged(graphId, null);
          }
          return;
        }

        if (outcome.kind === "remote_won") {
          nextGraphFileMap[graphId] = fileMeta.id;
          if (fileMeta.modifiedTime) {
            nextRemoteModifiedTimeMap[graphId] = fileMeta.modifiedTime;
          }
          upsertedGraphsForStore.push(outcome.graph);
          if (isDirty) {
            // DB には merged.updatedAt を保存済みのため、同一時刻と照合して不要な再同期を防ぐ
            await clearGraphIfUnchanged(graphId, outcome.graph.updatedAt);
          }
          return;
        }

        if (outcome.kind === "local_won") {
          const uploaded = await uploadGraphFile({
            graphsFolderId: graphsFolder.id,
            existingFileId: fileMeta.id,
            graph: outcome.graph,
          });
          nextGraphFileMap[graphId] = uploaded.id;
          if (uploaded.modifiedTime) {
            nextRemoteModifiedTimeMap[graphId] = uploaded.modifiedTime;
          }
          if (isDirty) {
            await clearGraphIfUnchanged(graphId, outcome.graph.updatedAt);
          }
          return;
        }

        // equal
        nextGraphFileMap[graphId] = fileMeta.id;
        if (fileMeta.modifiedTime) {
          nextRemoteModifiedTimeMap[graphId] = fileMeta.modifiedTime;
        }
        if (isDirty) {
          await clearGraphIfUnchanged(graphId, outcome.expectedUpdatedAt);
        }
      },
    );

    let activeRecomputed = false;
    if (upsertedGraphsForStore.length > 0 || deletedGraphIdsForStore.length > 0) {
      activeRecomputed = await useGraphStore.getState().applyRemoteGraphChanges({
        upserted: upsertedGraphsForStore,
        deletedIds: deletedGraphIdsForStore,
      });
    }
    if (knownChangedLocally && !activeRecomputed) {
      await useGraphStore.getState().recomputeStudyPlanAndLayout();
    }

    await syncStore.updateSyncMetadata(
      {
        lastSyncAt: nowIso,
        driveFolderId: rootFolder.id,
        graphsFolderId: graphsFolder.id,
        knownFileId: nextKnownFileId,
        knownRemoteModifiedTime: nextKnownRemoteModifiedTime,
        graphFileMap: nextGraphFileMap,
        remoteModifiedTimeMap: nextRemoteModifiedTimeMap,
      },
      targetDb,
    );

    const clearKnown = dirtyKnownSnapshot && !knownMutatedMidFlight;
    if (clearKnown || graphIdsToClearDirty.length > 0) {
      await syncStore.clearDirtyFlags(
        {
          known: clearKnown,
          graphIds: graphIdsToClearDirty,
        },
        targetDb,
      );
    }

    const latestSync = useSyncStore.getState();
    lastObservedDirtySignature = computeDirtySignature(
      latestSync.dirtyKnown,
      latestSync.dirtyGraphIds,
    );

    if (latestSync.dirtyKnown || latestSync.dirtyGraphIds.length > 0) {
      latestSync.setStatus("idle", null);
      scheduleDebouncedSync();
    } else {
      latestSync.setStatus("synced", null);
    }
  }

  async function syncNow(runOptions: SyncRunOptions = {}): Promise<void> {
    clearDebounce();
    if (inFlightSync !== null) {
      return inFlightSync;
    }

    const interactive = runOptions.interactive ?? false;
    if (!isOnline()) {
      useSyncStore.getState().setStatus("offline");
      return;
    }

    const task = (async () => {
      const hasToken = await ensureToken(interactive);
      if (!hasToken) {
        return;
      }

      try {
        await runSyncCycle();
      } catch (error) {
        if (error instanceof DriveApiError && error.code === "auth_required") {
          authClient.invalidateToken();
          useSyncStore
            .getState()
            .setStatus("auth_required", "Google Drive の認証が切れました。再認証してください。");
          return;
        }
        if (error instanceof DriveApiError && error.code === "network") {
          useSyncStore.getState().setStatus(isOnline() ? "error" : "offline", error.message);
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        useSyncStore.getState().setStatus("error", message);
      }
    })();

    inFlightSync = task;
    try {
      await task;
    } finally {
      if (inFlightSync === task) {
        inFlightSync = null;
      }
    }
  }

  async function connect(): Promise<void> {
    await syncNow({ interactive: true });
  }

  async function disconnect(): Promise<void> {
    clearDebounce();
    await authClient.signOut();
    // 明示的な連携解除後のリロードで auth_required に戻らないよう、ローカルデータは保持したまま連携メタデータのみリセットする
    await useSyncStore.getState().updateSyncMetadata(
      {
        lastSyncAt: null,
        driveFolderId: null,
        graphsFolderId: null,
        knownFileId: null,
        knownRemoteModifiedTime: null,
        graphFileMap: {},
        remoteModifiedTimeMap: {},
      },
      targetDb,
    );
    useSyncStore.getState().setSignedIn(false);
    lastObservedDirtySignature = "";
  }

  const handleOnline = () => {
    const state = useSyncStore.getState();
    if (!state.isSignedIn) {
      return;
    }
    if (state.status === "offline" || state.dirtyKnown || state.dirtyGraphIds.length > 0) {
      void syncNow({ interactive: false });
    } else {
      state.setStatus("idle", null);
    }
  };

  const handleOffline = () => {
    clearDebounce();
    const state = useSyncStore.getState();
    if (state.isSignedIn) {
      state.setStatus("offline");
    }
  };

  function start(): void {
    if (started) {
      return;
    }
    started = true;

    registerSyncHandler(async () => {
      // 明示ボタンクリック（TopHeader / HistorySyncSection）経由は再認証ポップアップを許可する
      await syncNow({ interactive: true });
    });
    registerSyncAuthHandlers({
      connect,
      disconnect,
    });

    const initial = useSyncStore.getState();
    lastObservedDirtySignature = computeDirtySignature(initial.dirtyKnown, initial.dirtyGraphIds);

    // 過去同期済み端末のリロード時はポップアップを自動表示せず auth_required で再認証を促す
    void targetDb.syncState.get(SYNC_STATE_SINGLETON_KEY).then((record) => {
      if (!started) {
        return;
      }
      const syncState = useSyncStore.getState();
      if (
        !syncState.isSignedIn &&
        record &&
        (record.lastSyncAt !== null || record.driveFolderId !== null)
      ) {
        if (!isOnline()) {
          syncState.setStatus("offline");
        } else {
          syncState.setStatus(
            "auth_required",
            "Google Drive への再接続が必要です。クリックして再認証してください。",
          );
        }
      } else if (syncState.isSignedIn && !isOnline()) {
        syncState.setStatus("offline");
      }
    });

    unsubscribeSyncStore = useSyncStore.subscribe((state) => {
      const signature = computeDirtySignature(state.dirtyKnown, state.dirtyGraphIds);
      if (signature === lastObservedDirtySignature) {
        return;
      }
      lastObservedDirtySignature = signature;
      if (signature.length > 0 && state.isSignedIn) {
        scheduleDebouncedSync();
      }
    });

    if (typeof window !== "undefined") {
      window.addEventListener("online", handleOnline);
      window.addEventListener("offline", handleOffline);
    }
  }

  function dispose(): void {
    if (!started) {
      return;
    }
    started = false;
    clearDebounce();
    unsubscribeSyncStore?.();
    unsubscribeSyncStore = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    }
    registerSyncHandler(null);
    registerSyncAuthHandlers(null);
  }

  return {
    start,
    dispose,
    syncNow,
    connect,
    disconnect,
  };
}

let defaultSyncEngine: ReturnType<typeof createDriveSyncEngine> | null = null;

/** アプリ全体で共有する Google Drive 同期エンジンを起動する */
export function startDefaultDriveSyncEngine(): () => void {
  if (defaultSyncEngine === null) {
    defaultSyncEngine = createDriveSyncEngine();
  }
  defaultSyncEngine.start();
  return () => {
    defaultSyncEngine?.dispose();
  };
}
