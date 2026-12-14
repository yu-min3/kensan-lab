import { samples } from "./samples.mjs";

const preference = window.matchMedia("(prefers-color-scheme: dark)");
function setTheme() {
  document.documentElement.classList.toggle("dark", preference.matches);
}
setTheme();
preference.addEventListener("change", setTheme);
const el = (id) => document.getElementById(id);
let route = "general";
let chatId;
let history = [],
  fixture = false;
const opt = el("opt");
const storageKey = (id) => id + (opt.checked ? ".eval" : "");
opt.checked = false;
opt.onchange = () => {
  fixture = false;
  promptEl.value = "";
  select(route);
};
const examples = [...document.querySelectorAll(".examples button")];
const promptEl = el("prompt");
const agent = () => route === "general" || route === "app" || route === "sdk";
function compose() {
  el("count").textContent = promptEl.value.length + " / 500";
  el("mode").textContent = fixture
    ? "採点リクエスト · 単発"
    : opt.checked && agent()
      ? "自動採点"
      : "通常";
  opt.disabled = el("run").disabled;
  el("consent").hidden = !agent();
  examples.forEach((b, i) => {
    b.disabled = !agent() || el("run").disabled;
    b.setAttribute(
      "aria-pressed",
      String(fixture && promptEl.value === samples[i].input),
    );
  });
}
examples.forEach(
  (b, i) =>
    (b.onclick = () => {
      fixture = true;
      promptEl.value = samples[i].input;
      compose();
      promptEl.focus();
    }),
);
promptEl.oninput = () => {
  fixture = false;
  compose();
};
promptEl.onkeydown = (e) => {
  if (!e.isComposing && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    el("run").click();
  }
};
function clearView() {
  resetRating();
  el("output").textContent = "";
  el("details").textContent = "";
  el("trace").replaceChildren();
  el("status").textContent = "待機中";
  el("result").dataset.error = "false";
}
if (
  !sessionStorage.getItem("general.chat") &&
  sessionStorage.getItem("agno.chat")
) {
  sessionStorage.setItem("general.chat", sessionStorage.getItem("agno.chat"));
  sessionStorage.setItem(
    "general.turns",
    sessionStorage.getItem("agno.turns") || "[]",
  );
}
function renderHistory() {
  el("turns").replaceChildren();
  for (const [role, body] of history.slice(0, -2)) {
    const line = document.createElement("p"),
      label = document.createElement("strong");
    label.textContent = role;
    line.append(label, document.createTextNode(body));
    el("turns").append(line);
  }
}
el("newchat").onclick = () => {
  clearView();
  fixture = false;
  promptEl.value = "";
  compose();
  resetRating();
  chatId = crypto.randomUUID();
  sessionStorage.setItem(storageKey(route) + ".chat", chatId);
  history = [];
  sessionStorage.removeItem(storageKey(route) + ".turns");
  renderHistory();
  el("output").textContent = "新しい会話を開始しました。";
  el("details").textContent = "";
  el("trace").replaceChildren();
};
const hints = {
  sdk: "Codex SDK の会話を続けられます。利用できるツールと保持期間は接続先の設定に従います。",
  app: "アプリ内でモデルとノート検索を実行します。会話はデモのメモリに保持します。",
  general: "Agno から回答をストリームで受け取ります。",
  codex:
    "500文字までの指示を送ります。送信ごとに新しいセッションで実行します。",
  model: "モデルに直接リクエストします。",
};
function select(next) {
  clearView();
  if (route !== next) {
    promptEl.value = "";
    fixture = false;
  }
  route = next;
  if (!agent()) {
    fixture = false;
    chatId = "";
    history = [];
  }
  compose();
  if (agent()) {
    chatId =
      sessionStorage.getItem(storageKey(next) + ".chat") || crypto.randomUUID();
    sessionStorage.setItem(storageKey(next) + ".chat", chatId);
    history = JSON.parse(
      sessionStorage.getItem(storageKey(next) + ".turns") || "[]",
    );
    renderHistory();
  }
  if (history.length) {
    el("output").textContent = history.at(-1)[1];
    el("status").textContent = "前回の回答";
    el("turns").append(
      Object.assign(document.createElement("p"), {
        textContent: history.at(-2)[1],
      }),
    );
  }
  for (const id of Object.keys(hints))
    el(id).setAttribute("aria-pressed", String(id === next));
  el("hint").textContent = hints[next];
  el("chat").hidden = !agent();
}
for (const id of Object.keys(hints)) el(id).onclick = () => select(id);
renderHistory();
select("general");
async function streamReply(response, start) {
  let buffer = "",
    output = "",
    first = 0,
    complete = false;
  for await (const chunk of response.body.pipeThrough(
    new TextDecoderStream(),
  )) {
    buffer += chunk;
    let sep;
    while ((sep = /\r?\n\r?\n/.exec(buffer))) {
      const packet = buffer.slice(0, sep.index);
      buffer = buffer.slice(sep.index + sep[0].length);
      const raw = packet
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (!raw) continue;
      const event = JSON.parse(raw);
      if (event.event === "RunError" || event.event === "RunCancelled")
        throw Error("Agno の実行が完了しませんでした。");
      if (
        event.event === "RunContent" &&
        typeof event.content === "string" &&
        event.content
      ) {
        if (!first) first = Math.round(performance.now() - start);
        output += event.content;
        el("output").textContent = output;
      }
      if (event.event === "RunCompleted") {
        complete = true;
        if (!output && typeof event.content === "string")
          output = event.content;
      }
    }
  }
  if (!complete || !output)
    throw Error("Agno のストリームが完了前に終了しました。");
  return { output, first };
}
function resetRating() {
  el("rating").hidden = true;
  el("rated").textContent = "";
}
function offerRating(key) {
  resetRating();
  if (!key) return;
  el("rating").hidden = false;
  for (const button of el("rating").querySelectorAll("button")) {
    button.onclick = async () => {
      el("rating").hidden = true;
      try {
        const response = await fetch("/demo/feedback", {
          method: "POST",
          headers: { "X-Feedback-Key": key, "X-Rating": button.dataset.rating },
        });
        if (!response.ok) throw Error();
        el("rated").textContent = "評価を送信しました";
      } catch {
        el("rated").textContent = "評価を送信できませんでした";
      }
    };
  }
}
function renderSources(node) {
  const text = node.textContent;
  const pattern =
    /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>「」【】（）、。)]+)/gu;
  let offset = 0;
  const content = document.createDocumentFragment();
  for (const match of text.matchAll(pattern)) {
    let url;
    try {
      url = new URL(match[2] || match[3]);
    } catch {
      continue;
    }
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      continue;
    const a = document.createElement("a");
    a.href = url.href;
    a.rel = "noopener noreferrer";
    a.target = "_blank";
    a.textContent = match[1]
      ? match[1] + " (" + url.hostname + ") ↗"
      : url.href + " ↗";
    content.append(text.slice(offset, match.index), a);
    offset = match.index + match[0].length;
  }
  if (offset) {
    content.append(text.slice(offset));
    node.replaceChildren(content);
  }
}
function save(input, role, output) {
  history.push(["あなた", input], [role, output]);
  history = history.slice(-16);
  sessionStorage.setItem(storageKey(route) + ".turns", JSON.stringify(history));
  renderHistory();
  el("turns").append(
    Object.assign(document.createElement("p"), { textContent: input }),
  );
  el("turns").scrollTop = el("turns").scrollHeight;
  promptEl.value = "";
}
el("run").onclick = async () => {
  const input = el("prompt").value.trim();
  if (!input) {
    el("prompt").focus();
    return;
  }
  const start = performance.now();
  for (const id of [
    "run",
    "model",
    "codex",
    "general",
    "app",
    "sdk",
    "newchat",
  ])
    el(id).disabled = true;
  clearView();
  promptEl.readOnly = true;
  compose();
  const live = el("result"),
    out = el("output");
  live.setAttribute("aria-busy", "true");
  out.classList.add("loading");
  const tick = () =>
    (el("status").textContent =
      (out.textContent ? "受信中" : "実行中") +
      " · " +
      ((performance.now() - start) / 1000).toFixed(1) +
      " s");
  tick();
  const timer = setInterval(tick, 200);
  if (agent()) {
    renderHistory();
    if (history.length)
      for (const [, body] of history.slice(-2))
        el("turns").append(
          Object.assign(document.createElement("p"), { textContent: body }),
        );
    el("turns").scrollTop = el("turns").scrollHeight;
  }

  try {
    const r = await fetch("/demo/" + route, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Chat-Id": chatId,
        "Idempotency-Key": crypto.randomUUID(),
        "X-Lab-Eval": fixture
          ? "fixture"
          : agent() && opt.checked
            ? "opt-in"
            : "off",
      },
      body: JSON.stringify({ input }),
    });
    const id = r.headers.get("x-trace-id");
    let detail = "";
    if (r.ok && route === "general") {
      const { output, first } = await streamReply(r, start);
      if (!fixture) save(input, "Agno", output);
      el("output").textContent = output;
      detail = "最初の文字 " + first + " ms";
    } else {
      const data = await r.json();
      el("result").dataset.error = String(!r.ok);
      el("output").textContent = r.ok
        ? typeof data.output === "string"
          ? data.output
          : data.output
              ?.flatMap((x) => x.content || [])
              .map((x) => x.text)
              .filter(Boolean)
              .join("\n") || "応答本文なし"
        : data.error === "codex_login_required"
          ? "worker で ChatGPT へのログインが必要です。"
          : String(data.error);
      if ((route === "app" || route === "sdk") && r.ok && !fixture)
        save(input, route === "sdk" ? "Codex SDK" : "App Agent", data.output);
      if (route === "sdk" && r.ok) renderSources(el("output"));
      detail = [
        data.model || data.worker,
        Number.isInteger(data.webSearches) &&
          "Web 検索 " + data.webSearches + " 回",
        Number.isInteger(data.usage?.total_tokens) &&
          data.usage.total_tokens + " tokens",
      ]
        .filter(Boolean)
        .join(" · ");
    }
    if (r.ok) offerRating(r.headers.get("X-Feedback-Key"));
    el("details").textContent = [
      "HTTP " + r.status,
      Math.round(performance.now() - start) + " ms",
      detail,
    ]
      .filter(Boolean)
      .join(" · ");
    if (id) {
      const code = document.createElement("code");
      code.textContent = id;
      el("trace").append("Trace ID ", code);
    }
  } catch (error) {
    el("result").dataset.error = "true";
    el("output").textContent = error.message.startsWith("Agno の")
      ? error.message
      : "デモへの接続に失敗しました。";
  } finally {
    clearInterval(timer);
    live.setAttribute("aria-busy", "false");
    out.classList.remove("loading");
    promptEl.readOnly = false;
    el("status").textContent =
      live.dataset.error === "true"
        ? "失敗 · 再送できます"
        : fixture || (agent() && opt.checked)
          ? "完了 · 採点をリクエスト"
          : "完了";
    for (const id of [
      "run",
      "model",
      "codex",
      "general",
      "app",
      "sdk",
      "newchat",
    ])
      el(id).disabled = false;
    compose();
  }
};
