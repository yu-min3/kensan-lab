#!/usr/bin/env node
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("Synthetic Codex CLI");
} else if (args[0] === "login" && args[1] === "status") {
  const loginState = await readFile(
    process.env.SYNTHETIC_CODEX_LOGIN_FILE,
    "utf8",
  );
  if (loginState === "active") console.log("Logged in using ChatGPT");
  else process.exitCode = 1;
} else {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const input = Buffer.concat(chunks).toString("utf8");
  assert.equal(args[0], "exec");
  assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  const answer = "The training room opens at 09:00.";
  if (!args.includes("--experimental-json")) {
    assert.ok(args.includes("--ephemeral"));
    assert.ok(args.includes("plugins") && args.includes("shell_tool"));
    if (input === "Simulate a CLI failure") process.exitCode = 1;
    else console.log(answer);
  } else {
    assert.ok(args.includes("sandbox_workspace_write.network_access=false"));
    const output = (event) => console.log(JSON.stringify(event));
    const resume = args.includes("resume");
    output({
      type: "thread.started",
      thread_id: resume ? args[args.indexOf("resume") + 1] : randomUUID(),
    });
    if (input.endsWith("Simulate an SDK failure")) {
      output({ type: "turn.failed", error: { message: "synthetic failure" } });
    } else {
      if (resume)
        output({
          type: "item.completed",
          item: { type: "web_search", id: "item-1", query: "training room" },
        });
      output({
        type: "item.completed",
        item: {
          type: "agent_message",
          id: "item-2",
          text: resume ? "Resumed the synthetic conversation." : answer,
        },
      });
      output({
        type: "turn.completed",
        usage: { input_tokens: 8, cached_input_tokens: 0, output_tokens: 10 },
      });
    }
  }
}
