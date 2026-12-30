import { computeElkLayout } from "./layoutEngine";
import type { LayoutResult, LayoutWorkerRequest, LayoutWorkerResponse } from "./layoutTypes";

/** tsconfig に WebWorker lib を追加せずに扱うための最小スコープ型 */
export interface WorkerScopeLike {
  postMessage(message: LayoutWorkerResponse): void;
  addEventListener(type: "message", listener: (event: { data: LayoutWorkerRequest }) => void): void;
}

/**
 * Worker スコープにレイアウト計算ハンドラを登録する。
 * requestId による世代管理で、連続リクエスト時の古い結果を送信せずに破棄する。
 */
export function attachLayoutWorker(
  scope: WorkerScopeLike,
  computeFn: (request: LayoutWorkerRequest) => Promise<LayoutResult> = computeElkLayout,
): void {
  let latestRequestId = 0;

  scope.addEventListener("message", (event) => {
    const request = event.data;
    if (request.requestId < latestRequestId) {
      return;
    }

    latestRequestId = request.requestId;

    void (async () => {
      try {
        const result = await computeFn(request);
        // 非同期計算中に新しいリクエストが到着していたら古い結果を破棄する
        if (request.requestId !== latestRequestId) {
          return;
        }
        scope.postMessage({
          type: "success",
          requestId: request.requestId,
          result,
        });
      } catch (error) {
        if (request.requestId !== latestRequestId) {
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        scope.postMessage({
          type: "error",
          requestId: request.requestId,
          error: message,
        });
      }
    })();
  });
}

// Node/Vitest 環境でモジュールを読み込んだ際の副作用を避けるため Worker 実行環境のみ自動登録する
const isWorkerRuntime =
  typeof self !== "undefined" &&
  typeof self.addEventListener === "function" &&
  typeof self.postMessage === "function";

if (isWorkerRuntime) {
  attachLayoutWorker(self as unknown as WorkerScopeLike);
}
