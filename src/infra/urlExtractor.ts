import { detectPaperIdentifiers, type DetectedPaperIdentifiers } from "../domain/identifier";
import { HttpUrlSchema } from "../domain/schema";
import {
  buildArticleSeedDag,
  extractSeedConceptsFromText,
  type ExtractedSeedConcept,
  type SeedConceptDagResult,
} from "../domain/textExtractor";

/** Web URL 取得のデフォルトタイムアウト（ms） */
export const URL_FETCH_DEFAULT_TIMEOUT_MS = 10_000;

/** HTML 本文抽出時のデフォルト最大文字数 */
export const URL_EXTRACT_DEFAULT_MAX_TEXT_LENGTH = 40_000;

/** HTML 応答サイズの上限（バイト、既定 2 MB） */
export const URL_FETCH_DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

/** HTML パース用関数（テスト差し替え用 DI） */
export type HtmlArticleParser = (html: string, url: string) => { title: string; text: string };

/** URL 抽出オプション */
export interface ExtractUrlOptions {
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxTextLength?: number;
  maxBytes?: number;
  seedLimit?: number;
  parseHtml?: HtmlArticleParser;
}

/** DOI / arXiv URL を HTML 取得前に短絡検出した結果 */
export interface UrlPaperIdentifierResult {
  kind: "paper_identifier";
  mode: "paper";
  url: string;
  identifiers: DetectedPaperIdentifiers;
}

/** PDF URL を検出した結果 */
export interface UrlPdfRedirectResult {
  kind: "pdf_url";
  url: string;
  recommendedMode: "pdf";
  message: string;
}

/** CORS ブロックや HTTP エラーにより手動フォールバック案内を返す結果 */
export interface UrlFallbackResult {
  kind: "cors_fallback" | "fetch_error";
  url: string;
  reason: "cors" | "http_error" | "timeout" | "too_large" | "empty_content" | "invalid_url";
  status?: number;
  recommendedMode: "text" | "pdf";
  message: string;
}

/** HTML 記事抽出に成功した結果 */
export interface UrlArticleResult {
  kind: "article";
  mode: "article";
  url: string;
  title: string;
  text: string;
  seedConcepts: ExtractedSeedConcept[];
  dag: SeedConceptDagResult;
}

/** URL 抽出器の判別共用体レスポンス */
export type UrlExtractionResult =
  | UrlPaperIdentifierResult
  | UrlPdfRedirectResult
  | UrlFallbackResult
  | UrlArticleResult;

const NOISE_SELECTOR = "script,style,noscript,svg,nav,header,footer,aside,form,iframe";
const KNOWN_PAPER_HOST_PATTERN = /^(?:(?:dx\.)?doi\.org|(?:(?:www|export)\.)?arxiv\.org)$/i;

function isLikelyPdfUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return /\.pdf$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function cleanExtractedText(raw: string, maxTextLength: number): string {
  const normalized = raw
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return normalized.length > maxTextLength ? normalized.slice(0, maxTextLength) : normalized;
}

/**
 * ブラウザ `DOMParser`（不在時は軽量タグ除去フォールバック）で HTML からタイトルと本文を抽出する。
 */
export function parseHtmlArticle(
  html: string,
  url: string,
  maxTextLength = URL_EXTRACT_DEFAULT_MAX_TEXT_LENGTH,
): { title: string; text: string } {
  if (typeof DOMParser === "function") {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");

    for (const el of Array.from(doc.querySelectorAll(NOISE_SELECTOR))) {
      el.remove();
    }

    const ogTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim();
    const h1Text = doc.querySelector("h1")?.textContent?.trim();
    const docTitle = doc.title?.trim();
    const title = ogTitle || h1Text || docTitle || url;

    const container = doc.querySelector("article") ?? doc.querySelector("main") ?? doc.body;
    const rawText = container?.textContent ?? "";
    return { title, text: cleanExtractedText(rawText, maxTextLength) };
  }

  // Node テスト環境等 DOMParser 未定義時の軽量フォールバック
  const withoutNoise = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(
      /<(script|style|noscript|svg|nav|header|footer|aside|form|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi,
      " ",
    );
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(withoutNoise);
  const h1Match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(withoutNoise);
  const articleMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(withoutNoise);
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(withoutNoise);
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(withoutNoise);

  const rawContent = articleMatch?.[1] ?? mainMatch?.[1] ?? bodyMatch?.[1] ?? withoutNoise;
  const textWithBreaks = rawContent
    .replace(/<\/(?:p|div|li|h[1-6]|section|tr|br)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const title =
    decodeHtmlEntities((h1Match?.[1] ?? titleMatch?.[1] ?? "").replace(/<[^>]+>/g, "").trim()) ||
    url;

  return {
    title,
    text: cleanExtractedText(decodeHtmlEntities(textWithBreaks), maxTextLength),
  };
}

function buildCorsFallback(url: string): UrlFallbackResult {
  const isPdf = isLikelyPdfUrl(url);
  return {
    kind: "cors_fallback",
    url,
    reason: "cors",
    recommendedMode: isPdf ? "pdf" : "text",
    message: isPdf
      ? "ブラウザの CORS 制約によりこの PDF URL を直接取得できませんでした。PDF をダウンロードしてファイル選択から読み込んでください。"
      : "ブラウザの CORS 制約によりこの Web ページを直接取得できませんでした。記事本文をコピーして「テキスト貼り付け」モードへ入力するか、PDF として保存して読み込んでください。",
  };
}

/**
 * Web URL から論文識別子・PDF 案内・記事本文（＋シード概念・前提 DAG）を取得する。
 * `doi.org` / `arxiv.org` は HTML 取得前に短絡し、CORS ブロック時はフォールバック案内を返す。
 */
export async function extractFromUrl(
  rawUrl: string,
  options: ExtractUrlOptions = {},
): Promise<UrlExtractionResult> {
  const trimmedUrl = rawUrl.trim();
  const parsedCheck = HttpUrlSchema.safeParse(trimmedUrl);
  if (!parsedCheck.success) {
    return {
      kind: "fetch_error",
      url: trimmedUrl,
      reason: "invalid_url",
      recommendedMode: "text",
      message: "有効な http:// または https:// の URL を入力してください。",
    };
  }

  const normalizedUrl = parsedCheck.data;
  const parsedUrl = new URL(normalizedUrl);

  // 1. doi.org / arxiv.org は HTML fetch 前に短絡して OpenAlex 経路へ渡す
  if (KNOWN_PAPER_HOST_PATTERN.test(parsedUrl.hostname)) {
    const identifiers = detectPaperIdentifiers(normalizedUrl);
    if (identifiers.doi || identifiers.arxivId) {
      return {
        kind: "paper_identifier",
        mode: "paper",
        url: normalizedUrl,
        identifiers,
      };
    }
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? URL_FETCH_DEFAULT_TIMEOUT_MS;
  const maxTextLength = options.maxTextLength ?? URL_EXTRACT_DEFAULT_MAX_TEXT_LENGTH;
  const maxBytes = options.maxBytes ?? URL_FETCH_DEFAULT_MAX_BYTES;
  const parseHtml =
    options.parseHtml ??
    ((html: string, url: string) => parseHtmlArticle(html, url, maxTextLength));

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) {
    clearTimeout(timer);
    controller.abort(options.signal.reason);
  } else {
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });
  }

  const buildTimeoutFallback = (): UrlFallbackResult => ({
    kind: "fetch_error",
    url: normalizedUrl,
    reason: "timeout",
    recommendedMode: isLikelyPdfUrl(normalizedUrl) ? "pdf" : "text",
    message:
      "ページの取得がタイムアウトしました。本文テキストをコピーして貼り付けるか、PDF を読み込んでください。",
  });

  const handleFetchIoError = (error: unknown): UrlFallbackResult => {
    if (timedOut) {
      return buildTimeoutFallback();
    }
    if (options.signal?.aborted) {
      throw error;
    }
    // ブラウザ fetch の CORS 拒否・ネットワーク遮断は TypeError で送出される
    return buildCorsFallback(normalizedUrl);
  };

  let response: Response;
  try {
    response = await fetchImpl(normalizedUrl, {
      method: "GET",
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
    return handleFetchIoError(error);
  }

  try {
    if (response.type === "opaque") {
      return buildCorsFallback(normalizedUrl);
    }

    if (!response.ok) {
      return {
        kind: "fetch_error",
        url: normalizedUrl,
        reason: "http_error",
        status: response.status,
        recommendedMode: isLikelyPdfUrl(normalizedUrl) ? "pdf" : "text",
        message: `ページの取得に失敗しました（HTTP ${response.status}）。本文テキストを貼り付けるか、PDF を読み込んでください。`,
      };
    }

    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("application/pdf")) {
      return {
        kind: "pdf_url",
        url: normalizedUrl,
        recommendedMode: "pdf",
        message:
          "PDF ファイルの URL が検出されました。ダウンロードして PDF ファイル選択から読み込んでください。",
      };
    }

    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader) {
      const contentLength = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        return {
          kind: "fetch_error",
          url: normalizedUrl,
          reason: "too_large",
          recommendedMode: "text",
          message:
            "ページサイズが大きすぎるため取得を中止しました。対象セクションの本文をコピーして貼り付けてください。",
        };
      }
    }

    let rawBody: string;
    try {
      rawBody = await response.text();
    } catch (error) {
      return handleFetchIoError(error);
    }
    if (rawBody.length > maxBytes) {
      return {
        kind: "fetch_error",
        url: normalizedUrl,
        reason: "too_large",
        recommendedMode: "text",
        message:
          "ページサイズが大きすぎるため取得を中止しました。対象セクションの本文をコピーして貼り付けてください。",
      };
    }

    const extracted = contentType.includes("text/plain")
      ? { title: normalizedUrl, text: cleanExtractedText(rawBody, maxTextLength) }
      : parseHtml(rawBody, normalizedUrl);

    if (extracted.text.length === 0) {
      return {
        kind: "fetch_error",
        url: normalizedUrl,
        reason: "empty_content",
        recommendedMode: "text",
        message:
          "ページから本文テキストを抽出できませんでした。記事本文をコピーして「テキスト貼り付け」モードへ入力してください。",
      };
    }

    const seedConcepts = extractSeedConceptsFromText(extracted.text, {
      limit: options.seedLimit,
    });
    const dag = buildArticleSeedDag(seedConcepts, {
      targetTitle: extracted.title,
    });

    return {
      kind: "article",
      mode: "article",
      url: normalizedUrl,
      title: extracted.title,
      text: extracted.text,
      seedConcepts,
      dag,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}
