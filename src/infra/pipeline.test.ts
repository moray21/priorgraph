import { describe, expect, it, vi } from "vitest";
import type { OpenAlexWorkSummary } from "../domain/openalex";
import type { CanonicalId, PriorGraph } from "../domain/schema";
import { SCHEMA_VERSION } from "../domain/schema";
import { OpenAlexApiError, type OpenAlexClient } from "./openalexClient";
import { PdfExtractionError } from "./pdfExtractor";
import {
  buildArticleMapPipeline,
  buildBookMapPipeline,
  buildConceptMapPipeline,
  buildPaperMapPipeline,
  expandNodeOneHopPipeline,
  formatOpenAlexErrorMessage,
  formatPdfErrorMessage,
  formatResetDuration,
  PipelineError,
} from "./pipeline";
import type { WikipediaClient, WikipediaPageData } from "./wikipediaClient";

function makeWikiPage(
  overrides: Partial<WikipediaPageData> & { title: string },
): WikipediaPageData {
  const lang = overrides.lang ?? "ja";
  return {
    status: overrides.status ?? "ok",
    requestedTitle: overrides.requestedTitle ?? overrides.title,
    title: overrides.title,
    lang,
    wikidataQid: overrides.wikidataQid,
    canonicalId: overrides.canonicalId,
    summary: overrides.summary ?? `${overrides.title}の要約`,
    sourceUrl:
      overrides.sourceUrl ??
      `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(overrides.title)}`,
    leadLinks: overrides.leadLinks ?? [],
    bodyLinks: overrides.bodyLinks ?? overrides.leadLinks ?? [],
  };
}

function makeWikiClient(
  pages: Record<string, WikipediaPageData>,
  searchMap: Record<string, string[]> = {},
): WikipediaClient {
  return {
    async fetchPageMetas(titles) {
      const map = new Map<string, WikipediaPageData>();
      for (const title of titles) {
        const hit = pages[title];
        map.set(
          title,
          hit ?? {
            status: "missing",
            requestedTitle: title,
            title,
            lang: "ja",
            summary: "",
            leadLinks: [],
            bodyLinks: [],
          },
        );
      }
      return map;
    },
    async fetchPageLinks(titles) {
      const map = new Map<string, WikipediaPageData>();
      for (const title of titles) {
        const hit = pages[title];
        if (hit) {
          map.set(title, hit);
        }
      }
      return map;
    },
    async fetchPages(titles) {
      const map = new Map<string, WikipediaPageData>();
      for (const title of titles) {
        const hit = pages[title];
        map.set(
          title,
          hit ?? {
            status: "missing",
            requestedTitle: title,
            title,
            lang: "ja",
            summary: "",
            leadLinks: [],
            bodyLinks: [],
          },
        );
      }
      return map;
    },
    async searchTitles(query) {
      return searchMap[query] ?? [];
    },
  };
}

function makeWork(
  overrides: Partial<OpenAlexWorkSummary> & { workId: string; title: string },
): OpenAlexWorkSummary {
  return {
    id: `openalex:${overrides.workId}` as CanonicalId,
    workId: overrides.workId,
    title: overrides.title,
    authors: overrides.authors ?? ["Alice"],
    publicationYear: overrides.publicationYear ?? 2020,
    abstract: overrides.abstract ?? `${overrides.title} abstract`,
    citedByCount: overrides.citedByCount ?? 100,
    sourceUrl: overrides.sourceUrl ?? `https://openalex.org/${overrides.workId}`,
    topics: overrides.topics ?? [],
    keywords: overrides.keywords ?? [],
    referencedWorkIds: overrides.referencedWorkIds ?? [],
    doi: overrides.doi,
    arxivId: overrides.arxivId,
  };
}

function makeOpenAlexClient(overrides: Partial<OpenAlexClient> = {}): OpenAlexClient {
  return {
    fetchWorkById: vi.fn(async () => null),
    fetchWorkByDoi: vi.fn(async () => null),
    fetchWorkByArxivId: vi.fn(async () => null),
    fetchWorksByIds: vi.fn(async () => new Map()),
    buildCitationGraphFromDoi: vi.fn(async () => null),
    buildCitationGraphFromArxivId: vi.fn(async () => null),
    buildCitationGraphFromWorkId: vi.fn(async () => null),
    ...overrides,
  };
}

function makeBaseGraph(
  nodes: PriorGraph["nodes"],
  targetNodeId: CanonicalId,
  edges: PriorGraph["edges"] = [],
): PriorGraph {
  const now = "2026-12-31T00:00:00.000Z";
  return {
    schemaVersion: SCHEMA_VERSION,
    id: "11111111-1111-4111-8111-111111111111",
    title: "テストマップ",
    mode: "concept",
    sourceMeta: { inputType: "keyword", rawInput: "test" },
    targetNodeId,
    nodes,
    edges,
    pinned: false,
    createdAt: now,
    updatedAt: now,
  };
}

describe("pipeline format helpers", () => {
  it("OpenAlexApiError・PDF エラー・リセット秒数を日本語で整形する", () => {
    expect(formatResetDuration(45)).toBe("45秒");
    expect(formatResetDuration(300)).toBe("5分");
    expect(formatResetDuration(3900)).toBe("1時間5分");

    const budgetErr = new OpenAlexApiError({
      message: "daily budget",
      status: 429,
      code: "daily_budget",
      retryable: false,
      rateLimit: { resetInSeconds: 3600 },
    });
    expect(formatOpenAlexErrorMessage(budgetErr)).toContain("1時間");
    expect(formatOpenAlexErrorMessage(budgetErr)).toContain("API キー");

    const notActivatedErr = new OpenAlexApiError({
      message: "not activated",
      status: 403,
      code: "key_not_activated",
      retryable: false,
    });
    expect(formatOpenAlexErrorMessage(notActivatedErr)).toContain("有効化");

    expect(formatPdfErrorMessage(new PdfExtractionError("encrypted", "enc"))).toContain(
      "パスワード",
    );
    expect(formatPdfErrorMessage(new PdfExtractionError("no_text_layer", "scan"))).toContain(
      "テキスト層",
    );
  });
});

describe("buildConceptMapPipeline", () => {
  it("searchTitles フォールバックと深さ/ノード上限・部分失敗継続・QID 昇格候補生成が機能する", async () => {
    const pages: Record<string, WikipediaPageData> = {
      トランスフォーマー: makeWikiPage({
        title: "トランスフォーマー",
        wikidataQid: "Q85810444",
        canonicalId: "wd:Q85810444",
        leadLinks: ["注意機構", "欠損ページ", "行列積"],
        bodyLinks: ["注意機構", "欠損ページ", "行列積"],
      }),
      注意機構: makeWikiPage({
        title: "注意機構",
        wikidataQid: "Q1039404",
        canonicalId: "wd:Q1039404",
        leadLinks: ["ソフトマックス関数", "トランスフォーマー"],
        bodyLinks: ["ソフトマックス関数", "トランスフォーマー"],
      }),
      行列積: makeWikiPage({
        title: "行列積",
        wikidataQid: "Q82571",
        canonicalId: "wd:Q82571",
        leadLinks: ["線形代数"],
        bodyLinks: ["線形代数"],
      }),
      ソフトマックス関数: makeWikiPage({
        title: "ソフトマックス関数",
        wikidataQid: "Q2566323",
        canonicalId: "wd:Q2566323",
        leadLinks: [],
        bodyLinks: [],
      }),
      線形代数: makeWikiPage({
        title: "線形代数",
        wikidataQid: "Q82571",
        canonicalId: "wd:Q82571",
        leadLinks: [],
        bodyLinks: [],
      }),
    };

    const client = makeWikiClient(pages, { Transformer: ["トランスフォーマー"] });
    const result = await buildConceptMapPipeline(
      { keyword: "Transformer", lang: "ja", maxNodes: 4, maxDepth: 2 },
      { createWikipediaClient: () => client },
    );

    expect(result.graphInput.mode).toBe("concept");
    expect(result.graphInput.targetNodeId).toBe("wd:Q85810444");
    expect(result.graphInput.nodes.length).toBeLessThanOrEqual(4);
    expect(result.warnings.some((w) => w.includes("トランスフォーマー"))).toBe(true);
    expect(result.warnings.some((w) => w.includes("一部の関連ページ"))).toBe(true);
    expect(result.promotions.some((p) => p.newId === "wd:Q85810444")).toBe(true);
  });
});

describe("buildPaperMapPipeline", () => {
  it("DOI から引用論文 DAG を生成し sourceMeta に doi を保持する", async () => {
    const client = makeOpenAlexClient({
      buildCitationGraphFromDoi: vi.fn(async () => ({
        targetNodeId: "openalex:W1" as CanonicalId,
        nodes: [
          {
            id: "openalex:W1" as CanonicalId,
            label: "Root Paper",
            summary: "sum",
            whyNeeded: "why",
            expanded: true,
            isTarget: true,
          },
          {
            id: "openalex:W2" as CanonicalId,
            label: "Base Paper",
            summary: "sum2",
            whyNeeded: "why2",
            expanded: false,
            isTarget: false,
          },
        ],
        edges: [
          {
            id: "openalex:W2->openalex:W1",
            source: "openalex:W2" as CanonicalId,
            target: "openalex:W1" as CanonicalId,
            weight: 0.7,
            evidence: "citation" as const,
          },
        ],
        removedCycleEdges: [],
        removedTransitiveEdges: [],
        seedConcepts: [],
      })),
    });

    const result = await buildPaperMapPipeline(
      { identifier: "10.1000/test-doi" },
      { openAlexClient: client },
    );
    expect(result.graphInput.mode).toBe("paper");
    expect(result.graphInput.sourceMeta.doi).toBe("10.1000/test-doi");
    expect(result.graphInput.nodes).toHaveLength(2);
  });

  it("PDF で識別子未検出時は記事モード（inputType: pdf）へ自動フォールバックする", async () => {
    const result = await buildPaperMapPipeline(
      { pdfFile: { name: "notes.pdf", data: new Uint8Array([1, 2, 3]) } },
      {
        extractPdf: async () => ({
          kind: "article_fallback",
          mode: "article",
          pageCount: 2,
          extractedPages: 2,
          truncated: false,
          text: "線形代数と固有値分解と行列計算の入門解説。線形代数はベクトル空間を扱う。",
          metadata: {},
          title: "PDF Notes",
          seedConcepts: [],
          dag: {
            targetNodeId: "custom:pdf_notes",
            seedConcepts: [],
            nodes: [],
            edges: [],
            removedCycleEdges: [],
            removedTransitiveEdges: [],
          },
        }),
        createWikipediaClient: () => makeWikiClient({}),
      },
    );

    expect(result.graphInput.mode).toBe("article");
    expect(result.graphInput.sourceMeta.inputType).toBe("pdf");
    expect(result.warnings.some((w) => w.includes("記事モード"))).toBe(true);
  });

  it("OpenAlexApiError を構造化 PipelineError として返す", async () => {
    const client = makeOpenAlexClient({
      buildCitationGraphFromArxivId: vi.fn(async () => {
        throw new OpenAlexApiError({
          message: "daily budget exceeded",
          status: 429,
          code: "daily_budget",
          retryable: false,
          rateLimit: { dailyRemainingUsd: 0, dailyBudgetUsd: 1, resetInSeconds: 600 },
        });
      }),
    });

    await expect(
      buildPaperMapPipeline({ identifier: "1706.03762" }, { openAlexClient: client }),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof PipelineError &&
        error.code === "openalex_error" &&
        error.openAlexError?.code === "daily_budget" &&
        error.rateLimitInfo?.dailyRemainingUsd === 0
      );
    });
  });
});

describe("buildArticleMapPipeline / buildBookMapPipeline", () => {
  it("URL が CORS ブロック時は recommendedMode: text の PipelineError を送出する", async () => {
    await expect(
      buildArticleMapPipeline(
        { inputKind: "url", url: "https://example.com/blocked" },
        {
          extractUrl: async () => ({
            kind: "cors_fallback",
            url: "https://example.com/blocked",
            reason: "cors",
            recommendedMode: "text",
            message: "CORS のため取得できません。テキスト貼付を利用してください。",
          }),
        },
      ),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof PipelineError &&
        error.code === "cors_fallback" &&
        error.recommendedMode === "text"
      );
    });
  });

  it("URL が doi.org の場合は論文パイプラインへ自動引き継ぎする", async () => {
    const openAlexClient = makeOpenAlexClient({
      buildCitationGraphFromDoi: vi.fn(async () => ({
        targetNodeId: "openalex:W10" as CanonicalId,
        nodes: [
          {
            id: "openalex:W10" as CanonicalId,
            label: "Paper From URL",
            summary: "s",
            whyNeeded: "w",
            expanded: true,
            isTarget: true,
          },
        ],
        edges: [],
        removedCycleEdges: [],
        removedTransitiveEdges: [],
        seedConcepts: [],
      })),
    });

    const result = await buildArticleMapPipeline(
      { inputKind: "url", url: "https://doi.org/10.48550/arXiv.1706.03762" },
      {
        extractUrl: async () => ({
          kind: "paper_identifier",
          mode: "paper",
          url: "https://doi.org/10.48550/arXiv.1706.03762",
          identifiers: { doi: "10.48550/arxiv.1706.03762", doiSource: "doi_url" },
        }),
        openAlexClient,
      },
    );

    expect(result.graphInput.mode).toBe("paper");
    expect(result.warnings.some((w) => w.includes("論文モード"))).toBe(true);
  });

  it("記事モードで resolveWikipedia: true のとき概念ノードが重複せず全ノードが targetNodeId へ到達できる", async () => {
    const wikiClient = makeWikiClient({
      線形代数: makeWikiPage({
        title: "線形代数",
        wikidataQid: "Q82571",
        canonicalId: "wd:Q82571",
        leadLinks: [],
        bodyLinks: [],
      }),
      固有値分解: makeWikiPage({
        title: "固有値分解",
        wikidataQid: "Q190524",
        canonicalId: "wd:Q190524",
        leadLinks: ["線形代数"],
        bodyLinks: ["線形代数"],
      }),
    });

    const result = await buildArticleMapPipeline(
      {
        inputKind: "text",
        title: "線形代数入門記事",
        text: "線形代数と固有値分解と独自概念の解説。固有値分解は線形代数の応用である。独自概念も頻出する。",
        resolveWikipedia: true,
        lang: "ja",
      },
      { createWikipediaClient: () => wikiClient },
    );

    const nodes = result.graphInput.nodes;
    const labels = nodes.map((node) => node.label);
    // Wikipedia 照合に成功した概念が custom: と wd:Q... で重複していないこと
    expect(labels.filter((label) => label === "線形代数")).toHaveLength(1);
    expect(labels.filter((label) => label === "固有値分解")).toHaveLength(1);
    expect(nodes.some((node) => node.id === "wd:Q82571")).toBe(true);
    expect(nodes.some((node) => node.id === "wd:Q190524")).toBe(true);
    expect(nodes.some((node) => node.id === "custom:線形代数")).toBe(false);
    expect(nodes.some((node) => node.id === "custom:固有値分解")).toBe(false);

    // 目標ノードへ向かう逆方向 BFS ですべての非目標ノードが到達可能であること
    const reverseAdj = new Map<CanonicalId, CanonicalId[]>();
    for (const edge of result.graphInput.edges) {
      const list = reverseAdj.get(edge.target) ?? [];
      list.push(edge.source);
      reverseAdj.set(edge.target, list);
    }
    const reachable = new Set<CanonicalId>([result.graphInput.targetNodeId]);
    const queue: CanonicalId[] = [result.graphInput.targetNodeId];
    while (queue.length > 0) {
      const current = queue.shift() as CanonicalId;
      for (const prev of reverseAdj.get(current) ?? []) {
        if (!reachable.has(prev)) {
          reachable.add(prev);
          queue.push(prev);
        }
      }
    }
    for (const node of nodes) {
      expect(reachable.has(node.id)).toBe(true);
    }
    expect(
      result.promotions.some((p) => p.oldId === "custom:線形代数" && p.newId === "wd:Q82571"),
    ).toBe(true);
  });

  it("書籍モードで Wikipedia 照合オフ時は外部リクエスト 0 回で DAG を生成する", async () => {
    const createWiki = vi.fn(() => makeWikiClient({}));
    const result = await buildBookMapPipeline(
      {
        title: "機械学習の基礎",
        tocText: "第1章 線形代数\n1.1 ベクトル空間\n第2章 確率統計\n2.1 ベイズの定理",
        resolveWikipedia: false,
      },
      { createWikipediaClient: createWiki },
    );

    expect(createWiki).not.toHaveBeenCalled();
    expect(result.graphInput.mode).toBe("book");
    expect(result.graphInput.nodes.length).toBeGreaterThanOrEqual(4);
    expect(result.graphInput.edges.every((edge) => edge.evidence === "toc_order")).toBe(true);
  });
});

describe("expandNodeOneHopPipeline", () => {
  it("OpenAlex 論文ノードから 1 ホップ引用論文を追加展開する", async () => {
    const rootWork = makeWork({
      workId: "W1",
      title: "Parent",
      referencedWorkIds: ["W2", "W3"],
    });
    const refWork = makeWork({
      workId: "W3",
      title: "New Prerequisite",
      citedByCount: 500,
    });

    const openAlexClient = makeOpenAlexClient({
      fetchWorkById: vi.fn(async () => rootWork),
      fetchWorksByIds: vi.fn(async () => new Map([["W3", refWork]])),
    });

    const graph = makeBaseGraph(
      [
        {
          id: "openalex:W1",
          label: "Parent",
          summary: "p",
          whyNeeded: "w",
          expanded: false,
          isTarget: true,
        },
        {
          id: "openalex:W2",
          label: "Existing Ref",
          summary: "e",
          whyNeeded: "w",
          expanded: false,
          isTarget: false,
        },
      ],
      "openalex:W1",
    );

    const expanded = await expandNodeOneHopPipeline(graph, "openalex:W1", { openAlexClient });
    expect(expanded.addedNodeCount).toBe(1);
    expect(expanded.newNodes[0]?.id).toBe("openalex:W3");
    expect(expanded.newEdges[0]?.source).toBe("openalex:W3");
    expect(expanded.newEdges[0]?.target).toBe("openalex:W1");
    expect(expanded.newEdges[0]?.evidence).toBe("citation");
  });

  it("Wikipedia 候補バッチが全失敗した場合は例外を送出して expanded: false を維持させる", async () => {
    const client: WikipediaClient = {
      async fetchPageMetas() {
        return new Map();
      },
      async fetchPageLinks() {
        return new Map();
      },
      async fetchPages(titles) {
        if (titles.length === 1 && titles[0] === "親概念") {
          return new Map([
            [
              "親概念",
              makeWikiPage({
                title: "親概念",
                wikidataQid: "Q100",
                canonicalId: "wd:Q100",
                leadLinks: ["子概念A"],
              }),
            ],
          ]);
        }
        throw new Error("network down");
      },
    };

    const graph = makeBaseGraph(
      [
        {
          id: "wd:Q100",
          label: "親概念",
          summary: "s",
          whyNeeded: "w",
          expanded: false,
          isTarget: true,
        },
      ],
      "wd:Q100",
    );

    await expect(
      expandNodeOneHopPipeline(graph, "wd:Q100", { createWikipediaClient: () => client }),
    ).rejects.toSatisfy((error: unknown) => {
      return error instanceof PipelineError && error.code === "network_error";
    });
  });

  it("Wikipedia で追加候補が 0 件の場合は空結果を返す", async () => {
    const client = makeWikiClient({
      末端概念: makeWikiPage({
        title: "末端概念",
        wikidataQid: "Q200",
        canonicalId: "wd:Q200",
        leadLinks: [],
      }),
    });

    const graph = makeBaseGraph(
      [
        {
          id: "wd:Q200",
          label: "末端概念",
          summary: "s",
          whyNeeded: "w",
          expanded: false,
          isTarget: true,
        },
      ],
      "wd:Q200",
    );

    const expanded = await expandNodeOneHopPipeline(graph, "wd:Q200", {
      createWikipediaClient: () => client,
    });
    expect(expanded.addedNodeCount).toBe(0);
    expect(expanded.partialFailure).toBe(false);
    expect(expanded.newNodes).toEqual([]);
  });
});
