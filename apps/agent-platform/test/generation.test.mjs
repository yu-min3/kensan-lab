import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { appRun } from "../demo/app-agent.mjs";

test("a two-stage turn links only the prompts it executed", async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    requests.push(JSON.parse(body));
    const output = requests.length === 1
      ? [{ type: "function_call", name: "search_notes", arguments: '{"query":"room"}', call_id: "sample" }]
      : [{ content: [{ type: "output_text", text: "synthetic output" }] }];
    res.end(JSON.stringify({ model: "actual-model", output }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const spans = [];
  const result = await appRun({
    session: "test-only", input: "private question", signal: new AbortController().signal,
    origin: "http://127.0.0.1:" + server.address().port, jwt: "fixture",
    turns: { async record(rows) { spans.push(...rows); } },
    turn: { id: "test", traceId: "1".repeat(32), spanId: "2".repeat(16),
      purpose: "online", evaluationAllowed: true, traceparent: "00-" + "1".repeat(32) + "-" + "2".repeat(16) + "-01" },
    release: {digest: "a".repeat(64), config: {
      models: {"lab-small": {}}, tools: ["search_notes@1"],
      prompts: {
        plan: { type: "text", name: "app/plan", version: 2, prompt: "first instruction" },
        answer: { type: "text", name: "app/answer", version: 3, prompt: "last instruction" },
      }
    }},
  });
  assert.equal(result.status, 200);
  assert.deepEqual(requests.map(r => r.instructions), ["first instruction", "last instruction"]);
  assert.deepEqual(spans.map(s => s.name), ["agent.run", "model.call", "tool.call", "model.call"]);
  const attrs = (span) => Object.fromEntries(span.attributes.map(a => [a.key, a.value]));
  for (const child of spans.slice(1)) {
    assert.equal(child.parentSpanId, spans[0].spanId);
    assert.equal(attrs(child)["lab.role"].stringValue, "child");
    assert.equal(attrs(child)["lab.evaluation_allowed"].boolValue, true);
  }
  assert.equal(attrs(spans[2])["lab.prompt.version"], undefined);
  for (const [i, name, v] of [[1, "app/plan", 2], [3, "app/answer", 3]]) {
    assert.equal(attrs(spans[i])["lab.prompt.name"].stringValue, name);
    assert.equal(Number(attrs(spans[i])["lab.prompt.version"].intValue), v);
    assert.equal(attrs(spans[i])["gen_ai.response.model"].stringValue, "actual-model");
  }
  assert.doesNotMatch(JSON.stringify(spans), /private question|instruction|synthetic output/);
});
