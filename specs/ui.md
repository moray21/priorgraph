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
- 新規作成ボタン（ネイティブ `<dialog>` モーダル起動、`#12` で抽出パイプライン接続予定）
- 右側履歴トグルボタン（`aria-pressed` / `aria-controls="priorgraph-right-panel"` 付き）
- **本番除外ルール**: プリセットプルダウンおよび UI モック確認用のスマホプレビュー切替ボタンは本番ヘッダーから除外する。開発時の確認用サンプル切替 UI のみ `import.meta.env.DEV`（`showDevTools`）限定とする。

### 2.2 サブツールバー（`src/ui/components/SubToolbar.tsx`）

- 現在マップ内のノード件数サマリ（全件数、4 状態それぞれの内訳：`目標` / `未学習` / `既知` / `枝刈り`、および学習ルートの残りステップ数 / 全完了表示）
- 非同期レイアウト計算中インジケーターおよびエラー時の再計算アクション
- 表示範囲切替グループ（`すべて表示` / `学習対象のみ`）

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

- トップヘッダー（`TopHeader`）直下から全高で開閉し（狭い画面ではオーバーレイ＋バックドロップ、デスクトップ幅では右カラム固定）、「過去履歴・既知辞書サイドバー（`HistoryKnownPanel.tsx`）」と「ノード詳細パネル（`NodeDetailPanel.tsx`）」を排他切替で表示する（同時表示を禁止）。
- **過去履歴・既知辞書サイドバー**（`role="tablist"` / `role="tab"` / `role="tabpanel"`・roving `tabIndex`・`ArrowLeft` / `ArrowRight` / `Home` / `End` キー切替対応）:
  - **保存済みマップタブ**: タイトル・モード・DOI・ノード名による NFKC 正規化検索、ピン留めセクション分離・切替（`updatedAt` 更新＆`dirtyGraphIds` 登録）、逆方向 BFS 枝刈りに連動するリアルタイム進捗バー・残りステップ数表示。閲覧切替（`selectGraph`）のみでは `updatedAt` を更新しない。
  - **既知辞書タブ**: ラベル・Canonical ID・別名検索、既存マップノード候補（`<datalist>`）付きの既知概念追加、マップ使用件数表示（`aliases` 旧 Canonical ID 含む）、アクティブマップ内ノードへの詳細ジャンプ、および未学習戻し。変更はアクティブマップ・全マップ進捗バーへ即時反映される。
- **ノード詳細パネル**:
  - ステータスバッジ・学習ステップ・深さ・Canonical ID・安全な外部参照リンク（`http:` / `https:` のみ）・既知トグルボタンを表示。
  - 要約・なぜ必要か・KaTeX ブロック数式（`FormulaBlock.tsx`、`trust: false` かつパース失敗時は生 TeX フォールバック表示）・前提知識/依存先ノード一覧（クリックで排他パネル内のまま対象ノード詳細へ移動）。
  - Markdown コピーボタン（Async Clipboard API、未対応・拒否時は一時 `<textarea>` + `document.execCommand("copy")` フォールバック、成功/失敗のアイコン・ラベル・ライブリージョン通知）。

### 2.5 初回サンプルマップと閲覧時の `updatedAt` 制御

- `src/fixtures/sampleGraphs.ts` に正規化済みサンプルマップ 2 件（Transformer 論文・Grover 探索アルゴリズム、共通ノード `wd:Q82571`）を同梱
- IndexedDB の `graphs` テーブルが完全に空（論理削除 tombstone も 0 件）の場合のみ初回シードする
- マップの閲覧・選択切替（`selectGraph`）のみでは `updatedAt` を更新せず、LWW 同期の `dirtyGraphIds` にも登録しない

## 3. UI・アクセシビリティ方針

- Tailwind CSS v4 によるレスポンシブ設計
- セマンティックランドマーク（`<header>`, `<main>`, `<aside>`）、ネイティブ `<dialog>` / `<button>`、明確な `:focus-visible` アウトライン、単一の `role="status"` ライブリージョン
- `prefers-reduced-motion: reduce` 時はアニメーション時間 `0ms` に抑制
- `document.title` をアクティブマップ名に連動更新
- PWA としてオフラインでも基本閲覧・操作できる構成を志向
