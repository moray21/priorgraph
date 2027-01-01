import { resolveCanonicalId, toCustomCanonicalId } from "./canonicalId";
import { normalizeDag } from "./dag";
import { buildRefdEdges, type RefdConceptInput } from "./refd";
import type { CanonicalId, ConceptNode, PrerequisiteEdge } from "./schema";

/** シード概念抽出のデフォルト上限件数 */
export const TEXT_EXTRACTOR_DEFAULT_LIMIT = 16;

/** 複合語マージ時の最大文字数 */
const MAX_MERGED_TERM_LENGTH = 24;

/** 浮動小数点比較の許容幅（dag.ts / refd.ts / openalex.ts と統一） */
const SCORE_EPSILON = 1e-12;

/** 抽出された語句の文字種分類 */
export type ConceptScriptKind = "ja" | "en" | "mixed";

/** テキストから抽出した正規化シード概念 */
export interface ExtractedSeedConcept {
  canonicalId: CanonicalId;
  label: string;
  normalizedKey: string;
  score: number;
  count: number;
  firstIndex: number;
  script: ConceptScriptKind;
}

/** テキスト抽出オプション */
export interface ExtractTextConceptsOptions {
  limit?: number;
  /** 追加ストップワード（正規化・小文字比較） */
  extraStopwords?: readonly string[];
  /** 複合語マージの最大文字数（既定: 24） */
  maxMergedLength?: number;
}

/** 記事シード概念から前提 DAG を構築するオプション */
export interface BuildSeedDagOptions {
  /** 記事タイトル（指定時は目標ノードとして先頭に配置） */
  targetTitle?: string;
  /** 目標ノードの ID（未指定時は targetTitle または最上位概念から解決） */
  targetId?: CanonicalId;
  /** Wikipedia 等で取得済みの RefD リンク集合（ある場合は優先利用） */
  refdConcepts?: readonly RefdConceptInput[];
  /** RefD 情報がない場合のフォールバック結線方式（既定: "star"） */
  fallbackTopology?: "star" | "none";
}

/** シード概念リストから構築した正規化 DAG */
export interface SeedConceptDagResult {
  targetNodeId: CanonicalId;
  seedConcepts: ExtractedSeedConcept[];
  nodes: ConceptNode[];
  edges: PrerequisiteEdge[];
  removedCycleEdges: PrerequisiteEdge[];
  removedTransitiveEdges: PrerequisiteEdge[];
}

// URL 除去用パターン（本文中のパス文字列が概念候補へ混入するのを防ぐ）
const URL_STRIP_PATTERN = /https?:\/\/[^\s<>"'`)\]}、。，．）」』】]+/giu;
const HAN_PATTERN = /\p{Script=Han}/u;
const KATAKANA_PATTERN = /\p{Script=Katakana}/u;
const HIRAGANA_PATTERN = /\p{Script=Hiragana}/u;
const LATIN_PATTERN = /\p{Script=Latin}/u;
const ONLY_HIRAGANA_PATTERN = /^[\p{Script=Hiragana}ー]+$/u;
const ONLY_NUMBER_OR_SYMBOL_PATTERN = /^[\p{N}\p{P}\p{S}\s]+$/u;
const PURE_HAN_OR_KATAKANA_PATTERN = /^[\p{Script=Han}\p{Script=Katakana}ー]+$/u;
const LATIN_WORD_PATTERN = /^[a-z0-9][a-z0-9'-]*[a-z0-9]$/i;
const HYPHEN_SEPARATOR_PATTERN = /^[-‐‑–—]$/;

// 日本語のひらがな・機能語・記事定型ストップワード（NFKC・小文字比較）
const JAPANESE_STOPWORDS = new Set([
  // 助詞・助動詞・接続詞・指示語・代名詞
  "ある",
  "いる",
  "する",
  "なる",
  "れる",
  "られる",
  "せる",
  "させる",
  "ない",
  "なく",
  "できる",
  "でき",
  "おり",
  "おる",
  "ため",
  "こと",
  "もの",
  "よう",
  "これ",
  "それ",
  "あれ",
  "どれ",
  "この",
  "その",
  "あの",
  "どの",
  "ここ",
  "そこ",
  "あそこ",
  "どこ",
  "こう",
  "そう",
  "どう",
  "など",
  "まで",
  "から",
  "より",
  "だけ",
  "しか",
  "ほど",
  "くらい",
  "ぐらい",
  "ばかり",
  "ながら",
  "けれど",
  "けれども",
  "しかし",
  "また",
  "および",
  "または",
  "あるいは",
  "さらに",
  "そして",
  "つまり",
  "なお",
  "ただし",
  "一方",
  "他方",
  "すでに",
  "すべて",
  "ほか",
  "うち",
  "とき",
  "ところ",
  "まま",
  "はず",
  "わけ",
  "つもり",
  "について",
  "において",
  "における",
  "による",
  "により",
  "によって",
  "として",
  "とする",
  "となる",
  "に対し",
  "に対して",
  "という",
  "といった",
  "である",
  "です",
  "ます",
  "でした",
  "ました",
  "いること",
  "すること",
  "あること",
  "なること",
  "おこなう",
  "行う",
  "用いる",
  "用い",
  "使う",
  "使い",
  "示す",
  "示し",
  "述べる",
  "考える",
  "扱う",
  "得る",
  "呼ぶ",
  "呼ばれる",
  "見る",
  "知る",
  "持つ",
  "作る",
  "行うこと",
  // 技術記事で頻出する非概念的な形式名詞・見出し語
  "場合",
  "方法",
  "手法",
  "方式",
  "利用",
  "使用",
  "活用",
  "実装",
  "解説",
  "説明",
  "紹介",
  "概要",
  "まとめ",
  "結論",
  "前提",
  "基礎",
  "基本",
  "入門",
  "応用",
  "詳細",
  "比較",
  "結果",
  "理由",
  "目的",
  "問題",
  "課題",
  "必要",
  "可能",
  "重要",
  "一般",
  "特定",
  "実際",
  "具体",
  "全体",
  "部分",
  "以下",
  "以上",
  "以前",
  "以降",
  "今回",
  "本稿",
  "記事",
  "本記事",
  "論文",
  "本論文",
  "書籍",
  "参考",
  "文献",
  "参考文献",
  "出典",
  "引用",
  "注釈",
  "脚注",
  "関連",
  "関連項目",
  "外部リンク",
  "目次",
  "索引",
  "付録",
  "まえがき",
  "あとがき",
  "はじめに",
  "おわりに",
  "例題",
  "演習",
]);

// 英語ストップワード（小文字比較）
const ENGLISH_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "if",
  "then",
  "else",
  "when",
  "at",
  "by",
  "for",
  "with",
  "about",
  "against",
  "between",
  "into",
  "through",
  "during",
  "before",
  "after",
  "above",
  "below",
  "to",
  "from",
  "up",
  "down",
  "in",
  "out",
  "on",
  "off",
  "over",
  "under",
  "again",
  "further",
  "once",
  "here",
  "there",
  "where",
  "why",
  "how",
  "all",
  "any",
  "both",
  "each",
  "few",
  "more",
  "most",
  "other",
  "some",
  "such",
  "no",
  "nor",
  "not",
  "only",
  "own",
  "same",
  "so",
  "than",
  "too",
  "very",
  "can",
  "will",
  "just",
  "should",
  "now",
  "also",
  "as",
  "is",
  "am",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "it",
  "its",
  "this",
  "that",
  "these",
  "those",
  "they",
  "them",
  "their",
  "we",
  "our",
  "us",
  "you",
  "your",
  "he",
  "him",
  "his",
  "she",
  "her",
  "which",
  "who",
  "whom",
  "what",
  "whose",
  "may",
  "might",
  "must",
  "shall",
  "would",
  "could",
  "via",
  "per",
  "etc",
  "eg",
  "ie",
  "using",
  "used",
  "use",
  "based",
  "like",
  "well",
  "one",
  "two",
  "three",
  "first",
  "second",
  "new",
  "example",
  "figure",
  "table",
  "section",
  "chapter",
  "paper",
  "article",
  "method",
  "methods",
  "approach",
  "model",
  "models",
  "system",
  "result",
  "results",
  "show",
  "shows",
  "shown",
  "given",
  "make",
  "makes",
  "made",
  "let",
  "see",
  "note",
  "notes",
  "however",
  "therefore",
  "thus",
  "hence",
  "while",
  "since",
  "because",
  "although",
  "though",
  "within",
  "without",
  "across",
  "among",
  "about",
  "including",
]);

// 簡易セグメンタ型（Intl.Segmenter 未対応環境のフォールバックと共通化）
interface RawSegment {
  segment: string;
  index: number;
  isWordLike: boolean;
}

interface CandidateToken {
  text: string;
  index: number;
  kind: "ja_compound" | "latin";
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

function normalizeKey(value: string): string {
  return value.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
}

function detectScriptKind(term: string): ConceptScriptKind {
  const hasJa =
    HAN_PATTERN.test(term) || KATAKANA_PATTERN.test(term) || HIRAGANA_PATTERN.test(term);
  const hasEn = LATIN_PATTERN.test(term);
  if (hasJa && hasEn) {
    return "mixed";
  }
  if (hasEn) {
    return "en";
  }
  return "ja";
}

function segmentText(text: string): RawSegment[] {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter("ja", { granularity: "word" });
    const out: RawSegment[] = [];
    for (const part of segmenter.segment(text)) {
      out.push({
        segment: part.segment,
        index: part.index,
        isWordLike: part.isWordLike === true,
      });
    }
    return out;
  }

  // Intl.Segmenter 非対応環境向けの軽量正規表現フォールバック
  const out: RawSegment[] = [];
  const fallbackPattern = /[\p{Script=Han}\p{Script=Katakana}ー]+|[A-Za-z][A-Za-z0-9'-]*|-|\s+|./gu;
  for (let match = fallbackPattern.exec(text); match; match = fallbackPattern.exec(text)) {
    const seg = match[0];
    const isWordLike = PURE_HAN_OR_KATAKANA_PATTERN.test(seg) || LATIN_WORD_PATTERN.test(seg);
    out.push({ segment: seg, index: match.index, isWordLike });
  }
  return out;
}

function isMergeableJaSegment(raw: string): boolean {
  return raw.length > 0 && PURE_HAN_OR_KATAKANA_PATTERN.test(raw);
}

function isMergeableLatinSegment(raw: string): boolean {
  return raw.length > 0 && /^[a-z0-9]+$/i.test(raw) && LATIN_PATTERN.test(raw);
}

/**
 * 分割されたセグメント列から、隣接する漢字/カタカナ列およびハイフン連結英単語を結合する。
 */
function buildCandidateTokens(
  segments: readonly RawSegment[],
  maxMergedLength: number,
): CandidateToken[] {
  const tokens: CandidateToken[] = [];
  let i = 0;

  while (i < segments.length) {
    const current = segments[i];
    if (!current.isWordLike) {
      i += 1;
      continue;
    }

    const normalizedSeg = current.segment.normalize("NFKC").trim();
    if (normalizedSeg.length === 0) {
      i += 1;
      continue;
    }

    // 漢字・カタカナの隣接複合語マージ（例: 自己 + 注意 + 機構 -> 自己注意機構）
    if (isMergeableJaSegment(normalizedSeg)) {
      let merged = normalizedSeg;
      const startIndex = current.index;
      let j = i + 1;
      while (j < segments.length) {
        const next = segments[j];
        const nextText = next.segment.normalize("NFKC").trim();
        if (!next.isWordLike || !isMergeableJaSegment(nextText)) {
          break;
        }
        if (merged.length + nextText.length > maxMergedLength) {
          break;
        }
        merged += nextText;
        j += 1;
      }
      tokens.push({ text: merged, index: startIndex, kind: "ja_compound" });
      i = j;
      continue;
    }

    // 英単語のハイフン連結マージ（例: Self + - + Attention -> Self-Attention）
    if (isMergeableLatinSegment(normalizedSeg)) {
      let merged = normalizedSeg;
      const startIndex = current.index;
      let j = i + 1;
      while (j + 1 < segments.length) {
        const sep = segments[j];
        const next = segments[j + 1];
        const sepText = sep.segment.normalize("NFKC");
        const nextText = next.segment.normalize("NFKC").trim();
        if (
          !HYPHEN_SEPARATOR_PATTERN.test(sepText) ||
          !next.isWordLike ||
          !isMergeableLatinSegment(nextText)
        ) {
          break;
        }
        if (merged.length + 1 + nextText.length > maxMergedLength) {
          break;
        }
        merged += `-${nextText}`;
        j += 2;
      }
      tokens.push({ text: merged, index: startIndex, kind: "latin" });
      i = j;
      continue;
    }

    i += 1;
  }

  return tokens;
}

function isValidConceptTerm(
  rawTerm: string,
  normalizedKey: string,
  stopwords: ReadonlySet<string>,
): boolean {
  if (normalizedKey.length < 2) {
    return false;
  }
  if (ONLY_NUMBER_OR_SYMBOL_PATTERN.test(normalizedKey)) {
    return false;
  }
  if (ONLY_HIRAGANA_PATTERN.test(normalizedKey)) {
    return false;
  }
  if (stopwords.has(normalizedKey)) {
    return false;
  }
  // 漢字・カタカナが一切無く、1文字英字や純数字混じりの短い雑音語を除外
  if (!HAN_PATTERN.test(rawTerm) && !KATAKANA_PATTERN.test(rawTerm)) {
    if (!LATIN_WORD_PATTERN.test(normalizedKey)) {
      return false;
    }
    if (normalizedKey.length < 2) {
      return false;
    }
  }
  return true;
}

function preferSurfaceLabel(existing: string, incoming: string): string {
  // 英字では大文字を含む表記（例: Transformer, BERT）を優先する
  const existingHasUpper = /[A-Z]/.test(existing);
  const incomingHasUpper = /[A-Z]/.test(incoming);
  if (!existingHasUpper && incomingHasUpper) {
    return incoming;
  }
  if (existingHasUpper && !incomingHasUpper) {
    return existing;
  }
  return compareUtf16(existing, incoming) <= 0 ? existing : incoming;
}

/**
 * 日英混在テキストから `Intl.Segmenter`（Unicode Script 判定＋ストップワード辞書）で
 * 正規化シード概念リストを決定論的に抽出する。
 */
export function extractSeedConceptsFromText(
  rawText: string,
  options: ExtractTextConceptsOptions = {},
): ExtractedSeedConcept[] {
  const limit = Math.max(0, options.limit ?? TEXT_EXTRACTOR_DEFAULT_LIMIT);
  if (limit === 0) {
    return [];
  }

  const cleaned = rawText.replace(URL_STRIP_PATTERN, " ").trim();
  if (cleaned.length === 0) {
    return [];
  }

  const maxMergedLength = options.maxMergedLength ?? MAX_MERGED_TERM_LENGTH;
  const stopwords = new Set<string>([...JAPANESE_STOPWORDS, ...ENGLISH_STOPWORDS]);
  if (options.extraStopwords) {
    for (const word of options.extraStopwords) {
      const key = normalizeKey(word);
      if (key.length > 0) {
        stopwords.add(key);
      }
    }
  }

  const segments = segmentText(cleaned);
  const tokens = buildCandidateTokens(segments, maxMergedLength);
  const totalLength = Math.max(1, cleaned.length);

  interface Stats {
    label: string;
    normalizedKey: string;
    count: number;
    firstIndex: number;
  }

  const statsMap = new Map<string, Stats>();
  for (const token of tokens) {
    const surface = token.text.trim();
    const key = normalizeKey(surface);
    if (!isValidConceptTerm(surface, key, stopwords)) {
      continue;
    }

    const existing = statsMap.get(key);
    if (existing) {
      existing.count += 1;
      existing.label = preferSurfaceLabel(existing.label, surface);
      if (token.index < existing.firstIndex) {
        existing.firstIndex = token.index;
      }
    } else {
      statsMap.set(key, {
        label: surface,
        normalizedKey: key,
        count: 1,
        firstIndex: token.index,
      });
    }
  }

  if (statsMap.size === 0) {
    return [];
  }

  interface ScoredEntry extends Stats {
    rawScore: number;
    canonicalId: CanonicalId;
    script: ConceptScriptKind;
  }

  const scored: ScoredEntry[] = [];
  let maxRawScore = 0;
  for (const stats of statsMap.values()) {
    const canonicalId = toCustomCanonicalId(stats.label);
    if (!canonicalId) {
      continue;
    }
    const freqScore = Math.log1p(stats.count) * 0.65;
    const earlyBonus = (1 - Math.min(1, stats.firstIndex / totalLength)) * 0.25;
    const lengthBonus = Math.min(1, stats.normalizedKey.length / 10) * 0.1;
    const rawScore = freqScore + earlyBonus + lengthBonus;
    if (rawScore > maxRawScore) {
      maxRawScore = rawScore;
    }
    scored.push({
      ...stats,
      rawScore,
      canonicalId,
      script: detectScriptKind(stats.label),
    });
  }

  const normalizer = maxRawScore > SCORE_EPSILON ? maxRawScore : 1;
  scored.sort((a, b) => {
    if (Math.abs(a.rawScore - b.rawScore) > SCORE_EPSILON) {
      return b.rawScore - a.rawScore;
    }
    if (a.count !== b.count) {
      return b.count - a.count;
    }
    if (a.firstIndex !== b.firstIndex) {
      return a.firstIndex - b.firstIndex;
    }
    return compareUtf16(a.normalizedKey, b.normalizedKey);
  });

  // Canonical ID 衝突を排除しつつ上限件数まで抽出する
  const usedIds = new Set<CanonicalId>();
  const results: ExtractedSeedConcept[] = [];
  for (const entry of scored) {
    if (usedIds.has(entry.canonicalId)) {
      continue;
    }
    usedIds.add(entry.canonicalId);
    results.push({
      canonicalId: entry.canonicalId,
      label: entry.label,
      normalizedKey: entry.normalizedKey,
      score: Math.min(1, Math.max(0, entry.rawScore / normalizer)),
      count: entry.count,
      firstIndex: entry.firstIndex,
      script: entry.script,
    });
    if (results.length >= limit) {
      break;
    }
  }

  return results;
}

/**
 * 抽出したシード概念リストから正規化済み前提 DAG（ConceptNode[] + PrerequisiteEdge[]）を構築する。
 * `refdConcepts` を渡した場合は RefD スコアラーを優先し、未提供時は目標ノードへ向かうフォールバックエッジを張る。
 */
export function buildArticleSeedDag(
  seedConcepts: readonly ExtractedSeedConcept[],
  options: BuildSeedDagOptions = {},
): SeedConceptDagResult {
  const targetTitle = options.targetTitle?.trim() ?? "";
  const fallbackTopology = options.fallbackTopology ?? "star";

  if (seedConcepts.length === 0 && targetTitle.length === 0 && !options.targetId) {
    throw new Error("シード概念または目標タイトルが空のため DAG を構築できません。");
  }

  const targetNodeId: CanonicalId =
    options.targetId ??
    (targetTitle.length > 0
      ? resolveCanonicalId({ label: targetTitle })
      : seedConcepts[0].canonicalId);
  const targetLabel =
    targetTitle.length > 0 ? targetTitle : (seedConcepts[0]?.label ?? targetNodeId);

  const nodeMap = new Map<CanonicalId, ConceptNode>();
  nodeMap.set(targetNodeId, {
    id: targetNodeId,
    label: targetLabel,
    summary: "",
    whyNeeded: "学習対象トピック",
    expanded: true,
    isTarget: true,
  });

  const tocOrderIndex = new Map<CanonicalId, number>();
  for (let i = 0; i < seedConcepts.length; i += 1) {
    const concept = seedConcepts[i];
    if (!tocOrderIndex.has(concept.canonicalId)) {
      tocOrderIndex.set(concept.canonicalId, i);
    }
    if (!nodeMap.has(concept.canonicalId)) {
      nodeMap.set(concept.canonicalId, {
        id: concept.canonicalId,
        label: concept.label,
        summary: "",
        whyNeeded: `本文から抽出した重要概念（出現 ${concept.count} 回）`,
        expanded: false,
        isTarget: false,
      });
    }
  }

  let rawEdges: PrerequisiteEdge[] = [];

  if (options.refdConcepts && options.refdConcepts.length > 0) {
    for (const refd of options.refdConcepts) {
      if (!nodeMap.has(refd.id)) {
        nodeMap.set(refd.id, {
          id: refd.id,
          label: refd.title,
          summary: "",
          whyNeeded: "参照リンク解析による関連概念",
          expanded: false,
          isTarget: refd.id === targetNodeId,
        });
      }
    }
    rawEdges = buildRefdEdges(options.refdConcepts, { tocOrderIndex });
  } else if (fallbackTopology === "star") {
    for (const concept of seedConcepts) {
      if (concept.canonicalId === targetNodeId) {
        continue;
      }
      const weight = Math.min(0.95, Math.max(0.2, concept.score));
      rawEdges.push({
        id: `${concept.canonicalId}->${targetNodeId}`,
        source: concept.canonicalId,
        target: targetNodeId,
        weight,
        evidence: "toc_order",
        reason: "本文からの抽出概念",
      });
    }
  }

  const nodes = Array.from(nodeMap.values());
  const normalized = normalizeDag(nodes, rawEdges);

  return {
    targetNodeId,
    seedConcepts: [...seedConcepts],
    nodes,
    edges: normalized.edges,
    removedCycleEdges: normalized.removedCycleEdges,
    removedTransitiveEdges: normalized.removedTransitiveEdges,
  };
}
