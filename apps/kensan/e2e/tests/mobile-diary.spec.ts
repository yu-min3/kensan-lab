import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 375, height: 667 }, hasTouch: true });

test("圏外で複数件を保存して再起動し、復帰後に同期", async ({ page, context, request }) => {
  await page.goto("/diary/write.html");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await context.setOffline(true);
  const line = page.getByLabel("一行日記");
  const save = page.getByRole("button", { name: "日記に残す" });
  await line.fill("一行目\n二行目");
  await page.reload();
  await expect(line).toHaveValue("一行目\n二行目");
  await save.click();
  await expect(line).toHaveValue("");
  await line.fill("次の記録");
  await save.click();
  await expect(page.getByRole("status")).toContainText("未同期 2件");
  await page.reload();
  await expect(page.getByRole("status")).toContainText("未同期 2件");
  const date = (await page.locator("#date").innerText()).slice(0,10);
  await context.setOffline(false);
  await expect(page.getByRole("status")).toHaveText("同期済み");
  const { content } = await (await request.get("/api/v1/files/daily/" + date.replaceAll("-", "/") + ".md")).json();
  expect(content).toMatch(/## 日記[\s\S]*- \d\d:\d\d 一行目 二行目/);
  expect(content.split("一行目 二行目")).toHaveLength(2);
  expect(content.split("次の記録")).toHaveLength(2);
});

test("ログイン画面を成功扱いせず、再認証後に再送", async ({page, context}) => {
  await context.route("**/daily/capture", route => route.fulfill({contentType:"text/html", body:"Login"}));
  await page.goto("/diary/write.html");
  await page.getByLabel("一行日記").fill("未送信");
  await page.getByRole("button", {name:"日記に残す"}).click();
  await expect(page.getByRole("status")).toContainText("未同期 1件");
  await page.reload();
  await expect(page.getByRole("status")).toContainText("未同期 1件");
  await context.unroute("**/daily/capture");
  await page.getByRole("button",{name:"同期を再試行"}).click();
  await expect(page.getByRole("status")).toHaveText("同期済み");
});
