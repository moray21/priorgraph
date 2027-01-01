import { detectPaperIdentifiers, type DetectedPaperIdentifiers } from "../domain/identifier";
import {
  buildArticleSeedDag,
  extractSeedConceptsFromText,
  type ExtractedSeedConcept,
  type SeedConceptDagResult,
} from "../domain/textExtractor";

/** 先頭 ID 判定に走査するデフォルトページ数 */
export const PDF_DEFAULT_ID_SCAN_PAGES = 2;

/** 記事モードフォールバック時のデフォルト最大抽出ページ数 */
export const PDF_DEFAULT_MAX_FALLBACK_PAGES = 12;

/** 記事モードフォールバック時のデフォルト最大文字数 */
export const PDF_DEFAULT_MAX_TEXT_LENGTH = 40_000;

/** pdfjs-dist の日本語 CMap 配信相対パス（BASE_URL 配下に配置） */
export const PDFJS_CMAPS_RELATIVE_PATH = "pdfjs/cmaps/";

/** PDF 抽出エラーの分類コード */
export type PdfExtractionErrorCode =
  | "encrypted"
  | "invalid_pdf"
  | "no_text_layer"
  | "aborted"
  | "load_failed";

/** 種別判定可能な PDF 抽出エラー */
export class PdfExtractionError extends Error {
  readonly code: PdfExtractionErrorCode;

  constructor(code: PdfExtractionErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PdfExtractionError";
    this.code = code;
  }
}

/** PDF メタデータの抽出結果 */
export interface PdfDocumentMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
}

/** テスト差し替え・抽象化用の PDF ページ最小インターフェース */
export interface PdfTextPageLike {
  getTextContent: () => Promise<{
    items: ReadonlyArray<{ str?: string; hasEOL?: boolean }>;
  }>;
}

/** テスト差し替え・抽象化用の PDF ドキュメント最小インターフェース */
export interface PdfDocumentLike {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfTextPageLike>;
  getMetadata?: () => Promise<{
    info?: Record<string, unknown> | null;
    metadata?: { getAll?: () => Record<string, unknown> } | null;
  }>;
  destroy?: () => Promise<void> | void;
}

/** PDF ロード関数（DI 用） */
export type PdfDocumentLoader = (params: {
  data: Uint8Array;
  cMapUrl: string;
  cMapPacked: boolean;
  signal?: AbortSignal;
}) => Promise<PdfDocumentLike>;

/** PDF 抽出オプション */
export interface ExtractPdfOptions {
  /** 入力 PDF の元ファイル名（フォールバック時の目標タイトル候補） */
  fileName?: string;
  /** ID 判定で走査する先頭ページ数（既定: 2） */
  idScanPages?: number;
  /** 記事モードフォールバック時に抽出する最大ページ数（既定: 12） */
  maxFallbackPages?: number;
  /** 記事モードフォールバック時の最大文字数（既定: 40000） */
  maxTextLength?: number;
  /** シード概念の抽出上限件数 */
  seedLimit?: number;
  /** キャンセル用 AbortSignal */
  signal?: AbortSignal;
  /** CMap URL の上書き（未指定時は `${import.meta.env.BASE_URL}pdfjs/cmaps/`） */
  cMapUrl?: string;
  /** PDF ドキュメントローダー（オフライン単体テスト用 DI） */
  loadDocument?: PdfDocumentLoader;
}

/** PDF から DOI / arXiv ID を検出できた場合の結果 */
export interface PdfPaperIdentifierResult {
  kind: "paper_identifier";
  mode: "paper";
  identifiers: DetectedPaperIdentifiers;
  pageCount: number;
  firstPagesText: string;
  metadata: PdfDocumentMetadata;
}

/** ID 未ヒット時に記事モードへフォールバックした場合の結果 */
export interface PdfArticleFallbackResult {
  kind: "article_fallback";
  mode: "article";
  pageCount: number;
  extractedPages: number;
  truncated: boolean;
  text: string;
  metadata: PdfDocumentMetadata;
  title: string;
  seedConcepts: ExtractedSeedConcept[];
  dag: SeedConceptDagResult;
}

/** PDF 抽出器の判別共用体レスポンス */
export type PdfExtractionResult = PdfPaperIdentifierResult | PdfArticleFallbackResult;

/**
 * Vite の `BASE_URL`（GitHub Pages サブパス `/priorgraph/` 対応）を考慮した CMap URL を返す。
 */
export function resolveDefaultPdfCMapUrl(): string {
  const rawBase =
    typeof import.meta !== "undefined" && typeof import.meta.env?.BASE_URL === "string"
      ? import.meta.env.BASE_URL
      : "/";
  const normalizedBase = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
  return `${normalizedBase}${PDFJS_CMAPS_RELATIVE_PATH}`;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new PdfExtractionError("aborted", "PDF の解析がキャンセルされました。", {
      cause: signal.reason,
    });
  }
}

function classifyPdfLoadError(error: unknown, signal?: AbortSignal): PdfExtractionError {
  if (error instanceof PdfExtractionError) {
    return error;
  }
  if (signal?.aborted) {
    return new PdfExtractionError("aborted", "PDF の解析がキャンセルされました。", {
      cause: signal.reason ?? error,
    });
  }
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);

  if (name === "AbortError") {
    return new PdfExtractionError("aborted", "PDF の解析がキャンセルされました。", {
      cause: error,
    });
  }
  if (name === "PasswordException" || /password/i.test(message)) {
    return new PdfExtractionError(
      "encrypted",
      "パスワードで保護された PDF は解析できません。保護を解除するかテキストを貼り付けてください。",
      { cause: error },
    );
  }
  if (name === "InvalidPDFException" || name === "FormatError" || /invalid pdf/i.test(message)) {
    return new PdfExtractionError(
      "invalid_pdf",
      "PDF ファイルを読み込めませんでした。破損していないか確認してください。",
      { cause: error },
    );
  }
  return new PdfExtractionError("load_failed", `PDF の読み込みに失敗しました: ${message}`, {
    cause: error,
  });
}

/**
 * pdfjs-dist と Worker を PDF 選択時のみ動的 `import()` で遅延ロードする。
 */
async function defaultLoadPdfDocument(params: {
  data: Uint8Array;
  cMapUrl: string;
  cMapPacked: boolean;
  signal?: AbortSignal;
}): Promise<PdfDocumentLike> {
  throwIfAborted(params.signal);

  const [pdfjs, workerModule] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);

  throwIfAborted(params.signal);

  if (typeof workerModule.default === "string" && workerModule.default.length > 0) {
    pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;
  }

  const loadingTask = pdfjs.getDocument({
    data: params.data,
    cMapUrl: params.cMapUrl,
    cMapPacked: params.cMapPacked,
    useSystemFonts: true,
  });

  const onAbort = () => {
    void loadingTask.destroy();
  };
  params.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const doc = await loadingTask.promise;
    return doc as unknown as PdfDocumentLike;
  } finally {
    params.signal?.removeEventListener("abort", onAbort);
  }
}

function formatPageText(items: ReadonlyArray<{ str?: string; hasEOL?: boolean }>): string {
  const parts: string[] = [];
  for (const item of items) {
    const text = typeof item.str === "string" ? item.str : "";
    if (text.length > 0) {
      parts.push(text);
    }
    if (item.hasEOL) {
      parts.push("\n");
    } else if (text.length > 0) {
      parts.push(" ");
    }
  }
  return parts
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function readStringField(
  record: Record<string, unknown> | null | undefined,
  key: string,
): string | undefined {
  if (!record) {
    return undefined;
  }
  const value = record[key];
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

async function readMetadataSafely(doc: PdfDocumentLike): Promise<{
  metadata: PdfDocumentMetadata;
  metadataText: string;
}> {
  if (typeof doc.getMetadata !== "function") {
    return { metadata: {}, metadataText: "" };
  }
  try {
    const raw = await doc.getMetadata();
    const info = raw.info ?? undefined;
    const metadata: PdfDocumentMetadata = {
      title: readStringField(info, "Title"),
      author: readStringField(info, "Author"),
      subject: readStringField(info, "Subject"),
      keywords: readStringField(info, "Keywords"),
    };
    const extraParts: string[] = [];
    for (const value of Object.values(metadata)) {
      if (value) {
        extraParts.push(value);
      }
    }
    const xmpAll = raw.metadata?.getAll?.();
    if (xmpAll) {
      for (const value of Object.values(xmpAll)) {
        if (typeof value === "string" && value.trim().length > 0) {
          extraParts.push(value.trim());
        }
      }
    }
    return { metadata, metadataText: extraParts.join("\n") };
  } catch {
    return { metadata: {}, metadataText: "" };
  }
}

function resolveFallbackTitle(metadata: PdfDocumentMetadata, fileName?: string): string {
  if (metadata.title) {
    return metadata.title;
  }
  if (fileName) {
    const stripped = fileName
      .trim()
      .replace(/\.pdf$/i, "")
      .trim();
    if (stripped.length > 0) {
      return stripped;
    }
  }
  return "PDFドキュメント";
}

/**
 * PDF バイト列から先頭 2 ページの DOI / arXiv ID を自動判定し、
 * 未ヒット時は日本語 CMap 対応テキストを抽出して記事モードのシード概念リストと前提 DAG を返す。
 */
export async function extractFromPdfBytes(
  pdfBytes: Uint8Array | ArrayBuffer,
  options: ExtractPdfOptions = {},
): Promise<PdfExtractionResult> {
  throwIfAborted(options.signal);

  const data = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
  const cMapUrl = options.cMapUrl ?? resolveDefaultPdfCMapUrl();
  const loader = options.loadDocument ?? defaultLoadPdfDocument;
  const idScanPages = Math.max(1, options.idScanPages ?? PDF_DEFAULT_ID_SCAN_PAGES);
  const maxFallbackPages = Math.max(
    idScanPages,
    options.maxFallbackPages ?? PDF_DEFAULT_MAX_FALLBACK_PAGES,
  );
  const maxTextLength = Math.max(100, options.maxTextLength ?? PDF_DEFAULT_MAX_TEXT_LENGTH);

  let doc: PdfDocumentLike;
  try {
    doc = await loader({
      data,
      cMapUrl,
      cMapPacked: true,
      signal: options.signal,
    });
  } catch (error) {
    throw classifyPdfLoadError(error, options.signal);
  }

  try {
    const pageCount = Math.max(0, doc.numPages);
    if (pageCount === 0) {
      throw new PdfExtractionError("no_text_layer", "PDF にページが含まれていません。");
    }

    const { metadata, metadataText } = await readMetadataSafely(doc);

    // 1. 先頭 N ページ（既定 2 ページ）を抽出して DOI / arXiv ID を自動判定
    const scanLimit = Math.min(pageCount, idScanPages);
    const firstPageTexts: string[] = [];
    for (let pageNumber = 1; pageNumber <= scanLimit; pageNumber += 1) {
      throwIfAborted(options.signal);
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const pageText = formatPageText(content.items);
      if (pageText.length > 0) {
        firstPageTexts.push(pageText);
      }
    }

    const firstPagesText = firstPageTexts.join("\n\n");
    const detectionSource = [metadataText, firstPagesText].filter(Boolean).join("\n\n");
    const identifiers = detectPaperIdentifiers(detectionSource);

    if (identifiers.doi || identifiers.arxivId) {
      return {
        kind: "paper_identifier",
        mode: "paper",
        identifiers,
        pageCount,
        firstPagesText,
        metadata,
      };
    }

    // 2. DOI / arXiv 未ヒット時は記事モードへフォールバックし、上限ページ・文字数まで本文抽出
    const fallbackLimit = Math.min(pageCount, maxFallbackPages);
    const allTexts = [...firstPageTexts];
    let totalLength = firstPagesText.length;
    let extractedPages = scanLimit;
    let truncated = pageCount > fallbackLimit;

    for (let pageNumber = scanLimit + 1; pageNumber <= fallbackLimit; pageNumber += 1) {
      if (totalLength >= maxTextLength) {
        truncated = true;
        break;
      }
      throwIfAborted(options.signal);
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const pageText = formatPageText(content.items);
      if (pageText.length > 0) {
        allTexts.push(pageText);
        totalLength += pageText.length + 2;
      }
      extractedPages = pageNumber;
    }

    let combinedText = allTexts.join("\n\n").trim();
    if (combinedText.length > maxTextLength) {
      combinedText = combinedText.slice(0, maxTextLength);
      truncated = true;
    }

    if (combinedText.length === 0) {
      throw new PdfExtractionError(
        "no_text_layer",
        "PDF からテキストを抽出できませんでした。スキャン画像のみの PDF は未対応のため、本文テキストを貼り付けてください。",
      );
    }

    const title = resolveFallbackTitle(metadata, options.fileName);
    const seedConcepts = extractSeedConceptsFromText(combinedText, {
      limit: options.seedLimit,
    });
    const dag = buildArticleSeedDag(seedConcepts, {
      targetTitle: title,
    });

    return {
      kind: "article_fallback",
      mode: "article",
      pageCount,
      extractedPages,
      truncated,
      text: combinedText,
      metadata,
      title,
      seedConcepts,
      dag,
    };
  } catch (error) {
    throw classifyPdfLoadError(error, options.signal);
  } finally {
    if (typeof doc.destroy === "function") {
      try {
        await doc.destroy();
      } catch {
        // Worker 破棄時の二次例外は元エラーを隠さないよう握りつぶす
      }
    }
  }
}
