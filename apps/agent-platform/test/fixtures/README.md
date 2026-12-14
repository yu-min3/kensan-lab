# Synthetic HTTP fixtures

These fixtures cover the prototype API consumed by the demo and the response shapes returned to it. Every prompt, answer, note, identifier and usage count is invented. Compare the migration against the same fixtures before introducing the target invocation contract.

| Family | Demo path | Upstream boundary | Success |
|---|---|---|---|
| Model | `/demo/model` | `/v1/responses` | Responses JSON with output text |
| App Agent | `/demo/app` | `/v1/responses` | Tool call followed by a model answer, returned as App Agent JSON |
| Agno | `/demo/general` | `/agents/general/runs` | SSE containing `RunCompleted` |
| Codex CLI | `/demo/codex` | `/agents/codex/run` | Worker JSON with CLI output |
| Codex SDK | `/demo/sdk` | `/agents/sdk/run` | Worker JSON with SDK output, optional usage and search count |

`http.json` lists the client requests, the response sequence the upstream stub should send and the expected client outcomes. A response's `method` and `path` describe the upstream call the stub must match. The App Agent success case also lists the tool result the second model request should contain. Seed the synthetic note in `notes.json`. Reuse the fixture conversation ID with the first response's cookie to test continuity, and change the cookie to test isolation.

An SSE response is an ordered list of chunks. Join the chunks without inserting delimiters and preserve the fixture's newlines. The interrupted Agno example ends before its completion frame and therefore leaves the turn incomplete even though its HTTP status is 200. For JSON interruption, the stub sends headers and a body prefix, then closes the transport before it finishes the message. The App Agent converts upstream failures to its own 502 response. Agno and Codex forward recognizable upstream error codes. The exact behavior of partial JSON after headers were sent is intentionally represented as an incomplete response.

Run `node --test apps/agent-platform/test/fixtures.test.mjs` to validate the fixture and design anchors. This test checks the contract data itself. Migration tests must run the real HTTP handlers against these fixtures and inspect their results.

See the [system architecture](../../../../docs/architecture/agent-platform/index.md#f00), [invocation sequence](../../../../docs/architecture/agent-platform/index.md#f05) and [completion boundary](../../../../docs/architecture/agent-platform/index.md#f07).
