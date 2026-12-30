import { describe, expect, it } from "vitest";
import { buildStudyOrder } from "./studyOrder";

describe("buildStudyOrder", () => {
  it("前提知識の依存順にノードIDを並べる", () => {
    const nodes = [
      { id: "transformer", title: "Transformer", prerequisites: ["attention"] },
      { id: "linear-algebra", title: "線形代数", prerequisites: [] },
      { id: "attention", title: "Attention", prerequisites: ["linear-algebra"] },
    ];

    expect(buildStudyOrder(nodes)).toEqual(["linear-algebra", "attention", "transformer"]);
  });

  it("循環依存がある場合は例外を送出する", () => {
    const cyclicNodes = [
      { id: "a", title: "A", prerequisites: ["b"] },
      { id: "b", title: "B", prerequisites: ["a"] },
    ];

    expect(() => buildStudyOrder(cyclicNodes)).toThrow("循環依存");
  });

  it("ノード ID が重複している場合は例外を送出する", () => {
    const duplicateNodes = [
      { id: "a", title: "A1", prerequisites: [] },
      { id: "a", title: "A2", prerequisites: [] },
    ];

    expect(() => buildStudyOrder(duplicateNodes)).toThrow("重複");
  });
});
