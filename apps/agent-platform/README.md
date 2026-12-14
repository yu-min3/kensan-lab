# Agent Platform の通し試験

登録から評価までの経路をローカルで再現する。試験用の署名鍵とデータは一時ディレクトリに作成する。クラスタ接続、プロバイダーへの送信、実プロジェクトへの書き込みは不要。

## 実行

Node.js 22 以降、OpenSSL、uv、Python 3.12 を用意する。同じディレクトリに実行可能な agentgateway 1.8.1、otelcol-contrib 0.167.0、rustfs 1.0.7 を配置する。リポジトリ直下で次を実行する。

```sh
uv run --python 3.12 apps/agent-platform/test/platform_smoke.py --bin-dir /path/to/binaries
```

| 試験対象 | 範囲 |
|---|---|
| 実プロセス | Gateway 2系統、App Agent 2版、Collector と運用転送先の Collector、RustFS |
| 実コード | 登録コンパイラ、版固定、Langfuse SDK 5.3.0、コード採点、Studio の照合処理 |
| 合成 | 鍵、設問、Prompt、モデル応答、Langfuse の HTTP 受信先と読み出し結果 |
| 別途確認 | 実 Langfuse への保存、非同期 Judge、Kubernetes の実通信、データ移行 |

## 経路と判定

[登録の差分](test/platform_smoke.py#L87) は既存の [サンプル](registry/example.yaml) に App Agent とモデルの別名 `lab-extra` を足す。既存 Agent の依存が変わらないことを確認する。App Agent の実行は新しく登録したモデルを使う。基準版と候補版で変えるのは `app/answer@3` と `app/answer@4` の参照とその中身だけ。モデル役は、使用された指示に応じて決められた応答を返す。

```mermaid
flowchart TD
    O[通常の HTTP クライアント 2件] --> G
    E[固定評価 6問 × 2版] -->|JWT と署名した実験情報| G
    G[Gateway /agents/app/runs] --> A[App Agent]
    A -->|Runtime の JWT| M[同じ Gateway /v1/responses]
    M --> F[モデルの模擬応答]
    G & M -->|内部 OTLP| C[Collector]
    A -->|信頼済み OTLP| C
    C --> L[運用 98 span]
    C --> R[RustFS 98 span]
    C --> V[評価先 42 Observation]
    E -->|SDK| X[実験の最終回答 12件と Score 12件]
    V & X --> S[Studio の照合]
```

| 観点 | 期待値 | 意味 |
|---|---|---|
| 運用・長期保存 | 各98件 | 各 Trace の Gateway 4件とアプリ3件。両方の Trace ID と Span ID の組が一致。本文保存は不許可 |
| 評価先 | 42件 | 14回の会話それぞれに実行境界・Agent・モデルの3件。通常の採点条件に合う最終回答は2件 |
| 固定評価 | 2実験、12スコア | 実験では SDK が最終回答を持つ。Collector は親子関係を維持し、同じ回答を二重に採点しない |
| 追加差分 | 共通処理0件 | Collector 設定、Judge ルール、Studio のファイルハッシュが試験前後で一致 |

## 結果から調査する

1. 出力の `baseline` と `candidate` で同じケースの `contract-v1` を比較する。0 と 1 は作り込んだ合成応答の契約判定で、実モデルの品質比較には使えない。
2. 表示された `/<Trace ID>/<Observation ID>` で Score の対象を特定する。実験ごとの実行版は `agent_release` で照合する。返却版が違えば比較を中止する。
3. 対象の Agent 実行から子の Generation をたどる。出力の Prompt 版と実モデル `fixture-extra` を両方確認する。[閲覧画面の例](studio/README.md) は欠測や版違いを含む別の合成データを使う。
4. 評価基準だけを変更したときは [保存した回答を再採点する](evaluation/README.md)。Agent 自体を変更したときは同じ Dataset 版で新しい Experiment を実行する。

## 配備時の条件

[配備候補](../../charts/agent-platform/README.md) は既定で無効。通し試験は版ごとに別の Gateway を起動する。2版のトラフィックを同じ Service 配下でランダムに振り分けると、版照合に失敗する。比較には各版を固定した2つの宛先が必要。

[比較 CLI](evaluation/README.md) で Gateway を通す場合は両方の URL を `/agents/app/runs` にし、`--gateway-token-file` に許可された呼び出し元の短期 JWT ファイルを指定する。各設問でファイルを読み直す。HTTPS またはループバック HTTP を使う。平文の ClusterIP には直接送れないので、TLS 終端またはローカル転送を用意する。委譲署名鍵は両方の宛先と共有する。

Gateway は Cookie を除去するので、この試験の各設問は独立する。ブラウザでの会話継続には [Playground](demo/README.md) の `/demo/app` を使う。通常の評価許可と本文の長期保存許可は [別々に設定する](turn/README.md)。
