import { it, expect } from "vitest";
import { plan, byDue, scheduled, weekDays } from "./planner";
import type { Task } from "./api";

const task: Task = {
  display: "作業",
  project: "books",
  file: "projects/books/README.md",
  line: 3,
  text: "作業",
  state: "todo",
  today: false,
  week: false,
  month: false,
};
it("週は年をまたぎ、期限とは別に指定日へ置く", () => {
  expect(weekDays("2027-01-01")).toEqual([
    "2026-12-28",
    "2026-12-29",
    "2026-12-30",
    "2026-12-31",
    "2027-01-01",
    "2027-01-02",
    "2027-01-03",
  ]);
  const later = { ...task, due: "2026-12-01" };
  expect(scheduled(later, "2027-01-01")).toBeUndefined();
  expect(
    scheduled({ ...later, today: true, day: "2027-01-03" }, "2027-01-01"),
  ).toBe("2027-01-03");
  expect([task, later].sort(byDue)[0]).toBe(later);
});
it("同じプロジェクトの節目と @ms または親IDで結び、完了分も数える", () => {
  const m = { ...task, milestone: "draft", id: "m1", display: "出版" };
  const a = { ...task, milestone: "draft" },
    b: Task = { ...task, for: "m1", state: "done" };
  const data = plan({
    today: null,
    week: null,
    month: null,
    later: [a],
    completed: [b],
    milestones: [{ ...m, id: "m2", project: "other" }, m],
  });
  expect(data.milestone(a)).toBe(m);
  expect(data.progress(m)).toBe(0.5);
});
