// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalId } from "../../domain/schema";
import { PipelineError, type ExpandNodeResult } from "../../infra/pipeline";
import { db } from "../../store/db";
import { useGraphStore } from "../../store/graphStore";
import { useHistoryStore } from "../../store/historyStore";
import { useKnownStore } from "../../store/knownStore";
import { useSyncStore } from "../../store/syncStore";
import { useUiStore } from "../../store/uiStore";
import { NodeDetailPanel } from "./NodeDetailPanel";

async function seedGraphWithUnexpandedLeaf() {
  await useGraphStore.getState().createGraph({
    title: "展開テストマップ",
    mode: "concept",
    sourceMeta: { inputType: "keyword", rawInput: "テスト" },
    targetNodeId: "wd:Q1" as CanonicalId,
    nodes: [
      {
        id: "wd:Q1" as CanonicalId,
        label: "目標ノード",
        summary: "目標",
        whyNeeded: "目標",
        expanded: true,
        isTarget: true,
      },
      {
        id: "wiki:ja:注意機構" as CanonicalId,
        label: "注意機構",
        summary: "未展開ノード",
        whyNeeded: "前提",
        expanded: false,
        isTarget: false,
      },
    ],
    edges: [
      {
        id: "wiki:ja:注意機構->wd:Q1",
        source: "wiki:ja:注意機構" as CanonicalId,
        target: "wd:Q1" as CanonicalId,
        weight: 0.7,
        evidence: "refd",
      },
    ],
  });
}

describe("NodeDetailPanel lazy expansion", () => {
  beforeEach(async () => {
    await db.graphs.clear();
    await db.knownConcepts.clear();
    await db.apiCache.clear();
    await db.syncState.clear();
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    useUiStore.getState().reset();
  });

  afterEach(() => {
    cleanup();
  });

  it("expanded: true ノードではボタンを非表示にし、expanded: false ノードでは表示する", async () => {
    await seedGraphWithUnexpandedLeaf();

    useUiStore.getState().selectNode("wd:Q1" as CanonicalId);
    const { rerender } = render(<NodeDetailPanel onClose={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "さらに前提を展開" })).toBeNull();

    useUiStore.getState().selectNode("wiki:ja:注意機構" as CanonicalId);
    rerender(<NodeDetailPanel onClose={vi.fn()} />);
    expect(screen.getByRole("button", { name: "さらに前提を展開" })).toBeDefined();
  });

  it("展開成功時にノードをマージし、既知辞書の promoteCanonicalId と Undo トーストを呼ぶ", async () => {
    await seedGraphWithUnexpandedLeaf();
    await useKnownStore.getState().markKnown({
      canonicalId: "wiki:ja:注意機構" as CanonicalId,
      label: "注意機構",
    });

    const expandMock = vi.fn(async (): Promise<ExpandNodeResult> => ({
      parentNodeId: "wiki:ja:注意機構" as CanonicalId,
      newNodes: [
        {
          id: "wd:Q82571" as CanonicalId,
          label: "線形代数",
          summary: "基礎",
          whyNeeded: "前提",
          expanded: false,
          isTarget: false,
        },
      ],
      newEdges: [
        {
          id: "wd:Q82571->wiki:ja:注意機構",
          source: "wd:Q82571" as CanonicalId,
          target: "wiki:ja:注意機構" as CanonicalId,
          weight: 0.6,
          evidence: "refd",
        },
      ],
      addedNodeCount: 1,
      partialFailure: false,
      warnings: [],
      promotions: [
        {
          oldId: "wiki:ja:注意機構" as CanonicalId,
          newId: "wd:Q1039404" as CanonicalId,
          label: "注意機構",
        },
      ],
    }));

    useUiStore.getState().selectNode("wiki:ja:注意機構" as CanonicalId);
    render(<NodeDetailPanel onClose={vi.fn()} expandNode={expandMock} />);

    fireEvent.click(screen.getByRole("button", { name: "さらに前提を展開" }));

    await waitFor(() => {
      expect(useGraphStore.getState().activeGraph?.nodes).toHaveLength(3);
      expect(useUiStore.getState().toast?.variant).toBe("success");
    });
    expect(
      useGraphStore.getState().activeGraph?.nodes.find((node) => node.id === "wiki:ja:注意機構")
        ?.expanded,
    ).toBe(true);
    expect(useKnownStore.getState().concepts["wd:Q1039404" as CanonicalId]?.aliases).toContain(
      "wiki:ja:注意機構",
    );
    expect(useUiStore.getState().toast?.actionType).toBe("undo");
  });

  it("完全失敗時は expanded: false を維持しエラートーストを出す", async () => {
    await seedGraphWithUnexpandedLeaf();
    const expandMock = vi.fn(async () => {
      throw new PipelineError({
        code: "network_error",
        message: "通信に失敗しました。",
      });
    });

    useUiStore.getState().selectNode("wiki:ja:注意機構" as CanonicalId);
    render(<NodeDetailPanel onClose={vi.fn()} expandNode={expandMock} />);

    fireEvent.click(screen.getByRole("button", { name: "さらに前提を展開" }));

    await waitFor(() => {
      expect(useUiStore.getState().toast?.variant).toBe("error");
    });
    expect(
      useGraphStore.getState().activeGraph?.nodes.find((node) => node.id === "wiki:ja:注意機構")
        ?.expanded,
    ).toBe(false);
  });

  it("追加候補 0 件の場合は expanded: true に更新し info トーストを出す", async () => {
    await seedGraphWithUnexpandedLeaf();
    const expandMock = vi.fn(async (): Promise<ExpandNodeResult> => ({
      parentNodeId: "wiki:ja:注意機構" as CanonicalId,
      newNodes: [],
      newEdges: [],
      addedNodeCount: 0,
      partialFailure: false,
      warnings: [],
      promotions: [],
    }));

    useUiStore.getState().selectNode("wiki:ja:注意機構" as CanonicalId);
    render(<NodeDetailPanel onClose={vi.fn()} expandNode={expandMock} />);

    fireEvent.click(screen.getByRole("button", { name: "さらに前提を展開" }));

    await waitFor(() => {
      expect(useUiStore.getState().toast?.variant).toBe("info");
    });
    expect(
      useGraphStore.getState().activeGraph?.nodes.find((node) => node.id === "wiki:ja:注意機構")
        ?.expanded,
    ).toBe(true);
  });

  it("遅延展開中に別マップへ切り替えると中断され、切替先ボタン有効維持・古いエラートースト抑止となる", async () => {
    await seedGraphWithUnexpandedLeaf();
    const mapB = await useGraphStore.getState().createGraph(
      {
        title: "切替先マップ",
        mode: "concept",
        sourceMeta: { inputType: "keyword", rawInput: "B" },
        targetNodeId: "wd:Q2" as CanonicalId,
        nodes: [
          {
            id: "wd:Q2" as CanonicalId,
            label: "B目標",
            summary: "s",
            whyNeeded: "w",
            expanded: true,
            isTarget: true,
          },
          {
            id: "custom:b_leaf" as CanonicalId,
            label: "B末端",
            summary: "s",
            whyNeeded: "w",
            expanded: false,
            isTarget: false,
          },
        ],
        edges: [
          {
            id: "custom:b_leaf->wd:Q2",
            source: "custom:b_leaf" as CanonicalId,
            target: "wd:Q2" as CanonicalId,
            weight: 0.5,
            evidence: "refd",
          },
        ],
      },
      { activate: false },
    );

    let capturedSignal: AbortSignal | undefined;
    let rejectMapA: ((error: Error) => void) | undefined;
    const expandMock = vi.fn(
      (_graph, _nodeId, options?: { signal?: AbortSignal }): Promise<ExpandNodeResult> => {
        capturedSignal = options?.signal;
        return new Promise((_resolve, reject) => {
          rejectMapA = reject;
        });
      },
    );

    useUiStore.getState().selectNode("wiki:ja:注意機構" as CanonicalId);
    render(<NodeDetailPanel onClose={vi.fn()} expandNode={expandMock} />);

    fireEvent.click(screen.getByRole("button", { name: "さらに前提を展開" }));
    expect(capturedSignal?.aborted).toBe(false);

    // マップ B へ切替・未展開ノード選択
    await useGraphStore.getState().selectGraph(mapB.id);
    useUiStore.getState().selectNode("custom:b_leaf" as CanonicalId);

    await waitFor(() => {
      expect(capturedSignal?.aborted).toBe(true);
    });
    expect(screen.getByRole("button", { name: "さらに前提を展開" }).hasAttribute("disabled")).toBe(
      false,
    );

    // マップ A の失敗が遅れて届いてもマップ B にエラートーストを出さない
    rejectMapA?.(new PipelineError({ code: "network_error", message: "古いマップの失敗" }));
    await Promise.resolve();
    await Promise.resolve();

    expect(useUiStore.getState().toast).toBeNull();
  });
});
