# レシピ取り込みと AI の境界

通常の取り込みは先に URL の構造化データや本文を解析する。検証に通る下書きはそのまま返す。
AI 接続があり、本文が空でなく、抽出結果が不十分なときは自動で AI に依頼する。
利用者が整形を選んだときも、抽出本文と下書きを送る。画像・取得元の生 HTML は送らない。

## Gateway 経由の推論

`KONRO_AI_BACKEND=responses` で有効にする。旧接続と併用できない。
アプリは投影された短期トークンを毎回読み、agentgateway の `POST /v1/responses` に
JSON Schema と入力を送る。OpenAI の鍵は Gateway に置き、store=false を指定する。
推論は従量課金。入力の JSON は最大 192 KiB、出力は最大 4096 トークン、制限時間は 90 秒。

| 保存状態 | 次の動作 |
| --- | --- |
| queued | 下書き・献立ファイルに記録済み。起動時に再開する |
| running | 送信前に保存。再起動時は結果不明として停止する |
| cancelled | 通信を中断。遅れて返った結果は採用しない |
| failed | 自動再送しない。利用者の再試行で新しい試行 ID を発行する |

下書きと献立を合わせて同時実行は1件。HTTP 待機中はファイルのロックを解放する。
結果の反映には ID、revision、実行状態の一致が必要。GET は状態を読むだけ。
接続先の切り替え前に旧ジョブを完了または中止する。旧 ID を別の接続先へ再送しない。切替後に旧経路の下書きが未完了のまま残っている場合は、手入力として開く。起動や閲覧だけでは保存内容を変えない。編集・保存はそのままでき、再度 AI に依頼した場合だけ新しい試行を作る。旧サービス側の処理は取り消さない。
切り戻し時にも実行中の依頼を先に解消する。

## 保存と互換性

- `data/.imports/<random-id>.json`: 原文、取得URL、抽出本文、編集内容、revision、job ID、送信key。公開ルートでは配信しない。
- `data/imported/<random-id>.md`: 確認済みレシピ。不変IDで作成し、一覧と既存調理セッションへ返す。
- 既存ZIPインポータはルート直下へ書くため、Web／本文のレシピと衝突しない。
- 旧 runtime での曖昧な送信は保存済みkeyで再確認する。同じ下書きの保存は冪等。
- 下書きは明示保存とAI送信前に永続化する。編集中の入力をキー操作ごとには保存しない。
- ブラウザには直近の下書きIDだけを保存する。下書き一覧・削除・同じURLの統合は後続。

Konroは既存構成どおり単一writer／単一ユーザーを想定する。Markdownの直接編集や
複数Konroプロセスから同時編集した場合までrevisionで同期しない。

## 旧 runtime の接続設定

未設定ならAIボタンを出さず、URL抽出・手入力・保存を使える。

| 環境変数 | 用途 |
|---|---|
| `KONRO_AGENT_URL` | agentdのorigin。HTTPS、または開発用のliteral loopback HTTP |
| `KONRO_AGENT_TOKEN_FILE` | 開発用Bearer tokenの0600ファイル。runtimeをloopbackモードで起動する |
| `KONRO_AGENT_CA_FILE` | runtime専用CAのPEMファイル。system CAへ追加してTLS検証する |
| `KONRO_AGENT_TOKEN_URL` | 本番のKeycloak token endpoint（HTTPS） |
| `KONRO_AGENT_CLIENT_ID` | service-only confidential client ID |
| `KONRO_AGENT_CLIENT_SECRET_FILE` | client secretの0600ファイル、またはPodの専用fsGroupでのみ読める0440 projected file |

旧構成の本番は開発token変数を設定せず、Keycloakのclient credentialsを使う。
audience mapperとruntimeのclient allowlistを対応させる。Konroへ渡すのはサービスの
資格だけで、Claude／Codexの資格を渡さない。Secret供給と本番配備は別作業。
runtime側の起動・課金確認の条件は、そのリポジトリの`runtime/README.md`を参照する。

## HTTP API

| 操作 | エンドポイント |
|---|---|
| URLまたは本文から下書き作成 | `POST /api/v1/import/drafts` (`url`または`text`) |
| 取得・runtime状態確認 | `GET /api/v1/import/drafts/{id}` |
| 編集を保持 | `PATCH /api/v1/import/drafts/{id}` (`revision`, `content`) |
| AI抽出・整形 | `POST .../{id}/normalize` (`revision`, `mode`: 既定は`steps`。旧clientの`faithful`も受理) |
| 取消・枠再確認 | `POST .../{id}/cancel` / `retry` (`revision`) |
| AI結果の受け取りを終了し手入力へ | `POST .../{id}/manual` (`revision`) |
| 確認済みレシピを保存 | `POST .../{id}/save` (`revision`) |

`manual`はruntimeへ到達できないときもローカルで編集を解除する。接続先の実行が
続く場合があるが、後からその出力が編集内容を上書きすることはない。実行自体を
止めたい場合は`cancel`を使う。runtimeの実行上限は5分。

## 取得・検証の範囲

URLは標準portのHTTP/HTTPSのみ。全DNS応答を検査し、private／loopback／link-local／
metadata向けアドレス等を拒否する。検査したIPへ直接接続してDNS再解決を避ける。
redirectも毎回検査する。proxyを使わず、15秒・展開後5MiBまで。ブラウザのJSは実行せず、
ログイン・画像ダウンロード・取得拒否の回避もしない。取得できない場合は本文入力を使う。

JSON-LDのRecipe、@graph、配列、HowToSection／HowToStepを扱う。複数Recipeは最初を
下書きにして警告する。microdata、サイト固有HTML、動画、PDFは専用対応していない。
AIでは「表記を整える」「操作ごとに手順を分ける」を選べる。

runtimeは汎用JSON schemaを検証し、Konroはさらに必須フィールド、型、件数、改行、
長さを検証する。原文または既存下書きにない数字を含む結果は採用しない。
この検査は数値tokenの追加検出であり、単位変更・数値の取り違え・省略・意味の正確さを
保証しない。画面で分量・時間・温度・手順を確認して保存する。
材料の品名／数量／単位の完全構造化や、既存レシピ全件のv2移行は含めない。

## 検証

backendは`go test -race ./...`と`go vet ./...`、frontendは`npm run build`。
ブラウザ検証は実際のKonroと独立したruntimeのHTTP/state実装を使い、モデル推論だけを
runtimeの汎用テストfixtureへ差し替える。購読資格や従量APIは使わない。

1. runtime repoで`go test -c -o <absolute-path>/runtime.test ./runtime`。
2. Konro backendで`go build -o <absolute-path>/konro ./cmd/konro`。
3. frontendで`npm ci && npm run build`。
4. `AGENT_RUNTIME_TEST_BINARY`と`KONRO_TEST_BINARY`へそれぞれの絶対pathを設定し、frontendで`npm run test:e2e`。

既存Chromeでheadless実行するなら`CHROME_BINARY`へbinaryの絶対pathを指定する。
未指定ならPlaywright管理のChromiumを使う。結果・ログ・画像は`apps/konro/temp/`。
8シナリオで確認保存→調理、再読込、枠待ち、数値改変、schema違反、取消、runtime再起動、
接続断からの手編集を確認する。実subscription推論と実Keycloakへの接続は別途確認が必要。


## 取り込み操作（2026-10-17更新）

URLのscheme省略時はHTTPSを補完する。HTTPの入力も接続前にHTTPSに変換し、明示されたHTTPの80番は外す。検索と取り込みはHTTPSの443番に限定し、HTTPへの転送は拒否する。従来のSSRF検査も行う。HTTPS非対応のサイトは本文を貼り付けて取り込める。
UIでの整形方法は「原文の材料・数値・順序を守り、操作ごとに手順を分ける」に統一した。
送信・順番待ち・処理中・待機・失敗・完了を見出しと状態記号で区別する。失敗は自動再試行せず、明示的な再試行か手入力を選ぶ。
通信断は失敗と断定せず「状態を確認できません」と表示する。再接続時には自動で状態確認を再開する。

## 抽出方式の自動選択（2026-10-18）

POST draftsはimporter.Importでまず既存のサイト抽出・JSON-LDを読む。Validateが通ればそのまま返す。不足し、利用できる原文と接続先があれば汎用textジョブを一度開始する。方式の選択ボタンは表示しない。取得自体が拒否され原文がない場合は本文貼り付けを案内する。

ジョブ開始前に下書きとPending・JobKeyを永続化し、応答が失われてもIDを返して同じキーで状態確認する。成功後も不足があれば明示し、無限に再推論しない。失敗・枠待ち・接続不明はそれぞれ表示し、再試行／再開／手入力へ進める。手入力への切替後は遅れた結果で上書きしない。保存前の確認は引き続き必要。
