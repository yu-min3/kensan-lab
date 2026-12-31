# 常設表示とプロジェクトのAI更新

`/watch` は今日の意図・最新プロジェクトログ・未確認フィードを表示する。通常ホームの地図・羅針盤と `/daily` は維持する。日記全文は常設表示・AI入力へ含めない。表示の再取得（60秒）はAIを起動しない。

## 配備状態

定期実行は停止中。旧接続の環境変数、CA、認証鍵は配備しない。手動で Job を作成しても `--dry-run` で入力の件数とハッシュだけを出力し、共有領域は読み取り専用でマウントする。既存の要約、未完了状態、過去の Job は維持する。

## 実行と入力

同じimageの `/usr/local/bin/project-watch` を短命バッチとして実行する。`KENSAN_DATA_DIR` は必須。`--dry-run` は入力hashと資料件数だけを出し、runtime呼出し・状態書込みをしない。

- `projects/<name>/README.md` のactiveプロジェクトから現在地、マイルストーン、日付付きログの最新3件を収集する。未コミット変更も検知する。daily・任意リンク・inner repoは読まない。
- 最新の `feeds/YYYY/MM/DD.md` を文脈として含める。URLやメールの収集は現行Feed取り込みを継続する。
- 内容のhashが前回成功入力と同じなら推論を省く。日次最大8件（JST）。同じ内容の再生成は通常実行ではしない。
- 初回は現存記録の要約を作るため、その内容を「前回から進んだ」と解釈しない。画面では参照記録の日付とAI生成日時を分ける。
- 資料は1README最大1MiB、抽出後1プロジェクト16KB、Feed32KB、全資料のJSON120KB。超過を隠して切り捨てずAI処理のエラーを出す。常設APIでは元ログと前回要約を保持し、入力上限の警告を表示する。

## 保存契約

| パス | 所有者・内容 |
|---|---|
| `feeds/project-watch/latest.json` | project-watchだけが書く、version 1の検証済み派生要約。生成日時、入力hash、items、根拠snapshotを含む |
| `feeds/state/project-watch.json` | 最終確認、成功、日次利用数、基準snapshot、未完了jobの固定入力・key・ID |
| `feeds/state/project-watch.lock` | OSのflockによる排他。プロセス終了で解放される。ファイルがあるだけではロック中を意味しない |

JSON成果物はアプリ表示用で、人間のREADME・目標・日記・todoは変更しない。既存Drive import、日次レビュー、確認済みフィードのファイルはそれぞれの所有者を維持する。状態には最新基準snapshotと未完了1件だけを保持し、成功で未完了snapshotを破棄する。失敗snapshotは明示的な再生成まで保持する。履歴全件を蓄積しない。

原子的renameで保存する。成果物公開後にstate更新が止まっても、次回同jobの結果を再取得して復旧する。途中の新しい人間の記録を再送入力へ混ぜない。prompt・schema・JSON入力も状態へ固定保存し、CLI再起動後も同じpayloadを送る。

## 旧実装の接続契約（未配備）

Konroと同じバージョン付きHTTP契約を小さな専用clientで使う。Konroの内部packageやprovider資格には依存しない。

- `KENSAN_AGENT_URL`: TLS runtime URL
- `KENSAN_AGENT_TOKEN_URL`: HTTPS Keycloak token endpoint
- `KENSAN_AGENT_CLIENT_ID`: 専用client `kensan-agent-runtime`
- `KENSAN_AGENT_CLIENT_SECRET_FILE`: 専用サービス資格ファイル（owner-only、または実行groupのみread）
- `KENSAN_AGENT_CA_FILE`: runtimeの信頼CA

ローカル模擬runtimeだけはloopback HTTPと`KENSAN_AGENT_TOKEN_FILE`を利用できる。外部平文HTTP・redirectは許可しない。

送信前にkeyを保存する。同key・同payloadの再送は同じjobとなる。通信断は状態を保持し10分まで同じjobを確認する。waitingは自動retryしない。24時間を超えるjobも同じkey/IDで結果を確認する。未完了なら待機としてCLIを終え、新しい依頼は作らない。failed/cancelledを自動再試行しない。

`--reset-failed` は、runtime上で元jobが終端（failed/cancelled/succeeded）と確認できた場合だけ新しいkeyで再生成を準備する。応答喪失でID不明の依頼を捨てることはできない。元の同keyで受付結果を回収する。日次上限は再生成も含む。

### 状態表示と復旧

最終確認は、新しい差分の確認だけでなく既存jobの照会時にも更新する。AI生成日時は成果物を保存した時刻のまま分けて表示する。待機理由は既知のcode（`auth_required` / `billing_blocked` / `quota_wait`）のみ保存し、未知のprovider応答をそのまま画面へ渡さない。`billing_blocked`は認証資格取得失敗も含むため、課金残高不足とは表示しない。

画面はJST08〜22時2時間毎の次回確認予定を表示する。予定時刻から15分以上確認が進まなければ遅延として示す。夜間は翌朝8時までを正常な間隔として扱い、差分なしで古いAI生成日時が続くことだけでは異常にしない。スケジュール変更時はCronJobと`frontend/src/lib/watchStatus.ts`の表示契約を同時に更新する。

waitingは通常のCLI終了なので、Kubernetes JobのCompleteだけではAI生成の成功を判断できない。認証・利用条件を復旧した後、同じclientの権限でruntimeの`POST /v1/jobs/{id}/retry`が必要。`--reset-failed`はwaitingを対象にしない。画面再取得やCronJobの再実行も、waiting jobのretryは行わない。

再開するjobは保存済みの固定入力を処理する。その結果の取込み後、次の差分確認で最新入力の要約を生成する。利用者の認証情報はkensanにコピーせず、実行基盤の専用手順で復旧する。

出力はJSON schemaだけでなく、文字数・既知の出典ID・プロジェクトとの対応も検証する。未知の出典・任意HTMLを採用しない。意味の正しさを完全に保証するものではないため、元の根拠へ進むリンクを残す。失敗しても前回成功要約と現在の元ログを表示できる。

## 再開の条件

1. 送信先と資料の範囲を決め、保存済みの失敗状態を旧サービスの実行記録と照合する。`--reset-failed` はそのまま新しい送信へ進み得るため、状態確認には使わない。
2. 対応するイメージ、認証、通信許可を用意する。合成データで排他、保存、再起動時の重複防止を確認してから、書き込みと推論を戻す。
3. 許可された単発実行で結果と根拠を確認し、最後に Git で停止を解除する。定刻後10分以内に解除すると直近分が起動する可能性がある。

以前の定義は Git 履歴から確認できる。旧サービスは停止中のため、定義を戻すだけでは再開できない。
