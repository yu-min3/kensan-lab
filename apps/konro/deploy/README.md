# Konro の切り替え確認

1. 先に HTTPS 版で URL 取り込みを試す。本文入力と手動保存も確認する。
2. Gateway 側の認可、対応イメージが揃ってから切り替える。作業中は新規の取り込み・献立依頼を止める。
3. 旧サービスと保存済みの下書き・献立に進行中の依頼がないことを確認する。未送信・待機・実行中を残したまま切り替えない。新版は旧提案を進行中に数えないが、旧ジョブ自体は取り消さない。旧アプリの状態照会は再送し得るため、棚卸し目的の一括 GET は避ける。
4. 同期計画で既存 Namespace と konro-data が削除・再作成されないことを確認する。Server-Side Apply の server dry-run で Deployment の env、volumes、volumeMounts を描画結果と照合する。環境変数は TZ と KONRO_AI_BACKEND=responses、ボリュームは data と identity、マウントは /data と /identity のみ。KONRO_AGENT_*、agent-ca、agent-credentials が残れば中止する。
5. 現行の RollingUpdate（maxSurge=0、maxUnavailable=1）を維持する。一時停止があり、旧 Pod の終了処理と新 Pod の起動が重なり得る。依頼を止めたまま引き継ぎを確認する。
6. 同期後は PVC の UID、PV、既存レシピ、認証、URL 取得を確認する。テスト用の文章からの下書きと献立提案で、取消と再試行も確認する。AI には [送信範囲と費用](../docs/agent-import.md) が適用される。

## 切り戻し

新規依頼を止め、処理中の依頼がなくなってから、同じ responses 経路に対応した検証済みのイメージへ Git で戻す。PVC は変更しない。

旧サービス用の CA と SealedSecret は配備対象から外した。旧サービスを使う版へ戻す場合は、先にサービス・認証・通信許可を確認し、Git 履歴から旧定義と Application の参照を復元する。イメージだけを旧版に戻さない。新しい試行 ID は旧版で扱えず、旧下書きの状態照会が再送につながる場合がある。
