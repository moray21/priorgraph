import { CanonicalIdSchema, type CanonicalId } from "./schema";

// Canonical ID の名前空間（優先度順）
export type CanonicalIdNamespace = "wd" | "openalex" | "wiki" | "custom";

// 4段階フォールバック ID 解決の入力パラメータ
export interface CanonicalIdInput {
  wikidataQid?: string | null;
  openAlexWorkId?: string | null;
  wikipedia?: { lang: string; title: string } | null;
  label?: string | null;
}

const WIKIDATA_PREFIX_PATTERN = /^(?:wd:|https?:\/\/(?:www\.)?wikidata\.org\/(?:wiki|entity)\/)/i;
const WIKIDATA_QID_PATTERN = /^[Qq](\d+)$/;
const OPENALEX_PREFIX_PATTERN = /^(?:openalex:|https?:\/\/(?:api\.)?openalex\.org\/(?:works\/)?)/i;
const OPENALEX_WORK_ID_PATTERN = /^[Ww](\d+)$/;
const WIKIPEDIA_LANG_PATTERN = /^[a-z]{2,12}(?:-[a-z]+)*$/;

/**
 * 文字列が有効な Canonical ID かどうかを判定する型ガード。
 */
export function isCanonicalId(value: string): value is CanonicalId {
  return CanonicalIdSchema.safeParse(value).success;
}

/**
 * Canonical ID のプレフィックスから名前空間を返す。
 */
export function getCanonicalIdNamespace(id: CanonicalId): CanonicalIdNamespace {
  if (id.startsWith("wd:")) {
    return "wd";
  }
  if (id.startsWith("openalex:")) {
    return "openalex";
  }
  if (id.startsWith("wiki:")) {
    return "wiki";
  }
  return "custom";
}

/**
 * Wikidata QID（生ID・プレフィックス付き・URL形式）を `wd:Q<digits>` に正規化する。
 */
export function normalizeWikidataId(raw: string): CanonicalId | null {
  const stripped = raw.trim().replace(WIKIDATA_PREFIX_PATTERN, "");
  const match = WIKIDATA_QID_PATTERN.exec(stripped);
  if (!match) {
    return null;
  }
  return `wd:Q${match[1]}`;
}

/**
 * OpenAlex Work ID（生ID・プレフィックス付き・URL形式）を `openalex:W<digits>` に正規化する。
 */
export function normalizeOpenAlexWorkId(raw: string): CanonicalId | null {
  const stripped = raw.trim().replace(OPENALEX_PREFIX_PATTERN, "");
  const match = OPENALEX_WORK_ID_PATTERN.exec(stripped);
  if (!match) {
    return null;
  }
  return `openalex:W${match[1]}`;
}

/**
 * Wikipedia の言語コードと記事タイトルを `wiki:<lang>:<title>` に正規化する。
 */
export function normalizeWikipediaId(lang: string, title: string): CanonicalId | null {
  const normalizedLang = lang.trim().toLowerCase();
  if (!WIKIPEDIA_LANG_PATTERN.test(normalizedLang)) {
    return null;
  }
  const normalizedTitle = title.trim().replace(/\s+/g, "_");
  if (normalizedTitle.length === 0) {
    return null;
  }
  return `wiki:${normalizedLang}:${normalizedTitle}`;
}

/**
 * Unicode 文字（日本語等）を許容する `custom:` 用スラッグを生成する。
 * 有効な文字が残らない場合は null を返す。
 */
export function normalizeCustomSlug(raw: string): string | null {
  const normalized = raw
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, "_")
    .replace(/_+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "");

  return normalized.length > 0 ? normalized : null;
}

/**
 * Node/ブラウザ両対応で純粋計算層から使える FNV-1a 32bit ハッシュ（8桁小文字16進数）。
 */
function hashFnv1a32(value: string): string {
  let hash = 0x811c9dc5;
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0;
    // code point 単位をバイト列として混ぜ込み、サロゲートペアでも決定論的にする
    hash ^= codePoint & 0xff;
    hash = Math.imul(hash, 0x01000193);
    if (codePoint > 0xff) {
      hash ^= (codePoint >>> 8) & 0xff;
      hash = Math.imul(hash, 0x01000193);
    }
    if (codePoint > 0xffff) {
      hash ^= (codePoint >>> 16) & 0xff;
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * 任意ラベルから `custom:<slug>` を生成する。
 * 記号・絵文字のみでスラッグが空になる場合は決定論的ハッシュへフォールバックする。
 */
export function toCustomCanonicalId(raw: string): CanonicalId | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const slug = normalizeCustomSlug(trimmed);
  if (slug !== null) {
    return `custom:${slug}`;
  }
  const fallbackHash = hashFnv1a32(trimmed.normalize("NFKC").trim());
  return `custom:hash_${fallbackHash}`;
}

/**
 * `wd:` > `openalex:` > `wiki:` > `custom:` の4段階フォールバックで Canonical ID を解決する。
 */
export function resolveCanonicalId(input: CanonicalIdInput): CanonicalId {
  if (input.wikidataQid) {
    const wdId = normalizeWikidataId(input.wikidataQid);
    if (wdId !== null) {
      return wdId;
    }
  }

  if (input.openAlexWorkId) {
    const openAlexId = normalizeOpenAlexWorkId(input.openAlexWorkId);
    if (openAlexId !== null) {
      return openAlexId;
    }
  }

  if (input.wikipedia) {
    const wikiId = normalizeWikipediaId(input.wikipedia.lang, input.wikipedia.title);
    if (wikiId !== null) {
      return wikiId;
    }
  }

  if (input.label) {
    const customId = toCustomCanonicalId(input.label);
    if (customId !== null) {
      return customId;
    }
  }

  throw new Error("有効な Canonical ID を解決できませんでした。");
}
