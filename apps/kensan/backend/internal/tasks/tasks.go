// Package tasks は Markdown チェックボックス行をタスクとして抽出する。
//
// ファイル契約（unification-plan.md / conventions.md）:
//
//	projects/<name>/README.md  ## タスク        ← タスク（project 紐付き）
//	projects/<name>/README.md  ## マイルストーン ← マイルストーン
//	projects/<name>/README.md  ## いつかやる     ← タスクと同じくバンド駆動（無タグ = いつか）
//	todo.md                    ## Now           ← project に属さない即席 today
//
// タスクは project に住む。時間軸バンド（今日 / 今週 / 今月 / 中期以降）は
// 場所ではなく行内タグのビュー:
//
//	@today          ← 今日やる
//	@week           ← 今週やる
//	@month          ← 今月やる
//	（バンドタグ無し）← 中期以降（着手時期未定の backlog）
//	@due(YYYY-MM-DD) ← 期限。今日以前→今日 / 今週末以前→今週 / 月末以前→今月 に自動昇格
//	                   （手で置いたバンドより早い締切が勝つ）
//	@ms(slug)       ← project 内マイルストーンへの紐付け（バッジ表示）
//	@day(YYYY-MM-DD) ← やる日。@for(id) は親の作業、@memo(文) は次に開いたときへの引き継ぎ。
//	                   いずれもバンドには影響せず、表示から除いて編集・移動で保持する
//	@p(N)           ← バンド内の並び順（整数・小さいほど上）。ドラッグで中間値に書換
//
// タスクの単位は「行」。ダッシュボードでチェック / @today 切替すると、その行を
// 持つ project ファイルが書き換わる（ダッシュボード完結 × project 紐付きの両立）。
package tasks

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

var (
	checkboxRe = regexp.MustCompile(`^\s*- \[([ x-])\] (.+)$`)
	headingRe  = regexp.MustCompile(`^(#{1,6})\s+(.+?)\s*$`)
	todayRe    = regexp.MustCompile(`@today\b`)
	weekRe     = regexp.MustCompile(`@week\b`)
	monthRe    = regexp.MustCompile(`@month\b`)
	dueRe      = regexp.MustCompile(`@due\(([^)]+)\)`)
	msRe       = regexp.MustCompile(`@ms\(([^)]+)\)`)
	pRe        = regexp.MustCompile(`@p\((\d+)\)`)
	idRe       = regexp.MustCompile(`@id\(([a-zA-Z0-9-]+)\)`)
	// @done(YYYY-MM-DD) は完了日、@seen(YYYY-MM-DD) は今日画面で最後に仕分けた日。
	// 履歴は別ファイルに持たず、この 2 つのタグとして Markdown の行に残す。
	doneRe     = regexp.MustCompile(`@done\((\d{4}-\d{2}-\d{2})\)`)
	seenRe     = regexp.MustCompile(`@seen\((\d{4}-\d{2}-\d{2})\)`)
	dayRe      = regexp.MustCompile(`@day\((\d{4}-\d{2}-\d{2})\)`)
	forRe      = regexp.MustCompile(`@for\(([a-zA-Z0-9-]+)\)`)
	memoRe     = regexp.MustCompile(`@memo\(([^)]*)\)`)
	multiSpace = regexp.MustCompile(`\s{2,}`)
)

// Task は 1 つのチェックボックス行。File + Line で SSoT 上の位置を一意に指す。
// Text は行内タグ込みの生テキスト（move / state 照合に使う）。Display は表示用。
type Task struct {
	ID        string `json:"id,omitempty"`
	Text      string `json:"text"`
	Display   string `json:"display"`
	State     string `json:"state"` // todo | done | skipped
	File      string `json:"file"`  // workspace 相対パス
	Line      int    `json:"line"`  // 1-based
	Project   string `json:"project,omitempty"`
	Section   string `json:"section,omitempty"`
	Today     bool   `json:"today"`               // @today
	Week      bool   `json:"week"`                // @week
	Month     bool   `json:"month"`               // @month
	Due       string `json:"due,omitempty"`       // @due(YYYY-MM-DD)
	Milestone string `json:"milestone,omitempty"` // @ms(slug)
	Priority  int    `json:"priority,omitempty"`  // @p(N)（0 = 未設定）
	Done      string `json:"done,omitempty"`      // @done(YYYY-MM-DD)
	Seen      string `json:"seen,omitempty"`      // @seen(YYYY-MM-DD)
	Day       string `json:"day,omitempty"`       // @day(YYYY-MM-DD)
	For       string `json:"for,omitempty"`       // @for(id)
	Memo      string `json:"memo,omitempty"`      // @memo(引き継ぎ)
}

// Board はかんばんの 1 画面分。project の未完了タスクを時間軸バンドに振り分ける。
// Today = @today / @due≤今日 + todo.md ## Now（即席）。
// Week / Month = @week / @month（または @due≤今週末 / 月末で自動昇格）。
// Later = バンドタグの無い未完了タスク（いつか）。## タスク と ## いつかやる の両方が対象。
type Board struct {
	Completed  []Task `json:"completed,omitempty"` // バンド外の完了分。予定の再表示と節目の集計に使う。
	Today      []Task `json:"today"`
	Week       []Task `json:"week"`
	Month      []Task `json:"month"`
	Later      []Task `json:"later"`
	Milestones []Task `json:"milestones"`
}

// inlineTags は行テキストから抽出した行内タグ。
type inlineTags struct {
	Display   string
	Today     bool
	Week      bool
	Month     bool
	Due       string
	Milestone string
	Priority  int
	Done      string
	Seen      string
	Day       string
	For       string
	Memo      string
}

// parseInline は行テキストから @today / @week / @month / @due / @ms / @p を抽出し、タグを除いた表示用テキストを返す。
func parseInline(text string) inlineTags {
	// 引き継ぎは自由文なので、先に外して文中の @today などをタグとして読まない。
	var notes []string
	for _, m := range memoRe.FindAllStringSubmatch(text, -1) {
		notes = append(notes, strings.TrimSpace(m[1]))
	}
	text = memoRe.ReplaceAllString(text, "")
	t := inlineTags{
		Today: todayRe.MatchString(text),
		Week:  weekRe.MatchString(text),
		Month: monthRe.MatchString(text),
		Memo:  strings.Join(notes, " / "),
	}
	if m := dayRe.FindStringSubmatch(text); m != nil {
		t.Day = m[1]
	}
	if m := forRe.FindStringSubmatch(text); m != nil {
		t.For = m[1]
	}
	if m := dueRe.FindStringSubmatch(text); m != nil {
		t.Due = strings.TrimSpace(m[1])
	}
	if m := msRe.FindStringSubmatch(text); m != nil {
		t.Milestone = strings.TrimSpace(m[1])
	}
	if m := pRe.FindStringSubmatch(text); m != nil {
		t.Priority, _ = strconv.Atoi(m[1])
	}
	if m := doneRe.FindStringSubmatch(text); m != nil {
		t.Done = m[1]
	}
	if m := seenRe.FindStringSubmatch(text); m != nil {
		t.Seen = m[1]
	}
	d := todayRe.ReplaceAllString(text, "")
	d = weekRe.ReplaceAllString(d, "")
	d = monthRe.ReplaceAllString(d, "")
	d = dueRe.ReplaceAllString(d, "")
	d = msRe.ReplaceAllString(d, "")
	d = pRe.ReplaceAllString(d, "")
	d = idRe.ReplaceAllString(d, "")
	d = doneRe.ReplaceAllString(d, "")
	d = seenRe.ReplaceAllString(d, "")
	d = dayRe.ReplaceAllString(d, "")
	d = forRe.ReplaceAllString(d, "")
	t.Display = strings.TrimSpace(multiSpace.ReplaceAllString(d, " "))
	return t
}

// ExtractLines は content からチェックボックス行を抽出する。直近の見出しを Section に入れ、
// 行内タグ（@today / @due / @ms）を解析する。
func ExtractLines(content string, file string) []Task {
	var out []Task
	section := ""
	for i, line := range strings.Split(content, "\n") {
		if h := headingRe.FindStringSubmatch(line); h != nil {
			section = h[2]
			continue
		}
		m := checkboxRe.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		raw := strings.TrimSpace(m[2])
		tg := parseInline(raw)
		out = append(out, Task{
			ID:        taskID(raw),
			Text:      raw,
			Display:   tg.Display,
			State:     stateOf(m[1]),
			File:      file,
			Line:      i + 1,
			Section:   section,
			Today:     tg.Today,
			Week:      tg.Week,
			Month:     tg.Month,
			Due:       tg.Due,
			Milestone: tg.Milestone,
			Priority:  tg.Priority,
			Done:      tg.Done,
			Seen:      tg.Seen,
			Day:       tg.Day,
			For:       tg.For,
			Memo:      tg.Memo,
		})
	}
	return out
}

func stateOf(mark string) string {
	switch mark {
	case "x":
		return "done"
	case "-":
		return "skipped"
	default:
		return "todo"
	}
}

// band は時間軸バンド。値が小さいほど手前（今日 < 今週 < 今月 < 中期）。
type band int

const (
	bandToday band = iota
	bandWeek
	bandMonth
	bandLater
)

// bandOf はタスクの所属バンドを返す。手で置いたバンドタグ（@today/@week/@month）と
// @due による自動昇格の、早い方（値の小さい方）を採用する。
func bandOf(t Task, today, weekEnd, monthEnd string) band {
	manual := bandLater
	switch {
	case t.Today:
		manual = bandToday
	case t.Week:
		manual = bandWeek
	case t.Month:
		manual = bandMonth
	}
	byDue := bandLater
	if t.Due != "" {
		switch {
		case t.Due <= today:
			byDue = bandToday
		case t.Due <= weekEnd:
			byDue = bandWeek
		case t.Due <= monthEnd:
			byDue = bandMonth
		}
	}
	if byDue < manual {
		return byDue
	}
	return manual
}

// horizons は today（YYYY-MM-DD）から今週末（日曜）と月末の日付文字列を返す。
// 週は月曜始まり・日曜終わり。パース不能なら today をそのまま返す（自動昇格が today 基準に縮退）。
func horizons(today string) (weekEnd, monthEnd string) {
	t, err := time.Parse("2006-01-02", today)
	if err != nil {
		return today, today
	}
	wd := int(t.Weekday()) // Sun=0 .. Sat=6。日曜を週末とみなす
	weekEnd = t.AddDate(0, 0, (7-wd)%7).Format("2006-01-02")
	monthEnd = time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, t.Location()).AddDate(0, 1, -1).Format("2006-01-02")
	return weekEnd, monthEnd
}

// sortByPriority は @p(N) 昇順（小さいほど上）に安定ソートする。未設定(0)は後ろに、元の並び順を保つ。
func sortByPriority(ts []Task) {
	sort.SliceStable(ts, func(i, j int) bool {
		pi, pj := ts[i].Priority, ts[j].Priority
		switch {
		case pi == 0 && pj == 0:
			return false
		case pi == 0:
			return false // i 未設定 → 後ろ
		case pj == 0:
			return true // j 未設定 → i が前
		default:
			return pi < pj
		}
	})
}

// Projects は projects/ 直下のプロジェクト名一覧を返す（_archive・ドット始まりは除外）。
func Projects(root string) []string {
	entries, err := os.ReadDir(filepath.Join(root, "projects"))
	if err != nil {
		return nil
	}
	var names []string
	for _, e := range entries {
		if e.IsDir() && e.Name() != "_archive" && !strings.HasPrefix(e.Name(), ".") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	return names
}

// Collect は workspace ルートからかんばん Board を組み立てる。
func Collect(root string) (Board, error) {
	return CollectAt(root, time.Now().In(time.FixedZone("JST", 9*60*60)))
}

func CollectAt(root string, now time.Time) (Board, error) {
	return collect(root, now.Format("2006-01-02"))
}

func taskID(text string) string {
	if m := idRe.FindStringSubmatch(text); m != nil {
		return m[1]
	}
	return ""
}

// collect は today（YYYY-MM-DD）を注入できるテスト用の内部実装。
func collect(root, today string) (Board, error) {
	b := Board{}
	weekEnd, monthEnd := horizons(today)

	// todo.md ## Now: project に属さない即席の「今日やる」
	if content, err := os.ReadFile(filepath.Join(root, "todo.md")); err == nil {
		for _, t := range ExtractLines(string(content), "todo.md") {
			if t.Section == "Now" {
				b.Today = append(b.Today, t)
			}
		}
	}

	// projects/<name>/README.md（_archive は除外）
	for _, p := range Projects(root) {
		rel := filepath.ToSlash(filepath.Join("projects", p, "README.md"))
		content, err := os.ReadFile(filepath.Join(root, "projects", p, "README.md"))
		if err != nil {
			continue
		}
		for _, t := range ExtractLines(string(content), rel) {
			t.Project = p
			switch t.Section {
			case "タスク", "いつかやる":
				// ## いつかやる はバンドタグ無し = いつか（Later）に落ちる。## タスク と同じ扱い。
				bd := bandOf(t, today, weekEnd, monthEnd)
				if bd == bandToday {
					b.Today = append(b.Today, t) // @today / @due≤今日 は今日やるへ（状態を問わず）
					break
				}
				if t.State == "done" {
					b.Completed = append(b.Completed, t)
				}
				if t.State != "todo" {
					break // 完了・スキップ済みで today でないタスクは各バンドに出さない
				}
				switch bd {
				case bandWeek:
					b.Week = append(b.Week, t)
				case bandMonth:
					b.Month = append(b.Month, t)
				default:
					b.Later = append(b.Later, t)
				}
			case "マイルストーン":
				b.Milestones = append(b.Milestones, t)
			}
			// ## ルーティン の行は `- [毎日]` 等でチェックボックスにマッチせず除外される
		}
	}

	// 各バンド内は @p(N) 昇順で並べる（Today は todo.md ## Now の並びを尊重して未ソート）。
	sortByPriority(b.Week)
	sortByPriority(b.Month)
	sortByPriority(b.Later)
	return b, nil
}
