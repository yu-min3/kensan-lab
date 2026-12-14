import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";

const fixtures = JSON.parse(
  await readFile(new URL("./fixtures/http.json", import.meta.url)),
);
const getFixture = (id) => {
  const fixture = fixtures.find((entry) => entry.id === id);
  assert.ok(fixture, id);
  return fixture;
};

async function openOnLoopback(server, t) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function collect(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

test("prototype demo and App Agent HTTP contract", async (t) => {
  const tokenDirectory = await mkdtemp(
    join(tmpdir(), "agent-platform-fixtures-"),
  );
  t.after(() => rm(tokenDirectory, { recursive: true, force: true }));
  const tokenFile = join(tokenDirectory, "workload-token");
  await writeFile(tokenFile, "synthetic-test-token", { mode: 0o600 });

  const spans = [];
  const requests = [];
  const failures = [];
  let replies = [];
  const stub = createServer(async (req, res) => {
    try {
      const body = await collect(req);
      if (req.url === "/otlp") {
        const payload = JSON.parse(body);
        for (const resource of payload.resourceSpans) {
          for (const scope of resource.scopeSpans) spans.push(...scope.spans);
        }
        res.writeHead(200).end("{}");
        return;
      }
      const reply = replies.shift();
      assert.ok(reply, `unexpected upstream request: ${req.url}`);
      assert.equal(req.url, reply.path);
      assert.equal(req.method, reply.method);
      assert.equal(req.headers.authorization, "Bearer synthetic-test-token");
      const parsedBody = req.headers["content-type"].includes(
        "application/json",
      )
        ? JSON.parse(body)
        : Object.fromEntries(new URLSearchParams(body));
      requests.push({
        path: req.url,
        body: parsedBody,
        traceparent: req.headers.traceparent,
      });
      if (reply.expectInputItem) {
        const { output, ...expected } = reply.expectInputItem;
        const callResult = parsedBody.input.find(
          (item) => item.type === "function_call_output",
        );
        assert.deepEqual(callResult, {
          ...expected,
          output: JSON.stringify(output),
        });
      }
      res.writeHead(reply.status, reply.headers);
      if (!reply.chunks) {
        res.end(JSON.stringify(reply.body));
        return;
      }
      for (const chunk of reply.chunks) {
        res.write(chunk);
        await setTimeout(10);
      }
      if (reply.end === "disconnect") res.destroy();
      else res.end();
    } catch (error) {
      failures.push(error);
      if (res.headersSent) res.destroy();
      else res.writeHead(500).end("{}");
    }
  });
  const upstream = await openOnLoopback(stub, t);
  const oldEndpoint = process.env.APP_OTLP_HTTP;
  process.env.APP_OTLP_HTTP = upstream + "/otlp";
  t.after(() => {
    if (oldEndpoint === undefined) delete process.env.APP_OTLP_HTTP;
    else process.env.APP_OTLP_HTTP = oldEndpoint;
  });
  const { createDemoServer } = await import("../demo/demo.mjs");
  const origin = await openOnLoopback(
    createDemoServer({ origin: upstream, tokenFile }),
    t,
  );

  function send(fixture, options = {}) {
    const { request } = fixture;
    replies = structuredClone(options.replies ?? fixture.upstream);
    requests.length = 0;
    failures.length = 0;
    return fetch(origin + request.path, {
      method: request.method,
      headers: { ...request.headers, ...options.headers },
      body: JSON.stringify(options.body ?? request.body),
    });
  }

  async function observeTurn(response) {
    const traceId = response.headers.get("x-trace-id");
    assert.match(traceId, /^[a-f0-9]{32}$/);
    for (let count = 0; count < 100; count += 1) {
      const turn = spans.find(
        (span) => span.name === "demo.turn" && span.traceId === traceId,
      );
      if (turn) return turn;
      await setTimeout(10);
    }
    assert.fail("demo.turn was not exported");
  }

  await t.test(
    "serves playground and its shared styles on loopback",
    async () => {
      const page = await fetch(origin);
      assert.equal(page.status, 200);
      assert.match(await page.text(), /Agent Playground/);
      for (const [path, type] of [
        ["/playground.mjs", "text/javascript"],
        ["/design-tokens.css", "text/css"],
      ]) {
        const resource = await fetch(origin + path);
        assert.equal(resource.status, 200);
        assert.match(resource.headers.get("content-type"), new RegExp(type));
        await resource.text();
      }
    },
  );

  for (const fixture of fixtures) {
    await t.test(fixture.id, async () => {
      if (fixture.expected.transport === "incomplete") {
        await assert.rejects(async () => (await send(fixture)).text());
        assert.deepEqual(failures, []);
        assert.equal(replies.length, 0);
        return;
      }
      const response = await send(fixture);
      assert.equal(response.status, fixture.expected.status);
      const body =
        typeof fixture.expected.body === "string"
          ? await response.text()
          : await response.json();
      assert.deepEqual(body, fixture.expected.body);
      const span = await observeTurn(response);
      const answer = span.attributes.find(
        ({ key }) => key === "lab.body.answer",
      );
      assert.equal(Boolean(answer), fixture.expected.completed);
      if (!fixture.expected.completed) assert.equal(span.status.code, 2);
      assert.deepEqual(failures, []);
      assert.equal(replies.length, 0);
      assert.ok(
        requests.every((request) =>
          request.traceparent.startsWith("00-" + span.traceId + "-"),
        ),
      );
    });
  }

  await t.test(
    "App Agent history follows the ownership cookie and chat ID",
    async () => {
      const fixture = getFixture("app-success");
      const first = await send(fixture);
      assert.equal(first.status, 200);
      const cookie = first.headers.get("set-cookie").split(";")[0];
      await first.json();
      const question = { input: "Please repeat the opening time." };
      const nextResponse = { ...fixture.upstream[1] };
      delete nextResponse.expectInputItem;
      const followUp = async (headers) => {
        const result = await send(fixture, {
          headers,
          body: question,
          replies: [nextResponse],
        });
        assert.equal(result.status, 200);
        await result.json();
        assert.deepEqual(failures, []);
        assert.equal(replies.length, 0);
        return requests[0].body.input;
      };
      assert.deepEqual(await followUp({ cookie }), [
        { role: "user", content: fixture.request.body.input },
        { role: "assistant", content: fixture.expected.body.output },
        { role: "user", content: question.input },
      ]);
      const isolated = [{ role: "user", content: question.input }];
      assert.deepEqual(await followUp({}), isolated);
      assert.deepEqual(
        await followUp({
          cookie,
          "x-chat-id": "87654321-4321-1234-8812-cba987654321",
        }),
        isolated,
      );
    },
  );
});
