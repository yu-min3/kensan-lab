import { useEffect, useState } from "react";
import { ArrowUpRight, BookOpen, Check, PenLine } from "lucide-react";
import { Button } from "../components/ui/button";
import { useMobileDiary } from "../hooks/useMobileDiary";

export function QuickDiaryPage() {
  const { draft, edit, save, busy, notice, storageError, time, rollover } = useMobileDiary();
  const [cacheError, setCacheError] = useState(false);
  const [date, clock] = time.split(" ");
  const [, month, day] = date.split("-");
  const weekday = new Date(date + "T12:00:00Z").getUTCDay();

  useEffect(() => {
    if (import.meta.env.PROD && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/daily/sw.js", { scope: "/daily/write" })
        .catch(() => setCacheError(true));
    }
  }, []);

  return (
    <main className="mx-auto max-w-lg px-5 pt-[clamp(8px,4dvh,40px)] pb-6 [@media(max-height:400px)]:pt-0">
      <header className="flex items-center justify-between">
        <h1 className="h-serif flex items-center gap-2 text-xl font-semibold">
          <PenLine size={21} className="text-brand" aria-hidden />一行日記
        </h1>
        <a className="flex items-center gap-1 py-3 text-sm text-brand" href={`/daily?edit=1&date=${date}`}>
          <BookOpen size={16} aria-hidden />全文を書く<ArrowUpRight size={14} aria-hidden />
        </a>
      </header>
      <form onSubmit={event => {
        event.preventDefault();
        save(String(new FormData(event.currentTarget).get("day") ?? ""));
      }}>
        <div className="my-[clamp(6px,2dvh,20px)] overflow-hidden rounded-xl border border-border bg-card shadow-sm focus-within:border-brand">
          <div className="flex items-center justify-between border-b border-border px-4 py-3 [@media(max-height:400px)]:py-1">
            <time id="date" dateTime={date} title={time + "（日本時間）"} className="tnum font-medium">
              {Number(month)}月{Number(day)}日（{"日月火水木金土"[weekday]}）
            </time>
            <span className="tnum text-sm text-muted-foreground">{clock}</span>
          </div>
          <textarea aria-label="一行日記" autoFocus required maxLength={500} readOnly={busy}
            value={draft.text} onChange={event => edit(event.target.value)} placeholder="いま、何を残しておきたい？"
            className="my-2 block h-[clamp(96px,31dvh,256px)] [@media(max-height:400px)]:h-20 w-full resize-none bg-transparent px-4 text-lg leading-8 outline-none placeholder:text-muted-foreground"
            style={{ backgroundImage: "repeating-linear-gradient(transparent 0 31px, hsl(var(--border) / .6) 31px 32px)", backgroundAttachment: "local" }} />
          <div className="flex justify-between px-4 py-2 text-xs text-muted-foreground">
            <span>{storageError ? "端末に下書きを残せません" : draft.pending ? "未送信 · 再表示時に再送" : draft.recordedAt ? "下書き" : ""}</span>
            <span className="tnum">{draft.text.length} / 500</span>
          </div>
        </div>
        {rollover && <label className="mb-3 flex items-center justify-between text-sm">保存する日
          <select required name="day" defaultValue="" className="rounded-lg border border-border bg-card p-2">
            <option value="">選択してください</option>
            <option value="original">書き始めた日（{date}）</option>
            <option value="today">今日の現在時刻</option>
          </select>
        </label>}
        <Button type="submit" size="lg" variant="primary" className="min-h-12 w-full"
          loading={busy} disabled={!draft.text.trim()}>
          {!busy && <Check size={19} aria-hidden />}
          {busy ? "保存中…" : draft.pending ? "再送する" : "日記に残す"}
        </Button>
      </form>
      <div role="status" className="mt-2 flex flex-wrap items-center justify-center gap-2 text-sm">
        <span className={notice.success ? "text-success" : ""}>{notice.message}</span>
        {notice.login && <a href="/daily" target="_blank" rel="noopener" className="text-brand underline">ログインして戻る ↗</a>}
      </div>
      {cacheError && <p className="text-sm">オフライン起動の準備ができませんでした。</p>}
      <details className="mt-3 text-sm leading-6 text-muted-foreground [@media(display-mode:standalone)]:hidden">
        <summary className="cursor-pointer py-3">ホーム画面に追加するには</summary>
        Chrome のメニューから「ホーム画面に追加」を選び、初回はオンラインで開いてください。
        下書きはこの端末に1件残ります。送信に失敗した場合は通信復帰時や再表示時に再送します。
      </details>
    </main>
  );
}
