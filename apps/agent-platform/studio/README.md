# Evaluation Studio

Review fixed-dataset Agent comparisons recorded by `evaluation.compare`. The three views show a comparison summary, the two answers for one dataset item, and results grouped by the models recorded during execution. The answer cards show the Trace ID and Observation ID alongside a link that selects the Observation in Langfuse.

Synthetic examples are available for [all results](evidence/overview.png), [one-to-one comparison](evidence/pair.png), and [results by model](evidence/models.png).

## Run locally

Provide `LANGFUSE_BASE_URL`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, and `LANGFUSE_PROJECT_ID` in the server environment. Use credentials scoped to the project, with read access where available. Set `LANGFUSE_UI_URL` when the browser reaches Langfuse through a different base URL. Use a project with the Langfuse v4 experiment and observation APIs enabled.

```sh
PYTHONPATH=apps/agent-platform python3 -m studio.server --since 2026-01-01T00:00:00Z
```

Open `http://127.0.0.1:18081/` and choose a comparison. The `--since` timestamp should precede both experiments. For a shared deployment, place Studio behind an authenticated reverse proxy and configure `--bind` and `--host` for its listener and incoming Host header. Studio serves the filtered answers to everyone who can reach that listener.

## Reading the results

- The following Langfuse endpoints are consumed through server-side GET requests. All cursors are followed, including cursors on empty pages. The browser reads a projected same-origin `/data` response.

  | Public API | Data |
  |---|---|
  | `/api/public/experiment-items` | Fixed item IDs, experiment metadata, input and output |
  | `/api/public/v3/scores` | Score subjects and evaluator versions |
  | `/api/public/v2/observations` | Response model IDs and Prompt versions on Generations under the evaluated Agent turn |

- Items are joined by comparison ID and fixed dataset item ID. Counts reflect the items Langfuse returned within the requested window. An item present on only one side is marked as missing on the other side.
- Scores are joined by both the observation and trace IDs. The overall pass counts use paired scores with matching, recorded evaluator versions. For each version the Studio keeps the latest score. A pair with multiple versions is flagged for inspection.
- When a release mismatch stops a comparison, the item states distinguish the mismatch and the skipped calls. The Studio marks the comparison as stopped and excludes it from pass rates and comparable pairs.
- The model view groups answers by the native Langfuse Generation `model`. The Collector projects the observed response ID into that field and stores the requested alias as `metadata.model_requested`. Request-only Generations are grouped under `不明`. The one-to-one view also shows their requested alias, if recorded.
- The one-to-one view lists every linked Prompt and its version in execution order, including repeated uses. Each link opens that Generation's Observation.

## Verify with synthetic data

```sh
PYTHONPATH=apps/agent-platform python3 -m unittest -v studio.test_studio
PYTHONPATH=apps/agent-platform python3 -m studio.test_studio --serve
```

With the second command, open the printed loopback URL. Select `ケース 1` from `全体`, inspect the two answers and `評価器版違い` under `1対1`, then follow a Langfuse link to check the selected Observation in the URL. The synthetic links use `example.test`. The next three cases show `片側欠損`, `未採点`, and `回答生成失敗`, respectively. Open `モデル別` to see the recorded model IDs and `不明` for the request-only model. Press Enter in the fixture process to stop it and display the upstream GET request log.

Add `--stopped` to the fixture command to inspect a release mismatch after the first successful case. The candidate run shows one successful result, one mismatch, and four skipped cases.
