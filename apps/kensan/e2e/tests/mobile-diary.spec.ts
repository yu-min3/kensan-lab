import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 375, height: 667 }, hasTouch: true });

test("ログイン済みの Cookie 付きで manifest を取得する", async ({page,context,baseURL}) => {
  await context.addCookies([{name:"session",value:"active",url:baseURL!,httpOnly:true}]);
  await page.route("**/daily/manifest.webmanifest", async route => {
    const cookie = await route.request().headerValue("cookie");
    if (!cookie?.includes("session=active")) {
      await route.fulfill({status:302,headers:{location:"/login"}});
    } else await route.continue();
  });
  await page.goto("/daily/write");
  const session = await context.newCDPSession(page);
  const manifest = await session.send("Page.getAppManifest");
  expect(JSON.parse(manifest.data ?? "{}").start_url).toBe("/daily/write");
});

test("認証切れは入力前に表示し、再認証後は保存操作済みの一行だけ再送する", async ({page, context}) => {
  await context.route("**/api/v1/daily**", route => route.fulfill({status:302,headers:{location:"/login"}}));
  await page.goto("/daily/write");
  await expect(page.getByRole("link",{name:/ログイン/})).toBeVisible();
  const line = page.getByLabel("一行日記");
  await line.fill("再認証の確認");
  await page.getByRole("button").click();
  await expect(page.getByRole("button",{name:"再送する"})).toBeEnabled();
  await expect(line).toHaveValue("再認証の確認");
  await context.unroute("**/api/v1/daily**");
  await page.reload();
  await expect(page.getByRole("status")).toContainText("保存しました");
  await expect(line).toHaveValue("");
});

test("オフラインで下書きを保持し、保存操作後に接続が戻れば再送する", async ({ page, context }) => {
  await page.goto("/daily/write");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await context.setOffline(true);
  const line = page.getByLabel("一行日記");
  await line.fill("一行目\n二行目");
  await page.reload();
  await expect(line).toHaveValue("一行目\n二行目");
  await page.getByRole("button").click();
  await expect(page.getByRole("status")).toContainText("オフライン");
  await expect(line).toHaveValue("一行目\n二行目");
  await context.setOffline(false);
  await expect(page.getByRole("status")).toContainText("保存しました");
  await expect(line).toHaveValue("");
});

test("日をまたいだ下書きは日付を選べる。サーバー障害時は本文が残る", async ({page}) => {
  await page.clock.setFixedTime(new Date("2026-10-01T23:59:00+09:00"));
  await page.goto("/daily/write");
  const line = page.getByLabel("一行日記");
  await line.fill("夜の下書き");
  await page.clock.setFixedTime(new Date("2026-10-02T00:01:00+09:00"));
  await page.reload();
  await page.getByRole("combobox").selectOption("today");
  await page.route("**/daily/line", route => route.fulfill({status:503}));
  const request = page.waitForRequest("**/daily/line");
  await page.getByRole("button").click();
  expect((await request).postDataJSON().date).toBe("2026-10-02");
  await expect(page.getByRole("status")).toContainText("サーバーエラー");
  await expect(line).toHaveValue("夜の下書き");
});

test("保存後に応答だけ失われても再送で二重に追記しない", async ({page, request}) => {
  await page.goto("/daily/write");
  await page.route("**/daily/line", async route => {
    const saved = await route.fetch();
    expect(saved.ok()).toBeTruthy();
    await route.abort();
  }, {times:1});
  const line = page.getByLabel("一行日記");
  await line.fill("応答消失の確認");
  const date = (await page.locator("#date").getAttribute("datetime"))!;
  await page.getByRole("button").click();
  await expect(page.getByRole("status")).toContainText("通信できません");
  await expect(line).toHaveValue("応答消失の確認");
  await page.getByRole("button",{name:"再送する"}).click();
  await expect(page.getByRole("status")).toContainText("保存しました");
  await expect(line).toHaveValue("");
  const file = await request.get("/api/v1/files/daily/" + date.replaceAll("-", "/") + ".md");
  expect((await file.json()).content.split("応答消失の確認")).toHaveLength(2);
});

test("入力専用画面ではキーボード表示相当の高さでも保存ボタンが見える", async ({page}) => {
  await page.setViewportSize({width:320, height:320});
  await page.goto("/daily/write");
  await expect(page.getByLabel("一行日記")).toBeFocused();
  await page.getByLabel("一行日記").fill("短い記録");
  await expect(page.getByRole("button", {name:"日記に残す"})).toBeInViewport({ratio:1});
  await expect(page.getByRole("navigation")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
