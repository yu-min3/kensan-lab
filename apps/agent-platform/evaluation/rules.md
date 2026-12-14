# Langfuse Judge ルール

Langfuse Worker が最終回答の Observation を採点し、`required_capability`、`outcome`、`evidence_handling` を各1件記録する。評価器は Observation の input と output を読む。`evidence_handling` は回答に示された根拠の扱いを判定する。資料の内容や URL の正しさは、別途参照できる証拠で照合する。

| ルール | Observation metadata の一致条件 |
|---|---|
| `agent-platform-online-v1` | `role=final`、`purpose=online`、`outcome=success`、`evaluation_allowed=true` |
| `agent-platform-regression-v1` | `role=final`、`purpose=experiment`、`outcome=success`、`evaluation_allowed=true`、`suite=regression` |

各値は文字列。オンラインの同意判定は Collector が信頼する送信元の boolean を確認してから文字列 `"true"` を書き出す。SDK 実験では成功した回帰用タスクの最終 Observation に同じ文字列表現を付ける。Langfuse の `stringObject` は比較前に非文字列も文字列化するため、採点プロジェクトへ書き込める送信元を制限し、同意や実行結果はアプリケーションが管理する。[Langfuse v4.94.0 のフィルタ実装](https://github.com/langfuse/langfuse/blob/v4.94.0/packages/shared/src/server/services/InMemoryFilterService.ts)

## 設定

Langfuse v4.94.0 の専用プロジェクトに、採点 Gateway を指す LLM Connection と構造化出力に対応したモデルを用意する。接続済みの provider/model を `JUDGE_PROVIDER` / `JUDGE_MODEL` へ、プロジェクトへの接続情報を `LANGFUSE_BASE_URL` / `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` へ渡す。既存の LLM Connection を流用できる。[Langfuse 評価 API 仕様](https://github.com/langfuse/langfuse/blob/v4.94.0/web/public/generated/api/openapi.yml)

`apps/agent-platform` で `python3 -m evaluation.rules` を実行すると、既存の定義を全ページ照合して作成予定を表示する。`--apply` を指定すると不足分だけ作成する。定義の不一致、同名リソースの重複、同じ評価器を使う別の有効なルールを検出したら停止する。設定途中で失敗した場合は同じコマンドで続行できる。Langfuse API には名前の一意制約がないため、`--apply` はプロジェクトごとに直列で実行する。

## 採点の照合と再処理

`python3 -m evaluation.rules --audit TRACE_ID OBSERVATION_ID --expect online` は、対象 Observation に付いた各指標の件数を返す。ルール、評価器 ID、実際に使われた評価器版を照合し、欠測、同じ指標の複数スコア、別の版・ルールからの採点を検出した場合は失敗を返す。回帰実験の確認は `--expect regression`、対象外の確認は `--expect excluded` を使う。

一時的なモデルエラーは Worker の再試行を待つ。終了状態が Error の場合は、実行履歴の `target_trace_id` と `target_observation_id` から元の Observation を確認し、原因を解消した後で欠測の指標だけを **Observations → Actions → Evaluate** から再実行する。ルール設定前の回答も、対象条件を満たす Observation と未採点の指標を選んで同じ方法で採点できる。Worker が保存済みの入力と回答を使うので、Agent の回答は再生成されない。この操作で作成されたスコアを照合するときは `--include-batch` を指定する。[Langfuse の再実行手順](https://langfuse.com/docs/evaluation/evaluation-methods/llm-as-a-judge#rerun-failed-evaluations)

Worker は同じジョブの再試行でスコア ID を再利用する。OTLP 再配信には完了したジョブを再開する既知の挙動があるため、件数の照合で確認できる範囲は保存されたスコアまで。モデル呼び出し回数の確認には実行履歴を使う。[スコア ID の生成](https://github.com/langfuse/langfuse/blob/v4.94.0/worker/src/features/evaluation/evalScoreEvent.ts) · [OTLP 再配信時の挙動](https://github.com/langfuse/langfuse/issues/21403)
