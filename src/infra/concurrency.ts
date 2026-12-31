/** 外部 API 呼び出しのデフォルト同時実行数上限 */
export const DEFAULT_API_CONCURRENCY = 3;

/**
 * 同時実行数を上限以内に制限して非同期処理を並列実行し、入力順で結果を返す。
 * いずれかの処理が失敗した場合は未開始タスクの起動を止め、最初のエラーを拒否する。
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`concurrency は 1 以上の整数である必要があります: ${concurrency}`);
  }
  if (items.length === 0) {
    return [];
  }

  const results: R[] = Array.from({ length: items.length });
  const workerCount = Math.min(concurrency, items.length);
  let nextIndex = 0;
  let aborted = false;

  async function runWorker(): Promise<void> {
    while (!aborted) {
      const currentIndex = nextIndex;
      if (currentIndex >= items.length) {
        return;
      }
      nextIndex += 1;
      try {
        results[currentIndex] = await worker(items[currentIndex], currentIndex);
      } catch (error) {
        aborted = true;
        throw error;
      }
    }
  }

  const workers = Array.from({ length: workerCount }, () => runWorker());
  await Promise.all(workers);
  return results;
}
