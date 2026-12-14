import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { readFileSync } from "node:fs";

const hex = (size) => randomBytes(size).toString("hex");
const now = () => (BigInt(Date.now()) * 1000000n).toString();
const retention = 15 * 60 * 1000;
const capacity = 4096;
const sensitive =
  /bearer\s+|\bsk-[\w-]{10,}|\beyJ[\w-]+\.[\w-]+\.|(?:password|passwd|api[_-]?key|token|secret|cookie|authorization|パスワード)["'\\\s]*[:=：]|-----BEGIN [^-]*PRIVATE KEY|\b(?:AKIA|ASIA)[A-Z0-9]{16}/i;

function masked(text) {
  if (sensitive.test(text)) return "[REDACTED]";
  return Buffer.byteLength(text) > 64000 ? "[TOO_LARGE]" : text;
}

export function attributes(values) {
  return Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ({
      key,
      value:
        typeof value === "boolean"
          ? { boolValue: value }
          : Number.isInteger(value)
            ? { intValue: String(value) }
            : { stringValue: value },
    }));
}

export function traceContext(header) {
  const parts = /^00-([a-f0-9]{32})-([a-f0-9]{16})-([a-f0-9]{2})$/.exec(header);
  if (!parts || /^0+$/.test(parts[1]) || /^0+$/.test(parts[2])) return {};
  const [, traceId, parentSpanId, flags] = parts;
  return { traceId, parentSpanId, flags };
}

function signature(key, payload) {
  return createHmac("sha256", key).update(payload).digest();
}

function verifyDelegation(key, header, route, traceId) {
  if (!key || typeof header !== "string" || header.length > 1024) return;
  const [payload, mac, extra] = header.split(".");
  if (extra !== undefined || !/^[a-f0-9]{64}$/.test(mac || "")) return;
  if (!timingSafeEqual(signature(key, payload), Buffer.from(mac, "hex")))
    return;
  try {
    const claim = JSON.parse(Buffer.from(payload, "base64url"));
    if (
      traceId &&
      claim.traceId === traceId &&
      claim.route === route &&
      /^[a-f0-9]{32}$/.test(claim.id) &&
      (claim.requestId === undefined ||
        (typeof claim.requestId === "string" &&
          /^[a-zA-Z0-9_-]{16,128}$/.test(claim.requestId))) &&
      ["online", "experiment"].includes(claim.purpose) &&
      ["final", "child"].includes(claim.role) &&
      typeof claim.archiveAllowed === "boolean" &&
      typeof claim.evaluationAllowed === "boolean" &&
      Number.isSafeInteger(claim.expires) &&
      claim.expires > Date.now() &&
      claim.expires <= Date.now() + 120000
    )
      return claim;
  } catch {
    return;
  }
}

export function turnSettings(env = process.env) {
  const key = env.TURN_DELEGATION_KEY_FILE
    ? readFileSync(env.TURN_DELEGATION_KEY_FILE)
    : undefined;
  if (key && key.length < 32)
    throw new Error("Turn delegation key must contain at least 32 bytes");
  return {
    key,
    endpoint: env.APP_OTLP_HTTP,
    archiveAllowed: env.TURN_ARCHIVE_ALLOWED === "true",
    evaluationAllowed: env.TURN_EVALUATION_ALLOWED === "true",
  };
}

export function createTurnHandler({ service, endpoint, key }) {
  const recent = new Map();
  const votes = new Map();

  async function record(spans, serviceName = service) {
    if (!endpoint) return;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        resourceSpans: [
          {
            resource: {
              attributes: attributes({ "service.name": serviceName }),
            },
            scopeSpans: [{ scope: { name: "kensan.agent-turn" }, spans }],
          },
        ],
      }),
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error("OTLP export failed");
    await response.body?.cancel();
  }

  function begin(req, res, options) {
    const { agent, input, session, scope = "", release } = options;
    const upstream = traceContext(req.headers.traceparent);
    const claim =
      upstream.traceId &&
      verifyDelegation(
        key,
        req.headers["x-turn-delegation"],
        req.url,
        upstream.traceId,
      );
    if (req.headers["x-turn-delegation"] !== undefined && !claim)
      return { reject: 403, error: "invalid_turn_delegation" };
    const role = options.proxy ? "child" : (claim?.role ?? "final");
    const forwardFinal = claim?.role !== "child";
    const purpose = claim?.purpose ?? options.purpose ?? "online";
    const archiveGrant =
      claim?.archiveAllowed ?? options.archiveAllowed === true;
    const archiveAllowed = role === "final" && archiveGrant;
    const evaluationAllowed =
      claim?.evaluationAllowed ?? options.evaluationAllowed === true;
    const retryKey =
      claim?.requestId ?? claim?.id ?? req.headers["idempotency-key"];
    let entry;
    if (retryKey !== undefined) {
      if (
        typeof retryKey !== "string" ||
        !/^[a-zA-Z0-9_-]{16,128}$/.test(retryKey)
      )
        return { reject: 400, error: "invalid_idempotency_key" };
      const index = createHash("sha256")
        .update(JSON.stringify([req.url, scope, claim?.id, retryKey]))
        .digest("hex");
      const fingerprint = createHash("sha256")
        .update(
          JSON.stringify([
            input,
            purpose,
            role,
            archiveGrant,
            evaluationAllowed,
          ]),
        )
        .digest("hex");
      const time = Date.now();
      for (const [id, value] of recent)
        if (!value.pending && value.expires <= time) recent.delete(id);
      entry = recent.get(index);
      if (entry) {
        res.setHeader("X-Trace-Id", entry.traceId);
        res.setHeader("X-Turn-Id", entry.id);
        if (entry.fingerprint !== fingerprint || entry.pending || entry.success)
          return { reject: 409, error: "turn_already_submitted" };
      } else {
        if (recent.size >= capacity)
          return { reject: 503, error: "turn_cache_full" };
        entry = {
          id: claim?.id ?? hex(16),
          traceId: upstream.traceId ?? hex(16),
          fingerprint,
        };
        recent.set(index, entry);
      }
      entry.pending = true;
    }
    const id = entry?.id ?? claim?.id ?? hex(16);
    const traceId = entry?.traceId ?? upstream.traceId ?? hex(16);
    const spanId = hex(8);
    const flags = upstream.flags ?? "01";
    const traceparent = "00-" + traceId + "-" + spanId + "-" + flags;
    const started = now();
    res.setHeader("X-Trace-Id", traceId);
    res.setHeader("X-Turn-Id", id);
    res.setHeader("X-Turn-Span-Id", spanId);
    if (release) res.setHeader("X-Agent-Release", release);

    const turn = {
      id,
      traceId,
      spanId,
      traceparent,
      session: session ?? id,
      forwardFinal,
      role,
      purpose,
      evaluationAllowed,
      release,
      delegate(route, { requestId, forward = false } = {}) {
        const final = forward && forwardFinal;
        const headers = { traceparent };
        if (key) {
          const payload = Buffer.from(
            JSON.stringify({
              id,
              route,
              traceId,
              purpose,
              fixture: claim?.fixture === true || options.fixture === true,
              evaluationAllowed,
              role: final ? "final" : "child",
              archiveAllowed: final && archiveGrant,
              expires: Date.now() + 120000,
              requestId,
            }),
          ).toString("base64url");
          headers["X-Turn-Delegation"] =
            payload + "." + signature(key, payload).toString("hex");
        }
        if (requestId) headers["Idempotency-Key"] = requestId;
        return headers;
      },
      enableFeedback() {
        if (!endpoint || (role === "child" && !turn.feedbackSource)) return;
        turn.feedbackKey = hex(24);
        res.setHeader("X-Feedback-Key", turn.feedbackKey);
      },
    };

    let recorded = false;
    function complete(delivered) {
      if (recorded) return;
      recorded = true;
      const status = res.statusCode;
      const success =
        delivered &&
        !turn.failed &&
        status >= 200 &&
        status < 300 &&
        typeof turn.output === "string" &&
        turn.output.trim() !== "";
      if (entry)
        Object.assign(entry, {
          pending: false,
          success,
          expires: Date.now() + retention,
        });
      if (success && turn.feedbackKey) {
        votes.set(
          turn.feedbackKey,
          turn.feedbackSource ?? { traceId, spanId, id },
        );
        if (votes.size > 256) votes.delete(votes.keys().next().value);
      }
      if (!endpoint) return;
      const archive = success && archiveAllowed;
      const evaluate = success && role === "final" && evaluationAllowed;
      const span = {
        traceId,
        spanId,
        parentSpanId:
          upstream.traceId === traceId ? upstream.parentSpanId : undefined,
        name: role === "final" ? "agent.turn" : "agent.run",
        kind: 2,
        startTimeUnixNano: started,
        endTimeUnixNano: now(),
        status: { code: success ? 1 : 2 },
        attributes: attributes({
          "lab.turn.id": id,
          "lab.session.id": turn.session,
          "lab.route": req.url,
          "lab.agent.id": agent,
          "lab.agent.release": release,
          "lab.worker.version": turn.worker,
          "lab.role": role,
          "lab.purpose": purpose,
          "lab.fixture": claim?.fixture === true || options.fixture === true,
          "lab.outcome": success
            ? "success"
            : !delivered || (!turn.failed && status < 400)
              ? "incomplete"
              : "failed",
          "lab.body_allowed": archiveAllowed,
          "lab.evaluation_allowed": evaluationAllowed,
          "http.response.status_code": delivered ? status : undefined,
          "lab.body.question": archive ? masked(input) : undefined,
          "lab.body.answer": archive ? masked(turn.output) : undefined,
          "lab.eval.question": evaluate ? masked(input) : undefined,
          "lab.eval.answer": evaluate ? masked(turn.output) : undefined,
        }),
      };
      record([span]).catch(() =>
        console.warn("agent turn: OTLP export failed"),
      );
    }
    res.once("finish", () => complete(true));
    res.once("close", () => {
      if (!res.writableFinished) complete(false);
    });
    return turn;
  }

  async function feedback(key, rating) {
    const source = votes.get(key);
    if (!source || !["up", "down"].includes(rating)) return false;
    votes.delete(key);
    const timestamp = now();
    try {
      await record([
        {
          name: "demo.feedback",
          traceId: source.traceId,
          parentSpanId: source.spanId,
          spanId: hex(8),
          kind: 1,
          startTimeUnixNano: timestamp,
          endTimeUnixNano: timestamp,
          attributes: attributes({
            "lab.turn.id": source.id,
            "lab.feedback": rating,
          }),
        },
      ]);
      return true;
    } catch (error) {
      votes.set(key, source);
      throw error;
    }
  }

  return { begin, feedback, record };
}

// Inspect Agno SSE framing while forwarding each chunk unchanged.
export async function* observeStream(source, turn) {
  const decoder = new TextDecoder();
  let buffer = "";
  let answer = "";
  let complete = false;
  const failures = new Set(["RunError", "RunCancelled", "RunPaused"]);
  for await (const chunk of source) {
    buffer += decoder.decode(chunk, { stream: true });
    let separator;
    while ((separator = /\r?\n\r?\n/.exec(buffer))) {
      const packet = buffer.slice(0, separator.index);
      buffer = buffer.slice(separator.index + separator[0].length);
      const raw = packet
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (!raw) continue;
      let event;
      try {
        event = JSON.parse(raw);
      } catch {
        continue;
      }
      if (failures.has(event.event)) turn.failed = true;
      if (
        event.event === "RunContent" &&
        !complete &&
        typeof event.content === "string"
      )
        answer += event.content;
      if (event.event === "RunCompleted" && !complete) {
        complete = true;
        if (typeof event.content === "string" && event.content.trim())
          answer = event.content;
      }
    }
    yield chunk;
  }
  if (complete && !turn.failed) turn.output = answer;
}
