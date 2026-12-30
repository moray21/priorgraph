// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    fireEvent.click(screen.getByRole("button", { name: new RegExp(sample2.title) }));
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 1, name: sample2.title })).toBeTruthy();
    });
    expect(useGraphStore.getState().activeGraph?.updatedAt).toBe(sample2.updatedAt);
    expect((await db.graphs.get(sample2.id))?.updatedAt).toBe(sample2.updatedAt);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual([]);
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
});
