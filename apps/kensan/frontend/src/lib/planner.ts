import type { Board, Task } from "./api";
import { shiftDailyDate } from "./quickDiary";

export function weekDays(date: string) {
  const monday = shiftDailyDate(
    date,
    -((new Date(date + "T12:00Z").getUTCDay() + 6) % 7),
  );
  return Array.from({ length: 7 }, (_, i) => shiftDailyDate(monday, i));
}
export const keyOf = (t: Task) => t.file + ":" + t.line;
export const byDue = (a: Task, b: Task) =>
  (a.due || "9999-99-99").localeCompare(b.due || "9999-99-99") ||
  (a.priority || Infinity) - (b.priority || Infinity);
export function scheduled(t: Task, today: string) {
  if (t.state === "done") return t.done || t.day;
  return t.day || (t.today || t.file === "todo.md" ? today : undefined);
}
export function plan(board?: Board) {
  const tasks = [
    ...(board?.today ?? []),
    ...(board?.week ?? []),
    ...(board?.month ?? []),
    ...(board?.later ?? []),
    ...(board?.completed ?? []),
  ].filter((t) => t.state !== "skipped");
  const marks = board?.milestones ?? [];
  const parents = new Map(
    [...marks, ...tasks].filter((t) => t.id).map((t) => [t.id, t]),
  );
  function milestone(t: Task) {
    const seen = new Set<Task>();
    while (!seen.has(t)) {
      seen.add(t);
      const parent = t.for && parents.get(t.for);
      if (!parent)
        return marks.find(
          (m) =>
            m.project === t.project &&
            !!t.milestone &&
            (m.milestone === t.milestone ||
              m.display === t.milestone ||
              m.id === t.milestone),
        );
      if (marks.includes(parent)) return parent;
      t = parent;
    }
  }
  function progress(m: Task) {
    const items = tasks.filter((t) => milestone(t) === m);
    return m.state === "done"
      ? 1
      : items.length
        ? items.filter((t) => t.state === "done").length / items.length
        : 0;
  }
  return { tasks, marks, milestone, progress };
}
