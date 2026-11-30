import { dailySection } from "./dailyIntentions";

export type ShelfRef = { title: string; target: string };
export type ShelfAction =
  | { type: "add"; item: ShelfRef; before?: string }
  | { type: "remove"; target: string }
  | { type: "move"; target: string; before?: string };

const heading = "今日ひらくもの";
const start = "<!-- kensan:shelf -->";
const end = "<!-- /kensan:shelf -->";
const row = /^- \[((?:\\.|[^\\\]])*)\]\(<([^<>\s]+)>\)$/;

export function safeTarget(target: string) {
  if (/^https?:\/\//i.test(target)) {
    try { return Boolean(new URL(target).hostname); } catch { return false; }
  }
  return /^(books|projects)\//.test(target) && target.endsWith(".md") &&
    !target.split("/").includes("..") && !/[\\\u0000-\u001f]/.test(target);
}

function region(content: string) {
  const section = dailySection(content, heading);
  if (!section) return null;
  const body = content.slice(section.start, section.end);
  const first = /^<!-- kensan:shelf -->\r?$/m.exec(body);
  const last = /^<!-- \/kensan:shelf -->\r?$/m.exec(body);
  if (!first && !last) return null;
  if (!first || !last || first.index >= last.index) throw new Error("日記の作品リストの区切りを確認してください。");
  return { from: section.start + first.index, to: section.start + last.index + end.length,
    lines: body.slice(first.index + start.length, last.index).trim().split(/\r?\n/).filter(Boolean) };
}

export function readShelf(content: string): ShelfRef[] {
  return (region(content)?.lines ?? []).map(line => {
    const match = row.exec(line);
    if (!match) throw new Error("日記の作品リストの書式を確認してください。");
    const target = /^https?:\/\//i.test(match[2]) ? match[2] : decodeURIComponent(match[2]).replace(/^\.\.\/\.\.\/\.\.\//, "");
    if (!safeTarget(target)) throw new Error("日記の作品リンクを確認してください。");
    return {title:match[1].replace(/\\(.)/g,"$1"),target};
  });
}

export function updateShelf(content: string, action: ShelfAction) {
  const entries = readShelf(content);
  const target = action.type === "add" ? action.item.target : action.target;
  const existing = entries.find(item => item.target === target);
  if (action.type === "add" && existing || action.type !== "add" && !existing) return content;
  const result = entries.filter(item => item.target !== target);
  if (action.type !== "remove") {
    if (target === action.before) return content;
    const item = action.type === "add" ? action.item : existing!;
    if (!safeTarget(item.target)) throw new Error("このリンクは保存できません。");
    const insertion = result.findIndex(other => other.target === action.before);
    result.splice(insertion < 0 ? result.length : insertion, 0, item);
  }
  const nl = content.includes("\r\n") ? "\r\n" : "\n";
  const block = [start, ...result.map(item => {
    const label = item.title.replace(/[\r\n]+/g, " ").replace(/[\\[\]]/g, "\\$&");
    const dest = /^https?:\/\//i.test(item.target) ? new URL(item.target).href :
      "../../../" + item.target.split("/").map(encodeURIComponent).join("/");
    return `- [${label}](<${dest}>)`;
  }), end].join(nl);
  const current = region(content);
  if (current) return content.slice(0,current.from) + block + content.slice(current.to);
  const section = dailySection(content, heading);
  if (section) return content.slice(0,section.start) + nl + nl + block + nl + content.slice(section.start);
  return content + nl + nl + "## " + heading + nl + nl + block + nl;
}
