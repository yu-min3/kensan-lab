import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const load = async relative => JSON.parse(await readFile(new URL(relative, import.meta.url), "utf8"));
const cases = await load("./fixtures/http.json");
const notes = await load("./fixtures/notes.json");

const routes = new Map([
  ["/demo/model", "/v1/responses"],
  ["/demo/app", "/v1/responses"],
  ["/demo/general", "/agents/general/runs"],
  ["/demo/codex", "/agents/codex/run"],
  ["/demo/sdk", "/agents/sdk/run"],
]);

test("each prototype route has success, rejection and interrupted fixtures", () => {
  assert.equal(cases.length, 15);
  assert.equal(new Set(cases.map(fixture => fixture.id)).size, cases.length);
  for (const [path, upstream] of routes) {
    const variants = cases.filter(fixture => fixture.request.path === path);
    assert.deepEqual(variants.map(fixture => fixture.scenario).sort(),
      ["denied", "interrupted", "success"]);
    for (const fixture of variants) {
      assert.equal(fixture.request.method, "POST");
      assert.equal(typeof fixture.request.body.input, "string");
      assert.ok(fixture.upstream.length);
      for (const reply of fixture.upstream) {
        assert.equal(reply.method, "POST");
        assert.equal(reply.path, upstream);
      }
      assert.equal(fixture.expected.completed, fixture.scenario === "success");
    }
  }
});

test("Agno success and interruption differ by a real SSE completion frame", () => {
  for (const { expected, upstream } of cases.filter(({ request, scenario }) => request.path === "/demo/general" && scenario !== "denied")) {
    const reply = upstream[0];
    assert.equal(reply.status, 200);
    const wire = reply.chunks.join("");
    assert.equal(wire, expected.body);
    const events = wire.trimEnd().split(/\r?\n\r?\n/)
      .map(frame => JSON.parse(frame.replace(/^data: /, "")));
    assert.ok(events.some(event => event.event === "RunContent"));
    assert.equal(events.at(-1).event === "RunCompleted", expected.completed);
  }
});

test("the App Agent expects the result generated from the synthetic note", () => {
  const { upstream } = cases.find(fixture => fixture.id === "app-success");
  const [call] = upstream[0].body.output;
  const result = upstream[1].expectInputItem;
  assert.equal(call.name, "search_notes");
  assert.equal(call.call_id, result.call_id);
  assert.equal(result.type, "function_call_output");
  const [{ title, source, excerpt, keywords }] = notes;
  assert.ok(keywords.includes(JSON.parse(call.arguments).query));
  assert.deepEqual(result.output, [{ title, source, excerpt }]);
});

test("Codex CLI and SDK fixtures retain their distinct response contracts", () => {
  const cli = cases.find(fixture => fixture.id === "codex-success").expected.body;
  const sdk = cases.find(fixture => fixture.id === "sdk-success").expected.body;
  assert.deepEqual(Object.keys(cli).sort(), ["output", "worker"]);
  assert.equal(sdk.output, cli.output);
  assert.equal(typeof sdk.webSearches, "number");
  assert.ok(Number.isInteger(sdk.usage.total_tokens));
});

test("all public figure anchors are unique and renderable", async () => {
  const doc = await readFile(new URL("../../../docs/architecture/agent-platform/index.md", import.meta.url), "utf8");
  const nav = await readFile(new URL("../../../mkdocs.yml", import.meta.url), "utf8");
  const figures = [...doc.matchAll(/^## (F\d{2})\n\n\*\*.+\*\*\n\n```mermaid$/gm)].map(match => match[1].toLowerCase());
  assert.deepEqual(figures, Array.from({ length: 12 }, (_, index) => "f" + String(index).padStart(2, "0")));
  assert.match(nav, /architecture\/agent-platform\/index\.md/);
});
