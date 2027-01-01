---
title: Today Dashboard
date: 2026-09-10
---

# Focused dashboard

The dashboard combines three levels of useful information: the map shows the relationship between direction and evidence, the original project cards show the work being pursued, and the diary captures daily intentions and observations. The technical radar and annual view retain their original role.

![Week, diary and project work](images/dashboard-week.png)

[Mobile layout in dark mode](images/dashboard-week-mobile.png)

The home page combines daily plans with scheduled project tasks. Select a day on the weekly chart to open its plans, or expand the week to see all seven days. Peak height shows the task count. The gold marker follows the selected slope and reaches the summit when every item is complete. Daily and project tasks share one count and one list. The first five rows are visible until the list is expanded. The deadline and the planned day are independent. The wish list shows five tasks by deadline. Open a task to edit its title, planned day, deadline and milestone in one save. Tasks linked through a parent retain that relationship. Select a goal to see its milestones and remaining work.

![Milestone deadlines by goal](images/dashboard-wishes.png)

The map groups milestones by goal across a calendar quarter. Each diamond marks a deadline. The dots below count completed tasks. Nearby dates use separate rows. Select a milestone to see its tasks or open its deadline in the weekly planner. The monthly view sorts the same milestones by day. Expand the undated section to see milestones without a deadline.

For each daily file the dashboard reads only the explicit `## 今日やりたいこと` section for display. Missing sections display an empty state; the rest of the diary is never used as a fallback. Section edits preserve frontmatter and the surrounding diary, using the file mtime to detect conflicts. Only the public input and its original mtime are cached per date for recovery. Headings are parsed as Markdown so code examples do not become display sections. The home follows the current JST date. This is a display boundary, not an access-control boundary.

The full diary opens explicitly at `/daily`, where it can be read, created, edited and appended to, with date navigation and a calendar. Its content stays free-form. One-line inputs on the dashboard and diary page append `- HH:mm text` in JST to the explicit `## 日記` section, creating that section or the file when missing. They never append into the intentions section. The dashboard keeps intentions visible alongside the input, clears the input after saving, and does not display saved diary text. The last submitted line returns to the input only after an explicit edit action. Tomorrow’s intentions are edited by selecting the tomorrow tab; diary input always targets today, or the date on which an unsaved input began. Enter and the save button both submit; the full editor remains available. Appends to existing diaries share the editor save queue and conflict recovery rather than using the legacy section-based diary API.

## Next step and handover

A plan in `## 今日やりたいこと` may carry a handover note and one level of steps:

```markdown
- [ ] 記事を書く @memo(図から始める)
  - [x] 構成を決める
  - [ ] 図を描く
```

- The folded row shows only the first open step as 「次」 and the note as 「引き継ぎ」. Both are optional. Opening the row edits them; an edit rewrites that plan's lines and no others.
- `@memo(...)` is free text. Line breaks become spaces and half-width parentheses become full-width, so the note cannot close its own tag. `@id`, `@for`, `@day`, `@done`, `@seen` and `@p` on a plan are kept in the file and hidden from the label.
- A plan whose nested content is anything other than single-line checkboxes stays read-only Markdown, as before.
- Checking a plan completes it immediately. A notice then offers 「日記に残す」, which places `予定名：` in the one-line diary input without saving it, and, when steps remain, 「別の予定にする」, which turns them into plans below. Neither is required.
- Unsaved steps and notes survive tab changes and keep the date they were started on. If the saved note changed meanwhile, the row shows the latest one and asks which to keep. Plans that share a name and have no `@id` cannot be told apart once lines move, so their unsaved input is dropped rather than attached to another plan.
- Carrying a plan over from yesterday brings the note and the open steps.

Project tasks use the same vocabulary: `@day(YYYY-MM-DD)` (the day to work on it), `@for(id)` (the parent's `@id`) and `@memo(...)`. The backend parses them, hides them from display text and keeps them through edits and moves. They do not affect bands, and the home does not list project tasks by `@day` yet.

## Removed management UI

The separate Today, task board and full project management interfaces are retired. Their components and drag-and-drop dependencies are deleted rather than hidden behind expandable sections. There are no task triage, routine check, completed-work input, project creation or project metadata editors on the dashboard.

The original project cards are restored from the pre-integration implementation: headline, progress, next milestone, technologies and achievements. Selecting a technology still highlights the radar. Project references on the map/compass point to the corresponding card, not to a separate management interface.

Legacy `/today` and `/tasks` URLs redirect to the dashboard. `/projects?name=...` points to the corresponding summary card; `/daily?date=...` opens the separate diary page. Old management query parameters do not revive removed features. Existing Markdown and backend compatibility APIs are preserved.

## Diary saves

Edits are serialized per query-client/file. Each session owns its path, draft and base mtime; an old response cannot overwrite another date. The editor observes document transactions immediately, before the Milkdown listener's 200ms debounce, so closing immediately after typing can flush the final input. Opening and closing without editing does not rewrite a file.

Date changes and ending an edit wait for pending saves; failures leave the editor and date intact. Unmounting sends pending changes, while a tab-local `sessionStorage` draft supports recovery after failed requests. Conflict recovery retains a separate copy of the input before loading the server version. Browser shutdown delivery is not guaranteed; unsaved changes trigger the normal unload warning. This is a recovery cache, not a second canonical store.

Dates use JST. A diary already open across midnight keeps its selected date; the Today button opens the new date after saving.

## Data contract

| Source | Responsibility |
|---|---|
| `goals.md` | North Star and explicitly linked focus projects |
| `projects/<name>/README.md` | Goals, milestones, tasks and routine definitions |
| `todo.md` | Existing standalone records; not exposed as a task-management screen |
| `daily/YYYY/MM/DD.md` | Free-form diary, routine records (`## 習慣`) and archived tasks |
| Project metrics files | Current measurements and evidence-based forecasts |

`GET /api/v1/today` remains a compatibility API and is not loaded by the dashboard. `PUT /api/v1/routines/state` records a routine; `POST /api/v1/tasks/done` adds a completed task to the selected project or `todo.md`. The legacy triage and one-line diary APIs remain available to existing clients. Their `@seen` and `## 日記`-based written-day statistics retain their historical meaning; the home does not use them to classify free-form prose.

## History in Markdown

| What | Where it is written | Example |
|---|---|---|
| Task completed | `@done(YYYY-MM-DD)` on the task line. Undo removes it | `- [x] Ship it @done(2026-10-10)` |
| Routine done | A line in that day's daily under `## 習慣`. Undo removes the line, and the heading when the section becomes empty | `- [x] 英語 30分 @routine(life)` |
| Triage seen | `@seen(YYYY-MM-DD)` on the task line, for every choice. `today` also adds `@today`; `skip` marks `[-]` | `- [ ] Draft @seen(2026-10-10)` |
| Task identity | `@id(hex)` added on the first state change or triage | `@id(3f2a…)` |

- Tags the app adds (`@done`, `@seen`, `@id`) are hidden from display and kept when a task is edited (text, band, due, milestone), moved between projects, or archived to daily. Only a state change such as undo removes `@done`. They are not compared as text for optimistic locking, so a retry after the app added them still matches.
- The heatmap counts `@done` dates across project READMEs (including `projects/_archive/`), `todo.md` and daily files, plus routine lines. Archiving a finished project does not erase its history. A completed task without `@done` (for example one checked by hand before this change) is a current task, not a history entry. Agents that complete tasks by hand may add `@done(date)` so they count.
- Routine history is keyed by project and routine text. Changing the schedule keeps history; changing the text starts a new habit.
- Today's triage prompt is finished when any project task carries today's `@seen`. Candidates rotate by oldest `@seen` first (untagged first).

## Calendar and evidence

- Dates use JST midnight; weeks begin Monday and months follow the calendar. This differs from reflection's 06:00 daily cutoff.
- Supported routines: `[毎日]`, comma-separated Japanese weekdays, `[週N回]` (1–7), `[月N]` (1–31), and `[N日]` (monthly scheduled day). Missing dates such as February 31 are skipped.
- Repeated checks on a date count once; cancellation removes that date's completion. Weekly and monthly streaks use their own periods, not daily streaks.
- Periods before a routine's first record are unknown. An unfinished current period is pending, not missed. Natural-language exceptions such as `どちらか` allow recording but do not claim streaks or failures.
- Forecasts require a fresh increasing metric, current and target values, at least three recent observations spanning fourteen days, and positive measured progress. Otherwise no date is shown; no historical observations are invented.

## Operational limitations

Each operation changes one file under the in-process write lock, so there is no cross-file transaction to break. State and triage retries are idempotent; changes to the task text or band still conflict. Multiple server processes and simultaneous external editors are not coordinated by the in-process lock; edits from the Mac reach the pod through Syncthing like any other Markdown edit, and a true simultaneous edit of the same file produces a normal Syncthing conflict copy.

Existing incomplete routine copies in `todo.md` are retained for explicit migration; `/reflection` stops copying routines once a `## 習慣` record exists. Completed copies are archived with a confirmed date, not silently discarded or backfilled.

## Verification

Run `npm test` and `npm run build` in `frontend`, and `npx playwright test` in `e2e`. Tests cover diary creation/edit/append, immediate editor close, delayed date changes, conflict recovery, read-only viewing, original project-card/radar/annual interactions, retired routes, no management-data requests, and desktop/mobile light/dark layout. All browser writes use isolated fixtures. Backend history contracts remain unchanged.

Diary Markdown lists keep paragraph margins at zero inside each list item, so blank lines in Markdown do not double the item spacing. Nested lists use a small separation; ordinary paragraphs retain their reading margins.


## Compass support work

README frontmatter `compass: support` marks operational support work. It appears under a separate support heading, with raw completion/log counts, and is excluded from the main allocation denominator and gap share. It keeps its project card, map aims and annual entries. Missing `compass` retains the current project behavior. Targets on a support project are ignored. Main allocations still count records rather than elapsed time; the UI calls them activities.
