# Agent Platform trace collection

The Collector implements the live and archive branches in [F06](../../../docs/architecture/agent-platform/index.md#f06). Both branches accept all received spans and use the same metadata allowlist. A new service or span name needs no routing change.

| Input | Live OTLP/gRPC | Raw archive | Optional evaluation |
| --- | --- | --- | --- |
| `otlp/internal` on gRPC 4317 | Metadata | Metadata | — |
| `otlp/trusted` on HTTP 4318 | Metadata | Metadata and opted-in question and answer | Existing eligible demo turns |

The projection keeps trace, span and parent IDs, timing, status code, and selected service, route, model and usage attributes. It drops request headers, URL attributes, status messages and links, and removes queries and fragments from HTTP route and span names. Exception events retain the error type when supplied.

Archive consent is a span attribute named `lab.body_allowed` with the boolean value `true`. The Collector takes this attribute only from the trusted receiver. The archive can then retain `lab.body.question` and `lab.body.answer`. Workloads must scrub sensitive content before setting consent. The Collector also masks recognized credential formats, including bearer tokens, password assignments and private key blocks. Values over 64,000 bytes are replaced, and non-string body values are dropped. Conversation permissions, opt-in flags and other request metadata must be determined by the sending workload after authentication.

The receiver addresses default to loopback. If the Collector runs on another host or pod, expose the trusted listener only to authorized workloads using network policy or an authenticated transport. Keep the trusted listener private to those senders because its body consent and evaluation attributes come from the request payload.

## Run and retain

Use OpenTelemetry Collector Contrib 0.167.0 with `--config collector.yaml`. Pass the following values in the process environment.

| Variable | Purpose |
| --- | --- |
| `LIVE_OTLP_ENDPOINT` | Upstream OTLP/gRPC host and port. TLS is used by default. `LIVE_OTLP_INSECURE=true` allows local plaintext testing. |
| `RAW_S3_ENDPOINT` / `RAW_S3_BUCKET` | S3-compatible endpoint and bucket. The bucket defaults to `kensan-telemetry`. |
| `RAW_S3_REGION` | Region for signing. Defaults to `us-east-1`. |
| `RAW_QUEUE_DIR` | Existing writable directory on a persistent volume. Keep the same volume path and `awss3/raw` exporter ID across restarts. Use a separate queue directory for each replica. |
| `OTEL_INTERNAL_ENDPOINT` / `OTEL_TRUSTED_ENDPOINT` | Listener addresses. Health and metrics addresses are configured by `OTEL_HEALTH_ENDPOINT`, `OTEL_METRICS_HOST` and `OTEL_METRICS_PORT`. |

Provide an S3 writer identity through the AWS SDK credential chain and scope it to writes under `raw/v1/traces/`. Provision the bucket before starting the Collector. Use the bucket administrator to add the rule from [raw-lifecycle.json](raw-lifecycle.json) to the bucket lifecycle configuration, preserving existing rules. RustFS receives gzip-compressed OTLP JSON under `raw/v1/traces/dt=YYYY-MM-DD/`, partitioned by UTC upload date. A trace replayed across midnight may appear under a later date than its event timestamps. In DuckDB, bind the downloaded file path or glob to the parameter in [spans.sql](spans.sql). The query deduplicates exports by trace and span ID.

The Raw exporter queues up to 100,000 spans on disk and retries retryable failures indefinitely. Monitor `otelcol_exporter_queue_size`, `otelcol_exporter_queue_capacity`, `otelcol_exporter_enqueue_failed_spans` and available volume space. A full queue rejects further enqueue attempts. If the sender retries an OTLP export already accepted by another branch, duplicate IDs can occur. The live branch uses its own bounded in-memory queue and can continue exporting during a Raw outage while the Raw queue has capacity.

To carry over existing demo evaluation, add `--config evaluation-compat.yaml` after the main config and provide `EVAL_OTLP_ENDPOINT` and `EVAL_OTLP_AUTHORIZATION` via the environment. Use the destination's OTLP HTTP base URL ending in `/api/public/otel`. The exporter appends `/v1/traces`. Eligible `lab-demo` turns use their own evaluation opt-in and must have a successful HTTP status and a final answer. Their masked input and output are projected to the existing Langfuse attributes. The separate trusted pipeline can support expanded evaluation projections without changing live and Raw routing.

## Verify locally

Run the integration test with `uv run apps/agent-platform/telemetry/test_collector.py --bin-dir <bin-directory>` from the repository root. Use a directory containing `otelcol-contrib` 0.167.0 and `rustfs` 1.0.7. The test starts loopback services with temporary directories and generated credentials. It compares accepted span IDs with both outputs, checks the body permissions and evaluation branch, stops RustFS, kills the Collector, and verifies replay from its disk queue after recovery. The two live sinks use a second Collector with file exporters so the checks can inspect the data delivered over OTLP.
