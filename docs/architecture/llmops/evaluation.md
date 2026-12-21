# Evaluate an Agent release

Start with a user-visible failure. A fast HTTP 200 can still contain a fabricated citation. Decide whether you want to **reassess the recorded answer** or **generate a new answer with a different Agent**. That choice determines the cost and the evidence you can compare.

## Choose the unit of work

| Question | Input | What runs | Where to look |
|---|---|---|---|
| Did the user get a useful answer? | Eligible online final observation | Configured Langfuse Worker evaluators | Langfuse Scores and Observations |
| Did a change help? | Fixed dataset snapshot and two release digests | App Agent once per item per release, then code checks and any applicable Judge rules | Langfuse Experiments and Studio |
| Did a code check change? | Saved successful experiment items | Code scorer only | Same task observations |
| Did a Judge fail? | Original observation and missing evaluator | Selected Judge, with possible model cost | Langfuse evaluation history |

Studio exposes the fixed comparison. Online monitoring and evaluator administration stay in Langfuse. The [data flows](../agent-platform/index.md#f08) show the distinct scoring targets.

## 1. Find a recurring failure

Group online outcomes by Agent release and required capability. Report eligible, scored and missing counts alongside the success rate. Open several examples before deciding whether to change the prompt, available tools or runtime.

| Judge dimension | What to look for | Interpretation limit |
|---|---|---|
| `required_capability` | Translation, reasoning, current information, internal search, memory or an external action | Identifies what was needed. It does not prove the Agent used that capability. |
| `outcome` | Complete, partial, unmet, clarification, appropriate refusal or unknown | A clarification can be correct when an essential input is missing. |
| `evidence_handling` | Cited, unsupported, withheld, unnecessary or unknown | A plausible citation still needs an independent source check. |

For example, an Agent that repeatedly names a document it never retrieved has a grounding problem. Inspect whether a tool call ran, whether the tool returned the expected document and whether the answer cited that document. The telemetry projection omits tool arguments and results. Use approved fixtures or an authorized reproduction when metadata alone cannot establish the cause.

## 2. Freeze the comparison

1. Review the failure, remove sensitive details and create a representative Langfuse Dataset item. Add a reference and a check. Keep live traffic out of the fixed set until reviewed.
2. Pin the UTC dataset version. The [dataset reader](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/evaluation) follows pagination and hashes active items in ID order. Record the digest before running either release.
3. Change one dependency. Build a new [release bundle](../agent-platform/index.md#f04) and keep a separate endpoint for each pinned release. A rolling Service that can reach either version makes the comparison ambiguous.
4. Run the [comparison CLI](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/evaluation#compare-two-pinned-app-agent-releases). For gateway targets use `/agents/app/runs` and `--gateway-token-file` with HTTPS or a loopback forward. The direct test adapter uses `/demo/app`.

| Suite | Checks | Cost boundary |
|---|---|---|
| Regression | Exact text or integer match, or all required strings. Record `contract_pass`. Eligible successful tasks can also receive the three Judge scores. | Six items and two versions mean 12 Agent attempts and up to 36 distinct Judge assignments. Tool loops and retries can add model calls. |
| Year | Four-digit year or explicit abstention. Record `year_exact` and `year_result`. | Code checks only after inference. No general regression Judge rule. |

The runner never writes questions back into the dataset. Re-running the same code evaluator preserves score identity. Record a new evaluator version when changing the meaning of a metric.

## 3. Inspect one pair

[Start Studio](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/studio#run-locally), select a comparison and choose an item from the [overview](../../showcase.md#llmops). Inspect missing answers before interpreting a pass rate. In this synthetic example, both answers exist but one metric uses different evaluator versions.

<figure markdown>
  ![Two responses with per-metric comparability and links to the underlying observations](../../assets/showcase/llmops-pair.png)
  <figcaption>Each column represents a release. Start with the same dataset item, then inspect the answer and the evaluator version for each metric.</figcaption>
</figure>

| Symptom | What to verify | Action |
|---|---|---|
| One side missing | Query window, cursor completion and experiment item ID | Recover the missing record before comparing. |
| Generation failed | Task status, runtime error and release header | Inspect the trace. A failure is distinct from a negative score. |
| Unscored | Successful task with no matching score | Check rule eligibility, Worker progress and evaluator version. |
| Evaluator versions differ | Score metadata for both sides | Reassess under a common version. Studio flags mixed versions even when a newer score exists. |
| Release mismatch | Actual digest differs from the pinned digest | Exclude the interrupted comparison, fix routing and rerun. Unattempted items remain distinct from failed attempts. |

## 4. Trace the result to its cause

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  C["Comparison ID + dataset item ID"] --> B["Baseline task"]
  C --> A["Candidate task"]
  B --> J["Trace ID + task observation ID"]
  A --> J
  J --> S["Score and evaluator version"]
  J -.->|Task metadata| R["Agent turn span ID"]
  R --> G["Descendant Generation"]
  G --> P["Executed prompt name and version"]
  G --> M["Response model ID"]
```

The [read-only server](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/studio) follows cursors on three GET endpoints. Project credentials stay on the server. Restrict shared access because the projected response contains answers.

| Langfuse Public API | Evidence |
|---|---|
| `experiment-items` | Comparison, experiment, fixed item, actual task and release metadata |
| `v3/scores` with `subject,details` | Exact observation target, metric, source and evaluator version |
| `v2/observations` with model and prompt fields | Parent links, executed prompts and response model IDs |

<figure markdown>
  ![Model grouping with an unknown response model kept separate](../../assets/showcase/llmops-models.png)
  <figcaption>Studio groups answers by the models observed under the Agent turn. A requested alias alone cannot identify the serving model.</figcaption>
</figure>

One answer may involve several models. A difference between model groups can also reflect a change in prompt, tool access or question mix. Confirm the dependency delta before attributing a change to the model.

## 5. Decide what to change

For a missing citation, retain the same dataset and model, add an approved document lookup, and test both a matching document and an empty result. Check the source identifier against the retrieved document. Compare latency and token use alongside correctness. Review regressions before routing user traffic to the candidate.

For an offline first pass, run the [local integration test](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform#readme). Its responses are scripted to exercise score attribution. For real scoring, review [rule reconciliation and migration](https://github.com/yu-min3/kensan-lab/blob/main/apps/agent-platform/evaluation/rules.md) before enabling any automated Judge. A same-name conflict stops setup to protect prior results.
