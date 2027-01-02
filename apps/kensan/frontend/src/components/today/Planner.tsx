import { slugFor } from "./wishesModel";
import { WeekLandscape } from "./WeekLandscape";
import { useState, useEffect } from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { CalendarDays, Plus, ChevronLeft, ChevronRight } from "lucide-react";
import { api, ApiError, dailyPath, type Task } from "../../lib/api";
import { keyOf, plan, scheduled, weekDays } from "../../lib/planner";
import { intentionRows, readIntentions } from "../../lib/dailyIntentions";
import { shiftDailyDate } from "../../lib/quickDiary";

import { Button } from "../ui/button";
import { useToast } from "../ui/toast";

const short = (date: string) => date.slice(5).replace("-", "/");
export const label = (t: Task) =>
  t.display.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*/g, "");
export const input =
  "rounded-md border border-border bg-card px-2 min-h-10 text-base min-w-0";
const key = ["dashboard-board"];
type Change =
  | {
      task: Task;
      day: string;
      due?: string;
      title?: string;
      milestone?: string;
    }
  | { task: Task; toggle: true }
  | {
      display: string;
      project: string;
      plannedDay: string;
      due: string;
      milestone: string;
    };

export function usePlanner(
  today: string,
  enabled: boolean,
  onNote: (s: string) => void,
) {
  const board = useQuery({
    queryKey: key,
    queryFn: api.board,
    enabled,
    refetchInterval: 60000,
  });
  const projects = useQuery({
    queryKey: ["dashboard-projects"],
    queryFn: api.projects,
    enabled,
    staleTime: 60000,
  });
  const data = plan(board.data);
  const client = useQueryClient(),
    toast = useToast();
  const mutation = useMutation({
    mutationFn: (c: Change) => {
      if ("display" in c)
        return api.saveTask({
          project: c.project,
          display: c.display,
          band: "later",
          plannedDay: c.plannedDay,
          due: c.due,
          milestone: c.milestone,
        });
      if ("day" in c)
        return api.setDay(c.task, c.day, c.due, c.title, c.milestone);
      return api.setTaskState(
        c.task,
        c.task.state === "done" ? "todo" : "done",
      );
    },
    onSuccess: ({ task }, c) => {
      if ("toggle" in c && task.state === "done")
        toast({
          title: "完了しました",
          durationMs: 9000,
          action: {
            label: "日記に残す",
            onClick: () => onNote(label(task) + "："),
          },
        });
      if ("day" in c)
        toast({
          action:
            c.title === undefined &&
            c.milestone === undefined &&
            c.day === today &&
            c.due === undefined &&
            c.task.day !== today
              ? {
                  label: "元に戻す",
                  onClick: () =>
                    mutation.mutate({ task, day: c.task.day || "" }),
                }
              : undefined,
          title:
            c.title !== undefined || c.milestone !== undefined
              ? "作業を保存しました"
              : c.due !== undefined
                ? "日付を保存しました"
                : c.day
                  ? short(c.day) + " に予定しました"
                  : "予定日を外しました",
        });
      if ("display" in c) toast({ title: "やりたいことに追加しました" });
    },
    onError: (error) =>
      toast({
        title: "保存できませんでした",
        desc:
          error instanceof ApiError && error.status === 400
            ? "作業名に管理用タグを含めず、日付と節目を確認してください。"
            : "最新の予定を確認してからもう一度お試しください。",
      }),
    onSettled: async () => {
      await Promise.all(
        [key, ["dashboard-projects"]].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      );
    },
  });
  return {
    ...data,
    today,
    projects: projects.data?.projects ?? [],
    loading: board.isPending,
    error: board.isError,
    save: mutation.mutate,
    busy: mutation.isPending,
  };
}
export type Planner = ReturnType<typeof usePlanner>;

export function Work({
  p,
  t,
  stock = false,
  onDraft,
}: {
  p: Planner;
  t: Task;
  stock?: boolean;
  onDraft?: (delta: 1 | -1) => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!onDraft || !open || t.state !== "todo") return;
    onDraft(1);
    return () => onDraft(-1);
  }, [open, onDraft, t.state]);
  const name = label(t),
    day = scheduled(t, p.today),
    mark = p.milestone(t);
  if (stock && t.state === "done")
    return <p className="py-2 text-sm text-muted-foreground">完了　{name}</p>;
  return (
    <div
      className="py-2 text-sm"
      data-plan-editing={open && t.state === "todo" || undefined}
      draggable={!p.busy && !open && t.state === "todo"}
      onDragStart={(e) => {
        e.dataTransfer.setData(
          "application/x-kensan-plan",
          JSON.stringify([keyOf(t), t.text]),
        );
      }}
    >
      <div className="flex flex-wrap items-center gap-3 min-h-9">
        {!stock && (
          <input
            type="checkbox"
            aria-label={name + "を完了"}
            className="size-5 shrink-0 accent-brand"
            disabled={p.busy}
            checked={t.state === "done"}
            onChange={() => p.save({ task: t, toggle: true })}
          />
        )}
        {stock && (
          <time
            className={
              "text-xs tnum w-14 shrink-0 " +
              (t.due && t.due <= p.today
                ? "text-warning font-medium"
                : "text-muted-foreground")
            }
            dateTime={t.due}
            title={t.due ? t.due + " 期限" : "期限未定"}
          >
            {!t.due
              ? "未定"
              : t.due === p.today
                ? "今日"
                : t.due.slice(0, 4) === p.today.slice(0, 4)
                  ? +t.due.slice(5, 7) + "/" + +t.due.slice(8)
                  : t.due.slice(2).replaceAll("-", "/")}
          </time>
        )}
        <button
          type="button"
          aria-label={stock ? name + "の予定日と期限" : undefined}
          disabled={t.state === "done"}
          aria-expanded={open}
          className="text-left flex-1 min-w-24 [overflow-wrap:anywhere] hover:text-brand"
          onClick={() => setOpen(!open)}
        >
          {((!stock && t.project) || (stock && open)) && (
            <span className="block text-xs text-muted-foreground">
              {t.project || "今日"}
              {mark && " › " + label(mark)}
              {day && stock && " · " + short(day) + " 予定"}
            </span>
          )}
          <span
            className={
              t.state === "done"
                ? "line-through text-muted-foreground"
                : "font-medium"
            }
          >
            {name}
          </span>
          {t.memo && (!stock || open) && (
            <span className="block text-xs text-muted-foreground">
              引き継ぎ　{t.memo}
            </span>
          )}
        </button>
        {!stock && t.due && (
          <time
            className={
              "tnum shrink-0 text-xs " +
              (t.due < p.today ? "text-warning" : "text-muted-foreground")
            }
            dateTime={t.due}
            title={t.due}
          >
            {t.due.slice(0, 4) === p.today.slice(0, 4)
              ? short(t.due)
              : t.due.slice(2).replaceAll("-", "/")}{" "}
            期限
          </time>
        )}
        {stock && !open && day && (
          <span className="text-xs text-muted-foreground">
            {day === p.today ? "今日" : short(day)}に予定
          </span>
        )}
        {stock && day !== p.today && !open && (
          <Button
            size="sm"
            variant="ghost"
            aria-label={name + "を今日に入れる"}
            className="text-brand shrink-0"
            disabled={p.busy}
            onClick={() => p.save({ task: t, day: p.today })}
          >
            <Plus size={14} />
            今日
          </Button>
        )}
        {!stock && t.state === "todo" && (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            aria-label={name + "の予定日と期限"}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <CalendarDays size={16} />
          </Button>
        )}
      </div>
      {open && t.state === "todo" && (
        <form
          key={t.text}
          className="flex flex-wrap gap-2 items-end mt-2 bg-muted/40 p-2 rounded-lg"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const due = String(f.get("due"));
            const title = String(f.get("title") ?? t.display).trim();
            const ms = String(f.get("milestone") ?? t.milestone ?? "");
            if (!title) return;
            p.save(
              {
                task: t,
                title: title !== t.display ? title : undefined,
                milestone: ms !== (t.milestone || "") ? ms : undefined,
                day: String(f.get("day")),
                due: due === (t.due || "") ? undefined : due,
              },
              { onSuccess: () => setOpen(false) },
            );
          }}
        >
          {stock && (
            <>
              <label className="text-xs w-full">
                作業名
                <input
                  className={input + " block w-full"}
                  name="title"
                  required
                  defaultValue={t.display}
                />
              </label>
              {!t.for && t.project && (
                <label className="text-xs w-full">
                  節目
                  <select
                    className={input + " block w-full"}
                    name="milestone"
                    defaultValue={t.milestone || ""}
                  >
                    <option value="">節目未設定</option>
                    {t.milestone && !mark && (
                      <option value={t.milestone}>{t.milestone}</option>
                    )}
                    {p.marks
                      .filter(
                        (m) =>
                          m.project === t.project &&
                          (m.state !== "skipped" || mark === m),
                      )
                      .map((m) => {
                        const value =
                          mark === m && t.milestone
                            ? t.milestone
                            : slugFor(m, p);
                        return value ? (
                          <option key={keyOf(m)} value={value}>
                            {label(m)}
                          </option>
                        ) : null;
                      })}
                  </select>
                </label>
              )}
            </>
          )}
          {(["day", "due"] as const).map((field) => (
            <div key={field} className="flex gap-2 items-end flex-wrap">
              <label className="text-xs">
                {field === "day" ? "予定日" : "期限目安"}
                <input
                  className={input + " block"}
                  name={field}
                  type="date"
                  defaultValue={t[field] || ""}
                  min="1000-01-01"
                  max="9998-12-31"
                />
              </label>
            </div>
          ))}
          <Button size="sm" disabled={p.busy || t.state !== "todo"}>
            {stock ? "作業を保存" : "日付を保存"}
          </Button>
          {t.day && t.state === "todo" && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={p.busy}
              onClick={() => p.save({ task: t, day: "" })}
            >
              予定日を外す
            </Button>
          )}
          {t.today && (
            <span className="text-xs">予定日が空なら「今日」に表示</span>
          )}
        </form>
      )}
    </div>
  );
}

export function Ridge({
  p,
  date,
  choose,
  busy,
}: {
  p: Planner;
  date: string;
  choose: (d: string) => void;
  busy: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const days = weekDays(date);
  const files = useQueries({
    queries: days.map((d) => ({
      queryKey: ["file", dailyPath(d)],
      queryFn: () => api.file(dailyPath(d)),
      retry: false,
      staleTime: 30000,
    })),
  });
  const counts = days.map((d, i) => {
    const rows = intentionRows(
      readIntentions(files[i].data?.content ?? ""),
    ).tasks;
    const tasks = p.tasks.filter((t) => scheduled(t, p.today) === d);
    return {
      entries: [
        ...rows.map((r) => ({ name: r.label, done: r.done })),
        ...tasks.map((t) => ({ name: label(t), done: t.state === "done" })),
      ],
      n: rows.length + tasks.length,
      done:
        rows.filter((t) => t.done).length +
        tasks.filter((t) => t.state === "done").length,
    };
  });
  const selected = days.indexOf(date);
  const count = counts[selected];
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between px-4 pt-1 gap-x-2">
        <span
          className="completion text-sm font-semibold tnum"
          title="山の高さは予定数。金色の点が完了率に合わせて斜面を登ります。"
        >
          {count.done} / {count.n} 完了
        </span>
        <div className="flex items-center text-xs">
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            aria-label="前の週"
            disabled={busy}
            onClick={() => choose(shiftDailyDate(date, -7))}
          >
            <ChevronLeft size={16} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            週の予定
            <span className="hidden sm:inline">
              {" "}
              {short(days[0])} – {short(days[6])}
            </span>{" "}
            {expanded ? "⌃" : "⌄"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            aria-label="次の週"
            disabled={busy}
            onClick={() => choose(shiftDailyDate(date, 7))}
          >
            <ChevronRight size={16} />
          </Button>
        </div>
      </div>
      <div className="relative grid grid-cols-7">
        <WeekLandscape counts={counts} selected={selected} date={date} />
        {days.map((d, i) => (
          <button
            type="button"
            key={d}
            disabled={busy}
            aria-label={d + "の予定"}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("application/x-kensan-plan"))
                e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              const payload = e.dataTransfer.getData(
                "application/x-kensan-plan",
              );
              const task = p.tasks.find(
                (t) => JSON.stringify([keyOf(t), t.text]) === payload,
              );
              if (!busy && !p.busy && task?.state === "todo")
                p.save({ task, day: d });
            }}
            aria-pressed={d === date}
            onClick={() => choose(d)}
            title={d + "　" + counts[i].done + " / " + counts[i].n + " 完了"}
            className="relative week-day text-xs border-b-2 border-transparent text-[var(--ridge-label)]"
          >
            <span className="block sm:text-sm">
              {"月火水木金土日"[i]} {+d.slice(8)}
            </span>
            <span className="block mt-1 min-h-4">
              {counts[i].n ? counts[i].n + "件" : ""}
            </span>
          </button>
        ))}
      </div>
      {expanded && (
        <div className="max-h-72 overflow-auto divide-y divide-border px-4 bg-card text-foreground">
          {days.map((d, i) => (
            <button
              key={d}
              type="button"
              disabled={busy}
              className="grid grid-cols-[auto_1fr] w-full gap-3 text-left text-sm py-2 hover:bg-muted"
              onClick={() => {
                choose(d);
                setExpanded(false);
              }}
            >
              <span className="tnum text-brand">{short(d)}</span>
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {counts[i].entries.length
                  ? counts[i].entries.map((entry, j) => (
                      <span
                        key={j}
                        className={
                          entry.done
                            ? "block text-muted-foreground line-through"
                            : "block"
                        }
                      >
                        {entry.name}
                      </span>
                    ))
                  : "—"}
              </span>
            </button>
          ))}
        </div>
      )}
      {files.some(
        (f) =>
          f.isError && !(f.error instanceof ApiError && f.error.status === 404),
      ) && (
        <p className="text-xs text-warning">
          読み込めない日があり、予定数が一部不明です。
        </p>
      )}
    </div>
  );
}
