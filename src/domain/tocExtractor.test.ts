import { describe, expect, it } from "vitest";
import samples from "../fixtures/extractor/samples.json";
import { pruneKnownByReverseBfs } from "./dag";
import { PrerequisiteEdgeSchema } from "./schema";
import { buildTocOrderIndex, buildTocPrerequisiteDag, parseBookToc } from "./tocExtractor";

describe("parseBookToc", () => {
  it("章番号・ページ番号・非概念セクションを除去して階層と順序を保持する", () => {
    const entries = parseBookToc(samples.technicalBookToc);
    const titles = entries.map((e) => e.title);

    expect(titles).not.toContain("まえがき");
    expect(titles).not.toContain("参考文献");
    expect(titles).not.toContain("索引");
    expect(titles).not.toContain("あとがき");
    expect(titles[0]).toBe("確率論の基礎");
    expect(titles[1]).toBe("条件付き確率とベイズの定理");
    expect(entries[1]?.level).toBe(1);
    expect(entries[1]?.parentId).toBe(entries[0]?.canonicalId);

    const orderIndex = buildTocOrderIndex(entries);
    expect(orderIndex.get(entries[0].canonicalId)).toBe(0);
    expect(orderIndex.get(entries[entries.length - 1].canonicalId)).toBe(entries.length - 1);
  });
});

describe("buildTocPrerequisiteDag", () => {
  it("技術書目次から孤立ノードのない正規化済み前提 DAG（toc_order）を構築する", () => {
    const entries = parseBookToc(samples.technicalBookToc);
    const dag = buildTocPrerequisiteDag(entries, { bookTitle: "深層学習の理論と実装" });

    expect(dag.nodes.length).toBe(entries.length + 1);
    expect(dag.edges.length).toBeGreaterThanOrEqual(entries.length);
    expect(dag.edges.every((e) => e.evidence === "toc_order")).toBe(true);
    expect(dag.removedCycleEdges).toEqual([]);
    for (const edge of dag.edges) {
      expect(PrerequisiteEdgeSchema.safeParse(edge).success).toBe(true);
    }

    // 全章・全節が書籍タイトルの目標ノードから逆方向 BFS で到達可能（孤立なし）
    const pruned = pruneKnownByReverseBfs({
      nodes: dag.nodes,
      edges: dag.edges,
      targetNodeId: dag.targetNodeId,
      knownIds: new Set(),
    });
    expect(pruned.prunedNodeIds.size).toBe(0);
    expect(pruned.activeNodeIds.size).toBe(dag.nodes.length);
  });

  it("refdConcepts を渡すと目次順ヒントが統合される", () => {
    const entries = parseBookToc("第1章 線形代数\n第2章 自己注意機構");
    const linearId = entries[0].canonicalId;
    const attnId = entries[1].canonicalId;

    const dag = buildTocPrerequisiteDag(entries, {
      refdConcepts: [
        { id: linearId, title: "線形代数", leadLinks: [], bodyLinks: [] },
        { id: attnId, title: "自己注意機構", leadLinks: [], bodyLinks: [] },
      ],
    });
    expect(dag.edges.some((e) => e.source === linearId && e.target === attnId)).toBe(true);
    expect(dag.edges.every((e) => e.evidence === "toc_order")).toBe(true);
  });

  it("空の目次では例外を送出する", () => {
    expect(() => buildTocPrerequisiteDag([])).toThrow();
  });
});
