import { randomBytes } from "node:crypto";

const endpoint = process.env.APP_OTLP_HTTP;
const versions = JSON.parse(process.env.LAB_VERSIONS || "{}");
const now = () => (BigInt(Date.now()) * 1000000n).toString();

// Drop a whole field if it contains credentials, including within nested JSON.
const sensitive =
  /bearer\s+|\bsk-[\w-]{10,}|\beyJ[\w-]+\.[\w-]+\.|(?:password|passwd|api[_-]?key|token|secret|cookie|authorization|パスワード)["'\\\s]*[:=：]|-----BEGIN .*PRIVATE KEY|\b(?:AKIA|ASIA)[A-Z0-9]{16}/i;

export function capture(span, field, text) {
  if (!endpoint || typeof text !== "string") return;
  const stringValue = sensitive.test(text)
    ? "[REDACTED]"
    : text.length > 64000
      ? "[TOO_LARGE]"
      : text;
  span.attributes.push({ key: "lab.body." + field, value: { stringValue } });
}

async function exportDemo(span) {
  const resource = {
    attributes: [{ key: "service.name", value: { stringValue: "lab-demo" } }],
  };
  const scopeSpans = [{ scope: { name: "kensan.demo" }, spans: [span] }];
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ resourceSpans: [{ resource, scopeSpans }] }),
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw Error("OTLP error");
}

const votes = new Map();

export async function feedback(key, score) {
  const source = votes.get(key);
  if (!source || !["up", "down"].includes(score)) return false;
  votes.delete(key);
  const timestamp = now();
  try {
    await exportDemo({
      name: "demo.feedback",
      traceId: source.traceId,
      parentSpanId: source.spanId,
      spanId: randomBytes(8).toString("hex"),
      kind: 1,
      startTimeUnixNano: timestamp,
      endTimeUnixNano: timestamp,
      attributes: [
        { key: "lab.turn.id", value: { stringValue: source.spanId } },
        { key: "lab.feedback", value: { stringValue: score } },
      ],
    });
    return true;
  } catch (error) {
    votes.set(key, source);
    throw error;
  }
}

export function beginTurn(traceId, parentId, route, input) {
  const span = {
    traceId,
    spanId: randomBytes(8).toString("hex"),
    name: "demo.turn",
    kind: 2,
    startTimeUnixNano: now(),
    attributes: [],
  };
  if (parentId) span.parentSpanId = parentId;
  const tag = (key, stringValue) =>
    span.attributes.push({ key, value: { stringValue } });
  tag("lab.route", route);
  tag("lab.turn.id", span.spanId);
  for (const [key, value] of Object.entries(versions[route] || {}))
    tag("lab." + key, value);
  capture(span, "question", input);
  return {
    id: span.spanId,
    session: span.spanId,
    enableFeedback(res) {
      if (!endpoint) return;
      const key = randomBytes(24).toString("hex");
      votes.set(key, { traceId, spanId: span.spanId });
      if (votes.size > 256) votes.delete(votes.keys().next().value);
      res.setHeader("X-Feedback-Key", key);
    },
    end(status, output, worker) {
      if (!endpoint) return;
      tag("lab.session.id", this.session);
      if (this.evaluation) tag("lab.evaluation", this.evaluation);
      if (worker) tag("lab.worker.version", worker);
      span.attributes.push({
        key: "http.response.status_code",
        value: { intValue: String(status) },
      });
      if (status >= 400 || !output) span.status = { code: 2 };
      if (output) capture(span, "answer", output);
      span.endTimeUnixNano = now();
      exportDemo(span).catch(() =>
        console.warn("demo.turn: OTLP export failed"),
      );
    },
  };
}

// Forward SSE unchanged. Reassemble UTF-8 and SSE boundaries for the final answer.
export async function* observeStream(source, turn) {
  const decoder = new TextDecoder();
  let buffer = "",
    answer = "",
    complete = false;
  for await (const chunk of source) {
    yield chunk;
    buffer += decoder.decode(chunk, { stream: true });
    let sep;
    while ((sep = /\r?\n\r?\n/.exec(buffer))) {
      const packet = buffer.slice(0, sep.index);
      buffer = buffer.slice(sep.index + sep[0].length);
      const raw = packet
        .split(/\r?\n/)
        .filter((s) => s.startsWith("data:"))
        .map((s) => s.slice(5))
        .join("\n");
      if (!raw) continue;
      let event;
      try {
        event = JSON.parse(raw);
      } catch {
        continue;
      }
      if (event.event === "RunContent" && typeof event.content === "string")
        answer += event.content;
      if (event.event === "RunCompleted") {
        complete = true;
        if (!answer && typeof event.content === "string")
          answer = event.content;
      }
    }
  }
  if (complete) turn.output = answer;
}
