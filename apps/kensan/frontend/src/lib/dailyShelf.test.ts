import { describe, expect, it } from "vitest";
import { readShelf, updateShelf } from "./dailyShelf";

const book = {title:"書評 [1]",target:"books/読書 1%.md"};
const site = {title:"作品",target:"https://example.com/site?q=%E6%9B%B8"};
const prefix = "---\r\ntype: daily\r\n---\r\n## 今日ひらくもの";
const suffix = "\r\n自由なメモ\r\n\r\n## 日記\r\n元の日記\r\n";

describe("daily shelf", () => {
  it("keeps Markdown readable, preserves other content and reorders persisted references", () => {
    const added = updateShelf(prefix + suffix,{type:"add",item:book});
    expect(readShelf(added)).toEqual([book]);
    expect(added.startsWith(prefix)).toBe(true);
    expect(added.endsWith(suffix)).toBe(true);
    expect(updateShelf(added,{type:"add",item:book})).toBe(added);
    const two = updateShelf(added,{type:"add",item:site,before:book.target});
    expect(readShelf(two)).toEqual([site,book]);
    const moved = updateShelf(two,{type:"move",target:site.target});
    expect(readShelf(moved)).toEqual([book,site]);
    expect(readShelf(updateShelf(moved,{type:"remove",target:book.target}))).toEqual([site]);
  });
  it("preserves malformed user edits and rejects unsafe links", () => {
    expect(() => updateShelf(prefix+"\n<!-- kensan:shelf -->\n手書き\n<!-- /kensan:shelf -->\n",{type:"add",item:book})).toThrow();
    expect(() => updateShelf("",{type:"add",item:{title:"link",target:"javascript:alert(1)"}})).toThrow();
  });
});
