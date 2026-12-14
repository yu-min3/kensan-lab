import { beginTurn, feedback, observeStream } from "./evaluation.mjs";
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
  ["/demo/general", "/agents/general/runs"],
  ["/demo/model", "/v1/responses"],
  ["/demo/codex", "/agents/codex/run"],
]);

export function createDemoServer({ origin, tokenFile }) {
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
        const accepted = await feedback(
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
      const parent = /^00-([a-f0-9]{32})-[a-f0-9]{16}-01$/.exec(
        req.headers.traceparent || "",
      );
      const id = parent?.[1] ?? randomBytes(16).toString("hex");
      res.setHeader("X-Trace-Id", id);
      turn = beginTurn(id, parent?.[0].split("-")[2], req.url.slice(6), input);
      const jwt = (await readFile(tokenFile, "utf8")).trim();
      turn.evaluation = evaluate ? "fixture" : opted ? "opt-in" : null;
      const sdk = path === "/agents/sdk/run";
      const general = path === "/agents/general/runs";
      let body = JSON.stringify(
        path === "/v1/responses"
          ? { model: "lab-small", input, max_output_tokens: 96, store: false }
          : { input },
      );
      let contentType = "application/json";
      if (general || sdk || path === "app") {
        const chat = evaluate
          ? randomBytes(18).toString("hex")
          : req.headers["x-chat-id"];
        if (typeof chat !== "string" || !/^[a-f0-9-]{36}$/.test(chat))
          return fail(400, "invalid_chat");
        const cookie = sdk
          ? "sdk_owner"
          : path === "app"
            ? "app_owner"
            : "agno_owner";
        const owner =
          req.headers.cookie?.match(
            new RegExp("(?:^|; *)" + cookie + "=([a-f0-9]{64})(?:;|$)"),
          )?.[1] ?? randomBytes(32).toString("hex");
        res.setHeader(
          "Set-Cookie",
          cookie +
            "=" +
            owner +
            "; Path=" +
            req.url +
            "; HttpOnly; SameSite=Strict; Max-Age=2592000",
        );
        const scoped = (value) =>
          createHmac("sha256", owner).update(value).digest("hex");
        turn.session = scoped((opted ? "eval:" : "chat:") + chat);
        if (path === "app") {
          const result = await appRun({
            input,
            session: scoped((opted ? "eval:" : "chat:") + chat),
            traceId: id,
            parentId: turn.id,
            origin: gateway.origin,
            jwt,
          });
          turn.output = result.output;
          if (result.status === 200) turn.enableFeedback(res);
          res.writeHead(result.status, { "Content-Type": "application/json" });
          return res.end(JSON.stringify(result));
        }
        if (general) {
          body = new URLSearchParams({
            message: input,
            session_id: scoped((opted ? "eval:" : "chat:") + chat),
            user_id: scoped(opted ? "eval-owner" : "owner"),
            stream: "true",
          });
          contentType = "application/x-www-form-urlencoded";
        }
      }
      const upstream = await fetch(new URL(path, gateway), {
        method: "POST",
        headers: {
          ...(sdk ? { "X-Lab-Session": turn.session } : {}),
          Authorization: "Bearer " + jwt,
          "Content-Type": contentType,
          traceparent: "00-" + id + "-" + turn.id + "-01",
        },
        body,
        signal: AbortSignal.timeout(95000),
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
      turn.enableFeedback(res);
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
      const raw = await upstream.text();
      const data = JSON.parse(raw);
      turn.worker = data.worker;
      turn.output =
        typeof data.output === "string"
          ? data.output
          : data.output
              ?.flatMap((x) => x.content || [])
              .map((x) => x.text)
              .filter(Boolean)
              .join("\n");
      res.end(raw);
    } catch {
      if (res.headersSent) res.destroy();
      else fail(502, "gateway_unavailable");
    } finally {
      turn?.end(res.statusCode, turn.output, turn.worker);
    }
  });
}
