import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 375, height: 667 }, hasTouch: true });

test("圏外で再起動した下書きを復帰後に一度だけ追記", async ({ page, context, request }) => {
  await page.goto("/diary/write.html");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await context.setOffline(true);
  const line = page.getByLabel("一行日記");
  await line.fill("一行目\n二行目");
  await page.reload();
  await expect(line).toHaveValue("一行目\n二行目");
  await context.setOffline(false);
  await page.waitForFunction(() => navigator.onLine);
  const saved = page.waitForResponse(r => r.url().endsWith("/daily/line"));
  await page.getByRole("button").click();
  const { path } = await (await saved).json();
  await expect(page.getByRole("status")).toContainText("残しました");
  await expect(line).toHaveValue("");
  const { content } = await (await request.get("/api/v1/files/" + path)).json();
  expect(content).toMatch(/## 日記[\s\S]*- \d\d:\d\d 一行目 二行目/);
  expect(content.split("一行目 二行目")).toHaveLength(2);
  await page.reload();
  await expect(line).toHaveValue("");
});

test("ログイン画面を成功扱いしない", async ({page}) => {
  await page.route("**/daily/line", route => route.fulfill({contentType:"text/html", body:"Login"}));
  await page.goto("/diary/write.html");
  await page.getByLabel("一行日記").fill("未保存");
  await page.getByRole("button").click();
  await expect(page.getByRole("status")).toContainText("保存を確認できません");
  await page.reload();
  await expect(page.getByLabel("一行日記")).toHaveValue("未保存");
});
