import { resolveCanonicalId, toCustomCanonicalId } from "../domain/canonicalId";
import { normalizeDag } from "../domain/dag";
import { detectPaperIdentifiers } from "../domain/identifier";
import {
  computeCitationEdgeWeight,
  OPENALEX_DEFAULT_MAX_CITATION_NODES,
  type OpenAlexWorkSummary,
} from "../domain/openalex";
import { buildRefdEdges, normalizeWikiTitle, type RefdConceptInput } from "../domain/refd";
import type {
  CanonicalId,
  ConceptNode,
  GraphMode,
  PrerequisiteEdge,
  PriorGraph,
  SourceMeta,
} from "../domain/schema";
import { buildArticleSeedDag, extractSeedConceptsFromText } from "../domain/textExtractor";
import { buildTocPrerequisiteDag, parseBookToc } from "../domain/tocExtractor";
import type { CreateGraphInput } from "../store/graphStore";
import {
  createOpenAlexClient,
  OpenAlexApiError,
  type OpenAlexClient,
  type OpenAlexRateLimitInfo,
} from "./openalexClient";
import { loadOpenAlexApiKey } from "./openAlexSettings";
import {
  extractFromPdfBytes,
  PdfExtractionError,
  type ExtractPdfOptions,
  type PdfExtractionResult,
} from "./pdfExtractor";
import { extractFromUrl, type ExtractUrlOptions, type UrlExtractionResult } from "./urlExtractor";
import {
  createWikipediaClient,
  WIKIPEDIA_DEFAULT_LANG,
  type WikipediaClient,
  type WikipediaPageData,
} from "./wikipediaClient";

/** 初回マップ生成のデフォルト最大ノード数（15〜20 の範囲内） */
export const PIPELINE_DEFAULT_MAX_NODES = 18;

/** 初回マップ生成のデフォルト最大ホップ数（目標=0 の最大 3 層） */
export const PIPELINE_DEFAULT_MAX_DEPTH = 2;

/** Wikipedia 1 ノードあたり展開候補として採用するリードリンク上限 */
export const PIPELINE_DEFAULT_LINKS_PER_NODE = 5;

/** 遅延展開 1 ホップあたりのデフォルト追加ノード上限 */
export const PIPELINE_DEFAULT_EXPAND_NODES = 6;

/** 記事・書籍モードで Wikipedia 照合する概念の最大件数 */
export const PIPELINE_DEFAULT_CONCEPT_LOOKUP_LIMIT = 14;

/** 遅延展開バッチサイズ（部分失敗を局所化しつつ通信効率を保つ） */
const WIKIPEDIA_WAVE_BATCH_SIZE = 6;

/** サポートする Wikipedia 言語コード */
export type WikipediaLang = "ja" | "en";

/** パイプライン進捗情報 */
export interface PipelineProgress {
  phase: "detecting" | "fetching" | "scoring" | "building" | "expanding";
  message: string;
  current?: number;
  total?: number;
}

/** Canonical ID 昇格候補（knownStore.promoteCanonicalId 呼び出し用） */
export interface CanonicalPromotionCandidate {
  oldId: CanonicalId;
  newId: CanonicalId;
  label: string;
}

/** パイプライン生成結果（graphStore.createGraph へそのまま渡せる形式） */
export interface PipelineGraphResult {
  graphInput: CreateGraphInput;
  warnings: string[];
  promotions: CanonicalPromotionCandidate[];
  rateLimitInfo?: OpenAlexRateLimitInfo;
}

/** オンデマンド遅延展開結果 */
export interface ExpandNodeResult {
  parentNodeId: CanonicalId;
  newNodes: ConceptNode[];
  newEdges: PrerequisiteEdge[];
  addedNodeCount: number;
  partialFailure: boolean;
  warnings: string[];
  promotions: CanonicalPromotionCandidate[];
  rateLimitInfo?: OpenAlexRateLimitInfo;
}

/** パイプライン固有エラーコード */
export type PipelineErrorCode =
  | "invalid_input"
  | "not_found"
  | "cors_fallback"
  | "pdf_url"
  | "pdf_error"
  | "openalex_error"
  | "network_error"
  | "empty_result";

/** UI が種別に応じたガイダンス・モード切替を表示できる構造化エラー */
export class PipelineError extends Error {
  readonly code: PipelineErrorCode;
  readonly recommendedMode?: "text" | "pdf";
  readonly openAlexError?: OpenAlexApiError;
  readonly pdfError?: PdfExtractionError;
  readonly rateLimitInfo?: OpenAlexRateLimitInfo;

  constructor(params: {
    code: PipelineErrorCode;
    message: string;
    recommendedMode?: "text" | "pdf";
    openAlexError?: OpenAlexApiError;
    pdfError?: PdfExtractionError;
    rateLimitInfo?: OpenAlexRateLimitInfo;
    cause?: unknown;
  }) {
    super(params.message, params.cause !== undefined ? { cause: params.cause } : undefined);
    this.name = "PipelineError";
    this.code = params.code;
    this.recommendedMode = params.recommendedMode;
    this.openAlexError = params.openAlexError;
    this.pdfError = params.pdfError;
    this.rateLimitInfo = params.rateLimitInfo;
  }
}

/** パイプライン共通依存注入・実行オプション */
export interface PipelineDependencies {
  signal?: AbortSignal;
  onProgress?: (progress: PipelineProgress) => void;
  onRateLimitInfo?: (info: OpenAlexRateLimitInfo) => void;
  createWikipediaClient?: (lang: WikipediaLang) => WikipediaClient;
  openAlexClient?: OpenAlexClient;
  openAlexApiKey?: string;
  extractPdf?: (
    data: ArrayBuffer | Uint8Array,
    options?: ExtractPdfOptions,
  ) => Promise<PdfExtractionResult>;
  extractUrl?: (rawUrl: string, options?: ExtractUrlOptions) => Promise<UrlExtractionResult>;
}

/** 概念モード入力 */
export interface ConceptPipelineInput {
  keyword: string;
  lang?: WikipediaLang;
  maxNodes?: number;
  maxDepth?: number;
  linksPerNode?: number;
}

/** 論文モード入力 */
export interface PaperPipelineInput {
  identifier?: string;
  pdfFile?: {
    name: string;
    data: ArrayBuffer | Uint8Array;
  };
  maxNodes?: number;
  lang?: WikipediaLang;
}

/** 記事モード入力 */
export interface ArticlePipelineInput {
  inputKind: "url" | "text";
  url?: string;
  text?: string;
  title?: string;
  lang?: WikipediaLang;
  resolveWikipedia?: boolean;
  maxNodes?: number;
}

/** 書籍モード入力 */
export interface BookPipelineInput {
  title?: string;
  tocText: string;
  lang?: WikipediaLang;
  resolveWikipedia?: boolean;
  maxNodes?: number;
}

/** 遅延展開オプション */
export interface ExpandNodeOptions extends PipelineDependencies {
  maxNewNodes?: number;
  lang?: WikipediaLang;
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") {
    return true;
  }
  if (error instanceof Error && error.name === "AbortError") {
    return true;
  }
  if (error instanceof PdfExtractionError && error.code === "aborted") {
    return true;
  }
  return false;
}

function createAbortError(): Error {
  if (typeof DOMException === "function") {
    return new DOMException("処理がキャンセルされました。", "AbortError");
  }
  const error = new Error("処理がキャンセルされました。");
  error.name = "AbortError";
  return error;
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

/**
 * OpenAlexApiError の種別に応じたユーザー向け日本語エラーメッセージを生成する。
 */
export function formatOpenAlexErrorMessage(error: OpenAlexApiError): string {
  switch (error.code) {
    case "daily_budget": {
      const resetHint =
        error.rateLimit?.resetInSeconds !== undefined
          ? `（約 ${formatResetDuration(error.rateLimit.resetInSeconds)} 後にリセット）`
          : "";
      return `OpenAlex の日次利用枠を使い切りました${resetHint}。詳細設定で任意の API キーを設定するか、時間をおいて再試行してください。`;
    }
    case "new_account_pace":
      return "OpenAlex の初回利用ペース制限に達しました。しばらく待ってから再試行してください。";
    case "key_not_activated":
      return "設定した OpenAlex API キーがまだ有効化されていません。OpenAlex のメール認証またはアカウント設定を確認してください。";
    case "unauthorized":
      return "OpenAlex API キーが無効です。キーの入力内容を確認するか、削除してキーなしで実行してください。";
    case "plan_upgrade_required":
      return "現在の OpenAlex プランではこのリクエストを実行できません。";
    case "requests_per_second":
    case "broad_boolean_query":
    case "wide_or_filter":
    case "semantic_search":
      return "OpenAlex の一時的なレート制限に達しました。少し待ってから再試行してください。";
    case "bad_request":
      return "DOI / arXiv ID の形式または OpenAlex リクエストが受け付けられませんでした。";
    case "not_found":
      return "OpenAlex 上で該当する論文が見つかりませんでした。";
    case "http_error":
      return `OpenAlex API でエラーが発生しました（HTTP ${error.status}）。`;
  }
}

/**
 * リセット秒数を短い日本語表記へ整形する（UTC 0時固定文言は使わない）。
 */
export function formatResetDuration(seconds: number): string {
  const safeSeconds = Math.max(0, Math.round(seconds));
  if (safeSeconds < 60) {
    return `${safeSeconds}秒`;
  }
  const minutes = Math.round(safeSeconds / 60);
  if (minutes < 60) {
    return `${minutes}分`;
  }
  const hours = Math.floor(minutes / 60);
  const remainMinutes = minutes % 60;
  return remainMinutes > 0 ? `${hours}時間${remainMinutes}分` : `${hours}時間`;
}

/**
 * PdfExtractionError の種別に応じたユーザー向け日本語メッセージを生成する。
 */
export function formatPdfErrorMessage(error: PdfExtractionError): string {
  switch (error.code) {
    case "encrypted":
      return "パスワードで保護された PDF は読み込めません。保護を解除した PDF を選ぶか、本文をテキストで貼り付けてください。";
    case "invalid_pdf":
      return "PDF ファイルが破損しているか、対応していない形式です。別の PDF を試すか、テキスト貼付をご利用ください。";
    case "no_text_layer":
      return "この PDF にはテキスト層が含まれていない（スキャン画像等）ため抽出できませんでした。テキストを貼り付けて作成してください。";
    case "aborted":
      return "PDF の解析をキャンセルしました。";
    case "load_failed":
      return "PDF 解析エンジンの読み込みに失敗しました。通信状況を確認するか、テキスト貼付をご利用ください。";
  }
}

function defaultCreateWikipediaClient(lang: WikipediaLang): WikipediaClient {
  return createWikipediaClient({ lang });
}

function resolveOpenAlexClient(
  deps: PipelineDependencies,
  captureRateLimit: (info: OpenAlexRateLimitInfo) => void,
): OpenAlexClient {
  if (deps.openAlexClient) {
    return deps.openAlexClient;
  }
  const apiKey = deps.openAlexApiKey ?? loadOpenAlexApiKey();
  return createOpenAlexClient({
    apiKey,
    onRateLimitInfo: captureRateLimit,
  });
}

function normalizeTextKey(text: string): string {
  return text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function truncateSummary(text: string, maxLength = 320): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLength - 1)}…`;
}

function inferWikipediaLangFromText(text: string, fallback: WikipediaLang = "ja"): WikipediaLang {
  const hasJapanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
  if (hasJapanese) {
    return "ja";
  }
  const hasLatin = /\p{Script=Latin}/u.test(text);
  if (hasLatin) {
    return "en";
  }
  return fallback;
}

function inferWikipediaLangFromNode(node: ConceptNode, fallback?: WikipediaLang): WikipediaLang {
  if (node.sourceUrl) {
    const match = node.sourceUrl.match(/^https?:\/\/([a-z]{2,3})\.wikipedia\.org\//i);
    if (match && (match[1].toLowerCase() === "ja" || match[1].toLowerCase() === "en")) {
      return match[1].toLowerCase() as WikipediaLang;
    }
  }
  if (node.id.startsWith("wiki:en:")) {
    return "en";
  }
  if (node.id.startsWith("wiki:ja:")) {
    return "ja";
  }
  return fallback ?? inferWikipediaLangFromText(node.label, WIKIPEDIA_DEFAULT_LANG);
}

function resolvePageCanonicalId(page: WikipediaPageData): CanonicalId {
  if (page.canonicalId) {
    return page.canonicalId;
  }
  return resolveCanonicalId({
    wikidataQid: page.wikidataQid,
    wikipedia: { lang: page.lang, title: page.title },
    label: page.title,
  });
}

function collectPromotionCandidates(
  promotions: CanonicalPromotionCandidate[],
  seenKeys: Set<string>,
  page: WikipediaPageData,
  extraOldId?: CanonicalId,
): void {
  if (!page.wikidataQid) {
    return;
  }
  const canonicalId = resolvePageCanonicalId(page);
  if (!canonicalId.startsWith("wd:Q")) {
    return;
  }

  const oldIds: CanonicalId[] = [];
  const wikiFallback = resolveCanonicalId({
    wikipedia: { lang: page.lang, title: page.title },
    label: page.title,
  });
  if (wikiFallback !== canonicalId) {
    oldIds.push(wikiFallback);
  }
  const requestedWikiFallback = resolveCanonicalId({
    wikipedia: { lang: page.lang, title: page.requestedTitle },
    label: page.requestedTitle,
  });
  if (requestedWikiFallback !== canonicalId) {
    oldIds.push(requestedWikiFallback);
  }
  const customFallback = toCustomCanonicalId(page.title);
  if (customFallback && customFallback !== canonicalId) {
    oldIds.push(customFallback);
  }
  if (extraOldId && extraOldId !== canonicalId) {
    oldIds.push(extraOldId);
  }

  for (const oldId of oldIds) {
    const key = `${oldId}->${canonicalId}`;
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      promotions.push({ oldId, newId: canonicalId, label: page.title });
    }
  }
}

function buildWikiConceptNode(params: {
  page: WikipediaPageData;
  depth: number;
  isTarget: boolean;
  expanded: boolean;
  whyNeeded: string;
}): ConceptNode {
  const id = resolvePageCanonicalId(params.page);
  const summary =
    params.page.summary.trim().length > 0
      ? truncateSummary(params.page.summary)
      : `「${params.page.title}」に関する Wikipedia 記事です。`;
  return {
    id,
    label: params.page.title,
    summary,
    whyNeeded: params.whyNeeded,
    sourceUrl: params.page.sourceUrl,
    depth: params.depth,
    expanded: params.expanded,
    isTarget: params.isTarget,
  };
}

/**
 * Wikipedia ページ群を小バッチで取得し、一部バッチ失敗でも取得済み結果を保持する。
 */
async function fetchWikipediaPagesResilient(params: {
  client: WikipediaClient;
  titles: readonly string[];
  signal?: AbortSignal;
}): Promise<{ pages: Map<string, WikipediaPageData>; failedBatchCount: number }> {
  const pages = new Map<string, WikipediaPageData>();
  let failedBatchCount = 0;

  for (let i = 0; i < params.titles.length; i += WIKIPEDIA_WAVE_BATCH_SIZE) {
    assertNotAborted(params.signal);
    const batch = params.titles.slice(i, i + WIKIPEDIA_WAVE_BATCH_SIZE);
    try {
      const batchResult = await params.client.fetchPages(batch, { signal: params.signal });
      for (const [key, value] of batchResult.entries()) {
        pages.set(key, value);
      }
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      failedBatchCount += 1;
    }
  }

  return { pages, failedBatchCount };
}

/**
 * 単一タイトルを Wikipedia で解決し、missing / disambiguation 時のみ searchTitles で補完する。
 */
async function resolveRootWikipediaPage(params: {
  client: WikipediaClient;
  query: string;
  signal?: AbortSignal;
}): Promise<{ page: WikipediaPageData; substitutedFrom?: string }> {
  const trimmed = params.query.trim();
  const directMap = await params.client.fetchPages([trimmed], { signal: params.signal });
  const directPage = directMap.get(trimmed);
  if (directPage && directPage.status === "ok") {
    return { page: directPage };
  }

  if (params.client.searchTitles) {
    const candidates = await params.client.searchTitles(trimmed, {
      limit: 5,
      signal: params.signal,
    });
    if (candidates.length > 0) {
      const candidateMap = await params.client.fetchPages(candidates, { signal: params.signal });
      for (const candidate of candidates) {
        const candidatePage = candidateMap.get(candidate);
        if (candidatePage && candidatePage.status === "ok") {
          return { page: candidatePage, substitutedFrom: trimmed };
        }
      }
    }
  }

  const reason =
    directPage?.status === "disambiguation"
      ? `「${trimmed}」は曖昧さ回避ページのため、より具体的な語句で検索してください。`
      : `Wikipedia で「${trimmed}」に該当する記事が見つかりませんでした。表記や言語（ja / en）を変更して再試行してください。`;
  throw new PipelineError({ code: "not_found", message: reason });
}

function validateAndNormalizeGraphInput(input: {
  title: string;
  mode: GraphMode;
  sourceMeta: SourceMeta;
  targetNodeId: CanonicalId;
  nodes: ConceptNode[];
  edges: PrerequisiteEdge[];
}): CreateGraphInput {
  if (input.nodes.length === 0) {
    throw new PipelineError({
      code: "empty_result",
      message: "概念ノードを 1 件も生成できませんでした。",
    });
  }

  const uniqueNodes = new Map<CanonicalId, ConceptNode>();
  for (const node of input.nodes) {
    if (!uniqueNodes.has(node.id)) {
      uniqueNodes.set(node.id, {
        ...node,
        isTarget: node.id === input.targetNodeId,
      });
    }
  }

  if (!uniqueNodes.has(input.targetNodeId)) {
    throw new PipelineError({
      code: "empty_result",
      message: "到達目標ノードの構築に失敗しました。",
    });
  }

  const nodeList = Array.from(uniqueNodes.values());
  const normalized = normalizeDag(nodeList, input.edges);
  return {
    title: input.title.trim().length > 0 ? input.title.trim() : "新しいマップ",
    mode: input.mode,
    sourceMeta: input.sourceMeta,
    targetNodeId: input.targetNodeId,
    nodes: nodeList,
    edges: normalized.edges,
  };
}

function toRefdConceptInput(page: WikipediaPageData): RefdConceptInput {
  return {
    id: resolvePageCanonicalId(page),
    title: page.title,
    aliasTitles: [page.requestedTitle],
    leadLinks: page.leadLinks,
    bodyLinks: page.bodyLinks,
  };
}

function buildFallbackChildToParentEdges(params: {
  parentToDiscoveredChildren: ReadonlyMap<CanonicalId, ReadonlySet<CanonicalId>>;
  existingEdges: readonly PrerequisiteEdge[];
  targetNodeId: CanonicalId;
  nodeIds: ReadonlySet<CanonicalId>;
}): PrerequisiteEdge[] {
  // 逆方向（target -> source）に到達可能なノード集合を計算し、孤立した発見ノードのみ補完結線する
  const reverseAdj = new Map<CanonicalId, CanonicalId[]>();
  const undirectedExisting = new Set<string>();
  for (const edge of params.existingEdges) {
    const list = reverseAdj.get(edge.target) ?? [];
    list.push(edge.source);
    reverseAdj.set(edge.target, list);
    undirectedExisting.add(`${edge.source}::${edge.target}`);
    undirectedExisting.add(`${edge.target}::${edge.source}`);
  }

  const reachable = new Set<CanonicalId>([params.targetNodeId]);
  const queue: CanonicalId[] = [params.targetNodeId];
  while (queue.length > 0) {
    const current = queue.shift() as CanonicalId;
    for (const prev of reverseAdj.get(current) ?? []) {
      if (!reachable.has(prev)) {
        reachable.add(prev);
        queue.push(prev);
      }
    }
  }

  const extras: PrerequisiteEdge[] = [];
  for (const [parentId, children] of params.parentToDiscoveredChildren.entries()) {
    for (const childId of children) {
      if (childId === parentId || !params.nodeIds.has(childId) || !params.nodeIds.has(parentId)) {
        continue;
      }
      if (reachable.has(childId) || undirectedExisting.has(`${childId}::${parentId}`)) {
        continue;
      }
      extras.push({
        id: `${childId}->${parentId}`,
        source: childId,
        target: parentId,
        weight: 0.2,
        evidence: "refd",
        reason: "リード部リンクから抽出した前提候補",
      });
      undirectedExisting.add(`${childId}::${parentId}`);
      undirectedExisting.add(`${parentId}::${childId}`);
      reachable.add(childId);
    }
  }

  return extras;
}

/**
 * 概念キーワードから Wikipedia + RefD で初回前提 DAG（深さ 2〜3・最大 18 ノード）を生成する。
 */
export async function buildConceptMapPipeline(
  input: ConceptPipelineInput,
  deps: PipelineDependencies = {},
): Promise<PipelineGraphResult> {
  const keyword = input.keyword.trim();
  if (keyword.length === 0) {
    throw new PipelineError({
      code: "invalid_input",
      message: "概念キーワードを入力してください。",
    });
  }

  assertNotAborted(deps.signal);
  const lang = input.lang ?? inferWikipediaLangFromText(keyword, WIKIPEDIA_DEFAULT_LANG);
  const maxNodes = Math.max(2, input.maxNodes ?? PIPELINE_DEFAULT_MAX_NODES);
  const maxDepth = Math.max(1, input.maxDepth ?? PIPELINE_DEFAULT_MAX_DEPTH);
  const linksPerNode = Math.max(1, input.linksPerNode ?? PIPELINE_DEFAULT_LINKS_PER_NODE);
  const client = (deps.createWikipediaClient ?? defaultCreateWikipediaClient)(lang);

  const warnings: string[] = [];
  const promotions: CanonicalPromotionCandidate[] = [];
  const seenPromotions = new Set<string>();

  deps.onProgress?.({ phase: "fetching", message: `「${keyword}」の Wikipedia 記事を取得中...` });
  const rootResolved = await resolveRootWikipediaPage({
    client,
    query: keyword,
    signal: deps.signal,
  });
  if (rootResolved.substitutedFrom) {
    warnings.push(
      `「${rootResolved.substitutedFrom}」に完全一致する記事がなかったため「${rootResolved.page.title}」を採用しました。`,
    );
  }

  const rootPage = rootResolved.page;
  const targetNodeId = resolvePageCanonicalId(rootPage);
  collectPromotionCandidates(promotions, seenPromotions, rootPage);

  const pagesById = new Map<CanonicalId, WikipediaPageData>([[targetNodeId, rootPage]]);
  const depthById = new Map<CanonicalId, number>([[targetNodeId, 0]]);
  const expandedIds = new Set<CanonicalId>();
  const parentToChildren = new Map<CanonicalId, Set<CanonicalId>>();
  const seenNormalizedTitles = new Set<string>([
    normalizeWikiTitle(rootPage.title),
    normalizeWikiTitle(rootPage.requestedTitle),
  ]);

  let currentFrontier: WikipediaPageData[] = [rootPage];
  let skippedCount = 0;

  for (let depth = 0; depth < maxDepth; depth += 1) {
    assertNotAborted(deps.signal);
    const remainingSlots = maxNodes - pagesById.size;
    if (remainingSlots <= 0 || currentFrontier.length === 0) {
      break;
    }

    const candidates: Array<{ parentId: CanonicalId; title: string }> = [];
    for (const parent of currentFrontier) {
      const parentId = resolvePageCanonicalId(parent);
      expandedIds.add(parentId);
      let pickedForParent = 0;
      for (const link of parent.leadLinks) {
        const normalized = normalizeWikiTitle(link);
        if (normalized.length === 0 || seenNormalizedTitles.has(normalized)) {
          continue;
        }
        seenNormalizedTitles.add(normalized);
        candidates.push({ parentId, title: link });
        pickedForParent += 1;
        if (pickedForParent >= linksPerNode || candidates.length >= remainingSlots + 4) {
          break;
        }
      }
      if (candidates.length >= remainingSlots + 4) {
        break;
      }
    }

    if (candidates.length === 0) {
      break;
    }

    deps.onProgress?.({
      phase: "fetching",
      message: `前提概念を取得中（深さ ${depth + 1} / ${maxDepth}）...`,
      current: pagesById.size,
      total: maxNodes,
    });

    const fetchResult = await fetchWikipediaPagesResilient({
      client,
      titles: candidates.map((item) => item.title),
      signal: deps.signal,
    });
    if (fetchResult.failedBatchCount > 0) {
      skippedCount += fetchResult.failedBatchCount;
    }

    const nextFrontier: WikipediaPageData[] = [];
    for (const candidate of candidates) {
      if (pagesById.size >= maxNodes) {
        break;
      }
      const page = fetchResult.pages.get(candidate.title);
      if (!page || page.status !== "ok") {
        skippedCount += 1;
        continue;
      }
      const id = resolvePageCanonicalId(page);
      if (pagesById.has(id)) {
        const children = parentToChildren.get(candidate.parentId) ?? new Set<CanonicalId>();
        children.add(id);
        parentToChildren.set(candidate.parentId, children);
        continue;
      }

      pagesById.set(id, page);
      depthById.set(id, depth + 1);
      collectPromotionCandidates(promotions, seenPromotions, page);
      const children = parentToChildren.get(candidate.parentId) ?? new Set<CanonicalId>();
      children.add(id);
      parentToChildren.set(candidate.parentId, children);
      nextFrontier.push(page);
    }

    currentFrontier = nextFrontier;
  }

  if (skippedCount > 0) {
    warnings.push(
      `一部の関連ページ（${skippedCount} 件）を取得できなかったため、取得済みノードでマップを作成しました。`,
    );
  }

  deps.onProgress?.({ phase: "scoring", message: "RefD スコアから前提順序を推定中..." });
  const refdInputs = Array.from(pagesById.values()).map(toRefdConceptInput);
  const refdEdges = buildRefdEdges(refdInputs);

  const nodeIds = new Set<CanonicalId>(pagesById.keys());
  const fallbackEdges = buildFallbackChildToParentEdges({
    parentToDiscoveredChildren: parentToChildren,
    existingEdges: refdEdges,
    targetNodeId,
    nodeIds,
  });

  const nodes: ConceptNode[] = Array.from(pagesById.entries()).map(([id, page]) =>
    buildWikiConceptNode({
      page,
      depth: depthById.get(id) ?? 0,
      isTarget: id === targetNodeId,
      expanded: id === targetNodeId || expandedIds.has(id),
      whyNeeded:
        id === targetNodeId
          ? `学習目標の概念「${page.title}」です。`
          : `「${rootPage.title}」を理解する上で参照される前提候補概念です。`,
    }),
  );

  deps.onProgress?.({ phase: "building", message: "DAG を正規化して保存中..." });
  const graphInput = validateAndNormalizeGraphInput({
    title: rootPage.title,
    mode: "concept",
    sourceMeta: {
      inputType: "keyword",
      rawInput: keyword,
      url: rootPage.sourceUrl,
    },
    targetNodeId,
    nodes,
    edges: [...refdEdges, ...fallbackEdges],
  });

  return { graphInput, warnings, promotions };
}

/**
 * 論文（DOI / arXiv ID / 論文 URL / PDF）から OpenAlex 引用論文 DAG を生成する。
 * PDF から識別子が検出できなかった場合は記事モード（mode: "article", inputType: "pdf"）へ自動フォールバックする。
 */
export async function buildPaperMapPipeline(
  input: PaperPipelineInput,
  deps: PipelineDependencies = {},
): Promise<PipelineGraphResult> {
  assertNotAborted(deps.signal);
  let latestRateLimit: OpenAlexRateLimitInfo | undefined;
  const captureRateLimit = (info: OpenAlexRateLimitInfo) => {
    latestRateLimit = info;
    deps.onRateLimitInfo?.(info);
  };

  let doi: string | undefined;
  let arxivId: string | undefined;
  let inputType: SourceMeta["inputType"] = "doi";
  let rawInput = input.identifier?.trim() ?? "";
  const warnings: string[] = [];

  if (input.pdfFile) {
    deps.onProgress?.({ phase: "detecting", message: "PDF を解析して DOI / arXiv ID を検出中..." });
    const extractPdfFn = deps.extractPdf ?? extractFromPdfBytes;
    let pdfResult: PdfExtractionResult;
    try {
      pdfResult = await extractPdfFn(input.pdfFile.data, {
        fileName: input.pdfFile.name,
        signal: deps.signal,
      });
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }
      if (error instanceof PdfExtractionError) {
        throw new PipelineError({
          code: "pdf_error",
          message: formatPdfErrorMessage(error),
          recommendedMode: "text",
          pdfError: error,
          cause: error,
        });
      }
      throw new PipelineError({
        code: "pdf_error",
        message: "PDF の解析に失敗しました。テキスト貼付をご利用ください。",
        recommendedMode: "text",
        cause: error,
      });
    }

    if (pdfResult.kind === "article_fallback") {
      warnings.push(
        "PDF から DOI / arXiv ID を検出できなかったため、本文テキスト抽出（記事モード）に切り替えました。",
      );
      const articleResult = await buildArticleFromExtractedText(
        {
          title: pdfResult.title,
          text: pdfResult.text,
          sourceMeta: {
            inputType: "pdf",
            rawInput: input.pdfFile.name,
          },
          lang: input.lang,
          resolveWikipedia: true,
          maxNodes: input.maxNodes,
        },
        deps,
      );
      return {
        ...articleResult,
        warnings: [...warnings, ...articleResult.warnings],
      };
    }

    doi = pdfResult.identifiers.doi;
    arxivId = pdfResult.identifiers.arxivId;
    inputType = "pdf";
    rawInput = input.pdfFile.name;
  } else {
    if (rawInput.length === 0) {
      throw new PipelineError({
        code: "invalid_input",
        message: "DOI・arXiv ID・論文 URL のいずれかを入力するか、PDF を選択してください。",
      });
    }
    const detected = detectPaperIdentifiers(rawInput);
    doi = detected.doi;
    arxivId = detected.arxivId;
    if (!doi && !arxivId) {
      throw new PipelineError({
        code: "invalid_input",
        message:
          "有効な DOI または arXiv ID を認識できませんでした（例: 10.48550/arXiv.1706.03762 / 1706.03762 / https://arxiv.org/abs/...）。",
      });
    }
    inputType = doi ? "doi" : "arxiv";
  }

  const client = resolveOpenAlexClient(deps, captureRateLimit);
  const maxNodes = input.maxNodes ?? OPENALEX_DEFAULT_MAX_CITATION_NODES;
  deps.onProgress?.({
    phase: "fetching",
    message: doi
      ? `OpenAlex から DOI（${doi}）の引用論文を取得中...`
      : `OpenAlex から arXiv（${arxivId}）の引用論文を取得中...`,
  });

  try {
    const citationResult = doi
      ? await client.buildCitationGraphFromDoi(doi, { maxNodes, signal: deps.signal })
      : await client.buildCitationGraphFromArxivId(arxivId as string, {
          maxNodes,
          signal: deps.signal,
        });

    if (!citationResult) {
      throw new PipelineError({
        code: "not_found",
        message: doi
          ? `OpenAlex で DOI「${doi}」の論文が見つかりませんでした。`
          : `OpenAlex で arXiv ID「${arxivId}」の論文が見つかりませんでした。`,
        rateLimitInfo: latestRateLimit,
      });
    }

    const rootNode = citationResult.nodes.find((node) => node.id === citationResult.targetNodeId);
    const graphInput = validateAndNormalizeGraphInput({
      title: rootNode?.label ?? rawInput,
      mode: "paper",
      sourceMeta: {
        inputType,
        rawInput,
        doi,
        arxivId,
        url: rootNode?.sourceUrl,
      },
      targetNodeId: citationResult.targetNodeId,
      nodes: citationResult.nodes,
      edges: citationResult.edges,
    });

    if (citationResult.nodes.length === 1) {
      warnings.push(
        "引用論文データが見つからなかったため、対象論文ノードのみでマップを作成しました。",
      );
    }

    return {
      graphInput,
      warnings,
      promotions: [],
      rateLimitInfo: latestRateLimit,
    };
  } catch (error) {
    if (isAbortError(error) || error instanceof PipelineError) {
      throw error;
    }
    if (error instanceof OpenAlexApiError) {
      throw new PipelineError({
        code: "openalex_error",
        message: formatOpenAlexErrorMessage(error),
        openAlexError: error,
        rateLimitInfo: error.rateLimit ?? latestRateLimit,
        cause: error,
      });
    }
    throw new PipelineError({
      code: "network_error",
      message:
        "OpenAlex API との通信に失敗しました。ネットワーク環境を確認して再試行してください。",
      rateLimitInfo: latestRateLimit,
      cause: error,
    });
  }
}

async function resolveSeedConceptsOnWikipedia(params: {
  seedLabels: readonly string[];
  lang: WikipediaLang;
  deps: PipelineDependencies;
}): Promise<{
  refdConcepts: RefdConceptInput[];
  pagesByNormalizedLabel: Map<string, WikipediaPageData>;
  promotions: CanonicalPromotionCandidate[];
  skippedCount: number;
}> {
  const client = (params.deps.createWikipediaClient ?? defaultCreateWikipediaClient)(params.lang);
  const limited = params.seedLabels.slice(0, PIPELINE_DEFAULT_CONCEPT_LOOKUP_LIMIT);
  const { pages, failedBatchCount } = await fetchWikipediaPagesResilient({
    client,
    titles: limited,
    signal: params.deps.signal,
  });

  const refdById = new Map<CanonicalId, RefdConceptInput>();
  const pagesByNormalizedLabel = new Map<string, WikipediaPageData>();
  const promotions: CanonicalPromotionCandidate[] = [];
  const seenPromotions = new Set<string>();
  let skippedCount = failedBatchCount;

  for (const label of limited) {
    const page = pages.get(label);
    if (!page || page.status !== "ok") {
      skippedCount += 1;
      continue;
    }
    const id = resolvePageCanonicalId(page);
    if (!refdById.has(id)) {
      refdById.set(id, toRefdConceptInput(page));
    }
    pagesByNormalizedLabel.set(normalizeTextKey(label), page);
    collectPromotionCandidates(
      promotions,
      seenPromotions,
      page,
      toCustomCanonicalId(label) ?? undefined,
    );
  }

  return {
    refdConcepts: Array.from(refdById.values()),
    pagesByNormalizedLabel,
    promotions,
    skippedCount,
  };
}

async function buildArticleFromExtractedText(
  params: {
    title: string;
    text: string;
    sourceMeta: SourceMeta;
    lang?: WikipediaLang;
    resolveWikipedia?: boolean;
    maxNodes?: number;
  },
  deps: PipelineDependencies,
): Promise<PipelineGraphResult> {
  assertNotAborted(deps.signal);
  const maxNodes = Math.max(2, params.maxNodes ?? PIPELINE_DEFAULT_MAX_NODES);
  const seedConcepts = extractSeedConceptsFromText(params.text, {
    limit: Math.max(1, maxNodes - 1),
  });
  if (seedConcepts.length === 0) {
    throw new PipelineError({
      code: "empty_result",
      message:
        "テキストから概念語句を抽出できませんでした。もう少し具体的な本文を入力してください。",
    });
  }

  const lang = params.lang ?? inferWikipediaLangFromText(params.text, WIKIPEDIA_DEFAULT_LANG);
  const warnings: string[] = [];
  let promotions: CanonicalPromotionCandidate[] = [];
  let refdConcepts: RefdConceptInput[] | undefined;
  let pagesByLabel = new Map<string, WikipediaPageData>();

  if (params.resolveWikipedia !== false) {
    deps.onProgress?.({ phase: "fetching", message: "抽出概念を Wikipedia で照合中..." });
    const resolved = await resolveSeedConceptsOnWikipedia({
      seedLabels: seedConcepts.map((item) => item.label),
      lang,
      deps,
    });
    if (resolved.refdConcepts.length > 0) {
      refdConcepts = resolved.refdConcepts;
      pagesByLabel = resolved.pagesByNormalizedLabel;
    }
    promotions = resolved.promotions;
    if (resolved.skippedCount > 0) {
      warnings.push(
        `一部概念（${resolved.skippedCount} 件）は Wikipedia 照合をスキップし、テキスト抽出ノードとして保持しました。`,
      );
    }
  }

  // Wikipedia で解決できたシード概念は canonicalId を解決済み ID へ差し替えて重複を防ぐ
  const pagesById = new Map<CanonicalId, WikipediaPageData>();
  for (const page of pagesByLabel.values()) {
    pagesById.set(resolvePageCanonicalId(page), page);
  }

  const dedupedSeeds = new Map<CanonicalId, (typeof seedConcepts)[number]>();
  for (const concept of seedConcepts) {
    const matchedPage = pagesByLabel.get(normalizeTextKey(concept.label));
    const resolvedId = matchedPage ? resolvePageCanonicalId(matchedPage) : concept.canonicalId;
    if (!dedupedSeeds.has(resolvedId)) {
      dedupedSeeds.set(resolvedId, {
        ...concept,
        canonicalId: resolvedId,
        label: matchedPage ? matchedPage.title : concept.label,
      });
    }
  }
  const resolvedSeedConcepts = Array.from(dedupedSeeds.values());

  deps.onProgress?.({ phase: "building", message: "記事の前提 DAG を構築中..." });
  const dagResult = buildArticleSeedDag(resolvedSeedConcepts, {
    targetTitle: params.title,
    refdConcepts,
  });

  // RefD エッジ採用時は目標ノード（targetNodeId）へ到達できない孤立サブグラフを補完結線する
  let edges = dagResult.edges;
  if (refdConcepts && refdConcepts.length > 0) {
    const outDegree = new Map<CanonicalId, number>();
    const reverseAdj = new Map<CanonicalId, CanonicalId[]>();
    for (const edge of edges) {
      outDegree.set(edge.source, (outDegree.get(edge.source) ?? 0) + 1);
      const list = reverseAdj.get(edge.target) ?? [];
      list.push(edge.source);
      reverseAdj.set(edge.target, list);
    }

    const fallbackEdges: PrerequisiteEdge[] = [];
    const reachable = new Set<CanonicalId>([dagResult.targetNodeId]);
    const markReachable = (startId: CanonicalId) => {
      const queue: CanonicalId[] = [startId];
      reachable.add(startId);
      while (queue.length > 0) {
        const current = queue.shift() as CanonicalId;
        for (const prev of reverseAdj.get(current) ?? []) {
          if (!reachable.has(prev)) {
            reachable.add(prev);
            queue.push(prev);
          }
        }
      }
    };
    markReachable(dagResult.targetNodeId);

    const existingEdgeIds = new Set(edges.map((edge) => edge.id));
    const connectToTarget = (sourceId: CanonicalId) => {
      if (sourceId === dagResult.targetNodeId || reachable.has(sourceId)) {
        return;
      }
      const edgeId = `${sourceId}->${dagResult.targetNodeId}`;
      if (!existingEdgeIds.has(edgeId)) {
        existingEdgeIds.add(edgeId);
        fallbackEdges.push({
          id: edgeId,
          source: sourceId,
          target: dagResult.targetNodeId,
          weight: 0.2,
          evidence: "toc_order",
          reason: "本文からの抽出概念（目標へ接続）",
        });
      }
      markReachable(sourceId);
    };

    // まず出次数 0 の末端ノードを目標へ接続して冗長エッジを抑え、残り未到達ノードも補完する
    for (const node of dagResult.nodes) {
      if (!node.isTarget && (outDegree.get(node.id) ?? 0) === 0) {
        connectToTarget(node.id);
      }
    }
    for (const node of dagResult.nodes) {
      if (!node.isTarget && !reachable.has(node.id)) {
        connectToTarget(node.id);
      }
    }
    if (fallbackEdges.length > 0) {
      edges = [...edges, ...fallbackEdges];
    }
  }

  // Wikipedia で解決できたノードへ要約・URL を反映する
  const enrichedNodes = dagResult.nodes.map((node) => {
    if (node.isTarget) {
      return { ...node, expanded: true };
    }
    const matchedPage = pagesById.get(node.id) ?? pagesByLabel.get(normalizeTextKey(node.label));
    if (!matchedPage) {
      return { ...node, expanded: false };
    }
    return {
      ...node,
      summary:
        matchedPage.summary.trim().length > 0 ? truncateSummary(matchedPage.summary) : node.summary,
      sourceUrl: matchedPage.sourceUrl ?? node.sourceUrl,
      expanded: false,
    };
  });

  const graphInput = validateAndNormalizeGraphInput({
    title: params.title,
    mode: "article",
    sourceMeta: params.sourceMeta,
    targetNodeId: dagResult.targetNodeId,
    nodes: enrichedNodes,
    edges,
  });

  return { graphInput, warnings, promotions };
}

/**
 * Web 記事 URL または貼り付けテキストから前提 DAG を生成する。
 * doi.org / arxiv.org URL は自動的に論文パイプラインへ引き継ぐ。
 */
export async function buildArticleMapPipeline(
  input: ArticlePipelineInput,
  deps: PipelineDependencies = {},
): Promise<PipelineGraphResult> {
  assertNotAborted(deps.signal);

  if (input.inputKind === "url") {
    const rawUrl = input.url?.trim() ?? "";
    if (rawUrl.length === 0) {
      throw new PipelineError({
        code: "invalid_input",
        message: "Web 記事の URL を入力してください。",
      });
    }

    deps.onProgress?.({ phase: "detecting", message: "URL を取得・解析中..." });
    const extractUrlFn = deps.extractUrl ?? extractFromUrl;
    const urlResult = await extractUrlFn(rawUrl, { signal: deps.signal });

    if (urlResult.kind === "paper_identifier") {
      const targetId = urlResult.identifiers.doi ?? urlResult.identifiers.arxivId ?? rawUrl;
      const paperResult = await buildPaperMapPipeline(
        {
          identifier: targetId,
          maxNodes: input.maxNodes,
          lang: input.lang,
        },
        deps,
      );
      return {
        ...paperResult,
        warnings: [
          "論文 URL（DOI / arXiv）を検出したため、論文モードの引用グラフとして生成しました。",
          ...paperResult.warnings,
        ],
      };
    }

    if (urlResult.kind === "pdf_url") {
      throw new PipelineError({
        code: "pdf_url",
        message: urlResult.message,
        recommendedMode: "pdf",
      });
    }

    if (urlResult.kind !== "article") {
      throw new PipelineError({
        code: "cors_fallback",
        message: urlResult.message,
        recommendedMode: urlResult.recommendedMode,
      });
    }

    return buildArticleFromExtractedText(
      {
        title: input.title?.trim() || urlResult.title,
        text: urlResult.text,
        sourceMeta: {
          inputType: "url",
          rawInput: rawUrl,
          url: urlResult.url,
        },
        lang: input.lang,
        resolveWikipedia: input.resolveWikipedia,
        maxNodes: input.maxNodes,
      },
      deps,
    );
  }

  const text = input.text?.trim() ?? "";
  if (text.length === 0) {
    throw new PipelineError({
      code: "invalid_input",
      message: "記事やドキュメントの本文テキストを入力してください。",
    });
  }

  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  const resolvedTitle =
    input.title?.trim() || (firstLine ? firstLine.slice(0, 48) : "記事の前提マップ");

  return buildArticleFromExtractedText(
    {
      title: resolvedTitle,
      text,
      sourceMeta: {
        inputType: "text",
        rawInput: text.slice(0, 200),
      },
      lang: input.lang,
      resolveWikipedia: input.resolveWikipedia,
      maxNodes: input.maxNodes,
    },
    deps,
  );
}

/**
 * 書籍目次テキストから章順序 Prior 付き前提 DAG を生成する。
 */
export async function buildBookMapPipeline(
  input: BookPipelineInput,
  deps: PipelineDependencies = {},
): Promise<PipelineGraphResult> {
  assertNotAborted(deps.signal);
  const tocText = input.tocText.trim();
  if (tocText.length === 0) {
    throw new PipelineError({
      code: "invalid_input",
      message: "書籍の目次テキストを入力してください。",
    });
  }

  const maxNodes = Math.max(2, input.maxNodes ?? PIPELINE_DEFAULT_MAX_NODES);
  const initialEntries = parseBookToc(tocText, {
    maxEntries: maxNodes - (input.title?.trim() ? 1 : 0),
  });
  if (initialEntries.length === 0) {
    throw new PipelineError({
      code: "empty_result",
      message:
        "目次から章・節の概念項目を抽出できませんでした。改行区切りで目次を入力してください。",
    });
  }

  const warnings: string[] = [];
  let promotions: CanonicalPromotionCandidate[] = [];
  let refdConcepts: RefdConceptInput[] | undefined;
  let labelToCanonicalId: Map<string, CanonicalId> | undefined;
  let pagesByLabel = new Map<string, WikipediaPageData>();

  if (input.resolveWikipedia !== false) {
    const lang = input.lang ?? inferWikipediaLangFromText(tocText, WIKIPEDIA_DEFAULT_LANG);
    deps.onProgress?.({ phase: "fetching", message: "目次の項目を Wikipedia で照合中..." });
    const resolved = await resolveSeedConceptsOnWikipedia({
      seedLabels: initialEntries.map((entry) => entry.title),
      lang,
      deps,
    });
    if (resolved.refdConcepts.length > 0) {
      refdConcepts = resolved.refdConcepts;
      pagesByLabel = resolved.pagesByNormalizedLabel;
      labelToCanonicalId = new Map<string, CanonicalId>();
      for (const [key, page] of pagesByLabel.entries()) {
        labelToCanonicalId.set(key, resolvePageCanonicalId(page));
      }
    }
    promotions = resolved.promotions;
    if (resolved.skippedCount > 0) {
      warnings.push(
        `一部項目（${resolved.skippedCount} 件）は Wikipedia 未ヒットまたは取得失敗のため、目次順エッジで補完しました。`,
      );
    }
  }

  deps.onProgress?.({ phase: "building", message: "目次順序 Prior 付き DAG を構築中..." });
  const entries = labelToCanonicalId
    ? parseBookToc(tocText, {
        maxEntries: maxNodes - (input.title?.trim() ? 1 : 0),
        labelToCanonicalId,
      })
    : initialEntries;

  const dagResult = buildTocPrerequisiteDag(entries, {
    bookTitle: input.title?.trim() || undefined,
    refdConcepts,
  });

  const enrichedNodes = dagResult.nodes.map((node) => {
    if (node.isTarget) {
      return { ...node, expanded: true };
    }
    const matchedPage = pagesByLabel.get(normalizeTextKey(node.label));
    if (!matchedPage) {
      return { ...node, expanded: false };
    }
    return {
      ...node,
      summary:
        matchedPage.summary.trim().length > 0 ? truncateSummary(matchedPage.summary) : node.summary,
      sourceUrl: matchedPage.sourceUrl ?? node.sourceUrl,
      expanded: false,
    };
  });

  const mapTitle = input.title?.trim() || entries[entries.length - 1]?.title || "書籍の前提マップ";
  const graphInput = validateAndNormalizeGraphInput({
    title: mapTitle,
    mode: "book",
    sourceMeta: {
      inputType: "toc",
      rawInput: tocText.slice(0, 200),
    },
    targetNodeId: dagResult.targetNodeId,
    nodes: enrichedNodes,
    edges: dagResult.edges,
  });

  return { graphInput, warnings, promotions };
}

/**
 * 未展開ノード（expanded: false）から 1 ホップ分の前提ノード・エッジを追加取得する。
 * 完全失敗時は例外を送出し、呼び出し元で expanded: false を維持して再試行可能にする。
 */
export async function expandNodeOneHopPipeline(
  graph: PriorGraph,
  nodeId: CanonicalId,
  options: ExpandNodeOptions = {},
): Promise<ExpandNodeResult> {
  assertNotAborted(options.signal);
  const parentNode = graph.nodes.find((node) => node.id === nodeId);
  if (!parentNode) {
    throw new PipelineError({
      code: "not_found",
      message: "展開対象のノードが見つかりませんでした。",
    });
  }

  const maxNewNodes = Math.max(1, options.maxNewNodes ?? PIPELINE_DEFAULT_EXPAND_NODES);
  const existingNodeIds = new Set<CanonicalId>(graph.nodes.map((node) => node.id));
  const warnings: string[] = [];
  const promotions: CanonicalPromotionCandidate[] = [];
  const seenPromotions = new Set<string>();

  if (nodeId.startsWith("openalex:W")) {
    let latestRateLimit: OpenAlexRateLimitInfo | undefined;
    const captureRateLimit = (info: OpenAlexRateLimitInfo) => {
      latestRateLimit = info;
      options.onRateLimitInfo?.(info);
    };
    const client = resolveOpenAlexClient(options, captureRateLimit);

    options.onProgress?.({
      phase: "expanding",
      message: `「${parentNode.label}」の引用論文を 1 ホップ取得中...`,
    });

    try {
      const parentWork = await client.fetchWorkById(nodeId, { signal: options.signal });
      if (!parentWork) {
        throw new PipelineError({
          code: "not_found",
          message: `OpenAlex 上で「${parentNode.label}」の詳細が見つかりませんでした。`,
          rateLimitInfo: latestRateLimit,
        });
      }

      const candidateRefIds = parentWork.referencedWorkIds
        .map((refId) => (refId.startsWith("openalex:") ? refId : `openalex:${refId}`))
        .filter((canonicalId) => !existingNodeIds.has(canonicalId as CanonicalId))
        .slice(0, Math.min(20, maxNewNodes * 2));

      if (candidateRefIds.length === 0) {
        return {
          parentNodeId: nodeId,
          newNodes: [],
          newEdges: [],
          addedNodeCount: 0,
          partialFailure: false,
          warnings: [],
          promotions: [],
          rateLimitInfo: latestRateLimit,
        };
      }

      const refMap = await client.fetchWorksByIds(candidateRefIds, { signal: options.signal });
      const resolvedWorks: OpenAlexWorkSummary[] = [];
      let missingCount = 0;
      for (const work of refMap.values()) {
        if (work) {
          resolvedWorks.push(work);
        } else {
          missingCount += 1;
        }
      }

      const selectedWorks = resolvedWorks
        .filter((work) => !existingNodeIds.has(work.id))
        .sort((a, b) => {
          if (a.citedByCount !== b.citedByCount) {
            return b.citedByCount - a.citedByCount;
          }
          return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        })
        .slice(0, maxNewNodes);

      const parentRefSet = new Set(parentWork.referencedWorkIds);
      const baseDepth = (parentNode.depth ?? 0) + 1;

      const newNodes: ConceptNode[] = selectedWorks.map((work) => ({
        id: work.id,
        label: work.title,
        summary:
          work.abstract.length > 0
            ? truncateSummary(work.abstract)
            : `${work.publicationYear ? `${work.publicationYear}年・` : ""}被引用数 ${work.citedByCount}`,
        whyNeeded: `「${parentNode.label}」が引用する前提論文です。`,
        sourceUrl: work.sourceUrl,
        depth: baseDepth,
        expanded: false,
        isTarget: false,
      }));

      const newEdges: PrerequisiteEdge[] = selectedWorks.map((work) => {
        const sharedCount = work.referencedWorkIds.reduce(
          (acc, ref) => acc + (parentRefSet.has(ref) ? 1 : 0),
          0,
        );
        return {
          id: `${work.id}->${nodeId}`,
          source: work.id,
          target: nodeId,
          weight: computeCitationEdgeWeight({
            citedWork: work,
            isDirectRootReference: true,
            sharedReferenceCount: sharedCount,
          }),
          evidence: "citation",
          reason: `「${parentNode.label}」からの引用`,
        };
      });

      const partialFailure = missingCount > 0;
      if (partialFailure) {
        warnings.push(`参照論文のうち ${missingCount} 件は詳細を取得できずスキップしました。`);
      }

      return {
        parentNodeId: nodeId,
        newNodes,
        newEdges,
        addedNodeCount: newNodes.length,
        partialFailure,
        warnings,
        promotions: [],
        rateLimitInfo: latestRateLimit,
      };
    } catch (error) {
      if (isAbortError(error) || error instanceof PipelineError) {
        throw error;
      }
      if (error instanceof OpenAlexApiError) {
        throw new PipelineError({
          code: "openalex_error",
          message: formatOpenAlexErrorMessage(error),
          openAlexError: error,
          rateLimitInfo: error.rateLimit ?? latestRateLimit,
          cause: error,
        });
      }
      throw new PipelineError({
        code: "network_error",
        message: "OpenAlex API との通信に失敗しました。",
        rateLimitInfo: latestRateLimit,
        cause: error,
      });
    }
  }

  // 概念 / Wikipedia / custom ノードの 1 ホップ遅延展開
  const lang = inferWikipediaLangFromNode(parentNode, options.lang);
  const client = (options.createWikipediaClient ?? defaultCreateWikipediaClient)(lang);
  options.onProgress?.({
    phase: "expanding",
    message: `「${parentNode.label}」の前提概念を Wikipedia から展開中...`,
  });

  let parentPage: WikipediaPageData;
  try {
    const resolved = await resolveRootWikipediaPage({
      client,
      query: parentNode.label,
      signal: options.signal,
    });
    parentPage = resolved.page;
    collectPromotionCandidates(promotions, seenPromotions, parentPage, parentNode.id);
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }
    if (error instanceof PipelineError && error.code === "not_found") {
      // 記事自体が存在しない場合は 0 件扱いとして展開済みにできる
      return {
        parentNodeId: nodeId,
        newNodes: [],
        newEdges: [],
        addedNodeCount: 0,
        partialFailure: false,
        warnings: [
          `Wikipedia で「${parentNode.label}」の記事が見つからず、追加候補はありませんでした。`,
        ],
        promotions: [],
      };
    }
    throw new PipelineError({
      code: "network_error",
      message: "Wikipedia からの遅延展開に失敗しました。通信状況を確認して再試行してください。",
      cause: error,
    });
  }

  const existingTitleKeys = new Set<string>();
  for (const existing of graph.nodes) {
    existingTitleKeys.add(normalizeWikiTitle(existing.label));
  }
  existingTitleKeys.add(normalizeWikiTitle(parentPage.title));

  const candidateTitles: string[] = [];
  const seenCandidateKeys = new Set<string>();
  for (const link of parentPage.leadLinks) {
    const key = normalizeWikiTitle(link);
    if (key.length === 0 || existingTitleKeys.has(key) || seenCandidateKeys.has(key)) {
      continue;
    }
    seenCandidateKeys.add(key);
    candidateTitles.push(link);
    if (candidateTitles.length >= Math.min(12, maxNewNodes * 2)) {
      break;
    }
  }

  if (candidateTitles.length === 0) {
    return {
      parentNodeId: nodeId,
      newNodes: [],
      newEdges: [],
      addedNodeCount: 0,
      partialFailure: false,
      warnings,
      promotions,
    };
  }

  const fetchResult = await fetchWikipediaPagesResilient({
    client,
    titles: candidateTitles,
    signal: options.signal,
  });

  if (
    candidateTitles.length > 0 &&
    fetchResult.pages.size === 0 &&
    fetchResult.failedBatchCount > 0
  ) {
    throw new PipelineError({
      code: "network_error",
      message: "前提概念の取得に失敗しました。通信状況を確認して再試行してください。",
    });
  }

  const addedPages: WikipediaPageData[] = [];
  let skippedCount = fetchResult.failedBatchCount;
  for (const title of candidateTitles) {
    if (addedPages.length >= maxNewNodes) {
      break;
    }
    const page = fetchResult.pages.get(title);
    if (!page || page.status !== "ok") {
      skippedCount += 1;
      continue;
    }
    const canonicalId = resolvePageCanonicalId(page);
    if (
      existingNodeIds.has(canonicalId) ||
      addedPages.some((item) => resolvePageCanonicalId(item) === canonicalId)
    ) {
      continue;
    }
    addedPages.push(page);
    collectPromotionCandidates(promotions, seenPromotions, page);
  }

  if (skippedCount > 0) {
    warnings.push(`一部候補（${skippedCount} 件）は取得できずスキップしました。`);
  }

  const baseDepth = (parentNode.depth ?? 0) + 1;
  const newNodes: ConceptNode[] = addedPages.map((page) =>
    buildWikiConceptNode({
      page,
      depth: baseDepth,
      isTarget: false,
      expanded: false,
      whyNeeded: `「${parentNode.label}」の追加前提候補として展開されました。`,
    }),
  );

  // RefD 計算時は親ノードに既存 nodeId を割り当てて既存グラフへ確実に接続する
  const parentRefdInput: RefdConceptInput = {
    id: nodeId,
    title: parentPage.title,
    aliasTitles: [parentPage.requestedTitle, parentNode.label],
    leadLinks: parentPage.leadLinks,
    bodyLinks: parentPage.bodyLinks,
  };
  const candidateEdges = buildRefdEdges([parentRefdInput, ...addedPages.map(toRefdConceptInput)]);

  const parentToNewChildren = new Map<CanonicalId, Set<CanonicalId>>([
    [nodeId, new Set(newNodes.map((node) => node.id))],
  ]);
  const fallbackEdges = buildFallbackChildToParentEdges({
    parentToDiscoveredChildren: parentToNewChildren,
    existingEdges: candidateEdges,
    targetNodeId: nodeId,
    nodeIds: new Set<CanonicalId>([nodeId, ...newNodes.map((node) => node.id)]),
  });

  // 既存ノードへの無関係エッジを混ぜず、新規ノード関与エッジのみ返す
  const newNodeIdSet = new Set<CanonicalId>(newNodes.map((node) => node.id));
  const scopedEdges = [...candidateEdges, ...fallbackEdges].filter(
    (edge) => newNodeIdSet.has(edge.source) || newNodeIdSet.has(edge.target),
  );

  return {
    parentNodeId: nodeId,
    newNodes,
    newEdges: scopedEdges,
    addedNodeCount: newNodes.length,
    partialFailure: skippedCount > 0,
    warnings,
    promotions,
  };
}
