# Agent Platform

This page describes the target architecture. The [synthetic contract fixtures](https://github.com/yu-min3/kensan-lab/tree/main/apps/agent-platform/test/fixtures) describe the existing prototype's HTTP boundaries. Implementation PRs refer to the figure IDs on this page. Application code and synthetic inputs live under `apps/agent-platform/`. Shared architecture lives here. Delivery configuration follows the [GitOps architecture](../argocd.md).

## F00

**Architecture**

```mermaid
flowchart TB
  Git[Git and image registry] --> Delivery[GitOps delivery]
  Prompts[Langfuse Prompts] --> Delivery
  Delivery --> Gateway[agentgateway]
  Delivery --> Runtime[Agent runtimes]
  App[Application or worker] --> Gateway
  Gateway --> |Agent request| Runtime
  Runtime --> |Model request| Gateway
  Gateway --> Provider[Model provider]
  Gateway --> Collector[OpenTelemetry Collector]
  Runtime --> Collector
  Collector --> Tempo[Tempo]
  Collector --> Archive[Raw trace archive]
  Collector --> Langfuse[Langfuse observations and scores]
  Runner[Experiment runner] --> Gateway
  Runner --> Langfuse
  Langfuse --> UI[Read-only evaluation UI]
```

## F01

**Instrumentation ownership**

```mermaid
flowchart TB
  App[Client sends ordinary HTTP] --> Gateway[Gateway records request telemetry]
  Gateway --> Provider[Serving runtime processes the turn]
  Provider --> Decision{Who completes the answer?}
  Decision --> |Serving runtime| Direct[Serving handler records final turn]
  Decision --> |Aggregating application| Child[Serving handler records child run]
  Child --> Aggregate[Aggregation handler records final turn]
  Direct --> Eval[One eligible final turn]
  Aggregate --> Eval
```

## F02

**Prompt versions and Agent runs**

```mermaid
flowchart TB
  P[Langfuse Prompt version] --> Lock[Pin name, numeric version and config]
  Lock --> R[Agent executes a pinned release]
  R --> G[Generation records the actual Prompt link]
  R --> T[Tool records the implementation version]
  R --> E[Score links to the final observation]
```

## F03

**Registration and activation**

```mermaid
flowchart TB
  D[Agent, Model and Caller declarations] --> V[Validate references, paths and permissions]
  V --> M[Compose deployment and route configuration]
  M --> K[GitOps sync]
  K --> H{Readiness and allow or deny checks}
  H --> |Pass| P[Publish client route]
  H --> |Fail| R[Restore previous revision]
```

## F04

**Release attribution**

```mermaid
flowchart TB
  I[Image digest, Prompt versions, tools and model settings] --> R[Derive release identifier]
  R --> A[Runtime reports the release actually used]
  A --> O[Online observation with Agent and release]
  A --> E[Experiment item with Agent and release]
  O --> S[Score on the evaluated observation]
  E --> S
```

## F05

**Invocation and authorization**

```mermaid
sequenceDiagram
  participant C as Client workload
  participant G as Gateway
  participant A as Agent runtime
  participant M as Model provider
  C->>G: Workload JWT and Agent request
  G->>G: Authorize subject, method and path
  G->>A: Authorized request
  A->>G: Runtime JWT and model request
  G->>G: Authorize runtime and model
  G->>M: Request with provider credential
  M-->>G: Inference result
  G-->>A: Inference result
  A-->>G: Agent result
  G-->>C: Agent result
```

The fixed-key compatibility listener exposes only the configured scoring model. A rejected request stops at the gateway.

## F06

**Trace routing**

```mermaid
flowchart TB
  A[Common handler records eligible turn and children] --> |OTLP HTTP| T[Trusted ingress]
  G[Gateway and internal instrumentation] --> |OTLP gRPC| I[Internal ingress]
  T --> L[Live metadata to Tempo]
  I --> L
  T --> R[Redacted archive with durable queue]
  I --> R
  T --> E[Opt-in evaluation projection]
  E --> F[Langfuse]
```

## F07

**Trace hierarchy**

```mermaid
flowchart TB
  W[Final turn] --> G[Gateway span]
  G --> A[Agent run]
  A --> T[Tool observation]
  A --> M[Generation with Prompt link]
  W --> S[Single scoring target]
```

## F08

**Online evaluation**

```mermaid
flowchart TB
  O[Stored final answer] --> E{Online, successful and evaluation allowed?}
  E --> |Yes| W[Langfuse Worker runs configured evaluators]
  W --> M[Gateway scoring model]
  M --> S[Scores linked to original observation]
  E --> |No| X[Excluded from online scoring]
```

## F09

**Fixed evaluation**

```mermaid
flowchart TB
  D[Read and pin Langfuse Dataset snapshot] --> R[Run the same items against each release]
  R --> A[Experiment for baseline]
  R --> B[Experiment for candidate]
  A --> J[Link observations and scores to items]
  B --> J
  J --> C[Compare by Dataset version and Item ID]
```

## F10

**Observation and investigation**

```mermaid
flowchart TB
  U[Evaluation UI] --> |GET| L[Langfuse API]
  L --> S[Score and evaluated observation]
  S --> |Trace ID| T[Tempo investigation]
  S --> |Trace ID and UTC date| R[Long-term archive investigation]
```

## F11

**Improvement loop**

```mermaid
flowchart TB
  S[Identify a recurring failure] --> D[Add a verified, synthetic or redacted Dataset case]
  D --> C[Change one relevant dependency]
  C --> E[Compare pinned releases on the same Dataset]
  E --> O[Promote candidate and observe live outcomes]
  O --> S
```
