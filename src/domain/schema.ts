import { z } from "zod";

// 永続化データ・同期 JSON の現行スキーマバージョン
export const SCHEMA_VERSION = 1 as const;

// 4段階フォールバック形式の Canonical ID 正規表現
// wiki のタイトル部は空白のみを除外し、custom は日本語等の Unicode 文字を許容する
export const CANONICAL_ID_PATTERN =
  /^(wd:Q\d+|openalex:W\d+|wiki:[a-z]{2,12}(?:-[a-z]+)*:(?!\s*$).+|custom:[\p{L}\p{N}_-]+)$/u;

// XSS 対策のため http / https スキームのみ許可する URL スキーマ（localhost も許容）
export const HttpUrlSchema = z.url({ protocol: /^https?$/i });

// ISO 8601 UTC（ミリ秒3桁 .SSSZ 固定、Date.prototype.toISOString() 互換）の日時文字列スキーマ
export const IsoDateTimeSchema = z.iso.datetime({ precision: 3 });

// 正規化された一意の概念 ID スキーマ
export const CanonicalIdSchema = z.string().regex(CANONICAL_ID_PATTERN, {
  message: "不正な Canonical ID 形式です",
});

// マップ生成モード（4モード対応）
export const GraphModeSchema = z.enum(["concept", "paper", "article", "book"]);

// 入力ソース種別
export const InputTypeSchema = z.enum(["keyword", "doi", "arxiv", "url", "pdf", "text", "toc"]);

// 前提依存エッジの根拠種別
export const PrerequisiteEvidenceSchema = z.enum(["refd", "citation", "toc_order", "manual"]);

// 外部 API キャッシュのプロバイダ種別
export const ApiProviderSchema = z.enum(["openalex", "wikipedia"]);

// 既知辞書レコード（v0.1 では status は "known" 単一運用）
export const KnownConceptSchema = z.object({
  canonicalId: CanonicalIdSchema,
  label: z.string().min(1),
  aliases: z.array(z.string()),
  status: z.literal("known"),
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable().optional(),
});

// 学習マップ内の概念ノード
export const ConceptNodeSchema = z.object({
  id: CanonicalIdSchema,
  label: z.string().min(1),
  summary: z.string(),
  whyNeeded: z.string(),
  formulaLatex: z.string().optional(),
  sourceUrl: HttpUrlSchema.optional(),
  // 目標からの参考ホップ数（表示・ソート時は逆方向 BFS で再計算する導出値）
  depth: z.number().int().min(0).optional(),
  expanded: z.boolean(),
  isTarget: z.boolean(),
});

// 前提依存関係を表す有向エッジ（source が target の前提）
export const PrerequisiteEdgeSchema = z
  .object({
    id: z.string().min(1),
    source: CanonicalIdSchema,
    target: CanonicalIdSchema,
    weight: z.number().min(0).max(1),
    evidence: PrerequisiteEvidenceSchema,
    reason: z.string().optional(),
  })
  .refine((edge) => edge.source !== edge.target, {
    message: "自己ループエッジは許可されていません",
    path: ["target"],
  });

// 入力ソースのメタ情報
export const SourceMetaSchema = z.object({
  inputType: InputTypeSchema,
  rawInput: z.string().optional(),
  url: HttpUrlSchema.optional(),
  doi: z.string().optional(),
  arxivId: z.string().optional(),
  authors: z.array(z.string()).optional(),
  publishedYear: z.number().int().optional(),
});

// 学習マップ本体
export const PriorGraphSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: z.uuid(),
  title: z.string().min(1),
  mode: GraphModeSchema,
  sourceMeta: SourceMetaSchema,
  targetNodeId: CanonicalIdSchema,
  nodes: z.array(ConceptNodeSchema),
  edges: z.array(PrerequisiteEdgeSchema),
  pinned: z.boolean(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  deletedAt: IsoDateTimeSchema.nullable().optional(),
});

// 外部 API レスポンスキャッシュエントリ（端末ローカルのみ）
export const ApiCacheEntrySchema = z.object({
  key: z.string().min(1),
  provider: ApiProviderSchema,
  payload: z.unknown(),
  fetchedAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
});

// Google Drive 同期用の既知概念ファイルスキーマ
export const DriveKnownConceptsFileSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    updatedAt: IsoDateTimeSchema,
    items: z.record(CanonicalIdSchema, KnownConceptSchema),
  })
  .superRefine((file, ctx) => {
    for (const [key, concept] of Object.entries(file.items)) {
      if (key !== concept.canonicalId) {
        ctx.addIssue({
          code: "custom",
          path: ["items", key, "canonicalId"],
          message: `items のキー (${key}) と canonicalId (${concept.canonicalId}) が一致しません`,
        });
      }
    }
  });

export type CanonicalId = z.infer<typeof CanonicalIdSchema>;
export type GraphMode = z.infer<typeof GraphModeSchema>;
export type InputType = z.infer<typeof InputTypeSchema>;
export type PrerequisiteEvidence = z.infer<typeof PrerequisiteEvidenceSchema>;
export type ApiProvider = z.infer<typeof ApiProviderSchema>;
export type SourceMeta = z.infer<typeof SourceMetaSchema>;
export type KnownConcept = z.infer<typeof KnownConceptSchema>;
export type ConceptNode = z.infer<typeof ConceptNodeSchema>;
export type PrerequisiteEdge = z.infer<typeof PrerequisiteEdgeSchema>;
export type PriorGraph = z.infer<typeof PriorGraphSchema>;
export type ApiCacheEntry = z.infer<typeof ApiCacheEntrySchema>;
export type DriveKnownConceptsFile = z.infer<typeof DriveKnownConceptsFileSchema>;
