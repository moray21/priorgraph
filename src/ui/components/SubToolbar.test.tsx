// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildStudyPlan } from "../../domain/dag";
import { SAMPLE_GRAPHS } from "../../fixtures/sampleGraphs";
import { useGraphStore } from "../../store/graphStore";
import { useHistoryStore } from "../../store/historyStore";
import { useKnownStore } from "../../store/knownStore";
import { useSyncStore } from "../../store/syncStore";
import type { LayoutClientLike } from "../../workers/layoutClient";
import { SubToolbar } from "./SubToolbar";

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

describe("SubToolbar", () => {
  beforeEach(() => {
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    useGraphStore.getState().setLayoutClient(createNoopLayoutClient());
  });

  afterEach(() => {
    cleanup();
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
  });

  it("既知トグルに連動して現在マップ内の4状態件数と学習ルート件数が即座に更新される", async () => {
    const sample = SAMPLE_GRAPHS[0];
    useGraphStore.setState({
      graphs: [sample],
      activeGraphId: sample.id,
      activeGraph: sample,
      studyPlan: buildStudyPlan({
        nodes: sample.nodes,
        edges: sample.edges,
        targetNodeId: sample.targetNodeId,
        knownIds: new Set(),
      }),
      isHydrated: true,
    });

    const { container } = render(<SubToolbar />);
    expect(screen.getByText("全 11 件")).toBeTruthy();
    expect(screen.getByText("学習ルート 11 ステップ")).toBeTruthy();
    expect(container.querySelector('[data-count-status="pruned"]')?.textContent).toBe("枝刈り0");

    await useKnownStore.getState().toggleKnown({
      canonicalId: "custom:multi_head_attention",
      label: "Multi-Head Attention",
    });

    await waitFor(() => {
      expect(container.querySelector('[data-count-status="known"]')?.textContent).toBe("既知1");
      expect(container.querySelector('[data-count-status="pruned"]')?.textContent).toBe("枝刈り6");
      expect(container.querySelector('[data-count-status="unlearned"]')?.textContent).toBe(
        "未学習3",
      );
      expect(screen.getByText("学習ルート 4 ステップ")).toBeTruthy();
    });
  });

  it("表示範囲切替ボタンで layoutScope が切り替わり、レイアウトエラー表示が出る", async () => {
    const sample = SAMPLE_GRAPHS[0];
    useGraphStore.setState({
      graphs: [sample],
      activeGraphId: sample.id,
      activeGraph: sample,
      studyPlan: buildStudyPlan({
        nodes: sample.nodes,
        edges: sample.edges,
        targetNodeId: sample.targetNodeId,
        knownIds: new Set(),
      }),
      isHydrated: true,
      layoutError: "Worker テストエラー",
    });

    render(<SubToolbar />);
    const allButton = screen.getByRole("button", { name: "すべて表示" });
    const activeButton = screen.getByRole("button", { name: "学習対象のみ" });
    expect(allButton.getAttribute("aria-pressed")).toBe("true");
    expect(activeButton.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("alert").textContent).toContain("Worker テストエラー");

    fireEvent.click(activeButton);
    await waitFor(() => {
      expect(useGraphStore.getState().layoutScope).toBe("active");
      expect(activeButton.getAttribute("aria-pressed")).toBe("true");
      expect(allButton.getAttribute("aria-pressed")).toBe("false");
    });
  });

  it("モバイル表示時はリスト/グラフ切替を表示し、リスト選択中は状態件数サマリを隠して二重表示を防ぐ", async () => {
    const { useUiStore } = await import("../../store/uiStore");
    useUiStore.getState().reset();
    const sample = SAMPLE_GRAPHS[0];
    useGraphStore.setState({
      graphs: [sample],
      activeGraphId: sample.id,
      activeGraph: sample,
      studyPlan: buildStudyPlan({
        nodes: sample.nodes,
        edges: sample.edges,
        targetNodeId: sample.targetNodeId,
        knownIds: new Set(),
      }),
      isHydrated: true,
    });

    render(<SubToolbar isMobile={true} />);
    const listButton = screen.getByRole("button", { name: "リスト" });
    const graphButton = screen.getByRole("button", { name: "グラフ" });
    expect(listButton.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText("全 11 件")).toBeNull();

    fireEvent.click(graphButton);
    await waitFor(() => {
      expect(useUiStore.getState().mobileViewMode).toBe("graph");
      expect(screen.getByText("全 11 件")).toBeTruthy();
    });
    useUiStore.getState().reset();
  });
});
