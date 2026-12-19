---
description: Agent collaboration rules — PR conventions, design/status reporting format, script output
---

# Collaboration Rules

エージェントが Yu・他エージェントと協働するときの作業規約。GitOps 固有のルールは `gitops-workflow.md` を見る。

## Pull Request Rules

- **PR 作成後に独断でマージしない** — 別エージェントによるレビューがあるため、マージは必ずレビュー完了 + Yu の指示を待つ
- **本文の構成は `.github/pull_request_template.md` に従う**（見出しの意味と必須条件はテンプレート内のコメントが SoT）
- **日本語で書く** — タイトルは Conventional Commits、本文は日本語

### 作成・更新・レビュー

- 着手時にテンプレートを読み、検証結果と、主目的から理由を読み取れない修正の背景を作業中に残す。
- 提出前に `git diff --stat origin/<base>...HEAD` と実際の差分を見比べる。積み上げた PR は直前の親ブランチを基準にする。関連するファイルは理由ごとにまとめ、該当差分・検査・CI へリンクする。
- 本文は目安 2,000 字、上限 4,000 字。詳細設計はリポジトリ内の文書へリンクする。テンプレートのコメント、記入例、不要な節は削る。
- CLI では `mkdir -p temp` を実行し、完成した本文を `temp/pr.md` に保存し、`gh pr create --title "<title>" --body-file temp/pr.md` で渡す。API でも同じ本文を渡す。コミットの自動要約だけで提出しない。
- アプリの出荷に実装変更も含む場合は `PR_BODY_FILE="$PWD/temp/pr.md" scripts/deploy-app.sh <app>` で変更理由と検証結果を渡す。タグ更新だけならスクリプトの短い本文を使える。
- 作成・更新後に `gh pr view <number> --json body --jq .body` または API で本文を読み戻す。追コミットで変更範囲や検証結果が変わったら本文にも反映する。レビュー時は理由の抜けと、実測・未確認の混同を確認する。

### UI の変更を共有する

- 表示や操作を変更したら、変更後のアプリで対象の画面を開き、PR テンプレートの「画面の変更」に沿って実画面を共有する。表示や操作に影響しない内部変更では省略する。
- 既存のブラウザテストや手元の実行環境を活用する。公開前に画像や録画の全体を確認し、個人情報、認証情報、非公開の接続先が映っていないことを確かめる。
- 提出後は本文を読み戻し、画像やリンクをレビューする人が開けることを確認する。公開 PR には手元や組織内だけで開ける URL を載せない。画面を再修正したら、掲載内容と最新の動作を照合する。

### Mermaid の描画確認

- コードフェンスを本文全体で一括置換しない。図中の `before ~~~ after` は位置を整える不可視の接続なので、そのまま残す。
- 図がある場合は提出直前に `scripts/check-pr-mermaid.py temp/pr.md` を実行する。作成・更新後は `scripts/check-pr-mermaid.py temp/pr.md --pr <番号>` で GitHub の本文を照合し、読み戻した図を再描画する。出力件数が予定した図の数と一致し、全図がライト・ダーク両方で成功するまで完了としない。`deploy-app.sh` は本文指定時に両方を実行する。
- 必要なものは Python の `requirements-lint.txt` と Mermaid CLI。`mmdc` が PATH にない場合は `npx` が指定版を取得する。検査はローカルでの SVG 生成まで。GitHub 画面での表示確認とは区別する。

### テンプレートの図の例

全体構成は変更前後を同じ粒度で描く。例のラベルは実際の名称に置き換える。

```mermaid
flowchart LR
  subgraph before["Before"]
    direction TB
    U1[管理者] -->|登録| S1[管理元]
    U1 -->|再入力| D1[(利用先)]
    D1 --> C1[既存機能]
  end
  subgraph after["After"]
    direction TB
    U2[管理者] -->|登録| S2[管理元]
    S2 -->|① 取得| B[② 変換]
    B --> D2[(利用先)]
    D2 --> C2[③ 既存機能]
  end
  before ~~~ after
```

ユースケースは利用者の操作から結果までを追い、図の番号を実装へのリンクと揃える。

```mermaid
flowchart TD
  T[起点となる操作] --> A[① 取得]
  A --> B{② 反映条件を満たすか}
  B -->|はい| Y[保存]
  B -->|いいえ| N[対象外]
  Y --> C[③ 既存機能で利用]
  N --> E[利用者に見える結果]
```

### 影響範囲の確認

次の変更は、影響の有無を概要か検証結果に含める。通常の GitOps の切り戻し手順は省く。Git だけで復旧できない場合は、必要な復旧条件と手順へのリンクを残す。

| 触るもの | 典型的な壊れ方 |
|---|---|
| Argo CD の Application / ApplicationSet | rename = 旧 prune + 新 create。destination namespace ごと消える。ApplicationSet の同名 takeover は ownerRef 経由で子ごと cascade prune |
| namespace / PVC / StorageClass / PV | reclaim policy 次第で物理データが消え、復元手段が無くなる。`Prune=false` は**リソース個別**に付ける必要がある |
| Gateway / HTTPRoute / AuthorizationPolicy / RequestAuthentication | host の追加漏れが**無認証の素通し**になる。逆に消し忘れると到達不能になる |
| Keycloak / Vault / Sealed Secrets | 信頼の根。鍵や移行前の DB を Git から復元できない場合がある |

無害なら「prune されるリソースなし」の 1 行でよい。**書かないことと、無害であることは違う。**

## Design & Status Reporting Rule

開発者に設計や状況（アーキテクチャ案、移行計画、調査結果、進捗サマリ等）を伝えるときは、テキストだけで済ませず **HTML ページを作成して図示を交えてわかりやすく可視化し、ブラウザで開く** ところまで行う。

- 配置: `temp/` 配下（例: `temp/design-<topic>.html`、git-ignored）
- 図示: 構成図・データフロー・シーケンス・before/after 比較などを SVG / Mermaid 等で描く。diff やテキストを貼るだけにしない
- 作成後に `open temp/<file>.html` でブラウザ表示まで実行する（macOS 前提。headless / scheduled セッション等でブラウザが開けない場合はファイルパスの提示のみでよい）

## Multi-Agent Setup（Codex 等の他エージェント）

- `AGENTS.md` は Git で管理する `CLAUDE.md` への symlink。共通の指示は `CLAUDE.md` を編集する。
- レビュー観点の優先度基準は `CLAUDE.md` の `## Review Guidelines` に定義（`codex exec review` が自動適用）

## Script Output Rule

When presenting shell commands for the user to run, write them to a script file in `temp/` directory (e.g., `temp/fix-xyz.sh`) instead of inline text, and make it executable (`chmod +x`) so the user can run it directly (`./temp/fix-xyz.sh`). This prevents line-break corruption in the terminal.

- **スクリプトを渡すときは概要を必ず説明する**: 何をするか・どこを変更するか・前提条件（要ログイン、要 docker 等）・失敗した場合に何が起きるかを、実行を促す前にチャットで要約する。スクリプト冒頭コメントにも同じ概要を書く
