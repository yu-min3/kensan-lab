import { useEffect, useRef, useState } from "react";
import { api, ApiError, dailyPath } from "../lib/api";

const key = "kensan:mobile-diary";
const jst = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export const stamp = (at?: string) => jst.format(at ? new Date(at) : new Date());

type Draft = { text: string; recordedAt?: string; pending?: boolean };
type Notice = { message: string; login?: boolean; success?: boolean };
const empty = { text: "" };

function restore(): Draft {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (typeof saved?.text === "string" && Number.isFinite(Date.parse(saved.recordedAt))) return saved;
  } catch { /* Storage may be disabled. */ }
  return empty;
}

function failure(error: unknown): Notice {
  if (!(error instanceof ApiError)) return { message: "通信できません。接続を確認してください。" };
  if ([401, 403].includes(error.status)) return { message: "保存にはログインが必要です。", login: true };
  return { message: error.status >= 500 ? "サーバーエラーです。時間をおいて再試行してください。" : "保存できません。入力を確認してください。" };
}

export function useMobileDiary() {
  const [draft, setDraft] = useState<Draft>(restore);
  const latest = useRef(draft);
  const [busy, setBusy] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [notice, setNotice] = useState<Notice>({ message: "" });
  const [now, setNow] = useState(() => stamp());
  const saving = useRef(false);
  const active = useRef<AbortController>();

  function change(next: Draft) {
    latest.current = next;
    setDraft(next);
    try {
      if (next.recordedAt) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
      setStorageError(false);
    } catch { setStorageError(true); }
  }

  function edit(text: string) {
    if (notice.success) setNotice({ message: "" });
    change({ text, recordedAt: text.trim() ? latest.current.recordedAt ?? new Date().toISOString() : undefined });
  }

  // 再表示時の送信対象は、保存ボタンを押してから編集されていない下書きだけ。
  async function resume() {
    setNow(stamp());
    if (saving.current) return;
    active.current?.abort();
    if (!navigator.onLine) {
      setNotice({ message: "オフラインです。接続が戻ると再確認します。" });
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    const options: RequestInit = { redirect: "manual", cache: "no-store", signal: controller.signal };
    const { pending, recordedAt, text } = latest.current;
    try {
      if (pending && recordedAt) {
        saving.current = true;
        setBusy(true);
        const date = stamp(recordedAt).slice(0, 10);
        const result = await api.dailyLine(date, text, recordedAt, options);
        if (result.path !== dailyPath(date)) throw new Error("Unexpected diary path");
        change(empty);
        setNotice({ message: stamp(recordedAt).slice(11) + " の日記を保存しました", success: true });
      } else {
        await api.dailyList(1, options);
        if (active.current === controller) setNotice({ message: "" });
      }
    } catch (error) {
      if (active.current === controller) setNotice(failure(error));
    } finally {
      clearTimeout(timer);
      if (active.current === controller) {
        saving.current = false;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    const refresh = () => { if (!document.hidden) void resume(); };
    const timer = setInterval(() => setNow(stamp()), 30000);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    document.addEventListener("visibilitychange", refresh);
    // StrictMode の試行マウントでは未送信の記録を POST しない。
    const initial = setTimeout(refresh, 0);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
      document.removeEventListener("visibilitychange", refresh);
      active.current?.abort();
      active.current = undefined;
      saving.current = false;
    };
  }, []);

  function save(choice: string) {
    if (saving.current || !draft.text.trim()) return;
    if (!choice && !draft.pending && stamp(draft.recordedAt).slice(0, 10) !== stamp().slice(0, 10)) {
      setNow(stamp());
      return;
    }
    const recordedAt = choice === "today" ? new Date().toISOString() : draft.recordedAt;
    change({ text: draft.text, recordedAt, pending: true });
    void resume();
  }

  const time = draft.recordedAt ? stamp(draft.recordedAt) : now;
  const rollover = !draft.pending && time.slice(0, 10) !== now.slice(0, 10);
  return { draft, edit, save, busy, notice, storageError, time, rollover };
}
