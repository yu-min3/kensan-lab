import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ArrowUpRight,
  BookOpen,
  GitPullRequest,
  Star,
  AlertTriangle,
} from "lucide-react";
import { api, todayISO, type WatchMetricSection } from "../lib/api";
import { watchHeadline, watchExcerpt } from "../lib/watchExcerpt";
import { DailyMergeChart } from "../components/DailyMergeChart";
import { WatchUpdateStatus } from "../components/WatchUpdateStatus";
import { TodayDiary } from "../components/today/TodayDiary";
import { Badge } from "../components/ui/badge";
import { Card, CardBody, CardHead } from "../components/ui/card";
import { ErrorState, SkeletonRows } from "../components/ui/states";
import { splitFeedItems, splitFeedSections } from "../components/FeedSections";

import { HomeShelf, TodayShelf } from "../components/HomeShelf";

function feedField(content: string, names: string) {
  const field = new RegExp(
    `^(?:[-*]\\s+)?(?:\\*\\*)?(?:${names})[:：]?(?:\\*\\*)?[:：]?\\s*([^\\n]+)`,
    "m",
  );
  return content.match(field)?.[1]?.trim();
}
type TrendPoint = { period: string; count: number };
function Trend({ points, label }: { points?: TrendPoint[]; label: string }) {
  if (!points || points.length < 2) return null;
  const maximum = Math.max(...points.map((point) => point.count), 1);
  const shortDate = (period: string) =>
    period
      .slice(0, 10)
      .replace(/^\d{4}-/, "")
      .replace("-", "/");
  return (
    <figure className="space-y-1">
      <div
        title={label}
        className="flex items-end gap-1 h-7"
        role="img"
        aria-label={
          label + " " + points.map((p) => p.period + " " + p.count).join("、")
        }
      >
        {points.map((p) => (
          <span
            key={p.period}
            title={p.period + " · " + p.count}
            className="flex-1 bg-chart-1 rounded-t-sm"
            style={{ height: Math.max(2, (p.count / maximum) * 26) }}
          />
        ))}
      </div>
      <figcaption className="flex justify-between text-xs text-muted-foreground">
        <span>{label}</span>
        <span className="font-mono">
          {shortDate(points[0].period)}–
          {shortDate(points[points.length - 1].period)}
        </span>
      </figcaption>
    </figure>
  );
}

export const watchPoll = {
  refetchInterval: 60_000,
  refetchIntervalInBackground: true,
} as const;
export function watchStamp(value?: string) {
  if (!value || value.startsWith("0001-")) return "未取得";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "日時不明";
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}
export function metricValue<T>(section?: WatchMetricSection<T>) {
  return section?.currentPeriod ? section.data : null;
}
export function metricNote<T>(section?: WatchMetricSection<T>) {
  return !section?.data
    ? "未取得"
    : !section.currentPeriod
      ? "今期分は未取得"
      : section.stale
        ? `前回値 · ${watchStamp(section.updatedAt)}`
        : `${watchStamp(section.updatedAt)} 取得`;
}
export function WatchPage() {
  const watch = useQuery({
    queryKey: ["watch"],
    queryFn: api.watch,
    ...watchPoll,
  });
  const metrics = useQuery({
    queryKey: ["watchMetrics"],
    queryFn: api.watchMetrics,
    ...watchPoll,
  });
  const stars = useQuery({
    queryKey: ["projectMetrics", "kensan-lab"],
    queryFn: () => api.projectMetrics("kensan-lab"),
    ...watchPoll,
  });
  const feed = useQuery({
    queryKey: ["feeds", "latest"],
    queryFn: api.latestFeed,
    ...watchPoll,
  });
  const ack = useQuery({
    queryKey: ["feeds", "acknowledgements"],
    queryFn: api.feedAcknowledgements,
    ...watchPoll,
  });
  const star = stars.data?.metrics.find((m) => m.id === "github-stars");
  const published = metricValue(metrics.data?.publications),
    dev = metricValue(metrics.data?.development);
  const sections = splitFeedSections(feed.data?.feed?.content ?? "");
  const acknowledged = new Map(
    ack.data?.items.map((i) => [i.key, i.version]) ?? [],
  );
  const inbox = sections
    .filter((s) => ["要対応", "確認", "要確認", "確認待ち"].includes(s.title))
    .flatMap((s) => splitFeedItems(s.content));
  const unconfirmed = inbox.filter(
    (i) => acknowledged.get(i.key) !== i.version,
  );
  const news = sections
    .filter((s) =>
      ["今日のニュース", "今日の5本", "リリース・定点観測"].includes(s.title),
    )
    .flatMap((s) => splitFeedItems(s.content));

  const data = watch.data;
  const changes =
    data?.snapshot.projects.slice(0, 3).map((p) => {
      const ai = !data.stale
        ? data.result?.items.find((i) => i.project === p.name)
        : undefined;
      return {
        project: p.name,
        date: p.date,
        title:
          ai?.headline ||
          watchHeadline(ai?.change || p.text) ||
          `${p.name}の記録を確認`,
        meaning: ai?.meaning,
        next: ai?.decision || p.next,
        ai: !!ai,
      };
    }) ?? [];
  return (
    <div className="ds-section min-w-0">
      <header className="flex items-baseline justify-between gap-3 flex-wrap">
        <h1 className="h-serif text-xl font-semibold">ダッシュボード</h1>
        <span className="font-mono text-xs text-muted-foreground">
          {todayISO()} · JST
        </span>
      </header>
      <section
        aria-label="成果と開発の指標"
        className="grid grid-cols-1 sm:grid-cols-3 gap-3"
      >
        <Link
          to="/watch/activity#publications"
          className="min-w-0 rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Card className="h-full">
            <CardBody className="ds-stack">
              <div className="flex items-center justify-between text-muted-foreground">
                <BookOpen size={20} />
                <ArrowUpRight size={16} />
              </div>
              <p className="text-sm">今月公開した記事</p>
              <p className="font-mono tnum text-5xl">
                {metrics.isError ? "—" : (published?.items.length ?? "—")}
                <span className="text-sm text-muted-foreground"> 本</span>
              </p>
              <Trend points={published?.history} label="月別公開数" />
              <p className="text-xs text-muted-foreground">
                Zenn · {published?.month ?? todayISO().slice(0, 7)}
              </p>
              <p
                className={`text-xs ${metrics.isError || metrics.data?.publications.stale ? "text-warning" : "text-muted-foreground"}`}
              >
                {metrics.isError
                  ? "取得失敗"
                  : metricNote(metrics.data?.publications)}
              </p>
            </CardBody>
          </Card>
        </Link>
        <a
          href="https://github.com/yu-min3/kensan-lab/stargazers"
          className="min-w-0 rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Card className="h-full">
            <CardBody className="ds-stack">
              <div className="flex items-center justify-between text-brand">
                <Star size={20} />
                <ArrowUpRight size={16} />
              </div>
              <p className="text-sm">kensan-lab Stars</p>
              <p className="font-mono tnum text-5xl">
                {stars.isError ? "—" : (star?.current ?? "—")}
              </p>
              <Trend
                points={star?.series
                  ?.slice(-30)
                  .map((p) => ({ period: p.at, count: p.value }))}
                label="Starsの推移"
              />
              <p className="text-xs text-muted-foreground">
                {star?.delta.days30 != null
                  ? `30日前比 ${star.delta.days30 >= 0 ? "+" : ""}${star.delta.days30}`
                  : "GitHubの保存済み観測値"}
              </p>
              <p
                className={`text-xs ${stars.isError || star?.stale ? "text-warning" : "text-muted-foreground"}`}
              >
                {stars.isError
                  ? "取得失敗"
                  : `${star?.stale ? "前回値 · " : ""}${watchStamp(star?.updatedAt)} 取得`}
              </p>
            </CardBody>
          </Card>
        </a>
        <Link
          to="/watch/activity#development"
          className="min-w-0 rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Card className="h-full">
            <CardBody className="ds-stack">
              <div className="flex items-center justify-between text-muted-foreground">
                <GitPullRequest size={20} />
                <ArrowUpRight size={16} />
              </div>
              <div className="ds-stack">
                <p className="text-sm">今週のマージPR</p>
                <p className="font-mono tnum text-5xl whitespace-nowrap">
                  {metrics.isError ? "—" : (dev?.items.length ?? "—")}
                  <span className="text-xs text-muted-foreground">
                    {" "}
                    件 / 週
                  </span>
                </p>
              </div>
              <Trend points={dev?.history} label="週別のマージPR数" />
              <DailyMergeChart
                days={metrics.isError ? undefined : dev?.days}
                week={dev?.week}
                updatedAt={metrics.data?.development.updatedAt}
              />
              <p
                className={`text-xs ${metrics.isError || metrics.data?.development.stale ? "text-warning" : "text-muted-foreground"}`}
              >
                kensan-lab ·{" "}
                {metrics.isError
                  ? "取得失敗"
                  : metricNote(metrics.data?.development)}
              </p>
            </CardBody>
          </Card>
        </Link>
      </section>
      <section
        aria-label="要確認"
        className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-3 ${unconfirmed.length ? "border-warning bg-warning/10" : "border-border bg-card"}`}
      >
        <Link
          to="/feed"
          className="inline-flex items-center gap-2 text-sm font-semibold"
        >
          <AlertTriangle
            size={16}
            className={
              unconfirmed.length ? "text-warning" : "text-muted-foreground"
            }
          />
          要確認{" "}
          <Badge variant={unconfirmed.length ? "warning" : "muted"}>
            {ack.isError || feed.isError || !ack.data || !feed.data
              ? "件数未確認"
              : `${unconfirmed.length}件`}
          </Badge>
        </Link>
        {ack.isError && (
          <p className="text-xs text-warning">
            確認済み状態を取得できません。未確認の件数は確定していません。
          </p>
        )}
        {unconfirmed.slice(0, 3).map((item) => (
          <Link
            to="/feed"
            key={item.key}
            className="text-sm underline underline-offset-4"
          >
            {watchHeadline(item.title) || item.title}
          </Link>
        ))}
      </section>
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] gap-4 items-start">
        <section
          id="diary"
          aria-labelledby="planner-title"
          className="ds-stack min-w-0"
        >
          <h2 id="planner-title" className="h-serif font-semibold text-lg">
            手帳と記録
          </h2>
          <TodayDiary />
          <TodayShelf />
        </section>
        <section aria-labelledby="interest-title" className="ds-stack min-w-0">
          <h2 id="interest-title" className="h-serif font-semibold text-lg">
            関心フィード
          </h2>
          <Card>
            <CardBody className="ds-stack">
              {feed.isPending ? (
                <SkeletonRows rows={3} />
              ) : feed.isError && !feed.data ? (
                <ErrorState error={feed.error} onRetry={() => feed.refetch()} />
              ) : (
                <>
                  {(feed.isError ||
                    feed.data?.stale ||
                    feed.data?.stateError) && (
                    <p className="text-xs text-warning" role="status">
                      前回成功分を表示しています。
                    </p>
                  )}
                  <ul className="divide-y divide-border">
                    {news.slice(0, 3).map((item) => {
                      const reason = feedField(
                        item.content,
                        "Yuへの意味|読む理由|関心との接点",
                      );
                      const topic = feedField(
                        item.content,
                        "関心テーマ|テーマ",
                      );
                      const date = feedField(
                        item.content,
                        "出典日付|出典日|公開日",
                      );
                      const excerpt = watchExcerpt(item.content, 120);
                      const source = /^https?:\/\//.test(item.key)
                        ? item.key
                        : null;
                      return (
                        <li key={item.key} className="py-3 first:pt-0 ds-stack">
                          {(topic || date) && (
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              {topic && <Badge variant="muted">{topic}</Badge>}
                              {date && <span>{date}</span>}
                            </div>
                          )}
                          <a
                            href={source ?? "/feed"}
                            className="text-sm font-semibold text-foreground hover:text-brand"
                          >
                            {item.title} ↗
                          </a>
                          {excerpt && (
                            <p className="text-sm text-muted-foreground line-clamp-2">
                              {excerpt}
                            </p>
                          )}
                          {reason && (
                            <p className="border-l-2 border-brand/50 pl-2 text-xs leading-relaxed line-clamp-3">
                              {reason}
                            </p>
                          )}
                          {source && (
                            <span className="text-xs text-muted-foreground break-all">
                              {source.split("/")[2]}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {!news.length && (
                    <p className="text-sm text-muted-foreground">
                      表示するニュースはありません。
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    生成 {watchStamp(feed.data?.feed?.generatedAt)}
                  </p>
                </>
              )}
              <Link to="/feed" className="text-sm text-brand">
                フィード全文を開く →
              </Link>
            </CardBody>
          </Card>
        </section>
      </div>
      <Card className="min-w-0">
        <CardHead
          title="プロジェクトの変化"
          actions={
            <Link to="/portfolio" className="text-sm text-brand">
              活動の履歴 →
            </Link>
          }
          badge={
            data?.stale ? (
              <Badge variant="warning" dot>
                記録更新あり
              </Badge>
            ) : undefined
          }
        />
        <CardBody className="ds-stack">
          {watch.isPending ? (
            <SkeletonRows rows={3} />
          ) : watch.isError && !data ? (
            <ErrorState error={watch.error} onRetry={() => watch.refetch()} />
          ) : (
            <>
              {data && (
                <WatchUpdateStatus data={data} readError={watch.isError} />
              )}
              <WatchWarnings warnings={data?.snapshot.warnings} />
              <ul className="divide-y divide-border">
                {changes.map((c) => (
                  <li key={c.project} className="py-3 first:pt-0 last:pb-0">
                    <Link
                      to={`/watch/changes/${encodeURIComponent(c.project)}`}
                      className="group ds-stack block rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="flex gap-2 justify-between items-center text-xs text-muted-foreground">
                        <span>
                          {c.project} · {c.ai ? "AI要約" : "元の記録"}
                        </span>
                        <span className="font-mono">
                          {c.date || "日付なし"}
                        </span>
                      </span>
                      <span className="flex gap-2 justify-between items-start">
                        <span className="font-semibold text-sm leading-snug line-clamp-2 [overflow-wrap:anywhere] group-hover:text-brand">
                          {c.title}
                        </span>
                        <ArrowUpRight
                          size={18}
                          className="text-brand shrink-0"
                        />
                      </span>
                      {c.meaning && (
                        <span className="block text-sm line-clamp-2">
                          {c.meaning}
                        </span>
                      )}
                      {c.next && (
                        <span className="block text-xs text-muted-foreground line-clamp-2">
                          次の判断・予定　{watchExcerpt(c.next, 120) || c.next}
                        </span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
              {!changes.length && (
                <p className="text-sm text-muted-foreground">
                  表示するプロジェクトの記録がありません。
                </p>
              )}
            </>
          )}
        </CardBody>
      </Card>
      <HomeShelf />
    </div>
  );
}

export function WatchWarnings({ warnings }: { warnings?: string[] }) {
  return warnings?.length ? (
    <details className="text-xs text-warning">
      <summary className="cursor-pointer">一部の記録を取得できません</summary>
      <ul>
        {warnings.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
    </details>
  ) : null;
}
