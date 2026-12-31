import type { CanonicalId, PrerequisiteEdge, PrerequisiteEvidence } from "./schema";

/** スタブ記事（リンク数が極端に少ないページ）での偽陽性を抑える分母スムージング定数 */
export const REFD_STUB_SMOOTHING = 10;

/** RefD 軽量スコアラーのデフォルト重み（未クリップで合算後に最終クリップする） */
export const REFD_WEIGHTS = {
  leadLink: 0.45,
  bodyLink: 0.2,
  asymmetricCoverage: 0.35,
  tocOrder: 0.25,
} as const;

/** エッジ候補として採用するデフォルト最小確信度 */
export const REFD_MIN_WEIGHT = 0.15;

// 浮動小数点比較の許容幅（dag.ts と整合）
const WEIGHT_EPSILON = 1e-12;

/** Wikipedia 記事のリード部および本文から抽出した正規化リンク集合 */
export interface WikipediaLinkSet {
  leadLinks: string[];
  bodyLinks: string[];
}

/** wikitext からのリンク抽出オプション */
export interface ExtractWikiLinksOptions {
  /** 自己リンク除外用の記事タイトル */
  selfTitle?: string;
  /** 自己リンク除外用の別名・リダイレクト元タイトル */
  aliasTitles?: readonly string[];
}

/** 目次順ヒント（+1: A が先 = A -> B 寄り, -1: B が先 = B -> A 寄り, 0: なし） */
export type TocOrderHint = -1 | 0 | 1;

/** RefD 判定方向（a_to_b は「A が B の前提」） */
export type RefdDirection = "a_to_b" | "b_to_a" | null;

/** RefD スコアリング対象の概念入力 */
export interface RefdConceptInput {
  readonly id: CanonicalId;
  readonly title: string;
  readonly aliasTitles?: readonly string[];
  readonly leadLinks: readonly string[];
  readonly bodyLinks: readonly string[];
}

/** RefD スコアリングの重み設定 */
export interface RefdWeights {
  leadLink: number;
  bodyLink: number;
  asymmetricCoverage: number;
  tocOrder: number;
}

/** RefD ペア評価オプション */
export interface RefdPairOptions {
  /** 目次順ヒント（+1: A -> B, -1: B -> A, 0: なし） */
  tocOrderHint?: TocOrderHint;
  /** 重み上書き（テスト・チューニング用） */
  weights?: Partial<RefdWeights>;
  /** スタブ対策分母のスムージング定数上書き */
  stubSmoothing?: number;
}

/** RefD ペア評価の詳細結果 */
export interface RefdPairScore {
  aId: CanonicalId;
  bId: CanonicalId;
  /** リード部直接リンクの有無 */
  bLeadLinksA: boolean;
  aLeadLinksB: boolean;
  /** 本文（リード含む）直接リンクの有無 */
  bBodyLinksA: boolean;
  aBodyLinksB: boolean;
  /** 両記事のリンク積集合サイズ |L(A) ∩ L(B)| */
  overlapCount: number;
  /** スタブ対策付き包含率 |L(A) ∩ L(B)| / (|L(A)| + smoothing) */
  coverageAInB: number;
  /** スタブ対策付き包含率 |L(A) ∩ L(B)| / (|L(B)| + smoothing) */
  coverageBInA: number;
  /** 非対称包含率差 coverageAInB - coverageBInA */
  asymmetricCoverage: number;
  tocOrderHint: TocOrderHint;
  /** 直接リンクまたは目次順ヒントによるゲート通過可否 */
  gatePassed: boolean;
  /** クリップ前の符号付き合算スコア（正: A -> B, 負: B -> A） */
  rawDirectionScore: number;
  /** [-1, 1] にクリップされた符号付き方向スコア */
  directionScore: number;
  /** 判定された前提向き（ゲート不通過またはタイ時は null） */
  direction: RefdDirection;
  /** [0, 1] にクリップされた前提確信度（エッジ weight 用） */
  weight: number;
  /** 採用根拠種別（直接リンクありなら refd、目次順のみなら toc_order） */
  evidence: Exclude<PrerequisiteEvidence, "citation" | "manual"> | null;
}

/** 複数概念から RefD 前提エッジを一括生成するオプション */
export interface RefdBuildGraphOptions {
  /** エッジ採用の最小確信度（既定: REFD_MIN_WEIGHT） */
  minWeight?: number;
  /** 概念 ID -> 出現順序（小さいほど先に出現＝前提寄り）の目次順マップ */
  tocOrderIndex?: ReadonlyMap<CanonicalId, number>;
  /** 重み上書き */
  weights?: Partial<RefdWeights>;
  /** スタブ対策分母のスムージング定数上書き */
  stubSmoothing?: number;
}

// 除外対象となる MediaWiki 名前空間（小文字比較）
const EXCLUDED_NAMESPACES = new Set([
  "category",
  "file",
  "image",
  "media",
  "help",
  "wikipedia",
  "wp",
  "template",
  "special",
  "user",
  "talk",
  "project",
  "module",
  "portal",
  "draft",
  "mediawiki",
  "category talk",
  "file talk",
  "image talk",
  "help talk",
  "wikipedia talk",
  "template talk",
  "user talk",
  "project talk",
  "module talk",
  "portal talk",
  "draft talk",
  "カテゴリ",
  "ファイル",
  "画像",
  "メディア",
  "ヘルプ",
  "プロジェクト",
  "テンプレート",
  "特別",
  "利用者",
  "トーク",
  "ノート",
  "モジュール",
  "ポータル",
  "下書き",
]);

// 言語間リンク判定（小文字2〜3文字の ISO コード＋任意のサブタグ、例: en:, ja:, zh-yue:）
const INTERWIKI_LANG_PREFIX_PATTERN = /^[a-z]{2,3}(?:-[a-z]{2,8})*$/;

// 本文リンク抽出の対象外とする終端セクション見出し（正規化・小文字化後）
const TERMINAL_SECTION_TITLES = new Set([
  "関連項目",
  "脚注",
  "参考文献",
  "外部リンク",
  "出典",
  "注釈",
  "引用",
  "see also",
  "references",
  "notes",
  "external links",
  "further reading",
  "citations",
  "sources",
  "bibliography",
]);

// 除外ブロックタグ（大文字小文字非区別）
const STRIP_BLOCK_PATTERNS: readonly RegExp[] = [
  /<!--[\s\S]*?-->/g,
  /<nowiki\b[^>]*>[\s\S]*?<\/nowiki>/gi,
  /<ref\b[^>]*\/>/gi,
  /<ref\b[^>]*>[\s\S]*?<\/ref>/gi,
  /<math\b[^>]*>[\s\S]*?<\/math>/gi,
  /<syntaxhighlight\b[^>]*>[\s\S]*?<\/syntaxhighlight>/gi,
  /<source\b[^>]*>[\s\S]*?<\/source>/gi,
  /<code\b[^>]*>[\s\S]*?<\/code>/gi,
  /<pre\b[^>]*>[\s\S]*?<\/pre>/gi,
];

const WIKI_LINK_PATTERN = /\[\[([^[\]|]+)(?:\|[^[\]]*)?\]\]/g;
const SECTION_HEADING_PATTERN = /^(={2,})\s*(.+?)\s*\1\s*$/;

/**
 * ロケール非依存の UTF-16 コード単位比較。
 */
function compareStrings(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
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

function clampSigned(value: number): number {
  if (value <= -1) {
    return -1;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

/**
 * MediaWiki 記事タイトルを比較・キャッシュ用に正規化する（アンダースコア統一・#section 除去・先頭 ASCII 大文字化）。
 */
export function normalizeWikiTitle(raw: string): string {
  const withoutAnchor = raw.split("#", 1)[0] ?? "";
  const compact = withoutAnchor
    .trim()
    .replace(/[\s_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (compact.length === 0) {
    return "";
  }
  const firstChar = compact.charAt(0);
  if (firstChar >= "a" && firstChar <= "z") {
    return firstChar.toUpperCase() + compact.slice(1);
  }
  return compact;
}

/**
 * 名前空間や言語間リンクかどうかを判定する。
 */
function isExcludedWikiTarget(rawTarget: string): boolean {
  const trimmed = rawTarget.trim();
  if (trimmed.length === 0 || trimmed.startsWith("#") || trimmed.startsWith(":")) {
    return true;
  }
  const colonIndex = trimmed.indexOf(":");
  if (colonIndex <= 0) {
    return false;
  }
  const prefixRaw = trimmed.slice(0, colonIndex).trim();
  const prefixNormalized = prefixRaw.replace(/_/g, " ").toLowerCase();
  if (EXCLUDED_NAMESPACES.has(prefixNormalized)) {
    return true;
  }
  // 言語間リンク（例: [[en:Matrix]], [[ja:主成分分析]], [[zh-yue:線性代數]]）
  // "simple:" のような非2〜3文字コードで一般記事名との誤爆を避けるため 2〜3 文字系と simple のみ対象
  if (prefixRaw === "simple" || INTERWIKI_LANG_PREFIX_PATTERN.test(prefixRaw)) {
    return true;
  }
  return false;
}

/**
 * wikitext からコメント・脚注・コード系ブロックを除去する。
 */
function stripNoiseBlocks(wikitext: string): string {
  let cleaned = wikitext;
  for (const pattern of STRIP_BLOCK_PATTERNS) {
    cleaned = cleaned.replace(pattern, " ");
  }
  return cleaned;
}

/**
 * wikitext からリード部と本文（終端セクション手前まで）を切り出す。
 */
function splitLeadAndBody(cleanedWikitext: string): { leadText: string; bodyText: string } {
  const lines = cleanedWikitext.split(/\r?\n/);
  const bodyLines: string[] = [];
  let leadEndLine = -1;

  for (const line of lines) {
    const headingMatch = SECTION_HEADING_PATTERN.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingTitle = headingMatch[2].replace(/'''?/g, "").trim().toLowerCase();
      if (TERMINAL_SECTION_TITLES.has(headingTitle)) {
        // 関連項目・参考文献等の終端セクション以降は本文リンクから除外する
        if (leadEndLine === -1) {
          leadEndLine = bodyLines.length;
        }
        break;
      }
      if (level === 2 && leadEndLine === -1) {
        leadEndLine = bodyLines.length;
      }
    }
    bodyLines.push(line);
  }

  const effectiveLeadEnd = leadEndLine === -1 ? bodyLines.length : leadEndLine;
  return {
    leadText: bodyLines.slice(0, effectiveLeadEnd).join("\n"),
    bodyText: bodyLines.join("\n"),
  };
}

function collectLinksFromText(text: string, selfTitles: ReadonlySet<string>): Set<string> {
  const links = new Set<string>();
  WIKI_LINK_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null = WIKI_LINK_PATTERN.exec(text);
  while (match !== null) {
    const rawTarget = match[1] ?? "";
    if (!isExcludedWikiTarget(rawTarget)) {
      const normalized = normalizeWikiTitle(rawTarget);
      if (normalized.length > 0 && !selfTitles.has(normalized)) {
        links.add(normalized);
      }
    }
    match = WIKI_LINK_PATTERN.exec(text);
  }
  return links;
}

/**
 * Wikipedia の wikitext からリード部リンク（L_lead）と本文リンク（L）を決定論的に抽出する。
 * L_lead は L の部分集合となる。
 */
export function extractWikiLinks(
  wikitext: string,
  options: ExtractWikiLinksOptions = {},
): WikipediaLinkSet {
  const selfTitles = new Set<string>();
  if (options.selfTitle) {
    const normalized = normalizeWikiTitle(options.selfTitle);
    if (normalized.length > 0) {
      selfTitles.add(normalized);
    }
  }
  if (options.aliasTitles) {
    for (const alias of options.aliasTitles) {
      const normalized = normalizeWikiTitle(alias);
      if (normalized.length > 0) {
        selfTitles.add(normalized);
      }
    }
  }

  const cleaned = stripNoiseBlocks(wikitext);
  const { leadText, bodyText } = splitLeadAndBody(cleaned);

  const leadSet = collectLinksFromText(leadText, selfTitles);
  const bodySet = collectLinksFromText(bodyText, selfTitles);
  // L_lead ⊆ L の不変条件を保証
  for (const link of leadSet) {
    bodySet.add(link);
  }

  return {
    leadLinks: [...leadSet].sort(compareStrings),
    bodyLinks: [...bodySet].sort(compareStrings),
  };
}

function buildNormalizedSet(items: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const item of items) {
    const normalized = normalizeWikiTitle(item);
    if (normalized.length > 0) {
      set.add(normalized);
    }
  }
  return set;
}

function buildCandidateTitles(concept: RefdConceptInput): Set<string> {
  const titles = new Set<string>();
  const primary = normalizeWikiTitle(concept.title);
  if (primary.length > 0) {
    titles.add(primary);
  }
  if (concept.aliasTitles) {
    for (const alias of concept.aliasTitles) {
      const normalized = normalizeWikiTitle(alias);
      if (normalized.length > 0) {
        titles.add(normalized);
      }
    }
  }
  return titles;
}

function hasAnyLink(links: ReadonlySet<string>, targets: ReadonlySet<string>): boolean {
  for (const target of targets) {
    if (links.has(target)) {
      return true;
    }
  }
  return false;
}

function countIntersection(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  let count = 0;
  for (const item of smaller) {
    if (larger.has(item)) {
      count += 1;
    }
  }
  return count;
}

/**
 * 2概念間の RefD 軽量方向スコアを算出する。
 *
 * - 向き規約: 正のスコアは `A -> B`（A が B の前提）、負のスコアは `B -> A`
 * - スタブ対策: 非対称包含率の分母に `REFD_STUB_SMOOTHING`（既定 10）を加算する
 * - クリップ位置修正: 個別項を先にクリップせず未クリップで合算し、ゲート判定と方向確定後に `[0, 1]` へクリップする
 */
export function scoreRefdPair(
  conceptA: RefdConceptInput,
  conceptB: RefdConceptInput,
  options: RefdPairOptions = {},
): RefdPairScore {
  const stubSmoothing = options.stubSmoothing ?? REFD_STUB_SMOOTHING;
  const weights = {
    ...REFD_WEIGHTS,
    ...options.weights,
  };
  const tocOrderHint: TocOrderHint = options.tocOrderHint ?? 0;

  const aTitles = buildCandidateTitles(conceptA);
  const bTitles = buildCandidateTitles(conceptB);

  const aLead = buildNormalizedSet(conceptA.leadLinks);
  const bLead = buildNormalizedSet(conceptB.leadLinks);
  const aBody = buildNormalizedSet(conceptA.bodyLinks);
  const bBody = buildNormalizedSet(conceptB.bodyLinks);
  // L_lead ⊆ L を入力側でも保証
  for (const link of aLead) {
    aBody.add(link);
  }
  for (const link of bLead) {
    bBody.add(link);
  }

  const bLeadLinksA = hasAnyLink(bLead, aTitles);
  const aLeadLinksB = hasAnyLink(aLead, bTitles);
  const bBodyLinksA = hasAnyLink(bBody, aTitles);
  const aBodyLinksB = hasAnyLink(aBody, bTitles);

  const overlapCount = countIntersection(aBody, bBody);
  const coverageAInB = overlapCount / (aBody.size + stubSmoothing);
  const coverageBInA = overlapCount / (bBody.size + stubSmoothing);
  const asymmetricCoverage = coverageAInB - coverageBInA;

  const hasDirectLink = bBodyLinksA || aBodyLinksB;
  const hasTocHint = tocOrderHint !== 0;
  const gatePassed = hasDirectLink || hasTocHint;

  const leadDiff = (bLeadLinksA ? 1 : 0) - (aLeadLinksB ? 1 : 0);
  const bodyDiff = (bBodyLinksA ? 1 : 0) - (aBodyLinksB ? 1 : 0);

  // 個別項を途中クリップせず、符号付き合算スコアをそのまま評価する
  const rawDirectionScore =
    leadDiff * weights.leadLink +
    bodyDiff * weights.bodyLink +
    asymmetricCoverage * weights.asymmetricCoverage +
    tocOrderHint * weights.tocOrder;

  if (!gatePassed || Math.abs(rawDirectionScore) <= WEIGHT_EPSILON) {
    return {
      aId: conceptA.id,
      bId: conceptB.id,
      bLeadLinksA,
      aLeadLinksB,
      bBodyLinksA,
      aBodyLinksB,
      overlapCount,
      coverageAInB,
      coverageBInA,
      asymmetricCoverage,
      tocOrderHint,
      gatePassed,
      rawDirectionScore,
      directionScore: 0,
      direction: null,
      weight: 0,
      evidence: null,
    };
  }

  const direction: RefdDirection = rawDirectionScore > 0 ? "a_to_b" : "b_to_a";
  const directionScore = clampSigned(rawDirectionScore);
  const weight = clamp01(Math.abs(rawDirectionScore));
  const evidence = hasDirectLink ? "refd" : "toc_order";

  return {
    aId: conceptA.id,
    bId: conceptB.id,
    bLeadLinksA,
    aLeadLinksB,
    bBodyLinksA,
    aBodyLinksB,
    overlapCount,
    coverageAInB,
    coverageBInA,
    asymmetricCoverage,
    tocOrderHint,
    gatePassed,
    rawDirectionScore,
    directionScore,
    direction,
    weight,
    evidence,
  };
}

function resolveTocOrderHint(
  aId: CanonicalId,
  bId: CanonicalId,
  tocOrderIndex?: ReadonlyMap<CanonicalId, number>,
): TocOrderHint {
  if (!tocOrderIndex) {
    return 0;
  }
  const aPos = tocOrderIndex.get(aId);
  const bPos = tocOrderIndex.get(bId);
  if (aPos === undefined || bPos === undefined || aPos === bPos) {
    return 0;
  }
  return aPos < bPos ? 1 : -1;
}

/**
 * 複数概念集合から RefD スコアリングによる前提エッジ候補（PrerequisiteEdge[]）を決定論的に生成する。
 */
export function buildRefdEdges(
  concepts: readonly RefdConceptInput[],
  options: RefdBuildGraphOptions = {},
): PrerequisiteEdge[] {
  const minWeight = options.minWeight ?? REFD_MIN_WEIGHT;
  const sorted = [...concepts].sort((a, b) => compareStrings(a.id, b.id));

  // 重複 Canonical ID を事前検証（dag.ts の契約と整合）
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].id === sorted[i - 1].id) {
      throw new Error(`概念 ID が重複しています: ${sorted[i].id}`);
    }
  }

  const edges: PrerequisiteEdge[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const conceptA = sorted[i];
      const conceptB = sorted[j];
      const tocOrderHint = resolveTocOrderHint(conceptA.id, conceptB.id, options.tocOrderIndex);
      const score = scoreRefdPair(conceptA, conceptB, {
        tocOrderHint,
        weights: options.weights,
        stubSmoothing: options.stubSmoothing,
      });

      if (!score.gatePassed || score.direction === null || score.evidence === null) {
        continue;
      }
      if (score.weight + WEIGHT_EPSILON < minWeight) {
        continue;
      }

      const source = score.direction === "a_to_b" ? conceptA.id : conceptB.id;
      const target = score.direction === "a_to_b" ? conceptB.id : conceptA.id;
      edges.push({
        id: `${source}->${target}`,
        source,
        target,
        weight: score.weight,
        evidence: score.evidence,
      });
    }
  }

  return edges.sort((a, b) => {
    const sourceCmp = compareStrings(a.source, b.source);
    if (sourceCmp !== 0) {
      return sourceCmp;
    }
    return compareStrings(a.target, b.target);
  });
}
