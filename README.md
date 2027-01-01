# PriorGraph

論文・技術書の前提知識を DAG 化し、予習ルートを作るツール

## 技術スタック

- **Node.js**: 26（`.nvmrc`）
- **Frontend**: Vite + React 19 + TypeScript + Tailwind CSS v4 + `vite-plugin-pwa`
- **Lint / Format**: `oxlint` / `oxfmt`
- **Test**: Vitest

## セットアップ

```bash
bash .agents/install.sh
```

## よく使うコマンド

| コマンド            | 内容                                                      |
| :------------------ | :-------------------------------------------------------- |
| `npm run dev`       | 開発サーバーを起動                                        |
| `npm run check`     | lint / format:check / typecheck / test / build を一括実行 |
| `npm run lint`      | `oxlint` で静的解析（層依存ルール含む）                   |
| `npm run format`    | `oxfmt` でコード整形                                      |
| `npm run typecheck` | `tsc --noEmit` で型チェック                               |
| `npm test`          | Vitest でユニットテストを実行                             |
| `npm run build`     | 本番ビルドを実行                                          |

## ディレクトリ構成

- `src/domain/`: 純粋なドメインロジック（React・上位層・I/O 依存禁止）
- `src/ui/`: UI コンポーネント
- `specs/`: 公開仕様の正本（[`ui.md`](specs/ui.md), [`data-model.md`](specs/data-model.md), [`algorithm.md`](specs/algorithm.md)）
- `AGENTS.md`: エージェント運用・開発ルール（個人環境依存の記述は `.gitignore` 対象の `AGENTS.local.md` へ分離）

## 主な機能

- **4 モード対応の前提知識 DAG 生成**: 概念（Wikipedia + RefD）、論文（DOI / arXiv / PDF + OpenAlex）、記事（URL / 本文テキスト）、書籍（目次テキスト）
- **最短予習ルート & 既知辞書（SSOT）**: 逆方向 BFS 枝刈りと Kahn 法トポロジカルソート、マップ横断の既知管理・ピン留め・削除、PC 向け DAG キャンバスとスマホ向け縦型予習リスト
- **Google Drive 双方向差分同期**: 任意の OAuth 連携による `known_concepts.json` / マップファイルの LWW 差分同期（未連携時は端末内 IndexedDB のみで完結）

## PWA インストールとオフライン対応

- 公開 URL（`https://moray21.github.io/priorgraph/`）を Chrome / Edge（PC・Android）や Safari（iOS/iPadOS）からホーム画面・アプリとしてインストールできます。
- **オフラインで利用できること**: 保存済みマップの閲覧、数式（KaTeX `.woff2`）表示、既知切替・Undo/Redo、Wikipedia 照合オフの書籍目次・貼り付けテキストからの新規作成。
- **オンラインが必要なこと**: 概念（Wikipedia）・論文（OpenAlex）・Web 記事 URL からの新規生成、および Google Drive 同期。
- **PDF 抽出の補足**: `pdfjs-dist` の Worker と日本語用 CMap（`pdfjs/cmaps/`）は初回 precache 肥大化を避けるため `runtimeCaching`（`CacheFirst`）構成です。1 度オンラインで PDF 抽出を行った後はオフラインでもキャッシュから再利用されます。
- **Web Share Target（v0.1）**: 静的ホスティング制約のため **GET 共有（URL / テキスト）限定** で対応しています（Android Chrome 等の共有メニューから PriorGraph を選ぶと新規作成モーダルが事前入力状態で開きます）。PDF ファイル等の POST 共有および iOS Safari での共有メニュー連携は非対応です。

## 環境変数・デプロイ

- ベースパスは `/priorgraph/` です（`npm run dev` では `http://localhost:5173/priorgraph/` で配信されます）。
- 環境変数 `VITE_GOOGLE_CLIENT_ID`（Google Identity Services OAuth クライアント ID）は、ローカル開発では `.env.example` を参照して `.env.local` 等に設定してください。本番デプロイでは GitHub リポジトリの `Settings > Secrets and variables > Actions > Variables` で設定します（未設定のままでもビルド・公開できます）。
- `main` ブランチへの push で `.github/workflows/deploy-pages.yml` が実行され、`dist/` が GitHub Pages（`https://moray21.github.io/priorgraph/`）へ自動デプロイされます。

## リリース（自動タグ・リリースノート）

- `package.json` の `version` を正本とし、`main` への push（`package.json` / `.github/workflows/release.yml` 変更時）または **Release** ワークフローの手動実行（`workflow_dispatch`）で自動実行されます。
- `v<version>` の annotated tag または GitHub Release が未作成の場合、`npm run check` 通過後にタグ作成・push および `gh release create --generate-notes`（分類ルール: [`.github/release.yml`](.github/release.yml)）によるリリースノート自動生成を行います。
- `workflow_dispatch` 実行時は `dry_run`（タグ・リリースを作らず判定とチェックのみ実行）や `prerelease` を指定できます。
