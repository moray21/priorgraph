// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildStudyPlan } from "../../domain/dag";
import { SAMPLE_GRAPHS } from "../../fixtures/sampleGraphs";
import { useGraphStore } from "../../store/graphStore";
import { useHistoryStore } from "../../store/historyStore";
import { useKnownStore } from "../../store/knownStore";
import { useSyncStore } from "../../store/syncStore";
import { useUiStore } from "../../store/uiStore";
import type { LayoutClientLike } from "../../workers/layoutClient";
import { GraphCanvas } from "./GraphCanvas";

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

describe("GraphCanvas", () => {
  beforeAll(() => {
    setupJsdomForReactFlow();
  });

  beforeEach(() => {
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    useUiStore.getState().reset();
    useGraphStore.getState().setLayoutClient(createImmediateLayoutClient());
  });

  afterEach(() => {
    cleanup();
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    useUiStore.getState().reset();
  });

  it("サンプルマップのノード描画・クリック選択・既知トグル枝刈り・ズームツールバーが動作する", async () => {
    const sample = SAMPLE_GRAPHS[0];
    const studyPlan = buildStudyPlan({
      nodes: sample.nodes,
      edges: sample.edges,
      targetNodeId: sample.targetNodeId,
      knownIds: new Set(),
    });
    const layout = {
      requestId: 1,
      nodes: Object.fromEntries(
        sample.nodes.map((node, index) => [
          node.id,
          { id: node.id, x: (4 - (node.depth ?? 0)) * 300, y: index * 90, width: 220, height: 76 },
        ]),
      ),
      edges: {},
      width: 1500,
      height: 1000,
    };

    useGraphStore.setState({
      graphs: [sample],
      activeGraphId: sample.id,
      activeGraph: sample,
      studyPlan,
      layout,
      isHydrated: true,
    });

    const onAnnounce = vi.fn();
    const { container } = render(
      <div style={{ width: 1000, height: 600 }}>
        <GraphCanvas onAnnounce={onAnnounce} />
      </div>,
    );

    const mhaNode = await waitFor(() => {
      const el = container.querySelector('[data-node-id="custom:multi_head_attention"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(mhaNode.getAttribute("data-node-status")).toBe("unlearned");

    // ノードクリックで選択され、右側詳細パネル表示状態へ切り替わる
    fireEvent.click(mhaNode);
    expect(useUiStore.getState().selectedNodeId).toBe("custom:multi_head_attention");
    expect(useUiStore.getState().rightPanel).toBe("nodeDetail");

    // 既知トグルボタンクリックで即座に known / pruned が反映される
    const toggleBtn = screen.getByRole("button", { name: "Multi-Head Attentionを既知にする" });
    fireEvent.click(toggleBtn);

    await waitFor(() => {
      expect(
        container
          .querySelector('[data-node-id="custom:multi_head_attention"]')
          ?.getAttribute("data-node-status"),
      ).toBe("known");
      expect(
        container
          .querySelector('[data-node-id="custom:scaled_dot_product_attention"]')
          ?.getAttribute("data-node-status"),
      ).toBe("pruned");
      expect(
        container
          .querySelector('[data-node-id="custom:word_embedding"]')
          ?.getAttribute("data-node-status"),
      ).toBe("unlearned");
    });

    // ズーム・フィットツールバー操作が例外なく実行できる
    expect(screen.getByRole("toolbar", { name: "キャンバス操作" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "ズームイン" }));
    fireEvent.click(screen.getByRole("button", { name: "ズームアウト" }));
    fireEvent.click(screen.getByRole("button", { name: "全体を表示" }));
    expect(onAnnounce).toHaveBeenCalledWith("グラフ全体を表示しました");
  });

  it("学習対象のみ表示で目標ノードを既知にすると完了オーバーレイが表示される", async () => {
    const sample = SAMPLE_GRAPHS[0];
    useGraphStore.setState({
      graphs: [sample],
      activeGraphId: sample.id,
      activeGraph: sample,
      layoutScope: "active",
      studyPlan: buildStudyPlan({
        nodes: sample.nodes,
        edges: sample.edges,
        targetNodeId: sample.targetNodeId,
        knownIds: new Set([sample.targetNodeId]),
      }),
      isHydrated: true,
    });

    render(
      <div style={{ width: 1000, height: 600 }}>
        <GraphCanvas />
      </div>,
    );

    expect(screen.getByText("すべての前提知識を習得済みです")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "すべて表示に戻す" }));
    await waitFor(() => {
      expect(useGraphStore.getState().layoutScope).toBe("all");
    });
  });
});
