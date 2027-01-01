# kensan

ファイルベースのナレッジ & ゴール管理アプリ（統合版）。Markdown ファイルを Single Source of Truth として、Go 単一サービス + React UI（Whetstone design system）で操作する。

旧 kensan（削除済み、tag `kensan-legacy-final` にアーカイブ — ADR-017）と kensan-app-v2 のいいとこ取り統合。計画: kensan-workspace `projects/kensan-workspace/unification-plan.md`

## ホームで予定を組む

- 週の山は手帳とプロジェクトの予定数、点は完了数。日を選ぶとその日の手帳に切り替わる。「週の予定」で7日分の一覧を開く。一行日記の保存先は今日のまま。
- 「やりたいこと」は予定日未定・予定日を過ぎた未完了作業を期限順に表示する。検索と目的別では予定済みも対象。新規作業は選択したプロジェクトの「タスク」に保存する。
- 「今日に入れる」、日付へのドラッグ、カレンダーで作業日を決める。プロジェクトの行に `@day(YYYY-MM-DD)` が付き、日記へのコピーは作らない。予定日を外すと `@today` と todo.md の Now は今日に戻る。締切 `@due` は独立して設定できる。完了済みの作業は完了日を優先する。
- 「目的別」はプロジェクトの目標と節目を表示する。「地図」は年または月で節目を並べる。横位置は期日、塗りは関連作業の完了率。節目自体が完了した場合は100%。関連付けは `@for` と `@id`、または同じプロジェクト内の `@ms` を使う。

## スマホから一行日記を書く

日記画面の「スマホ用の一行日記を開く」から `/daily/write` を開き、ブラウザの「ホーム画面に追加」を選ぶ。追加後、最初はオンラインで起動する。長文は「全文を書く」から通常の編集画面へ移動する。入力中の一行は転記されない。

- 外出時にも接続できる HTTPS のホストから追加する。入力画面だけをキャッシュする。下書きはそのブラウザ・オリジンの localStorage に平文で1件残るため、個人端末で使う。
- 「日記に残す」で直接送信し、成功時に入力欄を空にする。失敗時は本文を残し、保存操作済みの一行だけを通信復帰時や再表示時に再送する。ログインが必要な場合はリンク先で認証して戻る。編集すると自動再送を解除する。
- 改行は空白に変換する。日付と時刻は書き始めの日本時間を使い、日付が変わった下書きは保存時に今日の時刻も選べる。
- `POST /api/v1/daily/line` に任意の `recordedAt`（RFC 3339）を指定すると、その記録日の「日記」節に同じ分・同じ本文がある場合は重ねて追記しない。日付の指定がある場合は日本時間の日付と一致させる。省略時は従来の保存時刻で追記する。

## 設計原則

- **インデックスを持たない**: リクエスト毎に WalkDir + stat、パース結果は mtime/size キーでメモ化。正しさは常に stat に立脚し、キャッシュは速度だけを担う（fsnotify・再スキャンループ・起動時リビルドなし）
- **寛容なパース**: frontmatter が壊れていてもエラーにせず「未分類」として返す
- **conventions.md が契約**: Claude Code / VSCode / app が同じ規約で同じファイルを触る

## 構成

```
backend/   Go 単一サービス（REST API + ビルド済み SPA 配信 + kensan CLI）
frontend/  React SPA（design system は packages/design-tokens の Whetstone tokens）
Dockerfile 単一 image（frontend を build → dist を Go バイナリに同梱）
```

本番は **単一コンテナ image**。`frontend/dist` をビルドして `/srv/dist` に置き、Go の静的配信（`KENSAN_STATIC_DIR`）が `/api/*`・`/healthz` 以外を SPA fallback で返す（`backend/internal/api/static.go`）。ローカル開発時のみ Vite dev server（`localhost:5173`）を別に立て、API は CORS 許可で受ける。

## 開発

```bash
cd backend
go run ./cmd/kensan          # serve がデフォルト。KENSAN_DATA_DIR=~/kensan-workspace
go test ./...
```

環境変数:

| 変数 | 既定値 | 説明 |
|------|--------|------|
| `KENSAN_DATA_DIR` | `~/kensan-workspace` | workspace のパス |
| `KENSAN_ADDR` | `:8080` | リッスンアドレス |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | （未設定 = 無効） | 設定すると OTLP trace export が有効化 |

### お試し（サンプル workspace）

`KENSAN_DATA_DIR` の既定 `~/kensan-workspace` は作者の個人 workspace。手元で動きを見るだけなら、リポジトリ同梱の **架空のデモ workspace**（[`demo-workspace/`](./demo-workspace/)）を指す:

```bash
cd frontend && npm install && npm run build   # SPA を frontend/dist へ（初回のみ）
cd ../backend
KENSAN_DATA_DIR=../demo-workspace \
KENSAN_STATIC_DIR=../frontend/dist \
KENSAN_ADDR=:8899 \
go run ./cmd/kensan
# → http://localhost:8899/
```

デモデータは全てフィクション（実在の予定・個人情報なし）。[`docs/showcase.md`](../../docs/showcase.md) のダッシュボードのスクショはこの workspace から撮っている。

## API

ルート定義は `backend/internal/api/server.go`（`Handler()`）が単一の真実。

| Method | Path | 説明 |
|--------|------|------|
| GET | `/api/v1/files?type=&tag=&status=&q=` | ドキュメント一覧（frontmatter フィルタ） |
| POST | `/api/v1/files` | ファイル新規作成 |
| GET | `/api/v1/files/{path...}` | ファイル詳細（メタ + 本文） |
| PUT | `/api/v1/files/{path...}` | ファイル更新 |
| DELETE | `/api/v1/files/{path...}` | ファイル削除 |
| GET | `/api/v1/daily?date=YYYY-MM-DD` / `?limit=N` | daily 取得 / 直近一覧 |
| GET | `/api/v1/tasks` | タスクと節目の取得。バンド外の完了作業は completed に含む |
| POST | `/api/v1/tasks/day` | file, line, text で未完了行を照合し day と任意の due を一括更新。空文字で解除 |
| POST | `/api/v1/tasks/move` | タスク行をファイル間で移動（旧クライアント互換） |
| PATCH | `/api/v1/tasks` | タスクのチェック状態変更 |
| GET | `/api/v1/tags` | タグ集計 |
| GET | `/api/v1/reviews` | レビュー成果物一覧（weekly/daily/monthly の HTML） |
| GET | `/api/v1/reviews/{path...}` | レビュー HTML の配信 |
| GET | `/api/v1/feeds` | 保存済みPersonal Daily Briefingの一覧 |
| GET | `/api/v1/feeds/latest` | 最新Briefing本文とimport状態 |
| GET | `/api/v1/feeds/acknowledgements` | 確認済みInbox項目 |
| PUT | `/api/v1/feeds/acknowledgements` | Inbox項目の確認済み状態を更新 |
| GET | `/api/v1/stats` | 統計（type 別件数・タスク数・今月の daily 数） |
| GET | `/api/v1/search?q=&type=` | 全文検索 |
| GET | `/healthz` | ヘルスチェック |

## 運用アーキテクチャ

デプロイ定義は `apps/kensan/deploy/`（`charts/web-app` chart）。`app-kensan` 専用 namespace で動く。

- **ダッシュボード** — 地図で目指す姿と実績の位置を見渡し、元のプロジェクトカードで活動と次の節目を把握する。技術レーダー・年報と、日記の閲覧・編集・追記を同じホームで使う。
- **使う機能に集中する** — 独立した「今日」「タスク」「プロジェクト管理」のUIは廃止。旧URLはホームまたは元の概要カードへ案内する。管理操作を折りたたみとして残さない。既存Markdownと互換APIは保持する。
- **その他の画面** — メモ、フィード、人生でやりたいこと、レビューを使える。レビューは `reviews/` のHTMLをそのまま表示する。
- **ノート閲覧** — ローカルの [markport](https://github.com/yomon8/markport) を使う。旧 `/notes` `/view` はmarkportへの案内を返す。
- **workspace volume** — Markdown の実体は Longhorn 上の `kensan-workspace` PVC（Retain）。app pod に `/data`（`KENSAN_DATA_DIR`）でマウント。
- **Syncthing 同期** — Mac のローカル workspace ⇄ クラスタ volume を Syncthing で双方向同期する（`resources/syncthing.yaml`）。
  - **LAN-only** — 同期ポート 22000 を Cilium L2 の **VIP 192.168.0.245** で LAN に出し、Mac が direct 接続。global discovery / relay / NAT traversal は無効。
  - **config-guard initContainer** — Syncthing の default では global discovery/relay/NAT が有効なため、pod 起動のたびに `config.xml` を書き換えて LAN-only 不変条件を Git 側から強制する（config PVC が空でも drift しても効く）。
  - GUI（8384）は非公開。device 鍵を持つ config PVC は `Prune=false`。git 操作は Mac のみ（cluster 側は読むだけ）。
