import { useId, useLayoutEffect, useRef } from "react";
import "./landscape.css";

type Count = { n: number; done: number };

export function profile(counts: Count[], selected: number) {
  const max = Math.max(6, ...counts.map((c) => c.n));
  const heights = counts.map((c) => (c.n ? 7 + (40 * c.n) / max : 0));
  const y = (x: number) =>
    57 -
    heights.reduce(
      (sum, h, i) => sum + h * Math.exp(-(((x - (i + 0.5) * 100) / 32) ** 2)),
      0,
    );
  const path =
    "M0 60 " +
    Array.from(
      { length: 351 },
      (_, i) => "L" + i * 2 + " " + y(i * 2).toFixed(2),
    ).join(" ") +
    " L700 60 Z";
  const { done, n } = counts[selected];
  return { path, y, x: selected * 100 + 7 + (43 * done) / (n || 1) };
}

export function WeekLandscape({
  counts,
  selected,
  date,
}: {
  counts: Count[];
  selected: number;
  date: string;
}) {
  const clip = useId().replaceAll(":", "") + "-climb";
  const dot = useRef<HTMLSpanElement>(null);
  const elapsed = useRef<SVGRectElement>(null);
  const previous = useRef<{ date: string; x: number }>();
  const { path, y, x } = profile(counts, selected);
  const position = (v: number) => ({
    left: v / 7 + "%",
    top: (y(v) * 100) / 60 + "%",
  });
  useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = { date, x };
    if (
      !prior ||
      prior.date !== date ||
      prior.x === x ||
      !dot.current ||
      !elapsed.current ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const frames = Array.from(
      { length: 21 },
      (_, i) => prior.x + ((x - prior.x) * i) / 20,
    );
    const timing = { duration: 430, easing: "ease-in-out" };
    const pin = dot.current.animate(frames.map(position), timing);
    const fill = elapsed.current.animate(
      frames.map((v) => ({ width: v + "px" })),
      timing,
    );
    return () => {
      pin.cancel();
      fill.cancel();
    };
  }, [date, x, path]);
  return (
    <div className="landscape" aria-hidden="true">
      <svg viewBox="0 0 700 60" preserveAspectRatio="none">
        <defs>
          <clipPath id={clip}>
            <rect ref={elapsed} width={x} height="60" />
          </clipPath>
        </defs>
        <path fill="var(--ridge-ahead)" d={path} />
        <path
          fill="var(--ridge-past)"
          d={path}
          clipPath={"url(#" + clip + ")"}
        />
      </svg>
      {counts[selected].n > 0 && (
        <span ref={dot} className="summit" style={position(x)} />
      )}
    </div>
  );
}
