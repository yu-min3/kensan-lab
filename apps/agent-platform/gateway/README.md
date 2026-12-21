# Agent Platform Gateway

P04 の registry values から agentgateway v1.8.1 の standalone 設定を生成する。
呼び出し元、Agent、モデル提供先の境界は [F05](../../../docs/architecture/agent-platform/index.md#f05)
を参照。設定キーは [v1.8.1 のスキーマ](https://github.com/agentgateway/agentgateway/blob/v1.8.1/schema/config.json)
に従う。

| 入口 | 認証と許可 |
|---|---|
| 8080 | Kubernetes が発行した Service Account JWT の署名、issuer、audience、有効期限、subject を検証する。メソッド・パス・主体が一致した Agent に転送する。推論ではさらに公開モデル名ごとの主体と API パスを照合する。 |
| 8082 | 採点用の固定キーをハッシュで照合する。指定した1モデルの `POST /v1/chat/completions` を許可する。 |

登録のない主体・経路・モデルは拒否する。許可対象が空のモデルにも拒否ルールを生成する。
上流へ転送する際はクライアントの `Authorization`、`Proxy-Authorization`、`X-API-Key`、
`Cookie` を除去する。モデル提供先には Gateway が対応する Provider の資格情報を設定する。

## 生成する設定

`compile_gateway.py` の最初の引数に [registry CLI](../registry/README.md) が生成した
JSON values を渡す。次の引数は環境ごとの設定を指定する。

| 引数 | 値 |
|---|---|
| `--issuer`・`--audience` | 発行元の HTTPS URL と Gateway 専用の audience。 |
| `--jwks-file` | Gateway から読み取れる issuer の JWKS 公開鍵セットの絶対パス。 |
| `--credential-root` | Provider の Secret を読み取り専用でマウントする絶対ディレクトリ。各登録の `credentialRef` を `<root>/<Secret名>/<キー名>` に解決する。現行の Provider は OpenAI。 |
| `--judge-model` | `/v1/chat/completions` に登録した採点モデルの公開名。 |
| `--judge-key-hash-file` | 採点キーの `sha256:<64桁の小文字16進数>` を入れたファイル。採点キー本体は呼び出し元に置く。 |
| `--bind-address` | リスナーのアドレス。既定は `0.0.0.0`。ローカル検証では `127.0.0.1` を使う。 |
| `--otlp-endpoint`・`--otlp-protocol` | Gateway の span を送る Collector の入口を任意で指定。既定のプロトコルは `grpc`。`http` も指定できる。 |

生成結果は標準出力の JSON。配備では Gateway の設定としてマウントし、参照する
JWKS と Secret を同時に用意する。Agent の転送先は Kubernetes Service の
`<Service名>.<namespace>.svc.cluster.local:<port>` になる。

GitOps で切り替える際は、Gateway への到達を用途別の Pod に限定する。8080 は登録済み
Caller と Agent、8082 は採点 Worker、Agent の Service ポートは Gateway からの到達を
許可する。NetworkPolicy に使う Pod のラベルと namespace は配備定義で対応づける。
既存の 8081 は利用元がすべて新しい経路へ移行し、旧経路を使う呼び出し元がなくなるまで
保持する。このディレクトリの設定を既存インスタンスへ組み込む作業は配備で扱う。

## ローカル試験

registry の Python 依存関係を入れ、OpenSSL と agentgateway v1.8.1 のバイナリを用意する。
テストはループバックにバインドし、試験用署名鍵、固定キー、provider 鍵を実行時に生成する。

```sh
AGENTGATEWAY_BIN=/path/to/agentgateway python3 -m unittest discover -s apps/agent-platform/gateway -v
```

許可と拒否の HTTP ステータス、上流に到達した件数と資格情報をケースごとに照合する。
合成 issuer の公開鍵で署名を検証し、同じ実バイナリから stub が OTLP HTTP の span を受けることも確認する。Kubernetes 上の JWT 発行・キー更新・通信制限は
実際に配備する構成の試験で確認する。
