# LLMOps on Kubernetes

**Which release answered a question, and what changed when its score fell?** A gateway can tell you which backend ran and how long it took. The serving runtime knows which prompt it executed and whether the user received a complete answer. Langfuse connects that evidence to an evaluation.

The design keeps three identities separate. A **release** fixes the dependencies of an Agent. A **trace** follows one request across services. A **score** belongs to one observation within that trace. A single request may contain several model calls.

## Component map

```mermaid
flowchart TB
  subgraph Delivery
    Git["Git · registration and image digests"] --> Pin["Compile routes and pin releases"]
    P["Langfuse · versioned prompts"] --> Pin
  end
  subgraph Serving
    C["App or worker"] --> G["agentgateway"]
    G -->|Agent route| A["Serving runtime"]
    A -->|Model route| G
    G --> M["OpenAI API"]
    A -->|Worker login| X["Codex"]
  end
  Pin -.-> G
  Pin -.-> A
  G --> O["Agent OTel Collector"]
  A --> O
  O --> T["Shared Collector → Tempo"]
  O --> B["RustFS · raw archive"]
  O -->|Eligible observations| L["Langfuse project"]
  E["Experiment runner"] --> G
  E -->|SDK tasks and scores| L
  L --> W["Langfuse Worker"]
  W -->|Judge request| G
  L -->|Read APIs| U["Evaluation Studio"]
```

The prompt store and evaluation records belong to the same Langfuse project. Dotted arrows describe configuration delivery. The [data flows](../agent-platform/index.md) separate deployment, invocation and evaluation.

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
| Connected lab | A local App Agent used the cluster model gateway and a real Langfuse project. The existing online path scored a completed turn. | The fixed comparison used code checks. Its new Judge rules were not activated. |
| Kubernetes candidate | Helm rendering, schema validation and server-side dry runs | The [chart](https://github.com/yu-min3/kensan-lab/tree/main/charts/agent-platform) defaults to disabled. Check ownership, actual traffic, queue migration and rollback before switching. |

## Where to start

- **Adding an Agent** — [registration and release attribution](../agent-platform/index.md#f03).
- **Investigating a slow response** — [trace routing and parentage](../agent-platform/index.md#f06).
- **Deciding whether to promote a change** — [compare releases and inspect the evidence](evaluation.md).
- **Operating the deployment** — [GitOps ownership](../argocd.md) and the [chart cutover checklist](https://github.com/yu-min3/kensan-lab/tree/main/charts/agent-platform#readme).
