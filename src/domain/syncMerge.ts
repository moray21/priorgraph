import {
  DriveKnownConceptsFileSchema,
  SCHEMA_VERSION,
  type CanonicalId,
  type DriveKnownConceptsFile,
  type KnownConcept,
  type PriorGraph,
} from "./schema";

/** 論理削除 tombstone の保持期間（日） */
export const TOMBSTONE_RETENTION_DAYS = 90;

/** 論理削除 tombstone の保持期間（ミリ秒） */
export const TOMBSTONE_RETENTION_MS = TOMBSTONE_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** Drive メタデータの最古選定に必要な最小フィールド */
export interface DriveEntryMetaLike {
  id: string;
  createdTime?: string | null;
}

/** 既知概念レコード 1 件のマージ結果 */
export interface KnownRecordMergeResult {
  merged: KnownConcept;
  winner: "local" | "remote" | "equal";
  changedFromLocal: boolean;
  changedFromRemote: boolean;
}

/** 既知辞書全体のマージ結果 */
export interface KnownConceptsMergeResult {
  merged: Record<CanonicalId, KnownConcept>;
  upsertedLocal: KnownConcept[];
  changedFromLocal: boolean;
  changedFromRemote: boolean;
}

/** 期限切れ tombstone GC の結果 */
export interface PruneKnownTombstonesResult {
  kept: Record<CanonicalId, KnownConcept>;
  prunedIds: CanonicalId[];
}

/** 学習マップ 1 件のマージ結果 */
export interface PriorGraphMergeResult {
  merged: PriorGraph;
  winner: "local" | "remote" | "equal";
  changedFromLocal: boolean;
  changedFromRemote: boolean;
}

function compareUtf16(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

/**
 * ISO 8601 UTC 日時文字列を決定論的に比較する（a < b なら負、a > b なら正）。
 * パース不能な文字列が混入した場合も UTF-16 比較で全順序を維持する。
 */
export function compareIsoTimestamps(a: string, b: string): number {
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  const aValid = !Number.isNaN(aMs);
  const bValid = !Number.isNaN(bMs);

  if (aValid && bValid && aMs !== bMs) {
    return aMs - bMs;
  }
  if (aValid !== bValid) {
    return aValid ? 1 : -1;
  }
  return compareUtf16(a, b);
}

/**
 * Drive 側の modifiedTime 文字列が前回同期時点から変化したかを文字列不一致で判定する。
 * 端末時計ズレの影響を受けないため、日時比較ではなく厳密な文字列比較を行う。
 */
export function hasRemoteModifiedTimeChanged(
  lastSeenModifiedTime: string | null | undefined,
  currentModifiedTime: string | null | undefined,
): boolean {
  if (currentModifiedTime == null || currentModifiedTime.length === 0) {
    return false;
  }
  return lastSeenModifiedTime !== currentModifiedTime;
}

/**
 * 論理削除 tombstone が保持期間（既定 90 日）以上経過しているかを判定する。
 */
export function isExpiredTombstone(
  deletedAt: string | null | undefined,
  nowMs: number,
  retentionMs: number = TOMBSTONE_RETENTION_MS,
): boolean {
  if (deletedAt == null) {
    return false;
  }
  const deletedMs = Date.parse(deletedAt);
  if (Number.isNaN(deletedMs)) {
    return false;
  }
  return nowMs - deletedMs >= retentionMs;
}

/**
 * aliases 配列を重複排除・トリム・UTF-16 昇順で決定論的に統合する。
 * canonicalId 自身は aliases から除外する。
 */
function mergeAliasesDeterministically(
  canonicalId: CanonicalId,
  first: readonly string[],
  second: readonly string[],
): string[] {
  const seen = new Set<string>();
  for (const group of [first, second]) {
    for (const raw of group) {
      const alias = raw.trim();
      if (alias.length === 0 || alias === canonicalId) {
        continue;
      }
      seen.add(alias);
    }
  }
  return Array.from(seen).sort(compareUtf16);
}

function areStringSetsEqual(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a.map((s) => s.trim()).filter((s) => s.length > 0));
  const setB = new Set(b.map((s) => s.trim()).filter((s) => s.length > 0));
  if (setA.size !== setB.size) {
    return false;
  }
  for (const item of setA) {
    if (!setB.has(item)) {
      return false;
    }
  }
  return true;
}

function isSameKnownCore(a: KnownConcept, b: KnownConcept): boolean {
  return (
    a.canonicalId === b.canonicalId &&
    a.label === b.label &&
    a.status === b.status &&
    a.updatedAt === b.updatedAt &&
    (a.deletedAt ?? null) === (b.deletedAt ?? null) &&
    areStringSetsEqual(a.aliases, b.aliases)
  );
}

/**
 * 同一 canonicalId の既知概念レコードを双方向 LWW でマージする。
 * updatedAt が完全一致する場合は端末役割に依存しない対称タイブレーク
 * （tombstone 優先 → deletedAt → label）により両端末が同一結果へ収束する。
 * aliases（昇格前旧 ID を含む）は和集合で保持し、並行昇格での参照消失を防ぐ。
 */
export function mergeKnownConceptRecord(
  local: KnownConcept,
  remote: KnownConcept,
): KnownRecordMergeResult {
  const aliases = mergeAliasesDeterministically(local.canonicalId, local.aliases, remote.aliases);
  const tsDiff = compareIsoTimestamps(local.updatedAt, remote.updatedAt);

  let base: KnownConcept;
  let winner: "local" | "remote" | "equal";

  if (tsDiff > 0) {
    base = local;
    winner = "local";
  } else if (tsDiff < 0) {
    base = remote;
    winner = "remote";
  } else {
    const localDeleted = local.deletedAt != null;
    const remoteDeleted = remote.deletedAt != null;
    if (localDeleted !== remoteDeleted) {
      base = localDeleted ? local : remote;
      winner = localDeleted ? "local" : "remote";
    } else {
      const deletedDiff = compareUtf16(local.deletedAt ?? "", remote.deletedAt ?? "");
      if (deletedDiff !== 0) {
        base = deletedDiff > 0 ? local : remote;
        winner = deletedDiff > 0 ? "local" : "remote";
      } else {
        const labelDiff = compareUtf16(local.label, remote.label);
        if (labelDiff !== 0) {
          base = labelDiff < 0 ? local : remote;
          winner = labelDiff < 0 ? "local" : "remote";
        } else {
          base = local;
          winner = "equal";
        }
      }
    }
  }

  const merged: KnownConcept = {
    canonicalId: base.canonicalId,
    label: base.label,
    aliases,
    status: "known",
    updatedAt: base.updatedAt,
    deletedAt: base.deletedAt ?? null,
  };

  return {
    merged,
    winner,
    changedFromLocal: !isSameKnownCore(local, merged),
    changedFromRemote: !isSameKnownCore(remote, merged),
  };
}

/**
 * 既知概念辞書全体（ローカル・リモート）を双方向 LWW でマージする。
 */
export function mergeKnownConcepts(
  localItems: Record<CanonicalId, KnownConcept>,
  remoteItems: Record<CanonicalId, KnownConcept>,
): KnownConceptsMergeResult {
  const allIds = Array.from(
    new Set([...Object.keys(localItems), ...Object.keys(remoteItems)]),
  ).sort(compareUtf16);

  const merged: Record<CanonicalId, KnownConcept> = {};
  const upsertedLocal: KnownConcept[] = [];
  let changedFromLocal = false;
  let changedFromRemote = false;

  for (const id of allIds) {
    const local = localItems[id];
    const remote = remoteItems[id];

    if (local && !remote) {
      merged[id] = local;
      changedFromRemote = true;
      continue;
    }

    if (!local && remote) {
      merged[id] = remote;
      upsertedLocal.push(remote);
      changedFromLocal = true;
      continue;
    }

    if (local && remote) {
      const result = mergeKnownConceptRecord(local, remote);
      merged[id] = result.merged;
      if (result.changedFromLocal) {
        upsertedLocal.push(result.merged);
        changedFromLocal = true;
      }
      if (result.changedFromRemote) {
        changedFromRemote = true;
      }
    }
  }

  return {
    merged,
    upsertedLocal,
    changedFromLocal,
    changedFromRemote,
  };
}

/**
 * 既知概念辞書から保持期間（既定 90 日）を超えた論理削除 tombstone を除去する。
 */
export function pruneExpiredKnownTombstones(
  items: Record<CanonicalId, KnownConcept>,
  nowMs: number,
  retentionMs: number = TOMBSTONE_RETENTION_MS,
): PruneKnownTombstonesResult {
  const kept: Record<CanonicalId, KnownConcept> = {};
  const prunedIds: CanonicalId[] = [];

  const ids = Object.keys(items).sort(compareUtf16);
  for (const id of ids) {
    const concept = items[id];
    if (isExpiredTombstone(concept.deletedAt, nowMs, retentionMs)) {
      prunedIds.push(id);
      continue;
    }
    kept[id] = concept;
  }

  return { kept, prunedIds };
}

/** キー順序に依存しない決定論的 JSON 文字列化（同一グラフ判定・対称タイブレーク用） */
function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => compareUtf16(a, b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJsonStringify(v)}`).join(",")}}`;
}

/**
 * 同一 ID の学習マップ（PriorGraph）を双方向 LWW でマージする。
 * updatedAt が完全一致する場合は端末役割に依存しない対称タイブレーク
 * （tombstone 優先 → deletedAt → 正規化 JSON 昇順）で両端末を同一状態へ収束させる。
 */
export function mergePriorGraphRecord(
  local: PriorGraph,
  remote: PriorGraph,
): PriorGraphMergeResult {
  const tsDiff = compareIsoTimestamps(local.updatedAt, remote.updatedAt);
  if (tsDiff > 0) {
    return {
      merged: local,
      winner: "local",
      changedFromLocal: false,
      changedFromRemote: true,
    };
  }
  if (tsDiff < 0) {
    return {
      merged: remote,
      winner: "remote",
      changedFromLocal: true,
      changedFromRemote: false,
    };
  }

  const localDeleted = local.deletedAt != null;
  const remoteDeleted = remote.deletedAt != null;
  if (localDeleted !== remoteDeleted) {
    const pickLocal = localDeleted;
    return {
      merged: pickLocal ? local : remote,
      winner: pickLocal ? "local" : "remote",
      changedFromLocal: !pickLocal,
      changedFromRemote: pickLocal,
    };
  }

  const deletedDiff = compareUtf16(local.deletedAt ?? "", remote.deletedAt ?? "");
  if (deletedDiff !== 0) {
    const pickLocal = deletedDiff > 0;
    return {
      merged: pickLocal ? local : remote,
      winner: pickLocal ? "local" : "remote",
      changedFromLocal: !pickLocal,
      changedFromRemote: pickLocal,
    };
  }

  const localCanonical = canonicalJsonStringify({
    ...local,
    deletedAt: local.deletedAt ?? null,
  });
  const remoteCanonical = canonicalJsonStringify({
    ...remote,
    deletedAt: remote.deletedAt ?? null,
  });
  const jsonDiff = compareUtf16(localCanonical, remoteCanonical);

  if (jsonDiff === 0) {
    return {
      merged: local,
      winner: "equal",
      changedFromLocal: false,
      changedFromRemote: false,
    };
  }

  const pickLocal = jsonDiff < 0;
  return {
    merged: pickLocal ? local : remote,
    winner: pickLocal ? "local" : "remote",
    changedFromLocal: !pickLocal,
    changedFromRemote: pickLocal,
  };
}

/**
 * 同名フォルダ・重複ファイルが複数ヒットした際に createdTime 最古のエントリを採用する。
 * createdTime が等しいまたは欠損している場合は id の UTF-16 昇順で決定論的に選ぶ。
 */
export function pickOldestDriveEntry<T extends DriveEntryMetaLike>(
  entries: readonly T[],
): T | null {
  if (entries.length === 0) {
    return null;
  }

  let oldest = entries[0];
  for (let i = 1; i < entries.length; i += 1) {
    const candidate = entries[i];
    const oldestMs = oldest.createdTime ? Date.parse(oldest.createdTime) : Number.NaN;
    const candidateMs = candidate.createdTime ? Date.parse(candidate.createdTime) : Number.NaN;
    const oldestValid = !Number.isNaN(oldestMs);
    const candidateValid = !Number.isNaN(candidateMs);

    if (candidateValid && oldestValid && candidateMs !== oldestMs) {
      if (candidateMs < oldestMs) {
        oldest = candidate;
      }
      continue;
    }
    if (candidateValid !== oldestValid) {
      if (candidateValid) {
        oldest = candidate;
      }
      continue;
    }
    if (compareUtf16(candidate.id, oldest.id) < 0) {
      oldest = candidate;
    }
  }

  return oldest;
}

/**
 * Google Drive に保存する known_concepts.json ペイロードを構築・Zod 検証する。
 */
export function buildDriveKnownConceptsFile(
  items: Record<CanonicalId, KnownConcept>,
  updatedAt: string,
): DriveKnownConceptsFile {
  const sortedItems: Record<CanonicalId, KnownConcept> = {};
  for (const id of Object.keys(items).sort(compareUtf16)) {
    sortedItems[id] = items[id];
  }
  return DriveKnownConceptsFileSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    updatedAt,
    items: sortedItems,
  });
}
