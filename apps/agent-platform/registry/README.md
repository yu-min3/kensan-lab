# Agent Platform Registry

Agent・Model・Caller の登録 YAML から、経路・権限・実行版の入力を生成する。
公開設計の [F03 登録](../../../docs/architecture/agent-platform/index.md#f03) と
[F04 実行版](../../../docs/architecture/agent-platform/index.md#f04) に対応する。

## ローカルでの検証と生成

リポジトリルートから実行する。Python 3.10 以降と同梱の `requirements.txt` を使う。
[example.yaml](example.yaml) は合成データで、実在するプロバイダへの接続は発生しない。

```sh
python3 -m venv .venv-registry
.venv-registry/bin/python -m pip install -r apps/agent-platform/registry/requirements.txt
.venv-registry/bin/python -m unittest discover -s apps/agent-platform/registry -v
.venv-registry/bin/python apps/agent-platform/registry/compile_registry.py apps/agent-platform/registry/example.yaml
```

CLI の標準出力は Helm が `-f` で読める JSON values。入力が無効な場合は
標準エラーに該当箇所を表示し、終了コード 1 を返す。生成結果は検証成功後に保存する。

## 入力

| 項目 | 契約 |
|---|---|
| `agents` | namespace と Service Account で Runtime の主体を特定。イメージは SHA-256 digest を固定。Service は `name:port`。経路は `POST /agents/…` の完全一致を1件またはリストで指定。 |
| `callers` | `namespace/service-account` で登録。Agent 経路は Agent 側の `allowCallers` から許可する。通常の Caller に直接モデルを許可する場合は Caller 側の `allowModels` に記述する。 |
| `models` | 公開名、provider、上流のモデル ID、利用可能な API パス、Gateway と同じ namespace の Secret の名前とキーを登録。現行の API パスは `/v1/responses` と `/v1/chat/completions`。 |
| `prompts`・`config` | Prompt は段階別に `name@数値版`、Config は個別に `name@数値版` を参照。 |
| `toolPolicy` | ツールの固定版ごとに利用できる Agent を列挙。Agent が `tools` に記述した版を照合する。 |

Runtime が自身のモデルを呼ぶ権限は Agent の `allowModels` に集約する。同じ Service Account が別の Agent を呼ぶ場合は Caller としても登録し、Caller の `allowModels` は空にする。JWT の `sub` は `system:serviceaccount:<namespace>:<service-account>` になる。経路を持つ Agent 間で Runtime の Service Account と backend の Service を重複させない。1つの Runtime で複数の経路を公開する場合は `route` をリストにする。

## 生成物の利用

| values のキー | 内容 |
|---|---|
| `agentPlatform.workloads` | Agent ID ごとのイメージ、namespace、Service、ポート、Service Account。 |
| `agentPlatform.routes.agents` | パスごとのメソッド、backend、許可された JWT 主体。 |
| `agentPlatform.routes.models` | パスごとのメソッドと公開モデル名。各モデルに上流設定、Secret 参照、許可された JWT 主体を付与する。 |
| `agentPlatform.releaseInputs` | Agent ID ごとのイメージ、Prompt・Config の参照、ツールの固定版、参照モデル設定。Prompt・Config の取得とハッシュ検証は実行版を確定する処理が担う。 |

許可リストが空なら対象経路・モデルをすべて拒否する前提。Gateway 設定の組み立てと
JWT 検証は認可側で行う。固定キーの採点リスナー、Collector、評価ルールは独立した設定を持つ。

GitOps に接続するときは、CI で登録 YAML を検証して JSON values を生成し、固定した
values を Git に置いて Argo CD の Helm `valueFiles` から読み込む。Helm のマップ結合で
削除した経路が残らないよう、`agentPlatform` の値はこの生成物に集約する。
YAML の解釈は CI で完了する。現時点ではローカルの CLI と合成試験で生成を確認できる。
