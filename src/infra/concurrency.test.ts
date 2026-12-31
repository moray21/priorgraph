import { describe, expect, it } from "vitest";
import { runWithConcurrency } from "./concurrency";

describe("runWithConcurrency", () => {
  it("同時実行数が上限を超えず、入力順で結果を返す", async () => {
    const items = [1, 2, 3, 4, 5, 6, 7];
    let active = 0;
    let maxActive = 0;

    const results = await runWithConcurrency(items, 3, async (item) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, (8 - item) * 3));
      active -= 1;
      return item * 10;
    });

    expect(maxActive).toBeLessThanOrEqual(3);
    expect(maxActive).toBeGreaterThan(1);
    expect(results).toEqual([10, 20, 30, 40, 50, 60, 70]);
  });

  it("空配列は即座に空配列を返す", async () => {
    const results = await runWithConcurrency([], 3, async (value: number) => value);
    expect(results).toEqual([]);
  });

  it("無効な concurrency を指定すると例外を送出する", async () => {
    await expect(runWithConcurrency([1], 0, async (value) => value)).rejects.toThrow(
      "concurrency は 1 以上の整数である必要があります",
    );
  });

  it("途中で失敗した場合は未開始タスクを起動せずエラーを伝播する", async () => {
    const started: number[] = [];

    await expect(
      runWithConcurrency([1, 2, 3, 4, 5], 2, async (item) => {
        started.push(item);
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (item === 1) {
          throw new Error("boom");
        }
        return item;
      }),
    ).rejects.toThrow("boom");

    expect(started.length).toBeLessThan(5);
  });
});
