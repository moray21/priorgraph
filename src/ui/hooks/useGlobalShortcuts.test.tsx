// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../store/db";
import { useGraphStore } from "../../store/graphStore";
import { useHistoryStore } from "../../store/historyStore";
import { useKnownStore } from "../../store/knownStore";
import { useUiStore } from "../../store/uiStore";
import { useGlobalShortcuts } from "./useGlobalShortcuts";

function ShortcutHarness({ onAnnounce }: { onAnnounce?: (message: string) => void }) {
  useGlobalShortcuts({ onAnnounce });
  return (
    <div>
      <button type="button">通常ボタン</button>
      <input aria-label="テキスト入力" />
      <textarea aria-label="複数行入力" />
      <select aria-label="セレクト入力">
        <option value="a">A</option>
      </select>
      <div contentEditable={true} suppressContentEditableWarning aria-label="編集可能領域">
        text
      </div>
    </div>
  );
}

describe("useGlobalShortcuts", () => {
  beforeEach(async () => {
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useUiStore.getState().reset();
    await db.knownConcepts.clear();
    await db.syncState.clear();
  });

  afterEach(async () => {
    cleanup();
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useUiStore.getState().reset();
    await db.knownConcepts.clear();
    await db.syncState.clear();
  });

  it("Cmd/Ctrl+Z で Undo、Cmd/Ctrl+Shift+Z / Ctrl+Y で Redo が動作する", async () => {
    const onAnnounce = vi.fn();
    render(<ShortcutHarness onAnnounce={onAnnounce} />);

    await useKnownStore.getState().markKnown({
      canonicalId: "wd:Q82571",
      label: "線形代数",
    });
    useUiStore.getState().showToast({
      id: "toast-undo",
      message: "既知にしました",
      variant: "info",
      actionLabel: "元に戻す",
      actionType: "undo",
      undoRevision: useHistoryStore.getState().revision,
    });

    // Undo (Ctrl+Z)
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() => {
      expect(useKnownStore.getState().isKnown("wd:Q82571")).toBe(false);
      expect(useUiStore.getState().toast).toBeNull();
      expect(onAnnounce).toHaveBeenCalledWith("直前の操作を取り消しました");
    });

    // Redo (Meta+Shift+Z)
    fireEvent.keyDown(window, { key: "z", metaKey: true, shiftKey: true });
    await waitFor(() => {
      expect(useKnownStore.getState().isKnown("wd:Q82571")).toBe(true);
      expect(onAnnounce).toHaveBeenCalledWith("取り消した操作をやり直しました");
    });

    // 再度 Undo → Ctrl+Y で Redo
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() => {
      expect(useKnownStore.getState().isKnown("wd:Q82571")).toBe(false);
    });

    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    await waitFor(() => {
      expect(useKnownStore.getState().isKnown("wd:Q82571")).toBe(true);
    });
  });

  it("H で履歴パネルを切り替え、Esc で開いている右側パネルを閉じる", () => {
    const onAnnounce = vi.fn();
    render(<ShortcutHarness onAnnounce={onAnnounce} />);

    fireEvent.keyDown(window, { key: "h" });
    expect(useUiStore.getState().rightPanel).toBe("history");

    fireEvent.keyDown(window, { key: "h" });
    expect(useUiStore.getState().rightPanel).toBe("closed");

    useUiStore.getState().selectNode("wd:Q82571");
    expect(useUiStore.getState().rightPanel).toBe("nodeDetail");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(useUiStore.getState().rightPanel).toBe("closed");
    expect(onAnnounce).toHaveBeenCalledWith("パネルを閉じました");
  });

  it("input / textarea / select / contenteditable フォーカス中・IME 変換中・モーダル表示中は無効化される", async () => {
    const { getByLabelText } = render(<ShortcutHarness />);

    await useKnownStore.getState().markKnown({
      canonicalId: "wd:Q82571",
      label: "線形代数",
    });

    const input = getByLabelText("テキスト入力");
    const textarea = getByLabelText("複数行入力");
    const select = getByLabelText("セレクト入力");
    const editable = getByLabelText("編集可能領域");

    for (const target of [input, textarea, select, editable]) {
      fireEvent.keyDown(target, { key: "h" });
      expect(useUiStore.getState().rightPanel).toBe("closed");
      fireEvent.keyDown(target, { key: "z", ctrlKey: true });
      expect(useKnownStore.getState().isKnown("wd:Q82571")).toBe(true);
    }

    // IME 変換中
    fireEvent.keyDown(window, { key: "h", isComposing: true });
    expect(useUiStore.getState().rightPanel).toBe("closed");

    // リピート押下
    fireEvent.keyDown(window, { key: "h", repeat: true });
    expect(useUiStore.getState().rightPanel).toBe("closed");

    // モーダル表示中
    useUiStore.getState().openNewMapModal();
    useUiStore.getState().openHistoryPanel();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useUiStore.getState().rightPanel).toBe("history");
    fireEvent.keyDown(window, { key: "h" });
    expect(useUiStore.getState().rightPanel).toBe("history");
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(useKnownStore.getState().isKnown("wd:Q82571")).toBe(true);
  });
});
