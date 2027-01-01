# UI 仕様（`specs/ui.md`）

PriorGraph の画面構成・インタラクション・アクセシビリティに関する公開仕様の正本です。

## 1. 目的・対象ユーザー

- 論文や技術書を読む前に、前提知識の依存関係を把握し、効率的な予習ルートを確認したい学習者・開発者。

## 2. 画面構成

### 2.1 トップヘッダー（`src/ui/components/TopHeader.tsx`）

- ブランドアイコン・ロゴ（狭い幅ではアイコンのみ）
- アクティブマップ名（`flex-1 min-w-0` で省略表示し、`title` 属性で全文を参照可能）と生成モードバッジ（概念 / 論文 / 記事 / 書籍）
- 統合 Undo / Redo ボタン（`useUndoRedo` 接続）
- 同期ステータスボタン（`useSyncStore` 接続。状態に応じたアイコン・ラベル・dirty 件数表示、クリックで同期トリガ）
- 新規作成ボタン（ネイティブ `<dialog>` モーダル `NewMapModal.tsx` 起動、4 モード抽出パイプライン接続済み）
- 右側履歴トグルボタン（`aria-pressed` / `aria-controls="priorgraph-right-panel"` 付き）
- **本番除外ルール**: プリセットプルダウンおよび UI モック確認用のスマホプレビュー切替ボタンは本番ヘッダーから除外する。開発時の確認用サンプル切替 UI のみ `import.meta.env.DEV`（`showDevTools`）限定とする。

### 2.2 サブツールバー（`src/ui/components/SubToolbar.tsx`）

- 現在マップ内のノード件数サマリ（全件数、4 状態それぞれの内訳：`目標` / `未学習` / `既知` / `枝刈り`、および学習ルートの残りステップ数 / 全完了表示）
- 非同期レイアウト計算中インジケーターおよびエラー時の再計算アクション
- 表示範囲切替グループ（`すべて表示` / `学習対象のみ`）
- モバイル幅（`768px` 未満）では実レスポンシブ判定（`useMediaQuery`）に基づき `リスト` / `グラフ` 切替グループを表示し、`リスト` 表示中は `StudyListView` 側と重複する件数サマリを非表示にする（本番ヘッダー除外ルールの「スマホプレビュー切替ボタン」とは別機能）

### 2.3 React Flow 階層 DAG キャンバス（`src/ui/components/GraphCanvas.tsx`）

- `@xyflow/react` と `elkjs` Web Worker（`layered` / `RIGHT`）による左から右の階層 DAG 描画（ELK 座標到着前は深さに基づく決定論的左→右フォールバック座標を使用）
- カスタムノード（`ConceptFlowNode.tsx`）で UI 4 状態（`target`: 目標 / `unlearned`: 未学習 / `known`: 既知 / `pruned`: 枝刈り）を色・枠線種別・アイコン・ラベルで明確に区別
  - ノード上の既知トグルボタンで `knownStore` を即座に切り替え、逆方向 BFS 枝刈りと件数サマリを即時反映
  - ノードクリックで選択状態となり、右側パネルに詳細を表示
- アクティブエッジは実線（選択ノード接続エッジを強調）、非アクティブエッジ（既知・枝刈り関連）は破線・低コントラストで描画
- キャンバス左下ツールバー（`role="toolbar"`・単一タブストップ roving tabindex）からズームイン・ズームアウト・現在倍率表示・全体表示（フィット）を実行可能
- 初回描画・マップ切替・表示範囲切替時のみ自動 `fitView` し、既知トグル操作時はユーザーのズーム・パン位置を保持
- `学習対象のみ` モードで全ノード既知の場合は完了空状態と `すべて表示に戻す` ボタンを表示

### 2.4 右側フルハイト排他パネル（`src/ui/components/RightPanelDrawer.tsx`）

- トップヘッダー（`TopHeader`）直下から全高で開閉し、「過去履歴・既知辞書サイドバー（`HistoryKnownPanel.tsx`）」と「ノード詳細パネル（`NodeDetailPanel.tsx`）」を排他切替で表示する（同時表示を禁止）。
  - デスクトップ幅（`md` 以上）: 右カラム固定。
  - モバイル幅（`768px` 未満）: 履歴パネルは**全幅フルハイトオーバーレイ**（`w-full`）、ノード詳細パネルは**ボトムシート**（`max-h-[85dvh]`・上端角丸・セーフエリア余白）＋バックドロップとして表示。
- 開閉時のフォーカス管理: 閉状態から開く際にトリガー要素を記録してパネルへフォーカスし、`Esc` / 閉じるボタン等で閉じた際に元のトリガー要素へフォーカスを復帰する。
- **過去履歴・既知辞書サイドバー**（`role="tablist"` / `role="tab"` / `role="tabpanel"`・roving `tabIndex`・`ArrowLeft` / `ArrowRight` / `Home` / `End` キー切替対応）:
  - **保存済みマップタブ**: タイトル・モード・DOI・ノード名による NFKC 正規化検索、ピン留めセクション分離・切替（`updatedAt` 更新＆`dirtyGraphIds` 登録）、誤操作防止インライン確認付きのマップ削除（論理削除 `deletedAt` tombstone 保存＆`dirtyGraphIds` 登録・アクティブマップ自動切替）、逆方向 BFS 枝刈りに連動するリアルタイム進捗バー・残りステップ数表示。閲覧切替（`selectGraph`）のみでは `updatedAt` を更新しない。
  - **既知辞書タブ**: ラベル・Canonical ID・別名検索、既存マップノード候補（`<datalist>`）付きの既知概念追加、マップ使用件数表示（`aliases` 旧 Canonical ID 含む）、アクティブマップ内ノードへの詳細ジャンプ、および未学習戻し。変更はアクティブマップ・全マップ進捗バーへ即時反映される。
  - **Google Drive 同期・再認証エリア**（`HistorySyncSection.tsx`）: ドロワー下部に常設し、`useSyncStore` の状態・`dirtyCount`・`lastSyncAt`・`errorMessage` と同期/接続/再認証アクションボタン（`auth_required` 時は「再認証する」強調表示）、連携中の「連携解除」ボタン、および `VITE_GOOGLE_CLIENT_ID` 未設定時のローカル保存案内を配置。GIS OAuth（`drive.file`）および Drive REST API v3 の双方向 LWW 差分同期エンジン（`src/infra/driveSyncEngine.ts`）に接続済み。
- **ノード詳細パネル**:
  - ステータスバッジ・学習ステップ・深さ・Canonical ID・安全な外部参照リンク（`http:` / `https:` のみ）・既知トグルボタン（Undo トースト連携）を表示。
  - 要約・なぜ必要か・KaTeX ブロック数式（`FormulaBlock.tsx`、`trust: false` かつパース失敗時は生 TeX フォールバック表示・`overflow-x-auto`）・前提知識/依存先ノード一覧（クリックで排他パネル内のまま対象ノード詳細へ移動）。
  - 未展開ノード（`expanded: false`）には「さらに前提を展開」ボタンを表示し、`src/infra/pipeline.ts` の 1 ホップ遅延展開（最大 6 ノード）と `graphStore.mergeExpandedSubgraph`（Undo 対応）・`knownStore.promoteCanonicalId` 呼び出しを実行する。
  - Markdown コピーボタン（Async Clipboard API、未対応・拒否時は一時 `<textarea>` + `document.execCommand("copy")` フォールバック、成功/失敗のアイコン・ラベル・ライブリージョン通知）。

### 2.5 モバイル縦型予習リスト & トースト Undo（`StudyListView.tsx`, `ToastViewport.tsx`）

- モバイル幅（`768px` 未満）のデフォルト表示として、`studyPlan.studyOrder`（逆方向 BFS 枝刈り＋決定論的 Kahn 法）に従った `<ol>` 縦型予習リストを表示する。
- 先頭に進捗ヘッダー（残りステップ数・習得数/全件・進捗 %・`role="progressbar"`・4 状態内訳）を単一配置し、`layoutScope === "all"` 時は既知・枝刈り済みノードを折りたたみ可能な `<ul>` セクションで表示する。
- 各行の詳細ボタン・既知チェックボタンは `min-h-11`（`44px` 以上）のタップ領域を確保する。
- `StudyListView` / `NodeDetailPanel` での既知トグル時は、画面下部固定の `ToastViewport`（`popover="manual"` 漸進対応・ホバー/フォーカス時は自動消去 6 秒を一時停止・モーダル表示中は抑止）に「元に戻す（Undo）」ボタン付きトーストを表示する。
- `historyStore.revision` を用いて、別の履歴操作・手動 Undo/Redo・マップ切替が起きた場合は古い Undo トーストを自動破棄し、誤巻き戻しを防ぐ。

### 2.6 初回サンプルマップと閲覧時の `updatedAt` 制御

- `src/fixtures/sampleGraphs.ts` に正規化済みサンプルマップ 2 件（Transformer 論文・Grover 探索アルゴリズム、共通ノード `wd:Q82571`）を同梱
- IndexedDB の `graphs` テーブルが完全に空（論理削除 tombstone も 0 件）の場合のみ初回シードする
- マップの閲覧・選択切替（`selectGraph`）のみでは `updatedAt` を更新せず、LWW 同期の `dirtyGraphIds` にも登録しない

### 2.7 PC 向けキーボードショートカット（`src/ui/hooks/useGlobalShortcuts.ts`）

- `Cmd/Ctrl + Z`: 統合 Undo（成功時に Undo トーストを破棄しライブリージョン通知）
- `Cmd/Ctrl + Shift + Z` / `Ctrl + Y`: 統合 Redo
- `Esc`: 開いている右側パネルを閉じる（モーダル表示中はネイティブ `<dialog>` に委ねる）
- `H`: 履歴パネルの表示切替（修飾キーなし）
- `input` / `textarea` / `select` / `contenteditable` フォーカス中、IME 変換中（`isComposing` / `keyCode === 229`）、`event.repeat`、新規マップ作成モーダル表示中は無効化する。

### 2.8 新規マップ作成モーダル & オンデマンド遅延展開（`NewMapModal.tsx`, `src/infra/pipeline.ts`）

- ネイティブ `<dialog>`（`showModal()`・`closedby` 漸進対応＋非対応環境向けライトディスミス・`dialog:modal` / `dialog::backdrop` の `overscroll-behavior: contain`・`Esc` キャンセル対応）で 4 モード（`concept` / `paper` / `article` / `book`）を `role="tablist"` / roving `tabIndex` / 矢印キー切替で提供する。
- 初回上限は `PIPELINE_DEFAULT_MAX_NODES = 18`（論文モードは `OPENALEX_DEFAULT_MAX_CITATION_NODES = 20`）・`PIPELINE_DEFAULT_MAX_DEPTH = 2`（目標=0 の最大 3 層）・`PIPELINE_DEFAULT_LINKS_PER_NODE = 5`。
- 論文モードは DOI / arXiv ID / 論文 URL および PDF ファイル選択（未検出時は記事モード自動切替）に対応し、折りたたみの詳細設定で任意 OpenAlex API キー（端末ローカル `localStorage` 限定・Drive 同期対象外・`apiCache` 非保存）とレート制限残量（`dailyRemainingUsd` / `dailyBudgetUsd` / `resetInSeconds`）を扱える。
- モーダル表示中の進捗・`AbortController` キャンセル・CORS フォールバック（ワンクリックでテキスト貼付／PDF 選択へ切替）・PDF 解析エラー・OpenAlex 429/403 エラーはモーダル内インライン表示とし、生成完了および遅延展開の結果・部分失敗通知は `ToastViewport` へ表示する。
- GET 限定 Web Share Target（`?title=&text=&url=`）からの起動時は、DOI / arXiv を論文モード、一般 URL（`text` 内 URL 含む）を記事 URL モード、テキスト/タイトルのみを記事テキスト貼付モードへ振り分けて事前入力し、`history.replaceState` で共有クエリを除去する（無効・非 HTTP URL のみの場合は無視する）。
- `navigator.onLine` / `online` / `offline` イベントに連動したオフライン案内バナー（`role="note"`）を表示し、閲覧・既知切替・Wikipedia 照合オフの目次/貼付テキストはオフラインでも利用可能であることを明示する。
- 遅延展開の `expanded` 更新方針は「完全失敗時は `expanded: false` を維持して再試行可能」「0 件ヒット時は `expanded: true` 化」「部分失敗時は取得分マージ＋警告トースト」とする。

## 3. UI・アクセシビリティ方針

- Tailwind CSS v4 によるレスポンシブ設計（`390px` 幅で横スクロール崩れなし）
- セマンティックランドマーク（`<header>`, `<main>`, `<aside>`, 通知用 `role="region"`）、ネイティブ `<dialog>` / `<button>`、明確な `:focus-visible` アウトライン、単一の `role="status"` ライブリージョン（トースト側へ二重に `role="status"` を重ねない）
- `prefers-reduced-motion: reduce` 時はアニメーション時間 `0ms` に抑制
- `document.title` をアクティブマップ名に連動更新
- PWA（`scope` / `start_url`: `/priorgraph/`、アイコン一式・`autoUpdate`）としてオフライン起動・保存済みマップ閲覧・既知切替・KaTeX `.woff2` 表示に対応。重複 `layoutEngine-*.js` は precache から除外し、`pdf.worker.min-*.mjs` および `pdfjs/cmaps/` は `runtimeCaching`（`CacheFirst`）でキャッシュする。
