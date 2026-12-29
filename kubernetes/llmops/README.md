# LLMOps の配備

既存ラボのリソースを同じ名前で引き継ぐ。変更はこのリポジトリの PR から行い、
[platform-root の配下](../argocd/applications/llmops/)で同期する。
同じリソースに対するラボ用スクリプトの再適用や Helm の upgrade / uninstall は行わない。

| 何を変更するか | Git の変更先 | Argo CD |
|---|---|---|
| ルーター、Agno、Codex、デモ、MCP、RustFS | [gateway](gateway/) の各サービス名の YAML | llmops-gateway |
| OTLP の運用・保存・評価 | [Collector 設定](gateway/collector-config.yaml) と [Deployment](gateway/trace-archive.yaml) | llmops-gateway |
| Web・Worker・PostgreSQL・Redis | [values](langfuse/values.yaml) と [公式チャートの版](../argocd/applications/llmops/langfuse/app.yaml) | lf |
| ClickHouse | [StatefulSet と Service](langfuse/resources/clickhouse.yaml) | lf |
| 通信許可 | [network-policy](../network/network-policy/) の ai-gateway-lab、ai-gateway-demo、langfuse-lab | network-policy |

## LAN から使う

| HTTPS の入口 | 認証後の転送先 | 利用条件 |
|---|---|---|
| [Playground](gateway/ai-playground-route.yaml) | demo:8080 | Keycloak の platform-admin |
| [Langfuse](langfuse/resources/langfuse-route.yaml) | lf-langfuse-web:3000 | 同じグループの確認後、専用の Keycloak クライアントで本人確認 |

両方とも gateway-platform の HTTPS listener で受ける。新規環境では [Keycloak](../../bootstrap/keycloak/setup.sh) の共有クライアントに両ホストの callback を登録する。
既存環境では同じディレクトリの register-app-oidc-host.py で各ホストを照合できる。
[認可表](../../docs/auth/gateway-oidc.md) の Category 3 を使い、認証後は Gateway が付けた認証ヘッダーを取り除く。
内部の Collector と Worker は従来の Service と資格情報を使う。

### Langfuse の初回利用と復旧

1. [専用クライアント](../../bootstrap/keycloak/README.md#langfuse-login) を用意し、Vault の値を [ExternalSecret](langfuse/resources/external-secret-oidc.yaml) で同期する。共有クライアントが入口を、専用クライアントがアプリのセッションを担当する。
2. 既存の組織 Owner が Keycloak の確認済みメール宛てに Viewer 招待を登録する。メール送信がなくても同じメールでの初回 SSO で参加できる。既存ユーザーはメンバーとして追加する。組織 Viewer は配下の全プロジェクトを閲覧できる。
3. 初回 SSO はユーザーを作るので signUpDisabled は false。パスワードでの登録とログインは止め、組織の一律付与や自動アカウント連携は行わない。Keycloak ボタンから入り、対象プロジェクトと既存トレースを確認する。
4. Owner による復旧が必要な場合は、Gateway の管理者制限を維持し、PR で signUpDisabled を true、disableUsernamePassword を false に同時変更する。既存の管理者で権限を確認し、復旧後は両設定を戻す。既存 Owner の削除や DB の初期化は不要。

匿名で各 URL を開き、ログインへ遷移することを確認する。管理者はデモから既存の評価を開き、Langfuse 側でもプロジェクト権限を確認する。
デモの HTML と Node の入口は [版固定の ConfigMap](gateway/playground-web.yaml) で管理する。更新時は名前と Deployment の参照を同時に変更し、Node と PyYAML のある環境で `python3 scripts/test_llmops_playground.py` を実行する。

## 配備の境界

- 現行の Pod、Service、セレクター、キュー形式を維持する。実験用の [次期チャート](../../charts/agent-platform/README.md) は別系統。サンプル Registry の変更は現行の経路を変更しない。
- Gateway の認証設定・JWKS、ツール設定、私有データを含む Runtime と設計図は既存 ConfigMap 名で版を固定する。内容の変更と消失は自動修復できない。更新時は新しい版の存在を確認し、Deployment の参照とデモの LAB_VERSIONS を一緒に変更する。Collector 設定の変更時も新しい名前と参照を同時に変更して Pod を更新する。
- 既存 Secret は外部管理。ログインと会話用の codex-home、general-sessions は [既存 PV に固定](gateway/storage.yaml) する。復旧時はバックアップから戻した PV と対象の対応を確認してから volumeName を更新する。認証情報、会話、モデル鍵、DB のパスワードを Git に含めない。新規クラスタではこれらの依存先を先に用意する。
- Langfuse のプロジェクト、Prompt、Dataset、評価ルールは Langfuse が保持する。[評価ルールの照合](../../apps/agent-platform/evaluation/rules.md) は配備とは別に行う。
- 両 Application は自動同期と自己修復を有効にし、削除は手動確認する。共有の network-policy は自動削除も行うため、ファイル移動で通信許可を失わないようにする。

## 確認と復旧

1. Argo CD で上記 3 件のリビジョン、Synced、Healthy を確認。差分で想定外の削除がないことを確認する。
2. 3 namespace で Pod の Ready と PVC の UID、Bound、接続先 PV を照合する。デモと Langfuse を開き、既存の会話と評価履歴を確認する。
3. 更新を戻す際は以前の参照先を残したまま Git で該当差分を戻す。初回登録の取り消しだけでは Application は消えない。削除保護を維持し、移管先の確認後に管理を外す。データや DB スキーマの復旧には別途バックアップが必要。
