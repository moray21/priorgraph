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

  it("履歴タブでインライン確認付きマップ削除（キャンセル・アクティブ切替・tombstone・全削除空状態）が動作する", async () => {
    const onAnnounce = vi.fn();
    useUiStore.getState().openHistoryPanel("graphs");
    render(<RightPanelDrawer onAnnounce={onAnnounce} />);

    // 削除ボタンで確認 UI が開き、キャンセルで閉じられる（削除されない）
    fireEvent.click(screen.getByRole("button", { name: `削除: ${transformer.title}` }));
    const confirmGroup = screen.getByRole("group", { name: `${transformer.title}の削除確認` });
    fireEvent.click(within(confirmGroup).getByRole("button", { name: "キャンセル" }));
    expect(screen.queryByRole("group", { name: `${transformer.title}の削除確認` })).toBeNull();
    expect(useGraphStore.getState().graphs).toHaveLength(2);

    // 再度削除 → 確定すると tombstone 保存・dirty 登録・残りマップへ自動切替・ライブリージョン通知
    fireEvent.click(screen.getByRole("button", { name: `削除: ${transformer.title}` }));
    const confirmAgain = screen.getByRole("group", { name: `${transformer.title}の削除確認` });
    fireEvent.click(within(confirmAgain).getByRole("button", { name: "削除する" }));

    await waitFor(() => {
      expect(useGraphStore.getState().graphs).toHaveLength(1);
      expect(useGraphStore.getState().activeGraphId).toBe(grover.id);
      expect(useSyncStore.getState().dirtyGraphIds).toContain(transformer.id);
      expect(onAnnounce).toHaveBeenCalledWith(`${transformer.title}を削除しました`);
    });
    const deletedRecord = await db.graphs.get(transformer.id);
    expect(deletedRecord?.deletedAt).toBeTruthy();

    // 最後の 1 件も削除すると空状態になり、tombstone が残るため再シードされない
    fireEvent.click(screen.getByRole("button", { name: `削除: ${grover.title}` }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));

    await waitFor(() => {
      expect(useGraphStore.getState().graphs).toHaveLength(0);
      expect(useGraphStore.getState().activeGraphId).toBeNull();
      expect(screen.getByText("保存済みのマップはありません。")).toBeTruthy();
    });
    expect((await db.graphs.get(grover.id))?.deletedAt).toBeTruthy();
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

  it("前提/依存ボタンで別ノードへ移動した際にフォーカスが見出し h3 へ移る", async () => {
    useUiStore.getState().selectNode("custom:scaled_dot_product_attention");
    render(<RightPanelDrawer />);

    const prereqButton = screen.getByRole("button", { name: /Softmax 関数/ });
    prereqButton.focus();
    fireEvent.click(prereqButton);

    await waitFor(() => {
      const nextHeading = screen.getByRole("heading", { level: 3, name: "Softmax 関数" });
      expect(nextHeading.getAttribute("tabindex")).toBe("-1");
      expect(document.activeElement).toBe(nextHeading);
      expect(document.activeElement).not.toBe(document.body);
    });
  });

  it("Markdown コピーがアンマウント後や連続クリック時に遅延解決しても古い結果やタイマーが反映されない", async () => {
    const resolvers: Array<(value: void) => void> = [];
    const rejecters: Array<(reason?: unknown) => void> = [];
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          resolvers.push(resolve);
          rejecters.push(reject);
        }),
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const originalExecCommand = document.execCommand;
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    const onAnnounce = vi.fn();
    useUiStore.getState().selectNode("custom:scaled_dot_product_attention");
    render(<RightPanelDrawer onAnnounce={onAnnounce} />);

    try {
      const copyButton = screen.getByRole("button", { name: "Markdown コピー" });

      // 連続クリック: 2 回目（成功）が先に解決し、1 回目（失敗）が後から解決する
      fireEvent.click(copyButton);
      fireEvent.click(copyButton);
      expect(writeText).toHaveBeenCalledTimes(2);

      await act(async () => {
        resolvers[1](undefined);
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "コピーしました" })).toBeTruthy();
      });
      expect(onAnnounce).toHaveBeenCalledTimes(1);
      expect(onAnnounce).toHaveBeenLastCalledWith(
        "Scaled Dot-Product Attentionの詳細を Markdown 形式でコピーしました",
      );

      await act(async () => {
        rejecters[0](new Error("stale failure"));
        await Promise.resolve();
      });
      expect(screen.getByRole("button", { name: "コピーしました" })).toBeTruthy();
      expect(onAnnounce).toHaveBeenCalledTimes(1);

      // コピー Promise 解決前にパネルを閉じて（アンマウントして）から解決しても通知・タイマー登録を行わない
      onAnnounce.mockClear();
      setTimeoutSpy.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "コピーしました" }));
      expect(writeText).toHaveBeenCalledTimes(3);

      fireEvent.click(screen.getByRole("button", { name: "ノード詳細パネルを閉じる" }));
      expect(useUiStore.getState().rightPanel).toBe("closed");

      await act(async () => {
        resolvers[2](undefined);
        await Promise.resolve();
      });
      expect(onAnnounce).not.toHaveBeenCalled();
      expect(setTimeoutSpy.mock.calls.filter((call) => call[1] === 2000)).toHaveLength(0);
    } finally {
      Object.defineProperty(document, "execCommand", {
        configurable: true,
        value: originalExecCommand,
      });
    }
  });

  it("履歴・既知辞書タブの aria-controls とタブパネル id が正しく紐づけられている", () => {
    useUiStore.getState().openHistoryPanel("graphs");
    const { container } = render(<RightPanelDrawer />);

    const graphsTab = screen.getByRole("tab", { name: /保存済みマップ/ });
    const knownTab = screen.getByRole("tab", { name: /既知辞書/ });

    expect(graphsTab.getAttribute("aria-controls")).toBe("history-tabpanel-graphs");
    expect(knownTab.getAttribute("aria-controls")).toBe("history-tabpanel-known");

    const graphsPanel = container.querySelector("#history-tabpanel-graphs");
    const knownPanel = container.querySelector("#history-tabpanel-known");
    expect(graphsPanel?.getAttribute("role")).toBe("tabpanel");
    expect(graphsPanel?.getAttribute("aria-labelledby")).toBe("history-tab-graphs");
    expect(knownPanel?.getAttribute("role")).toBe("tabpanel");
    expect(knownPanel?.getAttribute("aria-labelledby")).toBe("history-tab-known");
  });

  it("パネル開閉時にフォーカスがパネルへ移動・閉鎖時にトリガーへ復帰し、モバイル用クラスと同期エリアを備える", () => {
    const triggerButton = document.createElement("button");
    triggerButton.textContent = "トリガー";
    document.body.append(triggerButton);
    triggerButton.focus();

    try {
      render(<RightPanelDrawer />);

      act(() => {
        useUiStore.getState().openHistoryPanel("graphs");
      });
      const historyAside = screen.getByRole("complementary", { name: "履歴パネル" });
      expect(document.activeElement).toBe(historyAside);
      expect(historyAside.className).toContain("w-full");
      expect(historyAside.className).not.toContain("max-w-sm");
      expect(screen.getByRole("region", { name: "Google Drive 同期" })).toBeTruthy();

      act(() => {
        useUiStore.getState().selectNode("custom:scaled_dot_product_attention");
      });
      const detailAside = screen.getByRole("complementary", { name: "ノード詳細パネル" });
      expect(detailAside.className).toContain("bottom-0");
      expect(detailAside.className).toContain("max-h-[85dvh]");

      fireEvent.click(screen.getByRole("button", { name: "ノード詳細パネルを閉じる" }));
      expect(useUiStore.getState().rightPanel).toBe("closed");
      expect(document.activeElement).toBe(triggerButton);
    } finally {
      triggerButton.remove();
    }
  });
});
