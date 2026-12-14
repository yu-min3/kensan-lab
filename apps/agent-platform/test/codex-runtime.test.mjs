import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout } from "node:timers/promises";
import { createTurnHandler } from "../turn/http.mjs";
import { createDemoServer } from "../demo/demo.mjs";
import {
  chmod,
  copyFile,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { test } from "node:test";

const fixtures = JSON.parse(
  await readFile(new URL("./fixtures/http.json", import.meta.url)),
);
const fakeCli = new URL("./fixtures/codex-cli.mjs", import.meta.url);
const entry = new URL("../runtime/codex/server.mjs", import.meta.url);

async function listen(server, t) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return "http://127.0.0.1:" + server.address().port;
}

const string = (span, key) =>
  span.attributes.find((item) => item.key === key)?.value.stringValue;
const bool = (span, key) =>
  span.attributes.find((item) => item.key === key)?.value.boolValue;

test(
  "Codex HTTP entry point runs the CLI and SDK protocols",
  { timeout: 12000 },
  async (t) => {
    const temp = await mkdtemp(join(tmpdir(), "agent-platform-codex-fixture-"));
    const cli = join(temp, "codex-cli.mjs");
    const login = join(temp, "login-state.txt");
    const keyFile = join(temp, "turn-key");
    const key = Buffer.alloc(32, 3);
    await writeFile(keyFile, key, { mode: 0o600 });
    const received = [];
    const collector = await listen(
      createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        for (const resource of JSON.parse(Buffer.concat(chunks)).resourceSpans)
          for (const scope of resource.scopeSpans)
            received.push(...scope.spans);
        res.end("{}");
      }),
      t,
    );
    const endpoint = collector + "/v1/traces";

    async function waitFor(traceId, count) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const spans = received.filter((span) => span.traceId === traceId);
        if (spans.length >= count) return spans;
        await setTimeout(10);
      }
      assert.fail("Missing OTLP export for " + traceId);
    }
    await copyFile(fakeCli, cli);
    await chmod(cli, 0o700);
    await writeFile(login, "active");
    const worker = spawn(process.execPath, [fileURLToPath(entry)], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        CODEX_CLI_PATH: cli,
        CODEX_NOTES_FILE: fileURLToPath(
          new URL("./fixtures/notes.json", import.meta.url),
        ),
        CODEX_WORKER_PORT: "0",
        CODEX_WORKER_HOST: "127.0.0.1",
        SYNTHETIC_CODEX_LOGIN_FILE: login,
        APP_OTLP_HTTP: endpoint,
        TURN_DELEGATION_KEY_FILE: keyFile,
        TURN_ARCHIVE_ALLOWED: "true",
        TURN_EVALUATION_ALLOWED: "true",
      },
    });
    t.after(async () => {
      if (worker.exitCode === null && worker.signalCode === null) {
        const stopped = once(worker, "exit");
        worker.kill();
        await stopped;
      }
      await rm(temp, { recursive: true, force: true });
    });
    let stderr = "";
    worker.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    const lines = createInterface({ input: worker.stdout });
    let port;
    for await (const line of lines) {
      const ready = /^Codex runtime listening on 127\.0\.0\.1:(\d+)$/.exec(
        line,
      );
      if (ready) {
        port = Number(ready[1]);
        break;
      }
    }
    assert.ok(port, stderr);
    const origin = `http://127.0.0.1:${port}`;
    const session = "a".repeat(64);
    const send = (path, input, chat) =>
      fetch(origin + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(chat ? { "x-lab-session": chat } : {}),
        },
        body: JSON.stringify({ input }),
      });

    const health = await fetch(origin + "/health");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { version: "Synthetic Codex CLI" });
    for (const id of ["codex-success", "sdk-success"]) {
      const fixture = fixtures.find((entry) => entry.id === id);
      const response = await send(
        fixture.upstream[0].path,
        fixture.request.body.input,
        session,
      );
      assert.equal(response.status, fixture.expected.status);
      const [turn] = await waitFor(response.headers.get("x-trace-id"), 1);
      assert.equal(turn.name, "agent.turn");
      assert.equal(string(turn, "lab.role"), "final");
      assert.equal(string(turn, "lab.outcome"), "success");
      assert.equal(string(turn, "lab.agent.release"), undefined);
      assert.equal(bool(turn, "lab.body_allowed"), false);
      assert.equal(bool(turn, "lab.evaluation_allowed"), false);
      assert.equal(string(turn, "lab.eval.answer"), undefined);
      const { worker: version, ...result } = await response.json();
      const { worker: syntheticVersion, ...expected } = fixture.expected.body;
      assert.deepEqual(result, expected);
      if (id === "sdk-success")
        assert.match(version, /^Codex SDK \d+\.\d+\.\d+$/);
      else assert.equal(version, syntheticVersion);
    }
    const followUp = await send("/agents/sdk/run", "Continue", session);
    assert.equal(followUp.status, 200);
    const resumed = await followUp.json();
    assert.equal(resumed.output, "Resumed the synthetic conversation.");
    assert.equal(resumed.webSearches, 1);
    const another = await send("/agents/sdk/run", "Continue", "b".repeat(64));
    assert.equal(another.status, 200);
    assert.equal(
      (await another.json()).output,
      "The training room opens at 09:00.",
    );
    const invalid = await send("/agents/sdk/run", "Continue", "bad-id");
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: "invalid_session" });
    for (const [path, command] of [
      ["/agents/codex/run", "Simulate a CLI failure"],
      ["/agents/sdk/run", "Simulate an SDK failure"],
    ]) {
      const failure = await send(path, command, session);
      assert.equal(failure.status, 502);
      assert.deepEqual(await failure.json(), {
        error: "codex_execution_failed",
      });
    }
    await t.test(
      "aggregation records two child Runs and a single final answer",
      async () => {
        const report = createTurnHandler({
          endpoint,
          key,
          service: "fixture-report",
        });
        const gatewayIds = ["a".repeat(16), "b".repeat(16)];
        const gateway = await listen(
          createServer(async (req, res) => {
            const headers = { ...req.headers };
            delete headers.host;
            const parts = headers.traceparent.split("-");
            parts[2] = gatewayIds[req.url === "/agents/codex/run" ? 0 : 1];
            headers.traceparent = parts.join("-");
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const upstream = await fetch(origin + req.url, {
              method: "POST",
              headers,
              body: Buffer.concat(chunks),
            });
            res.writeHead(upstream.status);
            res.end(await upstream.text());
          }),
          t,
        );
        const aggregate = await listen(
          createServer(async (req, res) => {
            const turn = report.begin(req, res, {
              agent: "report",
              input: "Compose a report",
              evaluationAllowed: true,
            });
            if (turn.reject) return res.writeHead(turn.reject).end();
            const parts = [];
            for (const path of ["/agents/codex/run", "/agents/sdk/run"]) {
              const response = await fetch(gateway + path, {
                method: "POST",
                headers: {
                  ...turn.delegate(path),
                  "Content-Type": "application/json",
                  "X-Lab-Session": "c".repeat(64),
                },
                body: JSON.stringify({
                  input: "When does the training room open?",
                }),
              });
              const { output } = await response.json();
              if (!response.ok) return res.writeHead(response.status).end();
              parts.push(output);
            }
            turn.output = "Report: " + parts.join(" ");
            res.end(turn.output);
          }),
          t,
        );
        const request = {
          method: "POST",
          headers: { "Idempotency-Key": "fixture-report-id" },
        };
        const result = await fetch(aggregate, request);
        assert.equal(result.status, 200);
        const output = await result.text();
        const spans = await waitFor(result.headers.get("x-trace-id"), 3);
        const finals = spans.filter((span) => span.name === "agent.turn");
        assert.equal(finals.length, 1);
        assert.equal(string(finals[0], "lab.eval.answer"), output);
        assert.equal(string(finals[0], "lab.outcome"), "success");
        assert.equal(string(finals[0], "lab.role"), "final");
        assert.equal(
          string(finals[0], "lab.turn.id"),
          result.headers.get("x-turn-id"),
        );
        const children = spans.filter((span) => span.name === "agent.run");
        assert.deepEqual(
          children.map((span) => string(span, "lab.agent.id")).sort(),
          ["codex", "sdk"],
        );
        for (const child of children) {
          assert.equal(string(child, "lab.role"), "child");
          assert.equal(
            string(child, "lab.turn.id"),
            result.headers.get("x-turn-id"),
          );
          assert.equal(bool(child, "lab.evaluation_allowed"), true);
          assert.equal(bool(child, "lab.body_allowed"), false);
          assert.ok(
            child.attributes.every(
              ({ key }) => !/^lab\.(body|eval)\./.test(key),
            ),
          );
          assert.ok(gatewayIds.includes(child.parentSpanId));
        }
        const replay = await fetch(aggregate, request);
        assert.equal(replay.status, 409);
        assert.equal(
          replay.headers.get("x-turn-id"),
          result.headers.get("x-turn-id"),
        );
        assert.equal(
          received.filter(
            (span) => span.traceId === result.headers.get("x-trace-id"),
          ).length,
          3,
        );
      },
    );

    await t.test(
      "the demo proxy records one provider final and links feedback to it",
      async () => {
        const tokenFile = join(temp, "workload-token");
        await writeFile(tokenFile, "synthetic-test-token");
        const demo = await listen(
          createDemoServer({
            origin,
            tokenFile,
            settings: { endpoint, key },
          }),
          t,
        );
        const response = await fetch(demo + "/demo/codex", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ input: "When does the training room open?" }),
        });
        assert.equal(response.status, 200);
        await response.json();
        const traceId = response.headers.get("x-trace-id");
        const spans = await waitFor(traceId, 2);
        const finals = spans.filter((span) => span.name === "agent.turn");
        assert.equal(finals.length, 1);
        assert.equal(
          string(finals[0], "lab.turn.id"),
          response.headers.get("x-turn-id"),
        );
        assert.equal(response.headers.get("x-turn-span-id"), finals[0].spanId);
        const feedback = await fetch(demo + "/demo/feedback", {
          method: "POST",
          headers: {
            "X-Feedback-Key": response.headers.get("x-feedback-key"),
            "X-Rating": "up",
          },
        });
        assert.equal(feedback.status, 204);
        const events = await waitFor(traceId, 3);
        assert.equal(
          events.find((span) => span.name === "demo.feedback").parentSpanId,
          finals[0].spanId,
        );
      },
    );

    await writeFile(login, "inactive");
    const unlogged = await send("/agents/codex/run", "Hello");
    assert.equal(unlogged.status, 503);
    assert.equal((await unlogged.json()).error, "codex_login_required");
  },
);
