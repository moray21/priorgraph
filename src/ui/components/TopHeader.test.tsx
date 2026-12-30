// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAMPLE_GRAPHS } from "../../fixtures/sampleGraphs";
import { useGraphStore } from "../../store/graphStore";
import { useHistoryStore } from "../../store/historyStore";
import { useKnownStore } from "../../store/knownStore";
import { registerSyncHandler, useSyncStore } from "../../store/syncStore";
import { useUiStore } from "../../store/uiStore";
import type { LayoutClientLike } from "../../workers/layoutClient";
import { TopHeader } from "./TopHeader";

function createNoopLayoutClient(): LayoutClientLike {
  let id = 0;
  return {
    async requestLayout() {
      id += 1;
      return { requestId: id, nodes: {}, edges: {}, width: 0, height: 0 };
    },
    cancelPending() {
      id += 1;
    },
    dispose() {
      id += 1;
    },
    getLatestRequestId() {
      return id;
    },
  };
}

describe("TopHeader", () => {
  beforeEach(() => {
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    useUiStore.getState().reset();
    useGraphStore.getState().setLayoutClient(createNoopLayoutClient());
  });

  afterEach(() => {
    cleanup();
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    useUiStore.getState().reset();
  });

  it("アクティブマップ名の省略クラス・4モードバッジ・本番除外ルールを満たす", () => {
    const sample1 = SAMPLE_GRAPHS[0];
    const sample2 = SAMPLE_GRAPHS[1];
    useGraphStore.setState({
      graphs: [sample1, sample2],
      activeGraphId: sample1.id,
      activeGraph: sample1,
      isHydrated: true,
    });

    const { rerender } = render(<TopHeader showDevTools={false} />);

    const heading = screen.getByRole("heading", { level: 1, name: sample1.title });
    expect(heading.className).toContain("truncate");
    expect(heading.parentElement?.className).toContain("flex-1");
    expect(heading.parentElement?.className).toContain("min-w-0");
    expect(screen.getByText("論文")).toBeTruthy();

    // 本番ヘッダー（showDevTools=false）にはプリセットプルダウンおよびスマホプレビュー切替が存在しない
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByLabelText(/スマホプレビュー|プリセット/)).toBeNull();

    // 残りの3モード（概念・記事・書籍）バッジ確認
    useGraphStore.setState({
      activeGraph: { ...sample1, mode: "concept" },
    });
    rerender(<TopHeader showDevTools={false} />);
    expect(screen.getByText("概念")).toBeTruthy();

    useGraphStore.setState({
      activeGraph: { ...sample1, mode: "article" },
    });
    rerender(<TopHeader showDevTools={false} />);
    expect(screen.getByText("記事")).toBeTruthy();

    useGraphStore.setState({
      activeGraph: { ...sample1, mode: "book" },
    });
    rerender(<TopHeader showDevTools={false} />);
    expect(screen.getByText("書籍")).toBeTruthy();

    // DEV 限定フラグが true のときだけサンプル切替が表示される
    rerender(<TopHeader showDevTools={true} />);
    expect(screen.getByRole("combobox", { name: "DEV サンプル切替" })).toBeTruthy();
  });

  it("Undo/Redo・同期ステータス・新規作成・履歴トグルが各ストアと連動する", async () => {
    const syncHandler = vi.fn(async () => {});
    registerSyncHandler(syncHandler);

    const onAnnounce = vi.fn();
    render(<TopHeader showDevTools={false} onAnnounce={onAnnounce} />);

    const undoButton = screen.getByRole("button", { name: "元に戻す" }) as HTMLButtonElement;
    const redoButton = screen.getByRole("button", { name: "やり直す" }) as HTMLButtonElement;
    expect(undoButton.disabled).toBe(true);
    expect(redoButton.disabled).toBe(true);

    // 既知トグルを 1 回行い Undo ボタンが有効化されることを確認する
    await useKnownStore.getState().toggleKnown({ canonicalId: "wd:Q82571", label: "線形代数" });
    await waitFor(() => {
      expect(undoButton.disabled).toBe(false);
    });

    fireEvent.click(undoButton);
    await waitFor(() => {
      expect(useKnownStore.getState().isKnown("wd:Q82571")).toBe(false);
      expect(redoButton.disabled).toBe(false);
      expect(onAnnounce).toHaveBeenCalledWith("直前の操作を取り消しました");
    });

    fireEvent.click(redoButton);
    await waitFor(() => {
      expect(useKnownStore.getState().isKnown("wd:Q82571")).toBe(true);
      expect(onAnnounce).toHaveBeenCalledWith("取り消した操作をやり直しました");
    });

    // 同期ステータス遷移とクリックトリガ
    expect(screen.getByText("ローカル保存")).toBeTruthy();
    useSyncStore.getState().setSignedIn(true);
    await waitFor(() => {
      expect(screen.getByText(/未同期あり/)).toBeTruthy();
    });

    const syncButton = screen.getByRole("button", { name: /同期ステータス:/ });
    fireEvent.click(syncButton);
    await waitFor(() => {
      expect(syncHandler).toHaveBeenCalledTimes(1);
    });

    useSyncStore.getState().setStatus("auth_required");
    await waitFor(() => {
      expect(screen.getByText("再認証が必要")).toBeTruthy();
    });

    // 新規作成モーダル起動
    fireEvent.click(screen.getByRole("button", { name: "新規マップを作成" }));
    expect(useUiStore.getState().isNewMapModalOpen).toBe(true);

    // 履歴パネルトグルと aria-pressed
    const historyButton = screen.getByRole("button", { name: "履歴パネルを切り替え" });
    expect(historyButton.getAttribute("aria-pressed")).toBe("false");
    expect(historyButton.getAttribute("aria-controls")).toBe("priorgraph-right-panel");

    fireEvent.click(historyButton);
    expect(useUiStore.getState().rightPanel).toBe("history");
    expect(historyButton.getAttribute("aria-pressed")).toBe("true");
  });
});
