import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowUpRight, BookOpen, GitPullRequest, Star, AlertTriangle } from "lucide-react";
import { api, todayISO, type WatchMetricSection, type WatchMetrics } from "../lib/api";
import { watchHeadline, watchExcerpt } from "../lib/watchExcerpt";
import { LogWeek, StarLine } from "../components/HomeCharts";
import { DailyMergeChart } from "../components/DailyMergeChart";
import { WatchUpdateStatus } from "../components/WatchUpdateStatus";
import { TodayDiary } from "../components/today/TodayDiary";
import { Badge } from "../components/ui/badge";
import { Card, CardBody, CardHead } from "../components/ui/card";
import { ErrorState, SkeletonRows } from "../components/ui/states";
import { splitFeedItems, splitFeedSections } from "../components/FeedSections";

import { HomeShelf, TodayShelf } from "../components/HomeShelf";

function feedField(content: string, names: string) {
  const field = new RegExp(`^(?:[-*]\\s+)?(?:\\*\\*)?(?:${names})[:：]?(?:\\*\\*)?[:：]?\\s*([^\\n]+)`, "m");
  return content.match(field)?.[1]?.trim();
}
function comparison(label: string, delta?: number) {
  return (
    <span className="inline-flex items-center gap-2 rounded-md px-3 py-1 bg-brand/10 text-brand text-sm font-semibold">
      {label}
      <strong className="text-xl font-mono tnum">
        {delta == null ? "—" : delta === 0 ? "±0" : delta > 0 ? "+" + delta : delta}
      </strong>
    </span>
  );
}

export function publicationTotal(data?: WatchMetrics) {
  const z = metricValue(data?.publications),
    d = metricValue(data?.devTo);
  if (!z || (!d && (data?.devToUser || data?.devTo?.error))) return undefined;
  return z.items.length + (d?.items.length ?? 0);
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
  const devTo = metricValue(metrics.data?.devTo);
  const hasDevTo = !!(metrics.data?.devToUser || metrics.data?.devTo?.error || devTo);
  const total = publicationTotal(metrics.data);
  const prior = dev?.previousAtSameTime;
  // A failed refetch keeps the cached feed, so it does not make today's items old.
  const oldFeed =
    !!feed.data?.feed && (feed.data.feed.date !== todayISO() || !!feed.data.stale || !!feed.data.stateError);
  const sections = splitFeedSections(feed.data?.feed?.content ?? "");
  const acknowledged = new Map(ack.data?.items.map((i) => [i.key, i.version]) ?? []);
  const inbox = sections
    .filter((s) => ["要対応", "確認", "要確認", "確認待ち"].includes(s.title))
    .flatMap((s) => splitFeedItems(s.content));
  const unconfirmed = inbox.filter((i) => acknowledged.get(i.key) !== i.version);
  const news = sections
    .filter((s) => ["今日のニュース", "今日の5本", "リリース・定点観測"].includes(s.title))
    .flatMap((s) => splitFeedItems(s.content));

  const data = watch.data;
  const changes =
    data?.snapshot.projects.slice(0, 3).map((p) => {
      const ai = !data.stale ? data.result?.items.find((i) => i.project === p.name) : undefined;
      return {
        project: p.name,
        counts: p.logCounts,
        date: p.date,
        title: ai?.headline || watchHeadline(ai?.change || p.text) || `${p.name}の記録を確認`,
        meaning: ai?.meaning,
        next: ai?.decision || p.next,
        ai: !!ai,
      };
    }) ?? [];
  const newsList = (
    <div className="divide-y divide-border">
      {news.slice(0, 3).map((item) => {
        const reason = feedField(item.content, "Yuへの意味|読む理由|関心との接点");
        const topic = feedField(item.content, "関心テーマ|テーマ");
        const date = feedField(item.content, "出典日付|出典日|公開日");
        const source = /^https?:\/\//.test(item.key) ? item.key : "/feed";
        return (
          <details key={item.key} className="py-3">
            <summary className="cursor-pointer text-sm font-semibold">
              <span className="text-xs text-brand">{[topic, date].filter(Boolean).join(" · ")}</span>
              <span className="block mt-1">{watchHeadline(item.title) || item.title}</span>
            </summary>
            <p className="text-sm text-muted-foreground my-2">{reason || watchExcerpt(item.content, 140)}</p>
            <a className="text-brand text-sm" href={source}>
              {item.title} ↗
            </a>
          </details>
        );
      })}
      {!news.length && <p className="text-sm text-muted-foreground">表示するニュースはありません。</p>}
    </div>
  );
  return (
    <div className="ds-section min-w-0">
      <header className="flex items-baseline justify-between gap-3 flex-wrap">
        <h1 className="h-serif text-xl font-semibold">ダッシュボード</h1>
        <span className="font-mono text-xs text-muted-foreground">{todayISO()} · JST</span>
      </header>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] items-start">
        <section
          aria-label="成果と開発の指標"
          className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2"
        >
          <a href="https://github.com/yu-min3/kensan-lab/stargazers" className="col-span-full min-w-0">
            <Card>
              <CardBody className="ds-stack">
                <div className="flex gap-2 items-center">
                  <Star className="text-brand" size={19} />
                  <h2 className="font-semibold">kensan-lab Stars</h2>
                  <ArrowUpRight className="ml-auto" size={16} />
                </div>
                <div className="flex gap-4 flex-wrap items-center">
                  <strong className="text-5xl font-mono tnum">
                    {stars.isError ? "—" : star?.current ?? "—"}
                  </strong>
                  {comparison("30日前比", stars.isError ? undefined : star?.delta.days30)}
                </div>
                {!stars.isError && <StarLine series={star?.series} />}
                <p
                  className={
                    stars.isError || star?.stale ? "text-xs text-warning" : "text-xs text-muted-foreground"
                  }
                >
                  {stars.isError ? "取得失敗" : (star?.stale ? "前回値 · " : "") + watchStamp(star?.updatedAt)}
                </p>
              </CardBody>
            </Card>
          </a>
          <Link to="/watch/activity#publications" className="min-w-0">
            <Card className="h-full">
              <CardBody className="ds-stack">
                <h2 className="flex gap-2 items-center font-semibold">
                  <BookOpen size={18} className="text-brand" />
                  今月公開した記事
                  <ArrowUpRight className="ml-auto" size={16} />
                </h2>
                <p className="text-4xl font-mono tnum">
                  {metrics.isError ? "—" : total ?? "—"} <span className="text-sm">本</span>
                </p>
                {(
                  [
                    ["Zenn", published, metrics.data?.publications],
                    ...(hasDevTo ? [["dev.to", devTo, metrics.data?.devTo] as const] : []),
                  ] as const
                ).map(([name, source, section]) => (
                  <div key={name} className="rounded-md border border-border p-2">
                    <div className="flex justify-between text-sm">
                      {name}
                      <b className="font-mono">{metrics.isError ? "—" : source?.items.length ?? "—"} 本</b>
                    </div>
                    <p className={section?.stale ? "text-warning text-xs" : "text-xs text-muted-foreground"}>
                      {metrics.isError || (!source && section?.error) ? "取得失敗" : metricNote(section)}
                    </p>
                  </div>
                ))}
              </CardBody>
            </Card>
          </Link>
          <Link to="/watch/activity#development" className="min-w-0">
            <Card className="h-full">
              <CardBody className="ds-stack">
                <h2 className="flex gap-2 items-center font-semibold">
                  <GitPullRequest size={18} className="text-brand" />
                  今週のマージPR
                  <ArrowUpRight className="ml-auto" size={16} />
                </h2>
                <div className="flex items-center flex-wrap gap-2">
                  <strong className="text-4xl font-mono tnum">
                    {metrics.isError ? "—" : dev?.items.length ?? "—"} <span className="text-sm">件</span>
                  </strong>
                  {comparison(
                    "先週同時点比",
                    metrics.isError || !dev || prior == null ? undefined : dev.items.length - prior,
                  )}
                </div>
                <DailyMergeChart
                  days={metrics.isError ? undefined : dev?.days}
                  week={dev?.week}
                  updatedAt={metrics.data?.development.updatedAt}
                />
                <p
                  className={
                    metrics.data?.development.stale ? "text-xs text-warning" : "text-xs text-muted-foreground"
                  }
                >
                  先週 {metrics.isError ? "—" : prior ?? "—"} 件 ·{" "}
                  <span>{metrics.isError ? "取得失敗" : metricNote(metrics.data?.development)}</span>
                </p>
              </CardBody>
            </Card>
          </Link>
        </section>
        <section id="diary" aria-label="手帳と記録" className="ds-stack min-w-0">
          <h2 className="sr-only">手帳と記録</h2>
          <TodayDiary />
          <TodayShelf />
        </section>
      </div>
      <section
        aria-label="要確認"
        className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-4 py-3 ${
          !oldFeed && unconfirmed.length ? "border-warning bg-warning/10" : "border-border bg-card"
        }`}
      >
        <Link to="/feed" className="inline-flex items-center gap-2 text-sm font-semibold">
          <AlertTriangle
            size={16}
            className={!oldFeed && unconfirmed.length ? "text-warning" : "text-muted-foreground"}
          />
          {oldFeed ? feed.data?.feed?.date + " の要確認" : "要確認"}{" "}
          <Badge variant={!oldFeed && unconfirmed.length ? "warning" : "muted"}>
            {ack.isError || !ack.data || !feed.data ? "件数未確認" : `${unconfirmed.length}件`}
          </Badge>
        </Link>
        {ack.isError && (
          <p className="text-xs text-warning">確認済み状態を取得できません。未確認の件数は確定していません。</p>
        )}
        {!oldFeed &&
          unconfirmed.slice(0, 3).map((item) => (
            <Link to="/feed" key={item.key} className="text-sm underline underline-offset-4">
              {watchHeadline(item.title) || item.title}
            </Link>
          ))}
      </section>
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] gap-4 items-start">
        <Card className="min-w-0">
          <CardHead
            title="プロジェクトの変化"
            sub="直近7日のログ件数"
            actions={
              <Link to="/portfolio" className="text-sm text-brand">
                活動の履歴 →
              </Link>
            }
          />
          <CardBody className="ds-stack">
            {watch.isPending ? (
              <SkeletonRows rows={3} />
            ) : watch.isError && !data ? (
              <ErrorState error={watch.error} onRetry={() => watch.refetch()} />
            ) : (
              <>
                <WatchWarnings warnings={data?.snapshot.warnings} />
                <div className="divide-y divide-border">
                  {changes.map((c) => (
                    <details key={c.project} className="py-3">
                      <summary className="cursor-pointer text-xs text-muted-foreground">
                        <span className="font-medium">
                          {c.project} · {c.date || "日付なし"}
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-3 justify-between">
                          <span className="text-sm font-semibold text-foreground flex-1 min-w-40 [overflow-wrap:anywhere]">
                            {c.title}
                          </span>
                          <LogWeek counts={c.counts} />
                        </span>
                      </summary>
                      {c.meaning && <p className="text-sm mt-2">{c.meaning}</p>}
                      {c.next && (
                        <p className="text-sm my-2">次の予定　{watchExcerpt(c.next, 120) || c.next}</p>
                      )}
                      <Link
                        to={"/watch/changes/" + encodeURIComponent(c.project)}
                        aria-label={c.project + " " + c.title + " の詳細"}
                        className="text-sm text-brand"
                      >
                        {c.ai ? "AI要約と記録" : "元の記録"}を開く →
                      </Link>
                    </details>
                  ))}
                </div>
                {!changes.length && <p>表示するプロジェクトの記録がありません。</p>}
                {data && (
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer">
                      {data.stale ? "元の記録を表示中 · " : ""}AI生成 {watchStamp(data.result?.generatedAt)}
                      {data.state.status === "failed" ? " · 更新失敗" : ""}
                    </summary>
                    <WatchUpdateStatus data={data} readError={watch.isError} />
                  </details>
                )}
              </>
            )}
          </CardBody>
        </Card>
        <section aria-label="関心フィード" className="min-w-0">
          <Card>
            <CardHead
              title="関心フィード"
              actions={
                <Link to="/feed" className="text-sm text-brand">
                  全文を開く →
                </Link>
              }
            />
            <CardBody className="ds-stack">
              {feed.isPending ? (
                <SkeletonRows rows={3} />
              ) : feed.isError && !feed.data ? (
                <ErrorState error={feed.error} onRetry={() => feed.refetch()} />
              ) : (
                <>
                  {oldFeed || feed.data?.stale ? (
                    <div className="ds-stack">
                      <Badge variant="warning" dot>
                        {feed.data?.state?.status === "failed" || feed.isError ? "更新失敗" : "更新待ち"}
                      </Badge>
                      <p className="text-sm">最新分は未取得です。</p>
                      {feed.data?.feed && (
                        <details>
                          <summary className="cursor-pointer text-brand text-sm">
                            {feed.data.feed.date} のニュースを見る（{Math.min(news.length, 3)}件）
                          </summary>
                          {newsList}
                        </details>
                      )}
                    </div>
                  ) : (
                    newsList
                  )}
                  <p className="text-xs text-muted-foreground">
                    生成 {watchStamp(feed.data?.feed?.generatedAt)}
                  </p>
                </>
              )}
            </CardBody>
          </Card>
        </section>
      </div>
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
