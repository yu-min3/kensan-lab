# プロジェクト記録と AI 要約の廃止

プロジェクトの AI 要約の定期生成を廃止する。停止していた `kensan-project-watch` CronJob、旧サービスの CA と SealedSecret を配備対象から外す。CronJob が所有する過去の Job とその Pod、SealedSecret が生成した Secret も削除対象になる。Git から定義を戻しても実行履歴は復元できない。

## 維持する機能

- ホームの「プロジェクトの記録」と `/api/v1/watch` は引き続き各プロジェクトの README から記録を読む。画面の再取得で推論は起動しない。
- 直近7日のログ件数、元の記録、次の予定、関心フィード、公開記事・開発指標の収集は維持する。`watch-metrics` と `feed` は独立した処理である。
- Kensan 本体、共有 PVC、同期設定には変更を加えない。

## 画面と保存データ

現行版には要約表示と CLI が残る。旧要約や「AI更新の確認が必要」が表示されても、新しい要約は生成されない。再生成や失敗状態のリセットは行わず、元の README を参照する。表示と生成コードは別のアプリリリースで撤去する。

既存の `feeds/project-watch/`、`feeds/state/project-watch.json`、`feeds/state/project-watch.lock` は保持する。Kubernetes の Job 履歴とは別に共有領域に保存されており、Git から復元できないため削除しない。

## 反映の確認

1. 同期前に対象 CronJob が停止中で稼働 Job がないことを確認し、所有者 UID で過去の Job を特定する。共有 PVC と本体 Pod の UID を控える。
2. 同期後に対象 CronJob、配下の Job、旧 CA、SealedSecret と生成 Secret が消えたことを確認する。
3. 共有 PVC の UID と PV、本体 Pod の UID、記録 API の応答を確認する。ほかの CronJob には触れない。

配備だけを戻す場合は、Git で停止状態の定義と旧認証設定を復元する。停止は解除しない。
