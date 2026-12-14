# Agent runtimes

These adapters serve the prototype paths documented in [F05](../../../docs/architecture/agent-platform/index.md#f05) and [F07](../../../docs/architecture/agent-platform/index.md#f07).

| Runtime | HTTP boundary | Conversation state |
|---|---|---|
| Agno | `POST /agents/general/runs` with form fields `message`, `session_id`, `user_id`, and `stream=true` | AgentOS uses the configured SQLite file and reads recent runs from the requested session |
| Codex CLI | `POST /agents/codex/run` with JSON `input` | One ephemeral CLI run per request |
| Codex SDK | `POST /agents/sdk/run` with JSON `input` and a scoped `X-Lab-Session` | Recent threads stay in process memory and use the configured Codex login |

The adapters are intended for use behind the Gateway. The demo derives conversation scopes before sending requests to these runtimes. Start local processes on loopback. The next deployment step owns network access and workload identity.

## Agno

Use Python 3.12 and the locked requirements. Set `MODEL_GATEWAY_URL` to the Gateway URL including the API prefix, `WORKLOAD_TOKEN_FILE` to the workload token file, and `AGNO_DB_PATH` to the writable SQLite location. Agno rereads the token for each upstream request. It uses a synthetic note by default and accepts a JSON catalogue via `AGNO_NOTES_FILE`.

The runtime exports OpenInference and FastAPI metadata when the gRPC OTLP endpoint is configured. The [HTTP turn handler](../turn/README.md) exports the final turn or delegated child run to the configured `APP_OTLP_HTTP` endpoint. Set `AGENT_RELEASE_FILE` and `AGENT_RELEASE_SHA256` to use the verified General answer prompt from a pinned bundle.

```sh
python3.12 -m venv /path/to/venv
/path/to/venv/bin/pip install -r apps/agent-platform/runtime/agno/requirements.txt
/path/to/venv/bin/python apps/agent-platform/test/agno_runtime_test.py
/path/to/venv/bin/python -m uvicorn server:app \
  --app-dir apps/agent-platform/runtime/agno --host 127.0.0.1 --port 8000
```

## Codex

The worker checks the CLI login status under the account running it. Configure that login separately in the target environment. Both paths use the pinned CLI in read-only mode. The worker reports a missing login as HTTP 503. It uses a synthetic note by default and accepts a JSON catalogue via `CODEX_NOTES_FILE`.

```sh
npm ci --prefix apps/agent-platform/runtime/codex
node --test apps/agent-platform/test/codex-runtime.test.mjs
node apps/agent-platform/runtime/codex/server.mjs
```

The tests exercise the real AgentOS app and the real Codex SDK using synthetic upstream responses and JSONL events. The Codex test installs no account credentials. It passes a temporary executable as the SDK's CLI, exercising process and thread behavior without external inference.
