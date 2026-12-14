import { attributes } from "../turn/http.mjs";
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

export async function appRun({
  input,
  session,
  turn,
  turns,
  release,
  origin,
  jwt,
  signal,
}) {
  const plan = release?.config.prompts.plan;
  const answer = release?.config.prompts.answer;
  // This adapter can execute text prompts and the built-in search tool only.
  if (release && (!answer || [plan, answer].filter(Boolean).some(
    p => p.type !== "text" || typeof p.prompt !== "string" || !p.prompt.trim() ||
      !Number.isInteger(p.version) || p.version < 1 || !p.name
  ))) throw Error("invalid_app_prompt");
  const canSearch = !release || release.config.tools?.includes("search_notes@1");
  const { traceId, spanId: parentId } = turn;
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
  const root = start("agent.run", parentId, 2);
  const history = conversations.get(session) || [];
  root.attributes = attributes({
    "lab.turn.id": turn.id,
    "lab.agent.id": "app",
    "lab.agent.release": release?.digest,
    "lab.role": "child",
    "lab.purpose": turn.purpose,
    "lab.evaluation_allowed": turn.evaluationAllowed,
  });
  const items = [...history, { role: "user", content: input }];
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
  try {
    for (let step = 0; step < 4; step++) {
      const prompt = step === 0 && plan ? plan : answer;
      const requested = prompt?.config?.model ?? "lab-small";
      if (release && !Object.hasOwn(release.config.models, requested))
        throw Error("unregistered_model");
      const model = start("model.call", root.spanId, 3);
      model.attributes = [...root.attributes, ...attributes({
        "lab.prompt.name": prompt?.name,
        "lab.prompt.version": prompt?.version,
        "gen_ai.request.model": requested,
      })];
      let data;
      try {
        const response = await fetch(origin + "/v1/responses", {
          method: "POST",
          redirect: "error",
          signal: deadline,
          headers: {
            Authorization: "Bearer " + jwt,
            "Content-Type": "application/json",
            traceparent:
              "00-" + traceId + "-" + model.spanId + turn.traceparent.slice(-3),
          },
          body: JSON.stringify({
            model: requested,
            instructions: prompt?.prompt ?? instructions,
            input: items,
            tools: canSearch ? [tool] : [],
            store: false,
            max_output_tokens: 800,
          }),
        });
        if (!response.ok) throw Error("model_http_" + response.status);
        data = await response.json();
        if (
          data.error ||
          (data.status !== undefined && data.status !== "completed")
        )
          throw Error("model_not_completed");
        if (typeof data.model === "string")
          model.attributes.push(...attributes({ "gen_ai.response.model": data.model }));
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
        if (!output.trim()) throw Error("empty_response");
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
          model: "app / " + requested,
          steps: step + 1,
        };
      }
      items.push(...data.output);
      for (const call of calls) {
        if (!canSearch || call.name !== tool.name) throw Error("unknown_tool");
        const op = start("tool.call", root.spanId);
        try {
          const result = searchNotes(JSON.parse(call.arguments).query);
          op.attributes = [...root.attributes, ...attributes({ "gen_ai.tool.name": tool.name })];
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
    turns
      .record(spans, "demo-app-agent")
      .catch(() => console.warn("app-agent: OTLP export failed"));
  }
}
