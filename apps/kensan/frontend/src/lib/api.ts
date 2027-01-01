// kensan backend API クライアント。
// 契約はファイル形式（conventions.md）と apps/kensan/README.md の API 表。

export interface Meta {
  type?: string;
  title?: string;
  status?: string;
  tags?: string[];
  created?: string;
  updated?: string;
  parseError?: string;
  extra?: Record<string, unknown>;
}

export interface Doc {
  path: string;
  size: number;
  mtime: string;
  meta: Meta;
}

export interface FeedEntry {
  date: string;
  title: string;
  path: string;
}

export interface FeedContent extends FeedEntry {
  generatedAt?: string;
  content: string;
}

export interface FeedImportState {
  schemaVersion: number;
  reportDate: string;
  status: "success" | "failed";
  lastAttemptAt: string;
  lastSuccessAt?: string;
  sourceFileId?: string;
  sourceModifiedAt?: string;
  errorCode: string;
  errorMessage: string;
}

export interface LatestFeed {
  feed: FeedContent | null;
  state: FeedImportState | null;
  stateError?: string;
  stale: boolean;
}

export interface FeedAcknowledgement {
  key: string;
  title: string;
  version: string;
  acknowledgedAt: string;
  expiresAt: string;
}

export interface Task {
  day?: string;
  for?: string;
  memo?: string;
  done?: string;
  id?: string;
  text: string; // 行内タグ込みの生テキスト（state/today/archive の照合に使う）
  display: string; // タグを除いた表示用テキスト
  state: "todo" | "done" | "skipped";
  file: string;
  line: number;
  project?: string;
  section?: string;
  today: boolean; // @today
  week: boolean; // @week
  month: boolean; // @month
  due?: string; // @due(YYYY-MM-DD)
  milestone?: string; // @ms(slug)
  priority?: number; // @p(N)（小さいほど上。0/未指定は末尾）
}

// 時間軸バンド。today < week < month < later（中期以降）。ドラッグで張り替え。
export type Band = "today" | "week" | "month" | "later";

export interface Board {
  completed?: Task[];
  today: Task[] | null;
  week: Task[] | null;
  month: Task[] | null;
  later: Task[] | null; // いつか（バンドタグ無し。## タスク + ## いつかやる）
  milestones: Task[] | null;
}

export interface Focus {
  project?: string;
  title: string;
  detail: string;
}

export interface Goals {
  northStar: string;
  focus: Focus[] | null;
}

export interface TaskSaveInput {
  plannedDay?: string; // 新規作成時のみ
  file?: string; // 編集時の locator（作成時は省略）
  line?: number;
  text?: string;
  project: string; // "" = todo.md ## Now（今日やる・project 外）
  display: string;
  band: Band; // 時間軸バンド
  due: string; // "" = なし
  milestone: string; // "" = なし
}

// 状態判定は backend（projects/state.go）が唯一の実装。一覧・詳細で同じものを使う。
export interface ProjectState {
  label: string;
  tone: "success" | "warn" | "muted";
  why: string;
  sentence: string;
  lastActivity?: string;
}

export interface MetricBrief {
  direction?: string;
  label: string;
  unit: string;
  current?: number;
  target?: number;
  display: "integer" | "decimal" | "percent";
}

export interface ProjectSummary {
  name: string;
  status: string;
  deadline?: string;
  goal: string;
  milestonesDone: number;
  milestonesTotal: number;
  openTasks: number;
  state: ProjectState;
  metric?: MetricBrief;
  current?: { date?: string; text: string };
}

export interface LogEntry {
  date?: string;
  text: string;
}

export interface NoteRef {
  group?: string;
  target?: string; // app で開ける .md パス。無ければ外部テキスト
  label: string;
  desc?: string;
}

// project に紐づくリソース。docs/records/articles は自動収集、
// project/external は README の手書き、note は notes/ のタグ一致（frontend で合流）。
export interface RelatedItem {
  kind: "docs" | "records" | "articles" | "note" | "project" | "external";
  label: string;
  target?: string;
  url?: string;
  desc?: string;
}

export interface ProjectDetail {
  name: string;
  status: string;
  deadline?: string;
  repo?: string;
  overview: string;
  // ## 現在地（可変。概要とは分離。date が古い = 棚卸しされていないシグナル）
  current: { date?: string; text: string };
  state: ProjectState;
  goal: string;
  milestones: Task[] | null;
  tasks: Task[] | null;
  log: LogEntry[] | null;
  notes: NoteRef[] | null;
  related: RelatedItem[] | null;
}

export interface MetricPoint {
  at: string;
  value: number;
}

export interface ProjectMetric {
  id: string;
  label: string;
  unit: string;
  target?: number;
  direction: "increase" | "decrease" | "maintain";
  display: "integer" | "decimal" | "percent";
  current?: number;
  fields?: Record<string, unknown>;
  delta: { previous?: number; days30?: number };
  best?: { value: number; at: string };
  // target までの途中の到達点（値の昇順）。到達判定は current との比較で行う
  checkpoints?: { value: number; label: string }[];
  updatedAt?: string;
  stale: boolean;
  series: MetricPoint[];
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface Routine {
  id: string; project: string; text: string; schedule: string; unit: string;
  target: number; file: string; line: number; supported: boolean;
  doneToday: boolean; expectedToday: boolean; streak: number;
  periods: { start: string; count: number; target: number; status: "met" | "pending" | "missed" | "unknown" }[];
}
export interface TodayView {
  date: string; goals: Goals; projects: ProjectSummary[]; board: Board; routines: Routine[];
  activity: { date: string; count: number }[]; recordedSince: string;
  triage: Task | null; deferredToday: boolean; skipped: Task[];
  forecasts: Record<string, string>; phases: Record<string, string>;
  diary: DiarySummary;
  // 今日の完了のうち @today 付き（予定どおり）と、それ以外（予定外）
  doneToday: { planned: number; unplanned: number };
}
// ---- ポートフォリオ（ダッシュボード）: GET /api/v1/portfolio
export type CellStatus = "public" | "internal" | "empty";
export interface PortfolioEvidence {
  when: string; date?: string; title: string; story: string; impact: string; public: boolean; project?: string; raw: string;
}
export interface PortfolioCell {
  rung: string; domain: string; status: CellStatus; note?: string;
  evidence: PortfolioEvidence[]; aims: { project: string; next?: string }[];
}
export interface PortfolioAlloc { project: string; target: number; actual: number; count: number; weeks: number[]; aims: string[] }
export interface PortfolioMilestone { date: string; title: string; project?: string; kind: "milestone" | "evidence" }
export interface PortfolioProposal {
  file: string; line: number; text: string; state: string; rung: string; domain: string;
  evidence: PortfolioEvidence; source?: string;
}
export interface PortfolioMeter {
  kind: "metric" | "milestones"; label: string; unit?: string; current: number; target: number;
  checkpoints: { value: number; label: string }[];
}
export interface PortfolioProject {
  name: string; headline: string; aims: string[]; stack: string[]; meter?: PortfolioMeter; next?: string;
  steps: PortfolioMilestone[];
}
export interface PortfolioTech { ring: string; quadrant: string; name: string; why: string; project?: string }
export interface PortfolioView {
  date: string; northStar: string;
  rungs: { id: string; name: string; question: string }[]; domains: string[];
  cells: PortfolioCell[]; publicCells: number;
  projects: PortfolioProject[];
  radar: { rings: string[]; quadrants: string[]; items: PortfolioTech[] };
  compass: { from: string; to: string; total: number; allocs: PortfolioAlloc[]; support?: PortfolioAlloc[] };
  gapShare: number;
  annual: { year: number; total: number; month: number; chapters: { quarter: string; name: string; items: PortfolioMilestone[] }[] };
  proposals: PortfolioProposal[];
  reflect: { lastRunAt?: string; lastSuccessAt?: string; status?: string; reason?: string; proposals?: number; inputDate?: string } | null;
  missing: boolean;
}

export interface DiarySummary {
  last?: string;
  days: { date: string; written: boolean }[];
}

// W3C traceparent を生成して伝搬する（backend の otelhttp が拾う）
function traceparent(): string {
  const hex = (n: number) =>
    Array.from(crypto.getRandomValues(new Uint8Array(n)))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  return `00-${hex(16)}-${hex(8)}-01`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      traceparent: traceparent(),
      ...init?.headers,
    },
  });
  if (init?.redirect === "manual" && (res.type === "opaqueredirect" ||
      (res.ok && res.headers.get("content-type")?.includes("text/html")))) {
    throw new ApiError(401, "ログインが必要です");
  }
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const body = await res.json();
      if (body.error) msg = body.error;
    } catch {
      /* JSON でないエラーは statusText のまま */
    }
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  triageTask: (t: Task, action: "today" | "later" | "skip") => request<{ task: Task }>("/tasks/triage", {
    method: "POST", body: JSON.stringify({ file: t.file, line: t.line, text: t.text, action }),
  }),
  today: () => request<TodayView>("/today"),
  portfolio: () => request<PortfolioView>("/portfolio"),
  watch: () => request<WatchView>("/watch"),
  shelf: () => request<{ items: ShelfEntry[] }>("/shelf"),
  watchMetrics: () => request<WatchMetrics>("/watch/metrics"),
  decideProposal: (p: PortfolioProposal, accept: boolean) =>
    request<{ proposal: PortfolioProposal }>(`/portfolio/proposals/${accept ? "accept" : "reject"}`, {
      method: "POST", body: JSON.stringify({ file: p.file, line: p.line, text: p.text }),
    }),
  // 1 行日記。daily の ## 日記 へ時刻付きで追記する（保存先はサーバーが決める）。
  // やったこと。project の ## タスク（空なら todo.md ## Now）へ完了済みで足す。
  recordDone: (project: string, display: string) =>
    request<{ task: Task }>("/tasks/done", { method: "POST", body: JSON.stringify({ project, display }) }),
  dailyLine: (date: string, text: string, recordedAt?: string, init?: RequestInit) =>
    request<{ path: string }>("/daily/line", { ...init, method: "POST", body: JSON.stringify({ date, text, recordedAt }) }),
  routineState: (r: Routine, date: string, done: boolean) => request<{ done: boolean }>("/routines/state", {
    method: "PUT", body: JSON.stringify({ file: r.file, id: r.id, date, done }),
  }),
  deferTask: (t: Task) => request<{ task: Task }>("/tasks/defer", {
    method: "POST", body: JSON.stringify({ file: t.file, line: t.line, text: t.text }),
  }),
  feeds: () => request<{ feeds: FeedEntry[]; total: number }>("/feeds"),

  latestFeed: () => request<LatestFeed>("/feeds/latest"),

  feedAcknowledgements: () =>
    request<{ items: FeedAcknowledgement[] }>("/feeds/acknowledgements"),

  setFeedAcknowledgement: (key: string, title: string, version: string, acknowledged: boolean) =>
    request<{ acknowledged: boolean }>("/feeds/acknowledgements", {
      method: "PUT",
      body: JSON.stringify({ key, title, version, acknowledged }),
    }),

  board: () => request<Board>("/tasks"),

  goals: () => request<Goals>("/goals"),

  setTaskState: (t: Task, state: Task["state"]) =>
    request<{ task: Task }>("/tasks", {
      method: "PATCH",
      body: JSON.stringify({ file: t.file, line: t.line, text: t.text, state }),
    }),

  // 今日やる ⇄ ストックは @today タグの切替（行はその場 = project ファイルのまま）
  setToday: (t: Task, on: boolean) =>
    request<{ task: Task }>("/tasks/today", {
      method: "POST",
      body: JSON.stringify({ file: t.file, line: t.line, text: t.text, on }),
    }),

  // バンドの張り替え（今日/今週/今月/中期）= レーン間のドラッグ移動。行はその場のまま。
  setBand: (t: Task, band: Band) =>
    request<{ task: Task }>("/tasks/band", {
      method: "POST",
      body: JSON.stringify({ file: t.file, line: t.line, text: t.text, band }),
    }),

  // 完了タスクを daily へ退避（/reflection 相当）
  archiveToDaily: (t: Task) =>
    request<{ task: Task }>("/tasks/move", {
      method: "POST",
      body: JSON.stringify({ file: t.file, line: t.line, text: t.text }),
    }),

  // プロジェクト一覧（サマリ: status/締切/目標/進捗）
  projects: () => request<{ projects: ProjectSummary[] | null }>("/projects"),

  // プロジェクト詳細（目標/マイルストーン/タスク/ログ/関連ノート）
  projectDetail: (name: string) => request<ProjectDetail>(`/projects/${encodeURIComponent(name)}`),

  projectMetrics: (name: string) =>
    request<{ metrics: ProjectMetric[] }>(`/projects/${encodeURIComponent(name)}/metrics`),

  // 予定日を設定。期限は省略で保持、空文字で解除。
  setDay: (t: Task, day: string, due?: string, title?: string, milestone?: string) =>
    request<{ task: Task }>("/tasks/day", { method: "POST", body: JSON.stringify({ file: t.file, line: t.line, text: t.text, day, due, title, milestone }) }),

  setDue: (t: Task, due: string) =>
    request<{ task: Task }>("/tasks/due", { method: "POST", body: JSON.stringify({ file: t.file, line: t.line, text: t.text, due }) }),

  // 指定セクション末尾にチェックボックス行を追加（マイルストーン追加など）
  addLine: (file: string, section: string, display: string) =>
    request<{ task: Task }>("/tasks/add", { method: "POST", body: JSON.stringify({ file, section, display }) }),

  // プロジェクトのメタ更新（status / deadline / goal）
  updateProject: (name: string, input: { status: string; deadline: string; goal: string }) =>
    request<ProjectDetail>(`/projects/${encodeURIComponent(name)}`, { method: "PATCH", body: JSON.stringify(input) }),

  // 新規プロジェクト作成（テンプレート付き）
  createProject: (name: string) =>
    request<{ name: string }>("/projects", { method: "POST", body: JSON.stringify({ name }) }),

  // タスクの作成・編集（共通）。locator（file/line/text）があれば編集、無ければ作成。
  // project を変えると編集はファイル間移動になる。
  saveTask: (input: TaskSaveInput) =>
    request<{ task: Task }>("/tasks/save", { method: "POST", body: JSON.stringify(input) }),

  // タスク本文のインライン編集（行内タグは維持）
  setText: (t: Task, display: string) =>
    request<{ task: Task }>("/tasks/text", {
      method: "POST",
      body: JSON.stringify({ file: t.file, line: t.line, text: t.text, display }),
    }),

  // タスク行を削除
  deleteTask: (t: Task) =>
    request<{ status: string }>("/tasks/delete", {
      method: "POST",
      body: JSON.stringify({ file: t.file, line: t.line, text: t.text }),
    }),

  // ストックの 1 タスクに @p(N) を設定（ドラッグ並べ替えの 1 手）
  setPriority: (t: Task, priority: number) =>
    request<{ task: Task }>("/tasks/priority", {
      method: "POST",
      body: JSON.stringify({ file: t.file, line: t.line, text: t.text, priority }),
    }),

  // ストック全体の @p(N) 一括再採番（中間値の隙間が尽きたときのフォールバック）
  reorderTasks: (items: { file: string; line: number; text: string; priority: number }[]) =>
    request<{ status: string }>("/tasks/reorder", {
      method: "POST",
      body: JSON.stringify({ items }),
    }),

  daily: (date?: string) =>
    request<{ doc: Doc; content: string }>(`/daily${date ? `?date=${date}` : ""}`),

  dailyList: (limit: number, init?: RequestInit) =>
    request<{ files: Doc[]; total: number }>(`/daily?limit=${limit}`, init),

  file: (path: string) =>
    request<{ doc: Doc; content: string }>(`/files/${encodeURI(path)}`),

  putFile: (path: string, content: string, baseMtime: string) =>
    request<{ doc: Doc }>(`/files/${encodeURI(path)}`, {
      method: "PUT",
      body: JSON.stringify({ content, baseMtime }),
    }),

  createFile: (path: string, content: string) =>
    request<{ doc: Doc }>(`/files`, {
      method: "POST",
      body: JSON.stringify({ path, content }),
    }),

  stats: () => request<Record<string, unknown>>("/stats"),

  files: (params: { type?: string; tag?: string; q?: string }) => {
    const qs = new URLSearchParams(
      Object.fromEntries(Object.entries(params).filter(([, v]) => v)) as Record<string, string>,
    ).toString();
    return request<{ files: Doc[]; total: number }>(`/files${qs ? `?${qs}` : ""}`);
  },

  reviews: () => request<{ reviews: ReviewEntry[]; total: number }>("/reviews"),

  // git 履歴（読み取り専用）。コミット一覧（新しい順）。
  history: (path: string) =>
    request<{ commits: Commit[] }>(`/history/${encodeURI(path)}`),

  // 指定コミット時点のファイル内容。
  historyAt: (path: string, rev: string) =>
    request<{ rev: string; content: string }>(`/history/${encodeURI(path)}?rev=${rev}`),
};

export interface Commit {
  hash: string;
  short: string;
  date: string; // RFC3339（author date）
  subject: string;
}

export interface ReviewEntry {
  path: string;
  name: string;
  kind: "weekly" | "daily" | "monthly" | "other";
  mtime: string;
  size: number;
}

// iframe 用のレビュー配信 URL（path は "reviews/..." 形式）
export function reviewContentURL(path: string): string {
  return `/api/v1/reviews/${path.replace(/^reviews\//, "")}`;
}

export function todayISO(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

export function dailyPath(date: string): string {
  const [y, m, d] = date.split("-");
  return `daily/${y}/${m}/${d}.md`;
}

// conventions.md に従った daily の骨組み
export function dailySkeleton(date: string): string {
  return `---
type: daily
tags: []
created: ${date}
updated: ${date}
---

# ${date}

`;
}

export interface ShelfEntry {
  title: string;
  target: string;
  kind: "サイト" | "書評" | "記事";
  detail: string;
  search?: string;
}

export interface WatchSource { id: string; project: string; path: string; date: string; text: string; hash: string }
export interface WatchItem { headline?: string; project: string; change: string; meaning: string; decision: string; sourceIds: string[] }
export interface WatchView {
  snapshot: { hash: string; warnings?: string[]; projects: { logCounts?: Record<string,number>; name: string; path: string; date: string; text: string; next: string }[] };
  state: { status: string; reason?: string; reasonCode?: string; checkedAt?: string; lastSuccessAt?: string };
  result: { hash: string; generatedAt: string; items: WatchItem[]; sources: WatchSource[] } | null;
  stale: boolean; stateError?: string;
}

export interface WatchMetricSection<T> { data: T | null; updatedAt: string; checkedAt: string; error?: string; stale: boolean; currentPeriod: boolean }
export interface WatchMetrics {
 version: number; repo: string; zenn: string;
 publications: WatchMetricSection<{month:string; catalog?:{title:string;url:string;at:string}[]; history?:{period:string;count:number}[]; items:{title:string;url:string;at:string}[]}>;
 devToUser?:string; devTo?:WatchMetrics["publications"];
 development: WatchMetricSection<{previousAtSameTime?:number;week:string;history?:{period:string;count:number}[];items:{title:string;url:string;createdAt:string;mergedAt:string}[];days:number[];medianHours:number|null}>;
}
