// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildStudyPlan } from "../../domain/dag";
import { SAMPLE_GRAPHS } from "../../fixtures/sampleGraphs";
import { db } from "../../store/db";
import { useGraphStore } from "../../store/graphStore";
import { useHistoryStore } from "../../store/historyStore";
import { useKnownStore } from "../../store/knownStore";
import { useSyncStore } from "../../store/syncStore";
import { useUiStore } from "../../store/uiStore";
import type { LayoutClientLike } from "../../workers/layoutClient";
import { StudyListView } from "./StudyListView";
import { ToastViewport } from "./ToastViewport";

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

function seedTransformerGraph() {
  const transformer = SAMPLE_GRAPHS[0];
  useGraphStore.setState({
    graphs: [transformer],
    activeGraphId: transformer.id,
    activeGraph: transformer,
    studyPlan: buildStudyPlan({
      nodes: transformer.nodes,
      edges: transformer.edges,
      targetNodeId: transformer.targetNodeId,
      knownIds: new Set(),
    }),
    isHydrated: true,
  });
  return transformer;
}

describe("StudyListView", () => {
  beforeEach(async () => {
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    useUiStore.getState().reset();
    await db.graphs.clear();
    await db.knownConcepts.clear();
    await db.syncState.clear();
    useGraphStore.getState().setLayoutClient(createNoopLayoutClient());
  });

  afterEach(async () => {
    vi.useRealTimers();
    cleanup();
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    useUiStore.getState().reset();
    await db.graphs.clear();
    await db.knownConcepts.clear();
    await db.syncState.clear();
  });

  it("studyOrder 順の <ol> 予習リスト・進捗ヘッダーを描画し、詳細選択が動作する", () => {
    const graph = seedTransformerGraph();
    const expectedOrder = useGraphStore.getState().studyPlan?.studyOrder ?? [];

    const { container } = render(<StudyListView />);

    const orderedList = screen.getByRole("list");
    expect(orderedList.tagName).toBe("OL");

    const renderedIds = Array.from(orderedList.querySelectorAll("[data-study-item-id]")).map((el) =>
      el.getAttribute("data-study-item-id"),
    );
    expect(renderedIds).toEqual(expectedOrder);

    const progressbar = screen.getByRole("progressbar", { name: "現在のマップの学習進捗" });
    expect(progressbar.getAttribute("aria-valuenow")).toBe("0");
    expect(screen.getByText(`残り ${expectedOrder.length} ステップ`)).toBeTruthy();

    // 先頭ノードをタップして詳細パネルを開く
    const firstNode = graph.nodes.find((node) => node.id === expectedOrder[0]);
    expect(firstNode).toBeDefined();
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(`ステップ 1: ${firstNode!.label}`) }),
    );
    expect(useUiStore.getState().selectedNodeId).toBe(firstNode!.id);
    expect(useUiStore.getState().rightPanel).toBe("nodeDetail");

    // 既知・枝刈りセクションは初期状態では未表示
    expect(container.querySelector("#study-completed-list")).toBeNull();
  });

  it("既知チェックで進捗バー・枝刈りセクションが即時更新され、トーストの元に戻すで復元できる", async () => {
    seedTransformerGraph();
    const onAnnounce = vi.fn();

    const { container } = render(
      <>
        <StudyListView onAnnounce={onAnnounce} />
        <ToastViewport onAnnounce={onAnnounce} />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Multi-Head Attentionを既知にする" }));

    await waitFor(() => {
      expect(useKnownStore.getState().isKnown("custom:multi_head_attention")).toBe(true);
      expect(screen.getByText("残り 4 ステップ")).toBeTruthy();
      expect(
        screen
          .getByRole("progressbar", { name: "現在のマップの学習進捗" })
          .getAttribute("aria-valuenow"),
      ).toBe("64");
      expect(container.querySelector("#study-completed-list")).not.toBeNull();
    });

    // 誤タップ救済トーストが表示される（二重 role=status ではない）
    const notificationRegion = screen.getByRole("region", { name: "通知" });
    await waitFor(() => {
      expect(notificationRegion.textContent).toContain("Multi-Head Attentionを既知にしました");
    });
    expect(notificationRegion.querySelector('[role="status"]')).toBeNull();

    // トーストの「元に戻す」を押下して既知状態を復元する
    fireEvent.click(screen.getByRole("button", { name: "元に戻す" }));

    await waitFor(() => {
      expect(useKnownStore.getState().isKnown("custom:multi_head_attention")).toBe(false);
      expect(screen.getByText("残り 11 ステップ")).toBeTruthy();
      expect(
        screen
          .getByRole("progressbar", { name: "現在のマップの学習進捗" })
          .getAttribute("aria-valuenow"),
      ).toBe("0");
      expect(useUiStore.getState().toast).toBeNull();
      expect(onAnnounce).toHaveBeenCalledWith("直前の操作を取り消しました");
    });
  });

  it("別操作が起きた場合は古い Undo トーストが自動破棄され、モーダル表示中はトーストを抑止する", async () => {
    seedTransformerGraph();
    render(
      <>
        <StudyListView />
        <ToastViewport />
      </>,
    );

    act(() => {
      useUiStore.getState().showToast({
        id: "stale-toast",
        message: "古い通知",
        variant: "info",
        actionLabel: "元に戻す",
        actionType: "undo",
        undoRevision: useHistoryStore.getState().revision,
      });
    });
    expect(screen.getByText("古い通知")).toBeTruthy();

    // モーダル表示中は背景トーストを隠す
    act(() => {
      useUiStore.getState().openNewMapModal();
    });
    expect(screen.queryByText("古い通知")).toBeNull();

    act(() => {
      useUiStore.getState().closeNewMapModal();
    });
    expect(screen.getByText("古い通知")).toBeTruthy();

    // 別の履歴操作が進んだら古い Undo トーストを自動破棄する
    act(() => {
      useHistoryStore.getState().pushGraphEntry("other-graph");
    });
    await waitFor(() => {
      expect(useUiStore.getState().toast).toBeNull();
    });
  });

  it("学習対象のみモードで全ノード既知時は完了空状態とすべて表示に戻すボタンを表示する", async () => {
    const graph = seedTransformerGraph();
    await useKnownStore.getState().markKnown({
      canonicalId: graph.targetNodeId,
      label: "Transformer",
    });
    useGraphStore.setState({ layoutScope: "active" });

    render(<StudyListView />);
    expect(screen.getByText("すべての前提知識を習得済みです")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "すべて表示に戻す" }));
    await waitFor(() => {
      expect(useGraphStore.getState().layoutScope).toBe("all");
    });
  });

  it("トーストはホバー中に自動消去を一時停止し、解除後に消去される", () => {
    vi.useFakeTimers();
    render(<ToastViewport />);

    act(() => {
      useUiStore.getState().showToast({
        id: "auto-dismiss-toast",
        message: "自動消去テスト",
        variant: "info",
      });
    });

    const text = screen.getByText("自動消去テスト");
    fireEvent.mouseEnter(text);

    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(screen.getByText("自動消去テスト")).toBeTruthy();

    fireEvent.mouseLeave(text);
    act(() => {
      vi.advanceTimersByTime(6500);
    });
    expect(screen.queryByText("自動消去テスト")).toBeNull();
  });

  it("キーボードでトーストへフォーカス移動して閉じると元の要素へフォーカスが復帰する", () => {
    const triggerButton = document.createElement("button");
    triggerButton.textContent = "元の操作ボタン";
    document.body.append(triggerButton);
    triggerButton.focus();

    try {
      render(<ToastViewport />);
      act(() => {
        useUiStore.getState().showToast({
          id: "focus-restore-toast",
          message: "フォーカス復帰テスト",
          variant: "info",
          actionLabel: "元に戻す",
          actionType: "undo",
          undoRevision: useHistoryStore.getState().revision,
        });
      });

      const closeButton = screen.getByRole("button", { name: "通知を閉じる" });
      // マウス押下を経由せず Tab 遷移（focusin + relatedTarget）を再現する
      fireEvent.focus(closeButton, { relatedTarget: triggerButton });
      closeButton.focus();
      fireEvent.click(closeButton);

      expect(useUiStore.getState().toast).toBeNull();
      expect(document.activeElement).toBe(triggerButton);
    } finally {
      triggerButton.remove();
    }
  });
});
