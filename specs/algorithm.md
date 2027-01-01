# アルゴリズム仕様（`specs/algorithm.md`）

PriorGraph の DAG 正規化・既知枝刈り・予習ルート算出に関する公開仕様の正本です。

- 実装箇所: `src/domain/dag.ts`（純粋ドメイン層。`./schema` からの型参照のみ）
- 決定論性: 文字列の比較はロケール非依存の UTF-16 コード単位比較、浮動小数点重みの比較は許容幅 `1e-12` を用いて、入力配列の並び順に依存しない結果を返す。

## 1. 閉路除去（`removeCycles`）

- **方式**: 反復版 Tarjan 法による強連結成分分解（SCC）＋非自明 SCC（頂点数 2 以上）への重み付き Eades-Lin-Smyth Greedy FAS＋極小 FAS 復元パス。
- **自己ループ**: `source === target` のエッジは長さ 1 の閉路として除去し `removedEdges` に含める。
- **未登録参照エッジ**: `nodes` に存在しない `source` / `target` を参照するエッジは無視する。
- **SCC 境界の保護**: 異なる SCC 間を結ぶブリッジエッジは閉路に関与しないため、重みが低くても無条件に保持する。
- **頂点選択基準（非自明 SCC 内）**:
  1. 整数出次数 `outCount === 0` のシンクを ID 昇順で除去して末尾側（`s2`）へ追加
  2. 整数入次数 `inCount === 0` のソースを ID 昇順で除去して先頭側（`s1`）へ追加
  3. 残存時は `outWeight - inWeight` 降順 → `outCount - inCount` 降順 → `outWeight` 降順 → ID 昇順で選択し `s1` へ追加
- **極小 FAS 復元パス**: 逆向きエッジ候補を `weight` 降順 → ID 昇順で走査し、再追加しても閉路を作らないエッジを復元する。これにより、最終的に残った `removedEdges` のどの 1 本を戻しても閉路が生じる極小性を満たす。
- **入出力**: `{ edges, removedEdges }` を入力相対順で返す。重複ノード ID は例外を送出する。

## 2. 推移簡約（`transitiveReduction`）

- **方式**: 多重平行エッジの代表化 → Kahn 法トポロジカルソート → `BigInt` ビットマスク DP による長さ 2 以上の間接到達集合算出。
- **多重平行エッジ**: 同一 `(source, target)` が複数ある場合、`weight` 最大 → ID 昇順の 1 本を代表として残し、その他を `removedEdges` に含める。
- **冗長判定**: 代表エッジ `(u -> v)` が長さ 2 以上の別経路で到達可能であれば `removedEdges` に含める。
- **異常系**: 未登録参照エッジは無視する。循環依存・自己ループ・重複ノード ID を含む場合は例外を送出する。
- **一括正規化（`normalizeDag`）**: `removeCycles` → `transitiveReduction` を順に適用し、`{ edges, removedCycleEdges, removedTransitiveEdges }` を返す。

## 3. 到達目標からの逆方向 BFS 既知枝刈り（`pruneKnownByReverseBfs`）

- **探索規則**: `targetNodeId` が `nodes` に存在し未既知の場合に、`targetNodeId` を深さ `0` として前提方向（`target -> source`）へ BFS 探索する。
- **枝刈り条件**: 既知集合 `knownIds` に含まれるノードに到達した時点でその枝の探索を打ち切る。
- **ダイヤモンド合流**: 片側のみ既知でも、別経路が未学習であれば共通前提ノードは未学習のまま `activeNodeIds` に残り、迂回経路側の最短ホップ数へ `depths` が再計算される。両側とも既知になった場合は共通前提が到達不能となり `pruned` になる。
- **全既知・目標既知・不在・孤立ノード**:
  - 目標ノードが既知（全既知を含む）または `nodes` に不在の場合は `activeNodeIds`・`activeEdges`・`depths` を空にする。
  - 目標から逆方向に到達できない孤立ノード・逆向きエッジ先・非連結成分は `pruned`（既知なら `known`）に分類する。
- **UI 4 状態分類（`nodeStatuses`）**:
  - `known`: `nodes` に含まれかつ `knownIds` に含まれるノード
  - `target`: `activeNodeIds` に含まれる目標ノード
  - `unlearned`: `activeNodeIds` に含まれる目標以外のノード
  - `pruned`: 上記以外（既知による到達遮断または目標と非連結）

## 4. 決定論的タイブレーク付き Kahn 法トポロジカルソート（`kahnTopologicalSort`）

- **優先度付きキュー**: 最小バイナリヒープを使用し、入次数 `0` のノードから以下の優先順で取り出す。
  1. `depths` 降順（未指定時は `-1` 扱い）
  2. 出次数（`outDegree`）降順
  3. ノード ID 昇順（UTF-16 コード単位）
- **重複エッジ・自己ループ**: 同一 `(source, target)` は 1 本に正規化して入次数・出次数を集計する。自己ループは入次数に加算し、後段で循環依存として確実に検知する。
- **異常系**: 処理済みノード数が全ノード数と一致しない場合（循環依存・自己ループ）および重複ノード ID は例外を送出する。
- **統合関数（`buildStudyPlan`）**: `pruneKnownByReverseBfs` の結果（`activeNodes`, `activeEdges`, `depths`）へ `kahnTopologicalSort` を適用し、4 状態・深さ・`studyOrder` をまとめて返す。

## 5. 想定利用フロー

1. 外部抽出・手動編集で得たグラフに対し `normalizeDag(nodes, edges)` を適用して正規化 DAG を得る。
2. 既知辞書変更・目標切替時に `buildStudyPlan({ nodes, edges, targetNodeId, knownIds })` を呼び出し、UI 4 状態・深さ・最短予習順序を再計算する。

## 6. RefD 軽量スコアラーと wikitext リンク抽出（`src/domain/refd.ts`）

Wikipedia 記事間の前提向き（`A -> B` =「`A` が `B` の前提」）を軽量に推定する純粋ドメイン層モジュールです（`./schema` からの型参照のみ）。

### 6.1 wikitext リンク抽出（`extractWikiLinks`）

- **ノイズ除去**: HTML コメント（`<!-- ... -->`）・`<nowiki>`・`<ref>`・`<math>`・`<syntaxhighlight>`・`<source>`・`<code>`・`<pre>` を除外する。
- **リード部・終端セクション**: 最初のレベル 2 見出しより前を `L_lead` とし、関連項目・脚注・参考文献・外部リンク・出典・注釈（および英語相当の `See also` / `References` 等）以降を本文 `L` から除外する。不変条件として `L_lead ⊆ L` を保証する。
- **除外リンク**: 空・`#anchor` のみ・先頭コロン付き名前空間・MediaWiki 除外名前空間（`Category:` / `File:` / `Help:` 等、日本語別名含む）・言語間リンク（小文字 2〜3 文字コード + サブタグ / `simple:`）・自己リンクを除外する。
- **タイトル正規化（`normalizeWikiTitle`）**: `#section` 除去、連続空白・アンダースコアの単一 `_` 統一、先頭 ASCII 英小文字の大文字化を行う。

### 6.2 方向スコア算出（`scoreRefdPair` / `buildRefdEdges`）

- **スタブ対策定数**: `REFD_STUB_SMOOTHING = 10`
- **デフォルト重み（`REFD_WEIGHTS`）**: `leadLink: 0.45`, `bodyLink: 0.2`, `asymmetricCoverage: 0.35`, `tocOrder: 0.25`
- **最小採用確信度**: `REFD_MIN_WEIGHT = 0.15`
- **非対称包含率**:
  - `coverageAInB = |L(A) ∩ L(B)| / (|L(A)| + REFD_STUB_SMOOTHING)`
  - `coverageBInA = |L(A) ∩ L(B)| / (|L(B)| + REFD_STUB_SMOOTHING)`
  - `asymmetricCoverage = coverageAInB - coverageBInA`
- **直接リンク / 目次順ゲート**:
  - 直接リンク（`B` が `A` をリンク、または `A` が `B` をリンク）も任意の目次順ヒント（`tocOrderHint: -1 | 0 | 1`）も無いペアは `gatePassed: false`, `direction: null`, `weight: 0` とする。
- **クリップ位置修正**:
  - 個別項を早期クリップせず、未クリップのまま `rawDirectionScore = leadDiff * leadLink + bodyDiff * bodyLink + asymmetricCoverage * asymmetricCoverageWeight + tocOrderHint * tocOrder` を合算する。
  - `gatePassed` と符号（`±WEIGHT_EPSILON` 超）から向きを確定した後で、最終的に `directionScore` を `[-1, 1]`、`weight` を `[0, 1]` へクリップする。
- **根拠種別（`PrerequisiteEdge.evidence`）**: 直接リンクを含む場合は `"refd"`、目次順ヒントのみの場合は `"toc_order"` を付与する。

## 7. OpenAlex 抄録復元・シード概念抽出・引用論文グラフ（`src/domain/openalex.ts`）

OpenAlex Work 応答から抄録復元・シード概念抽出・引用論文 DAG を生成する純粋ドメイン層モジュールです（`./canonicalId`, `./dag`, `./schema` のみ参照）。非推奨の `concepts` および削除済みフィールドは使用しない。

### 7.1 抄録復元（`reconstructAbstract`）

- `abstract_inverted_index` の各 `(word, positions)` を `{ position, word }` ペアへ展開し、`position` 昇順 → `word` 昇順（UTF-16 コード単位）でソートして空白連結する。
- 最大位置サイズの密配列確保を避けることで、異常な巨大位置によるメモリ膨張を防ぐ。
- `null` / `undefined`・空文字・非整数/負数位置を安全に除外する。

### 7.2 シード概念抽出（`extractSeedConcepts`）

- **デフォルト定数**: `OPENALEX_DEFAULT_SEED_CONCEPT_LIMIT = 12`, `OPENALEX_DEFAULT_TOPIC_MIN_SCORE = 0.1`, `OPENALEX_DEFAULT_KEYWORD_MIN_SCORE = 0`
- **ソート規約**: OpenAlex 公式仕様上、Work の `keywords` はスコア順で並んでいないため、必ず `score` 降順（許容幅 `1e-12`）→ 名前昇順（UTF-16 コード単位）で決定論的にソートする。
- **マージ規約**: より粒度の細かい `keywords` を先に採用し、NFKC・小文字・連続空白正規化キーで重複排除した上で、`topics`（`primary_topic` 含む、`score >= topicMinScore`）を補完して `limit` 件まで返す。

### 7.3 引用論文グラフ構築（`buildCitationGraph`）

- **ID 正規化**: `normalizeOpenAlexWorkId` で `openalex:W<digits>` に正規化する。
- **前提向き規約**: 論文 A が論文 B を引用（`A.referencedWorkIds` に B を含む）する場合、B が A の前提であるため **`source: B -> target: A`（`evidence: "citation"`）** のエッジを生成する。
- **ノード選定・上限**: ルート論文（`isTarget: true`, `expanded: true`）を含め `OPENALEX_DEFAULT_MAX_CITATION_NODES = 20` 件を上限とし、候補論文（`expanded: false`）は「ルート直接引用 → `citedByCount` 降順 → ID 昇順（UTF-16）」で決定論的に選定する。
- **決定論的重み（`computeCitationEdgeWeight`）**:
  - `base = isDirectRootReference ? 0.55 : 0.35`
  - `citationBonus = min(0.25, log10(citedByCount + 1) / 20)`
  - `sharedRefBonus = min(0.2, sharedReferenceCount * 0.04)`
  - 最終 `weight` は `base + citationBonus + sharedRefBonus` を `[0, 1]` にクリップする。
- **DAG 正規化**: 自己引用・相互引用（閉路）・推移冗長エッジは `normalizeDag` で除去する。

## 8. 論文識別子・日英テキスト・書籍目次抽出器（`src/domain/identifier.ts`, `textExtractor.ts`, `tocExtractor.ts`）

PDF / テキスト / 目次 / Web URL から正規化シード概念リストおよび前提 DAG を構築する純粋ドメイン層モジュール群です（外部 I/O・UI 依存なし）。

### 8.1 DOI / arXiv ID 抽出・正規化（`src/domain/identifier.ts`）

- **PDF テキスト前処理（`normalizePdfTextForIdDetection`）**: `NFKC` 正規化、特殊空白・ダッシュ統一、ハイフン改行の結合、`10.xxxx / ...` や `arXiv :` の空白除去を行う。
- **DOI 抽出（`extractDoiFromText`）**: `https://doi.org/` URL 形式を優先し、末尾句読点・括弧・日本語文字を除去した上で `normalizeDoi` で検証・小文字正規化する。
- **arXiv ID 正規化（`normalizeArxivId` / `extractArxivIdFromText`）**:
  - URL（`arxiv.org/(abs|pdf|html|e-print)/`）・arXiv DOI（`10.48550/arXiv.<id>`）・`arXiv:` プレフィックス・旧形式（`archive(.SUB)?/YYMMNNN`、既知アーカイブ名・月 `01`〜`12` 検証）・新形式（`YYMM.NNNN(N)`、バージョン `v\d+` 除去）に対応。
  - 裸の新形式 ID は誤検知防止のため、入力単独または近傍に `arXiv` / `preprint` 文脈がある場合のみ採用する。

### 8.2 日英テキスト語句抽出（`src/domain/textExtractor.ts`）

- **形態素分割**: ブラウザ標準 `Intl.Segmenter("ja", { granularity: "word" })` の `isWordLike` セグメントを使用する（未対応環境のみ簡易正規表現へフォールバック）。
- **複合語結合と Script 判定**: 隣接する漢字/カタカナ語（最大 24 文字）およびハイフン連結英単語を結合し、URL・数値/記号のみ・ひらがなのみ・1 文字語・日英ストップワード辞書を除外する。
- **決定論的スコアリング**: `log1p(count) * 0.65 + earlyBonus * 0.25 + lengthBonus * 0.1`（最大値正規化、同点は出現数降順 → 初出位置昇順 → UTF-16 昇順）で上位 `TEXT_EXTRACTOR_DEFAULT_LIMIT`（16 件）を抽出し、`custom:` Canonical ID へ正規化する。
- **前提 DAG 構築（`buildArticleSeedDag`）**: `refdConcepts` が提供された場合は `buildRefdEdges` を優先し、未提供時は目標ノードへ向かうフォールバック結線（`evidence: "toc_order"`）へ `normalizeDag` を適用する。

### 8.3 書籍目次の章順序 Prior 付与と前提 DAG（`src/domain/tocExtractor.ts`）

- **パース規則（`parseBookToc`）**: Markdown 見出し・インデント・ドット区切り番号（`1.2.3`）・`第N章` / `Chapter N`・末尾ページ番号を解析・除去し、非概念セクション（まえがき・索引・参考文献・あとがき等）を除外して階層レベル・出現順序（`order`）・親 ID を保持する。
- **Prior 連携（`buildTocOrderIndex` / `buildTocPrerequisiteDag`）**: `src/domain/refd.ts` の `buildRefdEdges` が受理する `tocOrderIndex`（`Map<CanonicalId, number>`）を生成し、RefD 情報未提供の章・節間は同一階層の連続進行と親子階層で `evidence: "toc_order"` エッジを補完する。`bookTitle` / `targetId` 別指定時は出次数 0 の末尾ノードを目標ノードへ接続して孤立を防ぎ、`normalizeDag` で正規化する。
