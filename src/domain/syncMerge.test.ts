import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, type KnownConcept, type PriorGraph } from "./schema";
import {
  TOMBSTONE_RETENTION_MS,
  buildDriveKnownConceptsFile,
  hasRemoteModifiedTimeChanged,
  isExpiredTombstone,
  mergeKnownConceptRecord,
  mergeKnownConcepts,
  mergePriorGraphRecord,
  pickOldestDriveEntry,
  pruneExpiredKnownTombstones,
} from "./syncMerge";

function makeKnown(overrides: Partial<KnownConcept> = {}): KnownConcept {
  return {
    canonicalId: "wd:Q82571",
    label: "線形代数",
    aliases: [],
    status: "known",
    updatedAt: "2026-12-30T10:00:00.000Z",
    deletedAt: null,
    ...overrides,
  };
}

function makeGraph(overrides: Partial<PriorGraph> = {}): PriorGraph {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: "11111111-1111-4111-8111-111111111111",
    title: "Transformer",
    mode: "paper",
    sourceMeta: { inputType: "doi", doi: "10.48550/arXiv.1706.03762" },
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

describe("syncMerge", () => {
  describe("hasRemoteModifiedTimeChanged", () => {
    it("端末時計ズレ対策として modifiedTime を厳密な文字列不一致で判定する", () => {
      expect(
        hasRemoteModifiedTimeChanged("2026-12-30T10:00:00.000Z", "2026-12-30T10:00:00.000Z"),
      ).toBe(false);
      // サーバー時刻が見かけ上古く見えても文字列不一致なら変更ありとして扱う
      expect(
        hasRemoteModifiedTimeChanged("2026-12-30T10:00:00.001Z", "2026-12-30T10:00:00.000Z"),
      ).toBe(true);
      expect(hasRemoteModifiedTimeChanged(null, "2026-12-30T10:00:00.000Z")).toBe(true);
      expect(hasRemoteModifiedTimeChanged("2026-12-30T10:00:00.000Z", null)).toBe(false);
    });
  });

  describe("mergeKnownConceptRecord / mergeKnownConcepts", () => {
    it("新しい updatedAt を採用し、aliases は和集合で保持する", () => {
      const local = makeKnown({
        label: "Linear Algebra",
        aliases: ["custom:old_linear"],
        updatedAt: "2026-12-30T10:00:05.000Z",
      });
      const remote = makeKnown({
        label: "線形代数",
        aliases: ["wiki:ja:線形代数"],
        updatedAt: "2026-12-30T10:00:01.000Z",
      });

      const result = mergeKnownConceptRecord(local, remote);
      expect(result.winner).toBe("local");
      expect(result.merged.label).toBe("Linear Algebra");
      expect(result.merged.aliases).toEqual(["custom:old_linear", "wiki:ja:線形代数"]);
      expect(result.changedFromLocal).toBe(true);
      expect(result.changedFromRemote).toBe(true);
    });

    it("同一 updatedAt の衝突時は tombstone を優先し、どちらの順序でも同じ結果に収束する", () => {
      const active = makeKnown({
        updatedAt: "2026-12-30T10:00:00.000Z",
        deletedAt: null,
      });
      const deleted = makeKnown({
        updatedAt: "2026-12-30T10:00:00.000Z",
        deletedAt: "2026-12-30T10:00:00.000Z",
      });

      const ab = mergeKnownConceptRecord(active, deleted);
      const ba = mergeKnownConceptRecord(deleted, active);
      expect(ab.merged).toEqual(ba.merged);
      expect(ab.merged.deletedAt).toBe("2026-12-30T10:00:00.000Z");
    });

    it("辞書全体の双方向マージでローカル専用・リモート専用の双方を統合する", () => {
      const localOnly = makeKnown({
        canonicalId: "wd:Q1",
        label: "微積分",
      });
      const remoteOnly = makeKnown({
        canonicalId: "wd:Q2",
        label: "確率論",
      });
      const sharedLocal = makeKnown({
        canonicalId: "wd:Q3",
        label: "固有値",
        updatedAt: "2026-12-30T10:00:00.000Z",
      });
      const sharedRemote = makeKnown({
        canonicalId: "wd:Q3",
        label: "固有値分解",
        updatedAt: "2026-12-30T10:01:00.000Z",
      });

      const result = mergeKnownConcepts(
        { "wd:Q1": localOnly, "wd:Q3": sharedLocal },
        { "wd:Q2": remoteOnly, "wd:Q3": sharedRemote },
      );

      expect(Object.keys(result.merged)).toEqual(["wd:Q1", "wd:Q2", "wd:Q3"]);
      expect(result.merged["wd:Q3"].label).toBe("固有値分解");
      expect(result.changedFromLocal).toBe(true);
      expect(result.changedFromRemote).toBe(true);
      expect(result.upsertedLocal.map((item) => item.canonicalId)).toEqual(["wd:Q2", "wd:Q3"]);
    });

    it("内容が同一であれば changedFromLocal / changedFromRemote とも false になる", () => {
      const a = makeKnown({ aliases: ["wiki:ja:線形代数", "custom:la"] });
      const b = makeKnown({ aliases: ["custom:la", "wiki:ja:線形代数"] });
      const result = mergeKnownConcepts({ [a.canonicalId]: a }, { [b.canonicalId]: b });
      expect(result.changedFromLocal).toBe(false);
      expect(result.changedFromRemote).toBe(false);
      expect(result.upsertedLocal).toEqual([]);
    });
  });

  describe("tombstone GC", () => {
    it("90日以上経過した tombstone のみを GC 対象として判定・除去する", () => {
      const nowMs = Date.parse("2027-01-01T00:00:00.000Z");
      const exactExpiredIso = new Date(nowMs - TOMBSTONE_RETENTION_MS).toISOString();
      const recentDeletedIso = new Date(nowMs - TOMBSTONE_RETENTION_MS + 1000).toISOString();

      expect(isExpiredTombstone(null, nowMs)).toBe(false);
      expect(isExpiredTombstone(exactExpiredIso, nowMs)).toBe(true);
      expect(isExpiredTombstone(recentDeletedIso, nowMs)).toBe(false);

      const pruned = pruneExpiredKnownTombstones(
        {
          "wd:Q1": makeKnown({ canonicalId: "wd:Q1", deletedAt: exactExpiredIso }),
          "wd:Q2": makeKnown({ canonicalId: "wd:Q2", deletedAt: recentDeletedIso }),
          "wd:Q3": makeKnown({ canonicalId: "wd:Q3", deletedAt: null }),
        },
        nowMs,
      );

      expect(pruned.prunedIds).toEqual(["wd:Q1"]);
      expect(Object.keys(pruned.kept)).toEqual(["wd:Q2", "wd:Q3"]);
    });
  });

  describe("mergePriorGraphRecord", () => {
    it("updatedAt の新しい方を採用し、同値時は対称タイブレークで収束する", () => {
      const older = makeGraph({ title: "Old", updatedAt: "2026-12-30T10:00:00.000Z" });
      const newer = makeGraph({ title: "New", updatedAt: "2026-12-30T10:00:01.000Z" });
      expect(mergePriorGraphRecord(older, newer)).toMatchObject({
        merged: newer,
        winner: "remote",
        changedFromLocal: true,
        changedFromRemote: false,
      });

      const tiedA = makeGraph({ title: "Alpha", updatedAt: "2026-12-30T10:00:00.000Z" });
      const tiedB = makeGraph({ title: "Beta", updatedAt: "2026-12-30T10:00:00.000Z" });
      expect(mergePriorGraphRecord(tiedA, tiedB).merged).toEqual(
        mergePriorGraphRecord(tiedB, tiedA).merged,
      );

      const tiedDeleted = makeGraph({
        title: "Alpha",
        updatedAt: "2026-12-30T10:00:00.000Z",
        deletedAt: "2026-12-30T10:00:00.000Z",
      });
      expect(mergePriorGraphRecord(tiedA, tiedDeleted).merged.deletedAt).toBe(
        "2026-12-30T10:00:00.000Z",
      );
      expect(mergePriorGraphRecord(tiedDeleted, tiedA).merged.deletedAt).toBe(
        "2026-12-30T10:00:00.000Z",
      );
      expect(mergePriorGraphRecord(tiedA, { ...tiedA }).winner).toBe("equal");
    });
  });

  describe("pickOldestDriveEntry", () => {
    it("複数ヒット時は createdTime 最古を採用し、同値・欠損時は id 昇順で選ぶ", () => {
      expect(pickOldestDriveEntry([])).toBeNull();
      expect(
        pickOldestDriveEntry([
          { id: "f-2", createdTime: "2026-12-30T10:00:05.000Z" },
          { id: "f-1", createdTime: "2026-12-30T10:00:01.000Z" },
          { id: "f-0", createdTime: null },
        ]),
      ).toEqual({ id: "f-1", createdTime: "2026-12-30T10:00:01.000Z" });

      expect(
        pickOldestDriveEntry([
          { id: "f-b", createdTime: "2026-12-30T10:00:01.000Z" },
          { id: "f-a", createdTime: "2026-12-30T10:00:01.000Z" },
        ]),
      ).toEqual({ id: "f-a", createdTime: "2026-12-30T10:00:01.000Z" });
    });
  });

  describe("buildDriveKnownConceptsFile", () => {
    it("キー昇順の DriveKnownConceptsFile を構築し Zod 検証を通す", () => {
      const file = buildDriveKnownConceptsFile(
        {
          "wd:Q2": makeKnown({ canonicalId: "wd:Q2", label: "B" }),
          "wd:Q1": makeKnown({ canonicalId: "wd:Q1", label: "A" }),
        },
        "2026-12-31T00:00:00.000Z",
      );
      expect(file.schemaVersion).toBe(SCHEMA_VERSION);
      expect(Object.keys(file.items)).toEqual(["wd:Q1", "wd:Q2"]);
    });
  });
});
