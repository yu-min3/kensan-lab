import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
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

test(
  "Codex HTTP entry point runs the CLI and SDK protocols",
  { timeout: 12000 },
  async (t) => {
    const temp = await mkdtemp(join(tmpdir(), "agent-platform-codex-fixture-"));
    const cli = join(temp, "codex-cli.mjs");
    const login = join(temp, "login-state.txt");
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
    await writeFile(login, "inactive");
    const unlogged = await send("/agents/codex/run", "Hello");
    assert.equal(unlogged.status, 503);
    assert.equal((await unlogged.json()).error, "codex_login_required");
  },
);
