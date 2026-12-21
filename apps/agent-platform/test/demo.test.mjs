import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
const attr = (span, key) =>
  span.attributes.find((item) => item.key === key)?.value;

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
        await setTimeout(reply.interval ?? 10);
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
  const { createDemoServer } = await import("../demo/demo.mjs");
  const { createTurnHandler } = await import("../turn/http.mjs");
  const releaseFile = join(tokenDirectory, "release.json");
  const releaseBytes = JSON.stringify({
    schema: 1,
    agent: "app",
    models: { "lab-small": {} },
    tools: ["search_notes@1"],
    prompts: {
      answer: {
        name: "fixture/answer",
        version: 3,
        type: "text",
        prompt: "Use the synthetic fixture.",
        config: {},
      },
    },
  });
  const releaseDigest = createHash("sha256").update(releaseBytes).digest("hex");
  await writeFile(releaseFile, releaseBytes);
  process.env.AGENT_RELEASE_FILE = releaseFile;
  process.env.AGENT_RELEASE_SHA256 = "0".repeat(64);
  assert.throws(
    () => createDemoServer({ origin: upstream, tokenFile }),
    /Runtime release digest mismatch/,
  );
  process.env.AGENT_RELEASE_SHA256 = releaseDigest;
  t.after(() => {
    delete process.env.AGENT_RELEASE_FILE;
    delete process.env.AGENT_RELEASE_SHA256;
  });
  const key = Buffer.alloc(32, 8);
  const settings = { endpoint: upstream + "/otlp", key };
  const origin = await openOnLoopback(
    createDemoServer({ origin: upstream, tokenFile, settings }),
    t,
  );
  const consentOrigin = await openOnLoopback(
    createDemoServer({
      origin: upstream,
      tokenFile,
      settings: { ...settings, archiveAllowed: true, evaluationAllowed: true },
    }),
    t,
  );

  function send(fixture, options = {}) {
    const { request } = fixture;
    replies = structuredClone(options.replies ?? fixture.upstream);
    requests.length = 0;
    failures.length = 0;
    return fetch((options.origin ?? origin) + request.path, {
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
        (span) =>
          span.spanId === response.headers.get("x-turn-span-id") &&
          span.traceId === traceId,
      );
      if (turn) return turn;
      await setTimeout(10);
    }
    assert.fail("Agent turn was not exported");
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
        const response = await send(fixture);
        await assert.rejects(() => response.text());
        const span = await observeTurn(response);
        assert.deepEqual(attr(span, "lab.outcome"), {
          stringValue: "incomplete",
        });
        assert.equal(attr(span, "lab.body.answer"), undefined);
        assert.equal(attr(span, "lab.eval.answer"), undefined);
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
      assert.equal(attr(span, "lab.body.answer"), undefined);
      assert.equal(attr(span, "lab.eval.answer"), undefined);
      assert.equal(attr(span, "lab.evaluation_allowed")?.boolValue, false);
      assert.equal(span.status.code, fixture.expected.completed ? 1 : 2);
      if (fixture.id === "app-success") {
        assert.equal(response.headers.get("x-agent-release"), releaseDigest);
        assert.equal(
          attr(span, "lab.agent.release").stringValue,
          releaseDigest,
        );
        assert.equal(
          requests[0].body.instructions,
          "Use the synthetic fixture.",
        );
        const children = spans.filter(
          (item) =>
            item.traceId === span.traceId && item.spanId !== span.spanId,
        );
        assert.ok(children.some((item) => item.name === "tool.call"));
        for (const child of children)
          assert.ok(
            child.attributes.every(
              ({ key }) =>
                !key.startsWith("lab.body.") && !key.startsWith("lab.eval."),
            ),
          );
      }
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
    "separate archive and evaluation permission at the sender",
    async () => {
      const fixture = getFixture("app-success");
      const headers = { "x-lab-eval": "opt-in" };
      const sendLocal = (opts) =>
        send(fixture, { origin: consentOrigin, ...opts });
      const evaluated = await sendLocal({ headers });
      await evaluated.json();
      const turn = await observeTurn(evaluated);
      assert.equal(attr(turn, "lab.body_allowed").boolValue, false);
      assert.equal(attr(turn, "lab.evaluation_allowed").boolValue, true);
      assert.equal(
        attr(turn, "lab.eval.answer").stringValue,
        fixture.expected.body.output,
      );
      assert.equal(attr(turn, "lab.body.answer"), undefined);

      const { samples } = await import("../demo/samples.mjs");
      const sample = await sendLocal({
        headers: { "x-lab-eval": "fixture" }, body: { input: samples[0].input },
      });
      await sample.json();
      const sampleTurn = await observeTurn(sample);
      assert.equal(attr(sampleTurn, "lab.purpose").stringValue, "online");
      assert.equal(attr(sampleTurn, "lab.fixture").boolValue, true);
      assert.equal(attr(sampleTurn, "lab.evaluation_allowed").boolValue, true);

      const archived = await sendLocal({
        headers: { "x-lab-archive": "opt-in" },
      });
      await archived.json();
      const archivedTurn = await observeTurn(archived);
      assert.equal(attr(archivedTurn, "lab.body_allowed").boolValue, true);
      assert.equal(
        attr(archivedTurn, "lab.body.answer").stringValue,
        fixture.expected.body.output,
      );
      assert.equal(attr(archivedTurn, "lab.eval.answer"), undefined);
    },
  );

  await t.test(
    "a signed experiment is recorded once; spoofed metadata cannot grant permission",
    async () => {
      const fixture = getFixture("model-success");
      const incoming = "00-" + "1".repeat(32) + "-" + "2".repeat(16) + "-00";
      const forged = await send(fixture, {
        headers: {
          traceparent: incoming,
          "x-lab-role": "child",
          "x-lab-purpose": "experiment",
          "x-lab-evaluation-allowed": "true",
        },
      });
      await forged.json();
      const ordinary = await observeTurn(forged);
      assert.equal(ordinary.name, "agent.turn");
      assert.equal(ordinary.parentSpanId, "2".repeat(16));
      assert.equal(attr(ordinary, "lab.purpose").stringValue, "online");
      assert.equal(attr(ordinary, "lab.evaluation_allowed").boolValue, false);
      assert.equal(requests[0].traceparent.split("-").at(-1), "00");

      const denied = await send(fixture, {
        headers: { traceparent: incoming, "x-turn-delegation": "forged" },
        replies: [],
      });
      assert.equal(denied.status, 403);
      assert.deepEqual(await denied.json(), {
        error: "invalid_turn_delegation",
      });
      assert.equal(requests.length, 0);

      const runner = createTurnHandler({ key });
      const runnerOrigin = await openOnLoopback(
        createServer(async (req, res) => {
          const parent = runner.begin(req, res, {
            input: "synthetic experiment",
            purpose: "experiment",
            evaluationAllowed: true,
          });
          const response = await send(fixture, {
            headers: parent.delegate(fixture.request.path, { forward: true }),
          });
          res.end(await response.headers.get("x-turn-span-id"));
        }),
        t,
      );
      const response = await fetch(runnerOrigin);
      const spanId = await response.text();
      for (
        let count = 0;
        count < 100 && !spans.some((item) => item.spanId === spanId);
        count++
      )
        await setTimeout(10);
      const experiment = spans.find((item) => item.spanId === spanId);
      assert.ok(experiment);
      assert.equal(attr(experiment, "lab.purpose").stringValue, "experiment");
      assert.equal(attr(experiment, "lab.evaluation_allowed").boolValue, true);
      assert.ok(attr(experiment, "lab.eval.answer"));
      assert.equal(attr(experiment, "lab.body.answer"), undefined);
    },
  );

  await t.test(
    "retries share a turn ID and overlapping submissions do not run twice",
    async () => {
      const fixture = getFixture("model-success");
      const headers = { "idempotency-key": "synthetic-retry-id" };
      const rejected = await send(getFixture("model-denied"), { headers });
      await rejected.text();
      const failure = await observeTurn(rejected);
      const first = await send(fixture, { headers });
      await first.text();
      const successful = await observeTurn(first);
      assert.equal(
        attr(failure, "lab.turn.id").stringValue,
        attr(successful, "lab.turn.id").stringValue,
      );
      assert.equal(successful.traceId, failure.traceId);
      const repeated = await send(fixture, { headers, replies: [] });
      assert.equal(repeated.status, 409);
      assert.equal(
        repeated.headers.get("x-turn-id"),
        first.headers.get("x-turn-id"),
      );
      assert.equal(requests.length, 0);

      const incomplete = getFixture("model-interrupted");
      const pendingHeaders = { "idempotency-key": "synthetic-pending-id" };
      const pending = await send(incomplete, { headers: pendingHeaders });
      const collision = await send(incomplete, {
        headers: pendingHeaders,
        replies: [],
      });
      assert.equal(collision.status, 409);
      await assert.rejects(() => pending.text());
      assert.equal((await observeTurn(pending)).status.code, 2);
    },
  );

  await t.test(
    "SSE terminal errors, empty answers and downstream disconnect are unsuccessful",
    async () => {
      const fixture = getFixture("general-success");
      const runSse = (events, end = "done", interval = 10) =>
        send(fixture, {
          replies: [
            {
              ...fixture.upstream[0],
              chunks: events.map(
                (event) => "data: " + JSON.stringify(event) + "\n\n",
              ),
              end,
              interval,
            },
          ],
        });
      for (const events of [
        [{ event: "RunContent", content: "partial" }, { event: "RunError" }],
        [{ event: "RunCompleted", content: " " }],
        [{ event: "RunContent", content: "partial" }],
      ]) {
        const response = await runSse(events);
        await response.text();
        assert.equal((await observeTurn(response)).status.code, 2);
      }
      const partial = await runSse(
        [{ event: "RunCompleted", content: "not delivered" }],
        "disconnect",
      );
      await assert.rejects(() => partial.text());
      assert.equal((await observeTurn(partial)).status.code, 2);
      const disconnected = await runSse(
        [
          { event: "RunContent", content: "first chunk" },
          { event: "RunCompleted", content: "not delivered" },
        ],
        "done",
        200,
      );
      const reader = disconnected.body.getReader();
      assert.match(
        Buffer.from((await reader.read()).value).toString(),
        /first chunk/,
      );
      await reader.cancel();
      const cancelled = await observeTurn(disconnected);
      assert.deepEqual(attr(cancelled, "lab.outcome"), {
        stringValue: "incomplete",
      });
      assert.equal(attr(cancelled, "lab.eval.answer"), undefined);
    },
  );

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
