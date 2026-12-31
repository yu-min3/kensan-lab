# Canary の保存領域

`app-canary` は Namespace と既存 PVC の保持専用。どちらも通常の prune と Application 削除時の連鎖削除から保護する。アプリのソースと CI は残す。

## 移行時の確認

1. マージ前に Deployment が0台であり、PVC が Bound であることを確認して UID と PV 名を控える。Argo CD の管理対象が Namespace、PVC、Deployment、Service、ServiceAccount、ExternalSecret の6件であることを確認する。
2. 親の同期後、`app-canary` が保持対象の2件だけを描画し、残り4件が prune されることを確認する。生成された pull Secret の削除と PVC の UID・PV 名の一致を確認する。
3. 旧 `app-canary-observer` は親の自動削除対象外。親から定義が消えた後、子が閲覧用 ServiceAccount 1件、Role 2件、RoleBinding 2件だけであることを確認する。別リソースがあれば中断する。Argo CD で **observer のみ** を連鎖削除する。旧パス消失で比較できない場合は移行前の Git 版で対象を照合する。
4. 両 Namespace で observer 権限が残っていないことを確認する。保存用 Application と Namespace は削除しない。

切り戻す場合は Git で変更を戻し、親、子の順に同期する。旧 Deployment は0台から再開する。PVC は作り直さない。
