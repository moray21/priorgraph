import { describe, expect, it, vi } from "vitest";
import { attachLayoutWorker, type WorkerScopeLike } from "./layout.worker";
import { createLayoutClient, type WorkerLike } from "./layoutClient";
import { computeElkLayout } from "./layoutEngine";
import type { LayoutResult, LayoutWorkerRequest, LayoutWorkerResponse } from "./layoutTypes";

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeResult(requestId: number, x: number): LayoutResult {
  return {
    requestId,
    nodes: {
      "custom:a": { id: "custom:a", x, y: 0, width: 220, height: 76 },
    },
    edges: {},
    width: 220,
    height: 76,
  };
}

class MockWorker implements WorkerLike {
  public readonly posted: LayoutWorkerRequest[] = [];
  public terminated = false;
  private readonly listeners = new Set<(event: { data: LayoutWorkerResponse }) => void>();

  postMessage(message: LayoutWorkerRequest): void {
    this.posted.push(message);
  }

  addEventListener(
    _type: "message",
    listener: (event: { data: LayoutWorkerResponse }) => void,
  ): void {
    this.listeners.add(listener);
  }

  removeEventListener(
    _type: "message",
    listener: (event: { data: LayoutWorkerResponse }) => void,
  ): void {
    this.listeners.delete(listener);
  }

  terminate(): void {
    this.terminated = true;
    this.listeners.clear();
  }

  emit(response: LayoutWorkerResponse): void {
    for (const listener of this.listeners) {
      listener({ data: response });
    }
  }
}

class MockWorkerScope implements WorkerScopeLike {
  public readonly posted: LayoutWorkerResponse[] = [];
  private listener: ((event: { data: LayoutWorkerRequest }) => void) | null = null;

  postMessage(message: LayoutWorkerResponse): void {
    this.posted.push(message);
  }

  addEventListener(
    _type: "message",
    listener: (event: { data: LayoutWorkerRequest }) => void,
  ): void {
    this.listener = listener;
  }

  dispatch(request: LayoutWorkerRequest): void {
    this.listener?.({ data: request });
  }
}

describe("computeElkLayout", () => {
  it("空グラフでは空の結果を返す", async () => {
    const result = await computeElkLayout({ requestId: 1, nodes: [], edges: [] });
    expect(result).toEqual({
      requestId: 1,
      nodes: {},
      edges: {},
      width: 0,
      height: 0,
    });
  });

  it("layered / RIGHT 方向で前提ノードが依存先より左に配置されエッジ経路が生成される", async () => {
    const result = await computeElkLayout({
      requestId: 7,
      nodes: [{ id: "custom:base" }, { id: "custom:mid" }, { id: "custom:target" }],
      edges: [
        { id: "e1", source: "custom:base", target: "custom:mid" },
        { id: "e2", source: "custom:mid", target: "custom:target" },
      ],
    });

    expect(result.requestId).toBe(7);
    expect(result.nodes["custom:base"].x).toBeLessThan(result.nodes["custom:mid"].x);
    expect(result.nodes["custom:mid"].x).toBeLessThan(result.nodes["custom:target"].x);
    expect(result.edges.e1.points.length).toBeGreaterThanOrEqual(2);
    expect(result.edges.e2.points.length).toBeGreaterThanOrEqual(2);
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
  });

  it("未登録ノード参照エッジと自己ループを安全に無視する", async () => {
    const result = await computeElkLayout({
      requestId: 3,
      nodes: [{ id: "custom:a" }, { id: "custom:b" }],
      edges: [
        { id: "valid", source: "custom:a", target: "custom:b" },
        { id: "self", source: "custom:a", target: "custom:a" },
        { id: "missing", source: "custom:a", target: "custom:unknown" },
      ],
    });

    expect(Object.keys(result.edges)).toEqual(["valid"]);
    expect(result.nodes["custom:a"].x).toBeLessThan(result.nodes["custom:b"].x);
  });
});

describe("attachLayoutWorker", () => {
  it("古い requestId の入力を無視し、非同期計算中に追い抜かれた結果を送信しない", async () => {
    const scope = new MockWorkerScope();
    const d1 = createDeferred<LayoutResult>();
    const d2 = createDeferred<LayoutResult>();

    const computeFn = vi.fn((req: LayoutWorkerRequest) => {
      if (req.requestId === 1) {
        return d1.promise;
      }
      if (req.requestId === 2) {
        return d2.promise;
      }
      return Promise.resolve(makeResult(req.requestId, 0));
    });

    attachLayoutWorker(scope, computeFn);

    scope.dispatch({ requestId: 1, nodes: [{ id: "custom:a" }], edges: [] });
    scope.dispatch({ requestId: 2, nodes: [{ id: "custom:a" }], edges: [] });
    // 既に latestRequestId === 2 なので requestId === 1 は即時無視される
    scope.dispatch({ requestId: 1, nodes: [{ id: "custom:a" }], edges: [] });

    expect(computeFn).toHaveBeenCalledTimes(2);

    // requestId 2 が先に完了し、1 が後から完了しても送信されるのは 2 のみ
    d2.resolve(makeResult(2, 200));
    await Promise.resolve();
    await Promise.resolve();

    d1.resolve(makeResult(1, 100));
    await Promise.resolve();
    await Promise.resolve();

    expect(scope.posted).toEqual([
      {
        type: "success",
        requestId: 2,
        result: makeResult(2, 200),
      },
    ]);
  });

  it("計算エラー時も最新世代のみ error レスポンスを送信する", async () => {
    const scope = new MockWorkerScope();
    const d1 = createDeferred<LayoutResult>();
    const d2 = createDeferred<LayoutResult>();

    attachLayoutWorker(scope, (req) => (req.requestId === 1 ? d1.promise : d2.promise));

    scope.dispatch({ requestId: 1, nodes: [{ id: "custom:a" }], edges: [] });
    scope.dispatch({ requestId: 2, nodes: [{ id: "custom:a" }], edges: [] });

    d1.reject(new Error("古いエラー"));
    await Promise.resolve();
    await Promise.resolve();

    expect(scope.posted).toEqual([]);

    d2.reject(new Error("最新エラー"));
    await Promise.resolve();
    await Promise.resolve();

    expect(scope.posted).toEqual([
      {
        type: "error",
        requestId: 2,
        error: "最新エラー",
      },
    ]);
  });
});

describe("createLayoutClient", () => {
  it("モック Worker 応答が逆順に到着したとき古い requestId の結果を破棄する", async () => {
    const worker = new MockWorker();
    const client = createLayoutClient({ workerFactory: () => worker });

    const p1 = client.requestLayout({ nodes: [{ id: "custom:a" }], edges: [] });
    const p2 = client.requestLayout({ nodes: [{ id: "custom:a" }], edges: [] });

    expect(worker.posted.map((item) => item.requestId)).toEqual([1, 2]);
    expect(client.getLatestRequestId()).toBe(2);

    // 追い抜かれた request 1 の Promise は null で即時解決される
    await expect(p1).resolves.toBeNull();

    // 遅れて request 1 のメッセージが届いても破棄される
    worker.emit({ type: "success", requestId: 1, result: makeResult(1, 10) });
    worker.emit({ type: "success", requestId: 2, result: makeResult(2, 20) });

    await expect(p2).resolves.toEqual(makeResult(2, 20));

    client.dispose();
    expect(worker.terminated).toBe(true);
  });

  it("フォールバック実行時も古い世代の結果を破棄し cancelPending / dispose が安全に動く", async () => {
    const d1 = createDeferred<LayoutResult>();
    const d2 = createDeferred<LayoutResult>();
    const client = createLayoutClient({
      fallbackExecutor: (req) => (req.requestId === 1 ? d1.promise : d2.promise),
    });

    const p1 = client.requestLayout({ nodes: [{ id: "custom:a" }], edges: [] });
    const p2 = client.requestLayout({ nodes: [{ id: "custom:a" }], edges: [] });

    d2.resolve(makeResult(2, 250));
    d1.resolve(makeResult(1, 50));

    await expect(p1).resolves.toBeNull();
    await expect(p2).resolves.toEqual(makeResult(2, 250));

    const d3 = createDeferred<LayoutResult>();
    const client2 = createLayoutClient({
      fallbackExecutor: () => d3.promise,
    });
    const p3 = client2.requestLayout({ nodes: [{ id: "custom:a" }], edges: [] });
    client2.cancelPending();
    d3.resolve(makeResult(1, 999));

    await expect(p3).resolves.toBeNull();
    client2.dispose();
  });
});
