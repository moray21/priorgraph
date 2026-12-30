import type {
  LayoutEdgeInput,
  LayoutNodeInput,
  LayoutOptions,
  LayoutResult,
  LayoutWorkerRequest,
  LayoutWorkerResponse,
} from "./layoutTypes";

/** Worker の error イベント最小型 */
export interface WorkerErrorEventLike {
  message?: string;
  error?: unknown;
}

/** ブラウザ Worker とテスト用モック Worker の共通インターフェース */
export interface WorkerLike {
  postMessage(message: LayoutWorkerRequest): void;
  addEventListener(
    type: "message",
    listener: (event: { data: LayoutWorkerResponse }) => void,
  ): void;
  addEventListener(type: "error", listener: (event: WorkerErrorEventLike) => void): void;
  addEventListener(type: "messageerror", listener: () => void): void;
  removeEventListener(
    type: "message",
    listener: (event: { data: LayoutWorkerResponse }) => void,
  ): void;
  removeEventListener(type: "error", listener: (event: WorkerErrorEventLike) => void): void;
  removeEventListener(type: "messageerror", listener: () => void): void;
  terminate(): void;
}

/** レイアウト計算リクエストの入力 */
export interface LayoutRequestInput {
  nodes: LayoutNodeInput[];
  edges: LayoutEdgeInput[];
  options?: LayoutOptions;
}

/** 世代管理付きレイアウトクライアントの公開インターフェース */
export interface LayoutClientLike {
  requestLayout(input: LayoutRequestInput): Promise<LayoutResult | null>;
  cancelPending(): void;
  dispose(): void;
  getLatestRequestId(): number;
}

/** クライアント生成オプション */
export interface CreateLayoutClientOptions {
  workerFactory?: () => WorkerLike;
  fallbackExecutor?: (request: LayoutWorkerRequest) => Promise<LayoutResult>;
}

interface PendingEntry {
  requestId: number;
  resolve: (value: LayoutResult | null) => void;
  reject: (reason?: unknown) => void;
}

function createDefaultWorker(): WorkerLike {
  return new Worker(new URL("./layout.worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as WorkerLike;
}

// ブラウザメインバンドルへの elkjs 重複同梱を避けるため、Worker 非対応環境でのみ遅延ロードする
async function defaultFallbackExecutor(request: LayoutWorkerRequest): Promise<LayoutResult> {
  const { computeElkLayout } = await import("./layoutEngine");
  return computeElkLayout(request);
}

/**
 * requestId 世代管理付きの ELK レイアウトクライアントを生成する。
 * 連続操作時は古いリクエストの結果を破棄し、null を返して呼び出し側での誤反映を防ぐ。
 */
export function createLayoutClient(options: CreateLayoutClientOptions = {}): LayoutClientLike {
  let latestRequestId = 0;
  let worker: WorkerLike | null = null;
  let pending: PendingEntry | null = null;
  const fallbackExecutor = options.fallbackExecutor ?? defaultFallbackExecutor;

  const canUseWorker = options.workerFactory !== undefined || typeof Worker !== "undefined";

  const settlePendingAsStale = (): void => {
    if (pending !== null) {
      const stale = pending;
      pending = null;
      stale.resolve(null);
    }
  };

  const handleWorkerMessage = (event: { data: LayoutWorkerResponse }): void => {
    const response = event.data;
    // 最新世代以外のレスポンスは必ず破棄する
    if (response.requestId !== latestRequestId || pending === null) {
      return;
    }
    if (pending.requestId !== response.requestId) {
      return;
    }

    const current = pending;
    pending = null;

    if (response.type === "success") {
      current.resolve(response.result);
    } else {
      current.reject(new Error(response.error));
    }
  };

  const teardownWorker = (): void => {
    if (worker === null) {
      return;
    }
    worker.removeEventListener("message", handleWorkerMessage);
    worker.removeEventListener("error", handleWorkerError);
    worker.removeEventListener("messageerror", handleWorkerMessageError);
    worker.terminate();
    worker = null;
  };

  const handleWorkerError = (event: WorkerErrorEventLike): void => {
    const error =
      event.error instanceof Error
        ? event.error
        : new Error(event.message || "レイアウト Worker でエラーが発生しました。");
    const current = pending;
    pending = null;
    // 異常終了した Worker への後続送信を防ぐため破棄し、次回リクエストで再生成させる
    teardownWorker();
    current?.reject(error);
  };

  const handleWorkerMessageError = (): void => {
    if (pending === null) {
      return;
    }
    const current = pending;
    pending = null;
    current.reject(new Error("レイアウト Worker からのメッセージ受信に失敗しました。"));
  };

  const ensureWorker = (): WorkerLike => {
    if (worker === null) {
      const factory = options.workerFactory ?? createDefaultWorker;
      worker = factory();
      worker.addEventListener("message", handleWorkerMessage);
      worker.addEventListener("error", handleWorkerError);
      worker.addEventListener("messageerror", handleWorkerMessageError);
    }
    return worker;
  };

  return {
    requestLayout(input: LayoutRequestInput): Promise<LayoutResult | null> {
      latestRequestId += 1;
      const requestId = latestRequestId;

      settlePendingAsStale();

      const request: LayoutWorkerRequest = {
        requestId,
        nodes: input.nodes,
        edges: input.edges,
        options: input.options,
      };

      if (canUseWorker) {
        const activeWorker = ensureWorker();
        return new Promise<LayoutResult | null>((resolve, reject) => {
          pending = { requestId, resolve, reject };
          try {
            activeWorker.postMessage(request);
          } catch (error) {
            if (pending?.requestId === requestId) {
              pending = null;
            }
            reject(error);
          }
        });
      }

      // Worker 非対応環境（Node/Vitest 等）ではフォールバック実行しつつ世代管理を維持する
      return new Promise<LayoutResult | null>((resolve, reject) => {
        pending = { requestId, resolve, reject };
        void (async () => {
          try {
            const result = await fallbackExecutor(request);
            if (requestId !== latestRequestId) {
              return;
            }
            if (pending?.requestId === requestId) {
              pending = null;
            }
            resolve(result);
          } catch (error) {
            if (requestId !== latestRequestId) {
              return;
            }
            if (pending?.requestId === requestId) {
              pending = null;
            }
            reject(error);
          }
        })();
      });
    },

    cancelPending(): void {
      latestRequestId += 1;
      settlePendingAsStale();
    },

    dispose(): void {
      latestRequestId += 1;
      settlePendingAsStale();
      teardownWorker();
    },

    getLatestRequestId(): number {
      return latestRequestId;
    },
  };
}
