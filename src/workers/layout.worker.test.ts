import { describe, expect, it, vi } from "vitest";
import { attachLayoutWorker, type WorkerScopeLike } from "./layout.worker";
import { createLayoutClient, type WorkerErrorEventLike, type WorkerLike } from "./layoutClient";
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
  private readonly messageListeners = new Set<(event: { data: LayoutWorkerResponse }) => void>();
  private readonly errorListeners = new Set<(event: WorkerErrorEventLike) => void>();
  private readonly messageErrorListeners = new Set<() => void>();

  postMessage(message: LayoutWorkerRequest): void {
    this.posted.push(message);
  }

  addEventListener(
    type: "message",
    listener: (event: { data: LayoutWorkerResponse }) => void,
  ): void;
  addEventListener(type: "error", listener: (event: WorkerErrorEventLike) => void): void;
  addEventListener(type: "messageerror", listener: () => void): void;
  addEventListener(
    type: "message" | "error" | "messageerror",
    listener:
      | ((event: { data: LayoutWorkerResponse }) => void)
      | ((event: WorkerErrorEventLike) => void)
      | (() => void),
  ): void {
    if (type === "message") {
      this.messageListeners.add(listener as (event: { data: LayoutWorkerResponse }) => void);
    } else if (type === "error") {
      this.errorListeners.add(listener as (event: WorkerErrorEventLike) => void);
    } else {
      this.messageErrorListeners.add(listener as () => void);
    }
  }

  removeEventListener(
    type: "message",
    listener: (event: { data: LayoutWorkerResponse }) => void,
  ): void;
  removeEventListener(type: "error", listener: (event: WorkerErrorEventLike) => void): void;
  removeEventListener(type: "messageerror", listener: () => void): void;
  removeEventListener(
    type: "message" | "error" | "messageerror",
    listener:
      | ((event: { data: LayoutWorkerResponse }) => void)
      | ((event: WorkerErrorEventLike) => void)
      | (() => void),
  ): void {
    if (type === "message") {
      this.messageListeners.delete(listener as (event: { data: LayoutWorkerResponse }) => void);
    } else if (type === "error") {
      this.errorListeners.delete(listener as (event: WorkerErrorEventLike) => void);
    } else {
      this.messageErrorListeners.delete(listener as () => void);
    }
  }

  getListenerCount(): number {
    return this.messageListeners.size + this.errorListeners.size + this.messageErrorListeners.size;
  }

  terminate(): void {
    this.terminated = true;
    this.messageListeners.clear();
    this.errorListeners.clear();
    this.messageErrorListeners.clear();
  }

  emit(response: LayoutWorkerResponse): void {
    for (const listener of this.messageListeners) {
      listener({ data: response });
    }
  }

  emitError(event: WorkerErrorEventLike): void {
    for (const listener of this.errorListeners) {
      listener(event);
    }
  }

  emitMessageError(): void {
    for (const listener of this.messageErrorListeners) {
      listener();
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

  it("Worker の error イベント発生時に reject・破棄され次回リクエストで再生成される", async () => {
    const workers: MockWorker[] = [];
    const client = createLayoutClient({
      workerFactory: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      },
    });

    const p1 = client.requestLayout({ nodes: [{ id: "custom:a" }], edges: [] });
    expect(workers).toHaveLength(1);
    expect(workers[0].getListenerCount()).toBe(3);

    workers[0].emitError({ message: "Worker script crashed" });
    await expect(p1).rejects.toThrow("Worker script crashed");
    expect(workers[0].terminated).toBe(true);
    expect(workers[0].getListenerCount()).toBe(0);

    // 壊れた Worker は破棄済みなので次回リクエストで新 Worker が生成される
    const p2 = client.requestLayout({ nodes: [{ id: "custom:a" }], edges: [] });
    expect(workers).toHaveLength(2);
    workers[1].emit({ type: "success", requestId: 2, result: makeResult(2, 40) });
    await expect(p2).resolves.toEqual(makeResult(2, 40));

    client.dispose();
    expect(workers[1].terminated).toBe(true);
    expect(workers[1].getListenerCount()).toBe(0);
  });

  it("Worker の messageerror イベント発生時に pending を reject しハングさせない", async () => {
    const worker = new MockWorker();
    const client = createLayoutClient({ workerFactory: () => worker });

    const p1 = client.requestLayout({ nodes: [{ id: "custom:a" }], edges: [] });
    worker.emitMessageError();
    await expect(p1).rejects.toThrow("レイアウト Worker からのメッセージ受信に失敗しました。");

    // 次のリクエストもそのまま継続できる
    const p2 = client.requestLayout({ nodes: [{ id: "custom:a" }], edges: [] });
    worker.emit({ type: "success", requestId: 2, result: makeResult(2, 60) });
    await expect(p2).resolves.toEqual(makeResult(2, 60));

    client.dispose();
    expect(worker.getListenerCount()).toBe(0);
  });

  it("Worker 非対応環境で fallbackExecutor 省略時は動的 import フォールバックで ELK レイアウト結果を返す", async () => {
    const client = createLayoutClient();
    const result = await client.requestLayout({
      nodes: [{ id: "custom:base" }, { id: "custom:target" }],
      edges: [{ id: "e1", source: "custom:base", target: "custom:target" }],
    });

    expect(result).not.toBeNull();
    expect(result?.requestId).toBe(1);
    expect(result?.nodes["custom:base"].x).toBeLessThan(result!.nodes["custom:target"].x);
    client.dispose();
  });
});
