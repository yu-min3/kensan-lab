const metrics = {
  contract_pass: "契約テスト", year_exact: "年の完全一致", year_result: "年の判定",
  required_capability: "必要な能力", outcome: "依頼の達成", evidence_handling: "根拠の扱い",
};
const suites = {
  regression: { label: "回帰評価", metrics: ["contract_pass", "required_capability", "outcome", "evidence_handling"] },
  year: { label: "年の正答評価", metrics: ["year_exact", "year_result"] },
};
const variants = { baseline: "基準版", candidate: "候補版" };
const states = {
  success: ["回答あり", "success"], missing: ["片側欠損", "warning"], failed: ["回答生成失敗", "destructive"],
  release_mismatch: ["実行版違い", "destructive"], not_attempted: ["未実行", "warning"],
  stopped: ["版不一致で中止", "destructive"],
  unscored: ["未採点", "warning"], version: ["評価器版違い", "warning"],
  unknown: ["評価器版不明", "warning"], ready: ["比較可能", "success"],
};
const $ = (id) => document.getElementById(id);
const view = $("view");
let comparisons = [];
let selectedCase;

// Construct text nodes for all upstream values, including answers and scores.
function node(parent, tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  parent.append(element);
  return element;
}

function valueText(value) {
  if (value === null || value === undefined) return "記録なし";
  return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}

function fact(list, label, value, className) {
  node(list, "dt", label);
  return node(list, "dd", valueText(value), className);
}

function badge(parent, state) {
  const [label, tone] = states[state];
  node(parent, "span", label, "badge").dataset.tone = tone;
}

function heading(parent, text) {
  return node(parent, "h2", text, "h-serif");
}

function modelText(models) {
  return models.length ? models.map((model) => model ?? "不明").join(" ＋ ") : "不明";
}

function caseLink(parent, entry) {
  const link = node(parent, "a", valueText(entry.label));
  link.href = "#pair";
  link.addEventListener("click", () => {
    selectedCase = entry.id;
    if (location.hash === "#pair") render();
  });
  return link;
}

function observationLink(parent, label, url) {
  const link = node(parent, "a", label);
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
}

function pairedState(comparison, entry, metric) {
  const { baseline, candidate } = entry.sides;
  if (comparison.stopped) return "stopped";
  if (!baseline || !candidate) return "missing";
  if (baseline.status === "failed" || candidate.status === "failed") return "failed";
  const left = baseline.scores[metric] || [], right = candidate.scores[metric] || [];
  if (!left.length || !right.length) return "unscored";
  if (left.some((score) => score.version === null) || right.some((score) => score.version === null)) return "unknown";
  if (left.length !== 1 || right.length !== 1 || left[0].version !== right[0].version) return "version";
  return "ready";
}

function table(parent, label, columns) {
  const wrap = node(parent, "div", undefined, "table-wrap");
  const root = node(wrap, "table");
  root.setAttribute("aria-label", label);
  const row = node(node(root, "thead"), "tr", undefined, "ds-row");
  for (const title of columns) node(row, "th", title).scope = "col";
  return node(root, "tbody");
}

function summaryCard(parent, comparison, variant) {
  const card = node(parent, "article", undefined, "card ds-card ds-stack");
  node(card, "h3", variants[variant], "h-serif");
  const run = comparison.runs[variant];
  if (!run) {
    badge(card, "missing");
    return;
  }
  const sides = comparison.cases.flatMap((entry) => entry.sides[variant] ? [entry.sides[variant]] : []);
  const count = (status) => sides.filter((side) => side.status === status).length;
  const info = node(card, "dl", undefined, "fact");
  fact(info, "Agent 版", run.release, "number");
  fact(info, "成功 / 記録", `${count("success")} / ${sides.length}`, "number");
  fact(info, states.failed[0], count("failed"), "number");
  if (comparison.stopped) {
    for (const status of ["release_mismatch", "not_attempted"]) {
      fact(info, states[status][0], count(status), "number");
    }
  }
  fact(info, "片側欠損", comparison.cases.length - sides.length, "number");
}

function showComparisonScores(comparison) {
  const primary = suites[comparison.suite].metrics[0];
  const result = new Map();
  for (const entry of comparison.cases) {
    if (pairedState(comparison, entry, primary) !== "ready") continue;
    const [left, right] = Object.keys(variants).map((variant) => entry.sides[variant].scores[primary][0]);
    if (!result.has(left.version)) result.set(left.version, { count: 0, baseline: 0, candidate: 0 });
    const stat = result.get(left.version);
    stat.count++;
    stat.baseline += left.value;
    stat.candidate += right.value;
  }
  if (result.size) {
    const body = table(view, `${metrics[primary]}の比較結果`, ["指標", "評価器版", "基準版", "候補版"]);
    for (const [version, stat] of result) {
      const row = node(body, "tr", undefined, "ds-row");
      node(row, "th", metrics[primary]).scope = "row";
      node(row, "td", version, "number");
      for (const variant of Object.keys(variants)) node(row, "td", `${stat[variant]} / ${stat.count}`, "number");
    }
  }
  const body = table(view, "指標ごとの比較状況", ["指標", "比較可能", "未採点", "評価器版違い", "評価器版不明", "生成失敗", "片側欠損"]);
  for (const metric of suites[comparison.suite].metrics) {
    const counts = {};
    for (const entry of comparison.cases) {
      const state = pairedState(comparison, entry, metric);
      counts[state] = (counts[state] || 0) + 1;
    }
    const row = node(body, "tr", undefined, "ds-row");
    node(row, "th", metrics[metric]).scope = "row";
    for (const state of ["ready", "unscored", "version", "unknown", "failed", "missing"]) {
      node(row, "td", counts[state] || 0, "number");
    }
  }
}

function showOverview(comparison) {
  heading(view, "全体");
  const cards = node(view, "div", undefined, "columns");
  for (const variant of Object.keys(variants)) summaryCard(cards, comparison, variant);
  if (!comparison.stopped) showComparisonScores(comparison);
  const cases = table(view, "設問一覧", ["設問", "基準版", "候補版"]);
  for (const entry of comparison.cases) {
    const row = node(cases, "tr", undefined, "ds-row");
    caseLink(node(row, "td"), entry);
    for (const variant of Object.keys(variants)) {
      const cell = node(row, "td");
      badge(cell, entry.sides[variant]?.status ?? "missing");
    }
  }
}

function answerCard(parent, entry, variant) {
  const card = node(parent, "article", undefined, "card ds-card ds-stack");
  const header = node(card, "div", undefined, "record-heading");
  node(header, "h3", variants[variant], "h-serif");
  const side = entry.sides[variant];
  if (!side) {
    badge(card, "missing");
    return;
  }
  if (side.status !== "success") badge(card, side.status);
  else node(card, "p", side.answer, "body");
  const details = node(card, "dl", undefined, "fact");
  fact(details, "実行モデル", modelText(side.models), "number");
  if (side.requested_only_models.length) {
    fact(details, "要求モデルのみ", side.requested_only_models.join(" ＋ "), "number");
  }
  fact(details, "Observation ID", side.observation, "number");
  fact(details, "Trace ID", side.trace, "number");
  observationLink(card, "Langfuse で Observation を開く", side.url);
  if (side.prompts.length) {
    const prompts = node(card, "dl", undefined, "prompt-list");
    node(prompts, "dt", "使用した Prompt（実行順）");
    const calls = node(node(prompts, "dd"), "ol");
    for (const prompt of side.prompts) {
      observationLink(node(calls, "li", undefined, "number"), `${prompt.name} v${prompt.version}`, prompt.url);
    }
  }
}

function scoreCell(cell, side, metric) {
  if (!side) return badge(cell, "missing");
  if (side.status !== "success") return badge(cell, side.status);
  const scores = side.scores[metric] || [];
  if (!scores.length) return badge(cell, "unscored");
  for (const score of scores) {
    const line = node(cell, "div", undefined, "ds-stack");
    node(line, "strong", score.value, typeof score.value === "number" ? "number" : undefined);
    node(line, "code", score.version ?? "評価器版不明", "ds-label hint");
  }
}

function showPair(comparison) {
  heading(view, "1対1");
  const entry = comparison.cases.find((item) => item.id === selectedCase) ?? comparison.cases[0];
  const label = node(view, "label", "設問", "ds-stack");
  const select = node(label, "select", undefined, "ds-control");
  for (const item of comparison.cases) node(select, "option", valueText(item.label)).value = item.id;
  select.value = entry.id;
  select.addEventListener("change", () => {
    selectedCase = select.value;
    render();
    view.querySelector("select").focus();
  });
  const prompt = node(view, "article", undefined, "card ds-card ds-stack");
  node(prompt, "h3", "質問", "h-serif");
  node(prompt, "p", valueText(entry.question), "body");
  const reference = node(prompt, "details");
  node(reference, "summary", "期待される回答");
  node(reference, "p", valueText(entry.expected), "body");
  const answers = node(view, "div", undefined, "columns");
  for (const variant of Object.keys(variants)) answerCard(answers, entry, variant);
  const body = table(view, "採点の照合", ["指標", "基準版", "候補版", "比較状況"]);
  for (const metric of suites[comparison.suite].metrics) {
    const row = node(body, "tr", undefined, "ds-row");
    node(row, "th", metrics[metric]).scope = "row";
    for (const variant of Object.keys(variants)) scoreCell(node(row, "td"), entry.sides[variant], metric);
    badge(node(row, "td"), pairedState(comparison, entry, metric));
  }
}

function modelScores(cell, entries, metric) {
  const versions = new Map();
  let pending = 0;
  for (const { side } of entries) {
    const values = side.scores[metric] || [];
    if (!values.length) pending++;
    for (const { value, version } of values) {
      if (!versions.has(version)) versions.set(version, { hits: 0, count: 0 });
      const stat = versions.get(version);
      stat.hits += value;
      stat.count++;
    }
  }
  for (const [version, { hits, count }] of versions) {
    if (version === null) node(cell, "div", `評価器版不明 ${count}件`);
    else node(cell, "div", `${hits} / ${count} · ${version}`, "number");
  }
  if (pending) node(cell, "div", `未採点 ${pending}件`, "hint");
  if (!entries.length) node(cell, "span", "—");
}

function showModels(comparison) {
  heading(view, "モデル別");
  node(view, "p", "応答に記録されたモデル ID で集計します。複数モデルの組み合わせは1つのグループにまとめます。", "hint");
  const groups = new Map();
  for (const entry of comparison.cases) {
    for (const [variant, side] of Object.entries(entry.sides)) {
      const key = JSON.stringify([variant, side.models]);
      if (!groups.has(key)) groups.set(key, { variant, models: side.models, entries: [] });
      groups.get(key).entries.push({ entry, side });
    }
  }
  const metric = suites[comparison.suite].metrics[0];
  const columns = ["実行モデル", "版", "成功 / 記録"];
  if (!comparison.stopped) columns.push(metrics[metric]);
  const body = table(view, "実行モデルごとの評価", [...columns, "設問"]);
  for (const { variant, models, entries } of groups.values()) {
    const row = node(body, "tr", undefined, "ds-row");
    node(row, "th", modelText(models), "number").scope = "row";
    node(row, "td", variants[variant], "variant");
    const successful = entries.filter(({ side }) => side.status === "success");
    node(row, "td", `${successful.length} / ${entries.length}`, "number");
    if (!comparison.stopped) modelScores(node(row, "td"), successful, metric);
    const details = node(node(row, "td"), "details");
    node(details, "summary", `${entries.length}件`);
    const links = node(details, "ul");
    for (const { entry } of entries) caseLink(node(links, "li"), entry);
  }
}

const screens = { overview: showOverview, pair: showPair, models: showModels };

function render() {
  const comparison = comparisons.find((entry) => entry.id === $("comparison").value);
  if (!comparison) return;
  const requested = location.hash.slice(1);
  const page = Object.hasOwn(screens, requested) ? requested : "overview";
  for (const link of document.querySelectorAll("[data-view]")) {
    if (link.dataset.view === page) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  const { name, version, digest } = comparison.dataset;
  $("dataset").textContent = `${name} · ${version} · SHA-256 ${digest}`;
  view.replaceChildren();
  if (comparison.stopped) {
    const status = node(view, "p", undefined, "card ds-card");
    badge(status, "stopped");
  }
  screens[page](comparison);
}

async function load() {
  $("refresh").disabled = true;
  $("status").textContent = "評価結果を取得しています…";
  try {
    const response = await fetch("/data");
    if (!response.ok) throw new Error();
    const result = await response.json();
    comparisons = result.comparisons;
    const select = $("comparison");
    const current = select.value;
    select.replaceChildren();
    for (const entry of comparisons) {
      const time = new Date(entry.time).toLocaleString("ja-JP");
      node(select, "option", `${suites[entry.suite].label} · ${time} · ${entry.id.slice(0, 8)}`).value = entry.id;
    }
    if (comparisons.some((entry) => entry.id === current)) select.value = current;
    $("status").textContent = comparisons.length
      ? `${comparisons.length}件の比較 · ${result.since} 以降`
      : `指定期間に比較結果がありません。${result.since} 以降の記録を確認しました。`;
    $("controls").hidden = view.hidden = !comparisons.length;
    render();
  } catch {
    $("status").textContent = comparisons.length
      ? "最新の評価結果を取得できませんでした。前回取得した結果を表示しています。"
      : "評価結果を取得できませんでした。時間をおいてもう一度お試しください。";
  } finally {
    $("refresh").disabled = false;
  }
}

$("comparison").addEventListener("change", () => { selectedCase = undefined; render(); });
$("refresh").addEventListener("click", load);
window.addEventListener("hashchange", render);
const dark = window.matchMedia("(prefers-color-scheme: dark)");
dark.addEventListener("change", (event) => document.documentElement.classList.toggle("dark", event.matches));
document.documentElement.classList.toggle("dark", dark.matches);
load();
