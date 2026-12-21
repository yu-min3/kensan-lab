import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { readPrompt } from "../../demo/prompt.mjs";
import { createTurnHandler, turnSettings } from "../../turn/http.mjs";

const run = promisify(execFile);
const threadOptions = {
  sandboxMode: "read-only",
  skipGitRepoCheck: true,
  approvalPolicy: "never",
  webSearchMode: "live",
  networkAccessEnabled: false,
};

export async function createCodexWorker({
  cli,
  sdk,
  sdkVersion,
  cwd = tmpdir(),
  settings = turnSettings(),
}) {
  const { stdout } = await run(cli, ["--version"]);
  const version = stdout.trim();
  const threads = new Map();
  const turns = createTurnHandler({ ...settings, service: "codex-worker" });
  let busy = false;

  async function sdkTurn(session, input) {
    if (!/^[a-f0-9]{64}$/.test(session || "")) {
      return { error: "invalid_session" };
    }
    const now = Date.now();
    for (const [key, value] of threads) {
      if (now - value.used > 30 * 60 * 1000) threads.delete(key);
    }
    const thread =
      threads.get(session)?.thread ??
      sdk.startThread({ ...threadOptions, workingDirectory: cwd });
    const localDate = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Tokyo",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date());
    const turn = await thread.run(
      `[現在の日本時間: ${localDate} JST]\n${input}`,
      {
        signal: AbortSignal.timeout(85000),
      },
    );
    if (!turn.finalResponse) throw new Error("empty answer");
    threads.delete(session);
    threads.set(session, { thread, used: Date.now() });
    if (threads.size > 64) threads.delete(threads.keys().next().value);
    const webSearches = new Set(
      turn.items
        .filter((item) => item.type === "web_search")
        .map((item) => item.call_id ?? item.id),
    ).size;
    return {
      worker: `Codex SDK ${sdkVersion}`,
      output: turn.finalResponse,
      webSearches,
      usage: turn.usage
        ? { total_tokens: turn.usage.input_tokens + turn.usage.output_tokens }
        : undefined,
    };
  }

  async function cliTurn(input) {
    const job = run(
      cli,
      [
        "exec",
        "--ephemeral",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--disable",
        "apps",
        "--disable",
        "plugins",
        "--disable",
        "shell_tool",
        "--disable",
        "unified_exec",
        "-",
      ],
      {
        cwd,
        timeout: 85000,
        killSignal: "SIGKILL",
        maxBuffer: 262144,
      },
    );
    job.child.stdin.on("error", () => {});
    job.child.stdin.end(input);
    const { stdout: output } = await job;
    return { worker: version, output: output.trim() };
  }

  return createServer(async (req, res) => {
    const reply = (status, value) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.url === "/health") return reply(200, { version });
    const useSDK = req.url === "/agents/sdk/run";
    if (req.method !== "POST" || (!useSDK && req.url !== "/agents/codex/run")) {
      return reply(404, {});
    }
    let input;
    try {
      const prompt = await readPrompt(req);
      if (prompt.error) return reply(prompt.status, { error: prompt.error });
      input = prompt.input;
    } catch {
      if (!res.destroyed) return reply(400, { error: "invalid_input" });
      return;
    }
    const session = useSDK ? req.headers["x-lab-session"] : undefined;
    const turn = turns.begin(req, res, {
      agent: useSDK ? "sdk" : "codex",
      input,
      session: /^[a-f0-9]{64}$/.test(session || "") ? session : undefined,
      scope: session,
    });
    if (turn.reject) return reply(turn.reject, { error: turn.error });
    if (busy) return reply(429, { error: "busy" });
    busy = true;
    try {
      const login = await run(cli, ["login", "status"], {
        timeout: 5000,
      }).catch((error) => {
        if (error.code === 1) return { stdout: "", stderr: "" };
        throw error;
      });
      if (!/logged in using chatgpt/i.test(login.stdout + login.stderr)) {
        return reply(503, { worker: version, error: "codex_login_required" });
      }
      const result = await (useSDK ? sdkTurn(session, input) : cliTurn(input));
      turn.output = result.output;
      turn.worker = result.worker;
      return reply(result.error ? 400 : 200, result);
    } catch {
      turn.failed = true;
      return reply(502, { error: "codex_execution_failed" });
    } finally {
      busy = false;
    }
  });
}
