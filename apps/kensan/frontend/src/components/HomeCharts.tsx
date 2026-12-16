import { todayISO, type MetricPoint } from "../lib/api";
import { shiftDailyDate } from "../lib/quickDiary";

const jst = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" });
export function StarLine({ series = [] }: { series?: MetricPoint[] }) {
  const data = series
    .map((p) => ({ ...p, time: Date.parse(p.at) }))
    .filter((p) => Number.isFinite(p.time))
    .sort((a, b) => a.time - b.time);
  if (data.length < 2)
    return <p className="text-sm text-muted-foreground">観測が2回以上になると推移を表示します。</p>;
  const latest = data[data.length - 1];
  const [year, month] = jst.format(latest.time).split("-").map(Number);
  const starts = Array.from({ length: 7 }, (_, i) => Date.UTC(year, month - 6 + i, 1, -9));
  const visible = data.filter((p) => p.time >= starts[0]);
  const low = Math.min(...visible.map((p) => p.value)),
    high = Math.max(...visible.map((p) => p.value));
  const x = (time: number) => ((time - starts[0]) / (starts[6] - starts[0])) * 600;
  const y = (value: number) => (high === low ? 55 : 100 - ((value - low) / (high - low)) * 90);
  const points = visible.map((p) => x(p.time) + "," + y(p.value)).join(" ");
  return (
    <figure className="relative pl-8 pt-2" aria-label="Starsの推移">
      <div className="relative">
        <span
          className="absolute right-full mr-2 text-xs font-mono text-muted-foreground"
          style={{ top: (y(high) / 110) * 100 + "%", transform: "translateY(-50%)" }}
        >
          {high}
        </span>
        {high !== low && (
          <span className="absolute bottom-0 right-full mr-2 text-xs font-mono text-muted-foreground">
            {low}
          </span>
        )}
        <svg
          className="w-full h-36 text-brand"
          viewBox="0 0 600 110"
          preserveAspectRatio="none"
          role="img"
          aria-label={
            "Stars " +
            jst.format(visible[0].time) +
            " " +
            visible[0].value +
            " → " +
            jst.format(latest.time) +
            " " +
            latest.value
          }
        >
          {starts.map((t) => (
            <line
              key={t}
              x1={x(t)}
              x2={x(t)}
              y1={0}
              y2={110}
              stroke="currentColor"
              strokeOpacity=".18"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <polyline
            points={points}
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {visible.map((p, i) => (
          <span
            key={p.at}
            title={jst.format(p.time) + " · " + p.value + " stars"}
            style={{ left: x(p.time) / 6 + "%", top: (y(p.value) / 110) * 100 + "%" }}
            className={
              "absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand " +
              (i === visible.length - 1 || i === 0 ? "" : "opacity-0 hover:opacity-100")
            }
          />
        ))}
      </div>
      <figcaption className="grid grid-cols-6 text-center text-xs text-muted-foreground mt-2">
        {starts.slice(0, 6).map((t) => (
          <span key={t}>{Number(jst.format(t).slice(5, 7))}月</span>
        ))}
      </figcaption>
    </figure>
  );
}

export function LogWeek({ counts }: { counts?: Record<string, number> }) {
  const today = todayISO();
  return (
    <span className="inline-flex gap-1 shrink-0" aria-label="直近7日のログ件数">
      {Array.from({ length: 7 }, (_, i) => {
        const day = shiftDailyDate(today, i - 6),
          n = counts?.[day] ?? 0;
        return (
          <span
            key={day}
            className="grid gap-1 text-center text-xs font-mono text-muted-foreground"
            title={day + " · " + n + "件"}
          >
            {day.slice(-2)}
            <span
              className={
                "rounded-sm size-5 " +
                (n > 1 ? "bg-brand text-brand-foreground" : n ? "bg-brand/25 text-foreground" : "bg-muted")
              }
            >
              {n || "·"}
            </span>
          </span>
        );
      })}
    </span>
  );
}
