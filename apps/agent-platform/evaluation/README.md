# Fixed evaluation inputs

Langfuse owns the dataset. This reader uses the [dataset items API](https://github.com/langfuse/langfuse/blob/v4.94.0/web/public/generated/api/openapi.yml) with a UTC version on every page. It never seeds a project. Supply LANGFUSE_BASE_URL (HTTPS or a loopback port forward), LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY through the environment.

From apps/agent-platform, run:

    python3 -m evaluation.dataset sample 2025-01-01T00:00:00Z
    python3 -m evaluation.dataset sample 2025-01-01T00:00:00Z --sha256 <baseline-digest>
    python3 -B -m unittest discover -s test -p test_dataset.py

Use the same dataset name, timestamp and returned digest for both experiments. Record only this summary and the active item count in reports. A missing page, an item updated after the timestamp, a mismatched hash or an empty selection stops the run. When historical versions are unavailable, an old snapshot may be impossible to reproduce. Keep the comparison blocked in that case.

The digest includes dataset and item IDs, input, reference answer and metadata in ID order. Only active text cases with reference answers are eligible. Archived rows count toward pagination but not evaluation. Pass only the input to the Agent.

## Compare two pinned App Agent releases

Use a Langfuse project with v4 ingestion and the experiment endpoints enabled. Configure the shared Judge rules for the regression suite, and use two pinned App Agent endpoints with the turn delegation key mounted in `TURN_DELEGATION_KEY_FILE`. Supply each `/demo/app` URL and its approved bundle SHA-256. HTTPS and loopback HTTP are supported. Use fixed, approved evaluation data with synthetic or public text.

From `apps/agent-platform`:

```sh
uv run --python 3.12 --with langfuse==5.3.0 --with starlette==1.10.0 \
  python -m evaluation.compare run regression "$DATASET_NAME" "$DATASET_VERSION" \
  --sha256 "$DATASET_SHA256" \
  --baseline-url "$BASELINE_URL" --baseline-release "$BASELINE_RELEASE" \
  --candidate-url "$CANDIDATE_URL" --candidate-release "$CANDIDATE_RELEASE"
```

Run `year` for a dataset whose items have `metadata.check` set to `year`. A year reference can be a string of four ASCII digits or a JSON integer from 1000 through 9999. Regression items use `exact` with a non-blank string or a JSON integer, or `contains` with a list of required strings. The comparison and `rescore` preserve the stored dataset values and compare integer references against their decimal text.

The runner reads all pinned dataset pages once and gives both SDK experiments the same verified items. Each Agent call receives the question in an independent session and returns its actual release. A missing or different release on a successful HTTP response halts further inference. An ordinary failed reply leaves the other cases eligible to run. The JSON summary reports attempt and success counts, failure reasons, and Langfuse IDs. Each successful regression task becomes eligible for the shared Judge after ingestion.

| Suite | Scores on the task observation |
| --- | --- |
| `regression` | `contract_pass` (`contract-v1`) and the shared `required_capability`, `outcome`, `evidence_handling` Judge scores |
| `year` | `year_result` and `year_exact` (`year-v1`) |

Use the same `comparison_id` to find the baseline and candidate experiments. Experiment metadata records `variant`, `suite`, `dataset_name`, `dataset_version`, `dataset_sha256`, `agent_id`, `agent_release`, and `code_evaluator_version`. Read `/api/public/experiment-items` with `core,dataset,io,metadata,experimentMetadata`. `experimentItemId` is the stable dataset item ID. `id` and `traceId` identify the final SDK task. Its metadata also carries the runtime `turn_id` and `agent_turn_span_id` for successful calls. Code scores and Judge scores include `metadata.evaluator_version_id`. For score provenance, request `subject,details` from `/api/public/v3/scores` and match the observation and trace IDs. The Experiment Items API's inline score field omits score details.

Reapply code checks using the run's `experiment_id` and the comparison's `from_start_time` from the JSON summary. The command reads the stored experiment items through the final page and scores the original successful observations. Each score ID and timestamp stays stable when rerunning the same evaluator version.

```sh
uv run --python 3.12 --with langfuse==5.3.0 --with starlette==1.10.0 \
  python -m evaluation.compare rescore "$EXPERIMENT_ID" "$FROM_START_TIME"
```

For a failed shared Judge evaluation, select the original task Observation in Langfuse and rerun the missing evaluator through **Actions → Evaluate**. The Worker uses the stored input and output. Check Judge score provenance on the same Observation. [Langfuse Judge rerun steps](https://langfuse.com/docs/evaluation/evaluation-methods/llm-as-a-judge#rerun-failed-evaluations)

Exercise the SDK and the signed HTTP contract against loopback test servers:

```sh
uv run --python 3.12 --with langfuse==5.3.0 --with starlette==1.10.0 \
  python -B -m unittest discover -s test -p test_compare.py
```
