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
  await page.getByLabel("追加欄を開く").click();
  await page.getByLabel("作業の追加先").selectOption("sample-project");
  const name = "旅の地図を作る";
  await page.getByLabel("やりたいことを書く", { exact: true }).fill(name);
  await page
    .locator(".wishes")
    .getByLabel("予定日", { exact: true })
    .fill("2020-02-02");
  await page.getByRole("button", { name: "やりたいことを追加" }).click();
  await page.getByLabel(name + "の予定日と期限").click();
  await expect(page.getByLabel("予定日", { exact: true })).toHaveValue(
    "2020-02-02",
  );
  await page.getByLabel("予定日", { exact: true }).fill("2040-02-02");
  await page.getByLabel("期限目安", { exact: true }).fill("2040-02-05");
  await page.getByRole("button", { name: "作業を保存" }).click();
  await expect(page.getByText("日付を保存しました")).toBeVisible();
  await page.reload();
  await page.getByLabel("検索と絞り込み").click();
  await page.getByLabel("やりたいことを検索").fill(name);
  await expect(page.getByText("40/02/05")).toBeVisible();
  await page.getByRole("button", { name: name + "を今日に入れる" }).click();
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

test("Mac全画面で週の稜線と予定を一つにまとめ、完了率の点を動かす", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1470, height: 956 });
  await page.clock.install({ time: new Date("2039-01-04T06:00:00Z") });
  const path = "daily/2039/01/04.md";
  const list = Array.from({ length: 9 }, (_, i) => "- [ ] 週の準備 " + i).join(
    "\n",
  );
  const created = await page.request.post("/api/v1/files", {
    data: {
      path,
      content:
        "## 今日やりたいこと\n\n" + list + "\n\n## 日記\n\n本文は非表示\n",
    },
  });
  expect(created.ok()).toBeTruthy();
  await page.goto("/");
  const dot = page.locator(".summit");
  await expect(page.locator(".completion")).toHaveText("0 / 11 完了");
  const before = await dot.boundingBox();
  await expect(page.locator(".plans > :visible")).toHaveCount(5);
  await expect(page.getByText("本文は非表示")).toHaveCount(0);
  await page.getByRole("checkbox", { name: "週の準備 0", exact: true }).click();
  await expect(page.locator(".completion")).toHaveText("1 / 11 完了");
  await expect
    .poll(async () => (await dot.boundingBox())!.x)
    .toBeGreaterThan(before!.x);
  await expect
    .poll(async () => (await dot.boundingBox())!.y)
    .toBeLessThan(before!.y);
  await page.getByRole("button", { name: /すべての予定を見る/ }).click();
  await expect(page.locator(".plans > :visible")).toHaveCount(11);
  await page.getByRole("checkbox", { name: "週の準備 0", exact: true }).click();
  await expect(page.locator(".completion")).toHaveText("0 / 11 完了");
  await page
    .getByRole("button", { name: "履歴を残すテストの予定日と期限" })
    .click();
  await page.getByLabel("予定日", { exact: true }).fill("2039-01-08");
  await expect(
    page.getByRole("tab", { name: "明日やりたいことを書く" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "折りたたむ", exact: true }).first(),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "今日やりたいことを編集" }),
  ).toBeDisabled();
});

test("地図と目的別で節目を共有し、近い期限と未定を区別する", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2039-01-04T06:00:00Z") });
  const projects = [
    { name: "library", goal: "毎日の読書を習慣にする" },
    { name: "writing", goal: "技術の判断を文章で伝える" },
    { name: "life", goal: "暮らしに余白をつくる" },
  ];
  function task(display: string, line: number, g = 0) {
    const project = projects[g].name;
    return {
      display,
      line,
      text: display,
      project,
      file: "projects/" + project + "/README.md",
      state: "todo",
    };
  }
  const milestones = [
    ["本棚を整理する", "01-12", 0],
    ["読書会を開く", "02-16", 0],
    ["記事の構成を決める", "01-25", 1],
    ["勉強会で発表する", "03-14", 1],
    ["冬の旅行を計画", "02-03", 2],
    ["週末の散歩", "", 2],
  ].map(([name, date, g], i) => ({
    ...task(String(name), i + 1, +g),
    id: "m" + i,
    due: date && "2039-" + date,
  }));
  const later = [
    "本棚の寸法を測る",
    "本を選ぶ",
    "会場を予約する",
    "資料を集める",
    "スライドを作る",
    "行き先を決める",
  ].map((n, i) => ({
    ...task(n, i + 10, [0, 0, 0, 1, 1, 2][i]),
    for: "m" + [0, 0, 1, 2, 3, 4][i],
    due: "2039-01-" + (10 + i),
  }));
  const completed = [{ ...task("棚を選ぶ", 20), state: "done", for: "m0" }];
  await page.route("**/api/v1/projects", (r) =>
    r.fulfill({ json: { projects } }),
  );
  await page.route("**/api/v1/tasks", (r) =>
    r.fulfill({ json: { later, milestones, completed } }),
  );
  await page.setViewportSize({ width: 1470, height: 956 });
  await page.goto("/");
  const panel = page.locator(".wishes");
  const click = (name: string) =>
    panel.getByRole("button", { name, exact: true }).click();
  await expect(
    panel.getByText("本棚の寸法を測る", { exact: true }),
  ).toBeVisible();
  await expect(panel.getByText("行き先を決める", { exact: true })).toHaveCount(
    0,
  );
  await click("追加欄を開く");
  await panel.getByLabel("節目を選ぶ").selectOption("m5");
  await click("検索と絞り込み");
  await panel.getByLabel("プロジェクトで絞り込む").selectOption("writing");
  await expect(panel.getByLabel("作業の追加先")).toHaveValue("life");
  await expect(panel.getByLabel("節目を選ぶ")).toHaveValue("m5");
  await click("検索を閉じる");
  await click("追加欄を閉じる");
  await click("目的別");
  await panel.getByRole("button", { name: /毎日の読書/ }).click();
  await panel.getByRole("button", { name: /本棚を整理/ }).click();
  await expect(
    panel.getByText("全3件中1件完了", { exact: false }),
  ).toBeVisible();
  await click("作業を追加");
  await expect(panel.getByLabel("作業の追加先")).toHaveValue("library");
  await expect(panel.getByLabel("節目を選ぶ")).toHaveValue("m0");
  await click("追加欄を閉じる");
  await click("目的一覧");
  await click("地図");
  const stop = panel
    .locator(".wish-stop")
    .filter({ hasText: "本棚を整理する" });
  await expect(stop).toContainText("1月12日");
  await expect(stop).toContainText("残り2件");
  if (process.env.WISH_CAPTURE)
    await panel.screenshot({ path: "../docs/images/dashboard-wishes.png" });
  await stop.click();
  await expect(
    panel.getByText("本棚の寸法を測る", { exact: true }),
  ).toBeVisible();
  await panel.locator("nav:not(.wish-tabs) button").first().click();
  await click("月別");
  await panel.getByRole("button", { name: /本棚を整理/ }).click();
  await expect(panel.getByText("あと8日", { exact: false })).toBeVisible();
  await panel.locator(".wish-tabs").getByText("地図").click();
  await click("次の3か月");
  await expect(
    panel.getByText("この期間に期限のある節目はありません。"),
  ).toBeVisible();
  await click("今期");
  await panel.locator("summary").click();
  await panel.getByRole("button", { name: /週末の散歩/ }).click();
  await expect(panel.getByText(/期限未定　/)).toBeVisible();
  milestones[1].due = milestones[0].due;
  await page.setViewportSize({ width: 320, height: 844 });
  await page.reload();
  await click("地図");
  await expect(
    panel.locator(".wish-route").first().locator(".wish-lane"),
  ).toHaveCount(2);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
});

for (const width of [1470, 390]) {
  test(`予定を1件開いても全件展開せず、並べ替え後も入力を保つ（${width}px）`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 956 });
    await page.clock.install({ time: new Date("2039-02-02T06:00:00Z") });
    const today = Array.from({ length: 13 }, (_, i) => ({
      display: "資料の確認 " + (i + 1),
      text: "資料の確認 " + (i + 1),
      file: "todo.md",
      line: i + 1,
      state: "todo",
      today: true,
    }));
    await page.route("**/api/v1/tasks", (r) => r.fulfill({ json: { today } }));
    await page.route("**/api/v1/files/daily/2039/02/02.md", (r) =>
      r.fulfill({
        json: {
          doc: { path: "daily/2039/02/02.md", mtime: "initial" },
          content: "## 今日やりたいこと\n\n- [ ] 下書き\n\n## 日記\n",
        },
      }),
    );
    await page.goto("/");
    const plans = page.locator(".plans");
    const visible = plans.locator(":scope > :visible");
    const title = plans.getByText("資料の確認 1", { exact: true });
    const calendar = plans.getByLabel("資料の確認 1の予定日と期限");
    const expand = page.getByRole("button", { name: /すべての予定を見る/ });
    await expect(expand).toContainText("14件");
    await expect(visible).toHaveCount(5);
    await title.click();
    const date = plans.getByLabel("予定日", { exact: true });
    await date.fill("2039-02-04");
    if (process.env.PLAN_CAPTURE && width === 1470) {
      await page
        .locator("#diary .week-sky")
        .evaluate((el) =>
          el.closest("header")!.parentElement!.setAttribute("data-capture", ""),
        );
      await page
        .locator("[data-capture]")
        .screenshot({ path: process.env.PLAN_CAPTURE });
    }
    await expect(visible).toHaveCount(5, { timeout: 1500 });
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expect(
      page.getByRole("tab", { name: "明日やりたいことを書く" }),
    ).toBeDisabled();
    await calendar.click();
    await calendar.click();
    await expect(visible).toHaveCount(5);
    await calendar.click();
    await plans.getByLabel("下書きの手順と引き継ぎ").click();
    const memo = plans.getByLabel("引き継ぎ", { exact: true });
    await memo.fill("あとで確認");
    await expect(visible).toHaveCount(5);
    // Restoring a draft outside the first five must not expand the other rows.
    today.forEach((t) => Object.assign(t, { day: "2039-02-02" }));
    await page.reload();
    await expect(memo).toHaveValue("あとで確認");
    await expect(memo).toBeVisible();
    await expect(visible).toHaveCount(6);
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await memo.fill("");
    await plans.getByLabel("下書きの手順と引き継ぎ").click();
    await expect(visible).toHaveCount(5);
    await expand.click();
    await expect(visible).toHaveCount(14);
  });
}
