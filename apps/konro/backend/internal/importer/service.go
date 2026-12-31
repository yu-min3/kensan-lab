// Package importer owns source acquisition, recipe interpretation and writes.
// The runtime only receives text/JSON and returns a proposed JSON value.
package importer

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/yu-min3/kensan-lab/apps/konro/backend/internal/agentclient"
	"github.com/yu-min3/kensan-lab/apps/konro/backend/internal/recipe"
	"golang.org/x/text/unicode/norm"
)

var ErrConflict = errors.New("下書きが更新されています。読み直してください")

type Draft struct {
	ID             string           `json:"id"`
	Revision       int              `json:"revision"`
	Source         Source           `json:"source"`
	Content        Content          `json:"content"`
	Warnings       []string         `json:"warnings"`
	Assessment     string           `json:"assessment,omitempty"`
	Job            *agentclient.Job `json:"job,omitempty"`
	Detached       bool             `json:"detached"`
	Pending        bool             `json:"pending"`
	Mode           string           `json:"mode,omitempty"`
	JobKey         string           `json:"job_key,omitempty"`
	AppliedJob     string           `json:"applied_job,omitempty"`
	SavedFile      string           `json:"saved_file,omitempty"`
	AgentAvailable bool             `json:"agent_available"`
}
type Service struct {
	mu     sync.Mutex
	locks  map[string]*draftLock
	dir    string
	agent  agentclient.Gateway
	worker *agentclient.Worker
}

// References include waiters, so removing a lock can never split one draft's queue.
type draftLock struct {
	mu   sync.Mutex
	refs int
}

func (s *Service) lock(id string) func() {
	s.mu.Lock()
	if s.locks == nil {
		s.locks = map[string]*draftLock{}
	}
	l := s.locks[id]
	if l == nil {
		l = &draftLock{}
		s.locks[id] = l
	}
	l.refs++
	s.mu.Unlock()
	l.mu.Lock()
	return func() {
		l.mu.Unlock()
		s.mu.Lock()
		l.refs--
		if l.refs == 0 {
			delete(s.locks, id)
		}
		s.mu.Unlock()
	}
}

func New(dir string, agent agentclient.Gateway) *Service { return &Service{dir: dir, agent: agent} }
func validID(id string) bool                             { b, e := hex.DecodeString(id); return e == nil && len(b) == 16 }
func (s *Service) draftPath(id string) string            { return filepath.Join(s.dir, ".imports", id+".json") }
func (s *Service) read(id string) (*Draft, error) {
	if !validID(id) {
		return nil, os.ErrNotExist
	}
	b, e := os.ReadFile(s.draftPath(id))
	if e != nil {
		return nil, e
	}
	var d Draft
	if json.Unmarshal(b, &d) != nil {
		return nil, errors.New("下書きが読み込めません")
	}
	// A legacy request cannot be polled by the local worker. Use the manual
	// editing path without rewriting the original file on a read or restart.
	if s.worker != nil && !agentclient.Local(d.Job) && active(&d) {
		d.Pending = false
		d.Detached = true
	}
	d.AgentAvailable = s.agent != nil || s.worker != nil
	return &d, nil
}
func atomic(path string, b []byte) error {
	if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
		return e
	}
	f, e := os.CreateTemp(filepath.Dir(path), ".write-")
	if e != nil {
		return e
	}
	name := f.Name()
	defer os.Remove(name)
	if e = f.Chmod(0600); e == nil {
		_, e = f.Write(b)
	}
	if e == nil {
		e = f.Sync()
	}
	closeErr := f.Close()
	if e == nil {
		e = closeErr
	}
	if e == nil {
		e = os.Rename(name, path)
	}
	if e == nil {
		d, err := os.Open(filepath.Dir(path))
		if err != nil {
			return err
		}
		e = d.Sync()
		d.Close()
	}
	return e
}
func (s *Service) write(d *Draft) error {
	b, e := json.Marshal(d)
	if e != nil {
		return e
	}
	return atomic(s.draftPath(d.ID), b)
}
func (s *Service) Create(ctx context.Context, rawURL, text string) (*Draft, error) {
	var source Source
	var e error
	if (rawURL == "") == (text == "") {
		return nil, errors.New("URLか本文のどちらか一つを入力してください")
	}
	if rawURL != "" {
		source, e = Fetch(ctx, strings.TrimSpace(rawURL))
		if e != nil {
			return nil, e
		}
	} else {
		if len(text) > MaxText || !utf8.ValidString(text) {
			return nil, errors.New("本文は128KiB以内で入力してください")
		}
		source = Source{Raw: text, Text: text}
	}
	c, w := Extract(source)
	var id [16]byte
	if _, e = rand.Read(id[:]); e != nil {
		return nil, e
	}
	draftID := hex.EncodeToString(id[:])
	d := &Draft{ID: draftID, Revision: 1, Source: source, Content: c, Warnings: w, AgentAvailable: s.agent != nil || s.worker != nil}
	unlock := s.lock(draftID)
	defer unlock()
	if e = s.write(d); e != nil {
		return nil, e
	}
	return d, nil
}

// Import chooses extraction on behalf of the caller. A failed fallback keeps the
// persisted draft (including the idempotency key) available for recovery.
func (s *Service) Import(ctx context.Context, rawURL, text string) (*Draft, error) {
	d, err := s.Create(ctx, rawURL, text)
	if err != nil {
		return nil, err
	}
	return s.extractMissing(ctx, d)
}
func (s *Service) extractMissing(ctx context.Context, d *Draft) (*Draft, error) {
	if Validate(d.Content) == nil || (s.agent == nil && s.worker == nil) || strings.TrimSpace(d.Source.Text) == "" {
		return d, nil
	}
	next, err := s.Start(ctx, d.ID, d.Revision, "steps")
	if err == nil {
		return next, nil
	}
	// Start persists Pending before contacting the runtime; return that identity
	// even if the response was lost, so polling never creates a second job.
	if next != nil {
		return next, nil
	}
	return d, err
}
func (s *Service) Get(ctx context.Context, id string) (*Draft, error) {
	unlock := s.lock(id)
	defer unlock()
	d, e := s.read(id)
	if e != nil {
		return nil, e
	}
	if s.worker != nil || agentclient.Local(d.Job) {
		return d, nil
	}
	if d.Pending && !d.Detached {
		if e = s.submit(ctx, d); e != nil {
			return d, e
		}
	}
	if !d.Detached && d.Job != nil && (d.Job.State == "queued" || d.Job.State == "running" || d.Job.State == "waiting") {
		if s.agent == nil && s.worker == nil {
			return d, errors.New("AI接続が設定されていません")
		}
		j, e := s.agent.Get(ctx, d.Job.ID)
		if e != nil {
			return d, e
		}
		if j.ID != d.Job.ID {
			return d, errors.New("unexpected job ID")
		}
		d.Job = &j
		if e = s.apply(d); e != nil {
			return d, e
		}
		if e = s.write(d); e != nil {
			return nil, e
		}
	}
	return d, nil
}
func active(d *Draft) bool {
	return !d.Detached && (d.Pending || d.Job != nil && (d.Job.State == "queued" || d.Job.State == "running" || d.Job.State == "waiting"))
}

// Manual detaches the draft so an unavailable runtime cannot lock out editing.
// A late result can no longer replace the user's work.
func (s *Service) Manual(id string, revision int) (*Draft, error) {
	unlock := s.lock(id)
	defer unlock()
	d, e := s.read(id)
	if e != nil {
		return nil, e
	}
	if d.Revision != revision || d.SavedFile != "" {
		return d, ErrConflict
	}
	if s.worker != nil && agentclient.Local(d.Job) && active(d) {
		d.Job.State = "cancelled"
	}
	d.Detached = true
	d.Pending = false
	d.Revision++
	if e = s.write(d); e != nil {
		return nil, e
	}
	if s.worker != nil && agentclient.Local(d.Job) {
		s.worker.Cancel(d.Job.ID)
	}
	return d, nil
}

func (s *Service) Start(ctx context.Context, id string, revision int, mode string) (*Draft, error) {
	unlock := s.lock(id)
	defer unlock()
	d, e := s.read(id)
	if e != nil {
		return nil, e
	}
	if d.Source.Kind == "youtube_description" && strings.TrimSpace(d.Source.Text) == "" {
		return d, errors.New("概要欄を取得できていません。本文を貼り付けてください")
	}
	if s.agent == nil && s.worker == nil {
		return d, errors.New("AI接続が未設定です。手入力で保存できます")
	}
	if d.Revision != revision || d.SavedFile != "" {
		return d, ErrConflict
	}
	if mode == "" {
		mode = "steps"
	}
	if mode != "faithful" && mode != "steps" {
		return d, errors.New("整形方法を選んでください")
	}
	if active(d) {
		return d, ErrConflict
	}
	d.Mode = mode
	d.Revision++
	d.JobKey = fmt.Sprintf("konro-%s-%d-%s", d.ID, d.Revision, mode)
	d.Pending = true
	d.Detached = false
	d.Job = nil
	d.Assessment = ""
	if s.worker != nil {
		return d, s.queue(d)
	}
	if e = s.write(d); e != nil {
		return nil, e
	}
	if e = s.submit(ctx, d); e != nil {
		return d, e
	}
	return d, nil
}
func (s *Service) submit(ctx context.Context, d *Draft) error {
	if s.agent == nil {
		return errors.New("AI接続が未設定です")
	}
	j, e := s.agent.Create(ctx, draftRequest(d))
	if e != nil {
		return e
	}
	d.Pending = false
	d.Job = &j
	if e = s.apply(d); e != nil {
		return e
	}
	return s.write(d)
}
func (s *Service) apply(d *Draft) error {
	if d.Job == nil || d.Job.State != "succeeded" || d.AppliedJob == d.Job.ID {
		return nil
	}
	d.AppliedJob = d.Job.ID
	var output struct {
		Content
		Assessment string `json:"assessment"`
	}
	dec := json.NewDecoder(bytes.NewReader(d.Job.Output))
	dec.DisallowUnknownFields()
	var fields map[string]json.RawMessage
	_ = json.Unmarshal(d.Job.Output, &fields)
	required := true
	for _, name := range []string{"title", "servings", "ingredients", "steps"} {
		v, ok := fields[name]
		if !ok || string(bytes.TrimSpace(v)) == "null" {
			required = false
		}
	}
	if e := dec.Decode(&output); e != nil || dec.Decode(new(any)) != io.EOF || !required || validateContent(output.Content, false) != nil || utf8.RuneCountInString(output.Assessment) > 600 {
		d.Job.State = "failed"
		d.Job.Reason = "invalid_recipe"
		d.Warnings = append(d.Warnings, "AIの結果がレシピ形式に合わないため採用しませんでした")
		return nil
	}
	c := output.Content
	// Compare recipe text, never its JSON representation: encoding/json turns
	// '&', '<', '>' and line separators into escapes containing unrelated digits.
	if newNumbers(d.Source.Text+" "+contentText(d.Content), contentText(c)) {
		d.Job.State = "failed"
		d.Job.Reason = "numbers_changed"
		d.Warnings = append(d.Warnings, "原文にない数値がAIの結果に含まれたため採用しませんでした。材料・時間・温度を確認してください")
		return nil
	}
	keptInput := false
	if strings.TrimSpace(c.Title) == "" {
		c.Title = d.Content.Title
	}
	if len(c.Ingredients) == 0 && len(d.Content.Ingredients) > 0 {
		c.Ingredients = d.Content.Ingredients
		keptInput = true
	}
	if len(c.Steps) == 0 && len(d.Content.Steps) > 0 {
		c.Steps = d.Content.Steps
		keptInput = true
	}
	d.Content = c
	d.Assessment = strings.TrimSpace(output.Assessment)
	d.Revision++
	var retained []string
	for _, w := range d.Warnings {
		if strings.Contains(w, "複数のレシピ") || strings.Contains(w, "字幕・") {
			retained = append(retained, w)
		}
	}
	d.Warnings = retained
	if keptInput {
		d.Warnings = append(d.Warnings, "AIが読み取れなかった項目は、入力済みの内容を残しました")
	}
	if Validate(c) != nil {
		d.Warnings = append(d.Warnings, "材料または手順が不足しています。原文にない内容は補っていません。取り込み元を確認して入力してから保存してください")
	}
	d.Warnings = append(d.Warnings, "AIで整形しました。分量・時間・温度と手順を原文で確認してから保存してください")
	return nil
}
func (s *Service) Action(ctx context.Context, id string, revision int, action string) (*Draft, error) {
	unlock := s.lock(id)
	defer unlock()
	d, e := s.read(id)
	if e != nil {
		return nil, e
	}
	if d.Revision != revision {
		return d, ErrConflict
	}
	if s.agent == nil && s.worker == nil {
		return d, errors.New("AI接続が未設定です")
	}
	if s.worker != nil {
		if d.Detached || d.SavedFile != "" || !agentclient.Local(d.Job) {
			return d, ErrConflict
		}
		d.Revision++
		if action == "retry" && d.Job.State == "failed" {
			return d, s.queue(d)
		}
		if action != "cancel" || !active(d) {
			return d, ErrConflict
		}
		d.Job.State = "cancelled"
		if e = s.write(d); e != nil {
			return nil, e
		}
		s.worker.Cancel(d.Job.ID)
		return d, nil
	}
	if agentclient.Local(d.Job) {
		return d, ErrConflict
	}
	if d.Pending {
		if e = s.submit(ctx, d); e != nil {
			return d, e
		}
	}
	if d.Job == nil {
		return d, errors.New("ジョブがありません")
	}
	j, e := s.agent.Action(ctx, d.Job.ID, action)
	if e != nil {
		return d, e
	}
	if j.ID != d.Job.ID {
		return d, errors.New("unexpected job ID")
	}
	d.Job = &j
	d.Revision++
	if e = s.apply(d); e != nil {
		return d, e
	}
	if e = s.write(d); e != nil {
		return nil, e
	}
	return d, nil
}
func (s *Service) Edit(id string, revision int, c Content) (*Draft, error) {
	unlock := s.lock(id)
	defer unlock()
	d, e := s.read(id)
	if e != nil {
		return nil, e
	}
	if d.Revision != revision || active(d) || d.SavedFile != "" {
		return d, ErrConflict
	}
	if e = validateContent(c, false); e != nil {
		return d, e
	}
	d.Content = c
	d.Revision++
	if e = s.write(d); e != nil {
		return nil, e
	}
	return d, nil
}
func (s *Service) Save(id string, revision int) (*Draft, error) {
	unlock := s.lock(id)
	defer unlock()
	d, e := s.read(id)
	if e != nil {
		return nil, e
	}
	if d.SavedFile != "" {
		return d, nil
	}
	if d.Revision != revision || active(d) {
		return d, ErrConflict
	}
	if e = Validate(d.Content); e != nil {
		return d, e
	}
	file := "imported/" + d.ID
	rec := recipe.Recipe{Meta: recipe.Meta{File: file, Title: d.Content.Title, Servings: d.Content.Servings, Source: d.Source.URL, SourceInfo: d.Source.Info}, Ingredients: d.Content.Ingredients, Steps: d.Content.Steps}
	if e = recipe.SaveImported(s.dir, d.ID, rec); e != nil {
		return d, e
	}
	d.SavedFile = file
	d.Revision++
	if e = s.write(d); e != nil {
		return nil, e
	}
	return d, nil
}
func Validate(c Content) error { return validateContent(c, true) }
func validateContent(c Content, complete bool) error {
	if complete && (strings.TrimSpace(c.Title) == "" || len(c.Ingredients) == 0 || len(c.Steps) == 0) {
		return errors.New("タイトル・材料・手順を入力してください")
	}
	if recipe.ValidateContent(c) != nil {
		return errors.New("タイトル・材料・手順を確認してください（材料100件、手順150件、1項目1行3000バイト以内）")
	}
	return nil
}

func contentText(c Content) string {
	parts := []string{c.Title, c.Servings}
	parts = append(parts, c.Ingredients...)
	parts = append(parts, c.Steps...)
	return strings.Join(parts, "\n")
}

var number = regexp.MustCompile(`[0-9]+(?:\.[0-9]+)?`)

func newNumbers(before, after string) bool {
	seen := map[string]bool{}
	for _, n := range number.FindAllString(norm.NFKC.String(before), -1) {
		seen[n] = true
	}
	for _, n := range number.FindAllString(norm.NFKC.String(after), -1) {
		if !seen[n] {
			return true
		}
	}
	return false
}

const Schema = `{"type":"object","additionalProperties":false,"required":["title","servings","ingredients","steps","assessment"],"properties":{"assessment":{"type":"string","maxLength":600},"title":{"type":"string","minLength":0,"maxLength":300},"servings":{"type":"string","maxLength":200},"ingredients":{"type":"array","minItems":0,"maxItems":100,"items":{"type":"string","minLength":1,"maxLength":1000}},"steps":{"type":"array","minItems":0,"maxItems":150,"items":{"type":"string","minLength":1,"maxLength":1000}}}}`
