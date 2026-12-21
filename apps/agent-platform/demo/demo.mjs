import {
  createTurnHandler,
  observeStream,
  turnSettings,
} from "../turn/http.mjs";
import { loadRelease } from "../release/load.mjs";
import { appRun } from "./app-agent.mjs";
import { readPrompt } from "./prompt.mjs";
import http from "node:http";
import { samples } from "./samples.mjs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

const pages = new Map([
  ["/", ["index.html", "text/html"]],
  ["/playground.mjs", ["playground.mjs", "text/javascript"]],
  ["/samples.mjs", ["samples.mjs", "text/javascript"]],
  ["/playground.css", ["playground.css", "text/css"]],
  [
    "/design-tokens.css",
    ["../../../packages/design-tokens/tokens.css", "text/css"],
  ],
]);
const routes = new Map([
  ["/demo/sdk", "/agents/sdk/run"],
  ["/demo/app", "app"],
  ["/agents/app/runs", "app"],
  ["/demo/general", "/agents/general/runs"],
  ["/demo/model", "/v1/responses"],
  ["/demo/codex", "/agents/codex/run"],
]);

export function createDemoServer({
  origin,
  tokenFile,
  settings = turnSettings(),
}) {
  const release = loadRelease("app");
  if (release) {
    const answer = release.config.prompts.answer;
    if (
      answer?.type !== "text" ||
      typeof answer.prompt !== "string" ||
      !answer.prompt.trim() ||
      [answer, release.config.prompts.plan].filter(Boolean).some((prompt) => {
        const model = prompt.config?.model ?? "lab-small";
        return typeof model !== "string" || !Object.hasOwn(release.config.models, model);
      })
    )
      throw new Error(
        "App Agent requires a pinned text answer prompt and registered models",
      );
  }
  const turns = createTurnHandler({ ...settings, service: "lab-demo" });
  const gateway = new URL(origin);
  if (
    !["http:", "https:"].includes(gateway.protocol) ||
    gateway.username ||
    gateway.password
  ) {
    throw new Error("Set MODEL_GATEWAY_ORIGIN to an HTTP or HTTPS origin");
  }
  if (!tokenFile)
    throw new Error("Set WORKLOAD_TOKEN_FILE to the workload token file");
  return http.createServer(async (req, res) => {
    let turn;
    const fail = (code, error) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error }));
    };
    try {
      if (req.url === "/health") return res.end("ready");
      if (req.method === "GET" && pages.has(req.url)) {
        const [file, type] = pages.get(req.url);
        const content = await readFile(new URL(file, import.meta.url));
        res.writeHead(200, {
          "Content-Type": type + "; charset=utf-8",
          "Cache-Control": "no-store",
        });
        return res.end(content);
      }
      const path = routes.get(req.url);
      if (req.method !== "POST" || (!path && req.url !== "/demo/feedback"))
        return fail(404, "route_missing");
      if (
        req.headers.origin &&
        !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.origin)
      )
        return fail(403, "origin_denied");
      if (
        req.headers.origin &&
        req.headers.origin !== "http://" + req.headers.host
      )
        return fail(403, "origin_denied");
      if (req.url === "/demo/feedback") {
        const accepted = await turns.feedback(
          req.headers["x-feedback-key"],
          req.headers["x-rating"],
        );
        if (!accepted) return fail(400, "invalid_feedback");
        res.writeHead(204);
        return res.end();
      }
      const { input, status, error } = await readPrompt(req);
      if (error) return fail(status, error);
      const evaluate = req.headers["x-lab-eval"] === "fixture";
      if (
        evaluate &&
        (!samples.some((sample) => sample.input === input) ||
          !["app", "/agents/general/runs", "/agents/sdk/run"].includes(path))
      )
        return fail(400, "invalid_fixture");
      const opted =
        req.headers["x-lab-eval"] === "opt-in" &&
        ["app", "/agents/general/runs", "/agents/sdk/run"].includes(path);
      const sdk = path === "/agents/sdk/run";
      const general = path === "/agents/general/runs";
      const remoteAgent = path.startsWith("/agents/");
      const evaluationAllowed =
        settings.evaluationAllowed && (evaluate || opted);
      let body = JSON.stringify(
        path === "/v1/responses"
          ? { model: "lab-small", input, max_output_tokens: 96, store: false }
          : { input },
      );
      let contentType = "application/json";
      let session, user, chat, owner, cookie;
      if (general || sdk || path === "app") {
        chat = evaluate
          ? randomBytes(18).toString("hex")
          : req.headers["x-chat-id"];
        if (typeof chat !== "string" || !/^[a-f0-9-]{36}$/.test(chat))
          return fail(400, "invalid_chat");
        cookie = sdk
          ? "sdk_owner"
          : path === "app"
            ? "app_owner"
            : "agno_owner";
        owner =
          req.headers.cookie?.match(
            new RegExp("(?:^|; *)" + cookie + "=([a-f0-9]{64})(?:;|$)"),
          )?.[1] ?? randomBytes(32).toString("hex");
        const scoped = (value) =>
          createHmac("sha256", owner).update(value).digest("hex");
        session = scoped((opted ? "eval:" : "chat:") + chat);
        user = scoped(opted ? "eval-owner" : "owner");
      }
      turn = turns.begin(req, res, {
        agent: path === "app" ? "app" : req.url.slice(6),
        input,
        session,
        scope: req.headers["x-chat-id"],
        release: path === "app" ? release?.digest : undefined,
        purpose: "online",
        fixture: evaluate,
        archiveAllowed:
          settings.archiveAllowed && req.headers["x-lab-archive"] === "opt-in",
        evaluationAllowed,
        proxy: remoteAgent,
      });
      if (turn.reject) return fail(turn.reject, turn.error);
      if (cookie) {
        res.setHeader(
          "Set-Cookie",
          cookie +
            "=" +
            owner +
            "; Path=" +
            req.url +
            "; HttpOnly; SameSite=Strict; Max-Age=2592000",
        );
      }
      const cancel = new AbortController();
      res.once("close", () => {
        if (!res.writableFinished) cancel.abort();
      });
      const jwt = (await readFile(tokenFile, "utf8")).trim();
      if (res.destroyed) return;
      if (path === "app") {
        const result = await appRun({
          input,
          session,
          turn,
          turns,
          release,
          origin: gateway.origin,
          jwt,
          signal: cancel.signal,
        });
        turn.output = result.output;
        if (result.status === 200) turn.enableFeedback();
        res.writeHead(result.status, { "Content-Type": "application/json" });
        return res.end(JSON.stringify(result));
      }
      if (general) {
        body = new URLSearchParams({
          message: input,
          session_id: session,
          user_id: user,
          stream: "true",
        });
        contentType = "application/x-www-form-urlencoded";
      }
      const upstream = await fetch(new URL(path, gateway), {
        method: "POST",
        headers: {
          ...(sdk ? { "X-Lab-Session": session } : {}),
          ...(remoteAgent
            ? turn.delegate(path, { forward: turn.forwardFinal })
            : { traceparent: turn.traceparent }),
          Authorization: "Bearer " + jwt,
          "Content-Type": contentType,
        },
        body,
        redirect: "error",
        signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(95000)]),
      });
      if (!upstream.ok) {
        const data = await upstream.json().catch(() => ({}));
        const code = data.error?.code ?? data.error;
        return fail(
          upstream.status,
          typeof code === "string" && /^[a-z0-9_]{1,80}$/i.test(code)
            ? code
            : "upstream_error",
        );
      }
      if (remoteAgent) {
        const traceId = upstream.headers.get("x-trace-id");
        const spanId = upstream.headers.get("x-turn-span-id");
        const turnId = upstream.headers.get("x-turn-id");
        const upstreamRelease = upstream.headers.get("x-agent-release");
        if (/^[a-f0-9]{64}$/.test(upstreamRelease || ""))
          res.setHeader("X-Agent-Release", upstreamRelease);
        if (
          turn.forwardFinal &&
          traceId === turn.traceId &&
          /^[a-f0-9]{16}$/.test(spanId || "") &&
          /^[a-f0-9]{32}$/.test(turnId || "")
        ) {
          turn.feedbackSource = { traceId, spanId, id: turnId };
          res.setHeader("X-Turn-Id", turnId);
          res.setHeader("X-Turn-Span-Id", spanId);
        }
      }
      turn.enableFeedback();
      if (general) {
        if (
          !upstream.headers.get("content-type")?.includes("text/event-stream")
        )
          return fail(502, "expected_event_stream");
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
        });
        res.flushHeaders();
        await pipeline(
          observeStream(Readable.fromWeb(upstream.body), turn),
          res,
        );
        return;
      }
      res.writeHead(upstream.status, { "Content-Type": "application/json" });
      res.flushHeaders();
      const raw = await upstream.text();
      const data = JSON.parse(raw);
      if (
        data.error ||
        (path === "/v1/responses" &&
          data.status !== undefined &&
          data.status !== "completed")
      )
        turn.failed = true;
      turn.output =
        typeof data.output === "string"
          ? data.output
          : Array.isArray(data.output)
            ? data.output
                .flatMap((item) => item.content ?? [])
                .filter(
                  (item) =>
                    item.type === "output_text" &&
                    typeof item.text === "string",
                )
                .map((item) => item.text)
                .join("\n")
            : undefined;
      res.end(raw);
    } catch {
      if (turn) turn.failed = true;
      if (res.headersSent || res.destroyed) res.destroy();
      else fail(502, "gateway_unavailable");
    }
  });
}
