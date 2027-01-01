import { useState, useLayoutEffect, useRef, type CSSProperties } from "react";
import { ChevronLeft, ChevronRight, Plus, Search, X } from "lucide-react";
import { keyOf, byDue, scheduled } from "../../lib/planner";
import { Card, CardBody } from "../ui/card";
import { Button } from "../ui/button";
import { label, Work, input, type Planner } from "./Planner";
import {
  organize,
  slugFor,
  counts,
  dateText,
  layout,
  validDate,
  type Stage,
} from "./wishesModel";
import "./wishes.css";

const title = (s: Stage) => (s.mark ? label(s.mark) : "節目未設定");
const remaining = (s: Stage) => {
  const { left, total } = counts(s.tasks);
  return s.mark?.state === "done"
    ? "節目完了"
    : !total
      ? "作業未登録"
      : left
        ? "残り" + left + "件"
        : "作業完了";
};
function Ring({ stage }: { stage: Stage }) {
  const { rate } = counts(stage.tasks);
  const percent = Math.round(100 * (stage.mark?.state === "done" ? 1 : rate));
  return (
    <span
      className="wish-ring"
      style={{ "--rate": percent + "%" } as CSSProperties}
    >
      <span>
        {stage.tasks.length || stage.mark?.state === "done"
          ? percent + "%"
          : "—"}
      </span>
    </span>
  );
}
function Timeline({
  points,
  open,
  today,
}: {
  points: { stage: Stage; x: number }[];
  open: (s: Stage) => void;
  today?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(300);
  useLayoutEffect(() => {
    const el = ref.current!;
    const resize = () => setWidth(el.clientWidth);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref}>
      {layout(points, width).map(({ points: row }, index) => (
        <div
          key={index}
          className="wish-lane"
          style={
            { "--finish": row[row.length - 1].x * 100 + "%" } as CSSProperties
          }
        >
          {today !== undefined && (
            <span
              aria-hidden
              className="wish-now"
              style={{ left: today * 100 + "%" }}
            />
          )}
          {row.map(({ stage: s, x }) => {
            const { done, total } = counts(s.tasks);
            return (
              <button
                key={s.key}
                className="wish-stop"
                style={{ "--pos": x * 100 } as CSSProperties}
                onClick={() => open(s)}
                title={
                  title(s) +
                  " · " +
                  (total ? total + "件中" + done + "件完了" : "作業未登録")
                }
              >
                <time dateTime={s.mark!.due}>{dateText(s.mark!.due)}</time>
                <span className="wish-pin" />
                <span className="wish-label">
                  <span className="line-clamp-2">{title(s)}</span>
                  <small>
                    {total > 0 && total <= 7 && (
                      <span aria-hidden className="wish-beads">
                        {s.tasks.map((_, i) => (
                          <i key={i} className={i < done ? "filled" : ""} />
                        ))}
                      </span>
                    )}
                    {remaining(s)}
                  </small>
                </span>
              </button>
            );
          })}
        </div>
      ))}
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
    [monthly, setMonthly] = useState(false),
    [offset, setOffset] = useState(0);
  const [search, setSearch] = useState(false),
    [filter, setFilter] = useState(""),
    [query, setQuery] = useState(""),
    [all, setAll] = useState(false);
  const [project, setProject] = useState<string>(),
    [stage, setStage] = useState<string>();
  const [adding, setAdding] = useState(false),
    [text, setText] = useState(""),
    [target, setTarget] = useState(""),
    [due, setDue] = useState(""),
    [link, setLink] = useState("");
  const stages = organize(p);
  const projects = p.projects;
  const names = [...new Set(stages.map((s) => s.project))];
  const goal = (n: string) =>
    projects
      .find((x) => x.name === n)
      ?.goal?.trim()
      .split("\n")[0]
      .replace(/^[-*] +/, "")
      .replace(/\*\*/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1") ||
    n ||
    "今日";
  const tone = (n: string) =>
    ({
      "--tone":
        "color-mix(in srgb,hsl(var(--chart-" +
        ((names.indexOf(n) % 5) + 1) +
        ")) 80%,hsl(var(--foreground)))",
    }) as CSSProperties;
  const matches = (...values: (string | undefined)[]) =>
    values.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const eligible = stages.filter(
    (s) =>
      (!filter || filter === s.project) &&
      matches(
        s.project,
        goal(s.project),
        s.mark?.display,
        ...s.tasks.flatMap((t) => [t.display, t.memo]),
      ),
  );
  const active = stages.find((s) => s.project === project && s.key === stage);
  const group = stages.filter((s) => s.project === project);
  const [plannedDay, setPlannedDay] = useState("");
  const dest = target;
  const options = projects.map((x) => (
    <option key={x.name} value={x.name}>
      {x.name}
    </option>
  ));
  const slug = (s: Stage) => (s.mark ? slugFor(s.mark, p) : "");
  const destinations = stages.filter((s) => s.project === dest && slug(s));
  const validTarget = projects.some((x) => x.name === dest);
  const validLink = !link || destinations.some((s) => slug(s) === link);
  const canSave = !!text.trim() && validTarget && validLink && !p.busy;
  const addRef = useRef<HTMLInputElement>(null);
  const startAdd = (s?: Stage) => {
    if (!text.trim() && !due && !plannedDay) {
      setTarget(
        s?.project ||
          project ||
          filter ||
          projects.find((x) => x.name === "life")?.name ||
          projects[0]?.name ||
          "",
      );
      setLink(s ? slug(s) : "");
    }
    setAdding(true);
    requestAnimationFrame(() => addRef.current?.focus());
  };
  const scope = useRef<HTMLDivElement>(null);
  const origin = useRef<{ button: string; y: number }>();
  const [undatedOpen, setUndatedOpen] = useState(false);
  const [back, setBack] = useState(false);
  function navigate(n?: string, s?: Stage) {
    if (project === undefined && n !== undefined) {
      const buttons = Array.from(scope.current!.querySelectorAll("button"));
      origin.current = {
        button: String(
          buttons.indexOf(document.activeElement as HTMLButtonElement),
        ),
        y: window.scrollY,
      };
    }
    setProject(n);
    setStage(s?.key);
    setBack(n === undefined);
  }
  useLayoutEffect(() => {
    if (back && origin.current) {
      const { button, y } = origin.current;
      scope.current
        ?.querySelectorAll("button")
        [+button]?.focus({ preventScroll: true });
      window.scrollTo(0, y);
      origin.current = undefined;
    } else if (project !== undefined) {
      const panel = scope.current!;
      panel.querySelector("button")?.focus({ preventScroll: true });
      if (panel.getBoundingClientRect().top < 0) panel.scrollIntoView();
    }
  }, [project, stage, back]);
  const open = (s: Stage) => navigate(s.project, s);
  const tasks = p.tasks
    .filter(
      (t) =>
        t.state === "todo" &&
        (!filter || filter === t.project) &&
        (!scheduled(t, p.today) ||
          scheduled(t, p.today)! < p.today ||
          query.trim()) &&
        matches(t.display, t.project, t.memo, p.milestone(t)?.display),
    )
    .sort(byDue);
  const row = (t: Planner["tasks"][number]) => (
    <Work key={keyOf(t)} t={t} p={p} stock />
  );
  const empty = (
    <p className="py-3 text-sm text-muted-foreground">
      該当する作業はありません。
    </p>
  );
  function purposes() {
    const visible = [
      ...new Set(
        eligible
          .filter((s) => s.mark?.state === "todo" || counts(s.tasks).left)
          .map((s) => s.project),
      ),
    ];
    return visible.length
      ? visible.map((n) => {
          const list = stages.filter((s) => s.project === n),
            next = list.find((s) => s.mark?.state === "todo");
          const full = {
            key: "",
            project: n,
            tasks: list.flatMap((s) => s.tasks),
          };
          return (
            <button
              key={n}
              style={tone(n)}
              className="wish-goal"
              onClick={() => navigate(n)}
            >
              <Ring stage={full} />
              <span className="min-w-0">
                <small>{n || "今日"}</small>
                <strong className="line-clamp-2">{goal(n)}</strong>
                <span className="text-xs text-muted-foreground line-clamp-2">
                  {next
                    ? "次の節目　" +
                      title(next) +
                      " · " +
                      dateText(next.mark?.due)
                    : remaining(full)}
                </span>
              </span>
              <ChevronRight size={16} />
            </button>
          );
        })
      : empty;
  }
  function detail(n: string) {
    const list = active ? [active] : group;
    const { total, done, left } = counts(list.flatMap((s) => s.tasks));
    const d = active?.mark?.due;
    const days = validDate(d)
      ? (Date.parse(d) - Date.parse(p.today)) / 86400000
      : undefined;
    return (
      <div style={tone(n)}>
        <nav className="flex items-center flex-wrap text-xs text-brand gap-2 mb-3">
          <button
            className="flex items-center min-h-9"
            onClick={() => navigate()}
          >
            <ChevronLeft size={15} />
            {mode === "地図" ? "地図" : "目的一覧"}
          </button>{" "}
          /
          {active ? (
            <button onClick={() => navigate(n)}>{n || "今日"}</button>
          ) : (
            n || "今日"
          )}
        </nav>
        {stage !== undefined && !active ? (
          <p>節目が更新されました。一覧から選び直してください。</p>
        ) : (
          <>
            <div className="wish-feature">
              <small>
                {active?.mark ? dateText(d) : list.length + "グループ"}　·　
                {total ? "全" + total + "件中" + done + "件完了" : "作業未登録"}
              </small>
              <h4 className="h-serif text-lg font-semibold">
                {active ? title(active) : goal(n)}
              </h4>
              <p className="text-xs text-muted-foreground">
                {active?.mark?.state === "done"
                  ? "節目完了　"
                  : days !== undefined
                    ? (days === 0
                        ? "今日が期限"
                        : days > 0
                          ? "あと" + days + "日"
                          : -days + "日超過") + "　"
                    : ""}
                {total > 0 && "残り" + left + "件"}
              </p>
            </div>
            {active ? (
              <>
                <div className="wish-track">
                  <i
                    style={{ width: (total ? (100 * done) / total : 0) + "%" }}
                  />
                </div>
                {validDate(d) && (
                  <Button variant="link" size="sm" onClick={() => choose(d)}>
                    期限の日を開く
                  </Button>
                )}
                <div className="divide-y divide-border">
                  {active.tasks.map(row)}
                </div>
                {projects.some((x) => x.name === n) &&
                  (!active.mark || slug(active)) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-brand"
                      onClick={() => startAdd(active)}
                    >
                      <Plus size={14} />
                      作業を追加
                    </Button>
                  )}
              </>
            ) : (
              group.map((s) => {
                const next = s.tasks.find((t) => t.state === "todo");
                return (
                  <button
                    key={s.key}
                    className="wish-stage"
                    onClick={() => open(s)}
                  >
                    <span className="flex justify-between items-center gap-3">
                      <strong className="font-medium">{title(s)}</strong>
                      <small className="flex items-center shrink-0">
                        {s.mark && dateText(s.mark.due)}
                        <ChevronRight size={14} />
                      </small>
                    </span>
                    <span className="wish-track">
                      <i
                        style={{
                          width:
                            (s.mark?.state === "done"
                              ? 100
                              : counts(s.tasks).rate * 100) + "%",
                        }}
                      />
                    </span>
                    <span className="text-xs text-muted-foreground line-clamp-2">
                      {remaining(s)}
                      {next && "　次は " + label(next)}
                    </span>
                  </button>
                );
              })
            )}
          </>
        )}
      </div>
    );
  }
  function map() {
    const start = new Date(
      Date.UTC(
        +p.today.slice(0, 4),
        Math.floor((+p.today.slice(5, 7) - 1) / 3) * 3 + offset * 3,
        1,
      ),
    );
    const year = start.getUTCFullYear(),
      month = start.getUTCMonth() + 1;
    const months = [month, month + 1, month + 2];
    const inRange = (d?: string) =>
      validDate(d) &&
      +d.slice(0, 4) === year &&
      months.includes(+d.slice(5, 7));
    const point = (d: string) =>
      (+d.slice(5, 7) -
        month +
        (+d.slice(8) - 0.5) /
          new Date(Date.UTC(year, +d.slice(5, 7), 0)).getUTCDate()) /
      3;
    const dated = eligible.filter((s) => inRange(s.mark?.due));
    const undated = eligible.filter((s) => s.mark && !validDate(s.mark.due));
    const current = inRange(p.today) ? point(p.today) : undefined;
    return (
      <>
        <div className="flex items-center gap-1 mb-2">
          <strong className="text-sm mr-auto" aria-label="地図の期間">
            {year}年 {month}–{month + 2}月
          </strong>
          {offset !== 0 && (
            <Button variant="link" size="sm" onClick={() => setOffset(0)}>
              今期
            </Button>
          )}
          <Button
            iconOnly
            size="sm"
            variant="ghost"
            disabled={year <= 1000 && month === 1}
            aria-label="前の3か月"
            onClick={() => setOffset(offset - 1)}
          >
            <ChevronLeft size={16} />
          </Button>
          <Button
            iconOnly
            size="sm"
            variant="ghost"
            disabled={year >= 9998 && month === 10}
            aria-label="次の3か月"
            onClick={() => setOffset(offset + 1)}
          >
            <ChevronRight size={16} />
          </Button>
        </div>
        <div className="wish-switch">
          {["期限まで", "月別"].map((name, i) => (
            <button
              key={name}
              aria-pressed={monthly === !!i}
              onClick={() => setMonthly(!!i)}
            >
              {name}
            </button>
          ))}
        </div>
        {!dated.length ? (
          <p className="text-sm py-4">この期間に期限のある節目はありません。</p>
        ) : monthly ? (
          months.map((m) => {
            const list = dated.filter((s) => +s.mark!.due!.slice(5, 7) === m);
            return list.length ? (
              <section key={m}>
                <h4 className="h-serif mt-4">{m}月</h4>
                {list.map((s) => (
                  <button
                    key={s.key}
                    style={tone(s.project)}
                    className="wish-goal"
                    onClick={() => open(s)}
                  >
                    <time
                      className="text-xl text-center"
                      dateTime={s.mark!.due}
                    >
                      {+s.mark!.due!.slice(8)}
                    </time>
                    <span>
                      <small className="line-clamp-1">{goal(s.project)}</small>
                      {title(s)}
                    </span>
                    <Ring stage={s} />
                  </button>
                ))}
              </section>
            ) : null;
          })
        ) : (
          <>
            <div className="wish-months">
              {months.map((m) => (
                <span key={m}>
                  {m}月
                  {current !== undefined && m === +p.today.slice(5, 7) && (
                    <em>今日 {+p.today.slice(8)}日</em>
                  )}
                </span>
              ))}
            </div>
            {[...new Set(dated.map((s) => s.project))].map((n) => (
              <section key={n} className="wish-route" style={tone(n)}>
                <button
                  className="flex items-center gap-1 text-left font-semibold min-h-9 mb-1"
                  onClick={() => navigate(n)}
                >
                  <span className="line-clamp-2">{goal(n)}</span>
                  <ChevronRight size={14} />
                </button>
                <Timeline
                  points={dated
                    .filter((s) => s.project === n)
                    .map((stage) => ({ stage, x: point(stage.mark!.due!) }))}
                  open={open}
                  today={current}
                />
              </section>
            ))}
          </>
        )}
        {!!undated.length && (
          <details
            open={undatedOpen}
            onToggle={(e) => setUndatedOpen(e.currentTarget.open)}
            className="py-3 text-sm"
          >
            <summary className="cursor-pointer text-muted-foreground">
              期限未定（{undated.length}件）
            </summary>
            {undated.map((s) => (
              <button
                className="wish-stage"
                key={s.key}
                onClick={() => open(s)}
              >
                {s.project}　{title(s)}
              </button>
            ))}
          </details>
        )}
      </>
    );
  }
  return (
    <Card className="min-w-0 flex-1">
      <CardBody className="wishes">
        <header className="flex items-center gap-1">
          <h3 className="h-serif text-lg font-semibold mr-auto">
            やりたいこと
          </h3>
          {project === undefined && (
            <Button
              iconOnly
              variant="ghost"
              size="sm"
              aria-label={search ? "検索を閉じる" : "検索と絞り込み"}
              aria-expanded={search}
              onClick={() => {
                setSearch(!search);
                setQuery("");
                setFilter("");
              }}
            >
              {search ? <X size={17} /> : <Search size={17} />}
            </Button>
          )}
          <Button
            iconOnly
            variant="ghost"
            size="sm"
            aria-label={adding ? "追加欄を閉じる" : "追加欄を開く"}
            aria-expanded={adding}
            onClick={() => (adding ? setAdding(false) : startAdd(active))}
          >
            {adding ? <X size={17} /> : <Plus size={17} />}
          </Button>
        </header>
        <nav className="wish-tabs">
          {["期限順", "目的別", "地図"].map((m) => (
            <button
              key={m}
              aria-pressed={mode === m}
              onClick={() => {
                setMode(m);
                setAll(false);
                setProject(undefined);
                setStage(undefined);
                origin.current = undefined;
              }}
            >
              {m}
            </button>
          ))}
        </nav>
        {search && project === undefined && (
          <div className="flex flex-wrap gap-2 mb-3">
            <select
              className={input + " flex-1 max-w-full"}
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
            <input
              autoFocus
              type="search"
              aria-label="やりたいことを検索"
              placeholder="作業を検索"
              className={input + " flex-1 basis-36"}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
        {adding && (
          <form
            className="flex flex-wrap items-end gap-2 border-b border-border pb-3 mb-3 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              if (canSave)
                p.save(
                  {
                    display: text.trim(),
                    project: dest,
                    due,
                    milestone: link,
                    plannedDay,
                  },
                  {
                    onSuccess: () => {
                      setText("");
                      setLink("");
                      setDue("");
                      setPlannedDay("");
                      setTarget("");
                      setAdding(false);
                    },
                  },
                );
            }}
          >
            {project !== undefined &&
              (project !== dest || (!!active && slug(active) !== link)) && (
                <p role="status" className="w-full text-warning">
                  この入力の追加先は {dest} ・{" "}
                  {destinations.find((s) => slug(s) === link)?.mark?.display ||
                    "節目未設定"}{" "}
                  です。
                </p>
              )}
            <input
              autoFocus
              ref={addRef}
              required
              className={input + " w-full"}
              aria-label="やりたいことを書く"
              placeholder="やりたいことを書く"
              value={text}
              disabled={p.busy}
              onChange={(e) => setText(e.target.value)}
            />
            <select
              className={input + " max-w-full flex-1 basis-36"}
              aria-label="作業の追加先"
              value={dest}
              disabled={p.busy}
              onChange={(e) => {
                setTarget(e.target.value);
                setLink("");
              }}
            >
              {!validTarget && <option value={dest}>追加先を選択</option>}
              {options}
            </select>
            <select
              className={input + " max-w-full flex-1 basis-36"}
              aria-label="節目を選ぶ"
              value={link}
              disabled={p.busy}
              onChange={(e) => setLink(e.target.value)}
            >
              <option value="">節目未設定</option>
              {!validLink && (
                <option value={link}>節目を選び直してください</option>
              )}
              {destinations.map((s) => (
                <option key={s.key} value={slug(s)}>
                  {title(s)}
                </option>
              ))}
            </select>
            <label>
              予定日
              <input
                type="date"
                className={input + " block"}
                value={plannedDay}
                min="1000-01-01"
                max="9998-12-31"
                disabled={p.busy}
                onChange={(e) => setPlannedDay(e.target.value)}
              />
            </label>
            <label>
              期限
              <input
                type="date"
                className={input + " block"}
                value={due}
                min="1000-01-01"
                max="9998-12-31"
                disabled={p.busy}
                onChange={(e) => setDue(e.target.value)}
              />
            </label>
            <Button
              variant="primary"
              aria-label="やりたいことを追加"
              disabled={!canSave}
            >
              追加
            </Button>
          </form>
        )}
        <div ref={scope}>
          {p.error ? (
            <p role="alert">作業を読み込めませんでした。</p>
          ) : p.loading ? (
            <p>読み込み中…</p>
          ) : project !== undefined ? (
            detail(project)
          ) : mode === "目的別" ? (
            purposes()
          ) : mode === "地図" ? (
            map()
          ) : (
            <>
              <div className="divide-y divide-border max-h-96 overflow-auto">
                {tasks.slice(0, all ? undefined : 5).map(row)}
              </div>
              {!tasks.length && empty}
              {tasks.length > 5 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-brand mt-2"
                  aria-expanded={all}
                  onClick={() => setAll(!all)}
                >
                  {all ? "折りたたむ" : "すべて見る（" + tasks.length + "件）"}
                </Button>
              )}
            </>
          )}
        </div>
      </CardBody>
    </Card>
  );
}
