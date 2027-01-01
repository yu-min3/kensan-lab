import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { api, ApiError } from "../../lib/api";
import { DailyPage } from "../../pages/DailyPage";
import { TodayDiary } from "./TodayDiary";
import { ToastProvider } from "../ui/toast";

vi.mock("../editors/MilkdownEditor", () => ({ MilkdownEditor: ({ defaultValue, onChange }: { defaultValue: string; onChange: (body: string) => void }) =>
  <textarea aria-label="テスト用本文エディタ" defaultValue={defaultValue} onChange={event => onChange(event.target.value)} /> }));
afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); });
function mount(dashboard = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter>{dashboard ? <TodayDiary /> : <DailyPage />}</MemoryRouter></QueryClientProvider>);
}
function mockFile() {
  vi.spyOn(api, "file").mockResolvedValue({ content: "---\ntype: daily\n---\n\n朝のメモ\n\n## 自由な見出し\n\n夕方のこと", doc: { path: "daily/test.md", mtime: "initial", size: 1, meta: {} } });
}
it("edits and appends the free-form diary in place", async () => {
  mockFile();
  const save = vi.spyOn(api, "putFile").mockResolvedValue({ doc: { path: "daily/test.md", mtime: "saved", size: 1, meta: {} } });
  mount();
  await waitFor(() => expect(screen.getByLabelText("今日の日記の本文").textContent).toContain("夕方のこと"));
  fireEvent.click(screen.getByRole("button", { name: "編集・追記" }));
  const editor = await screen.findByLabelText("テスト用本文エディタ");
  fireEvent.change(editor, { target: { value: "朝のメモ\n\n追記したこと" } });
  fireEvent.click(screen.getByRole("button", { name: "編集を終える" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][1]).toContain("追記したこと");
  await waitFor(() => expect(screen.getByLabelText("今日の日記の本文").textContent).toContain("追記したこと"));
});
it("keeps the draft visible on a conflict", async () => {
  mockFile();
  vi.spyOn(api, "putFile").mockRejectedValue(new ApiError(409, "conflict"));
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "編集・追記" }));
  fireEvent.change(await screen.findByLabelText("テスト用本文エディタ"), { target: { value: "消したくない入力" } });
  fireEvent.click(screen.getByRole("button", { name: "編集を終える" }));
  await waitFor(() => expect((screen.getByLabelText("保存できていない入力") as HTMLTextAreaElement).value).toBe("消したくない入力"));
});

it("shows only explicit intentions and keeps private diary text out of the dashboard", async () => {
  vi.spyOn(api, "file").mockResolvedValue({ content: "---\ntype: daily\n---\n# 日付\n\n秘密の前文\n\n## 今日やりたいこと\n\n散歩する\n\n## 日記\n\n秘密の感想", doc: { path: "daily/test.md", mtime: "initial", size: 1, meta: {} } });
  mount(true);
  await screen.findByText("散歩する");
  expect(screen.queryByText(/秘密/)).toBeNull();
  expect(screen.getByRole("link", { name: "日記を開く" }).getAttribute("href")).toBe("/daily?edit=1");
  fireEvent.click(screen.getByRole("button", { name: "今日やりたいことを編集" }));
  expect((screen.getByLabelText("今日やりたいこと（ダッシュボードに表示）") as HTMLTextAreaElement).value).toBe("散歩する");
  expect(screen.queryByText(/秘密/)).toBeNull();
});
it("does not fall back to diary text when the intentions section is absent", async () => {
  mockFile();
  mount(true);
  await screen.findByRole("button", { name: "今日やりたいことを書く" });
  expect(screen.queryByText("朝のメモ")).toBeNull();
  expect(screen.queryByText("夕方のこと")).toBeNull();
});
it("retains public input on a conflict without exposing the rest of the diary", async () => {
  mockFile();
  vi.spyOn(api, "putFile").mockRejectedValue(new ApiError(409, "conflict"));
  mount(true);
  fireEvent.click(await screen.findByRole("button", { name: "今日やりたいことを書く" }));
  fireEvent.change(screen.getByRole("textbox", { name: /やりたいこと（ダッシュボードに表示）/ }), { target: { value: "買い物に行く" } });
  fireEvent.click(screen.getByRole("button", { name: "保存する" }));
  await screen.findByRole("alert");
  expect((screen.getByRole("textbox", { name: /やりたいこと（ダッシュボードに表示）/ }) as HTMLTextAreaElement).value).toBe("買い物に行く");
  expect(screen.queryByText("朝のメモ")).toBeNull();
});

it("keeps the original revision for recovered input and rebases explicitly after a conflict", async () => {
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
  sessionStorage.setItem(`kensan:intentions:${date}`, JSON.stringify({ text: "回収した予定", mtime: "old" }));
  vi.spyOn(api, "file").mockResolvedValue({ content: "## 今日やりたいこと\n\n他からの予定\n\n## 日記\n\n新しい個人の記録", doc: { path: "daily/test.md", mtime: "new", size: 1, meta: {} } });
  const put = vi.spyOn(api, "putFile").mockRejectedValue(new ApiError(409, "conflict"));
  mount(true);
  fireEvent.click(await screen.findByRole("button", { name: "今日やりたいことを編集" }));
  expect((screen.getByRole("textbox", { name: /やりたいこと（ダッシュボードに表示）/ }) as HTMLTextAreaElement).value).toBe("回収した予定");
  fireEvent.click(screen.getByRole("button", { name: "保存する" }));
  await screen.findByRole("alert");
  expect(put.mock.calls[0][2]).toBe("old");
  fireEvent.click(screen.getByRole("button", { name: "入力を残して最新の内容を取り込む" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "保存する" }));
  await waitFor(() => expect(put).toHaveBeenCalledTimes(2));
  expect(put.mock.calls[1][2]).toBe("new");
  expect(put.mock.calls[1][1]).toContain("新しい個人の記録");
  expect(screen.queryByText("新しい個人の記録")).toBeNull();
});

it("明日の予定を別の日付へ保存し、タブ切替でも入力を保持する",async()=>{
 const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Tokyo"}).format(new Date());
 const next=new Date(`${date}T12:00:00Z`);next.setUTCDate(next.getUTCDate()+1);const tomorrow=next.toISOString().slice(0,10);
 vi.spyOn(api,"file").mockImplementation(async path=>({content:`## 今日やりたいこと\n\n${path.includes(tomorrow.replaceAll("-","/"))?"明日の予定A":"今日の予定A"}\n\n## 日記\n\nPRIVATE BODY`,doc:{path,mtime:"base",size:1,meta:{}}}));
 const put=vi.spyOn(api,"putFile").mockResolvedValue({doc:{path:"daily/test.md",mtime:"saved",size:1,meta:{}}});
 mount(true);fireEvent.click(screen.getByRole("tab",{name:"明日やりたいことを書く"}));
 fireEvent.click(await screen.findByRole("button",{name:"明日やりたいことを編集"}));
 fireEvent.change(screen.getByRole("textbox", { name: /やりたいこと（ダッシュボードに表示）/ }),{target:{value:"明日は読書"}});
 fireEvent.click(screen.getByRole("tab",{name:"今日やりたいこと"}));
 await screen.findByText("今日の予定A");fireEvent.click(screen.getByRole("tab",{name:"明日やりたいことを書く"}));
 fireEvent.click(await screen.findByRole("button",{name:"明日やりたいことを編集"}));expect((screen.getByRole("textbox", { name: /やりたいこと（ダッシュボードに表示）/ }) as HTMLTextAreaElement).value).toBe("明日は読書");
 fireEvent.click(screen.getByRole("button",{name:"保存する"}));await waitFor(()=>expect(put).toHaveBeenCalledTimes(1));
 expect(put.mock.calls[0][0]).toBe(`daily/${tomorrow.replaceAll("-","/")}.md`);expect(put.mock.calls[0][1]).toContain("PRIVATE BODY");expect(screen.queryByText("PRIVATE BODY")).toBeNull();
});
it("一行日記を予定から分離して保存し、その場で編集する",async()=>{
 let content="## 今日やりたいこと\n\n散歩する\n\n## 日記\n\nPRIVATE BODY\n";let revision="base";
 vi.spyOn(api,"file").mockImplementation(async path=>({content,doc:{path,mtime:revision,size:1,meta:{}}}));
 vi.spyOn(api,"putFile").mockImplementation(async(path,next,mtime)=>{expect(mtime).toBe(revision);content=next;revision+="1";return {doc:{path,mtime:revision,size:1,meta:{}}};});
 mount(true);await screen.findByText("散歩する");
 fireEvent.change(screen.getByRole("textbox",{name:"一行日記"}),{target:{value:"いい一日だった"}});fireEvent.click(screen.getByRole("button",{name:"日記に残す"}));
 fireEvent.click(await screen.findByRole("button",{name:"今の一行を編集"}));fireEvent.change(screen.getByRole("textbox",{name:"一行日記"}),{target:{value:"読書できてよかった"}});fireEvent.click(screen.getByRole("button",{name:"変更を保存"}));
 await waitFor(()=>expect((screen.getByRole("textbox",{name:"一行日記"}) as HTMLTextAreaElement).value).toBe(""));expect(content).toContain("読書できてよかった");expect(screen.queryByText("読書できてよかった")).toBeNull();expect(screen.getByText("散歩する")).toBeTruthy();expect(content).not.toContain("いい一日だった");expect(content).toContain("散歩する");expect(screen.queryByText("PRIVATE BODY")).toBeNull();
});

it("日記画面の一行追加も予定節へ混入させない", async () => {
 const before="---\ntype: daily\n---\n# 日付\n\n## 今日やりたいこと\n\n散歩する\n";
 vi.spyOn(api,"file").mockResolvedValue({content:before,doc:{path:"daily/test.md",mtime:"base",size:1,meta:{}}});
 const put=vi.spyOn(api,"putFile").mockResolvedValue({doc:{path:"daily/test.md",mtime:"saved",size:1,meta:{}}});
 mount();
 await screen.findByText("散歩する");
 fireEvent.change(screen.getByRole("textbox",{name:"日記（1 行）"}),{target:{value:"個人の日記を追記"}});
 fireEvent.click(screen.getByRole("button",{name:"残す"}));
 await waitFor(()=>expect(put).toHaveBeenCalledTimes(1));
 expect(put.mock.calls[0][1]).toMatch(/散歩する\s+## 日記\s+- \d{2}:\d{2} 個人の日記を追記/);
});

const plansFile = (plans: string) => {
  const state = { content: `## 今日やりたいこと\n\n${plans}\n\n## 日記\n`, revision: 0 };
  vi.spyOn(api, "file").mockImplementation(async path => ({ content: state.content, doc: { path, mtime: "r" + state.revision, size: 1, meta: {} } }));
  vi.spyOn(api, "putFile").mockImplementation(async (path, next) => { state.content = next; state.revision++; return { doc: { path, mtime: "r" + state.revision, size: 1, meta: {} } }; });
  return state;
};
function mountWithToasts() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><ToastProvider><TodayDiary /></ToastProvider></MemoryRouter></QueryClientProvider>);
}
it("同名の予定があっても、完了した予定の手順だけを分ける", async () => {
  const state = plansFile("- [x] 読書 @id(a)\n  - [ ] 一章\n- [ ] 読書 @id(b)\n  - [ ] 二章");
  mountWithToasts();
  fireEvent.click((await screen.findAllByRole("checkbox", { name: "読書" }))[0]);
  fireEvent.click(await screen.findByRole("button", { name: "別の予定にする" }));
  await waitFor(() => expect(state.content).toContain("- [x] 読書 @id(a)\n  - [ ] 一章\n- [x] 読書 @id(b)\n- [ ] 二章"));
});
it("同名の予定を削除しても、書きかけの引き継ぎを別の予定へ移さない", async () => {
  const state = plansFile("- [ ] 読書\n- [ ] 読書");
  mountWithToasts();
  fireEvent.click((await screen.findAllByRole("button", { name: "読書の手順と引き継ぎ" }))[0]);
  fireEvent.change(screen.getByRole("textbox", { name: "引き継ぎ" }), { target: { value: "一冊目の続き" } });
  fireEvent.click(screen.getAllByRole("button", { name: "読書を削除" })[0]);
  await waitFor(() => expect(screen.getAllByRole("checkbox", { name: "読書" })).toHaveLength(1));
  expect(screen.queryByDisplayValue("一冊目の続き")).toBeNull();
  expect(state.content).not.toContain("一冊目の続き");
});
it("引き継ぎの書きかけは別の日を見て戻っても残り、日付が変わっても元の日に保存する", async () => {
  plansFile("- [ ] 散歩");
  const put = vi.mocked(api.putFile);
  mountWithToasts();
  const openRow = async () => fireEvent.click(await screen.findByRole("button", { name: "散歩の手順と引き継ぎ" }));
  await openRow();
  fireEvent.change(screen.getByRole("textbox", { name: "引き継ぎ" }), { target: { value: "川沿いから" } });
  fireEvent.click(screen.getByRole("tab", { name: "昨日やりたかったこと" }));
  fireEvent.click(screen.getByRole("tab", { name: "今日やりたいこと" }));
  await screen.findByDisplayValue("川沿いから");
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86_400_000);
  const RealDate = Date;
  vi.stubGlobal("Date", class extends RealDate { constructor(...a: []) { super(...(a.length ? a : [RealDate.now()]) as []); } });
  try {
    fireEvent.focus(window);
    await screen.findByText(/日付が変わりました/);
    fireEvent.click(screen.getByRole("button", { name: "引き継ぎを保存" }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put.mock.calls[0][0]).toBe(`daily/${day.replaceAll("-", "/")}.md`);
    expect(put.mock.calls[0][1]).toContain("- [ ] 散歩 @memo(川沿いから)");
  } finally { vi.unstubAllGlobals(); }
});
it("IDが違う同名の予定は持ち越せ、同じ予定は登録済みにする", async () => {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
  vi.spyOn(api, "file").mockImplementation(async path => ({ content: path.includes(today.replaceAll("-", "/"))
    ? "## 今日やりたいこと\n\n- [ ] 読書 @id(b)\n- [ ] 散歩 @memo(書き足した)\n" : "## 今日やりたいこと\n\n- [ ] 読書 @id(a)\n- [ ] 散歩\n",
    doc: { path, mtime: "m", size: 1, meta: {} } }));
  mountWithToasts();
  fireEvent.click(screen.getByRole("tab", { name: "昨日やりたかったこと" }));
  await screen.findByRole("button", { name: "読書を今日に持ち越す" });
  expect(screen.getAllByText("今日に登録済み")).toHaveLength(1);
});
it("区別できない同名の予定は、行がずれても書きかけを引き継がない", async () => {
  plansFile("- [ ] 散歩\n- [ ] 読書\n- [ ] 読書");
  mountWithToasts();
  fireEvent.click((await screen.findAllByRole("button", { name: "読書の手順と引き継ぎ" }))[1]);
  fireEvent.change(screen.getByRole("textbox", { name: "引き継ぎ" }), { target: { value: "二冊目の続き" } });
  fireEvent.click(screen.getByRole("button", { name: "散歩の手順と引き継ぎ" }));
  fireEvent.change(screen.getByRole("textbox", { name: "散歩に手順を追加" }), { target: { value: "靴を出す" } });
  fireEvent.click(screen.getAllByRole("button", { name: "手順を足す" })[0]);
  await screen.findByRole("checkbox", { name: "靴を出す" });
  expect(screen.queryByDisplayValue("二冊目の続き")).toBeNull();
});
it("入力中に保存済みの引き継ぎが変わったら、置き換える前に選ばせる", async () => {
  const state = plansFile("- [ ] 散歩 @memo(元の文)");
  mountWithToasts();
  fireEvent.click(await screen.findByRole("button", { name: "散歩の手順と引き継ぎ" }));
  fireEvent.change(screen.getByRole("textbox", { name: "引き継ぎ" }), { target: { value: "手元の文" } });
  state.content = state.content.replace("元の文", "別端末の文"); state.revision++;
  fireEvent.click(screen.getByRole("tab", { name: "明日やりたいことを書く" }));
  fireEvent.click(screen.getByRole("tab", { name: "今日やりたいこと" }));
  expect((await screen.findByText(/入力中に引き継ぎが変わりました/)).textContent).toContain("別端末の文");
  expect(screen.queryByRole("button", { name: "引き継ぎを保存" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "最新を使う" }));
  await screen.findByDisplayValue("別端末の文");
  expect(state.content).toContain("別端末の文");
});
it("一行日記の保存中に選んだ予定名は、保存後に入力へ置く", async () => {
  plansFile("- [ ] 散歩\n- [ ] 買い物");
  mountWithToasts();
  fireEvent.click(await screen.findByRole("checkbox", { name: "散歩" }));
  await screen.findByText("日記に残す", { selector: "button" });
  await waitFor(() => expect((screen.getByRole("checkbox", { name: "買い物" }) as HTMLInputElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("checkbox", { name: "買い物" }));
  await waitFor(() => expect(screen.getAllByText("日記に残す", { selector: "button" })).toHaveLength(2));
  const notes = screen.getAllByText("日記に残す", { selector: "button" });
  let release = () => {};
  const save = vi.mocked(api.putFile).getMockImplementation()!;
  vi.mocked(api.putFile).mockImplementationOnce(async (...args) => { await new Promise<void>(r => { release = r; }); return save(...args); });
  const input = screen.getByRole("textbox", { name: "一行日記" }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "先の一行" } });
  fireEvent.submit(input.form!);
  await waitFor(() => expect(input.disabled).toBe(true));
  for (const button of notes) fireEvent.click(button);
  await waitFor(() => expect(api.putFile).toHaveBeenCalledTimes(3));
  release();
  await waitFor(() => expect(input.value).toBe("散歩： 買い物："));
});
it("削除した予定の書きかけを、後から足した同名の予定に出さない", async () => {
  const state = plansFile("- [ ] 読書");
  mountWithToasts();
  const name = { name: "読書の手順と引き継ぎ" };
  fireEvent.click(await screen.findByRole("button", name));
  fireEvent.change(screen.getByRole("textbox", { name: "引き継ぎ" }), { target: { value: "前の続き" } });
  fireEvent.click(screen.getByRole("button", { name: "読書を削除" }));
  await waitFor(() => expect(screen.queryByRole("button", name)).toBeNull());
  fireEvent.change(screen.getByRole("textbox", { name: "新しい予定" }), { target: { value: "読書" } });
  fireEvent.click(screen.getByRole("button", { name: "＋ 追加" }));
  await screen.findByRole("button", name);
  expect(screen.queryByDisplayValue("前の続き")).toBeNull();
  expect(state.content).not.toContain("前の続き");
});
it("同名の予定を足してから元を削除しても、書きかけを残った方へ出さない", async () => {
  plansFile("- [ ] 読書");
  mountWithToasts();
  const name = { name: "読書の手順と引き継ぎ" };
  fireEvent.click(await screen.findByRole("button", name));
  fireEvent.change(screen.getByRole("textbox", { name: "引き継ぎ" }), { target: { value: "一冊目の続き" } });
  fireEvent.change(screen.getByRole("textbox", { name: "新しい予定" }), { target: { value: "読書" } });
  fireEvent.click(screen.getByRole("button", { name: "＋ 追加" }));
  await waitFor(() => expect(screen.getAllByRole("button", name)).toHaveLength(2));
  fireEvent.click(screen.getAllByRole("button", { name: "読書を削除" })[0]);
  await waitFor(() => expect(screen.getAllByRole("button", name)).toHaveLength(1));
  expect(screen.queryByDisplayValue("一冊目の続き")).toBeNull();
});
