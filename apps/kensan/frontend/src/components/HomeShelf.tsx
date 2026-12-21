import { useEffect, useState, type DragEvent } from "react";
import { useMutation, useQuery, useQueryClient, useIsMutating } from "@tanstack/react-query";
import { api, ApiError, dailyPath, dailySkeleton, todayISO, type ShelfEntry } from "../lib/api";
import { readShelf, safeTarget, updateShelf, type ShelfAction, type ShelfRef } from "../lib/dailyShelf";
import { markportURL } from "../lib/markport";
import { Card, CardBody } from "./ui/card";

const dragType = "application/x-kensan-shelf";
const button = "min-h-10 px-2 text-sm text-brand rounded hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40";
const normalize = (text: string) => text.normalize("NFKC").toLocaleLowerCase("ja");
const missing = (error: unknown) => error instanceof ApiError && error.status === 404;

function useCatalog() {
  const local = useQuery({ queryKey: ["shelf"], queryFn: api.shelf, staleTime: 60_000 });
  const metrics = useQuery({ queryKey: ["watchMetrics"], queryFn: api.watchMetrics, staleTime: 60_000 });
  const publications = [metrics.data?.publications.data, metrics.data?.devTo?.data];
  const articles: ShelfEntry[] = publications.flatMap(source=>source?.catalog ?? source?.items ?? []).map(p => ({
    kind: "記事", title: p.title, target: p.url, detail: `公開 · ${p.at.slice(0,10)}`,
  }));
  const items = [...(local.data?.items ?? []), ...articles];
  const seen = new Set<string>();
  const catalog = items.filter(item => safeTarget(item.target)).map(item => ({
    ...item, target: /^https?:\/\//i.test(item.target) ? new URL(item.target).href : item.target,
  })).filter(item => !seen.has(item.target) && Boolean(seen.add(item.target)));
  return { catalog, loading: local.isPending || metrics.isPending, partial: local.isError || metrics.isError };
}

function useDayShelf() {
  const [date, setDate] = useState(todayISO);
  useEffect(() => {
    const tick = () => setDate(todayISO());
    const timer = window.setInterval(tick, 30_000);
    window.addEventListener("focus", tick);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", tick); };
  }, []);
  const path = dailyPath(date);
  const client = useQueryClient();
  const file = useQuery({ queryKey: ["file",path], queryFn: () => api.file(path),
    retry: (count,error) => !missing(error) && count < 2, refetchInterval: 60_000 });
  const mutation = useMutation({
    mutationKey: ["dayShelf",path], scope: {id: path},
    mutationFn: async (action: ShelfAction) => {
      for (let attempt = 0; ; ++attempt) {
        const latest = await api.file(path).catch(error => { if (missing(error)) return null; throw error; });
        const base = latest?.content ?? dailySkeleton(date);
        const content = updateShelf(base,action);
        if (content === base) return;
        try {
          const saved = latest ? await api.putFile(path,content,latest.doc.mtime) : await api.createFile(path,content);
          client.setQueryData(["file",path], {doc:saved.doc,content});
          return;
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 409 && attempt < 2)) throw error;
        }
      }
    },
    onSettled: () => client.invalidateQueries({queryKey:["file",path]}),
  });
  const saving = useIsMutating({mutationKey:["dayShelf",path]}) > 0;
  let items: ShelfRef[] = [];
  let error = file.isError && !missing(file.error) ? "今日の記録を読み込めませんでした。" : "";
  try { items = readShelf(file.data?.content ?? ""); } catch { error = "日記の作品リストの書式を確認してください。"; }
  return {items, busy: saving || file.isPending || Boolean(error), save: mutation.mutate,
    error: error || (mutation.isError ? "保存できませんでした。もう一度操作してください。" : "")};
}

function ShelfLink({item}: {item:ShelfRef}) {
  const url = /^https?:\/\//i.test(item.target) ? item.target : markportURL(item.target);
  return <a className="font-medium hover:underline break-words" href={url} target="_blank" rel="noreferrer">{item.title}</a>;
}

export function TodayShelf() {
  const day = useDayShelf();
  const {catalog} = useCatalog();
  function drop(e: DragEvent, before?: string) {
    if (!e.dataTransfer.types.includes(dragType)) return;
    e.preventDefault(); e.stopPropagation();
    if (day.busy) return;
    const target = e.dataTransfer.getData(dragType);
    if (day.items.some(item => item.target === target)) day.save({type:"move",target,before});
    else {
      const item = catalog.find(row => row.target === target);
      if (item) day.save({type:"add",item,before});
    }
  }
  return <Card><CardBody><section aria-label="今日ひらくもの" className="space-y-2 border border-dashed border-border rounded-md p-3"
    onDragOver={e => { if (e.dataTransfer.types.includes(dragType)) e.preventDefault(); }} onDrop={e => drop(e)}>
    <h3 className="h-serif font-semibold">今日ひらくもの</h3>
    {day.items.length === 0 && <p className="text-sm text-muted-foreground"><a className="text-brand underline" href="#works-shelf">作品と読書の棚</a>から選ぶか、ここへドラッグ。</p>}
    <ol className="divide-y divide-border">{day.items.map((item,i) => <li key={item.target} draggable={!day.busy}
      onDragStart={e => e.dataTransfer.setData(dragType,item.target)} onDrop={e => drop(e,item.target)} className="flex items-center gap-2">
      <span className="flex-1 min-w-0 text-sm"><ShelfLink item={item}/></span>
      <button type="button" className={button} aria-label={item.title+"を上へ"} disabled={day.busy || i===0} onClick={() => day.save({type:"move",target:item.target,before:day.items[i-1]?.target})}>↑</button>
      <button type="button" className={button} aria-label={item.title+"を下へ"} disabled={day.busy || i===day.items.length-1} onClick={() => day.save({type:"move",target:item.target,before:day.items[i+2]?.target})}>↓</button>
      <button type="button" className={button} aria-label={item.title+"を外す"} disabled={day.busy} onClick={() => day.save({type:"remove",target:item.target})}>外す</button>
    </li>)}</ol>
    {day.error && <p role="alert" className="text-sm text-destructive">{day.error}</p>}
  </section></CardBody></Card>;
}

const filters = ["すべて", "サイト", "記事", "書評"] as const;
export function HomeShelf() {
  const {catalog,loading,partial} = useCatalog();
  const day = useDayShelf();
  const [kind,setKind] = useState<typeof filters[number]>("すべて");
  const [query,setQuery] = useState("");
  const [limit,setLimit] = useState(8);
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const hits = catalog.filter(item => (kind==="すべて" || item.kind===kind) &&
    terms.every(term => normalize([item.title,item.detail,item.search,item.kind].join(" ")).includes(term)));
  return <section id="works-shelf" className="ds-stack">
    <h2 className="h-serif text-xl font-semibold">作品と読書の棚</h2>
    <Card><CardBody className="ds-stack">
      <input type="search" aria-label="作品と読書を検索" placeholder="タイトル・テーマ・著者・書評のことばで検索" value={query}
        onChange={e => {setQuery(e.target.value);setLimit(8);}} className="w-full min-h-11 rounded-md border border-border bg-card px-3 text-base"/>
      <div className="flex items-center gap-2 flex-wrap">{filters.map(value => <button type="button" key={value} aria-pressed={kind===value}
        className={button+" border "+(kind===value?"border-brand bg-muted":"border-transparent")} onClick={() => {setKind(value);setLimit(8);}}>{value}</button>)}
        <span className="ml-auto text-sm tabular-nums text-muted-foreground">{hits.length} 件</span></div>
      {partial && <p role="status" className="text-sm text-warning">棚の一部を読み込めませんでした。</p>}
      {!hits.length && <p className="text-sm text-muted-foreground">{loading?"読み込み中…":"該当する作品はありません。"}</p>}
      <ul className="divide-y divide-border">{hits.slice(0,limit).map(item => {
        const chosen = day.items.some(ref => ref.target === item.target);
        return <li key={item.target} draggable={!day.busy} onDragStart={e => e.dataTransfer.setData(dragType,item.target)} className="flex items-center justify-between gap-3 py-2">
          <div className="min-w-0"><p className="text-xs text-muted-foreground">{item.kind} · {item.detail}</p><ShelfLink item={item}/></div>
          <button type="button" className={button+" shrink-0"} aria-label={item.title+"を今日に置く"} disabled={day.busy || chosen}
            onClick={() => day.save({type:"add",item})}>{chosen?"追加済み":"＋ 今日に置く"}</button></li>;
      })}</ul>
      {hits.length>limit && <button type="button" className={button} onClick={() => setLimit(limit+16)}>さらに表示</button>}
      {day.error && <p role="alert" className="text-sm text-destructive">{day.error}</p>}
    </CardBody></Card></section>;
}
