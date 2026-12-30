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

## 環境変数・デプロイ

- ベースパスは `/priorgraph/` です（`npm run dev` では `http://localhost:5173/priorgraph/` で配信されます）。
- 環境変数 `VITE_GOOGLE_CLIENT_ID`（Google Identity Services OAuth クライアント ID）は、ローカル開発では `.env.example` を参照して `.env.local` 等に設定してください。本番デプロイでは GitHub リポジトリの `Settings > Secrets and variables > Actions > Variables` で設定します（未設定のままでもビルド・公開できます）。
- `main` ブランチへの push で `.github/workflows/deploy-pages.yml` が実行され、`dist/` が GitHub Pages（`https://moray21.github.io/priorgraph/`）へ自動デプロイされます。
