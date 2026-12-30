import { create } from "zustand";
import { isCanonicalId } from "../domain/canonicalId";
import { KnownConceptSchema, type CanonicalId, type KnownConcept } from "../domain/schema";
import { db, type PriorGraphDB } from "./db";
import { useHistoryStore } from "./historyStore";
import { useSyncStore } from "./syncStore";
import { createSerialQueue, latestIsoTimestamp, nextMonotonicIsoTimestamp } from "./timestamp";

/** 既知登録の入力パラメータ */
export interface MarkKnownInput {
  canonicalId: CanonicalId;
  label: string;
  aliases?: string[];
}

/** 既知辞書変更のオプション */
export interface KnownMutationOptions {
  recordHistory?: boolean;
  targetDb?: PriorGraphDB;
}

/** KnownStore の状態とアクション */
export interface KnownStoreState {
  concepts: Record<CanonicalId, KnownConcept>;
  aliasToCanonicalId: ReadonlyMap<string, CanonicalId>;
  knownIds: ReadonlySet<CanonicalId>;
  activeConcepts: KnownConcept[];
  isHydrated: boolean;

  hydrate: (targetDb?: PriorGraphDB) => Promise<void>;
  isKnown: (id: CanonicalId) => boolean;
  markKnown: (input: MarkKnownInput, options?: KnownMutationOptions) => Promise<KnownConcept>;
  markUnknown: (
    canonicalId: CanonicalId,
    options?: KnownMutationOptions,
  ) => Promise<KnownConcept | null>;
  toggleKnown: (input: MarkKnownInput, options?: KnownMutationOptions) => Promise<boolean>;
  promoteCanonicalId: (
    oldId: CanonicalId,
    newId: CanonicalId,
    label?: string,
    options?: Pick<KnownMutationOptions, "targetDb">,
  ) => Promise<KnownConcept | null>;
  reset: () => void;
}

const knownWriteQueue = createSerialQueue();

function compareIds(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function mergeAliases(...groups: Array<readonly string[] | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const group of groups) {
    if (!group) {
      continue;
    }
    for (const raw of group) {
      const alias = raw.trim();
      if (alias.length === 0 || seen.has(alias)) {
        continue;
      }
      seen.add(alias);
      result.push(alias);
    }
  }
  return result;
}

interface KnownIndices {
  aliasToCanonicalId: Map<string, CanonicalId>;
  knownIds: Set<CanonicalId>;
  activeConcepts: KnownConcept[];
}

/**
 * 既知辞書レコード集合からエイリアス逆引きマップ・既知 ID 集合・アクティブ一覧を再構築する。
 * アクティブ（deletedAt == null）を tombstone より優先し、同一区分は updatedAt 降順・ID 昇順で決定論化する。
 */
function buildKnownIndices(concepts: Record<CanonicalId, KnownConcept>): KnownIndices {
  const ordered = Object.values(concepts).sort((a, b) => {
    const aActive = a.deletedAt == null;
    const bActive = b.deletedAt == null;
    if (aActive !== bActive) {
      return aActive ? -1 : 1;
    }
    if (a.updatedAt !== b.updatedAt) {
      return a.updatedAt > b.updatedAt ? -1 : 1;
    }
    return compareIds(a.canonicalId, b.canonicalId);
  });

  const aliasToCanonicalId = new Map<string, CanonicalId>();
  const knownIds = new Set<CanonicalId>();
  const activeConcepts: KnownConcept[] = [];

  for (const concept of ordered) {
    const isActive = concept.deletedAt == null;
    if (isActive) {
      activeConcepts.push(concept);
      knownIds.add(concept.canonicalId);
    }

    for (const alias of concept.aliases) {
      if (!aliasToCanonicalId.has(alias)) {
        aliasToCanonicalId.set(alias, concept.canonicalId);
      }
      // 昇格前の旧 Canonical ID（wiki:/custom: 等）も既知集合に含め、既存マップと透過解決する
      if (isActive && isCanonicalId(alias)) {
        knownIds.add(alias);
      }
    }
  }

  return { aliasToCanonicalId, knownIds, activeConcepts };
}

/**
 * 入力 ID を既知辞書内の正規 Canonical ID へ解決する。
 * 昇格済みレコードが存在する場合は昇格先 ID を優先する。
 */
function resolveTargetCanonicalId(
  id: CanonicalId,
  concepts: Record<CanonicalId, KnownConcept>,
  aliasToCanonicalId: ReadonlyMap<string, CanonicalId>,
): CanonicalId {
  const direct = concepts[id];
  if (direct && direct.deletedAt == null) {
    return id;
  }

  const mappedId = aliasToCanonicalId.get(id);
  if (mappedId) {
    const mapped = concepts[mappedId];
    if (mapped && mapped.deletedAt == null) {
      return mappedId;
    }
  }

  if (direct) {
    return id;
  }

  if (mappedId && concepts[mappedId]) {
    return mappedId;
  }

  return id;
}

function getInitialKnownSlice() {
  return {
    concepts: {} as Record<CanonicalId, KnownConcept>,
    aliasToCanonicalId: new Map<string, CanonicalId>() as ReadonlyMap<string, CanonicalId>,
    knownIds: new Set<CanonicalId>() as ReadonlySet<CanonicalId>,
    activeConcepts: [] as KnownConcept[],
    isHydrated: false,
  };
}

/**
 * マップ横断で共有される既知概念辞書（SSOT）ストア。
 * 昇格前の旧 ID（aliases）の逆引きと、案A Undo/Redo 向けの履歴記録を担う。
 */
export const useKnownStore = create<KnownStoreState>((set, get) => ({
  ...getInitialKnownSlice(),

  async hydrate(targetDb: PriorGraphDB = db): Promise<void> {
    const rows = await targetDb.knownConcepts.toArray();
    const concepts: Record<CanonicalId, KnownConcept> = {};
    for (const row of rows) {
      const parsed = KnownConceptSchema.safeParse(row);
      if (parsed.success) {
        concepts[parsed.data.canonicalId] = parsed.data;
      }
    }

    const indices = buildKnownIndices(concepts);
    set({
      concepts,
      ...indices,
      isHydrated: true,
    });
  },

  isKnown(id: CanonicalId): boolean {
    const state = get();
    if (state.knownIds.has(id)) {
      return true;
    }
    const mappedId = state.aliasToCanonicalId.get(id);
    if (!mappedId) {
      return false;
    }
    const concept = state.concepts[mappedId];
    return concept !== undefined && concept.deletedAt == null;
  },

  async markKnown(
    input: MarkKnownInput,
    options: KnownMutationOptions = {},
  ): Promise<KnownConcept> {
    const targetDb = options.targetDb ?? db;
    const recordHistory = options.recordHistory ?? true;
    const state = get();

    const resolvedId = resolveTargetCanonicalId(
      input.canonicalId,
      state.concepts,
      state.aliasToCanonicalId,
    );
    const existing = state.concepts[resolvedId];

    // 既にアクティブな場合は履歴を汚さず no-op で返す
    if (existing && existing.deletedAt == null) {
      return existing;
    }

    const extraAliases = input.canonicalId !== resolvedId ? [input.canonicalId] : [];
    const aliases = mergeAliases(existing?.aliases, input.aliases, extraAliases).filter(
      (alias) => alias !== resolvedId,
    );
    const label =
      input.label.trim().length > 0 ? input.label : (existing?.label ?? input.canonicalId);
    const updatedAt = nextMonotonicIsoTimestamp(existing?.updatedAt);

    const record = KnownConceptSchema.parse({
      canonicalId: resolvedId,
      label,
      aliases,
      status: "known",
      updatedAt,
      deletedAt: null,
    });

    const nextConcepts = {
      ...state.concepts,
      [resolvedId]: record,
    };
    const indices = buildKnownIndices(nextConcepts);

    set({
      concepts: nextConcepts,
      ...indices,
    });

    if (recordHistory) {
      useHistoryStore.getState().pushKnownEntry({
        canonicalId: resolvedId,
        label: record.label,
        aliases: record.aliases,
        beforeKnown: false,
        afterKnown: true,
      });
    }

    await knownWriteQueue.enqueue(async () => {
      await targetDb.knownConcepts.put(record);
      await useSyncStore.getState().markKnownDirty(targetDb);
    });

    return record;
  },

  async markUnknown(
    canonicalId: CanonicalId,
    options: KnownMutationOptions = {},
  ): Promise<KnownConcept | null> {
    const targetDb = options.targetDb ?? db;
    const recordHistory = options.recordHistory ?? true;
    const state = get();

    const resolvedId = resolveTargetCanonicalId(
      canonicalId,
      state.concepts,
      state.aliasToCanonicalId,
    );
    const existing = state.concepts[resolvedId];

    // 未登録または既に tombstone の場合は履歴を汚さず no-op で返す
    if (!existing || existing.deletedAt != null) {
      return null;
    }

    const updatedAt = nextMonotonicIsoTimestamp(existing.updatedAt);
    const record = KnownConceptSchema.parse({
      ...existing,
      status: "known",
      updatedAt,
      deletedAt: updatedAt,
    });

    const nextConcepts = {
      ...state.concepts,
      [resolvedId]: record,
    };
    const indices = buildKnownIndices(nextConcepts);

    set({
      concepts: nextConcepts,
      ...indices,
    });

    if (recordHistory) {
      useHistoryStore.getState().pushKnownEntry({
        canonicalId: resolvedId,
        label: record.label,
        aliases: record.aliases,
        beforeKnown: true,
        afterKnown: false,
      });
    }

    await knownWriteQueue.enqueue(async () => {
      await targetDb.knownConcepts.put(record);
      await useSyncStore.getState().markKnownDirty(targetDb);
    });

    return record;
  },

  async toggleKnown(input: MarkKnownInput, options: KnownMutationOptions = {}): Promise<boolean> {
    if (get().isKnown(input.canonicalId)) {
      await get().markUnknown(input.canonicalId, options);
      return false;
    }
    await get().markKnown(input, options);
    return true;
  },

  async promoteCanonicalId(
    oldId: CanonicalId,
    newId: CanonicalId,
    label?: string,
    options: Pick<KnownMutationOptions, "targetDb"> = {},
  ): Promise<KnownConcept | null> {
    const targetDb = options.targetDb ?? db;
    const state = get();

    if (oldId === newId) {
      return state.concepts[oldId] ?? null;
    }

    const oldConcept = state.concepts[oldId];
    if (!oldConcept) {
      return null;
    }

    const existingNew = state.concepts[newId];
    const promotedTimestamp = nextMonotonicIsoTimestamp(
      latestIsoTimestamp(oldConcept.updatedAt, existingNew?.updatedAt),
    );
    const tombstoneTimestamp = nextMonotonicIsoTimestamp(oldConcept.updatedAt);

    const aliases = mergeAliases(existingNew?.aliases, oldConcept.aliases, [oldId]).filter(
      (alias) => alias !== newId,
    );
    const resolvedLabel =
      label && label.trim().length > 0 ? label : (existingNew?.label ?? oldConcept.label);
    const isActive = oldConcept.deletedAt == null || existingNew?.deletedAt == null;

    const oldTombstone = KnownConceptSchema.parse({
      ...oldConcept,
      updatedAt: oldConcept.deletedAt == null ? tombstoneTimestamp : oldConcept.updatedAt,
      deletedAt: oldConcept.deletedAt ?? tombstoneTimestamp,
    });

    const promoted = KnownConceptSchema.parse({
      canonicalId: newId,
      label: resolvedLabel,
      aliases,
      status: "known",
      updatedAt: promotedTimestamp,
      deletedAt: isActive ? null : promotedTimestamp,
    });

    const nextConcepts = {
      ...state.concepts,
      [oldId]: oldTombstone,
      [newId]: promoted,
    };
    const indices = buildKnownIndices(nextConcepts);

    set({
      concepts: nextConcepts,
      ...indices,
    });

    await knownWriteQueue.enqueue(async () => {
      await targetDb.knownConcepts.bulkPut([oldTombstone, promoted]);
      await useSyncStore.getState().markKnownDirty(targetDb);
    });

    return promoted;
  },

  reset(): void {
    set(getInitialKnownSlice());
  },
}));
