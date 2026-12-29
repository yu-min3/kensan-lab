# LLMOps の配備

変更はこのリポジトリの PR から行い、
[platform-root の配下](../argocd/applications/)で同期する。
同じリソースに対するラボ用スクリプトの再適用や Helm の upgrade / uninstall は行わない。

| 何を変更するか | Git の変更先 | Argo CD |
|---|---|---|
| Playground とアプリ側の通信許可 | [アプリの配備定義](../../apps/ai/deploy/) | [app-ai](../argocd/applications/apps/app-ai/app.yaml) |
| ルーター、Agno、Codex、MCP、RustFS | [agentgateway](agentgateway/) の各サービス名の YAML | llmops-gateway |
| OTLP の運用・保存・評価 | [Collector 設定](agentgateway/collector-config.yaml) と [Deployment](agentgateway/trace-archive.yaml) | llmops-gateway |
| Web・Worker・PostgreSQL・Redis | [values](langfuse/values.yaml) と [公式チャートの版](../argocd/applications/llmops/langfuse/app.yaml) | lf |
| ClickHouse | [StatefulSet と Service](langfuse/resources/clickhouse.yaml) | lf |
| 通信許可 | [network-policy](../network/network-policy/) の ai-gateway-lab、langfuse-lab | network-policy |

## ブラウザからの利用

- [Playground](../../apps/ai/deploy/values.yaml) は [app-base](../../charts/app-base/README.md) を使うアプリ。Gateway が人を認証し、[アプリ](../../apps/ai/) は専用の ServiceAccount で推論を依頼する。
- [Langfuse](langfuse/resources/langfuse-route.yaml) は専用の Keycloak クライアントでログインする。アクセスは Langfuse の組織とプロジェクトで管理する。[認証方式の選び方](../../docs/auth/gateway-oidc.md) を参照。

### Langfuse の初回利用と復旧

1. [専用クライアント](../../bootstrap/keycloak/README.md#langfuse-login) と [ExternalSecret](langfuse/resources/external-secret-oidc.yaml) を用意する。
2. 組織 Owner が確認済みメールを招待する。初回 SSO はユーザーを作成するが、既存組織への参加には招待かメンバー追加が必要。組織 Viewer は配下の全プロジェクトを閲覧できる。
3. メンバーが既存トレースを開けること、未招待者が閲覧できないことを確認する。Owner 復旧時は一時的に管理者専用の入口に制限した上で、新規登録を停止し既存パスワード認証を復元する。復旧後は SSO 専用に戻す。

## 配備の境界

- 現行の Pod、Service、セレクター、キュー形式を維持する。実験用の [次期チャート](../../charts/agent-platform/README.md) は別系統。サンプル Registry の変更は現行の経路を変更しない。
- [配備定義](agentgateway/) に公開できるコードと設定を置く。Agno と Codex は共通ノート、ツールは検証鍵を SealedSecret から同じディレクトリに投影する。変更時は新しい名前で作成し Deployment の参照を同時に更新する。実行内容を変更する場合は Playground のリリース識別子も更新する。
- [ルーター](agentgateway/ai-router.yaml) の設定と ServiceAccount の検証鍵は個別に封印する。検証鍵は自動更新されない。署名鍵の切り替え前に対象クラスタの `/openid/v1/jwks` と照合し、新旧の鍵を含む期間に再封印する。ツール用の検証鍵とは別に扱う。
- [CI](../../tests/test_llmops_config.py) は Deployment が参照する設定の定義漏れを検出する。既存の外部資格情報は対象外。封印鍵のバックアップがなければ別クラスタでは再封印が必要になる。
- 既存のログイン用 Secret は外部管理。ログインと会話用の codex-home、general-sessions は [既存 PV に固定](agentgateway/storage.yaml) する。復旧時はバックアップから戻した PV と対象の対応を確認してから volumeName を更新する。認証情報、会話、モデル鍵、DB のパスワードを Git に含めない。新規クラスタではこれらの依存先を先に用意する。
- Langfuse のプロジェクト、Prompt、Dataset、評価ルールは Langfuse が保持する。[評価ルールの照合](../../apps/agent-platform/evaluation/rules.md) は配備とは別に行う。
- 基盤の llmops-gateway と lf の削除は手動確認する。app-ai と network-policy は自動削除も行うため、ファイル移動で通信許可を失わないようにする。

## 確認と復旧

1. Argo CD で各 Application のリビジョン、Synced、Healthy を確認。差分で想定外の削除がないことを確認する。
2. 関係する namespace で Pod の Ready と PVC の UID、Bound、接続先 PV を照合する。Playground と Langfuse を開き、評価履歴を確認する。ブラウザの会話状態はホスト間で移行しない。
3. 更新を戻す際は以前の参照先を残したまま Git で該当差分を戻す。初回登録の取り消しだけでは Application は消えない。削除保護を維持し、移管先の確認後に管理を外す。データや DB スキーマの復旧には別途バックアップが必要。
