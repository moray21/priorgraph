import { describe, expect, it } from "vitest";
import {
  buildStudyPlan,
  kahnTopologicalSort,
  normalizeDag,
  pruneKnownByReverseBfs,
  removeCycles,
  transitiveReduction,
} from "./dag";
import type { CanonicalId, ConceptNode, PrerequisiteEdge } from "./schema";

/** ConceptNode 互換のテストノードを生成するヘルパー */
function makeNode(id: CanonicalId, label: string = id, isTarget = false): ConceptNode {
  return {
    id,
    label,
    summary: `${label} の要約`,
    whyNeeded: `${label} が必要`,
    expanded: true,
    isTarget,
  };
}

/** PrerequisiteEdge 互換のテストエッジを生成するヘルパー */
function makeEdge(
  source: CanonicalId,
  target: CanonicalId,
  weight = 0.8,
  id: string = `${source}->${target}`,
  evidence: PrerequisiteEdge["evidence"] = "refd",
): PrerequisiteEdge {
  return {
    id,
    source,
    target,
    weight,
    evidence,
  };
}

/** 決定論的な擬似乱数による配列シャッフル（Mulberry32） */
function shuffleDeterministic<T>(items: readonly T[], seed: number): T[] {
  const result = [...items];
  let state = seed >>> 0;
  const nextRand = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return result;
}

/** 与えられたエッジ集合が非巡回（DAG）であるかを検証するヘルパー */
function isAcyclic(nodes: readonly ConceptNode[], edges: readonly PrerequisiteEdge[]): boolean {
  try {
    kahnTopologicalSort({ nodes, edges });
    return true;
  } catch {
    return false;
  }
}

/** 任意の順序がエッジの依存関係（source が target より先）を満たすか検証するヘルパー */
function respectsDependencies(
  order: readonly CanonicalId[],
  edges: readonly PrerequisiteEdge[],
): boolean {
  const pos = new Map<CanonicalId, number>();
  order.forEach((id, index) => pos.set(id, index));
  for (const edge of edges) {
    const srcPos = pos.get(edge.source);
    const dstPos = pos.get(edge.target);
    if (srcPos !== undefined && dstPos !== undefined && srcPos >= dstPos) {
      return false;
    }
  }
  return true;
}

describe("removeCycles", () => {
  const A: CanonicalId = "custom:a";
  const B: CanonicalId = "custom:b";
  const C: CanonicalId = "custom:c";
  const D: CanonicalId = "custom:d";

  it("既存の DAG（線形・ダイヤモンド・分岐）ではエッジを除去しない", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C), makeNode(D, D, true)];
    const edges = [makeEdge(A, B), makeEdge(A, C), makeEdge(B, D), makeEdge(C, D)];

    const result = removeCycles(nodes, edges);

    expect(result.edges).toEqual(edges);
    expect(result.removedEdges).toEqual([]);
  });

  it("2ノード閉路では重みの小さいエッジを除去する", () => {
    const nodes = [makeNode(A), makeNode(B)];
    const strong = makeEdge(A, B, 0.9);
    const weak = makeEdge(B, A, 0.2);

    const result = removeCycles(nodes, [weak, strong]);

    expect(result.edges).toEqual([strong]);
    expect(result.removedEdges).toEqual([weak]);
  });

  it("3ノード閉路で末尾が最弱の場合に最弱エッジを除去する", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C)];
    const ab = makeEdge(A, B, 0.9);
    const bc = makeEdge(B, C, 0.8);
    const ca = makeEdge(C, A, 0.2);

    const result = removeCycles(nodes, [ab, bc, ca]);

    expect(result.edges).toEqual([ab, bc]);
    expect(result.removedEdges).toEqual([ca]);
  });

  it("3ノード閉路で中間が最弱の場合に最弱エッジを除去する", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C)];
    const ab = makeEdge(A, B, 0.9);
    const bc = makeEdge(B, C, 0.2);
    const ca = makeEdge(C, A, 0.8);

    const result = removeCycles(nodes, [ab, bc, ca]);

    expect(result.edges).toEqual([ab, ca]);
    expect(result.removedEdges).toEqual([bc]);
  });

  it("複合閉路（弦付き・8の字閉路）で結果が DAG かつ極小 FAS である", () => {
    const E: CanonicalId = "custom:e";
    const nodes = [makeNode(A), makeNode(B), makeNode(C), makeNode(D), makeNode(E)];
    const edges = [
      makeEdge(A, B, 0.9),
      makeEdge(B, C, 0.8),
      makeEdge(C, A, 0.4),
      makeEdge(C, D, 0.85),
      makeEdge(D, E, 0.7),
      makeEdge(E, C, 0.3),
      makeEdge(A, D, 0.5),
      makeEdge(D, B, 0.25),
      makeEdge(E, A, 0.2),
    ];

    const result = removeCycles(nodes, edges);

    expect(isAcyclic(nodes, result.edges)).toBe(true);
    expect(result.removedEdges.length).toBeGreaterThan(0);
    // 極小 FAS 性: 除去された任意の 1 本を戻すと必ず閉路が生じる
    for (const removed of result.removedEdges) {
      expect(isAcyclic(nodes, [...result.edges, removed])).toBe(false);
    }
    expect(result.edges.length + result.removedEdges.length).toBe(edges.length);
  });

  it("複数 SCC を繋ぐ低重みブリッジエッジを誤除去しない", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C), makeNode(D)];
    const bridge = makeEdge(B, C, 0.05);
    const edges = [
      makeEdge(A, B, 0.9),
      makeEdge(B, A, 0.3),
      bridge,
      makeEdge(C, D, 0.85),
      makeEdge(D, C, 0.25),
    ];

    const result = removeCycles(nodes, edges);

    expect(isAcyclic(nodes, result.edges)).toBe(true);
    expect(result.edges.map((e) => e.id)).toContain(bridge.id);
    expect(result.removedEdges.map((e) => e.id).sort()).toEqual([
      "custom:b->custom:a",
      "custom:d->custom:c",
    ]);
  });

  it("同重み・全重み 0 の閉路でも入力順シャッフルに対して決定論的に同じ辺集合を除去する", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C), makeNode(D)];
    const edges = [
      makeEdge(A, B, 0),
      makeEdge(B, C, 0),
      makeEdge(C, A, 0),
      makeEdge(C, D, 0),
      makeEdge(D, B, 0),
    ];

    const baseline = removeCycles(nodes, edges);
    const baselineRemoved = baseline.removedEdges.map((e) => e.id).sort();
    expect(isAcyclic(nodes, baseline.edges)).toBe(true);

    for (const seed of [1, 42, 123, 999]) {
      const shuffledNodes = shuffleDeterministic(nodes, seed);
      const shuffledEdges = shuffleDeterministic(edges, seed + 7);
      const current = removeCycles(shuffledNodes, shuffledEdges);
      expect(isAcyclic(nodes, current.edges)).toBe(true);
      expect(current.removedEdges.map((e) => e.id).sort()).toEqual(baselineRemoved);
    }
  });

  it("自己ループを除去して removedEdges に含める", () => {
    const nodes = [makeNode(A), makeNode(B)];
    const selfLoop = makeEdge(A, A, 1.0);
    const normal = makeEdge(A, B, 0.7);

    const result = removeCycles(nodes, [selfLoop, normal]);

    expect(result.edges).toEqual([normal]);
    expect(result.removedEdges).toEqual([selfLoop]);
  });

  it("未登録ノード参照エッジを無視し、空グラフ・孤立ノードを安全に処理する", () => {
    const nodes = [makeNode(A), makeNode(B)];
    const dangling = makeEdge(A, "custom:missing", 0.9);
    const result = removeCycles(nodes, [dangling]);

    expect(result.edges).toEqual([]);
    expect(result.removedEdges).toEqual([]);
    expect(removeCycles([], [])).toEqual({ edges: [], removedEdges: [] });
  });

  it("ノード ID が重複している場合は例外を送出する", () => {
    expect(() => removeCycles([makeNode(A), makeNode(A)], [])).toThrow("重複");
  });
});

describe("transitiveReduction", () => {
  const A: CanonicalId = "custom:a";
  const B: CanonicalId = "custom:b";
  const C: CanonicalId = "custom:c";
  const D: CanonicalId = "custom:d";

  it("単純な推移冗長辺 A -> C を除去する", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C)];
    const ab = makeEdge(A, B);
    const bc = makeEdge(B, C);
    const ac = makeEdge(A, C);

    const result = transitiveReduction(nodes, [ab, ac, bc]);

    expect(result.edges).toEqual([ab, bc]);
    expect(result.removedEdges).toEqual([ac]);
  });

  it("多段ショートカット（A->C, A->D, B->D）をすべて除去する", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C), makeNode(D)];
    const ab = makeEdge(A, B);
    const bc = makeEdge(B, C);
    const cd = makeEdge(C, D);
    const ac = makeEdge(A, C);
    const ad = makeEdge(A, D);
    const bd = makeEdge(B, D);

    const result = transitiveReduction(nodes, [ab, bc, cd, ac, ad, bd]);

    expect(result.edges).toEqual([ab, bc, cd]);
    expect(result.removedEdges).toEqual([ac, ad, bd]);
  });

  it("ダイヤモンド合流でショートカットが無ければ全 4 本保持し、A->D があれば A->D のみ除去する", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C), makeNode(D)];
    const baseEdges = [makeEdge(A, B), makeEdge(A, C), makeEdge(B, D), makeEdge(C, D)];

    const withoutShortcut = transitiveReduction(nodes, baseEdges);
    expect(withoutShortcut.edges).toEqual(baseEdges);
    expect(withoutShortcut.removedEdges).toEqual([]);

    const shortcut = makeEdge(A, D);
    const withShortcut = transitiveReduction(nodes, [...baseEdges, shortcut]);
    expect(withShortcut.edges).toEqual(baseEdges);
    expect(withShortcut.removedEdges).toEqual([shortcut]);
  });

  it("多重平行エッジは重み最大の 1 本を代表として残し、残りを removedEdges に入れる", () => {
    const nodes = [makeNode(A), makeNode(B)];
    const eWeak = makeEdge(A, B, 0.3, "edge-weak");
    const eStrong = makeEdge(A, B, 0.9, "edge-strong");
    const eTie = makeEdge(A, B, 0.9, "edge-alpha");

    const result = transitiveReduction(nodes, [eWeak, eStrong, eTie]);

    // 同重み 0.9 同士は ID 昇順（edge-alpha < edge-strong）で代表化される
    expect(result.edges).toEqual([eTie]);
    expect(result.removedEdges).toEqual([eWeak, eStrong]);
  });

  it("孤立ノード・空グラフ・未登録参照エッジを安全に処理する", () => {
    const nodes = [makeNode(A), makeNode(B)];
    const dangling = makeEdge(A, "custom:unknown");
    expect(transitiveReduction(nodes, [dangling])).toEqual({ edges: [], removedEdges: [] });
    expect(transitiveReduction([], [])).toEqual({ edges: [], removedEdges: [] });
  });

  it("循環依存・自己ループ・重複ノード ID がある場合は例外を送出する", () => {
    const nodes = [makeNode(A), makeNode(B)];
    expect(() => transitiveReduction(nodes, [makeEdge(A, B), makeEdge(B, A)])).toThrow("循環依存");
    expect(() => transitiveReduction(nodes, [makeEdge(A, A)])).toThrow("循環依存");
    expect(() => transitiveReduction([makeNode(A), makeNode(A)], [])).toThrow("重複");
  });
});

describe("normalizeDag", () => {
  it("閉路と推移冗長辺が混在するグラフを一括正規化して推移簡約済み DAG にする", () => {
    const A: CanonicalId = "custom:a";
    const B: CanonicalId = "custom:b";
    const C: CanonicalId = "custom:c";
    const nodes = [makeNode(A), makeNode(B), makeNode(C)];
    const ab = makeEdge(A, B, 0.9);
    const bc = makeEdge(B, C, 0.85);
    const ca = makeEdge(C, A, 0.1);
    const ac = makeEdge(A, C, 0.5);

    const result = normalizeDag(nodes, [ab, bc, ca, ac]);

    expect(isAcyclic(nodes, result.edges)).toBe(true);
    expect(result.removedCycleEdges).toEqual([ca]);
    expect(result.removedTransitiveEdges).toEqual([ac]);
    expect(result.edges).toEqual([ab, bc]);
  });
});

describe("pruneKnownByReverseBfs", () => {
  const A: CanonicalId = "custom:a";
  const B: CanonicalId = "custom:b";
  const C: CanonicalId = "custom:c";
  const D: CanonicalId = "custom:d";
  const E: CanonicalId = "custom:e";
  const I: CanonicalId = "custom:isolated";

  it("線形チェーンで中間ノードが既知なら上流ノードを pruned にする", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C, C, true)];
    const edges = [makeEdge(A, B), makeEdge(B, C)];

    const result = pruneKnownByReverseBfs({
      nodes,
      edges,
      targetNodeId: C,
      knownIds: new Set<CanonicalId>([B]),
    });

    expect([...result.activeNodeIds]).toEqual([C]);
    expect(result.activeEdges).toEqual([]);
    expect([...result.knownNodeIds]).toEqual([B]);
    expect([...result.prunedNodeIds]).toEqual([A]);
    expect(result.depths.get(C)).toBe(0);
    expect(result.nodeStatuses.get(A)).toBe("pruned");
    expect(result.nodeStatuses.get(B)).toBe("known");
    expect(result.nodeStatuses.get(C)).toBe("target");
  });

  it("ダイヤモンド合流依存で片側のみ既知のとき、共通前提 A は未学習として保持される", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C), makeNode(D, D, true)];
    const edges = [makeEdge(A, B), makeEdge(A, C), makeEdge(B, D), makeEdge(C, D)];

    const result = pruneKnownByReverseBfs({
      nodes,
      edges,
      targetNodeId: D,
      knownIds: new Set<CanonicalId>([B]),
    });

    expect(result.activeNodeIds).toEqual(new Set<CanonicalId>([A, C, D]));
    expect(result.activeEdges.map((e) => e.id).sort()).toEqual([
      "custom:a->custom:c",
      "custom:c->custom:d",
    ]);
    expect(result.knownNodeIds).toEqual(new Set<CanonicalId>([B]));
    expect(result.prunedNodeIds.size).toBe(0);
    expect(result.depths.get(D)).toBe(0);
    expect(result.depths.get(C)).toBe(1);
    expect(result.depths.get(A)).toBe(2);
    expect(result.nodeStatuses.get(A)).toBe("unlearned");
    expect(result.nodeStatuses.get(B)).toBe("known");
    expect(result.nodeStatuses.get(C)).toBe("unlearned");
    expect(result.nodeStatuses.get(D)).toBe("target");
  });

  it("ダイヤモンド合流依存で両側とも既知のとき、共通前提 A は pruned になる", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C), makeNode(D, D, true)];
    const edges = [makeEdge(A, B), makeEdge(A, C), makeEdge(B, D), makeEdge(C, D)];

    const result = pruneKnownByReverseBfs({
      nodes,
      edges,
      targetNodeId: D,
      knownIds: new Set<CanonicalId>([B, C]),
    });

    expect(result.activeNodeIds).toEqual(new Set<CanonicalId>([D]));
    expect(result.activeEdges).toEqual([]);
    expect(result.knownNodeIds).toEqual(new Set<CanonicalId>([B, C]));
    expect(result.prunedNodeIds).toEqual(new Set<CanonicalId>([A]));
    expect(result.nodeStatuses.get(A)).toBe("pruned");
    expect(result.nodeStatuses.get(B)).toBe("known");
    expect(result.nodeStatuses.get(C)).toBe("known");
    expect(result.nodeStatuses.get(D)).toBe("target");
  });

  it("非対称ダイヤモンドで短い経路側が既知になると迂回経路の深さへ再計算される", () => {
    // 経路1（短い）: A -> B -> D (depth A = 2)
    // 経路2（長い）: A -> C -> E -> D (depth A = 3)
    const nodes = [makeNode(A), makeNode(B), makeNode(C), makeNode(E), makeNode(D, D, true)];
    const edges = [makeEdge(A, B), makeEdge(B, D), makeEdge(A, C), makeEdge(C, E), makeEdge(E, D)];

    const unknownAll = pruneKnownByReverseBfs({
      nodes,
      edges,
      targetNodeId: D,
      knownIds: new Set<CanonicalId>(),
    });
    expect(unknownAll.depths.get(A)).toBe(2);

    const shortPathKnown = pruneKnownByReverseBfs({
      nodes,
      edges,
      targetNodeId: D,
      knownIds: new Set<CanonicalId>([B]),
    });
    expect(shortPathKnown.depths.get(D)).toBe(0);
    expect(shortPathKnown.depths.get(E)).toBe(1);
    expect(shortPathKnown.depths.get(C)).toBe(2);
    expect(shortPathKnown.depths.get(A)).toBe(3);
  });

  it("全ノード既知の場合は activeNodeIds・activeEdges・depths が空で全ステータス known になる", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C, C, true)];
    const edges = [makeEdge(A, B), makeEdge(B, C)];

    const result = pruneKnownByReverseBfs({
      nodes,
      edges,
      targetNodeId: C,
      knownIds: new Set<CanonicalId>([A, B, C]),
    });

    expect(result.activeNodeIds.size).toBe(0);
    expect(result.activeNodes).toEqual([]);
    expect(result.activeEdges).toEqual([]);
    expect(result.depths.size).toBe(0);
    expect(result.prunedNodeIds.size).toBe(0);
    expect(result.knownNodeIds).toEqual(new Set<CanonicalId>([A, B, C]));
    expect(result.nodeStatuses.get(A)).toBe("known");
    expect(result.nodeStatuses.get(B)).toBe("known");
    expect(result.nodeStatuses.get(C)).toBe("known");
  });

  it("目標ノードのみ既知の場合は前提ノードがすべて pruned になる", () => {
    const nodes = [makeNode(A), makeNode(B, B, true)];
    const edges = [makeEdge(A, B)];

    const result = pruneKnownByReverseBfs({
      nodes,
      edges,
      targetNodeId: B,
      knownIds: new Set<CanonicalId>([B]),
    });

    expect(result.activeNodeIds.size).toBe(0);
    expect(result.activeEdges).toEqual([]);
    expect(result.prunedNodeIds).toEqual(new Set<CanonicalId>([A]));
    expect(result.nodeStatuses.get(A)).toBe("pruned");
    expect(result.nodeStatuses.get(B)).toBe("known");
  });

  it("孤立目標ノード・無関係孤立ノード・目標から出ていく先のノード・非連結成分を正しく分類する", () => {
    // 単一孤立目標（未学習 / 既知）
    const singleUnlearned = pruneKnownByReverseBfs({
      nodes: [makeNode(I, I, true)],
      edges: [],
      targetNodeId: I,
      knownIds: new Set<CanonicalId>(),
    });
    expect(singleUnlearned.activeNodeIds).toEqual(new Set<CanonicalId>([I]));
    expect(singleUnlearned.depths.get(I)).toBe(0);
    expect(singleUnlearned.nodeStatuses.get(I)).toBe("target");

    const singleKnown = pruneKnownByReverseBfs({
      nodes: [makeNode(I, I, true)],
      edges: [],
      targetNodeId: I,
      knownIds: new Set<CanonicalId>([I]),
    });
    expect(singleKnown.activeNodeIds.size).toBe(0);
    expect(singleKnown.nodeStatuses.get(I)).toBe("known");

    // 目標と無関係な孤立ノード・逆向きエッジ先・非連結成分
    const downstream: CanonicalId = "custom:downstream";
    const other1: CanonicalId = "custom:other_1";
    const other2: CanonicalId = "custom:other_2";
    const mixedNodes = [
      makeNode(A),
      makeNode(B, B, true),
      makeNode(downstream),
      makeNode(I),
      makeNode(other1),
      makeNode(other2),
    ];
    const mixedEdges = [makeEdge(A, B), makeEdge(B, downstream), makeEdge(other1, other2)];

    const mixedResult = pruneKnownByReverseBfs({
      nodes: mixedNodes,
      edges: mixedEdges,
      targetNodeId: B,
      knownIds: new Set<CanonicalId>([other2]),
    });

    expect(mixedResult.activeNodeIds).toEqual(new Set<CanonicalId>([A, B]));
    expect(mixedResult.activeEdges).toEqual([makeEdge(A, B)]);
    expect(mixedResult.nodeStatuses.get(A)).toBe("unlearned");
    expect(mixedResult.nodeStatuses.get(B)).toBe("target");
    expect(mixedResult.nodeStatuses.get(downstream)).toBe("pruned");
    expect(mixedResult.nodeStatuses.get(I)).toBe("pruned");
    expect(mixedResult.nodeStatuses.get(other1)).toBe("pruned");
    expect(mixedResult.nodeStatuses.get(other2)).toBe("known");
  });

  it("targetNodeId 不在・空グラフで安全に空結果を返し、重複 ID で例外を送出する", () => {
    const emptyResult = pruneKnownByReverseBfs({
      nodes: [],
      edges: [],
      targetNodeId: A,
      knownIds: new Set<CanonicalId>(),
    });
    expect(emptyResult.activeNodeIds.size).toBe(0);
    expect(emptyResult.nodeStatuses.size).toBe(0);

    const missingTarget = pruneKnownByReverseBfs({
      nodes: [makeNode(A)],
      edges: [],
      targetNodeId: "custom:missing",
      knownIds: new Set<CanonicalId>(),
    });
    expect(missingTarget.activeNodeIds.size).toBe(0);
    expect(missingTarget.prunedNodeIds).toEqual(new Set<CanonicalId>([A]));

    expect(() =>
      pruneKnownByReverseBfs({
        nodes: [makeNode(A), makeNode(A)],
        edges: [],
        targetNodeId: A,
        knownIds: new Set<CanonicalId>(),
      }),
    ).toThrow("重複");
  });
});

describe("kahnTopologicalSort", () => {
  it("前提知識の依存順にノード ID を並べる（旧 buildStudyOrder 互換）", () => {
    const linear: CanonicalId = "custom:linear_algebra";
    const attention: CanonicalId = "custom:attention";
    const transformer: CanonicalId = "custom:transformer";
    const nodes = [makeNode(transformer), makeNode(linear), makeNode(attention)];
    const edges = [makeEdge(linear, attention), makeEdge(attention, transformer)];

    expect(kahnTopologicalSort({ nodes, edges })).toEqual([linear, attention, transformer]);
  });

  it("タイブレーク第1基準: depth 降順でソートする", () => {
    const shallow: CanonicalId = "custom:a_shallow";
    const deep: CanonicalId = "custom:z_deep";
    const nodes = [makeNode(shallow), makeNode(deep)];
    const depths = new Map<CanonicalId, number>([
      [shallow, 1],
      [deep, 3],
    ]);

    expect(kahnTopologicalSort({ nodes, edges: [], depths })).toEqual([deep, shallow]);
  });

  it("タイブレーク第2基準: 同 depth では出次数降順でソートする", () => {
    const hub: CanonicalId = "custom:z_hub";
    const single: CanonicalId = "custom:a_single";
    const t1: CanonicalId = "custom:t1";
    const t2: CanonicalId = "custom:t2";
    const nodes = [makeNode(hub), makeNode(single), makeNode(t1), makeNode(t2)];
    const edges = [makeEdge(hub, t1), makeEdge(hub, t2), makeEdge(single, t1)];
    const depths = new Map<CanonicalId, number>([
      [hub, 1],
      [single, 1],
      [t1, 0],
      [t2, 0],
    ]);

    const order = kahnTopologicalSort({ nodes, edges, depths });
    expect(order.slice(0, 2)).toEqual([hub, single]);
    expect(respectsDependencies(order, edges)).toBe(true);
  });

  it("タイブレーク第3基準: 同 depth・同出次数では UTF-16 ID 昇順でソートする", () => {
    const ja1: CanonicalId = "custom:あいう";
    const ja2: CanonicalId = "custom:かきく";
    const ascii: CanonicalId = "custom:alpha";
    const wd: CanonicalId = "wd:Q1";
    const nodes = [makeNode(wd), makeNode(ja2), makeNode(ascii), makeNode(ja1)];

    expect(kahnTopologicalSort({ nodes, edges: [] })).toEqual([ascii, ja1, ja2, wd]);
  });

  it("後から入次数 0 になった高優先度ノードが待機中の低優先度ノードより先に選ばれる", () => {
    const root: CanonicalId = "custom:root";
    const midHigh: CanonicalId = "custom:mid_high";
    const lowRoot: CanonicalId = "custom:low_root";
    const nodes = [makeNode(root), makeNode(midHigh), makeNode(lowRoot)];
    const edges = [makeEdge(root, midHigh)];
    const depths = new Map<CanonicalId, number>([
      [root, 3],
      [midHigh, 2],
      [lowRoot, 0],
    ]);

    // root 処理後に midHigh(depth=2) が解放されるため、初期から待機していた lowRoot(depth=0) より先になる
    expect(kahnTopologicalSort({ nodes, edges, depths })).toEqual([root, midHigh, lowRoot]);
  });

  it("孤立ノード混在・全孤立・空グラフおよびシャッフル不変性を満たす", () => {
    const n1: CanonicalId = "custom:n1";
    const n2: CanonicalId = "custom:n2";
    const n3: CanonicalId = "custom:n3";
    const n4: CanonicalId = "custom:n4";
    const nodes = [makeNode(n1), makeNode(n2), makeNode(n3), makeNode(n4)];
    const edges = [makeEdge(n1, n2), makeEdge(n3, n2)];
    const depths = new Map<CanonicalId, number>([
      [n1, 1],
      [n3, 1],
      [n2, 0],
      [n4, 0],
    ]);

    const baseline = kahnTopologicalSort({ nodes, edges, depths });
    for (const seed of [3, 17, 2026]) {
      const shuffled = kahnTopologicalSort({
        nodes: shuffleDeterministic(nodes, seed),
        edges: shuffleDeterministic(edges, seed + 1),
        depths,
      });
      expect(shuffled).toEqual(baseline);
      expect(respectsDependencies(shuffled, edges)).toBe(true);
    }

    expect(kahnTopologicalSort({ nodes: [], edges: [] })).toEqual([]);
  });

  it("循環依存・自己ループ・重複ノード ID がある場合は例外を送出する", () => {
    const A: CanonicalId = "custom:a";
    const B: CanonicalId = "custom:b";
    expect(() =>
      kahnTopologicalSort({
        nodes: [makeNode(A), makeNode(B)],
        edges: [makeEdge(A, B), makeEdge(B, A)],
      }),
    ).toThrow("循環依存");
    expect(() =>
      kahnTopologicalSort({
        nodes: [makeNode(A)],
        edges: [makeEdge(A, A)],
      }),
    ).toThrow("循環依存");
    expect(() =>
      kahnTopologicalSort({
        nodes: [makeNode(A), makeNode(A)],
        edges: [],
      }),
    ).toThrow("重複");
  });
});

describe("buildStudyPlan", () => {
  const A: CanonicalId = "custom:a";
  const B: CanonicalId = "custom:b";
  const C: CanonicalId = "custom:c";
  const D: CanonicalId = "custom:d";
  const I: CanonicalId = "custom:isolated";

  it("ダイヤモンド片側既知なら [A, C, D]、両側既知なら [D]、全既知なら [] を返す", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C), makeNode(D, D, true)];
    const edges = [makeEdge(A, B), makeEdge(A, C), makeEdge(B, D), makeEdge(C, D)];

    expect(
      buildStudyPlan({ nodes, edges, targetNodeId: D, knownIds: new Set<CanonicalId>([B]) })
        .studyOrder,
    ).toEqual([A, C, D]);

    expect(
      buildStudyPlan({ nodes, edges, targetNodeId: D, knownIds: new Set<CanonicalId>([B, C]) })
        .studyOrder,
    ).toEqual([D]);

    expect(
      buildStudyPlan({
        nodes,
        edges,
        targetNodeId: D,
        knownIds: new Set<CanonicalId>([A, B, C, D]),
      }).studyOrder,
    ).toEqual([]);
  });

  it("孤立目標ノードと孤立ノード混在グラフで正しい予習順を返す", () => {
    expect(
      buildStudyPlan({
        nodes: [makeNode(I, I, true)],
        edges: [],
        targetNodeId: I,
        knownIds: new Set<CanonicalId>(),
      }).studyOrder,
    ).toEqual([I]);

    const nodes = [makeNode(A), makeNode(B, B, true), makeNode(I)];
    const edges = [makeEdge(A, B)];
    const plan = buildStudyPlan({
      nodes,
      edges,
      targetNodeId: B,
      knownIds: new Set<CanonicalId>(),
    });
    expect(plan.studyOrder).toEqual([A, B]);
    expect(plan.prunedNodeIds).toEqual(new Set<CanonicalId>([I]));
  });

  it("normalizeDag → buildStudyPlan の統合フローがシャッフル不変に動作する", () => {
    const E: CanonicalId = "custom:e";
    const nodes = [
      makeNode(A),
      makeNode(B),
      makeNode(C),
      makeNode(D),
      makeNode(E, E, true),
      makeNode(I),
    ];
    // 閉路 (B <-> A の弱い逆辺)・推移辺 (A -> E)・ダイヤモンド (A -> B/C -> E)・孤立ノード (I) を混在
    const edges = [
      makeEdge(A, B, 0.9),
      makeEdge(B, A, 0.1),
      makeEdge(A, C, 0.85),
      makeEdge(B, E, 0.8),
      makeEdge(C, E, 0.8),
      makeEdge(A, E, 0.5),
      makeEdge(D, B, 0.7),
    ];

    const normalized = normalizeDag(nodes, edges);
    const baseline = buildStudyPlan({
      nodes,
      edges: normalized.edges,
      targetNodeId: E,
      knownIds: new Set<CanonicalId>([B]),
    });

    expect(baseline.studyOrder).toEqual([A, C, E]);
    expect(baseline.nodeStatuses.get(A)).toBe("unlearned");
    expect(baseline.nodeStatuses.get(B)).toBe("known");
    expect(baseline.nodeStatuses.get(C)).toBe("unlearned");
    expect(baseline.nodeStatuses.get(D)).toBe("pruned");
    expect(baseline.nodeStatuses.get(E)).toBe("target");
    expect(baseline.nodeStatuses.get(I)).toBe("pruned");

    for (const seed of [11, 77, 256]) {
      const shuffledNorm = normalizeDag(
        shuffleDeterministic(nodes, seed),
        shuffleDeterministic(edges, seed + 5),
      );
      const shuffledPlan = buildStudyPlan({
        nodes: shuffleDeterministic(nodes, seed + 9),
        edges: shuffledNorm.edges,
        targetNodeId: E,
        knownIds: new Set<CanonicalId>([B]),
      });
      expect(shuffledPlan.studyOrder).toEqual(baseline.studyOrder);
    }
  });

  it("閉路未除去の循環グラフを直接渡した場合は例外を送出する", () => {
    const nodes = [makeNode(A), makeNode(B), makeNode(C, C, true)];
    const cyclicEdges = [makeEdge(A, B), makeEdge(B, A), makeEdge(B, C)];

    expect(() =>
      buildStudyPlan({
        nodes,
        edges: cyclicEdges,
        targetNodeId: C,
        knownIds: new Set<CanonicalId>(),
      }),
    ).toThrow("循環依存");
  });
});
