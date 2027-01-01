import { normalizeDoi } from "./openalex";

/** 論文識別子の検出ソース種別 */
export type PaperIdentifierSource =
  | "doi_url"
  | "doi"
  | "arxiv_url"
  | "arxiv_doi"
  | "arxiv_prefix"
  | "arxiv_id";

/** テキスト・URL から抽出した論文識別子 */
export interface DetectedPaperIdentifiers {
  doi?: string;
  arxivId?: string;
  doiSource?: Extract<PaperIdentifierSource, "doi_url" | "doi" | "arxiv_doi">;
  arxivSource?: Extract<
    PaperIdentifierSource,
    "arxiv_url" | "arxiv_doi" | "arxiv_prefix" | "arxiv_id"
  >;
}

// 既知の旧形式 arXiv アーカイブ名（2007年3月以前）
const OLD_ARXIV_ARCHIVES = new Set([
  "acc-phys",
  "adap-org",
  "alg-geom",
  "ao-sci",
  "astro-ph",
  "atom-ph",
  "bayes-an",
  "chao-dyn",
  "chem-ph",
  "cmp-lg",
  "comp-gas",
  "cond-mat",
  "cs",
  "dg-ga",
  "funct-an",
  "gr-qc",
  "hep-ex",
  "hep-lat",
  "hep-ph",
  "hep-th",
  "math",
  "math-ph",
  "mtrl-th",
  "nlin",
  "nucl-ex",
  "nucl-th",
  "patt-sol",
  "physics",
  "plasm-ph",
  "q-alg",
  "q-bio",
  "q-fin",
  "quant-ph",
  "solv-int",
  "stat",
  "supr-con",
]);

const NEW_ARXIV_BODY_PATTERN = /^(\d{2})(\d{2})\.(\d{4,5})(?:v\d+)?$/i;
const OLD_ARXIV_BODY_PATTERN = /^([a-z-]+)(?:\.([a-z]{2}))?\/(\d{2})(\d{2})(\d{3})(?:v\d+)?$/i;
const ARXIV_DOI_PREFIX_PATTERN = /^10\.48550\/arxiv\.(.+)$/i;
const ARXIV_PREFIX_STRIP_PATTERN = /^arxiv:\s*/i;
const ARXIV_URL_STRIP_PATTERN =
  /^https?:\/\/(?:(?:www|export)\.)?arxiv\.org\/(?:abs|pdf|html|e-print)\//i;

const DOI_URL_TEXT_PATTERN =
  /https?:\/\/(?:dx\.)?doi\.org\/(10\.\d{4,9}\/[^\s<>"'`)\]}、。，．）」』】\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+)/giu;
const DOI_TEXT_PATTERN =
  /\b(?:doi:\s*)?(10\.\d{4,9}\/[^\s<>"'`)\]}、。，．）」』】\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+)/giu;

const ARXIV_URL_TEXT_PATTERN =
  /https?:\/\/(?:(?:www|export)\.)?arxiv\.org\/(?:abs|pdf|html|e-print)\/((?:[a-z-]+(?:\.[a-z]{2})?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?)(?:\.pdf)?(?=[/?#\s"'<>)\]}.,;:]|$)/gi;
const ARXIV_PREFIX_TEXT_PATTERN =
  /\barxiv\s*:\s*((?:[a-z-]+(?:\.[a-z]{2})?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?)/gi;
const ARXIV_OLD_TEXT_PATTERN = /\b([a-z-]+(?:\.[a-z]{2})?\/\d{7}(?:v\d+)?)(?=[\s"'<>)\]}.,;:]|$)/gi;
const ARXIV_NEW_BARE_PATTERN = /\b(\d{4}\.\d{4,5}(?:v\d+)?)\b/gi;

// 末尾に付随しがちな句読点や閉じ括弧を除去する
function trimTrailingPunctuation(raw: string): string {
  return raw.replace(/[.,;:!?'"`)\]}、。，．）」』】]+$/u, "").trim();
}

function isValidYearMonth(yy: number, mm: number): boolean {
  if (mm < 1 || mm > 12) {
    return false;
  }
  // arXiv 運用開始は 1991年8月（9108）〜 2090年までを妥当な範囲とする
  if (yy >= 91 && yy <= 99) {
    return yy > 91 || mm >= 8;
  }
  return yy >= 0 && yy <= 90;
}

/**
 * PDF テキスト抽出由来のハイフン改行・特殊空白・記号分断を識別子判定向けに正規化する。
 */
export function normalizePdfTextForIdDetection(rawText: string): string {
  return rawText
    .normalize("NFKC")
    .replace(/\u00a0/g, " ")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/-\s*\r?\n\s*/g, "-")
    .replace(/\b(10\.\d{4,9})\s*\/\s*/gi, "$1/")
    .replace(/\barxiv\s*:\s*/gi, "arXiv:");
}

/**
 * arXiv ID（新形式・旧形式・サブジェクトクラス付き・URL・arXiv DOI・バージョン付き）を
 * バージョン除去済みの bare arXiv ID に正規化する。
 */
export function normalizeArxivId(raw: string): string | null {
  let candidate = trimTrailingPunctuation(raw.normalize("NFKC").trim());
  if (candidate.length === 0) {
    return null;
  }

  // URL 形式（末尾 .pdf / クエリ / フラグメント除去）
  if (ARXIV_URL_STRIP_PATTERN.test(candidate)) {
    candidate = candidate.replace(ARXIV_URL_STRIP_PATTERN, "").split(/[?#]/, 1)[0] ?? "";
    candidate = candidate.replace(/\.pdf$/i, "");
  }

  // doi: / doi.org URL 経由の arXiv DOI
  const maybeDoi = normalizeDoi(candidate);
  if (maybeDoi) {
    const arxivDoiMatch = ARXIV_DOI_PREFIX_PATTERN.exec(maybeDoi);
    if (arxivDoiMatch?.[1]) {
      candidate = arxivDoiMatch[1];
    }
  }

  // arXiv: プレフィックス除去
  candidate = candidate.replace(ARXIV_PREFIX_STRIP_PATTERN, "").trim();

  // バージョン除去と妥当性チェック（新形式: YYMM.NNNN(N)）
  const newMatch = NEW_ARXIV_BODY_PATTERN.exec(candidate);
  if (newMatch) {
    const yy = Number.parseInt(newMatch[1], 10);
    const mm = Number.parseInt(newMatch[2], 10);
    if (!isValidYearMonth(yy, mm)) {
      return null;
    }
    return `${newMatch[1]}${newMatch[2]}.${newMatch[3]}`;
  }

  // 旧形式: archive(.SUB)?/YYMMNNN
  const oldMatch = OLD_ARXIV_BODY_PATTERN.exec(candidate);
  if (oldMatch) {
    const archive = oldMatch[1].toLowerCase();
    if (!OLD_ARXIV_ARCHIVES.has(archive)) {
      return null;
    }
    const yy = Number.parseInt(oldMatch[3], 10);
    const mm = Number.parseInt(oldMatch[4], 10);
    if (!isValidYearMonth(yy, mm)) {
      return null;
    }
    const subject = oldMatch[2] ? `.${oldMatch[2].toUpperCase()}` : "";
    return `${archive}${subject}/${oldMatch[3]}${oldMatch[4]}${oldMatch[5]}`;
  }

  return null;
}

/**
 * テキストまたは URL から arXiv ID を抽出する。
 * URL → arXiv DOI → arXiv: プレフィックス → 旧形式 → 裸の新形式（周辺文脈検証あり）の順で判定する。
 */
export function extractArxivIdFromText(rawText: string): {
  arxivId: string;
  source: Extract<PaperIdentifierSource, "arxiv_url" | "arxiv_doi" | "arxiv_prefix" | "arxiv_id">;
} | null {
  const normalized = normalizePdfTextForIdDetection(rawText);

  // 1. URL 形式
  ARXIV_URL_TEXT_PATTERN.lastIndex = 0;
  for (
    let match = ARXIV_URL_TEXT_PATTERN.exec(normalized);
    match;
    match = ARXIV_URL_TEXT_PATTERN.exec(normalized)
  ) {
    const arxivId = normalizeArxivId(match[1]);
    if (arxivId) {
      return { arxivId, source: "arxiv_url" };
    }
  }

  // 2. arXiv DOI（10.48550/arXiv.<id>）
  const doi = extractDoiFromText(normalized);
  if (doi && ARXIV_DOI_PREFIX_PATTERN.test(doi.doi)) {
    const arxivId = normalizeArxivId(doi.doi);
    if (arxivId) {
      return { arxivId, source: "arxiv_doi" };
    }
  }

  // 3. 明示プレフィックス（arXiv:...）
  ARXIV_PREFIX_TEXT_PATTERN.lastIndex = 0;
  for (
    let match = ARXIV_PREFIX_TEXT_PATTERN.exec(normalized);
    match;
    match = ARXIV_PREFIX_TEXT_PATTERN.exec(normalized)
  ) {
    const arxivId = normalizeArxivId(match[1]);
    if (arxivId) {
      return { arxivId, source: "arxiv_prefix" };
    }
  }

  // 4. 旧形式（archive/YYMMNNN）
  ARXIV_OLD_TEXT_PATTERN.lastIndex = 0;
  for (
    let match = ARXIV_OLD_TEXT_PATTERN.exec(normalized);
    match;
    match = ARXIV_OLD_TEXT_PATTERN.exec(normalized)
  ) {
    const arxivId = normalizeArxivId(match[1]);
    if (arxivId) {
      return { arxivId, source: "arxiv_id" };
    }
  }

  // 5. 裸の新形式は誤検知防止のため入力が単独 ID か、近傍に arXiv/preprint 文脈がある場合のみ採用
  const trimmed = normalized.trim();
  const standalone = normalizeArxivId(trimmed);
  if (standalone) {
    return { arxivId: standalone, source: "arxiv_id" };
  }

  ARXIV_NEW_BARE_PATTERN.lastIndex = 0;
  for (
    let match = ARXIV_NEW_BARE_PATTERN.exec(normalized);
    match;
    match = ARXIV_NEW_BARE_PATTERN.exec(normalized)
  ) {
    const start = Math.max(0, match.index - 24);
    const context = normalized.slice(start, match.index + match[0].length + 24);
    if (!/arxiv|preprint/i.test(context)) {
      continue;
    }
    const arxivId = normalizeArxivId(match[1]);
    if (arxivId) {
      return { arxivId, source: "arxiv_id" };
    }
  }

  return null;
}

/**
 * テキストまたは URL から最初の有効な DOI を抽出する。
 */
export function extractDoiFromText(rawText: string): {
  doi: string;
  source: Extract<PaperIdentifierSource, "doi_url" | "doi" | "arxiv_doi">;
} | null {
  const normalized = normalizePdfTextForIdDetection(rawText);

  // URL 形式を優先
  DOI_URL_TEXT_PATTERN.lastIndex = 0;
  for (
    let match = DOI_URL_TEXT_PATTERN.exec(normalized);
    match;
    match = DOI_URL_TEXT_PATTERN.exec(normalized)
  ) {
    const cleaned = trimTrailingPunctuation(match[1]);
    const doi = normalizeDoi(cleaned);
    if (doi) {
      return {
        doi,
        source: ARXIV_DOI_PREFIX_PATTERN.test(doi) ? "arxiv_doi" : "doi_url",
      };
    }
  }

  DOI_TEXT_PATTERN.lastIndex = 0;
  for (
    let match = DOI_TEXT_PATTERN.exec(normalized);
    match;
    match = DOI_TEXT_PATTERN.exec(normalized)
  ) {
    const cleaned = trimTrailingPunctuation(match[1]);
    const doi = normalizeDoi(cleaned);
    if (doi) {
      return {
        doi,
        source: ARXIV_DOI_PREFIX_PATTERN.test(doi) ? "arxiv_doi" : "doi",
      };
    }
  }

  return null;
}

/**
 * 先頭ページテキストや URL から DOI / arXiv ID をまとめて判定する。
 * `10.48550/arXiv.<id>` のように両方を表す場合は双方のフィールドを設定する。
 */
export function detectPaperIdentifiers(rawText: string): DetectedPaperIdentifiers {
  const result: DetectedPaperIdentifiers = {};
  const doiHit = extractDoiFromText(rawText);
  if (doiHit) {
    result.doi = doiHit.doi;
    result.doiSource = doiHit.source;
  }

  const arxivHit = extractArxivIdFromText(rawText);
  if (arxivHit) {
    result.arxivId = arxivHit.arxivId;
    result.arxivSource = arxivHit.source;
  }

  return result;
}
