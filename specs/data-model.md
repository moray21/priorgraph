# データモデル仕様（`specs/data-model.md`）

PriorGraph で扱う前提知識グラフ・既知状態・ローカル永続化・同期データの公開仕様の正本です。

## 1. 設計方針

- **Local-First**: すべてのユーザー操作はブラウザ内の IndexedDB（Dexie.js / DB 名 `priorgraph_db`）へ即時反映し、UI スレッドをブロックしない。
- **既知状態の SSOT**: 個別マップ（`PriorGraph`）内に既知フラグを持たず、マップ横断の既知辞書（`KnownConcept`）を唯一の真実（Single Source of Truth）とする。
- **スキーマ検証とバージョン管理**: 永続化データおよび同期 JSON は `src/domain/schema.ts` の Zod スキーマで実行時検証し、トップレベルに `schemaVersion`（現行値: `1`）を保持する。

## 2. 4段階 Canonical ID 正規化ルール

`src/domain/canonicalId.ts`（`resolveCanonicalId`）は、マップ横断・日英横断での名寄せのため、上位から順に次の4段階で概念 ID を解決する。

| 優先度      | 形式                       | 適用対象・ルール                                                                                                                                                                                             | 例                     |
| :---------- | :------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------- |
| 1（最優先） | `wd:Q<digits>`             | Wikidata QID（生 ID・`wd:` 付き・Wikidata URL 形式を受理）。一般概念ノードの統一 ID。                                                                                                                        | `wd:Q1039404`          |
| 2           | `openalex:W<digits>`       | OpenAlex Work ID（生 ID・`openalex:` 付き・OpenAlex URL 形式を受理）。論文ノード用。                                                                                                                         | `openalex:W2626778328` |
| 3           | `wiki:<lang>:<title>`      | QID 未取得時の Wikipedia フォールバック。`<lang>` は `[a-z]{2,12}(?:-[a-z]+)*`、`<title>` は前後トリム・連続空白を `_` へ置換（空白のみ不可）。                                                              | `wiki:zh-yue:線性代數` |
| 4           | `custom:<normalized_slug>` | 外部 DB 未ヒット語や手動追加ノード用。NFKC 正規化・小文字化・Unicode 文字（`[\p{L}\p{N}_-]+`）許容。記号・絵文字のみで空になる場合は FNV-1a 32bit 決定論的ハッシュ（`custom:hash_<8hex>`）へフォールバック。 | `custom:自己注意機構`  |

- **ID 昇格時の参照整合**: `wiki:` / `custom:` から `wd:Q<digits>` へ後から昇格する場合は、旧 ID を `KnownConcept.aliases` に保持し、`knownStore` 側の逆引きマップで既存マップとの既知判定を透過解決する。

## 3. コアエンティティと Zod スキーマ（`src/domain/schema.ts`）

- **`SCHEMA_VERSION`**: `1`
- **`HttpUrlSchema`**: `http:` / `https:` スキームのみ許可する URL（XSS 対策、`localhost` 許容）。
- **`IsoDateTimeSchema`**: ISO 8601 UTC（ミリ秒3桁 `.SSSZ` 固定、`Date.prototype.toISOString()` 互換）の日時文字列。IndexedDB の辞書順比較・ソートと整合する。
- **`CanonicalIdSchema`**: 上記4段階形式を `/u` フラグ付き正規表現で検証。

### `KnownConcept`

| フィールド    | 型                            | 説明                                                  |
| :------------ | :---------------------------- | :---------------------------------------------------- |
| `canonicalId` | `CanonicalId`                 | 正規化済みの一意な概念 ID                             |
| `label`       | `string`                      | UI 表示用の代表名（1文字以上）                        |
| `aliases`     | `string[]`                    | 別名・他言語表記・昇格前の旧 ID                       |
| `status`      | `"known"`                     | 習得ステータス（v0.1 は `"known"` 単一運用）          |
| `updatedAt`   | `string`                      | 最終更新日時（ISO 8601 UTC、LWW 判定キー）            |
| `deletedAt`   | `string \| null \| undefined` | 未学習化・削除時の論理削除タイムスタンプ（tombstone） |

### `PriorGraph`

| フィールド      | 型                                            | 説明                                                                                                                                                                           |
| :-------------- | :-------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | `1`                                           | スキーマバージョン（固定値 `1`）                                                                                                                                               |
| `id`            | `string`                                      | マップ ID（UUID）                                                                                                                                                              |
| `title`         | `string`                                      | マップ表示名（1文字以上）                                                                                                                                                      |
| `mode`          | `"concept" \| "paper" \| "article" \| "book"` | 生成モード（4モード対応）                                                                                                                                                      |
| `sourceMeta`    | `SourceMeta`                                  | `inputType`（`keyword` / `doi` / `arxiv` / `url` / `pdf` / `text` / `toc`）、任意の `rawInput`, `url`（`http:` / `https:` 限定）, `doi`, `arxivId`, `authors`, `publishedYear` |
| `targetNodeId`  | `CanonicalId`                                 | 到達目標ノードの `canonicalId`                                                                                                                                                 |
| `nodes`         | `ConceptNode[]`                               | マップを構成する概念ノード配列                                                                                                                                                 |
| `edges`         | `PrerequisiteEdge[]`                          | 前提依存関係を表す有向エッジ配列                                                                                                                                               |
| `pinned`        | `boolean`                                     | 履歴サイドバーでのピン留め状態                                                                                                                                                 |
| `createdAt`     | `string`                                      | 作成日時（ISO 8601 UTC）                                                                                                                                                       |
| `updatedAt`     | `string`                                      | 最終更新日時（ISO 8601 UTC、LWW 判定キー）                                                                                                                                     |
| `deletedAt`     | `string \| null \| undefined`                 | 論理削除タイムスタンプ                                                                                                                                                         |

### `ConceptNode`

| フィールド     | 型                    | 説明                                                                            |
| :------------- | :-------------------- | :------------------------------------------------------------------------------ |
| `id`           | `CanonicalId`         | ノードの `canonicalId`                                                          |
| `label`        | `string`              | ノード表示名（1文字以上）                                                       |
| `summary`      | `string`              | 概念の短い要約                                                                  |
| `whyNeeded`    | `string`              | 目標達成に必要な理由                                                            |
| `formulaLatex` | `string \| undefined` | KaTeX 描画用の数式文字列（任意）                                                |
| `sourceUrl`    | `string \| undefined` | 参照 URL（任意、`http:` / `https:` 限定）                                       |
| `depth`        | `number \| undefined` | 目標からの参考ホップ数（0以上の整数・任意。表示/ソート時は逆方向 BFS で再計算） |
| `expanded`     | `boolean`             | 遅延展開済みフラグ                                                              |
| `isTarget`     | `boolean`             | 到達目標ノードフラグ                                                            |

### `PrerequisiteEdge`

| フィールド | 型                                                | 説明                                                                    |
| :--------- | :------------------------------------------------ | :---------------------------------------------------------------------- |
| `id`       | `string`                                          | 一意エッジ ID（例: `${source}->${target}`）                             |
| `source`   | `CanonicalId`                                     | 前提ノード ID（先に学ぶ概念）                                           |
| `target`   | `CanonicalId`                                     | 依存先ノード ID（後から学ぶ概念、`source !== target` で自己ループ禁止） |
| `weight`   | `number`                                          | 前提確信度（`0.0` 〜 `1.0`）                                            |
| `evidence` | `"refd" \| "citation" \| "toc_order" \| "manual"` | 依存関係の根拠種別                                                      |
| `reason`   | `string \| undefined`                             | エッジの根拠メモ（任意）                                                |

### `ApiCacheEntry`

| フィールド  | 型                          | 説明                                        |
| :---------- | :-------------------------- | :------------------------------------------ |
| `key`       | `string`                    | キャッシュキー（1文字以上）                 |
| `provider`  | `"openalex" \| "wikipedia"` | 外部 API プロバイダ識別子                   |
| `payload`   | `unknown`                   | 取得したレスポンス JSON                     |
| `fetchedAt` | `string`                    | 取得日時（ISO 8601 UTC）                    |
| `expiresAt` | `string`                    | 有効期限日時（ISO 8601 UTC、既定 TTL 14日） |

### `DriveKnownConceptsFile`

- `schemaVersion`: `1`
- `updatedAt`: ISO 8601 UTC 日時文字列（ミリ秒3桁固定）
- `items`: `Record<CanonicalId, KnownConcept>`（キー・値ともに Zod で厳密検証し、各キーと `KnownConcept.canonicalId` の一致も検証）

## 4. IndexedDB（Dexie.js / `src/store/db.ts`）

同一オリジン上の他アプリとの名前衝突を防ぐため、データベース名は `priorgraph_db` 固定とする。

| テーブル名      | スキーマ定義                      | 主な用途・運用契約                                                                                                                                                                                                                     |
| :-------------- | :-------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `knownConcepts` | `&canonicalId, updatedAt, status` | 既知辞書ストア。`updatedAt` による差分抽出、`deletedAt` tombstone 保持。                                                                                                                                                               |
| `graphs`        | `&id, updatedAt, mode`            | 学習マップストア。履歴一覧・検索では `deletedAt == null` でフィルタ（`listActiveGraphs`）。                                                                                                                                            |
| `apiCache`      | `&key, expiresAt`                 | 端末ローカル専用 API キャッシュ。既定 TTL は14日。`purgeExpiredApiCache` で `expiresAt < now` を削除。                                                                                                                                 |
| `syncState`     | `&key`                            | 単一同期メタデータ（主キー `"singleton"`）。`lastSyncAt`, `driveFolderId`, `graphsFolderId`（任意）, `knownFileId`, `knownRemoteModifiedTime`（任意）, `graphFileMap`, `remoteModifiedTimeMap`, `dirtyKnown`, `dirtyGraphIds` を保持。 |

- IndexedDB は boolean 値をインデックスキーとして直接格納・検索できないため、`pinned` はインデックスに含めず `.filter()` で絞り込む。
- **Wikipedia `apiCache` 規約（`src/infra/wikipediaClient.ts`）**: バッチ単位ではなくページ単位キー（`wikipedia:<lang>:meta:<normalizedTitle>` / `wikipedia:<lang>:links:<normalizedTitle>`）およびタイトル検索キー（`wikipedia:<lang>:search:<normalizedQuery>:<limit>`）で保存する。容量肥大化を防ぐため生 wikitext は保存せず抽出済みの `leadLinks` / `bodyLinks` のみを保持し、`missing` / `disambiguation` もネガティブキャッシュする。
- **OpenAlex `apiCache` 規約（`src/infra/openalexClient.ts`）**: `mailto`（旧 Polite Pool）は廃止済みのため送信せず、任意 API キー（`Authorization: Bearer` 優先、端末ローカル `localStorage` キー `priorgraph:openalex_api_key` に保存し Drive 同期対象外）はキャッシュキー・ペイロードへ含めない。バッチ単位ではなく Work 単位キー（`openalex:work:W<digits>`）、DOI 解決キー（`openalex:doi:<normalizedDoi>`）、および arXiv ID 解決キー（`openalex:arxiv:<normalizedArxivId>`）で保存する。容量肥大化を防ぐため生 `abstract_inverted_index` は保存せず復元済み `abstract` と抽出メタのみ保持し、404 / 欠損 ID も `{ status: "missing", requestedId }` としてネガティブキャッシュする。

## 5. 不変条件・移行注記

- グラフは有向非巡回グラフ（DAG）であり、循環依存を含んではならない。
- スキーマ・正規化・LWW マージヘルパー（`src/domain/syncMerge.ts`）は `src/domain/` に配置し、React・永続化層・I/O 依存を持たせない。
- 暫定ファイル `src/domain/studyOrder.ts`（`KnowledgeNode`）は `src/domain/dag.ts` へ統合廃止済みであり、DAG アルゴリズムは `ConceptNode` / `PrerequisiteEdge` を直接扱う。

## 6. クライアント状態管理と非同期レイアウト（`src/store/`, `src/workers/`）

| ストア・モジュール                                 | 責務                                                                                                                                                                                                                                                                                                                                                                        |
| :------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/store/syncStore.ts`                           | 同期ステータス（`disconnected` / `idle` / `syncing` / `synced` / `offline` / `auth_required` / `error`）、`dirtyKnown`、`dirtyGraphIds`、`syncState` メタデータ更新をメモリと `syncState` テーブルで直列管理。`src/infra/driveSyncEngine.ts` と `registerSyncHandler` / `registerSyncAuthHandlers` で接続する。                                                             |
| `src/store/uiStore.ts`                             | 右側パネルの排他状態（`"closed" \| "history" \| "nodeDetail"`）、選択ノード、モバイル表示モード（`"list" \| "graph"`）、履歴/既知検索クエリ、新規マップ作成モーダル、トースト通知（`undoRevision` 整合ガード付き）を管理。履歴とノード詳細の同時表示を禁止する。                                                                                                            |
| `src/store/knownStore.ts`                          | マップ横断の既知辞書（SSOT）を保持し、`aliases` に保存された昇格前の旧 Canonical ID を逆引きマップ（`aliasToCanonicalId`）と `knownIds` へ展開する。未学習化は `deletedAt` tombstone を設定して保持する。                                                                                                                                                                   |
| `src/store/historyStore.ts`                        | グラフ編集（`zundo`、`limit: 50`）と既知切替の時系列順を統一管理する統合 Undo/Redo タイムライン（案A）。Undo トーストの誤巻き戻し防止用に単調増加 `revision` を保持し、非グラフ操作で未来履歴が破棄された場合は `zundo` 側の `futureStates` も同期クリアする。                                                                                                              |
| `src/store/graphStore.ts`                          | 学習マップ一覧・アクティブマップ（`zundo` 追跡対象は `activeGraph` の参照変化のみ）・`studyPlan`・ELK レイアウト結果を管理。閲覧・選択切替（`selectGraph`）のみでは `updatedAt` を更新しない。`applyRemoteGraphChanges` で閲覧中マップや Undo 履歴を破壊せずリモート差分を反映する。`knownIds` 変更時に `buildStudyPlan` を同期再計算し、レイアウト計算を非同期で起動する。 |
| `src/store/undoRedo.ts`                            | **Undo/Redo 案A**: グラフ編集の Undo/Redo 後は新しい単調増加 `updatedAt` を発行して `graphs` へ再保存し `dirtyGraphIds` へ再登録する。既知切替の Undo/Redo はスナップショット復元ではなく逆操作／順操作ディスパッチで新しい単調増加 `updatedAt` を発行して `knownConcepts` へ保存し `dirtyKnown = true` に設定する。                                                        |
| `src/workers/layout.worker.ts` / `layoutClient.ts` | `elkjs/lib/elk.bundled.js` を用いた `layered` / `RIGHT` 方向の階層レイアウトを Web Worker で実行する。`requestId` による世代管理で、連続操作時の古い計算結果を Worker 側・クライアント側双方で破棄する。                                                                                                                                                                    |

- **単調増加タイムスタンプと直列書き込み**: `src/store/timestamp.ts` の `nextMonotonicIsoTimestamp` で同一ミリ秒内の連続操作・Undo/Redo でも `updatedAt` が厳密に増加することを保証し、`createSerialQueue` で IndexedDB への書き込み順を直列化して古い更新による上書き競合を防ぐ。

## 7. Google Drive 同期仕様（`src/domain/syncMerge.ts`, `src/infra/googleAuth.ts`, `src/infra/googleDriveClient.ts`, `src/infra/driveSyncEngine.ts`）

- **認証（GIS OAuth / `drive.file`）**: `https://accounts.google.com/gsi/client` をサインイン操作時に遅延ロードし、アクセストークンはメモリ内のみ保持する（`localStorage` / `IndexedDB` へ永続化しない）。`VITE_GOOGLE_CLIENT_ID` 未設定時はローカル保存のみで動作する。
- **フォルダ・ファイル構成**: `priorgraph/known_concepts.json` および `priorgraph/graphs/<id>.json` を自動作成する。同名フォルダ重複対策として `appProperties`（`priorgraphApp=priorgraph`, `priorgraphKind`, `priorgraphGraphId`）を併用し、複数ヒット時は `createdTime` 最古（同値・欠損時は `id` 昇順）を採用する。
- **差分判定・時計ズレ耐性**: `syncState.remoteModifiedTimeMap`（グラフ別）および `syncState.knownRemoteModifiedTime`（既知辞書）の文字列不一致比較のみでリモート変更を検知し、未変更・非 dirty グラフはダウンロードしない。
- **双方向 LWW マージ・90日 tombstone GC**: `updatedAt` で勝敗を判定し、完全一致時は端末役割に依存しない対称タイブレーク（`deletedAt != null` 優先 → `deletedAt` → 決定論的フィールド比較）で収束させる。`KnownConcept.aliases` は和集合で保持する。90日以上経過した `deletedAt` tombstone は GC し、学習マップはリモート側も期限切れ確認後にローカル削除＋Drive 側 `trashed: true` とする。
- **自動同期・エラー非ブロック**: サインイン中の dirty 変化を 3 秒デバウンスで自動同期し、オフライン時は変更を蓄積して復帰時に再同期する。バックグラウンド同期では認証ポップアップを開かず、401 失効時は `auth_required` へ遷移してローカル操作をブロックしない。
