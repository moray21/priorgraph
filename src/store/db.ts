import Dexie, { type DexieOptions, type Table } from "dexie";
import type { ApiCacheEntry, KnownConcept, PriorGraph } from "../domain/schema";

// 同一オリジン（GitHub Pages）上の他アプリと衝突しない固定 DB 名
export const DB_NAME = "priorgraph_db" as const;

// 単一同期状態レコードの主キー
export const SYNC_STATE_SINGLETON_KEY = "singleton" as const;

// 外部 API キャッシュのデフォルト TTL（14日）
export const DEFAULT_API_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

// 同期メタデータ（端末ローカルのみ）
export interface SyncStateRecord {
  key: typeof SYNC_STATE_SINGLETON_KEY;
  lastSyncAt: string | null;
  driveFolderId: string | null;
  graphsFolderId?: string | null; // graphs サブフォルダ ID
  knownFileId: string | null;
  knownRemoteModifiedTime?: string | null; // known_concepts.json の Drive modifiedTime（時計ズレ対策）
  graphFileMap: Record<string, string>; // graphId -> driveFileId
  remoteModifiedTimeMap: Record<string, string>; // graphId -> Drive modifiedTime（時計ズレ対策）
  dirtyKnown: boolean;
  dirtyGraphIds: string[];
}

/**
 * 同期状態テーブルの初期レコードを生成する。
 */
export function createDefaultSyncState(): SyncStateRecord {
  return {
    key: SYNC_STATE_SINGLETON_KEY,
    lastSyncAt: null,
    driveFolderId: null,
    graphsFolderId: null,
    knownFileId: null,
    knownRemoteModifiedTime: null,
    graphFileMap: {},
    remoteModifiedTimeMap: {},
    dirtyKnown: false,
    dirtyGraphIds: [],
  };
}

/**
 * PriorGraph の IndexedDB ラッパー（Dexie.js）。
 */
export class PriorGraphDB extends Dexie {
  knownConcepts!: Table<KnownConcept, string>;
  graphs!: Table<PriorGraph, string>;
  apiCache!: Table<ApiCacheEntry, string>;
  syncState!: Table<SyncStateRecord, string>;

  constructor(name: string = DB_NAME, options?: DexieOptions) {
    super(name, options);
    this.version(1).stores({
      knownConcepts: "&canonicalId, updatedAt, status",
      // boolean の pinned は IndexedDB インデックスキーにならないため除外（.filter() で絞り込む）
      graphs: "&id, updatedAt, mode",
      apiCache: "&key, expiresAt",
      syncState: "&key",
    });
  }
}

export const db = new PriorGraphDB();

/**
 * 有効期限切れ（expiresAt < now）の API キャッシュを削除し、削除件数を返す。
 */
export async function purgeExpiredApiCache(
  targetDb: PriorGraphDB = db,
  now: Date = new Date(),
): Promise<number> {
  const nowIso = now.toISOString();
  return targetDb.apiCache.where("expiresAt").below(nowIso).delete();
}

/**
 * 論理削除されていない学習マップを更新日時の降順で取得する。
 */
export async function listActiveGraphs(targetDb: PriorGraphDB = db): Promise<PriorGraph[]> {
  return targetDb.graphs
    .orderBy("updatedAt")
    .reverse()
    .filter((graph) => graph.deletedAt == null)
    .toArray();
}
