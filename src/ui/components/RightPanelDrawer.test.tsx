// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { RightPanelDrawer } from "./RightPanelDrawer";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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

function seedStoresWithSamples() {
  const transformer = SAMPLE_GRAPHS[0];
  const grover = SAMPLE_GRAPHS[1];
  const studyPlan = buildStudyPlan({
    nodes: transformer.nodes,
    edges: transformer.edges,
    targetNodeId: transformer.targetNodeId,
    knownIds: new Set(),
  });
  useGraphStore.setState({
    graphs: [transformer, grover],
    activeGraphId: transformer.id,
    activeGraph: transformer,
    studyPlan,
    isHydrated: true,
  });
}

describe("RightPanelDrawer", () => {
  const transformer = SAMPLE_GRAPHS[0];
  const grover = SAMPLE_GRAPHS[1];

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
    await db.graphs.bulkPut([transformer, grover]);
    seedStoresWithSamples();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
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

  it("closed 時は何も描画せず、history と nodeDetail が排他表示される", () => {
    const { container } = render(<RightPanelDrawer />);
    expect(container.firstChild).toBeNull();

    act(() => {
      useUiStore.getState().openHistoryPanel("graphs");
    });
    expect(screen.getByRole("complementary", { name: "履歴パネル" })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: "ノード詳細パネル" })).toBeNull();

    act(() => {
      useUiStore.getState().selectNode("custom:scaled_dot_product_attention");
    });
    expect(screen.queryByRole("complementary", { name: "履歴パネル" })).toBeNull();
    expect(screen.getByRole("complementary", { name: "ノード詳細パネル" })).toBeTruthy();

    // 閉じるボタンで closed 状態へ戻る
    fireEvent.click(screen.getByRole("button", { name: "ノード詳細パネルを閉じる" }));
    expect(useUiStore.getState().rightPanel).toBe("closed");
    expect(container.firstChild).toBeNull();
  });

  it("履歴タブで検索・クリア・ピン留め・マップ切替（updatedAt 非更新）が動作する", async () => {
    const transformerStart = new RegExp(`^${escapeRegExp(transformer.title)}`);
    const groverStart = new RegExp(`^${escapeRegExp(grover.title)}`);
    const onAnnounce = vi.fn();
    useUiStore.getState().openHistoryPanel("graphs");
    render(<RightPanelDrawer onAnnounce={onAnnounce} />);

    const searchInput = screen.getByLabelText("保存済みマップを検索");
    fireEvent.change(searchInput, { target: { value: "Grover" } });
    expect(screen.queryByRole("button", { name: transformerStart })).toBeNull();
    expect(screen.getByRole("button", { name: groverStart })).toBeTruthy();

    // 一致なし → 検索をクリア
    fireEvent.change(searchInput, { target: { value: "存在しない論文" } });
    expect(screen.getByText("一致するマップが見つかりませんでした。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "検索をクリア" }));
    expect(screen.getByRole("button", { name: transformerStart })).toBeTruthy();

    // ピン留めするとピン留めセクションへ移動し、updatedAt と dirtyGraphIds が更新される
    fireEvent.click(screen.getByRole("button", { name: `ピン留め: ${grover.title}` }));
    await waitFor(() => {
      const pinnedSection = screen.getByRole("region", { name: "ピン留めしたマップ" });
      expect(within(pinnedSection).getByText(grover.title)).toBeTruthy();
      expect(useSyncStore.getState().dirtyGraphIds).toContain(grover.id);
      expect(onAnnounce).toHaveBeenCalledWith(`${grover.title}をピン留めしました`);
    });
    const groverUpdatedAfterPin = useGraphStore
      .getState()
      .graphs.find((g) => g.id === grover.id)?.updatedAt;
    expect(groverUpdatedAfterPin).not.toBe(grover.updatedAt);

    // マップ選択切替のみでは updatedAt が更新されない
    useSyncStore.setState({ dirtyGraphIds: [] });
    fireEvent.click(screen.getByRole("button", { name: groverStart }));
    await waitFor(() => {
      expect(useGraphStore.getState().activeGraphId).toBe(grover.id);
    });
    expect(useGraphStore.getState().activeGraph?.updatedAt).toBe(groverUpdatedAfterPin);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual([]);
  });

  it("既知辞書タブのキーボード切替・追加・詳細ジャンプ・未学習戻しが進捗バーとアクティブマップに即時反映される", async () => {
    const onAnnounce = vi.fn();
    useUiStore.getState().openHistoryPanel("graphs");
    const { container } = render(<RightPanelDrawer onAnnounce={onAnnounce} />);

    // 初期進捗バーは両マップとも 0%
    const getProgressValue = (graphId: string) =>
      container.querySelector(`[data-graph-progress="${graphId}"]`)?.getAttribute("aria-valuenow");
    expect(getProgressValue(transformer.id)).toBe("0");
    expect(getProgressValue(grover.id)).toBe("0");

    // タブを ArrowRight で既知辞書へ切り替え、ArrowLeft で戻せる
    const graphsTab = screen.getByRole("tab", { name: /保存済みマップ/ });
    const knownTab = screen.getByRole("tab", { name: /既知辞書/ });
    graphsTab.focus();
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowRight" });
    expect(useUiStore.getState().historyTab).toBe("known");
    expect(document.activeElement).toBe(knownTab);

    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowLeft" });
    expect(useUiStore.getState().historyTab).toBe("graphs");
    expect(document.activeElement).toBe(graphsTab);

    fireEvent.keyDown(screen.getByRole("tablist"), { key: "End" });
    expect(useUiStore.getState().historyTab).toBe("known");

    // 共通ノード「線形代数（行列積・内積）」を追加する
    const addInput = screen.getByLabelText("既知の概念を追加");
    fireEvent.change(addInput, { target: { value: "線形代数（行列積・内積）" } });
    fireEvent.click(screen.getByRole("button", { name: "追加" }));

    await waitFor(() => {
      expect(useKnownStore.getState().isKnown("wd:Q82571")).toBe(true);
      expect(onAnnounce).toHaveBeenCalledWith("線形代数（行列積・内積）を既知に追加しました");
    });

    // 両マップの進捗バーとアクティブマップ studyPlan が即時更新される
    expect(getProgressValue(transformer.id)).toBe("9");
    expect(getProgressValue(grover.id)).toBe("17");
    expect(useGraphStore.getState().studyPlan?.nodeStatuses.get("wd:Q82571")).toBe("known");

    // 検索フィルタとクリア
    const knownSearch = screen.getByLabelText("既知の概念を検索");
    fireEvent.change(knownSearch, { target: { value: "別概念" } });
    expect(screen.getByText("一致する既知概念が見つかりませんでした。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "検索をクリア" }));
    expect(screen.getByText("線形代数（行列積・内積）")).toBeTruthy();

    // 詳細ボタンでアクティブマップ内のノード詳細へ排他切替する
    fireEvent.click(screen.getByRole("button", { name: "線形代数（行列積・内積）の詳細を表示" }));
    expect(useUiStore.getState().rightPanel).toBe("nodeDetail");
    expect(useUiStore.getState().selectedNodeId).toBe("wd:Q82571");

    // 履歴の既知辞書タブへ戻り、未学習に戻す
    act(() => {
      useUiStore.getState().openHistoryPanel("known");
    });
    fireEvent.click(screen.getByRole("button", { name: "線形代数（行列積・内積）を未学習に戻す" }));

    await waitFor(() => {
      expect(useKnownStore.getState().isKnown("wd:Q82571")).toBe(false);
    });
    expect(getProgressValue(transformer.id)).toBe("0");
    expect(getProgressValue(grover.id)).toBe("0");
    expect(useGraphStore.getState().studyPlan?.nodeStatuses.get("wd:Q82571")).toBe("unlearned");
  });

  it("ノード詳細パネルで KaTeX 数式・前提/依存クリック移動・Markdown コピー成功/失敗が動作する", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const onAnnounce = vi.fn();
    useUiStore.getState().selectNode("custom:scaled_dot_product_attention");
    const { container } = render(<RightPanelDrawer onAnnounce={onAnnounce} />);

    // 要約・なぜ必要か・KaTeX 数式の表示確認
    expect(
      screen.getByRole("heading", { level: 3, name: "Scaled Dot-Product Attention" }),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { level: 4, name: "要約" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 4, name: "なぜ必要か" })).toBeTruthy();
    expect(container.querySelector('[data-formula-rendered="katex"] .katex')).not.toBeNull();

    // Markdown コピー成功
    fireEvent.click(screen.getByRole("button", { name: "Markdown コピー" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "コピーしました" })).toBeTruthy();
    });
    const calls = writeText.mock.calls as unknown as Array<[string]>;
    const copiedText = calls[0]?.[0] ?? "";
    expect(copiedText).toContain("## Scaled Dot-Product Attention");
    expect(copiedText).toContain("### 数式");
    expect(copiedText).toContain("### 前提知識");
    expect(copiedText).toContain("### 依存先");

    // 前提ノードクリックで Softmax 関数へ移動し、その数式が描画される
    fireEvent.click(screen.getByRole("button", { name: /Softmax 関数/ }));
    await waitFor(() => {
      expect(useUiStore.getState().selectedNodeId).toBe("wd:Q11190057");
      expect(screen.getByRole("heading", { level: 3, name: "Softmax 関数" })).toBeTruthy();
      expect(container.querySelector('[data-formula-rendered="katex"] .katex')).not.toBeNull();
    });

    // コピー失敗時はフォールバックも失敗させてエラーフィードバックを確認する
    writeText.mockRejectedValueOnce(new Error("permission denied"));
    const originalExecCommand = document.execCommand;
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    try {
      fireEvent.click(screen.getByRole("button", { name: "Markdown コピー" }));
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "コピーに失敗しました" })).toBeTruthy();
        expect(onAnnounce).toHaveBeenCalledWith("Markdown のコピーに失敗しました");
      });
    } finally {
      Object.defineProperty(document, "execCommand", {
        configurable: true,
        value: originalExecCommand,
      });
    }
  });
});
