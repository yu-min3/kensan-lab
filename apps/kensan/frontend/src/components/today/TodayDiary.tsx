import { Wishes } from "./Wishes";
import {byDue, keyOf, scheduled} from "../../lib/planner";
import {usePlanner, Work, Ridge, type Planner} from "./Planner";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import { useToast } from "../ui/toast";
import { api, ApiError, dailyPath, dailySkeleton, todayISO } from "../../lib/api";
import { carryBlock, intentionRows, readIntentions, samePlan, writeIntentions, type Intention } from "../../lib/dailyIntentions";
import { shiftDailyDate } from "../../lib/quickDiary";
import { Card } from "../ui/card";
import { Button } from "../ui/button";
import { ErrorState, Skeleton } from "../ui/states";
import { MarkdownView } from "../MarkdownView";
import { IntentionRow } from "./IntentionRow";
import { QuickDiary } from "./QuickDiary";

const dayFormat=new Intl.DateTimeFormat("ja-JP",{month:"long",day:"numeric",weekday:"short",timeZone:"Asia/Tokyo"});
type Tab="yesterday"|"today"|"tomorrow";
const tabs: {id:Tab;label:string;name:string}[]=[{id:"yesterday",label:"昨日",name:"昨日やりたかったこと"},{id:"today",label:"今日",name:"今日やりたいこと"},{id:"tomorrow",label:"明日",name:"明日やりたいことを書く"}];
export function TodayDiary({className,dashboard}:{className?:string;dashboard?:boolean}={}) {
 const [today,setToday]=useState(todayISO);const [tab,setTab]=useState<Tab>("today");
 const [editing,setEditing]=useState(false);const [busy,setBusy]=useState(false);const [frozen,setFrozen]=useState(today);
 const id=useId();
 const [diaryEditing,setDiaryEditing]=useState(false);const [diaryFrozen,setDiaryFrozen]=useState(today);
 const [seed,setSeed]=useState("");
 const addSeed=useCallback((text:string)=>setSeed(s=>[s,text].filter(Boolean).join(" ")),[]);
 const diaryDate=diaryEditing?diaryFrozen:today;
 const onDiaryEditing=useCallback((value:boolean)=>{if(value)setDiaryFrozen(diaryDate);setDiaryEditing(value);},[diaryDate]);
 useEffect(()=>{const update=()=>setToday(todayISO());const timer=window.setInterval(update,30_000);window.addEventListener("focus",update);return()=>{window.clearInterval(timer);window.removeEventListener("focus",update);};},[]);
 const planner=usePlanner(today,!!dashboard,addSeed);
 const [picked,setPicked]=useState("");
 const [calendarCount,setCalendarCount]=useState(0);
 const onCalendar=useCallback((delta:1|-1)=>setCalendarCount(n=>n+delta),[]);
 const navigatingDisabled=busy||calendarCount>0;
 const requested=picked||(tab==="yesterday"?shiftDailyDate(today,-1):tab==="tomorrow"?shiftDailyDate(today,1):today);
 const date=editing?frozen:requested;
 const onEditing=useCallback((value:boolean)=>{if(value)setFrozen(date);setEditing(value);},[date]);
 const label=tab==="yesterday"?"昨日やりたかったこと":date===today?"今日やりたいこと":date===shiftDailyDate(today,1)?"明日やりたいこと":`${date} やりたいこと`;
 function select(next:Tab){if(navigatingDisabled||(!picked&&next===tab&&date===requested))return;setPicked("");setEditing(false);setTab(next);}
 function choose(d:string){
  if(navigatingDisabled||editing)return;
  const next=d===today?"today":d===shiftDailyDate(today,1)?"tomorrow":d===shiftDailyDate(today,-1)?"yesterday":null;
  setPicked(next?"":d);setTab(next||"today");
 }
 const assigned=planner.tasks.filter(t=>scheduled(t,today)===date).sort(byDue);
 return <>
 <Card className={`relative min-w-0 flex flex-col ${className??""}`}>
  <header className="border-b border-border">
   <div className="week-sky rounded-t-lg">
    <div className="px-4 pt-3 flex gap-2 items-center flex-wrap">
     <h3 className="h-serif text-lg sm:text-xl font-semibold">{label}</h3>
     {!picked&&<time dateTime={date} className="hidden sm:block text-sm text-[var(--ridge-label)]">{dayFormat.format(new Date(date+"T00:00:00+09:00"))}</time>}
   <div role="tablist" aria-label="記入する内容" className="flex items-center gap-1 ml-auto">
    {tabs.map((item,i)=><button key={item.id} id={`${id}-${item.id}`} role="tab" type="button" aria-label={item.name} aria-selected={!picked&&tab===item.id} aria-controls={`${id}-panel`} tabIndex={tab===item.id?0:-1} disabled={navigatingDisabled}
     onClick={()=>select(item.id)} onKeyDown={e=>{let next:number;if(e.key==="ArrowRight")next=(i+1)%tabs.length;else if(e.key==="ArrowLeft")next=(i+tabs.length-1)%tabs.length;else if(e.key==="Home")next=0;else if(e.key==="End")next=tabs.length-1;else return;e.preventDefault();select(tabs[next].id);(e.currentTarget.parentElement!.querySelectorAll('button[role="tab"]')[next] as HTMLButtonElement).focus();}}
     className={`min-h-9 px-2 text-xs rounded-md whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${!picked&&tab===item.id?"bg-[var(--ridge-ahead)] text-[var(--ridge-sun)] font-semibold":"text-[var(--ridge-label)]"}`}>{item.label}</button>)}
   </div>
    </div>
    {dashboard&&<Ridge p={planner} date={date} choose={choose} busy={navigatingDisabled||editing}/>}
   </div>
  </header>
  <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${tab}`} className="relative flex flex-col gap-2 px-4 sm:px-5 pt-2 pb-5 flex-1">
   {editing&&date!==requested&&<p className="text-xs text-warning" role="status">日付が変わりました。入力中の {date} に保存します。</p>}
   {dashboard&&tab==="yesterday"&&assigned.map(t=><Work key={keyOf(t)} t={t} p={planner} onDraft={onCalendar}/>)}
   {tab==="yesterday"?<YesterdayIntentions key={date} date={date} today={today} onBusy={setBusy}/>:
    <TodayIntentions onCalendar={onCalendar} planner={planner} key={date} date={date} label={label} onEditing={onEditing} onBusy={setBusy} onNote={date===today?addSeed:undefined}/>}
  </div>
 </Card>
 <div id="journal" className="ds-stack min-w-0 scroll-mt-16">
 <Card className="px-4 sm:px-5 pt-3 pb-4">
  {diaryEditing&&diaryDate!==today&&<p className="text-xs text-warning" role="status">日付が変わりました。一行日記は入力を始めた {diaryDate} に保存します。</p>}
  {dashboard&&date!==today&&<p className="text-xs text-muted-foreground">一行日記の保存先は {diaryDate} です</p>}
  <QuickDiary key={diaryDate} date={diaryDate} onEditing={onDiaryEditing} seed={seed} onSeeded={()=>setSeed("")}/>
 </Card>
 {dashboard&&<Wishes p={planner} choose={choose}/>}
 </div>
 </>;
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
 const todayTasks=intentionRows(intentions).tasks;
 const registered=(task:Intention)=>todayTasks.some(t=>samePlan(t,task));
 const carry=useMutation({
  mutationFn:async(task:Intention)=>{
   if(todayISO()!==today||content===undefined||registered(task))throw new Error("予定を再確認してください");
   const updated=writeIntentions(content,[intentions,carryBlock(task)].filter(Boolean).join("\n"));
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
   {pending.map(task=><div key={task.index} className="flex items-center justify-between gap-3 py-2 min-h-11">
    <span className="text-sm min-w-0 [overflow-wrap:anywhere]">{task.label}</span>
    {registered(task)?<span className="text-xs text-muted-foreground shrink-0">今日に登録済み</span>:
     <Button size="sm" variant="outline" className="shrink-0 text-brand" aria-label={task.label+"を今日に持ち越す"}
      disabled={carry.isPending||target.isPending||(target.isError&&!missing)}
      loading={carry.isPending&&carry.variables?.index===task.index} onClick={()=>carry.mutate(task)}>今日に持ち越す</Button>}
   </div>)}
  </div>}
  {target.isError&&!missing&&<ErrorState error={target.error} onRetry={()=>target.refetch()}/>}
  {carry.isError&&<p role="alert" className="text-sm text-destructive">持ち越せませんでした。今日の予定を確認してから再度お試しください。</p>}
  {completed.length>0&&<div className="text-sm text-muted-foreground">
   <p className="pb-1">完了（{completed.length}）</p>
   {completed.map(t=><p key={t.index} className="line-through py-1 [overflow-wrap:anywhere]">{t.label}</p>)}
  </div>}
  {rows.rest&&<MarkdownView content={rows.rest}/>}
 </div>;
}

function TodayIntentions({onCalendar,planner,date,label,onEditing,onBusy,onNote}:{onCalendar:(delta:1|-1)=>void;planner:Planner;date:string;label:string;onEditing:(v:boolean)=>void;onBusy:(v:boolean)=>void;onNote?:(text:string)=>void}) {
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
 // 手順や引き継ぎの書きかけがある行の数。残っている間は日付を固定する。
 const [drafts,setDrafts]=useState(0);
 const onDraft=useCallback((delta:1|-1)=>setDrafts(n=>n+delta),[]);
 const trackCalendar=useCallback((delta:1|-1)=>{onDraft(delta);onCalendar(delta);},[onDraft,onCalendar]);
 const writing=editing||!!adding||drafts>0;
 useEffect(()=>{onEditing(writing);},[writing,onEditing]);
 function changeNew(value:string){
  setAdding(value);
  try{if(value)sessionStorage.setItem(addKey,value);else sessionStorage.removeItem(addKey);}catch{/* Optional cache. */}
 }
 const rows=intentionRows(intentions);
 // 開いた欄や書きかけを別の予定へ移さない。区別できない同名の予定は、行が動いたら
 // 欄を閉じ直し、書きかけも復元しない。
 const rowKey=(key:string)=>storageKey+":row:"+key;
 // 同名の予定が増えたら、名前だけを頼りにした書きかけは誰のものか分からないので捨てる。
 const repeated=[...new Set(rows.tasks.map(t=>t.label).filter((label,i,all)=>all.indexOf(label)!==i))].join("\n");
 useEffect(()=>{try{for(const label of repeated.split("\n").filter(Boolean))sessionStorage.removeItem(rowKey("name:"+label));}catch{/* Optional cache. */}},[repeated,storageKey]);
 const identity=(task:Intention)=>{
  if(task.id&&rows.tasks.filter(t=>t.id===task.id).length===1)return {key:"id:"+task.id,stable:true};
  const same=rows.tasks.filter(t=>t.label===task.label);
  return same.length===1?{key:"name:"+task.label,stable:true}:{key:`name:${task.label}:${same.map(t=>t.index)}:${task.index}`,stable:false};
 };
 const toast=useToast();
 const assigned=planner.tasks.filter(t=>scheduled(t,planner.today)===date).sort(byDue);
 const [expanded,setExpanded]=useState(false);
 const total=assigned.length+rows.tasks.length;
 const showAll=expanded||total<=5;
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
   if(added){changeNew("");if(total>=5)setExpanded(true);}
  },
  onError:()=>{void file.refetch();},
  onSettled:()=>onBusy(false),
 });
 function remove(index:number,text:string,draftKey?:string){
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
  update.mutate({text:remaining,added:false},{onSuccess:()=>{
  // 後から作る同名の予定に、消した予定の書きかけを出さない。
  try{if(draftKey)sessionStorage.removeItem(draftKey);}catch{/* Optional cache. */}
  toast({
   title:"予定を削除しました",desc:text.length>32?text.slice(0,32)+"…":text,durationMs:8000,
   action:{label:"元に戻す",onClick:undo},
  });}});
 }
 async function split(raw:string){
  try{
   const latest=await api.file(path);
   const current=intentionRows(readIntentions(latest.content));
   // 完了した時点の行と一致する予定が一つに決まらなければ、書き換えない。
   const found=current.tasks.filter(t=>t.raw===raw);
   if(found.length!==1)throw new Error("対象の予定を確認できません");
   await api.putFile(path,writeIntentions(latest.content,current.split(found[0].index)),latest.doc.mtime);
   await client.invalidateQueries({queryKey:["file",path]});
  }catch{
   toast({title:"別の予定にできませんでした",desc:date+" の予定を確認してください。",action:{label:"再試行",onClick:()=>void split(raw)}});
  }
 }
 // チェックだけで終わる。日記に残すか、残った手順をどうするかは任意で選ぶ。
 function toggle(task:Intention){
  const text=rows.toggle(task.index);
  const raw=intentionRows(text).tasks.find(t=>t.index===task.index)?.raw??"";
  update.mutate({text,added:false},{onSuccess:()=>{
   if(task.done)return;
   const open=task.steps.filter(s=>!s.done).length;
   const actions=[
    ...(onNote?[{label:"日記に残す",onClick:()=>onNote(task.label+"：")}]:[]),
    ...(open?[{label:"別の予定にする",onClick:()=>void split(raw)}]:[]),
   ];
   if(actions.length)toast({title:"完了しました",desc:open?`手順が${open}つ残っています`:undefined,durationMs:9000,actions});
  }});
 }
 // Keep the input mounted while the newly created daily file is fetched.
 const loading=file.isPending&&!update.isPending;
 return editing?<form className="ds-stack" onSubmit={e=>{e.preventDefault();if(!save.isPending){onBusy(true);save.mutate();}}}>
  <label htmlFor={`intentions-${date}`} className="text-sm">{label}（ダッシュボードに表示）</label>
  {assigned.length>0&&<p className="text-xs text-muted-foreground">ここでは日記に書いた予定を編集できます。プロジェクトの予定は一覧のカレンダーから変更できます。</p>}
  <textarea id={`intentions-${date}`} value={draft} rows={4} autoFocus disabled={save.isPending} placeholder="例：午前は記事を書く。午後は散歩に出る。" className="w-full rounded-md border border-border bg-card p-3 text-base focus-visible:ring-2 focus-visible:ring-ring"
   onChange={e=>{const text=e.target.value;setDraft(text);try{sessionStorage.setItem(storageKey,JSON.stringify({text,mtime:base?.mtime??""}));setRecoverable(true);}catch{/* Optional cache. */}}}/>
  <div className="flex flex-wrap gap-2"><Button type="submit" variant="primary" className="min-h-11" loading={save.isPending}>保存する</Button><Button type="button" variant="ghost" className="min-h-11" disabled={save.isPending} onClick={()=>{try{sessionStorage.removeItem(storageKey);}catch{/* Optional cache. */}setRecoverable(false);setEditing(false);onEditing(false);}}>キャンセル</Button></div>
  {save.isError&&<div className="ds-stack"><p role="alert" className="text-sm text-destructive">保存できませんでした。入力は残っています。最新の内容を取り込んでから、保存をやり直せます。</p><Button type="button" variant="outline" className="min-h-11" onClick={async()=>{const latest=await file.refetch();if(latest.isError||!latest.data)return;const mtime=latest.data.doc.mtime;setBase({content:latest.data.content,mtime});try{sessionStorage.setItem(storageKey,JSON.stringify({text:draft,mtime}));}catch{/* Optional cache. */}save.reset();}}>入力を残して最新の内容を取り込む</Button></div>}
 </form>:loading?<Skeleton className="h-20 w-full"/>:file.isError&&!missing?<ErrorState error={file.error} onRetry={()=>file.refetch()}/>:<>
  <div className="flex items-center gap-3">
   <span className="text-sm font-semibold">やること</span>
   <a href="#journal" className="ml-auto text-brand text-xs lg:hidden">日記へ ↓</a>
   <Button type="button" variant="ghost" size="sm" className="lg:ml-auto text-muted-foreground"
   aria-label={intentions?`${label}を編集`:`${label}を書く`} title="日記に書いた予定をまとめて編集"
   disabled={update.isPending||!!adding||drafts>0} onClick={edit}><Pencil size={14} aria-hidden="true"/>編集</Button>
  </div>
  {rows.rest&&<div aria-label={!rows.tasks.length?label+"の本文":undefined}><MarkdownView content={rows.rest}/></div>}
  {(rows.tasks.length>0||assigned.length>0)&&
    <div aria-label={rows.tasks.length?label+"の本文":"予定一覧"} className={"plans divide-y divide-border "+(showAll?"":"compact-plans")}>
    {[
     ...rows.tasks.map(t=>{
       const {key,stable}=identity(t);
       return {done:t.done,priority:1,node:<IntentionRow key={"daily:"+key} task={t} draftKey={stable?rowKey(key):undefined} onDraft={onDraft} disabled={update.isPending||recoverable} onToggle={()=>toggle(t)} onRemove={()=>remove(t.index,t.label,rowKey(key))}
         onToggleStep={index=>update.mutate({text:rows.toggle(index),added:false})}
         onEdit={(memo,steps)=>update.mutateAsync({text:rows.edit(t.index,memo,steps),added:false})}/>};
     }),
     ...assigned.map(t=>({done:t.state==="done",priority:t.day?0:2,node:<Work key={keyOf(t)} t={t} p={planner} onDraft={trackCalendar}/>}))
    ].sort((a,b)=>Number(a.done)-Number(b.done)||a.priority-b.priority).map(item=>item.node)}
    </div>}
  {total>5&&<Button variant="ghost" size="sm" className="self-center text-brand mt-auto" aria-expanded={showAll} disabled={expanded&&drafts>0} onClick={()=>setExpanded(!expanded)}>{showAll?"折りたたむ":`すべての予定を見る（${total}件）`}</Button>}
  {!intentions&&!assigned.length&&!planner.loading&&<p className="text-sm text-muted-foreground">この日の予定はまだありません。</p>}
   {!recoverable&&<form className="flex items-center rounded-lg border border-border focus-within:border-brand focus-within:ring-2 focus-within:ring-ring/30" onSubmit={e=>{
    e.preventDefault();
    if(!adding.trim()||update.isPending)return;
    newTaskInput.current?.focus();
    update.mutate({text:[intentions,"- [ ] "+adding.trim()].filter(Boolean).join("\n"),added:true});
   }}>
    <input ref={newTaskInput} aria-label="新しい予定" placeholder="この日に予定を追加" className="min-w-0 flex-1 bg-transparent px-3 text-base outline-none min-h-11" readOnly={update.isPending} value={adding}
      onChange={e=>{changeNew(e.target.value);}}/>
    <Button type="submit" iconOnly variant="ghost" className="size-11 shrink-0 text-brand" aria-label="＋ 追加" title="予定を追加" disabled={update.isPending||!adding.trim()}>
     <Plus size={19} aria-hidden="true"/>
    </Button>
   </form>}
   {update.isError&&<p role="alert" className="text-sm text-destructive">保存できませんでした。最新の予定を確認して再度お試しください。</p>}
  {recoverable&&<p className="text-xs text-muted-foreground">未保存の入力があります。編集を開くと続きから書けます。</p>}
 </>;
}
