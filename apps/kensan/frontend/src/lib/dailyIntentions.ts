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

// Only single-line, top-level bullets are interactive. Keep prose, code and
// nested lists as Markdown, and do not reorder the original file on toggle.
export function intentionRows(body: string) {
  const lines = body.split(/\r?\n/);
  const tasks: { index: number; text: string; done: boolean; prefix:string }[] = [];
  for (const node of unified().use(remarkParse).parse(body).children) {
    if (node.type !== "list" || node.ordered) continue;
    for (const item of node.children) {
      const pos = item.position;
      if (!pos || pos.start.line !== pos.end.line) continue;
      const index = pos.start.line - 1;
      const match = lines[index].match(/^([-*+]\s+)(?:\[([ xX])\]\s+)?(.+)$/);
      if (match) tasks.push({index, prefix:match[1], done:match[2]?.toLowerCase()==="x",text:match[3]});
    }
  }
  const taken=new Set(tasks.map(t=>t.index));
  return {
    tasks,
    rest:lines.map((l,i)=>taken.has(i)?"":l).join("\n").trim(),
    remove(index:number){
      if(!taken.has(index))throw new Error("対象の予定がありません");
      const remaining=lines.filter((_,i)=>i!==index).join("\n").trim();
      return {
        remaining,
        restore(current:string){
          // Preserve later edits. Only use the original position when the list still matches.
          if(current.replace(/\r\n/g,"\n")===remaining)return body;
          return [lines[index],current].filter(Boolean).join("\n\n");
        },
      };
    },
    toggle(index:number){
      const task=tasks.find(t=>t.index===index);
      if(!task)throw new Error("対象の予定がありません");
      return lines.map((line,i)=>i===index?task.prefix+(task.done?"[ ] ":"[x] ")+task.text:line).join("\n");
    },
  };
}
