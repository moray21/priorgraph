import { create } from "zustand";
import type { CanonicalId } from "../domain/schema";

/** graphStore の zundo limit と揃えるグラフ履歴上限件数 */
export const MAX_GRAPH_HISTORY_LIMIT = 50;

/** 統合 Undo/Redo タイムラインの操作エントリ（案A） */
export type HistoryEntry =
  | { kind: "graph"; graphId: string }
  | {
      kind: "known";
      canonicalId: CanonicalId;
      label: string;
      aliases: string[];
      beforeKnown: boolean;
      afterKnown: boolean;
    };

/** 既知操作エントリの入力型 */
export type KnownHistoryEntryInput = Omit<Extract<HistoryEntry, { kind: "known" }>, "kind">;

/** 統合 Undo/Redo タイムラインストアの型 */
export interface HistoryStoreState {
  past: HistoryEntry[];
  future: HistoryEntry[];
  canUndo: boolean;
  canRedo: boolean;
  // 非グラフ操作で future が消えたとき zundo の futureStates もクリアするための単調カウンタ
  clearGraphFutureNonce: number;
  // Undo トーストが別操作を取り消さないよう整合確認に用いる単調増加リビジョン
  revision: number;

  pushGraphEntry: (graphId: string) => void;
  pushKnownEntry: (entry: KnownHistoryEntryInput) => void;
  popForUndo: () => HistoryEntry | null;
  popForRedo: () => HistoryEntry | null;
  clearGraphEntries: () => void;
  clearAll: () => void;
}

function trimOldestGraphEntry(entries: HistoryEntry[]): HistoryEntry[] {
  let graphCount = 0;
  for (const entry of entries) {
    if (entry.kind === "graph") {
      graphCount += 1;
    }
  }

  if (graphCount <= MAX_GRAPH_HISTORY_LIMIT) {
    return entries;
  }

  // zundo 側が最古のグラフ状態を破棄する挙動に合わせ、最古の graph エントリを1件ずつ除く
  const excess = graphCount - MAX_GRAPH_HISTORY_LIMIT;
  let removed = 0;
  return entries.filter((entry) => {
    if (entry.kind === "graph" && removed < excess) {
      removed += 1;
      return false;
    }
    return true;
  });
}

/**
 * グラフ編集（zundo）と既知切替（逆操作ディスパッチ）の時系列順を統一管理するストア。
 */
export const useHistoryStore = create<HistoryStoreState>((set, get) => ({
  past: [],
  future: [],
  canUndo: false,
  canRedo: false,
  clearGraphFutureNonce: 0,
  revision: 0,

  pushGraphEntry(graphId: string): void {
    set((state) => {
      const past = trimOldestGraphEntry([...state.past, { kind: "graph", graphId }]);
      return {
        past,
        future: [],
        canUndo: past.length > 0,
        canRedo: false,
        revision: state.revision + 1,
      };
    });
  },

  pushKnownEntry(entry: KnownHistoryEntryInput): void {
    set((state) => {
      const past: HistoryEntry[] = [
        ...state.past,
        {
          kind: "known",
          canonicalId: entry.canonicalId,
          label: entry.label,
          aliases: [...entry.aliases],
          beforeKnown: entry.beforeKnown,
          afterKnown: entry.afterKnown,
        },
      ];
      return {
        past,
        future: [],
        canUndo: past.length > 0,
        canRedo: false,
        clearGraphFutureNonce: state.clearGraphFutureNonce + 1,
        revision: state.revision + 1,
      };
    });
  },

  popForUndo(): HistoryEntry | null {
    const state = get();
    if (state.past.length === 0) {
      return null;
    }
    const nextPast = state.past.slice(0, -1);
    const entry = state.past[state.past.length - 1];
    const nextFuture = [...state.future, entry];
    set({
      past: nextPast,
      future: nextFuture,
      canUndo: nextPast.length > 0,
      canRedo: nextFuture.length > 0,
      revision: state.revision + 1,
    });
    return entry;
  },

  popForRedo(): HistoryEntry | null {
    const state = get();
    if (state.future.length === 0) {
      return null;
    }
    const nextFuture = state.future.slice(0, -1);
    const entry = state.future[state.future.length - 1];
    const nextPast = [...state.past, entry];
    set({
      past: nextPast,
      future: nextFuture,
      canUndo: nextPast.length > 0,
      canRedo: nextFuture.length > 0,
      revision: state.revision + 1,
    });
    return entry;
  },

  clearGraphEntries(): void {
    set((state) => {
      const nextPast = state.past.filter((entry) => entry.kind !== "graph");
      const nextFuture = state.future.filter((entry) => entry.kind !== "graph");
      return {
        past: nextPast,
        future: nextFuture,
        canUndo: nextPast.length > 0,
        canRedo: nextFuture.length > 0,
        revision: state.revision + 1,
      };
    });
  },

  clearAll(): void {
    set((state) => ({
      past: [],
      future: [],
      canUndo: false,
      canRedo: false,
      clearGraphFutureNonce: state.clearGraphFutureNonce + 1,
      revision: state.revision + 1,
    }));
  },
}));
