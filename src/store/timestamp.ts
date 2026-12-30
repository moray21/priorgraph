/**
 * 前回タイムスタンプより厳密に新しい ISO 8601 UTC（ミリ秒3桁 .SSSZ）文字列を返す。
 * 同一ミリ秒内の連続操作・Undo/Redo でも LWW 判定キー updatedAt が逆転しないよう保証する。
 */
export function nextMonotonicIsoTimestamp(
  previousIso?: string | null,
  nowMs: number = Date.now(),
): string {
  let nextMs = nowMs;
  if (previousIso) {
    const prevMs = Date.parse(previousIso);
    if (!Number.isNaN(prevMs) && nextMs <= prevMs) {
      nextMs = prevMs + 1;
    }
  }
  return new Date(nextMs).toISOString();
}

/** 複数の ISO 8601 UTC 日時文字列のうち最も新しい値を返す（すべて空なら null） */
export function latestIsoTimestamp(...values: Array<string | null | undefined>): string | null {
  let latestValue: string | null = null;
  let latestMs = -Infinity;

  for (const value of values) {
    if (!value) {
      continue;
    }
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) {
      continue;
    }
    if (parsed > latestMs) {
      latestMs = parsed;
      latestValue = value;
    }
  }

  return latestValue;
}

export interface SerialQueue {
  /** タスクを直列キューへ積んで実行する。先行タスクが失敗しても後続は継続する。 */
  enqueue<T>(task: () => Promise<T>): Promise<T>;
}

/**
 * 同一ストアからの非同期 IndexedDB 書き込みを直列化する軽量キューを生成する。
 * 古い書き込みが遅れて新しい updatedAt のレコードを上書きするレースを防ぐ。
 */
export function createSerialQueue(): SerialQueue {
  let tail: Promise<void> = Promise.resolve();

  return {
    enqueue<T>(task: () => Promise<T>): Promise<T> {
      const result = tail.then(task);
      // 先行タスクの例外が後続キューを停止させないよう void 側で吸収する
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}
