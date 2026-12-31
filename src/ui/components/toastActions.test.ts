import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryStore } from "../../store/historyStore";
import { useKnownStore } from "../../store/knownStore";
import { useUiStore } from "../../store/uiStore";
import { toggleKnownWithUndoToast } from "./toastActions";

describe("toggleKnownWithUndoToast", () => {
  beforeEach(() => {
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useUiStore.getState().reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useUiStore.getState().reset();
  });

  it("DB 書き込み完了前に別操作で履歴が進んだ場合は新しいトーストを上書きせず Undo 案内も出さない", async () => {
    let resolveToggle!: (nowKnown: boolean) => void;
    const deferred = new Promise<boolean>((resolve) => {
      resolveToggle = resolve;
    });

    vi.spyOn(useKnownStore.getState(), "toggleKnown").mockImplementation(() => {
      useHistoryStore.getState().pushKnownEntry({
        canonicalId: "wd:Q82571",
        label: "線形代数",
        aliases: [],
        beforeKnown: false,
        afterKnown: true,
      });
      return deferred;
    });

    const onAnnounce = vi.fn();
    const promise = toggleKnownWithUndoToast(
      { canonicalId: "wd:Q82571", label: "線形代数" },
      onAnnounce,
    );

    // 1 件目の Promise 解決前に後続操作が進み、最新トーストが差し替わった状況を再現する
    useHistoryStore.getState().pushGraphEntry("newer-graph");
    useUiStore.getState().showToast({
      id: "newer-toast",
      message: "新しい通知",
      variant: "info",
    });

    resolveToggle(true);
    await promise;

    expect(useUiStore.getState().toast?.id).toBe("newer-toast");
    expect(onAnnounce).toHaveBeenCalledWith("線形代数を既知にしました");
    expect(onAnnounce).not.toHaveBeenCalledWith(expect.stringContaining("元に戻す操作が可能です"));
  });
});
