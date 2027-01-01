import { beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "./uiStore";

describe("useUiStore", () => {
  beforeEach(() => {
    useUiStore.getState().reset();
  });

  it("右側パネルの履歴とノード詳細が排他切替される", () => {
    expect(useUiStore.getState().rightPanel).toBe("closed");
    expect(useUiStore.getState().selectedNodeId).toBeNull();

    useUiStore.getState().openHistoryPanel("known");
    expect(useUiStore.getState().rightPanel).toBe("history");
    expect(useUiStore.getState().historyTab).toBe("known");
    expect(useUiStore.getState().selectedNodeId).toBeNull();

    // ノード選択時は履歴パネルが閉じ、ノード詳細へ切り替わる
    useUiStore.getState().selectNode("wd:Q1039404");
    expect(useUiStore.getState().rightPanel).toBe("nodeDetail");
    expect(useUiStore.getState().selectedNodeId).toBe("wd:Q1039404");

    // 履歴トグル時は選択ノードが解除され、履歴パネルへ切り替わる
    useUiStore.getState().toggleHistoryPanel();
    expect(useUiStore.getState().rightPanel).toBe("history");
    expect(useUiStore.getState().selectedNodeId).toBeNull();

    // 再度履歴トグルすると閉じる
    useUiStore.getState().toggleHistoryPanel();
    expect(useUiStore.getState().rightPanel).toBe("closed");
  });

  it("selectNode(null) はノード詳細表示中のみパネルを閉じる", () => {
    useUiStore.getState().openHistoryPanel("graphs");
    useUiStore.getState().selectNode(null);
    expect(useUiStore.getState().rightPanel).toBe("history");

    useUiStore.getState().selectNode("custom:線形代数");
    expect(useUiStore.getState().rightPanel).toBe("nodeDetail");

    useUiStore.getState().selectNode(null);
    expect(useUiStore.getState().rightPanel).toBe("closed");
    expect(useUiStore.getState().selectedNodeId).toBeNull();

    useUiStore.getState().openHistoryPanel();
    useUiStore.getState().closeRightPanel();
    expect(useUiStore.getState().rightPanel).toBe("closed");
  });

  it("検索クエリ・モーダル・トーストの状態更新が動作する", () => {
    useUiStore.getState().setHistorySearchQuery("Transformer");
    useUiStore.getState().setKnownSearchQuery("線形");
    useUiStore.getState().openNewMapModal();
    useUiStore.getState().showToast({
      id: "toast-1",
      message: "既知にしました",
      variant: "info",
      actionLabel: "元に戻す",
      actionType: "undo",
    });

    expect(useUiStore.getState().historySearchQuery).toBe("Transformer");
    expect(useUiStore.getState().knownSearchQuery).toBe("線形");
    expect(useUiStore.getState().isNewMapModalOpen).toBe(true);
    expect(useUiStore.getState().toast?.id).toBe("toast-1");

    // 別 ID の dismiss では消えない
    useUiStore.getState().dismissToast("other");
    expect(useUiStore.getState().toast?.id).toBe("toast-1");

    useUiStore.getState().dismissToast("toast-1");
    expect(useUiStore.getState().toast).toBeNull();

    useUiStore.getState().closeNewMapModal();
    expect(useUiStore.getState().isNewMapModalOpen).toBe(false);
  });

  it("mobileViewMode の切替と Undo トースト限定破棄が動作する", () => {
    expect(useUiStore.getState().mobileViewMode).toBe("list");
    useUiStore.getState().setMobileViewMode("graph");
    expect(useUiStore.getState().mobileViewMode).toBe("graph");

    useUiStore.getState().showToast({
      id: "info-only",
      message: "情報通知",
      variant: "info",
    });
    useUiStore.getState().dismissUndoToast();
    expect(useUiStore.getState().toast?.id).toBe("info-only");

    useUiStore.getState().showToast({
      id: "undo-toast",
      message: "既知にしました",
      variant: "info",
      actionLabel: "元に戻す",
      actionType: "undo",
      undoRevision: 3,
    });
    useUiStore.getState().dismissUndoToast();
    expect(useUiStore.getState().toast).toBeNull();
  });

  it("openNewMapModal の事前入力が clearNewMapPrefill と閉鎖時にクリアされる", () => {
    expect(useUiStore.getState().newMapPrefill).toBeNull();

    useUiStore.getState().openNewMapModalWithPrefill({
      mode: "paper",
      paperIdentifier: "1706.03762",
    });
    expect(useUiStore.getState().isNewMapModalOpen).toBe(true);
    expect(useUiStore.getState().newMapPrefill).toEqual({
      mode: "paper",
      paperIdentifier: "1706.03762",
    });

    useUiStore.getState().clearNewMapPrefill();
    expect(useUiStore.getState().newMapPrefill).toBeNull();

    useUiStore.getState().openNewMapModalWithPrefill({
      mode: "article",
      articleInputKind: "url",
      articleUrl: "https://example.com/article",
    });
    useUiStore.getState().closeNewMapModal();
    expect(useUiStore.getState().isNewMapModalOpen).toBe(false);
    expect(useUiStore.getState().newMapPrefill).toBeNull();
  });
});
