package planner

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"strings"

	"github.com/yu-min3/kensan-lab/apps/konro/backend/internal/agentclient"
	"github.com/yu-min3/kensan-lab/apps/konro/backend/internal/mealfeedback"
)

func (s *Service) StartWorker(w *agentclient.Worker) {
	s.worker = w
	paths, _ := filepath.Glob(filepath.Join(s.dir, "*.json"))
	for _, path := range paths {
		p, e := s.read(strings.TrimSuffix(filepath.Base(path), ".json"))
		if e == nil && p.Mode == "ai" && agentclient.Local(p.Job) {
			s.schedule(p)
		}
	}
}

// Candidate IDs are local to one request. Fixed dishes survive truncation;
// excluded dishes have already been removed by Candidates.
func menuRequest(p *Proposal) (agentclient.Request, map[string]string, error) {
	c := p.Conditions
	var prefs mealfeedback.Preferences
	var policy Policy
	for _, pair := range []struct{ src, dst any }{{p.Preferences, &prefs}, {p.Policy, &policy}} {
		b, err := json.Marshal(pair.src)
		if err != nil || json.Unmarshal(b, pair.dst) != nil {
			return agentclient.Request{}, nil, ErrInvalid
		}
	}
	ranked := Rank(c, p.Candidates, policy)
	const limit = 40
	var selected []Candidate
	files := map[string]string{}
	var fixed []string
	for _, required := range []bool{true, false} {
		for _, item := range ranked {
			if len(selected) >= limit {
				break
			}
			file := item.Recipe.File
			if contains(c.Fixed, file) != required {
				continue
			}
			alias := fmt.Sprintf("r%d", len(selected)+1)
			files[alias] = file
			if required {
				fixed = append(fixed, alias)
			}
			item.Recipe.File = alias
			selected = append(selected, item)
		}
	}
	if len(fixed) != len(c.Fixed) || len(selected) < c.Count {
		return agentclient.Request{}, nil, ErrInvalid
	}
	c.Fixed, c.Omit = fixed, nil
	return TextRequest(p.Job.ID, c, selected, prefs.Notes, nil), files, nil
}

func restoreMenuFiles(raw json.RawMessage, files map[string]string) (json.RawMessage, error) {
	var output struct {
		Interpretation string `json:"interpretation"`
		Menus          []Menu `json:"menus"`
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&output) != nil || dec.Decode(new(any)) != io.EOF {
		return nil, ErrInvalid
	}
	for _, menu := range output.Menus {
		for i, pick := range menu.Picks {
			file, ok := files[pick.File]
			if !ok {
				return nil, ErrInvalid
			}
			menu.Picks[i].File = file
		}
	}
	return json.Marshal(output)
}

func (s *Service) queue(p *Proposal) error {
	p.Pending = false
	p.Job = agentclient.NewAttempt()
	p.Error = ""
	p.Menus = nil
	if err := s.write(p); err != nil {
		return err
	}
	s.schedule(p)
	return nil
}

func (s *Service) schedule(p *Proposal) {
	if p.Job.State != "running" && p.Job.State != "queued" {
		return
	}
	id, rev := p.ID, p.Revision
	var files map[string]string
	s.worker.Schedule(*p.Job, func() (agentclient.Request, error) {
		req, mapping, err := menuRequest(p)
		files = mapping
		return req, err
	}, func(previous string, next agentclient.Job) (bool, error) {
		s.mu.Lock()
		defer s.mu.Unlock()
		current, e := s.read(id)
		if e != nil {
			return false, e
		}
		if current.Revision != rev || current.Job == nil || current.Job.ID != next.ID || current.Job.State != previous {
			return false, nil
		}
		current.Job = &next
		if next.State != "running" {
			if next.State == "succeeded" {
				next.Output, e = restoreMenuFiles(next.Output, files)
				if e != nil {
					next.State, next.Reason = "failed", "invalid_output"
				} else {
					s.apply(current)
				}
			}
			next.Output = nil
			current.Revision++
		}
		return true, s.write(current)
	})
}
