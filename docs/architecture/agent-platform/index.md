# Agent Platform request and data flows

Start with the [component map](../llmops/index.md) for deployment status. The diagrams below follow the Kubernetes candidate. Each figure ID is a stable link from the implementation PRs.

| Question | Follow |
|---|---|
| What does the client own? | [F00 · request path](#f00) · [F01 · final answer](#f01) |
| What changed in a release? | [F02 · stage prompts](#f02) · [F03 · registration](#f03) · [F04 · attribution](#f04) |
| Who can invoke what? | [F05 · authorization](#f05) |
| Where did the trace go? | [F06 · routing](#f06) · [F07 · parentage](#f07) |
| How did the answer score? | [F08 · online](#f08) · [F09 · experiments](#f09) |
| How do I investigate and retest? | [F10 · evidence](#f10) · [F11 · improvement](#f11) |

## F00

**Choose a request path**

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  C["App or worker"] --> G["agentgateway · workload listener"]
  G -->|Direct model request| M["OpenAI API"]
  G -->|Agent route| A{"Selected runtime"}
  A --> B["App Agent or Agno"]
  A --> W["Codex CLI or SDK"]
  B -->|Runtime JWT| G
  W --> L["Codex login"]
  G -.-> O["OTel Collector"]
  B -.-> O
  W -.-> O
```

| Client operation | Runtime behavior | Conversation boundary |
|---|---|---|
| `POST /v1/responses` or `/v1/chat/completions` | Authorize the model alias in the body and resolve its provider | Client supplies context |
| `POST /agents/app/runs` | Run the App Agent loop and optional note search | Gateway removes cookies. Fixed cases use independent conversations. Playground uses `/demo/app` for continuity. |
| `POST /agents/general/runs` | AgentOS streams an Agno run | Scoped user and session IDs, SQLite history |
| `POST /agents/codex/run` | Run the CLI in read-only mode | Ephemeral invocation |
| `POST /agents/sdk/run` | Resume the SDK thread when available | Scoped session, process-local thread map |

Routes require registration. Supply a fresh UUID in `X-Chat-Id` for each independent App Agent case. The demo scopes session identifiers for Agno and Codex SDK. A direct client must enforce its own user-to-session binding because gateway authorization checks the workload and route only. The [adapters](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/runtime) expose different HTTP contracts. Codex uses its own credentials, so model-gateway usage counters cannot account for every Codex call.

## F01

**Decide who owns the final answer**

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  R["Client request"] --> Q{"Who writes the answer?"}
  Q -->|Transparent relay| S["Serving runtime owns final"]
  Q -->|Application combines results| A["Application owns final"]
  A --> D["Delegate child runs"]
  D --> X["Assemble response"]
  X --> F{"Completed successfully?"}
  S --> F
  F -->|Yes| T["One final turn"]
  F -->|No| E["Status metadata only"]
```

The [turn handler](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/turn) checks the actual response. An HTTP 200 with a truncated stream fails the completion test. The Agno stream must finish with a successful `RunCompleted` and a nonempty answer.

The handler returns `X-Trace-Id`, `X-Turn-Id` and `X-Turn-Span-Id`. A signed internal envelope binds the route, trace, purpose and permissions. The gateway can insert a span without changing the trace ID. An invalid signature fails closed.

## F02

**Bind a prompt to the step that actually ran**

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  R["Pinned bundle"] --> H["Agent loop"]
  H --> Q{"Planning step configured?"}
  Q -->|Yes| P["Generation · plan version"]
  Q -->|No| A["Generation · answer version"]
  P --> T{"Tool requested?"}
  T -->|Yes| U["Tool execution"]
  U --> A
  T -->|No| F["Final answer"]
  A --> F
```

This is one possible App Agent execution. The harness chooses the next step. A model call records its own prompt name and numeric version. A planning call can finish the turn without executing the answer prompt. Reading every configured prompt as an executed step would misattribute the result.

## F03

**Register an Agent and prepare deployment**

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  Y["Agent, caller, model and tool declarations"] --> C["Validate references and permissions"]
  C --> G["Compile routes and subject checks"]
  C --> P["Resolve versioned prompts and config"]
  P --> B["Build private bundle and digest"]
  B --> V["Verify against registry inputs"]
  G --> H["Prepare Helm values and Secret references"]
  V --> H
  H --> K["Render and check ownership"]
  K --> A{"Approved to activate?"}
  A -->|No| X["Keep existing services"]
  A -->|Yes| D["GitOps sync and traffic checks"]
```

Start with the [registration example](https://github.com/yu-min3/kensan-lab/blob/main/apps/agent-platform/registry/example.yaml). A workload needs a dedicated ServiceAccount, immutable image, backend, exact route and explicit caller and model grants. Adding a model alias changes the routing policy. Adding a runtime may also require a new network peer and telemetry trust grant.

The [chart preparation step](https://github.com/yu-min3/kensan-lab/tree/main/charts/agent-platform) validates bundle bytes against the declared dependencies. It emits a private gateway configuration separately from public values. Prompt contents and credentials stay out of Git. Registration creates no Langfuse Agent object. Runs carry their identity into the project.

## F04

**Attribute a score to a release**

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  I["Harness image digest"] --> R["Canonical release bundle"]
  P["Prompt and config contents"] --> R
  T["Tool versions and model settings"] --> R
  R --> H["SHA-256 verified at startup"]
  H --> A["Runtime reports X-Agent-Release"]
  A --> O["Online final observation"]
  A --> E["Experiment checks expected digest"]
  E -->|Mismatch| Stop["Stop further attempts"]
  E -->|Match| S["SDK task observation"]
```

The digest describes declared dependencies. Record the upstream model ID separately because a provider alias can move. An unreported release or model remains unknown. External tool data, session state and remote service behavior can change independently of the digest.

## F05

**Authorize the caller and the runtime independently**

```mermaid
%%{init: {"sequence":{"useMaxWidth":false,"actorMargin":20,"width":120}}}%%
sequenceDiagram
  participant C as Client
  participant G as Gateway
  participant A as Runtime
  participant M as Provider
  C->>G: Agent path + caller JWT
  G->>G: Verify identity and route grant
  G->>A: Forward without caller credentials
  A->>G: Model alias + runtime JWT
  G->>G: Check model and API path
  G->>M: Provider credential
  M-->>G: Inference result
  G-->>A: Model response
  A-->>G: Completed answer
  G-->>C: Answer and trace ID
```

| Listener | Identity and reach | Allowed operation |
|---|---|---|
| 8080 | Projected workload JWT with verified signature, issuer, audience, expiry and subject | Registered Agent paths or permitted model aliases and endpoints |
| 8082 | Restricted Judge worker network peers and a dedicated API key | Chat completions for the configured scoring model |
| 8081 in the earlier lab | Separate internal model listener | Retain during migration until old callers move to 8080 |

A worker that invokes an Agent can use the same JWT contract as an application. The scoring listener supports a key-based LLM connection. [Browser SSO](../auth/index.md) can protect a UI upstream. Keycloak login does not grant a workload model access. The chart creates internal Services and NetworkPolicies, without a browser ingress.

## F06

**Route telemetry by trust and purpose**

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  G["Gateway and internal spans"] --> I["4317 · OTLP gRPC"]
  A["Approved handlers"] --> T["4318 · OTLP HTTP"]
  I --> L["Live metadata"]
  I --> R["Archive projection"]
  T --> L
  T --> R
  T --> E["Evaluation filter"]
  L --> C["Shared Collector → Tempo"]
  R --> Q["Disk queue → RustFS"]
  E --> F["Langfuse OTLP ingestion"]
```

| Branch | Content | Failure boundary |
|---|---|---|
| Live | Operational metadata from both inputs | Bounded memory queue. Inspect the [shared pipeline](../observability/index.md) separately. |
| Raw | Metadata from both inputs, plus permitted masked final content from trusted senders | Disk-backed queue. Capacity exhaustion can still lose data. Replayed exports can duplicate span IDs. |
| Evaluation | Eligible trusted observations, including metadata-only children | Separate export queue. Check delivery and score creation independently. |

Archive and evaluation consent are separate. Trust requires network restrictions and an authorized sender. The [Collector](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/telemetry) selects roles and outcomes, so a new conforming Agent needs no service-name filter. A new span vocabulary needs an explicit mapping. Choose one evaluation overlay per Collector. The legacy overlay understands the earlier demo contract.

## F07

**Keep the span tree and the scoring target distinct**

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  O["Online final turn"] --> R["Agent run"]
  E["Experiment SDK task"] -.->|agent_turn_span_id| B["Runtime turn as child"]
  B --> R
  R --> T["Tool metadata"]
  R --> M["Generation · model and prompt"]
  O -.-> S["Online Judge scores"]
  E -.-> C["Experiment scores"]
```

The two roots illustrate alternative runs. The evaluation projection omits transport spans and retains the IDs of exported spans. A fixed evaluation attaches scores to the SDK task. Gateway spans can sit between the task and runtime turn. Studio reads `agent_turn_span_id` from task metadata, then follows the parent IDs below that runtime turn. Child observations carry no question, answer, tool arguments or results.

## F08

**Evaluate a stored answer online**

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  O["Stored observation"] --> Q{"Online final, success and consent?"}
  Q -->|No| X["Skip online scoring"]
  Q -->|Yes| W["Langfuse Worker"]
  W --> G["Judge listener"]
  G --> M["Scoring model"]
  M -->|Verdict| W
  W --> S["Scores on original observation"]
```

The Worker processes configured rules asynchronously. A missing score may mean pending work, a failed evaluator or an ineligible observation. Re-evaluating a stored answer may invoke the Judge again. It does not ask the Agent to generate another answer.

## F09

**Compare two versions on a fixed dataset**

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  D["Langfuse Dataset at UTC timestamp"] --> H["Verify pages and content hash"]
  H --> A["Baseline experiment"]
  H --> B["Candidate experiment"]
  A --> R["Check actual release on each answer"]
  B --> R
  R --> C["Score the successful SDK tasks"]
  C --> J["Join by comparison and dataset item"]
  J --> U["Check evaluator versions"]
```

The runner executes one experiment per release in sequence. A normal failed request leaves the other cases eligible. A release mismatch stops further inference. A completed runner report confirms code score submission. Judge results can arrive later.

## F10

**Join the evidence by identity**

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  U["Studio server"] -->|GET| I["Experiment items"]
  U -->|GET| S["Scores with subject and details"]
  U -->|GET| G["Observations with model and prompt"]
  I --> P["Pair matching cases"]
  S --> P
  G --> P
  P --> T["Open the scored observation"]
  T -->|Trace ID| L["Tempo"]
  T -->|Trace ID and date| A["Raw archive"]
```

The final two lookups are operator investigations. Studio reads only Langfuse. Use the trace ID together with the observation ID for score attribution. Raw partitions follow UTC upload day. Include adjacent days after a delay and deduplicate on trace and span IDs.

## F11

**Choose the next experiment**

```mermaid
%%{init: {"flowchart":{"useMaxWidth":false,"nodeSpacing":24,"rankSpacing":38}}}%%
flowchart TB
  F["Recurring failure"] --> D["Review and redact a representative case"]
  D --> X["Add an expected result in Langfuse"]
  X --> C["Change one dependency"]
  C --> E["Compare the same snapshot"]
  E --> Q{"Evidence supports rollout?"}
  Q -->|Yes| O["Promote and observe live outcomes"]
  Q -->|No| F
```

[Walk through the comparison](../llmops/evaluation.md) to distinguish missing evidence, a failed answer and a failed evaluator before selecting a change.
