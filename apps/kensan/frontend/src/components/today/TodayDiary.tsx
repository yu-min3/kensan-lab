import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useToast } from "../ui/toast";
import { Link } from "react-router-dom";
import { api, ApiError, dailyPath, dailySkeleton, todayISO } from "../../lib/api";
import { intentionRows, readIntentions, writeIntentions } from "../../lib/dailyIntentions";
import { shiftDailyDate } from "../../lib/quickDiary";
import { Card, CardBody } from "../ui/card";
import { Button } from "../ui/button";
import { ErrorState, Skeleton } from "../ui/states";
import { MarkdownView } from "../MarkdownView";
import { QuickDiary } from "./QuickDiary";

type Tab="yesterday"|"today"|"tomorrow";
const tabs: {id:Tab;label:string;name:string}[]=[{id:"yesterday",label:"昨日",name:"昨日やりたかったこと"},{id:"today",label:"今日",name:"今日やりたいこと"},{id:"tomorrow",label:"明日",name:"明日やりたいことを書く"}];
export function TodayDiary({className}:{className?:string}={}) {
 const [today,setToday]=useState(todayISO);const [tab,setTab]=useState<Tab>("today");
 const [editing,setEditing]=useState(false);const [busy,setBusy]=useState(false);const [frozen,setFrozen]=useState(today);
 const id=useId();
 const [diaryEditing,setDiaryEditing]=useState(false);const [diaryFrozen,setDiaryFrozen]=useState(today);
 const diaryDate=diaryEditing?diaryFrozen:today;
 const onDiaryEditing=useCallback((value:boolean)=>{if(value)setDiaryFrozen(diaryDate);setDiaryEditing(value);},[diaryDate]);
 const onDiaryBusy=useCallback((_value:boolean)=>{},[]);
 useEffect(()=>{const update=()=>setToday(todayISO());const timer=window.setInterval(update,30_000);window.addEventListener("focus",update);return()=>{window.clearInterval(timer);window.removeEventListener("focus",update);};},[]);
 const requested=tab==="yesterday"?shiftDailyDate(today,-1):tab==="tomorrow"?shiftDailyDate(today,1):today;
 const date=editing?frozen:requested;
 const onEditing=useCallback((value:boolean)=>{if(value)setFrozen(date);setEditing(value);},[date]);
 const label=tab==="yesterday"?"昨日やりたかったこと":date===today?"今日やりたいこと":date===shiftDailyDate(today,1)?"明日やりたいこと":`${date} やりたいこと`;
 function select(next:Tab){if(busy||(next===tab&&date===requested))return;setEditing(false);setTab(next);}
 return <Card className={className}>
  <header className="ds-card flex flex-col xl:flex-row justify-between xl:items-center flex-wrap gap-3 border-b border-border">
   <div><h3 className="h-serif text-lg font-semibold">{label}</h3><p className="font-mono text-xs text-muted-foreground">{date} · JST</p></div>
   <div className="flex items-center gap-3 flex-wrap"><div role="tablist" aria-label="記入する内容" className="flex gap-1 border-b border-border">
    {tabs.map((item,i)=><button key={item.id} id={`${id}-${item.id}`} role="tab" type="button" aria-label={item.name} aria-selected={tab===item.id} aria-controls={`${id}-panel`} tabIndex={tab===item.id?0:-1} disabled={busy}
     onClick={()=>select(item.id)} onKeyDown={e=>{let next:number;if(e.key==="ArrowRight")next=(i+1)%tabs.length;else if(e.key==="ArrowLeft")next=(i+tabs.length-1)%tabs.length;else if(e.key==="Home")next=0;else if(e.key==="End")next=tabs.length-1;else return;e.preventDefault();select(tabs[next].id);(e.currentTarget.parentElement!.querySelectorAll('button[role="tab"]')[next] as HTMLButtonElement).focus();}}
     className={`min-h-11 px-3 text-sm whitespace-nowrap border-b-2 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${tab===item.id?"border-brand text-brand font-semibold":"border-transparent text-muted-foreground"}`}>{item.label}</button>)}
   </div><Link to="/daily?edit=1" className="text-sm text-brand underline underline-offset-2">日記を開く</Link></div>
  </header>
  <CardBody className="ds-stack"><div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${tab}`} className="ds-stack">
   {editing&&date!==requested&&<p className="text-xs text-warning" role="status">日付が変わりました。入力中の {date} に保存します。</p>}
   {tab==="yesterday"?<YesterdayIntentions key={date} date={date} today={today} onBusy={setBusy}/>:
    <TodayIntentions key={date} date={date} label={label} onEditing={onEditing} onBusy={setBusy}/>}
  </div><section aria-label="一行日記を残す" className="ds-stack rounded-md bg-accent/40 p-3 min-w-0">
   {diaryEditing&&diaryDate!==today&&<p className="text-xs text-warning" role="status">日付が変わりました。一行日記は入力を始めた {diaryDate} に保存します。</p>}
   <QuickDiary key={`diary-${diaryDate}`} date={diaryDate} onEditing={onDiaryEditing} onBusy={onDiaryBusy}/>
  </section></CardBody>
 </Card>;
}
function useDailyFile(path:string) {
 return useQuery({queryKey:["file",path],queryFn:()=>api.file(path),retry:(count,error)=>!(error instanceof ApiError&&error.status===404)&&count<2,refetchInterval:60_000,refetchIntervalInBackground:true});
}

function YesterdayIntentions({date,today,onBusy}:{date:string;today:string;onBusy:(busy:boolean)=>void}) {
 const client=useQueryClient();
 const yesterday=useDailyFile(dailyPath(date));
 const path=dailyPath(today);
 const target=useDailyFile(path);
 const rows=intentionRows(readIntentions(yesterday.data?.content??""));
 const pending=rows.tasks.filter(t=>!t.done);
 const completed=rows.tasks.filter(t=>t.done);
 const missing=target.error instanceof ApiError&&target.error.status===404;
 const content=missing?dailySkeleton(today):target.data?.content;
 const intentions=readIntentions(content??"");
 const existing=new Set(intentionRows(intentions).tasks.map(t=>t.text.trim()));
 const carry=useMutation({
  mutationFn:async(text:string)=>{
   if(todayISO()!==today||content===undefined||existing.has(text))throw new Error("予定を再確認してください");
   const updated=writeIntentions(content,[intentions,"- [ ] "+text].filter(Boolean).join("\n"));
   if(missing)await api.createFile(path,updated);
   else await api.putFile(path,updated,target.data!.doc.mtime);
  },
  onMutate:()=>onBusy(true),
  onSettled:async()=>{
   await Promise.all([client.invalidateQueries({queryKey:["file",path]}),client.invalidateQueries({queryKey:["dailyList"]})]);
   onBusy(false);
  },
 });
 if(yesterday.isPending)return <Skeleton className="h-20 w-full"/>;
 if(yesterday.isError&&!(yesterday.error instanceof ApiError&&yesterday.error.status===404))
  return <ErrorState error={yesterday.error} onRetry={()=>yesterday.refetch()}/>;
 if(yesterday.isError||(!rows.tasks.length&&!rows.rest))
  return <p className="text-sm text-muted-foreground">昨日の予定はありません。</p>;
 return <div className="ds-stack min-w-0">
  {pending.length>0&&<div className="divide-y divide-border">
   <p className="text-sm font-semibold pb-2">未完了（{pending.length}）</p>
   {pending.map(({index,text})=><div key={index} className="flex items-center justify-between gap-3 py-2 min-h-11">
    <span className="text-sm min-w-0 [overflow-wrap:anywhere]">{text}</span>
    {existing.has(text.trim())?<span className="text-xs text-muted-foreground shrink-0">今日に登録済み</span>:
     <Button size="sm" variant="outline" className="shrink-0 text-brand" aria-label={text+"を今日に持ち越す"}
      disabled={carry.isPending||target.isPending||(target.isError&&!missing)}
      loading={carry.isPending&&carry.variables===text.trim()} onClick={()=>carry.mutate(text.trim())}>今日に持ち越す</Button>}
   </div>)}
  </div>}
  {target.isError&&!missing&&<ErrorState error={target.error} onRetry={()=>target.refetch()}/>}
  {carry.isError&&<p role="alert" className="text-sm text-destructive">持ち越せませんでした。今日の予定を確認してから再度お試しください。</p>}
  {completed.length>0&&<div className="text-sm text-muted-foreground">
   <p className="pb-1">完了（{completed.length}）</p>
   {completed.map(t=><p key={t.index} className="line-through py-1 [overflow-wrap:anywhere]">{t.text}</p>)}
  </div>}
  {rows.rest&&<MarkdownView content={rows.rest}/>}
 </div>;
}

function TodayIntentions({date,label,onEditing,onBusy}:{date:string;label:string;onEditing:(v:boolean)=>void;onBusy:(v:boolean)=>void}) {
 const path=dailyPath(date);const client=useQueryClient();
 const file=useDailyFile(path);
 const missing=file.error instanceof ApiError&&file.error.status===404;const storageKey=`kensan:intentions:${date}`;
 const [recoverable,setRecoverable]=useState(()=>{try{return !!sessionStorage.getItem(storageKey);}catch{return false;}});
 const [editing,setEditing]=useState(false);const [draft,setDraft]=useState("");const [base,setBase]=useState<{content:string;mtime:string}|null>(null);
 const save=useMutation({mutationFn:async()=>{if(!base)throw new Error("読み込み後に編集してください。");const content=writeIntentions(base.content,draft);if(base.mtime)await api.putFile(path,content,base.mtime);else await api.createFile(path,content);},
  onSuccess:async()=>{await Promise.all([client.invalidateQueries({queryKey:["file",path]}),client.invalidateQueries({queryKey:["dailyList"]})]);try{sessionStorage.removeItem(storageKey);}catch{/* Optional cache. */}setRecoverable(false);setEditing(false);onEditing(false);},onSettled:()=>onBusy(false)});
 function edit(){const content=file.data?.content??dailySkeleton(date);let text=readIntentions(content);let mtime=file.data?.doc.mtime??"";
  try{const saved=JSON.parse(sessionStorage.getItem(storageKey)??"null");if(saved&&typeof saved.text==="string"&&typeof saved.mtime==="string"){text=saved.text;mtime=saved.mtime;}}catch{/* Ignore invalid cache. */}
  setBase({content,mtime});setDraft(text);save.reset();setEditing(true);onEditing(true);
 }
 const intentions=readIntentions(file.data?.content??"");
 const newTaskInput=useRef<HTMLInputElement>(null);
 const addKey=storageKey+":new";
 const [adding,setAdding]=useState(()=>{try{return sessionStorage.getItem(addKey)??"";}catch{return "";}});
 useEffect(()=>{if(adding)onEditing(true);},[onEditing]);
 function changeNew(value:string){
  setAdding(value);
  try{if(value)sessionStorage.setItem(addKey,value);else sessionStorage.removeItem(addKey);}catch{/* Optional cache. */}
  onEditing(!!value);
 }
 const rows=intentionRows(intentions);
 const toast=useToast();
 const done=rows.tasks.filter(t=>t.done).length;
 const update=useMutation({
  mutationFn:async({text}:{text:string;added:boolean})=>{
   const content=writeIntentions(file.data?.content??dailySkeleton(date),text);
   if(file.data) await api.putFile(path,content,file.data.doc.mtime);
   else if(missing) await api.createFile(path,content);
   else throw new Error("日記を読み込めませんでした");
  },
  onMutate:()=>onBusy(true),
  onSuccess:async(_, {added})=>{
   await Promise.all([client.invalidateQueries({queryKey:["file",path]}),client.invalidateQueries({queryKey:["dailyList"]})]);
   if(added)changeNew("");
  },
  onError:()=>{void file.refetch();},
  onSettled:()=>onBusy(false),
 });
 function remove(index:number,text:string){
  const {remaining,restore}=rows.remove(index);
  async function undo(){
   try{
    const latest=await api.file(path);
    const content=writeIntentions(latest.content,restore(readIntentions(latest.content)));
    await api.putFile(path,content,latest.doc.mtime);
    await Promise.all([client.invalidateQueries({queryKey:["file",path]}),client.invalidateQueries({queryKey:["dailyList"]})]);
   }catch{
    toast({title:"予定を戻せませんでした",desc:date+" の予定を確認してください。",action:{label:"再試行",onClick:undo}});
   }
  }
  update.mutate({text:remaining,added:false},{onSuccess:()=>toast({
   title:"予定を削除しました",desc:text.length>32?text.slice(0,32)+"…":text,durationMs:8000,
   action:{label:"元に戻す",onClick:undo},
  })});
 }
 // Keep the input mounted while the newly created daily file is fetched.
 const loading=file.isPending&&!update.isPending;
 return editing?<form className="ds-stack" onSubmit={e=>{e.preventDefault();if(!save.isPending){onBusy(true);save.mutate();}}}>
  <label htmlFor={`intentions-${date}`} className="text-sm">{label}（ダッシュボードに表示）</label>
  <textarea id={`intentions-${date}`} value={draft} rows={4} autoFocus disabled={save.isPending} placeholder="例：午前は記事を書く。午後は散歩に出る。" className="w-full rounded-md border border-border bg-card p-3 text-base focus-visible:ring-2 focus-visible:ring-ring"
   onChange={e=>{const text=e.target.value;setDraft(text);try{sessionStorage.setItem(storageKey,JSON.stringify({text,mtime:base?.mtime??""}));setRecoverable(true);}catch{/* Optional cache. */}}}/>
  <div className="flex flex-wrap gap-2"><Button type="submit" variant="primary" className="min-h-11" loading={save.isPending}>保存する</Button><Button type="button" variant="ghost" className="min-h-11" disabled={save.isPending} onClick={()=>{try{sessionStorage.removeItem(storageKey);}catch{/* Optional cache. */}setRecoverable(false);setEditing(false);onEditing(false);}}>キャンセル</Button></div>
  {save.isError&&<div className="ds-stack"><p role="alert" className="text-sm text-destructive">保存できませんでした。入力は残っています。最新の内容を取り込んでから、保存をやり直せます。</p><Button type="button" variant="outline" className="min-h-11" onClick={async()=>{const latest=await file.refetch();if(latest.isError||!latest.data)return;const mtime=latest.data.doc.mtime;setBase({content:latest.data.content,mtime});try{sessionStorage.setItem(storageKey,JSON.stringify({text:draft,mtime}));}catch{/* Optional cache. */}save.reset();}}>入力を残して最新の内容を取り込む</Button></div>}
 </form>:loading?<Skeleton className="h-20 w-full"/>:file.isError&&!missing?<ErrorState error={file.error} onRetry={()=>file.refetch()}/>:<>
  <div aria-label={label+"の本文"} className="ds-stack min-w-0">
   {rows.tasks.length>0&&<div><div className="flex justify-between text-sm text-muted-foreground"><span className="font-mono tnum">{done} / {rows.tasks.length} 完了</span><span>残り {rows.tasks.length-done} 件</span></div>
    <div role="progressbar" aria-label="予定の進捗" aria-valuemin={0} aria-valuemax={rows.tasks.length} aria-valuenow={done} className="w-full mt-2 h-2 rounded-full bg-muted overflow-hidden">
     <div className="bg-brand h-full" style={{width:100*done/rows.tasks.length+"%"}}/>
    </div></div>}
   {rows.rest&&<MarkdownView content={rows.rest}/>}
   {[false,true].map(complete=>{
    const group=rows.tasks.filter(t=>t.done===complete);
    return group.length>0&&<div key={String(complete)} className="divide-y divide-border">
      {complete&&<p className="text-xs text-muted-foreground pb-1">完了（{done}）</p>}
      {group.map(t=><div key={t.index} className="flex items-center gap-1">
       <label className="flex flex-1 min-w-0 gap-3 min-h-11 py-2 items-center cursor-pointer">
       <input type="checkbox" checked={t.done} disabled={update.isPending||recoverable} className="size-5 shrink-0 accent-brand" onChange={()=>update.mutate({text:rows.toggle(t.index),added:false})}/>
       <span className={"text-sm min-w-0 [overflow-wrap:anywhere] "+(complete?"line-through text-muted-foreground":"")}>{t.text}</span>
       </label>
       <Button type="button" iconOnly variant="ghost" className="shrink-0 min-h-11 text-muted-foreground hover:text-destructive"
        aria-label={t.text+"を削除"} disabled={update.isPending||recoverable} onClick={()=>remove(t.index,t.text)}>
        <Trash2 size={16} aria-hidden="true"/>
       </Button>
      </div>)}</div>;
   })}
   {!intentions&&<p className="text-sm text-muted-foreground">{label}は、まだ書いていません。</p>}
  </div>
   {!recoverable&&<form className="flex gap-2" onSubmit={e=>{
    e.preventDefault();
    if(!adding.trim()||update.isPending)return;
    newTaskInput.current?.focus();
    update.mutate({text:[intentions,"- [ ] "+adding.trim()].filter(Boolean).join("\n"),added:true});
   }}>
    <input ref={newTaskInput} aria-label="新しい予定" placeholder="やりたいことを追加" className="min-w-0 flex-1 ds-control border border-border bg-background rounded-md px-3" readOnly={update.isPending} value={adding}
      onChange={e=>{changeNew(e.target.value);}}/>
    <Button type="submit" variant="outline" disabled={update.isPending||!adding.trim()}>＋ 追加</Button>
   </form>}
   {update.isError&&<p role="alert" className="text-sm text-destructive">保存できませんでした。最新の予定を確認して再度お試しください。</p>}
  {recoverable&&<p className="text-xs text-muted-foreground">未保存の入力があります。編集を開くと続きから書けます。</p>}
  <div><Button variant="outline" className="min-h-11" disabled={update.isPending||!!adding} onClick={edit}>{intentions?`${label}を編集`:`${label}を書く`}</Button></div>
 </>;
}
