import type { PriorGraphDB } from "./db";
import { useGraphStore } from "./graphStore";
import { useHistoryStore } from "./historyStore";
import { useKnownStore } from "./knownStore";

/**
 * 案A 統合 Undo を実行する。
 * グラフ編集は zundo 復元＋新 updatedAt 再保存＋dirty 再登録、
 * 既知切替は逆操作ディスパッチ＋新 updatedAt 保存＋dirtyKnown 設定を行う。
 */
export async function undo(targetDb?: PriorGraphDB): Promise<boolean> {
  const entry = useHistoryStore.getState().popForUndo();
  if (entry === null) {
    return false;
  }

  if (entry.kind === "graph") {
    await useGraphStore.getState().applyTemporalStep("undo", targetDb);
    return true;
  }

  if (entry.beforeKnown) {
    await useKnownStore.getState().markKnown(
      {
        canonicalId: entry.canonicalId,
        label: entry.label,
        aliases: entry.aliases,
      },
      { recordHistory: false, targetDb },
    );
  } else {
    await useKnownStore.getState().markUnknown(entry.canonicalId, {
      recordHistory: false,
      targetDb,
    });
  }
  return true;
}

/**
 * 案A 統合 Redo を実行する。
 */
export async function redo(targetDb?: PriorGraphDB): Promise<boolean> {
  const entry = useHistoryStore.getState().popForRedo();
  if (entry === null) {
    return false;
  }

  if (entry.kind === "graph") {
    await useGraphStore.getState().applyTemporalStep("redo", targetDb);
    return true;
  }

  if (entry.afterKnown) {
    await useKnownStore.getState().markKnown(
      {
        canonicalId: entry.canonicalId,
        label: entry.label,
        aliases: entry.aliases,
      },
      { recordHistory: false, targetDb },
    );
  } else {
    await useKnownStore.getState().markUnknown(entry.canonicalId, {
      recordHistory: false,
      targetDb,
    });
  }
  return true;
}

/** UI から統合 Undo/Redo 状態・操作を参照する React フック */
export function useUndoRedo() {
  const canUndo = useHistoryStore((state) => state.canUndo);
  const canRedo = useHistoryStore((state) => state.canRedo);

  return {
    canUndo,
    canRedo,
    undo,
    redo,
  };
}
