# Agent Playground

The demo serves model, App Agent, Agno and Codex routes through one UI. Model, Agno and Codex calls go to the configured upstream. The App Agent runs its local tool loop and uses the same upstream for inference.

Run the HTTP integration tests from the repository root. They start the demo and a synthetic upstream on loopback and exercise the committed [fixtures](../test/fixtures/README.md).

```sh
node --test apps/agent-platform/test/{demo,fixtures}.test.mjs
```

For an interactive run, point to an authorized upstream and provide the workload token file. The server listens on loopback by default. The default note catalogue contains one synthetic note.

```sh
MODEL_GATEWAY_ORIGIN=http://127.0.0.1:8081 \
  WORKLOAD_TOKEN_FILE=/path/to/workload-token \
  node apps/agent-platform/demo/server.mjs
```

Set `APP_OTLP_HTTP` to export trace metadata and see the returned Trace ID in the UI. The [turn contract](../turn/README.md) describes the separate authorization settings for archive and evaluation bodies and the key shared by the demo proxy and runtimes. The CLI path starts a standalone request. App Agent, Agno and Codex SDK can continue a conversation through a scoped cookie and chat ID.

See [F01](../../../docs/architecture/agent-platform/index.md#f01) and [F05](../../../docs/architecture/agent-platform/index.md#f05) for the planned instrumentation and invocation contracts.
