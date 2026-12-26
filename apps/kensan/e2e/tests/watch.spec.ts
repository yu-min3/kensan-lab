import { expect, test, type Page } from "@playwright/test";

async function diary(page: Page) {
 await page.route("**/api/v1/files/daily/**", route => route.fulfill({ json: {
  doc: { path: "daily/example.md", mtime: "2026-10-30T00:00:00Z", meta: { type: "daily" } },
  content: "---\ntype: daily\n---\n## 今日やりたいこと\n常設画面を実機で試す\n## 日記\nPRIVATE DIARY MUST STAY HIDDEN",
 } }));
}
async function feed(page: Page) {
 await page.route("**/api/v1/feeds/latest", route => route.fulfill({ json: {
  stale: false, state: null,
  feed: {date:"2026-10-30", title:"Fixture",path:"feeds/2026/10/30.md",generatedAt:"2026-10-30T08:00:00+09:00",content:"## 確認\n### 確認済みの依頼\n出典: https://example.com/done\n受信日時: v1\n### まだ確認していない依頼\n出典: https://example.com/new\n受信日時: v1\n## 今日のニュース\n### 開発ツールの更新\n**結論:** 検索機能が追加された。\n- **Yuへの意味:** 記事の下調べが短くなる。\n- テーマ: 技術発信\n- 出典日: 2026-10-29\n- 出典: https://example.com/tool\n"},
 } }));
 await page.route("**/api/v1/feeds/acknowledgements", route => route.fulfill({ json: {items:[{key:"https://example.com/done",title:"確認済みの依頼",version:"v1"}]} }));
}

async function metrics(page:Page,current=true){
 await page.route("**/api/v1/watch/metrics",r=>r.fulfill({json:{version:1,repo:"sample/repo",zenn:"writer",devToUser:"sample",devTo:{currentPeriod:current,stale:!current,updatedAt:"2026-10-30T12:00:00+09:00",data:{month:"2026-10",items:[{title:"英語版",url:"https://dev.to/sample/post",at:"2026-10-02T00:00:00Z"}]}},publications:{data:{month:"2026-10",items:[{title:"公開した記事",url:"https://zenn.dev/writer/articles/one",at:"2026-10-01T00:00:00+09:00"}]},updatedAt:"2026-10-30T12:00:00+09:00",currentPeriod:current,stale:!current},development:{data:{week:"2026-10-26",previousAtSameTime:0,items:[{title:"実装を改善する",url:"https://github.com/sample/repo/pull/1",createdAt:"2026-10-28T10:00:00+09:00",mergedAt:"2026-10-28T12:00:00+09:00"}],days:[0,0,1,0,0,0,0],medianHours:2},updatedAt:"2026-10-30T12:00:00+09:00",currentPeriod:current,stale:!current}}}));
 await page.route("**/api/v1/projects/kensan-lab/metrics",r=>r.fulfill({json:{metrics:[{id:"github-stars",current:19,series:[{at:"2026-09-01",value:17},{at:"2026-10-30",value:19}],updatedAt:"2026-10-30T07:15:00+09:00",stale:false,delta:{days30:2}}]}}));
}
async function changes(page:Page){
 const long="詳しい検証と変更の経緯。".repeat(80);
 await page.route("**/api/v1/watch",r=>r.fulfill({json:{snapshot:{hash:"new",projects:["sample","learning","writing"].map(name=>({name,path:`projects/${name}/README.md`,date:"2026-10-30",text:`**基盤の更新を完了**\n\n${long}`,next:"動作を確認する"}))},state:{status:"failed",checkedAt:"2026-10-30T12:00:00+09:00"},result:{hash:"old",generatedAt:"2026-10-30T10:00:00+09:00",items:[{project:"sample",headline:"以前のAI見出し",change:"前回成功した要約",meaning:"根拠を確認できる",decision:"",sourceIds:["project:sample"]}],sources:[{id:"project:sample",project:"sample",date:"2026-10-29"}]},stale:true}}));
}

test("常設は意図だけを表示し、表示で既読や原本を書き換えない",async({page})=>{
 await diary(page);await feed(page);await metrics(page);const writes:string[]=[];
 page.on("request",r=>{if(r.method()!=="GET")writes.push(r.method()+" "+r.url())});
 await page.goto("/watch");
 await expect(page.getByRole("heading",{name:"ダッシュボード"})).toBeVisible();
 await expect(page.getByText("常設画面を実機で試す",{exact:true})).toBeVisible();
 await expect(page.getByText("PRIVATE DIARY MUST STAY HIDDEN")).toHaveCount(0);
 await expect(page.getByText("まだ確認していない依頼",{exact:true})).toHaveCount(0);
 await expect(page.getByText("2026-10-30 の要確認",{exact:false})).toBeVisible();
 await expect(page.getByText("確認済みの依頼",{exact:true})).toHaveCount(0);
 const interests=page.getByRole("region",{name:"関心フィード"});
 await interests.getByText(/のニュースを見る/).click();
 await expect(interests.getByText("記事の下調べが短くなる。")).toBeHidden();
 await interests.locator("summary").filter({hasText:"開発ツールの更新"}).click();
 await expect(interests.getByRole("link",{name:/開発ツールの更新/})).toHaveAttribute("href","https://example.com/tool");
 await expect(interests.getByText("記事の下調べが短くなる。")).toBeVisible();
 await expect(interests.getByText("技術発信")).toBeVisible();
 await expect(page).toHaveURL(/\/$/);
 await expect(page.getByRole("navigation").getByRole("link",{name:"常設表示"})).toHaveCount(0);
 await expect(page.getByRole("link",{name:"日記を開く"})).toHaveAttribute("href","/daily?edit=1");
 expect(writes).toEqual([]);
});
test("変化は短い見出しで表示し、遷移先で最新記録と古いAI要約を区別する",async({page})=>{
 await diary(page);await feed(page);await metrics(page);await changes(page);await page.goto("/watch");
 await expect(page.getByText("詳しい検証と変更の経緯。",{exact:false})).toHaveCount(0);
 await expect(page.getByText("以前のAI見出し",{exact:true})).toHaveCount(0);
 await page.locator("summary").filter({hasText:"sample"}).click();
 await page.getByRole("link",{name:/sample.*基盤の更新を完了/}).click();
 await expect(page).toHaveURL(/\/watch\/changes\/sample$/);
 await expect(page.getByRole("heading",{name:"最新の元の記録"})).toBeVisible();
 await expect(page.getByText("詳しい検証と変更の経緯。",{exact:false})).toBeVisible();
 await expect(page.getByText("前回成功した要約",{exact:true})).toBeVisible();
 await expect(page.getByText("AI要約のあとに記録が変わっています。上の元の記録が最新です。")).toBeVisible();
 await expect(page.getByRole("link",{name:/根拠：sample/})).toHaveAttribute("href","/portfolio#project-sample");
});
test("公開数・Stars・週次PRから集計の詳細へ遷移する",async({page})=>{
 await diary(page);await feed(page);await metrics(page);await page.goto("/watch");
 const pub=page.getByRole("link",{name:/今月公開した記事/});await expect(pub).toContainText("2 本");
 await expect(pub).toContainText("dev.to");
 await expect(page.getByText("先週同時点比",{exact:false})).toContainText("+1");
 await expect(page.getByRole("img",{name:/Stars/})).toBeVisible();
 await expect(page.getByRole("link",{name:/kensan-lab Stars/})).toContainText("19");
 await expect(page.getByRole("link",{name:/今週のマージPR/})).toContainText("1 件");
 await expect(page.getByRole("group",{name:"曜日別のマージPR数"})).toBeVisible();
 await expect(page.getByRole("img",{name:"10/28（水）: 1件"})).toBeVisible();
 await pub.click();await expect(page).toHaveURL(/\/watch\/activity#publications$/);
 await expect(page.getByRole("link",{name:"公開した記事 ↗"})).toHaveAttribute("href","https://zenn.dev/writer/articles/one");
 await expect(page.getByRole("link",{name:"実装を改善する ↗"})).toHaveAttribute("href","https://github.com/sample/repo/pull/1");
 await expect(page.getByLabel("曜日別のマージPR数")).toBeVisible();
});
test("前月・前週の値を当期の件数として表示しない",async({page})=>{
 await diary(page);await feed(page);await metrics(page,false);await page.goto("/watch");
 await expect(page.getByRole("link",{name:/今月公開した記事/})).toContainText("— 本");
 await expect(page.getByRole("link",{name:/今週のマージPR/})).toContainText("— 件");
 await expect(page.getByText("今期分は未取得")).toHaveCount(3);
});
for(const mode of ["light","dark"] as const){
 test(`${mode}: 見出し3件が1069pxで見え390pxでも横溢れしない`,async({page},info)=>{
  await diary(page);await feed(page);await metrics(page);await changes(page);await page.setViewportSize({width:1069,height:900});await page.goto("/watch");
  await page.evaluate(dark=>document.documentElement.classList.toggle("dark",dark),mode==="dark");
  const last=page.locator("summary").filter({hasText:"writing"});await expect(last).toBeVisible();
  await last.scrollIntoViewIfNeeded();await expect(last).toBeInViewport();
  await page.screenshot({path:info.outputPath(`watch-${mode}.png`),fullPage:true});
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(page.getByText("PRIVATE DIARY MUST STAY HIDDEN")).toHaveCount(0);
 });
}
test("確認済みの取得失敗を未確認0件と表示しない",async({page})=>{
 await diary(page);await feed(page);await metrics(page);
 await page.route("**/api/v1/feeds/acknowledgements",route=>route.fulfill({status:503,json:{error:"temporarily unavailable"}}));await page.goto("/watch");
 await expect(page.getByText("確認済み状態を取得できません。未確認の件数は確定していません。")).toBeVisible({timeout:15000});await expect(page.getByText("件数未確認",{exact:true})).toBeVisible();
});

test("再取得の一時的な失敗で今日の要確認を隠さない",async({page})=>{
 await page.clock.install({time:new Date("2026-10-30T03:00:00Z")});await diary(page);await feed(page);await metrics(page);
 await page.goto("/watch");const strip=page.getByRole("region",{name:"要確認"});
 await expect(strip.getByRole("link",{name:"まだ確認していない依頼"})).toBeVisible();
 let failed=0;await page.route("**/api/v1/feeds/latest",route=>{failed++;return route.fulfill({status:503,json:{error:"temporarily unavailable"}})});
 await page.clock.fastForward(61_000);
 await expect.poll(async()=>{await page.clock.fastForward(5_000);return failed},{timeout:15000}).toBeGreaterThanOrEqual(4);
 await expect(strip.getByRole("link",{name:"まだ確認していない依頼"})).toBeVisible();
 await expect(strip.getByText("の要確認",{exact:false})).toHaveCount(0);await expect(strip.getByText("1件",{exact:true})).toBeVisible();
});

async function seedDashboardDay(page:Page,date:string,content:string){
 const path=`daily/${date.replaceAll("-","/")}.md`;
 const created=await page.request.post("/api/v1/files",{data:{path,content}});expect(created.status()).toBe(201);
 return (await (await page.request.get(`/api/v1/files/${path}`)).json()) as {content:string;doc:{mtime:string}};
}

test("スマホで今日・明日の予定と一行日記を保存・編集し原本を保つ",async({page})=>{
 await page.clock.install({time:new Date("2030-12-31T13:00:00Z")});await page.setViewportSize({width:390,height:844});await feed(page);await metrics(page);
 const date="2030-12-31",tomorrow="2031-01-01";const before=await seedDashboardDay(page,date,"---\ntype: daily\n---\n## 今日やりたいこと\n\n今日の予定\n\n## 日記\n\nPRIVATE KEEP\n");
 await page.goto("/watch");await expect(page.getByText("今日の予定",{exact:true})).toBeVisible();
 const diaryCard=page.getByRole("form",{name:"一行日記を残す"});
 await expect(diaryCard.getByRole("link",{name:"日記を開く"})).toHaveAttribute("href","/daily?edit=1");
 await expect(page.getByRole("tabpanel").getByRole("textbox",{name:"一行日記"})).toHaveCount(0);
 const tabs=await page.getByRole("tablist",{name:"記入する内容"}).boundingBox();const metric=await page.getByRole("link",{name:/今月公開した記事/}).boundingBox();expect(tabs!.y).toBeGreaterThan(metric!.y);
 await page.getByRole("tab",{name:"明日やりたいことを書く"}).click();await page.getByRole("button",{name:"明日やりたいことを書く",exact:true}).click();
 await page.getByLabel("明日やりたいこと（ダッシュボードに表示）").fill("新年は読書する");await page.getByRole("button",{name:"保存する",exact:true}).click();await expect(page.getByRole("button",{name:"明日やりたいことを編集"})).toBeVisible();
 const nextPath=`daily/${tomorrow.replaceAll("-","/")}.md`;expect((await (await page.request.get(`/api/v1/files/${nextPath}`)).json()).content).toContain("新年は読書する");
 expect((await (await page.request.get("/api/v1/files/daily/2030/12/31.md")).json()).content).toBe(before.content);
 await page.getByRole("button",{name:"明日やりたいことを編集"}).click();await page.getByRole("textbox",{name:/やりたいこと（ダッシュボードに表示）/}).fill("新年は散歩する");await page.getByRole("button",{name:"保存する",exact:true}).click();await expect(page.getByRole("button",{name:"明日やりたいことを編集"})).toBeVisible();
 await page.getByRole("textbox",{name:"一行日記",exact:true}).fill("一年を振り返った");await page.getByRole("button",{name:"日記に残す"}).click();await page.getByRole("button",{name:"今の一行を編集"}).click();await page.getByRole("textbox",{name:"一行日記",exact:true}).fill("今年はよく学べた");await page.getByRole("button",{name:"変更を保存"}).click();await expect(page.getByRole("button",{name:"今の一行を編集"})).toBeVisible();
 const saved=(await (await page.request.get("/api/v1/files/daily/2030/12/31.md")).json()).content;expect(saved).toContain("PRIVATE KEEP");expect(saved).toContain("今日の予定");expect(saved).toContain("今年はよく学べた");expect(saved).not.toContain("一年を振り返った");
 await expect(page.getByText("PRIVATE KEEP",{exact:false})).toHaveCount(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await page.reload();await expect(page.getByText("今日の予定",{exact:true})).toBeVisible();await expect(page.getByText("今年はよく学べた",{exact:false})).toHaveCount(0);
});
test("日付が変わっても編集中の予定を別の日へ保存しない",async({page})=>{
 await page.clock.install({time:new Date("2031-03-31T14:59:50Z")});await feed(page);await metrics(page);await seedDashboardDay(page,"2031-03-31","# 2031-03-31\n");
 await page.goto("/watch");await page.getByRole("button",{name:"今日やりたいことを書く",exact:true}).click();await page.getByRole("textbox",{name:/やりたいこと（ダッシュボードに表示）/}).fill("日付をまたぐ入力");
 await page.clock.fastForward(40_000);await expect(page.getByText("日付が変わりました。入力中の 2031-03-31 に保存します。")).toBeVisible();await page.getByRole("button",{name:"保存する",exact:true}).click();
 await expect(page.getByRole("button",{name:"今日やりたいことを書く",exact:true})).toBeVisible();expect((await (await page.request.get("/api/v1/files/daily/2031/03/31.md")).json()).content).toContain("日付をまたぐ入力");expect((await page.request.get("/api/v1/files/daily/2031/04/01.md")).status()).toBe(404);
});
test("記録の読取り警告がプロジェクト一覧から消えない",async({page})=>{
 await diary(page);await feed(page);await metrics(page);
 await page.route("**/api/v1/watch",r=>r.fulfill({json:{snapshot:{hash:"a",projects:[],warnings:["記録を読み取れません: example"]},state:{status:"not_configured"},result:null,stale:false}}));
 await page.goto("/watch");await expect(page.getByText("一部の記録を取得できません",{exact:true})).toBeVisible();await page.getByText("一部の記録を取得できません",{exact:true}).click();await expect(page.getByText("記録を読み取れません: example",{exact:true})).toBeVisible();
});

test("日記画面から追記した本文を常設に出さず予定編集後も保持する",async({page})=>{
 await page.clock.install({time:new Date("2032-05-01T00:00:00Z")});await feed(page);await metrics(page);
 await seedDashboardDay(page,"2032-05-01","---\ntype: daily\n---\n# 2032-05-01\n\n## 今日やりたいこと\n\n散歩する\n");
 await page.goto("/daily");await page.getByRole("textbox",{name:"日記（1 行）"}).fill("PRIVATE JOURNAL ENTRY");await page.getByRole("button",{name:"残す",exact:true}).click();
 await expect(page.getByLabel("今日の日記の本文")).toContainText("PRIVATE JOURNAL ENTRY");
 await page.goto("/watch");await expect(page.getByLabel("今日やりたいことの本文")).toHaveText("散歩する");await expect(page.getByText("PRIVATE JOURNAL ENTRY",{exact:false})).toHaveCount(0);
 await page.getByRole("button",{name:"今日やりたいことを編集"}).click();await page.getByRole("textbox",{name:/やりたいこと（ダッシュボードに表示）/}).fill("本を読む");await page.getByRole("button",{name:"保存する",exact:true}).click();await expect(page.getByLabel("今日やりたいことの本文")).toHaveText("本を読む");
 const saved=(await (await page.request.get("/api/v1/files/daily/2032/05/01.md")).json()).content;expect(saved).toContain("## 日記");expect(saved).toContain("PRIVATE JOURNAL ENTRY");
 await page.getByRole("textbox",{name:"一行日記",exact:true}).fill("PRIVATE SECOND ENTRY");await page.getByRole("button",{name:"日記に残す"}).click();await expect(page.getByRole("textbox",{name:"一行日記",exact:true})).toHaveValue("");await expect(page.getByLabel("今日やりたいことの本文")).toHaveText("本を読む");await expect(page.getByText("PRIVATE SECOND ENTRY",{exact:false})).toHaveCount(0);
});

test("定期再取得で待機から成功へ変わっても日記入力を失わずAIを起動しない",async({page})=>{
 await page.clock.install({time:new Date("2033-06-01T01:01:00Z")});await diary(page);await feed(page);await metrics(page);
 let ready=false;const writes:string[]=[];
 await page.route("**/api/v1/watch",r=>r.fulfill({json:{snapshot:{hash:"x",projects:[]},state:{status:ready?"succeeded":"waiting",reasonCode:ready?undefined:"billing_blocked",checkedAt:"2033-06-01T10:00:00+09:00"},result:{hash:"x",generatedAt:ready?"2033-06-01T10:00:00+09:00":"2033-05-30T10:00:00+09:00",items:[],sources:[]},stale:!ready}}));
 page.on("request",r=>{if(r.method()!=="GET")writes.push(r.method()+" "+r.url())});
 await page.goto("/watch");const status=page.getByLabel("AI更新の状態");await expect(status).toContainText("AI更新は要再開");await expect(status).toContainText("次回確認予定 6/1 12:00 JST");
 await page.locator("summary").filter({hasText:"AI生成"}).click();await status.getByText("必要な対応を見る").click();await expect(status).toContainText("認証・利用条件を確認");
 await page.getByRole("textbox",{name:"一行日記",exact:true}).fill("まだ保存しない個人の入力");ready=true;await page.clock.fastForward(61_000);
 await expect(status).toContainText("確認済み");await expect(status).toContainText("AI生成 6/1 10:00");await expect(page.getByRole("textbox",{name:"一行日記",exact:true})).toHaveValue("まだ保存しない個人の入力");
 await expect(page.getByText("PRIVATE DIARY MUST STAY HIDDEN")).toHaveCount(0);expect(writes).toEqual([]);
});

test("予定を追加・完了・取り消ししても日記と他の節を保持する",async({page})=>{
 await page.clock.install({time:new Date("2031-05-12T03:00:00Z")});
 await seedDashboardDay(page,"2031-05-12","---\ntype: daily\n---\n## 今日やりたいこと\n\n- 読書\n\n## 日記\n\n非公開の本文\n\n## 他の節\n\n保つ\n");
 await page.goto("/");
 const input=page.getByLabel("新しい予定");
 await input.fill("散歩");
 await page.getByRole("button",{name:"＋ 追加"}).click();
 await expect(input).toHaveValue("");
 await expect(input).toBeFocused();
 await page.keyboard.insertText("買い物");
 await page.keyboard.press("Enter");
 await expect(input).toHaveValue("");
 await expect(input).toBeFocused();
 const task=page.getByRole("checkbox",{name:"散歩"});
 await task.click();await expect(task).toBeChecked();
 await expect(page.getByText("1 / 3 完了")).toBeVisible();
 await page.reload();await expect(task).toBeChecked();
 await task.click();await expect(task).not.toBeChecked();
 await expect(page.getByText("非公開の本文")).toHaveCount(0);
 const read=async()=>(await (await page.request.get("/api/v1/files/daily/2031/05/12.md")).json()).content;
 expect(await read()).toContain("- 読書\n- [ ] 散歩\n- [ ] 買い物\n\n## 日記\n\n非公開の本文\n\n## 他の節\n\n保つ");
 await page.getByRole("link",{name:"日記を開く"}).click();
 await expect(page.locator(".ProseMirror").first()).toBeFocused();
 await page.keyboard.type(" added");
 await page.getByRole("button",{name:"編集を終える"}).click();
 await expect.poll(read).toContain("非公開の本文 added");
});

test("日記のない日も最初の予定から連続入力できる",async({page})=>{
 await page.clock.install({time:new Date("2034-02-03T03:00:00Z")});
 await page.goto("/");
 const input=page.getByLabel("新しい予定");
 await input.fill("読書");
 await input.press("Enter");
 await expect(page.getByRole("checkbox",{name:"読書"})).toBeVisible();
 await expect(input).toHaveValue("");
 await expect(input).toBeFocused();
});

test("未作成の日記は直接入力でき、保存するまで作成しない",async({page})=>{
 await page.clock.install({time:new Date("2034-02-02T03:00:00Z")});
 await page.goto("/");
 await page.getByRole("link",{name:"日記を開く"}).click();
 const body=page.getByRole("textbox",{name:"日記の本文"});
 await expect(body).toBeFocused();
 await body.fill("今日の記録");
 const read=()=>page.request.get("/api/v1/files/daily/2034/02/02.md");
 expect((await read()).status()).toBe(404);
 await page.getByRole("button",{name:"日記を保存"}).click();
 await expect(page.getByLabel("日記を編集")).toContainText("今日の記録");
 expect((await (await read()).json()).content).toContain("## 日記\n\n今日の記録");
});

test("片方の取得失敗で当月合計を過小表示しない",async({page})=>{
 await page.route("**/api/v1/watch/metrics",r=>r.fulfill({json:{
  publications:{currentPeriod:true,data:{items:[{title:"記事",url:"https://zenn.dev/writer/articles/one",at:"2026-10-01T00:00:00Z"}]}},
  devToUser:"writer",devTo:{currentPeriod:false,data:null,error:"取得失敗"},
  development:{currentPeriod:false,data:null},
 }}));
 await page.goto("/");
 const card=page.getByRole("link",{name:/今月公開した記事/});
 await expect(card).toContainText("dev.to");
 await expect(card.locator("p").first()).toContainText("— 本");
 await expect(card).toContainText("1 本");
 await expect(card).toContainText("取得失敗");
});

test("昨日の未完了だけを選んで今日に持ち越し、両日の日記を保持する",async({page})=>{
 await page.clock.install({time:new Date("2036-01-01T01:00:00Z")});
 const yesterday="## 今日やりたいこと\n\n- [ ] 読書\n- 散歩\n- [x] 掃除\n\n## 日記\n\n昨日の本文\n";
 await seedDashboardDay(page,"2035-12-31",yesterday);
 await seedDashboardDay(page,"2036-01-01","## 今日やりたいこと\n\n- [x] 散歩\n\n## 日記\n\n今日の本文\n");
 await page.goto("/");
 await page.getByRole("tab",{name:"昨日やりたかったこと"}).click();
 await expect(page.getByText("未完了（2）")).toBeVisible();
 await expect(page.getByRole("tabpanel").getByRole("button",{name:/を削除$/})).toHaveCount(0);
 await expect(page.getByRole("button",{name:/今日に持ち越す/})).toHaveCount(1);
 await page.getByRole("button",{name:"読書を今日に持ち越す"}).click();
 await expect(page.getByText("今日に登録済み")).toHaveCount(2);
 await page.getByRole("tab",{name:"今日やりたいこと"}).click();
 await expect(page.getByRole("checkbox",{name:"読書"})).not.toBeChecked();
 const read=async(path:string)=>(await (await page.request.get("/api/v1/files/daily/"+path+".md")).json()).content;
 expect(await read("2035/12/31")).toBe(yesterday);
 expect(await read("2036/01/01")).toBe("## 今日やりたいこと\n\n- [x] 散歩\n- [ ] 読書\n\n## 日記\n\n今日の本文\n");
});

test("今日と明日の予定を削除し、タブを移っても元の日に復元する",async({page})=>{
 await page.clock.install({time:new Date("2037-05-10T01:00:00Z")});
 const body="## 今日やりたいこと\n\n- [x] 散歩\n- 読書\n\n## 日記\n\n残す本文\n";
 await seedDashboardDay(page,"2037-05-10",body);
 await seedDashboardDay(page,"2037-05-11","## 今日やりたいこと\n\n- 買い物\n");
 await page.goto("/");
 const read=async(day:number)=>(await (await page.request.get("/api/v1/files/daily/2037/05/"+day+".md")).json()).content;
 await page.getByRole("button",{name:"散歩を削除"}).click();
 const undo=page.getByRole("button",{name:"元に戻す"});
 await expect(undo).toBeVisible();
 expect(await read(10)).toBe(body.replace("- [x] 散歩\n",""));
 await page.getByRole("tab",{name:"明日やりたいことを書く"}).click();
 await undo.click();
 await expect.poll(()=>read(10)).toBe(body);
 await page.getByRole("button",{name:"買い物を削除"}).click();
 await expect(undo).toBeVisible();
 await page.clock.fastForward(8500);
 await expect(undo).toHaveCount(0);
 expect(await read(11)).not.toContain("買い物");
});
