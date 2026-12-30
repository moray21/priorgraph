import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConceptNode, PrerequisiteEdge } from "../domain/schema";
import type { LayoutClientLike, LayoutRequestInput } from "../workers/layoutClient";
import type { LayoutResult } from "../workers/layoutTypes";
import { PriorGraphDB, SYNC_STATE_SINGLETON_KEY } from "./db";
import { useGraphStore } from "./graphStore";
import { useHistoryStore } from "./historyStore";
import { useKnownStore } from "./knownStore";
import { useSyncStore } from "./syncStore";
import { redo, undo } from "./undoRedo";

function createTestDb(): PriorGraphDB {
  return new PriorGraphDB(`priorgraph_db_test_${crypto.randomUUID()}`);
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class ControlledLayoutClient implements LayoutClientLike {
  public readonly requests: Array<{
    requestId: number;
    input: LayoutRequestInput;
    deferred: ReturnType<typeof createDeferred<LayoutResult | null>>;
  }> = [];
  public disposedCount = 0;
  private latestId = 0;

  requestLayout(input: LayoutRequestInput): Promise<LayoutResult | null> {
    this.latestId += 1;
    const requestId = this.latestId;
    const deferred = createDeferred<LayoutResult | null>();
    this.requests.push({ requestId, input, deferred });
    return deferred.promise;
  }

  cancelPending(): void {
    this.latestId += 1;
  }

  dispose(): void {
    this.disposedCount += 1;
    this.latestId += 1;
  }

  getLatestRequestId(): number {
    return this.latestId;
  }

  resolveRequest(index: number, xOffset: number): void {
    const req = this.requests[index];
    const nodes: LayoutResult["nodes"] = {};
    for (const node of req.input.nodes) {
      nodes[node.id] = { id: node.id, x: xOffset, y: 0, width: 220, height: 76 };
    }
    req.deferred.resolve({
      requestId: req.requestId,
      nodes,
      edges: {},
      width: 400,
      height: 200,
    });
  }
}

function makeNode(id: ConceptNode["id"], label: string, isTarget = false): ConceptNode {
  return {
    id,
    label,
    summary: `${label}の要約`,
    whyNeeded: `${label}が必要な理由`,
    expanded: true,
    isTarget,
  };
}

function makeEdge(
  source: PrerequisiteEdge["source"],
  target: PrerequisiteEdge["target"],
  weight = 0.8,
): PrerequisiteEdge {
  return {
    id: `${source}->${target}`,
    source,
    target,
    weight,
    evidence: "manual",
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("useGraphStore & 統合 Undo/Redo（案A）", () => {
  let testDb: PriorGraphDB;
  let layoutClient: ControlledLayoutClient;

  beforeEach(() => {
    testDb = createTestDb();
    layoutClient = new ControlledLayoutClient();
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    useGraphStore.getState().setLayoutClient(layoutClient);
  });

  afterEach(async () => {
    useGraphStore.getState().reset();
    useKnownStore.getState().reset();
    useHistoryStore.getState().clearAll();
    useSyncStore.getState().reset();
    await testDb.delete();
  });

  it("createGraph で DAG 正規化・保存・dirty 登録され、selectGraph のみでは updatedAt が変化しない", async () => {
    const g1 = await useGraphStore.getState().createGraph(
      {
        title: "マップ1",
        mode: "concept",
        sourceMeta: { inputType: "keyword", rawInput: "Transformer" },
        targetNodeId: "custom:c",
        nodes: [
          makeNode("custom:a", "A"),
          makeNode("custom:b", "B"),
          makeNode("custom:c", "C", true),
        ],
        edges: [
          makeEdge("custom:a", "custom:b"),
          makeEdge("custom:b", "custom:c"),
          // 推移的に冗長なエッジ（normalizeDag で除去される）
          makeEdge("custom:a", "custom:c", 0.5),
        ],
      },
      { targetDb: testDb },
    );

    expect(g1.edges.map((e) => e.id)).toEqual(["custom:a->custom:b", "custom:b->custom:c"]);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual([g1.id]);

    const g2 = await useGraphStore.getState().createGraph(
      {
        title: "マップ2",
        mode: "paper",
        sourceMeta: { inputType: "doi", doi: "10.1000/test" },
        targetNodeId: "custom:x",
        nodes: [makeNode("custom:x", "X", true)],
        edges: [],
      },
      { activate: false, targetDb: testDb },
    );

    // 閲覧切替では updatedAt も dirtyGraphIds も変化しない
    const dirtyBeforeSelect = [...useSyncStore.getState().dirtyGraphIds];
    void useGraphStore.getState().selectGraph(g2.id);
    expect(useGraphStore.getState().activeGraphId).toBe(g2.id);
    expect(useGraphStore.getState().activeGraph?.updatedAt).toBe(g2.updatedAt);
    expect((await testDb.graphs.get(g2.id))?.updatedAt).toBe(g2.updatedAt);
    expect(useSyncStore.getState().dirtyGraphIds).toEqual(dirtyBeforeSelect);
  });

  it("既知トグル時に即座に枝刈り・ソートが再計算され、連続操作時の古いレイアウト結果が破棄される", async () => {
    await useGraphStore.getState().createGraph(
      {
        title: "線形代数〜Transformer",
        mode: "concept",
        sourceMeta: { inputType: "keyword" },
        targetNodeId: "custom:target",
        nodes: [
          makeNode("custom:base", "基礎"),
          makeNode("custom:mid", "中間"),
          makeNode("custom:target", "目標", true),
        ],
        edges: [makeEdge("custom:base", "custom:mid"), makeEdge("custom:mid", "custom:target")],
      },
      { targetDb: testDb },
    );

    expect(layoutClient.requests).toHaveLength(1);
    expect(useGraphStore.getState().studyPlan?.studyOrder).toEqual([
      "custom:base",
      "custom:mid",
      "custom:target",
    ]);

    // 1回目の既知トグル（中間を既知にする -> 基礎も枝刈りされる）
    await useKnownStore
      .getState()
      .toggleKnown({ canonicalId: "custom:mid", label: "中間" }, { targetDb: testDb });

    expect(useGraphStore.getState().studyPlan?.nodeStatuses.get("custom:mid")).toBe("known");
    expect(useGraphStore.getState().studyPlan?.nodeStatuses.get("custom:base")).toBe("pruned");
    expect(useGraphStore.getState().studyPlan?.studyOrder).toEqual(["custom:target"]);
    expect(layoutClient.requests).toHaveLength(2);

    // 2回目の既知トグル（中間を未学習へ戻す）
    await useKnownStore
      .getState()
      .toggleKnown({ canonicalId: "custom:mid", label: "中間" }, { targetDb: testDb });

    expect(useGraphStore.getState().studyPlan?.studyOrder).toEqual([
      "custom:base",
      "custom:mid",
      "custom:target",
    ]);
    expect(layoutClient.requests).toHaveLength(3);

    // 最新（index 2）を先に確定し、古い（index 0, 1）を後から返しても破棄される
    layoutClient.resolveRequest(2, 300);
    await flushMicrotasks();
    expect(useGraphStore.getState().layout?.requestId).toBe(3);
    expect(useGraphStore.getState().layout?.nodes["custom:target"].x).toBe(300);
    expect(useGraphStore.getState().isLayouting).toBe(false);

    layoutClient.resolveRequest(1, 200);
    layoutClient.resolveRequest(0, 100);
    await flushMicrotasks();

    expect(useGraphStore.getState().layout?.requestId).toBe(3);
    expect(useGraphStore.getState().layout?.nodes["custom:target"].x).toBe(300);
  });

  it("グラフ編集と既知トグルが混在しても時系列の逆順・正順で Undo/Redo でき LWW updatedAt と dirty が整合する", async () => {
    const initial = await useGraphStore.getState().createGraph(
      {
        title: "混在履歴テスト",
        mode: "concept",
        sourceMeta: { inputType: "keyword" },
        targetNodeId: "custom:target",
        nodes: [makeNode("custom:a", "A"), makeNode("custom:target", "目標", true)],
        edges: [makeEdge("custom:a", "custom:target")],
      },
      { targetDb: testDb },
    );

    // 初期作成直後の dirty フラグを同期済み想定でクリアし、Undo/Redo 時の再登録を検証する
    await useSyncStore.getState().clearDirtyFlags({ known: true, graphIds: [initial.id] }, testDb);

    // 1. グラフ編集（ノード B 追加）
    const afterAddNode = await useGraphStore
      .getState()
      .addNode(makeNode("custom:b", "B"), [], testDb);
    // 2. 既知トグル（A を既知化）
    await useKnownStore
      .getState()
      .toggleKnown({ canonicalId: "custom:a", label: "A" }, { targetDb: testDb });
    const knownAfterStep2 = await testDb.knownConcepts.get("custom:a");
    // 3. グラフ編集（B -> target エッジ追加）
    const afterAddEdge = await useGraphStore
      .getState()
      .addEdge(makeEdge("custom:b", "custom:target"), testDb);
    // 4. 既知トグル（B を既知化）
    await useKnownStore
      .getState()
      .toggleKnown({ canonicalId: "custom:b", label: "B" }, { targetDb: testDb });

    expect(useGraphStore.getState().studyPlan?.studyOrder).toEqual(["custom:target"]);

    // dirty を一旦クリアし、Undo 時に再登録されることを確認する
    await useSyncStore.getState().clearDirtyFlags({ known: true, graphIds: [initial.id] }, testDb);

    // Undo 1: 既知 B を未学習化（tombstone + 新 updatedAt + dirtyKnown）
    expect(await undo(testDb)).toBe(true);
    expect(useKnownStore.getState().isKnown("custom:b")).toBe(false);
    expect(useSyncStore.getState().dirtyKnown).toBe(true);
    expect(useGraphStore.getState().studyPlan?.studyOrder).toEqual(["custom:b", "custom:target"]);

    // Undo 2: B -> target エッジを削除（新 updatedAt + IndexedDB 再保存 + dirtyGraphIds 再登録）
    expect(await undo(testDb)).toBe(true);
    const graphAfterUndo2 = useGraphStore.getState().activeGraph!;
    expect(graphAfterUndo2.edges.map((e) => e.id)).toEqual(["custom:a->custom:target"]);
    expect(graphAfterUndo2.updatedAt > afterAddEdge!.updatedAt).toBe(true);
    expect((await testDb.graphs.get(initial.id))?.updatedAt).toBe(graphAfterUndo2.updatedAt);
    expect(useSyncStore.getState().dirtyGraphIds).toContain(initial.id);
    expect((await testDb.syncState.get(SYNC_STATE_SINGLETON_KEY))?.dirtyGraphIds).toContain(
      initial.id,
    );

    // Undo 3: 既知 A を未学習化（新しい updatedAt の tombstone が保存される）
    expect(await undo(testDb)).toBe(true);
    expect(useKnownStore.getState().isKnown("custom:a")).toBe(false);
    const knownAfterUndo3 = await testDb.knownConcepts.get("custom:a");
    expect(knownAfterUndo3?.deletedAt).not.toBeNull();
    expect(knownAfterUndo3!.updatedAt > knownAfterStep2!.updatedAt).toBe(true);

    // Undo 4: ノード B を削除（さらに新しい updatedAt）
    expect(await undo(testDb)).toBe(true);
    const graphAfterUndo4 = useGraphStore.getState().activeGraph!;
    expect(graphAfterUndo4.nodes.map((n) => n.id)).toEqual(["custom:a", "custom:target"]);
    expect(graphAfterUndo4.updatedAt > graphAfterUndo2.updatedAt).toBe(true);

    // これ以上 Undo できない
    expect(await undo(testDb)).toBe(false);

    // Redo 1〜4 で順方向に復元され、updatedAt が単調増加し続ける
    expect(await redo(testDb)).toBe(true);
    const graphAfterRedo1 = useGraphStore.getState().activeGraph!;
    expect(graphAfterRedo1.nodes.map((n) => n.id)).toEqual([
      "custom:a",
      "custom:target",
      "custom:b",
    ]);
    expect(graphAfterRedo1.updatedAt > afterAddNode!.updatedAt).toBe(true);
    expect(graphAfterRedo1.updatedAt > graphAfterUndo4.updatedAt).toBe(true);

    expect(await redo(testDb)).toBe(true);
    expect(useKnownStore.getState().isKnown("custom:a")).toBe(true);
    const knownAfterRedo2 = await testDb.knownConcepts.get("custom:a");
    expect(knownAfterRedo2?.deletedAt).toBeNull();
    expect(knownAfterRedo2!.updatedAt > knownAfterUndo3!.updatedAt).toBe(true);

    expect(await redo(testDb)).toBe(true);
    const graphAfterRedo3 = useGraphStore.getState().activeGraph!;
    expect(graphAfterRedo3.edges.map((e) => e.id)).toEqual([
      "custom:a->custom:target",
      "custom:b->custom:target",
    ]);
    expect(graphAfterRedo3.updatedAt > graphAfterRedo1.updatedAt).toBe(true);

    expect(await redo(testDb)).toBe(true);
    expect(useKnownStore.getState().isKnown("custom:b")).toBe(true);
    expect(useGraphStore.getState().studyPlan?.studyOrder).toEqual(["custom:target"]);
    expect(await redo(testDb)).toBe(false);
  });

  it("Undo 後に新規の既知トグルを行うとグラフ側の zundo futureStates もクリアされる", async () => {
    await useGraphStore.getState().createGraph(
      {
        title: "分岐履歴テスト",
        mode: "concept",
        sourceMeta: { inputType: "keyword" },
        targetNodeId: "custom:target",
        nodes: [makeNode("custom:target", "目標", true)],
        edges: [],
      },
      { targetDb: testDb },
    );

    await useGraphStore.getState().addNode(makeNode("custom:a", "A"), [], testDb);
    expect(await undo(testDb)).toBe(true);
    expect(useGraphStore.temporal.getState().futureStates).toHaveLength(1);

    // 既知トグルを実行すると両方の未来履歴がクリアされる
    await useKnownStore
      .getState()
      .toggleKnown({ canonicalId: "custom:a", label: "A" }, { targetDb: testDb });

    expect(useHistoryStore.getState().future).toHaveLength(0);
    expect(useGraphStore.temporal.getState().futureStates).toHaveLength(0);
    expect(await redo(testDb)).toBe(false);
  });

  it("mergeExpandedSubgraph が未展開ノードを拡張して Undo 可能にマージする", async () => {
    const parent: ConceptNode = { ...makeNode("custom:parent", "親"), expanded: false };
    await useGraphStore.getState().createGraph(
      {
        title: "遅延展開テスト",
        mode: "concept",
        sourceMeta: { inputType: "keyword" },
        targetNodeId: "custom:target",
        nodes: [parent, makeNode("custom:target", "目標", true)],
        edges: [makeEdge("custom:parent", "custom:target")],
      },
      { targetDb: testDb },
    );

    const merged = await useGraphStore
      .getState()
      .mergeExpandedSubgraph(
        "custom:parent",
        [makeNode("custom:child", "子")],
        [makeEdge("custom:child", "custom:parent")],
        testDb,
      );

    expect(merged?.nodes.find((n) => n.id === "custom:parent")?.expanded).toBe(true);
    expect(merged?.nodes.some((n) => n.id === "custom:child")).toBe(true);
    expect(useGraphStore.getState().studyPlan?.studyOrder).toEqual([
      "custom:child",
      "custom:parent",
      "custom:target",
    ]);

    expect(await undo(testDb)).toBe(true);
    expect(
      useGraphStore.getState().activeGraph?.nodes.find((n) => n.id === "custom:parent")?.expanded,
    ).toBe(false);
    expect(useGraphStore.getState().activeGraph?.nodes.some((n) => n.id === "custom:child")).toBe(
      false,
    );
  });

  it("togglePinGraph / deleteGraph / removeNode(target拒否) が仕様通り動作する", async () => {
    const g1 = await useGraphStore.getState().createGraph(
      {
        title: "削除テスト",
        mode: "concept",
        sourceMeta: { inputType: "keyword" },
        targetNodeId: "custom:target",
        nodes: [makeNode("custom:target", "目標", true)],
        edges: [],
      },
      { targetDb: testDb },
    );

    const pinned = await useGraphStore.getState().togglePinGraph(g1.id, { targetDb: testDb });
    expect(pinned?.pinned).toBe(true);
    expect(useGraphStore.getState().activeGraph?.pinned).toBe(true);

    await expect(useGraphStore.getState().removeNode("custom:target", testDb)).rejects.toThrow(
      "到達目標ノードは削除できません。",
    );

    await useGraphStore.getState().deleteGraph(g1.id, { targetDb: testDb });
    expect(useGraphStore.getState().graphs).toHaveLength(0);
    expect(useGraphStore.getState().activeGraph).toBeNull();
    expect((await testDb.graphs.get(g1.id))?.deletedAt).not.toBeNull();
  });

  it("setLayoutClient と reset で旧クライアントの dispose() が呼ばれる", () => {
    const replacement = new ControlledLayoutClient();

    // 同一インスタンスの再設定では dispose しない
    useGraphStore.getState().setLayoutClient(layoutClient);
    expect(layoutClient.disposedCount).toBe(0);

    // 別インスタンスへの差し替えで旧クライアントを破棄する
    useGraphStore.getState().setLayoutClient(replacement);
    expect(layoutClient.disposedCount).toBe(1);
    expect(replacement.disposedCount).toBe(0);

    // reset で現在のクライアントを破棄する
    useGraphStore.getState().reset();
    expect(replacement.disposedCount).toBe(1);
  });

  it("updateNode は属性を更新しつつ targetNodeId と整合する isTarget を保護する", async () => {
    await useGraphStore.getState().createGraph(
      {
        title: "ノード更新テスト",
        mode: "concept",
        sourceMeta: { inputType: "keyword" },
        targetNodeId: "custom:target",
        nodes: [makeNode("custom:target", "目標", true)],
        edges: [],
      },
      { targetDb: testDb },
    );

    const updated = await useGraphStore.getState().updateNode(
      "custom:target",
      {
        label: "更新後の目標",
        summary: "新しい要約",
      },
      testDb,
    );

    const targetNode = updated?.nodes.find((node) => node.id === "custom:target");
    expect(targetNode?.label).toBe("更新後の目標");
    expect(targetNode?.summary).toBe("新しい要約");
    expect(targetNode?.isTarget).toBe(true);

    // 実行時に型チェックを回避して isTarget を渡しても保護される
    const tamperedPatch = {
      label: "再更新後の目標",
      isTarget: false,
    } as unknown as Parameters<ReturnType<typeof useGraphStore.getState>["updateNode"]>[1];
    const protectedGraph = await useGraphStore
      .getState()
      .updateNode("custom:target", tamperedPatch, testDb);
    expect(protectedGraph?.nodes.find((node) => node.id === "custom:target")?.isTarget).toBe(true);
  });

  it("setLayoutScope は切替直後に旧 layout を null へリセットし、新レイアウト解決後に反映する", async () => {
    await useGraphStore.getState().createGraph(
      {
        title: "スコープ切替レイアウトテスト",
        mode: "concept",
        sourceMeta: { inputType: "keyword" },
        targetNodeId: "custom:target",
        nodes: [makeNode("custom:a", "A"), makeNode("custom:target", "目標", true)],
        edges: [makeEdge("custom:a", "custom:target")],
      },
      { targetDb: testDb },
    );

    layoutClient.resolveRequest(0, 120);
    await flushMicrotasks();
    expect(useGraphStore.getState().layout?.requestId).toBe(1);

    const scopePromise = useGraphStore.getState().setLayoutScope("active");
    // 新スコープのレイアウト解決前は旧 layout が残らない
    expect(useGraphStore.getState().layoutScope).toBe("active");
    expect(useGraphStore.getState().layout).toBeNull();
    expect(useGraphStore.getState().isLayouting).toBe(true);

    layoutClient.resolveRequest(1, 240);
    await scopePromise;
    expect(useGraphStore.getState().layout?.requestId).toBe(2);
    expect(useGraphStore.getState().layout?.nodes["custom:target"].x).toBe(240);
    expect(useGraphStore.getState().isLayouting).toBe(false);
  });
});
