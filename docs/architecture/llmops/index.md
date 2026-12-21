# LLMOps on Kubernetes

**Which release answered a question, and what changed when its score fell?** A gateway can tell you which backend ran and how long it took. The serving runtime knows which prompt it executed and whether the user received a complete answer. Langfuse connects that evidence to an evaluation.

The design keeps three identities separate. A **release** fixes the dependencies of an Agent. A **trace** follows one request across services. A **score** belongs to one observation within that trace. A single request may contain several model calls.

## Running lab and delivery

The [root Application](../argocd.md) discovers two [LLMOps Applications](https://github.com/yu-min3/kensan-lab/tree/main/kubernetes/argocd/applications/llmops) on main. Both reconcile drift automatically. Deleting a workload requires a separate prune decision.

| Change | Argo CD owner | Desired state |
|---|---|---|
| Routing, Agent workload, demo or archive | `llmops-gateway` | [Workloads and Collector](https://github.com/yu-min3/kensan-lab/tree/main/kubernetes/llmops/gateway) across the gateway and demo namespaces |
| Langfuse Web, Worker or storage | `lf` | [Chart values and ClickHouse](https://github.com/yu-min3/kensan-lab/tree/main/kubernetes/llmops/langfuse) under the original release name |
| Allowed connections | `network-policy` | [Shared policies](https://github.com/yu-min3/kensan-lab/tree/main/kubernetes/network/network-policy) for all three namespaces |

The [deployment guide](https://github.com/yu-min3/kensan-lab/tree/main/kubernetes/llmops) lists external inputs. An Application can be healthy even when an evaluator is missing. Verify the score on a completed turn separately. Langfuse owns the datasets, rules and results.

## Component map

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  C["App · worker · runner"] --> G["agentgateway"]
  G -->|Agent| A["App Agent · Agno · Codex"]
  A -->|Runtime JWT| G
  G -->|Model| M["OpenAI API"]
  G -.-> O["Agent OTel Collector"]
  A -.-> O
  O --> T["Live<br/>Tempo · Grafana"]
  O --> B["Archive<br/>RustFS"]
  O --> L["Langfuse<br/>Observations"]
  L --> W["Worker<br/>Scores"]
  L --> U["Studio<br/>GET only"]
```

The diagram shows the target architecture. The running lab still uses the demo contract and separate model and Judge listeners. The Registry example does not update live routes.

Solid arrows show requests and data delivery. Dotted arrows carry spans. App Agent and Agno can re-enter the gateway for inference. The Codex adapter uses a separate worker login. The [data flows](../agent-platform/index.md) show the scoring model connection and how the experiment runner records its own tasks.

| Boundary | Owner | What changes here |
|---|---|---|
| Registration | [Registry compiler](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/registry) | Bind an Agent to a Service, workload identity, permitted callers, models and tool versions. |
| Release | [Bundle builder](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/release) | Resolve the exact prompt for each stage and hash the image, settings, prompts and dependencies together. |
| Access | [Gateway compiler](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/gateway) | Check the caller, HTTP operation and model. Keep provider credentials inside the gateway for model routes. |
| Execution | [Serving adapters](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/runtime) | Run the Agent loop, scope conversation state and identify final answers. |
| Observation | [Collector configuration](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/telemetry) | Send operational metadata, queue the archive and filter evaluation records independently. |
| Evaluation | [Langfuse and the runner](evaluation.md) | Retain datasets, experiment items and scores. Studio reads the project and has no separate results database. |

## Where the boundaries matter

### Two calls through one gateway

An application may invoke an Agent whose runtime then requests inference. The first policy checks whether the caller may use the Agent. The second checks which models that runtime may use. A direct inference request skips the Agent. The [authorization sequence](../agent-platform/index.md#f05) shows where each credential ends.

### What an application must supply

A plain HTTP client can consume an Agent and retain the returned trace ID. The gateway provides transport spans. An application that builds its own answer needs a [turn handler](../agent-platform/index.md#f01) at the response boundary. Internal model and tool spans explain how the answer was produced. Separating these responsibilities prevents a tool result from being counted as another user answer.

### How this fits the cluster

The Agent Collector sends operational traces to the [shared observability stack](../observability/index.md). It also writes the archive and eligible observations directly. This gives the archive its own retention and retry policy. A trace can outlive its entry in Tempo.

| Scope | Verified behavior | Limit |
|---|---|---|
| Local integration | Real gateway, App Agent, Collector, RustFS and Langfuse SDK with synthetic inference and API fixtures | Tests the contracts without consuming model credits. |
| Online lab | The deployed demo sent a completed turn to the existing Langfuse Worker rules. The same trace reached Tempo and RustFS. | This exercised the earlier demo contract. |
| Connected experiment | Two local App Agent releases used the cluster model gateway and an actual Langfuse project. Studio retrieved all twelve scored items. | Code checks only. Reconciliation stopped on a conflicting evaluator definition, leaving existing Judge rules unchanged. |
| Kubernetes candidate | Helm rendering, schema validation and server-side dry runs | The [chart](https://github.com/yu-min3/kensan-lab/tree/main/charts/agent-platform) defaults to disabled. Check ownership, actual traffic, queue migration and rollback before switching. |

## Where to start

- **Adding an Agent** — [registration and release attribution](../agent-platform/index.md#f03).
- **Investigating a slow response** — [trace routing and parentage](../agent-platform/index.md#f06).
- **Deciding whether to promote a change** — [compare releases and inspect the evidence](evaluation.md).
- **Operating the deployment** — [GitOps ownership](../argocd.md) and the [chart cutover checklist](https://github.com/yu-min3/kensan-lab/tree/main/charts/agent-platform#readme).
