import type { Task } from "../../lib/api";
import { byDue, keyOf } from "../../lib/planner";
import type { Planner } from "./Planner";

export function validDate(d?: string): d is string {
  return (
    !!d &&
    /^\d{4}-\d\d-\d\d$/.test(d) &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d
  );
}
export function dateText(d?: string) {
  return validDate(d)
    ? Number(d.slice(5, 7)) + "月" + Number(d.slice(8)) + "日"
    : "期限未定";
}
export function counts(items: Task[]) {
  const done = items.filter((t) => t.state === "done").length;
  return {
    done,
    total: items.length,
    left: items.length - done,
    rate: items.length ? done / items.length : 0,
  };
}
export function stageKey(m: Task, marks: Task[]) {
  const name = m.milestone || m.display;
  const unique =
    marks.filter(
      (x) => x.project === m.project && (x.milestone || x.display) === name,
    ).length === 1;
  return m.id || JSON.stringify([m.project, name, unique ? null : keyOf(m)]);
}
export type Stage = {
  key: string;
  mark?: Task;
  tasks: Task[];
  project: string;
};
export function organize(p: Planner) {
  const stages: Stage[] = p.marks
    .filter((m) => m.state !== "skipped")
    .sort(byDue)
    .map((mark) => ({
      key: stageKey(mark, p.marks),
      mark,
      project: mark.project || "",
      tasks: [],
    }));
  const linked = new Map(stages.map((s) => [s.mark, s]));
  const loose = new Map<string, Stage>();
  for (const t of [...p.tasks].sort(byDue)) {
    const project = t.project || "";
    let s = linked.get(p.milestone(t)) || loose.get(project);
    if (!s) {
      s = { key: "", project, tasks: [] };
      loose.set(project, s);
      stages.push(s);
    }
    s.tasks.push(t);
  }
  return stages;
}
export type Point = { stage: Stage; x: number };
// Place labels in separate rows when their centered, edge-clamped boxes would overlap.
export function layout(points: Point[], width: number) {
  const size = Math.min(166, width * 0.49);
  const rows: { end: number; points: Point[] }[] = [];
  for (const point of points) {
    const left = Math.max(
      0,
      Math.min(width - size, point.x * width - size / 2),
    );
    let row = rows.find((r) => r.end + 3 <= left);
    if (!row) {
      row = { end: 0, points: [] };
      rows.push(row);
    }
    row.points.push(point);
    row.end = left + size;
  }
  return rows;
}

export function slugFor(m: Task, p: Planner) {
  const value = m.milestone || m.id || m.display;
  return value &&
    !/[)\r\n@]/.test(value) &&
    p.milestone({ ...m, for: undefined, milestone: value }) === m
    ? value
    : "";
}
