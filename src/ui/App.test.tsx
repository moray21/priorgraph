// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SAMPLE_GRAPHS } from "../fixtures/sampleGraphs";
import { db } from "../store/db";
import { useGraphStore } from "../store/graphStore";
import { useHistoryStore } from "../store/historyStore";
import { useKnownStore } from "../store/knownStore";
import { useSyncStore } from "../store/syncStore";
import { useUiStore } from "../store/uiStore";
import type { LayoutClientLike } from "../workers/layoutClient";
import { App } from "./App";

function setupJsdomForReactFlow() {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof globalThis.DOMMatrixReadOnly === "undefined") {
    globalThis.DOMMatrixReadOnly = class DOMMatrixReadOnly {
      m22 = 1;
      constructor(_transform?: string) {}
    } as unknown as typeof DOMMatrixReadOnly;
  }
  Object.defineProperties(HTMLElement.prototype, {
    offsetHeight: {
      configurable: true,
      get() {
        return 600;
      },
    },
    offsetWidth: {
      configurable: true,
      get() {
        return 1000;
      },
    },
  });
}

function createImmediateLayoutClient(): LayoutClientLike {
  let latestId = 0;
  return {
    async requestLayout(input) {
      latestId += 1;
      const nodes: Record<
        string,
        { id: string; x: number; y: number; width: number; height: number }
      > = {};
      input.nodes.forEach((node, index) => {
        nodes[node.id] = { id: node.id, x: index * 280, y: 0, width: 220, height: 76 };
      });
      return {
        requestId: latestId,
        nodes,
        edges: {},
        width: input.nodes.length * 280,
        height: 76,
      };
    },
    cancelPending() {
      latestId += 1;
    },
    dispose() {
      latestId += 1;
    },
    getLatestRequestId() {
      return latestId;
    },
  };
}

describe("App 統合テスト", () => {
  beforeAll(() => {
    setupJsdomForReactFlow();
  });

  beforeEach(async () => {
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    useUiStore.getState().reset();
    await db.graphs.clear();
    await db.knownConcepts.clear();
    await db.syncState.clear();
    useGraphStore.getState().setLayoutClient(createImmediateLayoutClient());
  });

  afterEach(async () => {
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

  it("初回起動でサンプルがシード描画され、既知トグル・Undo・排他パネル切替・マップ切替（updatedAt 非更新）が動作する", async () => {
    const sample1 = SAMPLE_GRAPHS[0];
    const sample2 = SAMPLE_GRAPHS[1];

    const { container } = render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: sample1.title })).toBeTruthy();
      expect(
        container.querySelector('[data-node-id="custom:multi_head_attention"]'),
      ).not.toBeNull();
    });

    // 既知トグル -> 枝刈り反映 -> Undo で復元
    fireEvent.click(screen.getByRole("button", { name: "Multi-Head Attentionを既知にする" }));
    await waitFor(() => {
      expect(container.querySelector('[data-count-status="pruned"]')?.textContent).toBe("枝刈り6");
    });

    fireEvent.click(screen.getByRole("button", { name: "元に戻す" }));
    await waitFor(() => {
      expect(container.querySelector('[data-count-status="pruned"]')?.textContent).toBe("枝刈り0");
    });

    // ノードクリックで詳細パネル -> 履歴トグルで排他切替
    fireEvent.click(
      container.querySelector('[data-node-id="custom:multi_head_attention"]') as HTMLElement,
    );
    expect(screen.getByRole("complementary", { name: "ノード詳細パネル" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "履歴パネルを切り替え" }));
    expect(screen.queryByRole("complementary", { name: "ノード詳細パネル" })).toBeNull();
    expect(screen.getByRole("complementary", { name: "履歴パネル" })).toBeTruthy();

    // 履歴一覧から別マップへ切り替えても updatedAt が一切更新されない
    fireEvent.click(screen.getByRole("button", { name: /^ゼロから学ぶ量子アルゴリズム/ }));
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: sample2.title })).toBeTruthy();
    });
    expect(useGraphStore.getState().activeGraph?.updatedAt).toBe(sample2.updatedAt);
    expect((await db.graphs.get(sample2.id))?.updatedAt).toBe(sample2.updatedAt);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual([]);
  });

  it("右側フルハイトパネルがトップヘッダー直下に配置され、既知辞書変更がサブツールバーと両マップ進捗バーに即時反映される", async () => {
    const sample1 = SAMPLE_GRAPHS[0];
    const sample2 = SAMPLE_GRAPHS[1];

    const { container } = render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: sample1.title })).toBeTruthy();
    });

    // 履歴パネルを開き、SubToolbar を含む左側カラムの兄弟（ヘッダー直下フルハイト）にあることを確認する
    fireEvent.click(screen.getByRole("button", { name: "履歴パネルを切り替え" }));
    const panel = screen.getByRole("complementary", { name: "履歴パネル" });
    const subToolbarGroup = screen.getByRole("group", { name: "表示範囲" });
    expect(panel.parentElement).not.toBeNull();
    expect(panel.parentElement?.contains(subToolbarGroup)).toBe(true);
    expect(panel.contains(subToolbarGroup)).toBe(false);
    // 左側カラムと aside が同じ親要素の直接子要素であることを検証する
    const header = screen.getByRole("banner");
    expect(header.nextElementSibling).toBe(panel.parentElement);

    const getProgressValue = (graphId: string) =>
      container.querySelector(`[data-graph-progress="${graphId}"]`)?.getAttribute("aria-valuenow");
    expect(getProgressValue(sample1.id)).toBe("0");
    expect(getProgressValue(sample2.id)).toBe("0");

    // 既知辞書タブから共通ノード「線形代数（行列積・内積）」を追加する
    fireEvent.click(screen.getByRole("tab", { name: /既知辞書/ }));
    fireEvent.change(screen.getByLabelText("既知の概念を追加"), {
      target: { value: "線形代数（行列積・内積）" },
    });
    fireEvent.click(screen.getByRole("button", { name: "追加" }));

    await waitFor(() => {
      expect(container.querySelector('[data-count-status="known"]')?.textContent).toBe("既知1");
    });
    expect(getProgressValue(sample1.id)).toBe("9");
    expect(getProgressValue(sample2.id)).toBe("17");

    // 未学習に戻すとサブツールバー・両マップ進捗バーとも 0 に戻る
    fireEvent.click(
      within(panel).getByRole("button", { name: "線形代数（行列積・内積）を未学習に戻す" }),
    );
    await waitFor(() => {
      expect(container.querySelector('[data-count-status="known"]')?.textContent).toBe("既知0");
    });
    expect(getProgressValue(sample1.id)).toBe("0");
    expect(getProgressValue(sample2.id)).toBe("0");
  });

  it("ノード詳細の前提移動で対象ノードへ切り替わり、KaTeX 数式が描画される", async () => {
    const sample1 = SAMPLE_GRAPHS[0];
    const { container } = render(<App />);

    await waitFor(() => {
      expect(
        container.querySelector('[data-node-id="custom:scaled_dot_product_attention"]'),
      ).not.toBeNull();
      expect(screen.getByRole("heading", { level: 1, name: sample1.title })).toBeTruthy();
    });

    fireEvent.click(
      container.querySelector(
        '[data-node-id="custom:scaled_dot_product_attention"]',
      ) as HTMLElement,
    );
    const detailPanel = screen.getByRole("complementary", { name: "ノード詳細パネル" });
    expect(container.querySelector('[data-formula-rendered="katex"] .katex')).not.toBeNull();

    fireEvent.click(within(detailPanel).getByRole("button", { name: /Softmax 関数/ }));
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 3, name: "Softmax 関数" })).toBeTruthy();
    });
    expect(container.querySelector('[data-formula-rendered="katex"] .katex')).not.toBeNull();
  });

  it("同一文言の連続通知でも role=status が一旦クリアされて次フレームで再設定される", async () => {
    const sample1 = SAMPLE_GRAPHS[0];
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: sample1.title })).toBeTruthy();
    });

    const statusRegion = screen.getByRole("status");
    const fitButton = screen.getByRole("button", { name: "全体を表示" });

    fireEvent.click(fitButton);
    await waitFor(() => {
      expect(statusRegion.textContent).toBe("グラフ全体を表示しました");
    });

    // 2 回目の同一操作で一旦空文字へクリアされた後に再び同じ文言が設定される
    fireEvent.click(fitButton);
    expect(statusRegion.textContent).toBe("");
    await waitFor(() => {
      expect(statusRegion.textContent).toBe("グラフ全体を表示しました");
    });
  });

  it("モバイル幅では縦型予習リストが既定表示となり、グラフ切替・ショートカット（H/Esc）が動作する", async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = (query: string) =>
      ({
        matches: query === "(max-width: 767px)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;

    try {
      const sample1 = SAMPLE_GRAPHS[0];
      render(<App />);

      await waitFor(() => {
        expect(screen.getByRole("heading", { level: 1, name: sample1.title })).toBeTruthy();
        expect(screen.getByRole("region", { name: "学習進捗サマリ" })).toBeTruthy();
      });

      // サブツールバーの表示形式切替でグラフへ一時切替できる
      fireEvent.click(screen.getByRole("button", { name: "グラフ" }));
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "全体を表示" })).toBeTruthy();
      });

      // H で履歴パネルを開き、同期エリアへ到達可能、Esc で閉じる
      fireEvent.keyDown(window, { key: "h" });
      expect(screen.getByRole("complementary", { name: "履歴パネル" })).toBeTruthy();
      expect(screen.getByRole("region", { name: "Google Drive 同期" })).toBeTruthy();

      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("complementary", { name: "履歴パネル" })).toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("ノード選択・解除では Undo トーストを維持し、マップ切替時のみ破棄する", async () => {
    const sample1 = SAMPLE_GRAPHS[0];
    const sample2 = SAMPLE_GRAPHS[1];
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: sample1.title })).toBeTruthy();
    });

    act(() => {
      useUiStore.getState().showToast({
        id: "keep-toast",
        message: "線形代数を既知にしました",
        variant: "info",
        actionLabel: "元に戻す",
        actionType: "undo",
        undoRevision: useHistoryStore.getState().revision,
      });
    });

    // 同一マップ内のノード選択・解除では破棄されない
    act(() => {
      useUiStore.getState().selectNode("custom:multi_head_attention");
    });
    expect(useUiStore.getState().toast?.id).toBe("keep-toast");

    act(() => {
      useUiStore.getState().selectNode(null);
    });
    expect(useUiStore.getState().toast?.id).toBe("keep-toast");

    // 別マップへ切り替えたタイミングで破棄される
    await act(async () => {
      await useGraphStore.getState().selectGraph(sample2.id);
    });
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: sample2.title })).toBeTruthy();
      expect(useUiStore.getState().toast).toBeNull();
    });
  });
});
