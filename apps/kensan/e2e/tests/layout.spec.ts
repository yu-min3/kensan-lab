import { expect, test } from "@playwright/test";

// AppShell のレイアウト崩壊（2026-07-27）の回帰テスト。
// 症状: サイドバーが表示されず、本文が左端 200px の帯に潰れて日本語が 1 文字ずつ折り返す。
// 原因: grid の暗黙 auto-placement 頼みで、aside がフローから外れると main が 1 列目に繰り上がる。
// spec: projects/kensan-lab/docs/kensan-appshell-layout-collapse-fix.md（kensan-workspace）

const DESKTOP = { width: 1280, height: 900 };
const SIDEBAR_WIDTH = 200;

async function boxOf(locatorPromise: Promise<{ x: number; width: number } | null>) {
  const box = await locatorPromise;
  if (!box) throw new Error("要素の bounding box が取得できない（非表示?）");
  return box;
}

test("デスクトップ幅では sidebar が見え、main が 2 列目に置かれる", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/");

  const sidebar = page.getByTestId("app-sidebar");
  await expect(sidebar).toBeVisible();

  const main = await boxOf(page.locator("main").boundingBox());
  expect(main.x).toBeGreaterThanOrEqual(SIDEBAR_WIDTH);
  expect(main.width).toBeGreaterThan(DESKTOP.width / 2);
});

test("sidebar が消えても main は 2 列目に留まる", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/");

  // 拡張機能の cosmetic filter などで aside だけが消えた状況を再現する。
  // 修正前はここで main が x=0 / width=136px まで潰れていた。
  await page.addStyleTag({
    content: '[data-testid="app-sidebar"] { display: none !important; }',
  });

  const main = await boxOf(page.locator("main").boundingBox());
  expect(main.x).toBeGreaterThanOrEqual(SIDEBAR_WIDTH);
  expect(main.width).toBeGreaterThan(DESKTOP.width / 2);
});

test("本文を最後までスクロールしても sidebar の明るさ切替が見えている", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("/portfolio");

  const theme = page.getByRole("radiogroup", { name: "表示の明るさ" });
  await expect(theme).toBeInViewport();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(theme).toBeInViewport();
});

test("モバイル幅では main が全幅を使う", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  // < md では grid にならないので、明示配置（md:col-start-2）が漏れていないことを確認する
  const main = await boxOf(page.locator("main").boundingBox());
  expect(main.x).toBe(0);
  expect(main.width).toBe(390);
});

test("日記の日本語変換から自動保存まで本文の位置が変わらない", async ({ page }) => {
  await page.setViewportSize({ width: 413, height: 844 });
  await page.goto("/daily?date=2026-01-13");
  await page.getByRole("button", { name: "日記を書く" }).click();
  const editor = page.locator(".ProseMirror");
  await editor.locator("h1").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("本文");
  const actions = page.getByRole("button", { name: "編集を終える" }).locator("..");
  await expect(actions).toContainText("未保存");
  await expect(actions).toContainText("保存済");
  const layout = async () => ({
    heading: (await editor.locator("h1").boundingBox())?.y,
    body: (await editor.locator("p").last().boundingBox())?.y,
    width: (await actions.boundingBox())?.width,
  });
  const before = await layout();
  const session = await page.context().newCDPSession(page);
  await session.send("Input.imeSetComposition", { text: "にほんご", selectionStart: 4, selectionEnd: 4 });
  await expect(editor).toContainText("本文にほんご");
  // 候補全体が選択されている間は、文書先頭の仮想カーソルが外れる。
  await session.send("Input.imeSetComposition", { text: "日本語", selectionStart: 0, selectionEnd: 3 });
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("日本語");
  expect(await layout()).toEqual(before);
  await session.send("Input.insertText", { text: "日本語" });
  await expect(editor).toContainText("本文日本語");
  await expect(actions).toContainText("未保存");
  expect(await layout()).toEqual(before);
  await expect(actions).toContainText("保存済");
  expect(await layout()).toEqual(before);
});

test("人生でやりたいことの候補選択と保存で先頭・途中の見出しが動かない", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  const content = "# 目標\n\nサンプル\n\n# 次の目標\n\n本文\n";
  await page.route("**/api/v1/files/notes/**", route => route.fulfill({
    json: { doc: { mtime: route.request().method() === "PUT" ? "saved" : "initial" }, content },
  }));
  await page.goto("/life");
  const editor = page.locator(".ProseMirror");
  await editor.locator("p").last().click();
  await page.keyboard.press("End");
  const headings = editor.locator("h1");
  await expect(headings).toHaveCount(2);
  await expect(headings.last()).toHaveCSS("margin-top", "20px");
  const positions = () => headings.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().top));
  const before = await positions();
  const session = await page.context().newCDPSession(page);
  await session.send("Input.imeSetComposition", { text: "日本語", selectionStart: 0, selectionEnd: 3 });
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("日本語");
  await expect(page.getByText("未保存…")).toBeVisible();
  expect(await positions()).toEqual(before);
  await session.send("Input.insertText", { text: "日本語" });
  await expect(page.getByText("保存済")).toBeVisible();
  expect(await positions()).toEqual(before);
});
