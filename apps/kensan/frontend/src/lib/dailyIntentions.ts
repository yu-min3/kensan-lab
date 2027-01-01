import { unified } from "unified";
import remarkParse from "remark-parse";

const title = "今日やりたいこと";

export function dailySection(content: string, name = title) {
  const prefix = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)?.[0] ?? "";
  const body = content.slice(prefix.length);
  const nodes = unified().use(remarkParse).parse(body).children;
  const index = nodes.findIndex(node => node.type === "heading" && node.depth === 2 &&
    node.children.length === 1 && node.children[0].type === "text" && node.children[0].value === name);
  if (index < 0) return null;
  const start = nodes[index].position!.end.offset! + prefix.length;
  const next = nodes.slice(index + 1).find(node => node.type === "heading" && node.depth <= 2);
  return { start, end: next ? next.position!.start.offset! + prefix.length : content.length };
}

export function readIntentions(content: string): string {
  const span = dailySection(content);
  return span ? content.slice(span.start, span.end).trim() : "";
}

// Keep the frontmatter, free-form diary and all other sections byte-for-byte.
export function writeIntentions(content: string, value: string): string {
  const span = dailySection(content);
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const body = value.trim().replace(/\r?\n/g, newline);
  const replacement = `${newline}${newline}${body}${newline}${newline}`;
  const updated = !span ? `${content}${content.endsWith(newline) ? newline : newline + newline}## ${title}${replacement}`
    : content.slice(0, span.start) + replacement + content.slice(span.end);
  if (readIntentions(updated) !== body) throw new Error("今日やりたいことの欄を確認してください。大見出しはこの欄では使えません。");
  return updated;
}

const memoPattern = /\s*@memo\(([^)]*)\)/g;
const hiddenTags = /\s*@(?:memo\([^)]*\)|(?:id|for|day|done|seen|p)\([^)]*\))/g;
export type IntentionStep = { index: number; text: string; done: boolean };
export type Intention = {
  index: number; end: number; prefix: string; text: string; done: boolean;
  /** The plan's own lines, used to recognise it after the file is read again. */
  raw: string; id: string; label: string; memo: string; steps: IntentionStep[];
};
const bullet = /^(\s*[-*+]\s+)(?:\[([ xX])\]\s+)?(.+)$/;
const checkbox = /^(\s*[-*+]\s+)\[([ xX])\]\s+(.+)$/;
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Free text lives inside @memo(...), so its own parentheses become full-width. */
export function withMemo(text: string, memo: string) {
  const base = text.replace(memoPattern, "").trim();
  const value = oneLine(memo).replaceAll("(", "（").replaceAll(")", "）");
  return value ? `${base} @memo(${value})` : base;
}

/** Same plan on another day. Names decide only when either side has no @id. */
export const samePlan = (a: Intention, b: Intention) => a.id && b.id ? a.id === b.id : a.label === b.label;

/** What should follow a plan to another day: the handover note and the steps still open. */
export function carryBlock(task: Intention) {
  return ["- [ ] " + task.text.trim(), ...task.steps.filter(s => !s.done).map(s => "  - [ ] " + s.text)].join("\n");
}

// Top-level bullets are interactive, together with one level of nested checkboxes (steps).
// Prose, code, plain nested bullets and deeper lists stay as Markdown, and toggling never
// reorders the original file.
export function intentionRows(body: string) {
  const lines = body.split(/\r?\n/);
  const tasks: Intention[] = [];
  for (const node of unified().use(remarkParse).parse(body).children) {
    if (node.type !== "list" || node.ordered) continue;
    for (const item of node.children) {
      const pos = item.position;
      if (!pos) continue;
      const index = pos.start.line - 1, end = pos.end.line - 1;
      const match = lines[index].match(bullet);
      if (!match || /^\s/.test(lines[index])) continue;
      let steps: IntentionStep[] = [];
      if (end > index) {
        const [head, nested, ...others] = item.children;
        if (head?.type !== "paragraph" || head.position!.start.line !== head.position!.end.line ||
          nested?.type !== "list" || nested.ordered || others.length) continue;
        const rows = nested.children.map(child => {
          const row = child.position!.start.line - 1;
          const step = child.position!.start.line === child.position!.end.line ? lines[row].match(checkbox) : null;
          return step && { index: row, text: step[3], done: step[2].toLowerCase() === "x" };
        });
        if (rows.some(row => !row)) continue;
        steps = rows as IntentionStep[];
      }
      const text = match[3];
      tasks.push({
        index, end, prefix: match[1], done: match[2]?.toLowerCase() === "x", text, steps,
        raw: lines.slice(index, end + 1).join("\n"), id: text.replace(memoPattern, "").match(/@id\(([^)]*)\)/)?.[1] ?? "",
        label: text.replace(hiddenTags, "").trim() || text, memo: [...text.matchAll(memoPattern)].map(m => m[1].trim()).join(" / "),
      });
    }
  }
  const taken = new Set(tasks.flatMap(t => Array.from({ length: t.end - t.index + 1 }, (_, i) => t.index + i)));
  const find = (index: number) => {
    const task = tasks.find(t => t.index === index);
    if (!task) throw new Error("対象の予定がありません");
    return task;
  };
  const replace = (task: Intention, block: string[]) =>
    [...lines.slice(0, task.index), ...block, ...lines.slice(task.end + 1)].join("\n").trim();
  return {
    tasks,
    rest: lines.map((l, i) => taken.has(i) ? "" : l).join("\n").trim(),
    remove(index: number) {
      const task = find(index);
      const block = lines.slice(task.index, task.end + 1).join("\n");
      const remaining = replace(task, []);
      return {
        remaining,
        restore(current: string) {
          // Preserve later edits. Only use the original position when the list still matches.
          if (current.replace(/\r\n/g, "\n") === remaining) return body;
          return [block, current].filter(Boolean).join("\n\n");
        },
      };
    },
    toggle(index: number) {
      const row = tasks.flatMap(t => [t, ...t.steps]).find(t => t.index === index);
      if (!row) throw new Error("対象の予定がありません");
      const prefix = lines[index].match(bullet)![1];
      return lines.map((line, i) => i === index ? prefix + (row.done ? "[ ] " : "[x] ") + row.text : line).join("\n");
    },
    /** Rewrites one plan's note and steps. Other lines keep their bytes. */
    edit(index: number, memo: string, steps: { text: string; done: boolean }[]) {
      const task = find(index);
      const indent = " ".repeat(task.prefix.length);
      return replace(task, [
        `${task.prefix}[${task.done ? "x" : " "}] ${withMemo(task.text, memo)}`,
        ...steps.filter(s => s.text.trim())
          .map(s => `${indent}- [${s.done ? "x" : " "}] ${s.text.replace(/[\r\n]+/g, " ")}`),
      ]);
    },
    /** Turns the open steps of a plan into plans of their own, right below it. */
    split(index: number) {
      const task = find(index);
      const block = lines.slice(task.index, task.end + 1);
      const open = task.steps.filter(s => !s.done);
      const openLines = new Set(open.map(s => s.index - task.index));
      return replace(task, [...block.filter((_, i) => !openLines.has(i)), ...open.map(s => `${task.prefix}[ ] ${s.text}`)]);
    },
  };
}
