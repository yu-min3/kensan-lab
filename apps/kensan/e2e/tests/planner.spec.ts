import { test, expect } from "@playwright/test";
test("週を戻し、やりたいことの予定日と期限を一緒に保存して今日に入れる", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
  }).format(new Date());
  await page.getByRole("button", { name: "次の週" }).click();
  const tab = page.getByRole("tab", { name: "今日やりたいこと" });
  await expect(tab).toHaveAttribute("aria-selected", "false");
  await tab.click();
  await expect(
    page.getByRole("button", { name: today + "の予定" }),
  ).toHaveAttribute("aria-pressed", "true");
  const week = page.getByRole("button", { name: /週の予定/ });
  await week.click();
  await expect(week).toHaveAttribute("aria-expanded", "true");
  await week.click();
  await page.getByLabel("作業の追加先").selectOption("sample-project");
  const name = "旅の地図を作る";
  await page.getByLabel("やりたいことを書く", { exact: true }).fill(name);
  await page.getByRole("button", { name: "やりたいことを追加" }).click();
  await page.getByLabel(name + "の予定日と期限").click();
  await page.getByLabel("予定日", { exact: true }).fill("2040-02-02");
  await page.getByLabel("期限目安", { exact: true }).fill("2040-02-05");
  await page.getByRole("button", { name: "日付を保存" }).click();
  await expect(page.getByText("日付を保存しました")).toBeVisible();
  await page.reload();
  await page.getByLabel("やりたいことを検索").fill(name);
  await expect(page.getByText("40/02/05 期限")).toBeVisible();
  await page.getByRole("button", { name: "今日に入れる" }).click();
  const check = page.getByRole("checkbox", { name: name + "を完了" });
  await expect(check).toBeVisible();
  await page.reload();
  await check.click();
  await expect(check).toBeChecked();
  await page.getByRole("button", { name: "目的別", exact: true }).click();
  await page.getByRole("button", { name: "地図", exact: true }).click();
  await expect(page.getByLabel("地図の期間")).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});
