import { normalizeOpenAlexWorkId } from "./canonicalId";
import { normalizeDag } from "./dag";
import { HttpUrlSchema, type CanonicalId, type ConceptNode, type PrerequisiteEdge } from "./schema";

/** OpenAlex /works 取得時の最小フィールド指定（非推奨・削除済みフィールドを含めない） */
export const OPENALEX_SELECT_FIELDS =
  "id,doi,ids,display_name,publication_year,type,authorships,abstract_inverted_index,primary_topic,topics,keywords,referenced_works,cited_by_count,primary_location";

/** シード概念抽出のデフォルト最大件数 */
export const OPENALEX_DEFAULT_SEED_CONCEPT_LIMIT = 12;

/** トピック採用のデフォルト最小スコア（calibrated probability のノイズ除外） */
export const OPENALEX_DEFAULT_TOPIC_MIN_SCORE = 0.1;

/** キーワード採用のデフォルト最小スコア */
export const OPENALEX_DEFAULT_KEYWORD_MIN_SCORE = 0;

/** 引用論文グラフ構築のデフォルト最大ノード数（目標論文を含む） */
export const OPENALEX_DEFAULT_MAX_CITATION_NODES = 20;

/** ルート論文の参照リストから取得するデフォルト最大件数 */
export const OPENALEX_DEFAULT_MAX_REFERENCED_FETCH = 40;

/** 要約テキストのデフォルト最大文字数 */
const MAX_SUMMARY_LENGTH = 400;

/** 浮動小数点比較の許容幅（dag.ts / refd.ts と統一） */
const SCORE_EPSILON = 1e-12;

const DOI_PREFIX_PATTERN = /^(?:doi:|https?:\/\/(?:dx\.)?doi\.org\/)/i;
const DOI_BODY_PATTERN = /^10\.\d{4,9}\/\S+$/;
const ARXIV_URL_PATTERN = /^(?:arxiv:|https?:\/\/arxiv\.org\/abs\/)/i;

/** OpenAlex 階層参照オブジェクト（domain / field / subfield） */
export interface OpenAlexHierarchyRef {
  id?: string | number | null;
  display_name?: string | null;
}

/** OpenAlex Work API の topic 生オブジェクト */
export interface OpenAlexRawTopic {
  id?: string | null;
  display_name?: string | null;
  score?: number | null;
  subfield?: OpenAlexHierarchyRef | null;
  field?: OpenAlexHierarchyRef | null;
  domain?: OpenAlexHierarchyRef | null;
}

/** OpenAlex Work API の keyword 生オブジェクト */
export interface OpenAlexRawKeyword {
  id?: string | null;
  display_name?: string | null;
  score?: number | null;
}

/** OpenAlex Work API の authorship 生オブジェクト */
export interface OpenAlexRawAuthorship {
  author?: {
    display_name?: string | null;
  } | null;
}

/** OpenAlex Work API の最小レスポンス型 */
export interface OpenAlexRawWork {
  id?: string | null;
  doi?: string | null;
  ids?: {
    openalex?: string | null;
    doi?: string | null;
    arxiv?: string | null;
  } | null;
  display_name?: string | null;
  publication_year?: number | null;
  type?: string | null;
  authorships?: OpenAlexRawAuthorship[] | null;
  is_authors_truncated?: boolean | null;
  abstract_inverted_index?: Record<string, readonly number[]> | null;
  primary_topic?: OpenAlexRawTopic | null;
  topics?: OpenAlexRawTopic[] | null;
  keywords?: OpenAlexRawKeyword[] | null;
  referenced_works?: string[] | null;
  cited_by_count?: number | null;
  primary_location?: {
    landing_page_url?: string | null;
  } | null;
}

/** 正規化・軽量化済み Topic 情報（apiCache 保存対象） */
export interface OpenAlexTopicSummary {
  id?: string;
  displayName: string;
  score: number;
  subfield?: string;
  field?: string;
  domain?: string;
}

/** 正規化・軽量化済み Keyword 情報（apiCache 保存対象） */
export interface OpenAlexKeywordSummary {
  id?: string;
  displayName: string;
  score: number;
}

/** 正規化・軽量化済み OpenAlex Work 情報（生 abstract_inverted_index は保持しない） */
export interface OpenAlexWorkSummary {
  id: CanonicalId;
  workId: string;
  doi?: string;
  arxivId?: string;
  title: string;
  authors: string[];
  isAuthorsTruncated?: boolean;
  publicationYear?: number;
  type?: string;
  abstract: string;
  citedByCount: number;
  sourceUrl?: string;
  primaryTopic?: OpenAlexTopicSummary;
  topics: OpenAlexTopicSummary[];
  keywords: OpenAlexKeywordSummary[];
  referencedWorkIds: string[];
}

/** シード概念抽出結果 */
export interface SeedConcept {
  label: string;
  normalizedKey: string;
  score: number;
  source: "keyword" | "topic";
  id?: string;
  fieldLabel?: string;
}

/** シード概念抽出オプション */
export interface ExtractSeedConceptsOptions {
  limit?: number;
  topicMinScore?: number;
  keywordMinScore?: number;
}

/** 引用論文グラフ構築オプション */
export interface BuildCitationGraphOptions extends ExtractSeedConceptsOptions {
  maxNodes?: number;
}

/** 引用論文グラフ構築結果 */
export interface CitationGraphResult {
  targetNodeId: CanonicalId;
  nodes: ConceptNode[];
  edges: PrerequisiteEdge[];
  removedCycleEdges: PrerequisiteEdge[];
  removedTransitiveEdges: PrerequisiteEdge[];
  seedConcepts: SeedConcept[];
}

function compareUtf16(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function normalizeConceptKey(label: string): string {
  return label.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
}

function clamp01(value: number): number {
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

function sanitizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  return HttpUrlSchema.safeParse(trimmed).success ? trimmed : undefined;
}

/**
 * DOI 文字列（URL 形式・`doi:` プレフィックス付き含む）を小文字の bare DOI へ正規化する。
 */
export function normalizeDoi(raw: string): string | null {
  const stripped = raw.trim().replace(DOI_PREFIX_PATTERN, "").trim().toLowerCase();
  if (!DOI_BODY_PATTERN.test(stripped)) {
    return null;
  }
  return stripped;
}

/**
 * OpenAlex Work ID（URL 形式・`openalex:` 付き・生 ID）を短縮形 `W<digits>` に正規化する。
 */
export function extractShortOpenAlexWorkId(raw: string): string | null {
  const canonicalId = normalizeOpenAlexWorkId(raw);
  if (canonicalId === null) {
    return null;
  }
  return canonicalId.slice("openalex:".length);
}

/**
 * OpenAlex `ids.arxiv`（URL 形式・`arxiv:` 付き）を bare arXiv ID に正規化する。
 */
export function normalizeArxivIdFromOpenAlex(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const stripped = raw.trim().replace(ARXIV_URL_PATTERN, "").trim();
  return stripped.length > 0 ? stripped : undefined;
}

/**
 * OpenAlex の `abstract_inverted_index` から抄録テキストを復元する。
 * 異常な巨大位置によるメモリ膨張を避けるため、密配列を使わず位置ペアをソートして連結する。
 */
export function reconstructAbstract(
  invertedIndex: Record<string, readonly number[]> | null | undefined,
): string {
  if (!invertedIndex || typeof invertedIndex !== "object") {
    return "";
  }

  const tokens: Array<{ position: number; word: string }> = [];

  for (const [rawWord, positions] of Object.entries(invertedIndex)) {
    const word = rawWord.trim();
    if (word.length === 0 || !Array.isArray(positions)) {
      continue;
    }
    for (const position of positions) {
      if (!Number.isInteger(position) || position < 0) {
        continue;
      }
      tokens.push({ position, word });
    }
  }

  if (tokens.length === 0) {
    return "";
  }

  tokens.sort((a, b) => {
    if (a.position !== b.position) {
      return a.position - b.position;
    }
    return compareUtf16(a.word, b.word);
  });

  return tokens.map((token) => token.word).join(" ");
}

function normalizeTopic(
  raw: OpenAlexRawTopic | null | undefined,
): OpenAlexTopicSummary | undefined {
  if (!raw || typeof raw.display_name !== "string") {
    return undefined;
  }
  const displayName = raw.display_name.trim();
  if (displayName.length === 0) {
    return undefined;
  }
  const score =
    typeof raw.score === "number" && Number.isFinite(raw.score) ? clamp01(raw.score) : 0;
  return {
    id: typeof raw.id === "string" && raw.id.trim().length > 0 ? raw.id.trim() : undefined,
    displayName,
    score,
    subfield:
      typeof raw.subfield?.display_name === "string" && raw.subfield.display_name.trim().length > 0
        ? raw.subfield.display_name.trim()
        : undefined,
    field:
      typeof raw.field?.display_name === "string" && raw.field.display_name.trim().length > 0
        ? raw.field.display_name.trim()
        : undefined,
    domain:
      typeof raw.domain?.display_name === "string" && raw.domain.display_name.trim().length > 0
        ? raw.domain.display_name.trim()
        : undefined,
  };
}

function normalizeKeyword(
  raw: OpenAlexRawKeyword | null | undefined,
): OpenAlexKeywordSummary | undefined {
  if (!raw || typeof raw.display_name !== "string") {
    return undefined;
  }
  const displayName = raw.display_name.trim();
  if (displayName.length === 0) {
    return undefined;
  }
  const score =
    typeof raw.score === "number" && Number.isFinite(raw.score) ? clamp01(raw.score) : 0;
  return {
    id: typeof raw.id === "string" && raw.id.trim().length > 0 ? raw.id.trim() : undefined,
    displayName,
    score,
  };
}

/**
 * OpenAlex Work API の生 JSON をキャッシュ・グラフ構築向けの軽量型へ正規化する。
 */
export function normalizeOpenAlexWork(raw: OpenAlexRawWork): OpenAlexWorkSummary | null {
  const rawId = typeof raw.id === "string" ? raw.id : raw.ids?.openalex;
  if (typeof rawId !== "string") {
    return null;
  }
  const canonicalId = normalizeOpenAlexWorkId(rawId);
  if (canonicalId === null) {
    return null;
  }
  const workId = canonicalId.slice("openalex:".length);

  const rawDoi = typeof raw.doi === "string" ? raw.doi : raw.ids?.doi;
  const doi = typeof rawDoi === "string" ? (normalizeDoi(rawDoi) ?? undefined) : undefined;
  const arxivId = normalizeArxivIdFromOpenAlex(raw.ids?.arxiv);

  const rawTitle = typeof raw.display_name === "string" ? raw.display_name.trim() : "";
  const title = rawTitle.length > 0 ? rawTitle : workId;

  const authors: string[] = [];
  for (const authorship of raw.authorships ?? []) {
    const name = authorship?.author?.display_name;
    if (typeof name === "string" && name.trim().length > 0) {
      authors.push(name.trim());
    }
  }

  const publicationYear =
    typeof raw.publication_year === "number" && Number.isInteger(raw.publication_year)
      ? raw.publication_year
      : undefined;

  const citedByCount =
    typeof raw.cited_by_count === "number" &&
    Number.isFinite(raw.cited_by_count) &&
    raw.cited_by_count >= 0
      ? Math.floor(raw.cited_by_count)
      : 0;

  const sourceUrl =
    sanitizeHttpUrl(raw.primary_location?.landing_page_url) ??
    (doi ? sanitizeHttpUrl(`https://doi.org/${doi}`) : undefined) ??
    sanitizeHttpUrl(`https://openalex.org/${workId}`);

  const primaryTopic = normalizeTopic(raw.primary_topic);
  const topics: OpenAlexTopicSummary[] = [];
  for (const rawTopic of raw.topics ?? []) {
    const normalized = normalizeTopic(rawTopic);
    if (normalized) {
      topics.push(normalized);
    }
  }

  const keywords: OpenAlexKeywordSummary[] = [];
  for (const rawKeyword of raw.keywords ?? []) {
    const normalized = normalizeKeyword(rawKeyword);
    if (normalized) {
      keywords.push(normalized);
    }
  }

  const seenRefs = new Set<string>();
  const referencedWorkIds: string[] = [];
  for (const rawRef of raw.referenced_works ?? []) {
    if (typeof rawRef !== "string") {
      continue;
    }
    const refWorkId = extractShortOpenAlexWorkId(rawRef);
    if (!refWorkId || refWorkId === workId || seenRefs.has(refWorkId)) {
      continue;
    }
    seenRefs.add(refWorkId);
    referencedWorkIds.push(refWorkId);
  }

  return {
    id: canonicalId,
    workId,
    doi,
    arxivId,
    title,
    authors,
    isAuthorsTruncated: raw.is_authors_truncated === true ? true : undefined,
    publicationYear,
    type: typeof raw.type === "string" && raw.type.trim().length > 0 ? raw.type.trim() : undefined,
    abstract: reconstructAbstract(raw.abstract_inverted_index),
    citedByCount,
    sourceUrl,
    primaryTopic,
    topics,
    keywords,
    referencedWorkIds,
  };
}

/**
 * `keywords`（未ソートのため明示的に score 降順ソート）と `topics`（`primary_topic` 含む）から
 * 決定論的なシード概念リストを抽出する。非推奨の `concepts` は参照しない。
 */
export function extractSeedConcepts(
  work: Pick<OpenAlexWorkSummary, "primaryTopic" | "topics" | "keywords">,
  options: ExtractSeedConceptsOptions = {},
): SeedConcept[] {
  const limit = options.limit ?? OPENALEX_DEFAULT_SEED_CONCEPT_LIMIT;
  const topicMinScore = options.topicMinScore ?? OPENALEX_DEFAULT_TOPIC_MIN_SCORE;
  const keywordMinScore = options.keywordMinScore ?? OPENALEX_DEFAULT_KEYWORD_MIN_SCORE;

  if (limit <= 0) {
    return [];
  }

  // 公式仕様上 Work.keywords はスコア順ではないため、必ず score 降順 -> 名前昇順で整列する
  const sortedKeywords = [...work.keywords]
    .filter((keyword) => keyword.displayName.trim().length > 0 && keyword.score >= keywordMinScore)
    .sort((a, b) => {
      if (Math.abs(b.score - a.score) > SCORE_EPSILON) {
        return b.score - a.score;
      }
      return compareUtf16(a.displayName, b.displayName);
    });

  const topicCandidates: OpenAlexTopicSummary[] = [];
  if (work.primaryTopic) {
    topicCandidates.push(work.primaryTopic);
  }
  topicCandidates.push(...work.topics);

  const sortedTopics = topicCandidates
    .filter((topic) => topic.displayName.trim().length > 0 && topic.score >= topicMinScore)
    .sort((a, b) => {
      if (Math.abs(b.score - a.score) > SCORE_EPSILON) {
        return b.score - a.score;
      }
      return compareUtf16(a.displayName, b.displayName);
    });

  const results: SeedConcept[] = [];
  const seenKeys = new Set<string>();

  for (const keyword of sortedKeywords) {
    const label = keyword.displayName.trim();
    const key = normalizeConceptKey(label);
    if (key.length === 0 || seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    results.push({
      label,
      normalizedKey: key,
      score: keyword.score,
      source: "keyword",
      id: keyword.id,
    });
    if (results.length >= limit) {
      return results;
    }
  }

  for (const topic of sortedTopics) {
    const label = topic.displayName.trim();
    const key = normalizeConceptKey(label);
    if (key.length === 0 || seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    results.push({
      label,
      normalizedKey: key,
      score: topic.score,
      source: "topic",
      id: topic.id,
      fieldLabel: topic.subfield ?? topic.field ?? topic.domain,
    });
    if (results.length >= limit) {
      return results;
    }
  }

  return results;
}

/**
 * 引用エッジ（`cited -> citing`）の決定論的確信度スコアを `[0, 1]` で算出する。
 */
export function computeCitationEdgeWeight(input: {
  citedWork: Pick<OpenAlexWorkSummary, "citedByCount">;
  isDirectRootReference: boolean;
  sharedReferenceCount: number;
}): number {
  const base = input.isDirectRootReference ? 0.55 : 0.35;
  const citationBonus = Math.min(
    0.25,
    Math.log10(Math.max(0, input.citedWork.citedByCount) + 1) / 20,
  );
  const sharedRefBonus = Math.min(0.2, Math.max(0, input.sharedReferenceCount) * 0.04);
  return clamp01(base + citationBonus + sharedRefBonus);
}

function buildWorkSummaryText(work: OpenAlexWorkSummary): string {
  if (work.abstract.length > 0) {
    if (work.abstract.length <= MAX_SUMMARY_LENGTH) {
      return work.abstract;
    }
    return `${work.abstract.slice(0, MAX_SUMMARY_LENGTH - 1)}…`;
  }
  const parts: string[] = [];
  if (work.publicationYear !== undefined) {
    parts.push(`${work.publicationYear}年`);
  }
  if (work.authors.length > 0) {
    const head = work.authors.slice(0, 3).join(", ");
    parts.push(work.authors.length > 3 ? `${head} ほか` : head);
  }
  parts.push(`被引用 ${work.citedByCount}`);
  return parts.join(" / ");
}

/**
 * ルート論文と参照論文群から、前提方向（`citedWork -> citingWork`）の
 * 正規化済み引用論文 DAG（`evidence: "citation"`）を構築する。
 */
export function buildCitationGraph(
  rootWork: OpenAlexWorkSummary,
  referencedWorks: readonly OpenAlexWorkSummary[],
  options: BuildCitationGraphOptions = {},
): CitationGraphResult {
  const maxNodes = options.maxNodes ?? OPENALEX_DEFAULT_MAX_CITATION_NODES;
  const rootRefSet = new Set(rootWork.referencedWorkIds);

  // 重複排除し、ルート自身を除いた候補論文マップを構築
  const candidateMap = new Map<string, OpenAlexWorkSummary>();
  for (const work of referencedWorks) {
    if (work.workId === rootWork.workId) {
      continue;
    }
    if (!candidateMap.has(work.workId)) {
      candidateMap.set(work.workId, work);
    }
  }

  const maxCandidateCount = Math.max(0, maxNodes - 1);
  const selectedCandidates = [...candidateMap.values()]
    .sort((a, b) => {
      const aDirect = rootRefSet.has(a.workId) ? 1 : 0;
      const bDirect = rootRefSet.has(b.workId) ? 1 : 0;
      if (bDirect !== aDirect) {
        return bDirect - aDirect;
      }
      if (b.citedByCount !== a.citedByCount) {
        return b.citedByCount - a.citedByCount;
      }
      return compareUtf16(a.id, b.id);
    })
    .slice(0, maxCandidateCount);

  const selectedWorkById = new Map<string, OpenAlexWorkSummary>();
  selectedWorkById.set(rootWork.workId, rootWork);
  for (const candidate of selectedCandidates) {
    selectedWorkById.set(candidate.workId, candidate);
  }

  const refSetByWorkId = new Map<string, Set<string>>();
  for (const work of selectedWorkById.values()) {
    refSetByWorkId.set(work.workId, new Set(work.referencedWorkIds));
  }

  const countSharedRefs = (workAId: string, workBId: string): number => {
    const setA = refSetByWorkId.get(workAId);
    const setB = refSetByWorkId.get(workBId);
    if (!setA || !setB || setA.size === 0 || setB.size === 0) {
      return 0;
    }
    let count = 0;
    for (const refId of setA) {
      if (setB.has(refId)) {
        count += 1;
      }
    }
    return count;
  };

  const nodes: ConceptNode[] = [
    {
      id: rootWork.id,
      label: rootWork.title,
      summary: buildWorkSummaryText(rootWork),
      whyNeeded: "到達目標として指定された論文",
      sourceUrl: rootWork.sourceUrl,
      expanded: true,
      isTarget: true,
    },
    ...selectedCandidates.map((work): ConceptNode => {
      const isDirect = rootRefSet.has(work.workId);
      return {
        id: work.id,
        label: work.title,
        summary: buildWorkSummaryText(work),
        whyNeeded: isDirect
          ? `${rootWork.title} が直接引用している前提文献`
          : "引用ネットワーク内で参照されている関連前提文献",
        sourceUrl: work.sourceUrl,
        expanded: false,
        isTarget: false,
      };
    }),
  ];

  // A が B を引用（A.referencedWorkIds に B が含まれる）=> B が A の前提（source: B, target: A）
  const rawEdges: PrerequisiteEdge[] = [];
  const seenEdgeIds = new Set<string>();
  const sortedWorks = [...selectedWorkById.values()].sort((a, b) => compareUtf16(a.id, b.id));

  for (const citingWork of sortedWorks) {
    const sortedRefs = [...citingWork.referencedWorkIds].sort(compareUtf16);
    for (const refWorkId of sortedRefs) {
      if (refWorkId === citingWork.workId) {
        continue;
      }
      const citedWork = selectedWorkById.get(refWorkId);
      if (!citedWork) {
        continue;
      }
      const edgeId = `${citedWork.id}->${citingWork.id}`;
      if (seenEdgeIds.has(edgeId)) {
        continue;
      }
      seenEdgeIds.add(edgeId);

      const isDirectRootReference = citingWork.workId === rootWork.workId;
      rawEdges.push({
        id: edgeId,
        source: citedWork.id,
        target: citingWork.id,
        weight: computeCitationEdgeWeight({
          citedWork,
          isDirectRootReference,
          sharedReferenceCount: countSharedRefs(citedWork.workId, citingWork.workId),
        }),
        evidence: "citation",
        reason: `${citingWork.title} の引用文献`,
      });
    }
  }

  const normalized = normalizeDag(nodes, rawEdges);

  return {
    targetNodeId: rootWork.id,
    nodes,
    edges: normalized.edges,
    removedCycleEdges: normalized.removedCycleEdges,
    removedTransitiveEdges: normalized.removedTransitiveEdges,
    seedConcepts: extractSeedConcepts(rootWork, options),
  };
}
