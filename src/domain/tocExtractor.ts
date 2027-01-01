import { resolveCanonicalId } from "./canonicalId";
import { normalizeDag } from "./dag";
import { buildRefdEdges, type RefdConceptInput } from "./refd";
import type { CanonicalId, ConceptNode, PrerequisiteEdge } from "./schema";

/** 目次から抽出した章・節エントリ */
export interface TocEntry {
  canonicalId: CanonicalId;
  title: string;
  rawLine: string;
  /** 階層深さ（0: 部/章, 1: 節, 2: 項 ...） */
  level: number;
  /** 出現順序（0 始まり、小さいほど先頭＝前提寄り） */
  order: number;
  /** 親セクションの Canonical ID（ルート階層時は undefined） */
  parentId?: CanonicalId;
}

/** 目次パースオプション */
export interface ParseBookTocOptions {
  /** 抽出する最大エントリ数（既定: 30） */
  maxEntries?: number;
  /** 既存概念 ID への上書きマッピング（NFKC・小文字キー） */
  labelToCanonicalId?: ReadonlyMap<string, CanonicalId>;
}

/** 目次から前提 DAG を構築するオプション */
export interface BuildTocDagOptions {
  /** 書籍タイトル（指定時は最終目標ノードとして追加する） */
  bookTitle?: string;
  /** 目標ノードの ID（未指定時は bookTitle または最終章から解決） */
  targetId?: CanonicalId;
  /** Wikipedia 等で取得済みの RefD リンク集合（ある場合は優先利用） */
  refdConcepts?: readonly RefdConceptInput[];
  /** 章順フォールバックエッジのデフォルト重み（既定: 0.25、REFD_WEIGHTS.tocOrder と整合） */
  tocEdgeWeight?: number;
}

/** 目次から構築した前提 DAG と Prior 情報 */
export interface TocDagResult {
  targetNodeId: CanonicalId;
  entries: TocEntry[];
  tocOrderIndex: Map<CanonicalId, number>;
  nodes: ConceptNode[];
  edges: PrerequisiteEdge[];
  removedCycleEdges: PrerequisiteEdge[];
  removedTransitiveEdges: PrerequisiteEdge[];
}

const DEFAULT_TOC_MAX_ENTRIES = 30;
const DEFAULT_TOC_EDGE_WEIGHT = 0.25;

// 除外対象の非概念セクション（NFKC・小文字比較）
const NON_CONCEPT_SECTION_TITLES = new Set([
  "まえがき",
  "前書き",
  "はじめに",
  "序文",
  "おわりに",
  "あとがき",
  "後書き",
  "目次",
  "索引",
  "参考文献",
  "参考図書",
  "文献",
  "引用文献",
  "謝辞",
  "奥付",
  "著者紹介",
  "著者略歴",
  "訳者あとがき",
  "監修者まえがき",
  "解説",
  "コラム",
  "正誤表",
  "preface",
  "foreword",
  "table of contents",
  "contents",
  "index",
  "references",
  "bibliography",
  "acknowledgements",
  "acknowledgments",
  "colophon",
  "afterword",
  "about the author",
  "about the authors",
  "errata",
]);

const LEADING_BULLET_PATTERN = /^(?:[-*+•・▪▫◆◇]+|\d+[.)])\s+/;
const LEADING_PART_CHAPTER_PATTERN =
  /^(?:第\s*\d+\s*[部章節項編回]|part\s+(?:\d+|[ivxlcdm]+)|chapter\s+\d+|ch\.?\s*\d+|section\s+\d+(?:\.\d+)*|sec\.?\s*\d+(?:\.\d+)*|appendix\s*[a-z0-9]*|付録\s*[a-z0-9]*)\s*[:：.．\-–—]?\s*/i;
const LEADING_DOTTED_NUMBER_PATTERN = /^(\d+(?:\.\d+)*)[.)]?\s+/;
const TRAILING_PAGE_NUMBER_PATTERN = /(?:\.{2,}|…+|\s{2,}|\t|\s+p\.?\s*)\s*\d+\s*$/i;
const TRAILING_SIMPLE_PAGE_PATTERN = /\s+\d{1,4}$/;
const MARKDOWN_HEADING_PATTERN = /^(#{1,6})\s+/;

function normalizeSectionKey(title: string): string {
  return title.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
}

function isNonConceptSection(title: string): boolean {
  const key = normalizeSectionKey(title);
  if (key.length === 0) {
    return true;
  }
  return NON_CONCEPT_SECTION_TITLES.has(key);
}

/**
 * 目次 1 行から階層レベル・章番号除去済みタイトルを抽出する。
 */
function parseTocLine(rawLine: string): { title: string; level: number } | null {
  const expanded = rawLine.replace(/\t/g, "  ").normalize("NFKC");
  if (expanded.trim().length === 0) {
    return null;
  }

  let level = 0;
  let body = expanded;

  // Markdown 見出し優先
  const headingMatch = MARKDOWN_HEADING_PATTERN.exec(body.trim());
  if (headingMatch) {
    level = headingMatch[1].length - 1;
    body = body.trim().slice(headingMatch[0].length);
  } else {
    // インデント幅（2スペース = 1階層）
    const leadingSpaces = /^(\s*)/.exec(body)?.[1].length ?? 0;
    level = Math.floor(leadingSpaces / 2);
    body = body.trim();
  }

  // 箇条書き記号除去
  body = body.replace(LEADING_BULLET_PATTERN, "").trim();

  // ドット区切り番号（例: 1.2.3）から階層レベルを推定して除去
  const dottedMatch = LEADING_DOTTED_NUMBER_PATTERN.exec(body);
  if (dottedMatch?.[1]) {
    const depth = dottedMatch[1].split(".").length - 1;
    level = Math.max(level, depth);
    body = body.slice(dottedMatch[0].length).trim();
  } else {
    // 「第N章」「第N節」「Chapter N」等の除去
    const partChapterMatch = LEADING_PART_CHAPTER_PATTERN.exec(body);
    if (partChapterMatch) {
      const marker = partChapterMatch[0];
      if (/節|section|sec\./i.test(marker)) {
        level = Math.max(level, 1);
      } else if (/項/.test(marker)) {
        level = Math.max(level, 2);
      }
      body = body.slice(marker.length).trim();
    }
  }

  // 末尾ページ番号（"...... 42", " p.12", " 120" 等）を除去
  body = body.replace(TRAILING_PAGE_NUMBER_PATTERN, "").trim();
  body = body.replace(TRAILING_SIMPLE_PAGE_PATTERN, "").trim();
  body = body.replace(/[\s.・…:：]+$/u, "").trim();

  if (body.length === 0 || isNonConceptSection(body)) {
    return null;
  }

  return { title: body, level };
}

/**
 * 書籍目次テキストをパースし、章順序・階層構造付きの正規化エントリ配列を返す。
 */
export function parseBookToc(rawToc: string, options: ParseBookTocOptions = {}): TocEntry[] {
  const maxEntries = Math.max(0, options.maxEntries ?? DEFAULT_TOC_MAX_ENTRIES);
  if (maxEntries === 0) {
    return [];
  }

  const lines = rawToc.split(/\r?\n/);
  const entries: TocEntry[] = [];
  const seenIds = new Set<CanonicalId>();
  const parentStack: Array<{ level: number; id: CanonicalId }> = [];

  for (const rawLine of lines) {
    const parsed = parseTocLine(rawLine);
    if (!parsed) {
      continue;
    }

    const normalizedKey = normalizeSectionKey(parsed.title);
    const canonicalId =
      options.labelToCanonicalId?.get(normalizedKey) ?? resolveCanonicalId({ label: parsed.title });

    if (seenIds.has(canonicalId)) {
      continue;
    }
    seenIds.add(canonicalId);

    while (parentStack.length > 0 && parentStack[parentStack.length - 1].level >= parsed.level) {
      parentStack.pop();
    }
    const parentId = parentStack.length > 0 ? parentStack[parentStack.length - 1].id : undefined;

    entries.push({
      canonicalId,
      title: parsed.title,
      rawLine: rawLine.trim(),
      level: parsed.level,
      order: entries.length,
      parentId,
    });
    parentStack.push({ level: parsed.level, id: canonicalId });

    if (entries.length >= maxEntries) {
      break;
    }
  }

  return entries;
}

/**
 * 目次エントリから `src/domain/refd.ts` の `buildRefdEdges` に渡せる章順序マップを生成する。
 */
export function buildTocOrderIndex(entries: readonly TocEntry[]): Map<CanonicalId, number> {
  const index = new Map<CanonicalId, number>();
  for (const entry of entries) {
    if (!index.has(entry.canonicalId)) {
      index.set(entry.canonicalId, entry.order);
    }
  }
  return index;
}

/**
 * 目次エントリから正規化済みの前提 DAG を構築する。
 * `refdConcepts` がある場合は RefD スコアラーへ `tocOrderIndex` を渡して統合し、
 * 未提供の概念ペアには章順序（同一階層の連続章・先行章）に基づく `evidence: "toc_order"` エッジを生成する。
 */
export function buildTocPrerequisiteDag(
  entries: readonly TocEntry[],
  options: BuildTocDagOptions = {},
): TocDagResult {
  const bookTitle = options.bookTitle?.trim() ?? "";
  if (entries.length === 0 && bookTitle.length === 0 && !options.targetId) {
    throw new Error("目次エントリが空のため前提 DAG を構築できません。");
  }

  const tocOrderIndex = buildTocOrderIndex(entries);
  const tocEdgeWeight = Math.min(
    1,
    Math.max(0.05, options.tocEdgeWeight ?? DEFAULT_TOC_EDGE_WEIGHT),
  );

  const targetNodeId: CanonicalId =
    options.targetId ??
    (bookTitle.length > 0
      ? resolveCanonicalId({ label: bookTitle })
      : entries[entries.length - 1].canonicalId);
  const targetLabel =
    bookTitle.length > 0 ? bookTitle : (entries[entries.length - 1]?.title ?? targetNodeId);

  const nodeMap = new Map<CanonicalId, ConceptNode>();
  for (const entry of entries) {
    nodeMap.set(entry.canonicalId, {
      id: entry.canonicalId,
      label: entry.title,
      summary: "",
      whyNeeded: `目次順 ${entry.order + 1}（階層 ${entry.level + 1}）`,
      expanded: false,
      isTarget: entry.canonicalId === targetNodeId,
    });
  }

  if (!nodeMap.has(targetNodeId)) {
    nodeMap.set(targetNodeId, {
      id: targetNodeId,
      label: targetLabel,
      summary: "",
      whyNeeded: "学習対象の書籍",
      expanded: true,
      isTarget: true,
    });
  } else {
    const existingTarget = nodeMap.get(targetNodeId)!;
    nodeMap.set(targetNodeId, { ...existingTarget, expanded: true, isTarget: true });
  }

  const edgeMap = new Map<string, PrerequisiteEdge>();

  const addEdge = (edge: PrerequisiteEdge): void => {
    if (edge.source === edge.target) {
      return;
    }
    const existing = edgeMap.get(edge.id);
    if (!existing || edge.weight > existing.weight) {
      edgeMap.set(edge.id, edge);
    }
  };

  // 1. Wikipedia RefD 情報がある場合は tocOrderIndex を渡して優先スコア算出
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
    const refdEdges = buildRefdEdges(options.refdConcepts, { tocOrderIndex });
    for (const edge of refdEdges) {
      addEdge(edge);
    }
  }

  // 2. 目次構造に基づく章順序エッジ（全ノードが前提順序で接続されるように補完）
  // 同一親内での直前エントリ -> 現在エントリ、およびルート階層の連続進行を結線
  const lastByParentKey = new Map<string, TocEntry>();
  for (const entry of entries) {
    const parentKey = entry.parentId ?? "__root__";
    const prevSibling = lastByParentKey.get(parentKey);
    if (prevSibling) {
      addEdge({
        id: `${prevSibling.canonicalId}->${entry.canonicalId}`,
        source: prevSibling.canonicalId,
        target: entry.canonicalId,
        weight: tocEdgeWeight,
        evidence: "toc_order",
        reason: `目次順（${prevSibling.title} → ${entry.title}）`,
      });
    }
    if (entry.parentId && entry.parentId !== entry.canonicalId) {
      addEdge({
        id: `${entry.parentId}->${entry.canonicalId}`,
        source: entry.parentId,
        target: entry.canonicalId,
        weight: Math.min(1, tocEdgeWeight + 0.05),
        evidence: "toc_order",
        reason: "目次階層（親章 → 節）",
      });
    }
    lastByParentKey.set(parentKey, entry);
  }

  // 書籍タイトルを別途目標ノードとして追加した場合、出次数 0 の末尾ノードを目標へ接続して孤立を防ぐ
  if (bookTitle.length > 0 || options.targetId) {
    const outSources = new Set<CanonicalId>();
    for (const edge of edgeMap.values()) {
      outSources.add(edge.source);
    }
    for (const entry of entries) {
      if (entry.canonicalId === targetNodeId) {
        continue;
      }
      if (!outSources.has(entry.canonicalId)) {
        addEdge({
          id: `${entry.canonicalId}->${targetNodeId}`,
          source: entry.canonicalId,
          target: targetNodeId,
          weight: tocEdgeWeight,
          evidence: "toc_order",
          reason: "書籍全体の構成要素",
        });
      }
    }
  }

  const nodes = Array.from(nodeMap.values());
  const normalized = normalizeDag(nodes, Array.from(edgeMap.values()));

  return {
    targetNodeId,
    entries: [...entries],
    tocOrderIndex,
    nodes,
    edges: normalized.edges,
    removedCycleEdges: normalized.removedCycleEdges,
    removedTransitiveEdges: normalized.removedTransitiveEdges,
  };
}
