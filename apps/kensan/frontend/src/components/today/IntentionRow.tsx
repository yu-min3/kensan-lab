import { useEffect, useId, useState } from "react";
import { ChevronDown, Plus, Trash2, X } from "lucide-react";
import { Button } from "../ui/button";
import type { Intention } from "../../lib/dailyIntentions";

type Step = { text: string; done: boolean };
type Props = {
  task: Intention;
  disabled: boolean;
  /** Unsaved input is kept here until it is saved. Omitted when plans cannot be told apart. */
  draftKey?: string;
  onDraft: (delta: 1 | -1) => void;
  onToggle: () => void;
  onRemove: () => void;
  onToggleStep: (index: number) => void;
  /** Resolves only after the file is saved, so inputs are cleared on success alone. */
  onEdit: (memo: string, steps: Step[]) => Promise<unknown>;
};

type Draft = { memo: string | null; base: string; step: string };
function readDraft(key?: string): Draft {
  try {
    const value = key ? JSON.parse(sessionStorage.getItem(key) ?? "null") : null;
    return { base: typeof value?.base === "string" ? value.base : "", memo: typeof value?.memo === "string" ? value.memo : null, step: typeof value?.step === "string" ? value.step : "" };
  } catch { return { memo: null, base: "", step: "" }; }
}

/** One plan: what to do next and the note to pick it up again. Details stay folded. */
export function IntentionRow({ task, disabled, draftKey, onDraft, onToggle, onRemove, onToggleStep, onEdit }: Props) {
  const id = useId();
  const [restored] = useState(() => readDraft(draftKey));
  const [memo, setMemo] = useState<string | null>(restored.memo);
  // The note the draft started from. A different saved note means someone else changed it.
  const [base, setBase] = useState(restored.base);
  const [step, setStep] = useState(restored.step);
  const [open, setOpen] = useState(restored.memo !== null || !!restored.step);
  const drafting = (memo !== null && memo !== task.memo) || !!step;
  const conflict = memo !== null && memo !== task.memo && base !== task.memo;
  useEffect(() => {
    if (!draftKey) return;
    try {
      if (drafting) sessionStorage.setItem(draftKey, JSON.stringify({ memo, base, step }));
      else sessionStorage.removeItem(draftKey);
    } catch { /* Optional cache. */ }
  }, [drafting, draftKey, memo, base, step]);
  useEffect(() => {
    if (!drafting) return;
    onDraft(1);
    return () => onDraft(-1);
  }, [drafting, onDraft]);
  const next = task.steps.find(s => !s.done);
  const save = (note: string, steps: Step[], after: () => void) => {
    onEdit(note, steps).then(after, () => { /* The parent shows the error; keep the input. */ });
  };
  return <div className="plan-actions py-1" data-plan-editing={open || drafting || undefined}>
    <div className="flex items-center gap-1">
      <label className="flex flex-1 min-w-0 gap-3 min-h-11 py-2 items-center cursor-pointer">
        <input type="checkbox" checked={task.done} disabled={disabled} className="size-5 shrink-0 accent-brand" onChange={onToggle} />
        <span className={"text-sm min-w-0 [overflow-wrap:anywhere] " + (task.done ? "line-through text-muted-foreground" : "")}>{task.label}</span>
      </label>
      <Button type="button" iconOnly variant="ghost" className="shrink-0 size-11 text-muted-foreground" aria-expanded={open} aria-controls={id}
        aria-label={`${task.label}の手順と引き継ぎ`} title="手順と引き継ぎ" onClick={() => setOpen(!open)}>
        <ChevronDown size={16} aria-hidden="true" className={open ? "rotate-180" : ""} />
      </Button>
      <Button type="button" iconOnly variant="ghost" className="remove-plan shrink-0 min-h-11 text-muted-foreground hover:text-destructive"
        aria-label={task.label + "を削除"} disabled={disabled} onClick={onRemove}>
        <Trash2 size={16} aria-hidden="true" />
      </Button>
    </div>
    {!open && !task.done && (next || task.memo) && <dl className="pl-8 pb-2 -mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
      {next && <><dt className="font-semibold text-brand">次</dt><dd className="[overflow-wrap:anywhere]">{next.text}</dd></>}
      {task.memo && <><dt className="font-semibold">引き継ぎ</dt><dd className="[overflow-wrap:anywhere]">{task.memo}</dd></>}
    </dl>}
    {open && <div id={id} className="pl-8 pb-3 flex flex-col gap-3">
      <div>
        <p className="text-xs font-semibold text-muted-foreground">手順</p>
        {task.steps.map((s, i) => <div key={s.index} className="flex items-center gap-1">
          <label className="flex flex-1 min-w-0 gap-2 min-h-11 items-center cursor-pointer">
            <input type="checkbox" checked={s.done} disabled={disabled} className="size-4 shrink-0 accent-brand" onChange={() => onToggleStep(s.index)} />
            <span className={"text-sm min-w-0 [overflow-wrap:anywhere] " + (s.done ? "line-through text-muted-foreground" : "")}>{s.text}</span>
          </label>
          <Button type="button" iconOnly variant="ghost" className="shrink-0 size-11 text-muted-foreground" disabled={disabled}
            aria-label={`手順「${s.text}」を外す`} onClick={() => save(task.memo, task.steps.filter((_, n) => n !== i), () => {})}>
            <X size={14} aria-hidden="true" />
          </Button>
        </div>)}
        <form className="flex items-center rounded-md border border-border focus-within:border-brand" onSubmit={e => {
          e.preventDefault();
          if (step.trim() && !disabled) save(task.memo, [...task.steps, { text: step.trim(), done: false }], () => setStep(""));
        }}>
          <input aria-label={`${task.label}に手順を追加`} placeholder="手順を追加" value={step} readOnly={disabled} onChange={e => setStep(e.target.value)}
            className="min-w-0 flex-1 bg-transparent px-3 text-base sm:text-sm outline-none min-h-11" />
          <Button type="submit" iconOnly variant="ghost" className="size-11 shrink-0 text-brand" aria-label="手順を足す" disabled={disabled || !step.trim()}>
            <Plus size={16} aria-hidden="true" />
          </Button>
        </form>
      </div>
      <form className="flex flex-col gap-2" onSubmit={e => {
        e.preventDefault();
        if (memo !== null && !disabled) save(memo, task.steps, () => setMemo(null));
      }}>
        <label className="text-xs font-semibold text-muted-foreground" htmlFor={id + "-memo"}>引き継ぎ</label>
        <textarea id={id + "-memo"} rows={2} value={memo ?? task.memo} placeholder="次に開いたときの自分へ" readOnly={disabled} onChange={e => { if (memo === null) setBase(task.memo); setMemo(e.target.value); }}
          className="w-full rounded-md border border-border bg-card p-3 text-base sm:text-sm focus-visible:ring-2 focus-visible:ring-ring" />
        {conflict && <p role="alert" className="text-xs text-warning [overflow-wrap:anywhere]">入力中に引き継ぎが変わりました。最新：{task.memo || "（空）"}</p>}
        {memo !== null && memo !== task.memo && <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="outline" className="min-h-11" disabled={disabled}>{conflict ? "この入力で置き換える" : "引き継ぎを保存"}</Button>
          <Button type="button" variant="ghost" className="min-h-11" disabled={disabled} onClick={() => setMemo(null)}>{conflict ? "最新を使う" : "取り消す"}</Button>
        </div>}
      </form>
    </div>}
  </div>;
}
