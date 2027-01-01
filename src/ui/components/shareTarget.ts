import { detectPaperIdentifiers } from "../../domain/identifier";
import { HttpUrlSchema } from "../../domain/schema";
import type { NewMapPrefill } from "../../store/uiStore";

const SHARE_TARGET_PARAM_KEYS = ["title", "text", "url"] as const;
const HTTP_URL_IN_TEXT_PATTERN = /https?:\/\/[^\s<>"'`)\]}、。，．）」』】]+/giu;

function trimTrailingUrlPunctuation(raw: string): string {
  return raw.replace(/[.,;:!?'"`)\]}、。，．）」』】]+$/u, "").trim();
}

function normalizeSafeHttpUrl(raw: string): string | null {
  const cleaned = trimTrailingUrlPunctuation(raw);
  if (cleaned.length === 0) {
    return null;
  }
  const parsed = HttpUrlSchema.safeParse(cleaned);
  return parsed.success ? parsed.data : null;
}

function extractFirstHttpUrl(rawText: string): string | null {
  if (rawText.length === 0) {
    return null;
  }
  HTTP_URL_IN_TEXT_PATTERN.lastIndex = 0;
  for (
    let match = HTTP_URL_IN_TEXT_PATTERN.exec(rawText);
    match;
    match = HTTP_URL_IN_TEXT_PATTERN.exec(rawText)
  ) {
    const valid = normalizeSafeHttpUrl(match[0]);
    if (valid !== null) {
      return valid;
    }
  }
  return null;
}

/**
 * GET Web Share Target のクエリ文字列（`title`, `text`, `url`）を解析し、
 * `NewMapModal` の事前入力データへ変換する。
 *
 * - DOI / arXiv ID・URL を検出した場合は論文モードへ振り分ける
 * - それ以外の `http:` / `https:` URL は記事 URL モード（Android 共有で `text` 内に混入した URL も抽出）
 * - URL が無く本文・タイトルのみの場合は記事テキスト貼付モードへ振り分ける
 */
export function parseShareTargetSearch(search: string): NewMapPrefill | null {
  const params = new URLSearchParams(search);
  const rawTitle = (params.get("title") ?? "").trim();
  const rawText = (params.get("text") ?? "").trim();
  const rawUrl = (params.get("url") ?? "").trim();

  if (rawTitle.length === 0 && rawText.length === 0 && rawUrl.length === 0) {
    return null;
  }

  // Android Chrome 等は共有 URL を `url` ではなく `text` へ入れる場合がある
  const safeUrl = normalizeSafeHttpUrl(rawUrl) ?? extractFirstHttpUrl(rawText);

  const urlIdSource = [safeUrl, rawUrl].filter(Boolean).join("\n");
  const urlIdentifiers = urlIdSource.length > 0 ? detectPaperIdentifiers(urlIdSource) : {};
  if (urlIdentifiers.doi) {
    return {
      mode: "paper",
      paperIdentifier: urlIdentifiers.doi,
    };
  }
  if (urlIdentifiers.arxivId) {
    return {
      mode: "paper",
      paperIdentifier: urlIdentifiers.arxivId,
    };
  }

  if (safeUrl !== null) {
    return {
      mode: "article",
      articleInputKind: "url",
      articleUrl: safeUrl,
    };
  }

  const textIdSource = [rawText, rawTitle].filter(Boolean).join("\n");
  const textIdentifiers = textIdSource.length > 0 ? detectPaperIdentifiers(textIdSource) : {};
  if (textIdentifiers.doi) {
    return {
      mode: "paper",
      paperIdentifier: textIdentifiers.doi,
    };
  }
  if (textIdentifiers.arxivId) {
    return {
      mode: "paper",
      paperIdentifier: textIdentifiers.arxivId,
    };
  }

  const textBody = rawText.length > 0 ? rawText : rawTitle;
  if (textBody.length === 0) {
    return null;
  }
  const articleTitle = rawTitle.length > 0 && rawText.length > 0 ? rawTitle : undefined;
  return {
    mode: "article",
    articleInputKind: "text",
    articleTitle,
    articleText: textBody,
  };
}

/**
 * URL から Web Share Target 用のクエリパラメータ（`title`, `text`, `url`）のみを取り除く。
 * 対象パラメータを含まない場合は `null` を返し、不要な `history.replaceState` を避ける。
 */
export function stripShareTargetParamsFromUrl(href: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(href);
  } catch {
    return null;
  }

  let removed = false;
  for (const key of SHARE_TARGET_PARAM_KEYS) {
    if (parsed.searchParams.has(key)) {
      parsed.searchParams.delete(key);
      removed = true;
    }
  }

  if (!removed) {
    return null;
  }

  const search = parsed.searchParams.toString();
  return `${parsed.pathname}${search.length > 0 ? `?${search}` : ""}${parsed.hash}`;
}
