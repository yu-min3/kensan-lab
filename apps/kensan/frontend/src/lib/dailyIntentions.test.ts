import { expect, it } from "vitest";
import { carryBlock, intentionRows, readIntentions, writeIntentions } from "./dailyIntentions";

it("preserves frontmatter and private sections while changing intentions", () => {
  const before = "---\ntype: daily\n---\n# 2026-10-29\n\n秘密の前文\n\n## 今日やりたいこと\n\n- 買い物\n\n## 日記\n\n秘密の本文\n";
  const updated = writeIntentions(before, "- 散歩");
  expect(updated).toBe(before.replace("- 買い物", "- 散歩"));
  expect(readIntentions(updated)).toBe("- 散歩");
});
it("ignores headings inside fenced code and blockquotes", () => {
  for (const example of ["```md\n## 今日やりたいこと\n秘密\n```", "> ## 今日やりたいこと\n> 秘密"]) {
    expect(readIntentions(example)).toBe("");
  }
});
it("stops at setext headings and preserves nested headings and fenced code", () => {
  expect(readIntentions("## 今日やりたいこと\n\n散歩\n\n日記\n----\n秘密")).toBe("散歩");
  expect(readIntentions("## 今日やりたいこと\n### 朝\n散歩\n```\n## サンプル\n```\n## 日記\n秘密")).toContain("## サンプル");
});
it("adds an explicit section without modifying the existing diary", () => {
  const before = "# 今日\n\n自由な日記\n";
  expect(readIntentions(before)).toBe("");
  expect(writeIntentions(before, "散歩")).toBe(before + "\n## 今日やりたいこと\n\n散歩\n\n");
});
it("preserves CRLF and refuses section-breaking edits or an unclosed fence", () => {
  const before = "## 今日やりたいこと\r\n\r\n前\r\n\r\n## 日記\r\n秘密\r\n";
  expect(writeIntentions(before, "後")).toBe(before.replace("前", "後"));
  expect(() => writeIntentions(before, "## 新しい大見出し\n後")).toThrow();
  expect(() => writeIntentions("```\n未完のコード", "散歩")).toThrow();
});

it("checks one bullet without editing nested, quoted, or fenced examples",()=>{
 const source="- 散歩\n- [x] 読書\n- 親\n  - 子\n\n> - 引用\n\n```\n- sample\n```";
 const rows=intentionRows(source);
 expect(rows.tasks.map(t=>t.text)).toEqual(["散歩","読書"]);
 expect(rows.toggle(0)).toBe(source.replace("- 散歩","- [x] 散歩"));
 expect(rows.toggle(1)).toBe(source.replace("[x]","[ ]"));
 expect(rows.rest).toContain("- 親\n  - 子");
});

it("同名の完了行だけを削除し、復元時には後から書いた内容も残す",()=>{
 const source="- 散歩\n* [X] 散歩\n- 読書";
 const removed=intentionRows(source).remove(1);
 expect(removed.remaining).toBe("- 散歩\n- 読書");
 expect(removed.restore(removed.remaining)).toBe(source);
 expect(removed.restore("- 散歩\n- [x] 読書")).toBe("* [X] 散歩\n\n- 散歩\n- [x] 読書");
});

const plan = "- [ ] 記事を書く @memo(図から始める) @id(a1)\n  - [x] 構成を決める\n  - [ ] 図を描く\n  - [ ] 推敲する\n- [ ] 散歩";

it("手順と引き継ぎを一つの予定として読み、管理用のタグは表示しない", () => {
  const { tasks, rest } = intentionRows(plan);
  expect(tasks.map(t => [t.label, t.memo, t.steps.map(s => s.text)])).toEqual([
    ["記事を書く", "図から始める", ["構成を決める", "図を描く", "推敲する"]], ["散歩", "", []],
  ]);
  expect(rest).toBe("");
});
it("手順のチェックはその行だけを変える", () => {
  expect(intentionRows(plan).toggle(2)).toBe(plan.replace("[ ] 図を描く", "[x] 図を描く"));
});
it("引き継ぎの丸かっこや改行で記法を壊さず、他のタグと行を残す", () => {
  const rows = intentionRows(plan);
  const edited = rows.edit(0, "次は (B案)\nから", [...rows.tasks[0].steps, { text: "公開する", done: false }]);
  expect(edited).toBe("- [ ] 記事を書く @id(a1) @memo(次は （B案） から)\n  - [x] 構成を決める\n  - [ ] 図を描く\n  - [ ] 推敲する\n  - [ ] 公開する\n- [ ] 散歩");
  expect(intentionRows(edited).tasks[0].memo).toBe("次は （B案） から");
  expect(intentionRows(edited).edit(0, "", [])).toBe("- [ ] 記事を書く @id(a1)\n- [ ] 散歩");
});
it("既存の手順の空白と、複数ある引き継ぎを失わない", () => {
  const source = "- [ ] 作業 @memo(確認  事項) @memo(再開位置)\n  - [ ] `a  b` を直す";
  const rows = intentionRows(source);
  expect(rows.tasks[0].memo).toBe("確認  事項 / 再開位置");
  expect(rows.edit(0, rows.tasks[0].memo, rows.tasks[0].steps)).toBe("- [ ] 作業 @memo(確認  事項 / 再開位置)\n  - [ ] `a  b` を直す");
});
it("残った手順だけを別の予定に分け、削除と復元は手順ごと扱う", () => {
  const done = intentionRows(plan).toggle(0);
  expect(intentionRows(done).split(0)).toBe("- [x] 記事を書く @memo(図から始める) @id(a1)\n  - [x] 構成を決める\n- [ ] 図を描く\n- [ ] 推敲する\n- [ ] 散歩");
  const removed = intentionRows(plan).remove(0);
  expect(removed.remaining).toBe("- [ ] 散歩");
  expect(removed.restore(removed.remaining)).toBe(plan);
});
it("翌日へは引き継ぎと残った手順だけを運ぶ", () => {
  expect(carryBlock(intentionRows(plan).tasks[0])).toBe("- [ ] 記事を書く @memo(図から始める) @id(a1)\n  - [ ] 図を描く\n  - [ ] 推敲する");
});
it("説明や入れ子のある手順は予定として書き換えない", () => {
  const nested = "- 親\n  - [ ] 子\n    - 孫\n- 親2\n\n  説明\n- 親3\n  - ただの箇条書き";
  expect(intentionRows(nested).tasks).toEqual([]);
  expect(intentionRows(nested).rest).toBe(nested);
});
