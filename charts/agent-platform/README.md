# Agent Platform deployment candidate

このチャートは登録済みの Gateway、Agent Runtime、Collector を一つの
Argo CD Application で管理するための配備候補です。既定の `enabled: false` で
リソースの生成数は0件です。候補は Argo CD の自動検出パスの外に配置します。
[F00・F03・F06](../../docs/architecture/agent-platform/index.md)

## 設定の作成

`prepare.py` は [Registry](../../apps/agent-platform/registry/README.md) と
[Gateway compiler](../../apps/agent-platform/gateway/README.md) を実行します。
Collector は [配布元の YAML](../../apps/agent-platform/telemetry/) から本体と評価用 overlay を
読みます。標準出力の JSON は Helm の values として固定し、検証した Git リビジョンと
対応させます。Argo CD は生成済みの values を読みます。

| 入力・出力 | 渡し方 |
|---|---|
| 登録 YAML と環境の識別情報 | 実際の Helm release 名と namespace、JWT の issuer と audience、採点モデルの公開名を `prepare.py` に指定。 |
| Gateway 設定 | `--judge-key-hash-file` を与え、`--gateway-output` に生成。鍵ハッシュを含むので導入先の Secret ストアに保存する。キー `gateway.json` を持つ Secret `agent-gateway-<設定の SHA-256 の先頭40桁>` として読み取り専用でマウントする。変更時は新しい名前を使う。 |
| Provider 鍵と JWKS | Registry の既存 Secret 名とキーを投影。公開 JWKS は既存 ConfigMap の `jwks.json` をマウントする。 |
| Runtime の固定版 | [P06 の固定処理](../../apps/agent-platform/release/README.md) で作った `bundle.json` を Agent ごとに `prepare.py --release-bundle <id> <path>` へ渡す。Helm では既存 Secret の名前を `runtimes.<id>.release.secret`、照合済みの SHA-256 を `runtimes.<id>.release.sha256` に指定。 |
| Runtime のイメージと状態 | Registry にイメージの digest を固定。コンテナは登録ポートで待ち受ける。既存データを持つ Runtime は `runtimes.<id>.data.claim` と `mountPath`、プロセスが使うデータパスを指定する。 |
| Collector の状態 | 既存のキュー PVC、既存の S3 バケット、書き込み専用 Secret、live OTLP の送信先を指定。Langfuse には既存エクスポート Secret のキーを `collector.evaluationSecretKey` で指定できる。 |
| 評価 overlay | 既定の `--evaluation platform` は P09 の投影。旧 demo 評価用には `--evaluation compat` を選ぶ。Collector 1台につき1つを固定する。 |

固定版バンドルがある場合、`prepare.py` は内容を読み、イメージ、参照モデル設定、ツールの版、
段階別の Prompt と Config の名前・数値版を Registry と照合します。Prompt または Config を
使う Agent にはバンドルが必須です。公開 values に含めるのは照合済みの SHA-256 です。
Helm は values で指定した SHA-256 が生成値と一致した場合に Secret のマウントを描画します。
Runtime は読み取り専用でマウントされたファイルを起動時に照合します。
Secret の内容を変更する場合は新しい名前を使います。

チャートは、Registry で決まった専用 Service Account に Gateway 用 audience の短期トークンを
投影します。Service Account の `default` は生成時に拒否します。
`enabled`、`collector.liveInsecure`、`runtimes.<id>.trustedTelemetry` には YAML の
boolean を指定します。Gateway と Collector の Service は ClusterIP です。NetworkPolicy で
8080 は登録クライアントの Pod と Runtime、8082 は採点 Worker、Runtime のポートは
Gateway からの着信に限定します。4317 では metadata を受け取ります。4318 への接続は、
`trustedTelemetry: true` の Runtime と、namespace と Pod ラベルの両方で指定した
信頼済み送信者に限定します。信頼ラベルを付与できる権限も配備側で制限します。

## Runtime を登録する

各イメージのエントリーポイントで指定するか、`runtimes.<id>.command`、`args`、`env` で
指定します。Service と readiness probe は Registry のポートを使います。

| Runtime | Listen 設定と固定版の Agent ID |
|---|---|
| Codex CLI / SDK | `CODEX_WORKER_HOST=0.0.0.0`。`CODEX_WORKER_PORT` に Registry のポートを指定。 |
| Agno | `uvicorn server:app --host 0.0.0.0 --port <登録ポート>`。固定版の Agent ID は `general`。 |
| App Agent | `DEMO_HOST=0.0.0.0`。`DEMO_PORT` に Registry のポートを指定。固定版の Agent ID は `app`。 |

## 所有、切り替え、復旧

| 領域 | 有効化前に確かめること |
|---|---|
| Gateway | 新しい Service で許可・拒否と上流到達数を確認する。既存 8081 と旧採点 Service は利用元の切り替えが終わるまで使い続ける。 |
| Runtime | 既存の会話・ログイン用 PVC と Secret を参照する。保有中の Pod と候補が同じデータ PVC に同時に書き込まないよう切り替える。 |
| Collector と RustFS | 候補の並行試験には別のキュー PVC を使う。旧 Collector の永続化コンポーネントが `file_storage` から `file_storage/raw` に変わるため、既存のキューを引き継ぐ場合は、旧 Collector への送信を止めてからキューを排出する。旧構成でキューが空になったことを確認してから停止し、既存 PVC を候補へ渡す。既存バケットと Raw の履歴を保持する。 |
| Langfuse・共有観測 | 既存の Helm release、DB、バケット、共有 Collector、Tempo の管理を維持する。採点ルールは [P10 の手順](../../apps/agent-platform/evaluation/rules.md) で照合し、旧ルールとの重複を除いてから切り替える。 |
| Argo CD | 紐付け候補の GVK・namespace・名前を live の所有者と照合する。初回は自動同期と prune を無効にし、`FailOnSharedResource=true` で共有リソースの衝突を検出する。外部の PVC、Secret、namespace は既存の所有元が管理する。 |

切り替え時は、同じ Git リビジョンを再同期し、認可、Collector の3分岐、既存履歴と
キュー、PVC の UID と Bound 状態を比較します。復旧では直前の Git リビジョンと
Gateway 設定 Secret・Runtime 版 Secret の参照を同時に戻し、同じ項目を確認します。
既存 PVC を旧 Collector へ戻す場合も、候補側のキューを先に空にします。
実環境での確認が済むまで有効化を保留します。

## ローカル検証

リポジトリルートで、Helm と Registry の Python 依存関係を使って実行します。

```sh
helm lint charts/agent-platform
python3 charts/agent-platform/tests/test_chart.py -v
```

合成 Registry から2回の描画を比較し、モデルを1件足しても Collector と評価 overlay が
変わらず、旧版の描画へバイト単位で戻せることを確認します。実 Gateway の拒否と
Collector の再送・評価投影は各コンポーネントのループバック試験で確認します。
