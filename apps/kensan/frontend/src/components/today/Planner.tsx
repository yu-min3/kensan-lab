import { useState } from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  CalendarDays,
  Map as MapIcon,
  Plus,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { api, ApiError, dailyPath, type Task } from "../../lib/api";
import { byDue, keyOf, plan, scheduled, weekDays } from "../../lib/planner";
import { intentionRows, readIntentions } from "../../lib/dailyIntentions";
import { shiftDailyDate } from "../../lib/quickDiary";
import { Card, CardBody } from "../ui/card";
import { Button } from "../ui/button";
import { useToast } from "../ui/toast";

const short = (date: string) => date.slice(5).replace("-", "/");
const label = (t: Task) =>
  t.display.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*/g, "");
const input =
  "rounded-md border border-border bg-card px-2 min-h-10 text-base min-w-0";
const key = ["dashboard-board"];
type Change =
  | { task: Task; day: string; due?: string }
  | { task: Task; toggle: true }
  | { display: string; project: string };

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
          due: "",
          milestone: "",
        });
      if ("day" in c) return api.setDay(c.task, c.day, c.due);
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
          title:
            c.due !== undefined
              ? "日付を保存しました"
              : c.day
                ? short(c.day) + " に予定しました"
                : "予定日を外しました",
        });
      if ("display" in c) toast({ title: "やりたいことに追加しました" });
    },
    onError: () =>
      toast({
        title: "保存できませんでした",
        desc: "最新の予定を確認してからもう一度お試しください。",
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
type Planner = ReturnType<typeof usePlanner>;

function Work({
  p,
  t,
  stock = false,
}: {
  p: Planner;
  t: Task;
  stock?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const name = label(t),
    day = scheduled(t, p.today),
    mark = p.milestone(t);
  if (stock && t.state === "done")
    return <p className="py-2 text-sm text-muted-foreground">完了　{name}</p>;
  return (
    <div
      className="py-2 text-sm"
      draggable={!p.busy && !open && t.state === "todo"}
      onDragStart={(e) => {
        e.dataTransfer.setData(
          "application/x-kensan-plan",
          JSON.stringify([keyOf(t), t.text]),
        );
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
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
        <button
          type="button"
          disabled={t.state === "done"}
          aria-expanded={open}
          className="text-left flex-1 min-w-24 [overflow-wrap:anywhere] hover:text-brand"
          onClick={() => setOpen(!open)}
        >
          <span className="block text-xs text-muted-foreground">
            {t.project || "今日"}
            {mark && " › " + label(mark)}
            {day && stock && " · " + short(day) + " 予定"}
          </span>
          <span
            className={
              t.state === "done"
                ? "line-through text-muted-foreground"
                : "font-medium"
            }
          >
            {name}
          </span>
          {t.memo && (
            <span className="block text-xs text-muted-foreground">
              引き継ぎ　{t.memo}
            </span>
          )}
        </button>
        {t.due && (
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
        {stock && day !== p.today && !open && (
          <Button
            size="sm"
            variant="outline"
            className="text-brand shrink-0"
            disabled={p.busy}
            onClick={() => p.save({ task: t, day: p.today })}
          >
            今日に入れる
          </Button>
        )}
        {t.state === "todo" && (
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
            p.save(
              {
                task: t,
                day: String(f.get("day")),
                due: due === (t.due || "") ? undefined : due,
              },
              { onSuccess: () => setOpen(false) },
            );
          }}
        >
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
            日付を保存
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

export function Planned({ p, date }: { p: Planner; date: string }) {
  const items = p.tasks
    .filter((t) => scheduled(t, p.today) === date)
    .sort(byDue);
  return items.length ? (
    <section
      className="divide-y divide-border max-h-60 overflow-y-auto"
      aria-label="プロジェクトの予定"
    >
      {items.map((t) => (
        <Work key={keyOf(t)} p={p} t={t} />
      ))}
    </section>
  ) : null;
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
  const max = Math.max(1, ...counts.map((c) => c.n));
  const heights = counts.map((c) => 48 - (c.n / max) * 40);
  const points = heights.map((y, i) => 50 + i * 100 + "," + y).join(" ");
  return (
    <div
      className="pt-2 pb-1"
      title="山の高さは予定数、点は完了数。作業を日付にドラッグして移動できます。"
    >
      <div className="flex items-center justify-between text-xs text-muted-foreground">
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
          size="sm"
          variant="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          週の予定　{short(days[0])} – {short(days[6])} {expanded ? "⌃" : "⌄"}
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
      <div className="relative grid grid-cols-7">
        <svg
          aria-hidden="true"
          className="absolute w-full h-12 text-brand pointer-events-none"
          viewBox="0 0 700 50"
          preserveAspectRatio="none"
        >
          <polygon
            points={"0,49 " + points + " 700,49"}
            fill="currentColor"
            opacity=".14"
          />
          <polyline
            points={"0,49 " + points + " 700,49"}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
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
            className={
              "relative rounded-md text-xs pt-12 pb-1 hover:bg-muted/50 " +
              (d === date ? "bg-brand/10 text-brand font-semibold" : "")
            }
          >
            {counts[i].n > 0 && (
              <span
                className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 size-2 rounded-full bg-brand ring-2 ring-card"
                style={{ top: 46 - (38 * counts[i].done) / max }}
              />
            )}
            <span className="block mt-1">
              {"月火水木金土日"[i]} {+d.slice(8)}
            </span>
            <span className="tnum text-muted-foreground">
              {counts[i].done}/{counts[i].n}
            </span>
          </button>
        ))}
      </div>
      {expanded && (
        <div className="max-h-72 overflow-auto divide-y divide-border">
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

function MilestoneMap({
  p,
  project,
  choose,
}: {
  p: Planner;
  project: string;
  choose: (d: string) => void;
}) {
  const [year, setYear] = useState(+p.today.slice(0, 4));
  const [month, setMonth] = useState(0);
  const start = Date.UTC(year, month ? month - 1 : 0, 1),
    end = month ? Date.UTC(year, month, 1) : Date.UTC(year + 1, 0, 1);
  const marks = p.marks
    .filter((m) => m.state !== "skipped" && (!project || m.project === project))
    .sort(byDue);
  const hasDate = (m: Task) =>
    !!m.due &&
    /^\d{4}-\d{2}-\d{2}$/.test(m.due) &&
    Number.isFinite(Date.parse(m.due)) &&
    new Date(m.due).toISOString().slice(0, 10) === m.due;
  const dated = marks.filter(
    (m) =>
      hasDate(m) && Date.parse(m.due!) >= start && Date.parse(m.due!) < end,
  );
  const undated = marks.filter((m) => !hasDate(m));
  const lanes: number[] = [];
  const peaks = dated.map((m) => {
    const x = 32 + (536 * (Date.parse(m.due!) - start)) / (end - start);
    let lane = lanes.findIndex((last) => x - last > 58);
    if (lane === -1) lane = lanes.length;
    lanes[lane] = x;
    return { x, y: 70 + lane * 76, ratio: p.progress(m) };
  });
  return (
    <div className="ds-stack">
      <div className="flex items-center gap-2 flex-wrap">
        <Button
          variant="ghost"
          size="sm"
          aria-label="前年"
          onClick={() => setYear(year - 1)}
        >
          <ChevronLeft size={16} />
        </Button>
        <b className="tnum">{year}年</b>
        <Button
          variant="ghost"
          size="sm"
          aria-label="翌年"
          onClick={() => setYear(year + 1)}
        >
          <ChevronRight size={16} />
        </Button>
        <select
          aria-label="地図の期間"
          className={input}
          value={month}
          onChange={(e) => setMonth(+e.target.value)}
        >
          {Array.from({ length: 13 }, (_, i) => (
            <option key={i} value={i}>
              {i ? i + "月" : "年間"}
            </option>
          ))}
        </select>
      </div>
      {dated.length > 0 ? (
        <>
          <svg
            viewBox={"0 0 600 " + (lanes.length * 76 + 30)}
            className="w-full text-brand"
            aria-label="節目の期限と進捗"
            role="img"
          >
            {Array.from({ length: month ? 5 : 12 }, (_, i) => {
              const x =
                32 +
                536 *
                  (month
                    ? i / 4
                    : (Date.UTC(year, i, 1) - start) / (end - start));
              return (
                <g key={i}>
                  <path
                    d={"M" + x + " 0v" + lanes.length * 76}
                    stroke="currentColor"
                    opacity=".16"
                  />
                  <text
                    x={x}
                    y={lanes.length * 76 + 19}
                    textAnchor="middle"
                    fontSize="18"
                    fill="currentColor"
                  >
                    {month
                      ? Math.min(
                          (end - start) / 86400000,
                          1 + Math.floor(((i / 4) * (end - start)) / 86400000),
                        ) + "日"
                      : i + 1}
                  </text>
                </g>
              );
            })}
            {peaks.map(({ x, y, ratio }, i) => (
              <g key={i} transform={"translate(" + x + " " + y + ")"}>
                <path
                  d="M-30 0L0 -48L30 0Z"
                  fill="currentColor"
                  fillOpacity=".12"
                  stroke="currentColor"
                />
                <path
                  d={
                    "M-30 0 L" +
                    (-30 + 30 * ratio) +
                    " " +
                    -48 * ratio +
                    " H" +
                    (30 - 30 * ratio) +
                    " L30 0Z"
                  }
                  fill="currentColor"
                  opacity=".8"
                />
                <text
                  textAnchor="middle"
                  y="-52"
                  fontSize="18"
                  fill="currentColor"
                >
                  {i + 1}
                </text>
              </g>
            ))}
          </svg>
          <p className="text-xs text-muted-foreground">
            横位置は期限、山の色は関連作業の完了率です。
          </p>
        </>
      ) : (
        <p className="text-sm">この期間に期限のある節目はありません。</p>
      )}
      <div className="divide-y divide-border max-h-80 overflow-auto">
        {[...dated, ...undated].map((m, i) => (
          <details
            key={keyOf(m)}
            className="py-2 text-sm [overflow-wrap:anywhere]"
          >
            <summary className="cursor-pointer">
              <span className="text-brand tnum">
                {hasDate(m) ? i + 1 + " · " + short(m.due!) : "期限未定"}
              </span>
              　{label(m)}{" "}
              <span className="text-muted-foreground">
                {m.project} · {Math.round(100 * p.progress(m))}%
              </span>
            </summary>
            {hasDate(m) && (
              <Button variant="link" onClick={() => choose(m.due!)}>
                期限の日を開く
              </Button>
            )}
            {p.tasks
              .filter((t) => p.milestone(t) === m)
              .map((t) => (
                <Work key={keyOf(t)} p={p} t={t} stock />
              ))}
          </details>
        ))}
      </div>
    </div>
  );
}

export function Wishes({
  p,
  choose,
}: {
  p: Planner;
  choose: (d: string) => void;
}) {
  const [mode, setMode] = useState("期限順"),
    [filter, setFilter] = useState(""),
    [all, setAll] = useState(false);
  const [text, setText] = useState(""),
    [target, setTarget] = useState(""),
    [query, setQuery] = useState("");
  const projects = p.projects;
  const dest =
    target ||
    filter ||
    projects.find((x) => x.name === "life")?.name ||
    projects[0]?.name ||
    "";
  const items = p.tasks
    .filter(
      (t) =>
        t.state === "todo" &&
        (!filter || t.project === filter) &&
        (mode !== "期限順" ||
          !scheduled(t, p.today) ||
          scheduled(t, p.today)! < p.today ||
          query) &&
        [t.display, t.project, t.memo, p.milestone(t)?.display]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    )
    .sort(byDue);
  const options = projects.map((x) => (
    <option key={x.name} value={x.name}>
      {x.name}
    </option>
  ));
  const row = (t: Task) => <Work key={keyOf(t)} t={t} p={p} stock />;
  return (
    <Card className="min-w-0">
      <CardBody className="ds-stack">
        <header className="flex justify-between gap-2 flex-wrap items-center">
          <h3 className="h-serif text-lg font-semibold">やりたいこと</h3>
          <div className="flex gap-1">
            {["期限順", "目的別", "地図"].map((m) => (
              <Button
                key={m}
                size="sm"
                aria-pressed={m === mode}
                variant={mode === m ? "secondary" : "ghost"}
                className={mode === m ? "text-brand" : ""}
                onClick={() => {
                  setMode(m);
                  setAll(false);
                }}
              >
                {m === "地図" && <MapIcon size={14} />}
                {m}
              </Button>
            ))}
          </div>
        </header>
        <div className="flex flex-wrap gap-2">
          <select
            className={input + " max-w-full flex-1"}
            aria-label="プロジェクトで絞り込む"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setAll(false);
            }}
          >
            <option value="">全プロジェクト</option>
            {options}
          </select>
          {mode !== "地図" && (
            <input
              type="search"
              aria-label="やりたいことを検索"
              placeholder="作業を検索"
              className={input + " flex-1"}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
        </div>
        {p.error ? (
          <p role="alert">作業を読み込めませんでした。</p>
        ) : p.loading ? (
          <p>読み込み中…</p>
        ) : mode === "地図" ? (
          <MilestoneMap p={p} project={filter} choose={choose} />
        ) : (
          <>
            {mode === "目的別" ? (
              <div className="max-h-96 overflow-auto divide-y divide-border">
                {[...new Set(items.map((t) => t.project))].map((name) => {
                  const group = items.filter((t) => t.project === name);
                  const goal = projects.find((x) => x.name === name)?.goal;
                  return (
                    <details
                      key={name || "now"}
                      open={!!filter || !!query}
                      className="py-2"
                    >
                      <summary className="cursor-pointer text-sm [overflow-wrap:anywhere]">
                        <b>{name || "今日"}</b> · {group.length}件{" "}
                        <span className="text-muted-foreground">
                          {goal?.split("\n")[0]}
                        </span>
                      </summary>
                      {[...new Set(group.map((t) => p.milestone(t)))].map(
                        (m) => (
                          <div
                            key={m ? keyOf(m) : "loose"}
                            className="ml-2 pl-3 border-l-2 border-brand/30"
                          >
                            {m && (
                              <h4 className="mt-3 text-sm text-brand">
                                {label(m)} · {Math.round(p.progress(m) * 100)}%
                              </h4>
                            )}
                            {group.filter((t) => p.milestone(t) === m).map(row)}
                          </div>
                        ),
                      )}
                    </details>
                  );
                })}
              </div>
            ) : (
              <>
                <div className="divide-y divide-border max-h-96 overflow-auto">
                  {items.slice(0, all ? undefined : 4).map(row)}
                </div>
                {items.length > 4 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setAll(!all)}
                  >
                    {all
                      ? "折りたたむ"
                      : "すべて見る（" + items.length + "件）"}
                  </Button>
                )}
              </>
            )}
            {!items.length && (
              <p className="text-sm text-muted-foreground">
                該当する作業はありません。
              </p>
            )}
            <form
              className="flex gap-2 items-center flex-wrap border-t border-border pt-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (text.trim() && dest && !p.busy)
                  p.save(
                    { display: text.trim(), project: dest },
                    { onSuccess: () => setText("") },
                  );
              }}
            >
              <input
                className={input + " flex-1 basis-36"}
                aria-label="やりたいことを書く"
                placeholder="やりたいことを書く"
                value={text}
                disabled={p.busy}
                onChange={(e) => setText(e.target.value)}
              />
              <select
                className={input + " max-w-36"}
                aria-label="作業の追加先"
                value={dest}
                onChange={(e) => setTarget(e.target.value)}
              >
                {options}
              </select>
              <Button
                iconOnly
                variant="primary"
                aria-label="やりたいことを追加"
                disabled={p.busy || !text.trim() || !dest}
              >
                <Plus size={17} />
              </Button>
            </form>
          </>
        )}
      </CardBody>
    </Card>
  );
}
