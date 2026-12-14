import { capture } from "./evaluation.mjs";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

// Both runtimes search the same curated corpus and use the same model alias.
const notes = JSON.parse(
  await readFile(
    process.env.APP_NOTES_FILE ||
      new URL("../test/fixtures/notes.json", import.meta.url),
    "utf8",
  ),
);
const conversations = new Map();
const busy = new Set();
const tool = {
  type: "function",
  name: "search_notes",
  description:
    "Search curated lab notes by a short keyword; return excerpts and source paths.",
  parameters: {
    type: "object",
    properties: { query: { type: "string" } },
    required: ["query"],
    additionalProperties: false,
  },
  strict: true,
};
const instructions =
  "自然な日本語で答える。渡された資料に関する質問は短いキーワードで search_notes を呼び、出典パスを添える。";
const nanos = () => (BigInt(Date.now()) * 1000000n).toString();

function searchNotes(query) {
  if (typeof query !== "string" || !query.trim()) return [];
  const terms = query.toLowerCase().trim().split(/\s+/);
  return notes
    .map((note) => {
      const text = [note.title, note.excerpt, ...note.keywords]
        .join(" ")
        .toLowerCase();
      return {
        note,
        score: terms.filter((term) => text.includes(term)).length,
      };
    })
    .filter((row) => row.score)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ note: { title, source, excerpt } }) => ({
      title,
      source,
      excerpt,
    }));
}

async function exportRun(spans) {
  const endpoint = process.env.APP_OTLP_HTTP;
  if (!endpoint) return;
  const scopeSpans = [{ scope: { name: "kensan.demo.app-agent" }, spans }];
  const resource = {
    attributes: [
      { key: "service.name", value: { stringValue: "demo-app-agent" } },
    ],
  };
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ resourceSpans: [{ resource, scopeSpans }] }),
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw Error("OTLP " + response.status);
}

export async function appRun({
  input,
  session,
  traceId,
  parentId,
  origin,
  jwt,
}) {
  if (busy.has(session)) return { status: 429, error: "conversation_busy" };
  busy.add(session);
  const spans = [];
  function start(name, parent, kind = 1) {
    const span = {
      traceId,
      spanId: randomBytes(8).toString("hex"),
      name,
      kind,
      startTimeUnixNano: nanos(),
      attributes: [],
    };
    if (parent) span.parentSpanId = parent;
    spans.push(span);
    return span;
  }
  const root = start("AppAgent.run", parentId, 2);
  const history = conversations.get(session) || [];
  capture(root, "instructions", instructions);
  capture(root, "history", JSON.stringify(history));
  const items = [...history, { role: "user", content: input }];
  const deadline = AbortSignal.timeout(90000);
  try {
    for (let turn = 0; turn < 4; turn++) {
      const model = start("model.responses", root.spanId, 3);
      let data;
      try {
        const response = await fetch(origin + "/v1/responses", {
          method: "POST",
          signal: deadline,
          headers: {
            Authorization: "Bearer " + jwt,
            "Content-Type": "application/json",
            traceparent: "00-" + traceId + "-" + model.spanId + "-01",
          },
          body: JSON.stringify({
            model: "lab-small",
            instructions,
            input: items,
            tools: [tool],
            store: false,
            max_output_tokens: 800,
          }),
        });
        if (!response.ok) throw Error("model_http_" + response.status);
        data = await response.json();
        for (const key of ["input_tokens", "output_tokens"]) {
          if (Number.isInteger(data.usage?.[key]))
            model.attributes.push({
              key: "gen_ai.usage." + key,
              value: { intValue: String(data.usage[key]) },
            });
        }
      } catch (err) {
        model.status = { code: 2 };
        throw err;
      } finally {
        model.endTimeUnixNano = nanos();
      }
      const calls = data.output.filter((x) => x.type === "function_call");
      if (!calls.length) {
        const output = data.output
          .flatMap((x) => x.content || [])
          .filter((x) => x.type === "output_text")
          .map((x) => x.text)
          .join("\n");
        if (!output) throw Error("empty_response");
        conversations.delete(session);
        conversations.set(
          session,
          [
            ...history,
            { role: "user", content: input },
            { role: "assistant", content: output },
          ].slice(-16),
        );
        if (conversations.size > 128)
          conversations.delete(conversations.keys().next().value);
        return {
          status: 200,
          output,
          model: "app / lab-small",
          steps: turn + 1,
        };
      }
      items.push(...data.output);
      for (const call of calls) {
        if (call.name !== tool.name) throw Error("unknown_tool");
        const op = start("search_notes", root.spanId);
        try {
          const result = searchNotes(JSON.parse(call.arguments).query);
          capture(op, "arguments", call.arguments);
          capture(op, "result", JSON.stringify(result));
          items.push({
            type: "function_call_output",
            call_id: call.call_id,
            output: JSON.stringify(result),
          });
        } catch (err) {
          op.status = { code: 2 };
          throw err;
        } finally {
          op.endTimeUnixNano = nanos();
        }
      }
    }
    throw Error("step_limit");
  } catch {
    root.status = { code: 2 };
    return { status: 502, error: "app_agent_failed" };
  } finally {
    root.endTimeUnixNano = nanos();
    busy.delete(session);
    exportRun(spans).catch(() => console.warn("app-agent: OTLP export failed"));
  }
}
