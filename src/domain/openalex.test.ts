import { describe, expect, it } from "vitest";
import {
  buildCitationGraph,
  computeCitationEdgeWeight,
  extractSeedConcepts,
  extractShortOpenAlexWorkId,
  normalizeDoi,
  normalizeOpenAlexWork,
  reconstructAbstract,
  type OpenAlexWorkSummary,
} from "./openalex";

function createSummary(
  overrides: Partial<OpenAlexWorkSummary> & { workId: string },
): OpenAlexWorkSummary {
  return {
    id: `openalex:${overrides.workId}`,
    title: overrides.title ?? overrides.workId,
    authors: overrides.authors ?? [],
    abstract: overrides.abstract ?? "",
    citedByCount: overrides.citedByCount ?? 0,
    topics: overrides.topics ?? [],
    keywords: overrides.keywords ?? [],
    referencedWorkIds: overrides.referencedWorkIds ?? [],
    ...overrides,
  };
}

describe("normalizeDoi / extractShortOpenAlexWorkId", () => {
  it("DOI の URL・プレフィックス・大文字混在を bare 小文字へ正規化する", () => {
    expect(normalizeDoi("https://doi.org/10.48550/arXiv.1706.03762")).toBe(
      "10.48550/arxiv.1706.03762",
    );
    expect(normalizeDoi("DOI:10.1038/NATURE14539")).toBe("10.1038/nature14539");
    expect(normalizeDoi("http://dx.doi.org/10.1145/12345.67890")).toBe("10.1145/12345.67890");
    expect(normalizeDoi("not-a-doi")).toBeNull();
  });

  it("OpenAlex Work ID を短縮形 W<digits> に正規化する", () => {
    expect(extractShortOpenAlexWorkId("https://openalex.org/W2626778328")).toBe("W2626778328");
    expect(extractShortOpenAlexWorkId("openalex:w12345")).toBe("W12345");
    expect(extractShortOpenAlexWorkId("W99")).toBe("W99");
    expect(extractShortOpenAlexWorkId("https://openalex.org/A123")).toBeNull();
  });
});

describe("reconstructAbstract", () => {
  it("abstract_inverted_index から元の語順で抄録を復元する", () => {
    const invertedIndex = {
      We: [0],
      propose: [1],
      a: [2, 6],
      new: [3],
      simple: [4],
      "architecture,": [5],
      "Transformer.": [7],
    };
    expect(reconstructAbstract(invertedIndex)).toBe(
      "We propose a new simple architecture, a Transformer.",
    );
  });

  it("null / undefined / 空・非整数・負数・重複・巨大位置を安全に処理する", () => {
    expect(reconstructAbstract(null)).toBe("");
    expect(reconstructAbstract(undefined)).toBe("");
    expect(reconstructAbstract({})).toBe("");
    expect(
      reconstructAbstract({
        "": [0],
        "  ": [1],
        alpha: [-1, 1.5, Number.NaN, 1_000_000_000],
        beta: [2],
        gamma: [2],
      }),
    ).toBe("beta gamma alpha");
  });
});

describe("normalizeOpenAlexWork", () => {
  it("生レスポンスを軽量化し、自己参照と重複参照を除去し、arXiv ID を保持する", () => {
    const normalized = normalizeOpenAlexWork({
      id: "https://openalex.org/W100",
      doi: "https://doi.org/10.48550/arXiv.1706.03762",
      ids: {
        openalex: "https://openalex.org/W100",
        arxiv: "https://arxiv.org/abs/1706.03762",
      },
      display_name: "Attention Is All You Need",
      publication_year: 2017,
      type: "article",
      authorships: [
        { author: { display_name: "Ashish Vaswani" } },
        { author: { display_name: "" } },
      ],
      abstract_inverted_index: { Hello: [0], world: [1] },
      primary_location: { landing_page_url: "javascript:alert(1)" },
      cited_by_count: 100000,
      referenced_works: [
        "https://openalex.org/W100",
        "https://openalex.org/W200",
        "https://openalex.org/W200",
        "https://openalex.org/W300",
      ],
    });

    expect(normalized).not.toBeNull();
    expect(normalized?.id).toBe("openalex:W100");
    expect(normalized?.workId).toBe("W100");
    expect(normalized?.doi).toBe("10.48550/arxiv.1706.03762");
    expect(normalized?.arxivId).toBe("1706.03762");
    expect(normalized?.authors).toEqual(["Ashish Vaswani"]);
    expect(normalized?.abstract).toBe("Hello world");
    // 不正スキーム javascript: は除外され DOI URL へフォールバックする
    expect(normalized?.sourceUrl).toBe("https://doi.org/10.48550/arxiv.1706.03762");
    expect(normalized?.referencedWorkIds).toEqual(["W200", "W300"]);
  });

  it("display_name が null の場合は Work ID をタイトルのフォールバックにする", () => {
    const normalized = normalizeOpenAlexWork({
      id: "https://openalex.org/W42",
      display_name: null,
      cited_by_count: -5,
    });
    expect(normalized?.title).toBe("W42");
    expect(normalized?.citedByCount).toBe(0);
    expect(normalized?.sourceUrl).toBe("https://openalex.org/W42");
  });
});

describe("extractSeedConcepts", () => {
  it("未ソートの keywords をスコア降順・名前昇順で決定論的に並べ、低スコア topics を除外する", () => {
    const seeds = extractSeedConcepts(
      {
        primaryTopic: {
          id: "https://openalex.org/T100",
          displayName: "Natural Language Processing",
          score: 0.98,
          subfield: "Artificial Intelligence",
        },
        topics: [
          {
            id: "https://openalex.org/T100",
            displayName: "Natural Language Processing",
            score: 0.98,
          },
          {
            id: "https://openalex.org/T200",
            displayName: "Noisy Topic",
            score: 0.02,
          },
        ],
        keywords: [
          { id: "kw-1", displayName: "Attention", score: 0.5 },
          { id: "kw-2", displayName: "Transformer", score: 0.9 },
          { id: "kw-3", displayName: "Self-attention", score: 0.9 },
          { id: "kw-4", displayName: "natural language processing", score: 0.4 },
        ],
      },
      { limit: 10, topicMinScore: 0.1 },
    );

    expect(seeds.map((s) => `${s.source}:${s.label}`)).toEqual([
      "keyword:Self-attention",
      "keyword:Transformer",
      "keyword:Attention",
      "keyword:natural language processing",
    ]);
  });

  it("keywords が空の場合は topics へフォールバックし、limit で打ち切る", () => {
    const seeds = extractSeedConcepts(
      {
        primaryTopic: { displayName: "Deep Learning", score: 0.95, field: "Computer Science" },
        topics: [
          { displayName: "Machine Learning", score: 0.4 },
          { displayName: "Ignored", score: 0.05 },
        ],
        keywords: [],
      },
      { limit: 2, topicMinScore: 0.1 },
    );

    expect(seeds).toEqual([
      {
        label: "Deep Learning",
        normalizedKey: "deep learning",
        score: 0.95,
        source: "topic",
        id: undefined,
        fieldLabel: "Computer Science",
      },
      {
        label: "Machine Learning",
        normalizedKey: "machine learning",
        score: 0.4,
        source: "topic",
        id: undefined,
        fieldLabel: undefined,
      },
    ]);
  });
});

describe("buildCitationGraph", () => {
  it("A が B を引用する場合に前提方向 B -> A の citation エッジを構築し、推移冗長エッジを除去する", () => {
    const root = createSummary({
      workId: "W1",
      title: "Root Paper",
      citedByCount: 5000,
      referencedWorkIds: ["W2", "W3"],
    });
    const ref2 = createSummary({
      workId: "W2",
      title: "Intermediate Paper",
      citedByCount: 1000,
      referencedWorkIds: ["W3"],
    });
    const ref3 = createSummary({
      workId: "W3",
      title: "Foundation Paper",
      citedByCount: 2000,
      referencedWorkIds: [],
    });

    const graph = buildCitationGraph(root, [ref2, ref3]);

    expect(graph.targetNodeId).toBe("openalex:W1");
    expect(
      graph.nodes.map((n) => ({ id: n.id, isTarget: n.isTarget, expanded: n.expanded })),
    ).toEqual([
      { id: "openalex:W1", isTarget: true, expanded: true },
      { id: "openalex:W3", isTarget: false, expanded: false },
      { id: "openalex:W2", isTarget: false, expanded: false },
    ]);
    // W3 -> W2 -> W1 があるため、直接の W3 -> W1 は推移簡約される
    expect(graph.edges.map((e) => `${e.source}->${e.target}`)).toEqual([
      "openalex:W2->openalex:W1",
      "openalex:W3->openalex:W2",
    ]);
    expect(graph.edges.every((e) => e.evidence === "citation")).toBe(true);
    expect(graph.removedTransitiveEdges.map((e) => e.id)).toEqual(["openalex:W3->openalex:W1"]);
  });

  it("相互引用（閉路）と自己引用を除去して DAG を保つ", () => {
    const root = createSummary({
      workId: "W1",
      title: "Root",
      referencedWorkIds: ["W1", "W2", "W3"],
    });
    const ref2 = createSummary({
      workId: "W2",
      title: "Paper 2",
      citedByCount: 50,
      referencedWorkIds: ["W3"],
    });
    const ref3 = createSummary({
      workId: "W3",
      title: "Paper 3",
      citedByCount: 50,
      referencedWorkIds: ["W2"],
    });

    const graph = buildCitationGraph(root, [ref2, ref3]);

    expect(graph.removedCycleEdges.length).toBe(1);
    expect(graph.edges.every((e) => e.source !== e.target)).toBe(true);
  });

  it("maxNodes 上限と重み計算 [0, 1] を決定論的に守る", () => {
    const root = createSummary({
      workId: "W1",
      referencedWorkIds: ["W2", "W3", "W4"],
    });
    const refs = [
      createSummary({ workId: "W2", citedByCount: 10 }),
      createSummary({ workId: "W3", citedByCount: 500 }),
      createSummary({ workId: "W4", citedByCount: 100 }),
    ];

    const graph = buildCitationGraph(root, refs, { maxNodes: 3 });
    expect(graph.nodes.map((n) => n.id)).toEqual(["openalex:W1", "openalex:W3", "openalex:W4"]);

    const weight = computeCitationEdgeWeight({
      citedWork: { citedByCount: 10_000_000 },
      isDirectRootReference: true,
      sharedReferenceCount: 100,
    });
    expect(weight).toBe(1);
  });
});
