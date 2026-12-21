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

## 配備の境界

- 現行の Pod、Service、セレクター、キュー形式を維持する。実験用の [次期チャート](../../charts/agent-platform/README.md) は別系統。サンプル Registry の変更は現行の経路を変更しない。
- Gateway の認証設定・JWKS、ツール設定、私有データを含む Runtime と UI のコードは既存 ConfigMap 名で版を固定する。内容の変更と消失は自動修復できない。更新時は新しい版の存在を確認し、Deployment の参照とデモの LAB_VERSIONS を一緒に変更する。Collector 設定の変更時も新しい名前と参照を同時に変更して Pod を更新する。
- 既存 Secret は外部管理。ログインと会話用の codex-home、general-sessions は [既存 PV に固定](gateway/storage.yaml) する。復旧時はバックアップから戻した PV と対象の対応を確認してから volumeName を更新する。認証情報、会話、モデル鍵、DB のパスワードを Git に含めない。新規クラスタではこれらの依存先を先に用意する。
- Langfuse のプロジェクト、Prompt、Dataset、評価ルールは Langfuse が保持する。[評価ルールの照合](../../apps/agent-platform/evaluation/rules.md) は配備とは別に行う。
- 両 Application は自動同期と自己修復を有効にし、削除は手動確認する。共有の network-policy は自動削除も行うため、ファイル移動で通信許可を失わないようにする。

## 確認と復旧

1. Argo CD で上記 3 件のリビジョン、Synced、Healthy を確認。差分で想定外の削除がないことを確認する。
2. 3 namespace で Pod の Ready と PVC の UID、Bound、接続先 PV を照合する。デモと Langfuse を開き、既存の会話と評価履歴を確認する。
3. 更新を戻す際は以前の参照先を残したまま Git で該当差分を戻す。初回登録の取り消しだけでは Application は消えない。削除保護を維持し、移管先の確認後に管理を外す。データや DB スキーマの復旧には別途バックアップが必要。
