# AGENTS.md

## Project Context

- 論文・技術書の前提知識を DAG 化し、予習ルートを作るツール（PriorGraph）。
- 公開仕様の正本は `specs/` 配下（`specs/ui.md`, `specs/data-model.md`, `specs/algorithm.md`）で管理する。
- このリポジトリは Public 公開前提のため、個人 Google Drive への直リンクやプライベート資料 URL は `AGENTS.md` や `specs/` に含めない。個人資料を参照する必要がある場合は `.gitignore` 対象の `AGENTS.local.md` に分離する。

## Boundaries

- `.env*` や認証情報を含む隠しファイル・ディレクトリは、ユーザーから明示的な指示・許可がない限り変更・コミットしない
- Git 管理対象外のファイル・ディレクトリは、ユーザーから明示的な指示・許可がない限り参照・変更しない
  - ただし、`design` ディレクトリは自由に作成・編集・参照してよい
- **層依存ルール**: `src/domain/` は純粋なドメイン層とし、React・状態管理/永続化/描画ライブラリ（`dexie`, `zustand`, `@xyflow/react` 等）・上位層（`src/ui/`, `src/app/`, `src/infra/`, `src/store/`, `src/adapters/`, `src/workers/`）・Node.js I/O モジュール（`node:*`）への依存を禁止する（`.oxlintrc.json` の `no-restricted-imports` で自動強制する）

## Commands

- Setup: `bash .agents/install.sh`
- Dev: `npm run dev`
- Lint: `npm run lint`
- Format: `npm run format`
- Format Check: `npm run format:check`
- Type Check: `npm run typecheck`
- Test: `npm test`
- Build: `npm run build`
- Full Check: `npm run check`

## Code Style

- フォーマッターは `oxfmt` に固定する（`.oxfmtrc.json`）。
- リンタは `oxlint` を使用する（`.oxlintrc.json`）。
- コード内のコメント・docstring は日本語で記述する。変数・関数・型名は英語で分かりやすく命名する。

## Testing

- テストフレームワークは Vitest を使用する。
- ドメイン層の純粋関数（`src/domain/`）を中心に、正常系と異常系（循環依存など）のユニットテストをコロケーション（`*.test.ts`）で配置する。

## Workflow

### 仕様確認

- 実装・設計変更の前に `specs/ui.md`, `specs/data-model.md`, `specs/algorithm.md` の該当箇所を確認し、仕様と実装の整合性を保つ。

### 設計時

- `design` ディレクトリ以下に内容に沿ったプロジェクト名のディレクトリを作成する
- 作成したディレクトリ以下に `plan.md` を作成する

### 実装・コミット時

- `design` ディレクトリ以下の関連する `plan.md` に沿って実装を行う
- コミット前に `npm run check`（リンタ・フォーマットチェック・型チェック・テスト・ビルド）が警告ゼロで通ることを確認する
- コミットメッセージは変更内容が分かる簡潔な 1 文で記載する
- マージ方式は **Merge Commit**（マージコミットを作成する）を基本とする

### PR / Issue 運用

- ワークスペーススキル（`.agents/skills/`）が導入されている場合は `pr-workflow` / `issue-workflow` に従う
- **単独オーナー制約と安全ガード**:
  - PR レビューイベントは `COMMENT` のみ使用する（`APPROVE` / `REQUEST_CHANGES` は禁止）
  - 人間が関与したレビュースレッドは、ユーザーの明示承認なしに Resolve しない
  - PR の最終マージおよび Issue の直接クローズはユーザーの判断・指示に従う
- **PR 作成前チェック**:
  - `npm run check`
