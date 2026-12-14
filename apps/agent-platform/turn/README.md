# HTTP turn recording

A serving runtime records `agent.turn` when it finalizes the response. Demo records its model and App Agent responses locally. For Agno and Codex it forwards the request, leaving the runtime responsible for the final answer. An aggregating application uses the same handler to record its own final answer and to call upstream runtimes as `agent.run` children.

| Response | Successful turn |
| --- | --- |
| JSON | Complete 2xx response with a non-blank answer and successful runtime status |
| Agno SSE | Complete 2xx stream with `RunCompleted`, a non-blank answer, and no terminal error, pause or cancellation |
| Incomplete or failed response | Status metadata only |

`X-Trace-Id`, `X-Turn-Id` and `X-Turn-Span-Id` identify the request's trace and observation. For a pinned App Agent or Agno runtime, `X-Agent-Release` carries the verified SHA-256 of the [release bundle](../release/README.md) used for the answer instructions. An unknown release is omitted. An ordinary HTTP caller needs no telemetry SDK.

## Permissions and forwarding

- `APP_OTLP_HTTP` is the full private OTLP HTTP traces URL. It enables metadata export. Configure the Collector's [trusted receiver](../telemetry/README.md) for application senders.
- Demo lets callers separately request archive storage via `X-Lab-Archive: opt-in` and evaluation via `X-Lab-Eval: opt-in` on supported Agent routes. Operators enable these options through `TURN_ARCHIVE_ALLOWED=true` and `TURN_EVALUATION_ALLOWED=true` independently. Interactive samples are online requests marked with lab.fixture. Only a signed runner can declare an experiment. Direct requests to Agno and Codex send metadata only unless a verified internal context grants permissions.
- A body can be exported only after the final answer completes. The archive uses `lab.body.question` and `lab.body.answer`. Evaluation uses `lab.eval.question` and `lab.eval.answer`. The sender masks recognized credential formats and long fields. Child spans carry no input, output, tool arguments or results. Their `lab.evaluation_allowed` flag permits linking their metadata to an eligible final answer.
- Mount the same private `TURN_DELEGATION_KEY_FILE` with at least 32 bytes of secret material for the workloads allowed to forward or aggregate answers. The Node handler's `turn.delegate(path)` issues a short-lived signed child context. Transparent forwarding uses `{ forward: true }`. Trusted Python callers can use `turn.asgi.delegated_headers` with `role="final"` and `purpose="experiment"` to identify a fixed evaluation. The signature binds the path and trace ID. The final receiving handler uses the propagated W3C parent span ID so the Gateway can insert its own span. An invalid envelope produces HTTP 403.
- A retry reuses the original `Idempotency-Key`. If supplied, the key must be an opaque 16–128 character alphanumeric token that can also contain underscores and hyphens. A signed delegated call defaults to its logical turn ID. Pass a distinct stable `requestId` for each intentionally repeated call to the same upstream route. An in-flight or successful duplicate gets HTTP 409 with the original turn and trace IDs. A failed or incomplete attempt can be retried with its original IDs. The cache is scoped to the serving process and retains up to 4,096 keys for 15 minutes after completion. For retries across replicas or restarts, deployment needs shared idempotency state or a stable routing and lifecycle policy.

The HTTP integration test calls the actual Codex CLI and SDK runtimes with a synthetic executable. It observes one final report and two metadata-only runs in a shared trace after forwarding through an HTTP hop that rewrites the parent span.

```mermaid
flowchart TB
  Report["Report · agent.turn · final"] --> GatewayCLI["CLI request · gateway span"]
  Report --> GatewaySDK["SDK request · gateway span"]
  GatewayCLI --> CLI["Codex CLI · agent.run · child"]
  GatewaySDK --> SDK["Codex SDK · agent.run · child"]
```
