package planner

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/yu-min3/kensan-lab/apps/konro/backend/internal/agentclient"
	"github.com/yu-min3/kensan-lab/apps/konro/backend/internal/mealplan"
)

func TestResponsesMenuAliasesAndRetry(t *testing.T) {
	root := fixture(t)
	s := New(root, nil, mealplan.New(root))
	var calls atomic.Int32
	s.StartWorker(agentclient.NewWorker(func(ctx context.Context, r agentclient.Request) (json.RawMessage, error) {
		b, _ := json.Marshal(r.Input)
		if strings.Contains(string(b), "hidden-file") || !strings.Contains(string(b), `"fixed":["r1"]`) {
			t.Error("conditions")
		}
		if calls.Add(1) == 1 {
			return json.RawMessage(`{"interpretation":"x","menus":[{"picks":[{"file":"1"}]}]}`), nil
		}
		return json.RawMessage(`{"interpretation":"x","menus":[{"picks":[{"file":"r1"},{"file":"r2"}]}]}`), nil
	}))
	ctx := context.Background()
	c := Conditions{Count: 2, Side: 2, Fixed: []string{"1"}, Omit: []string{"hidden-file"}}
	p, e := s.Create(ctx, c, "ai")
	if e != nil {
		t.Fatal(e)
	}
	wait := func(state string) {
		t.Helper()
		for i := 0; i < 200; i++ {
			p, e = s.Get(ctx, p.ID)
			if e != nil {
				t.Fatal(e)
			}
			if p.State == state {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal(p.State, state)
	}
	wait("failed")
	if p.Job.Reason != "invalid_output" {
		t.Fatal(p.Job)
	}
	id := p.Job.ID
	p, e = s.Action(ctx, p.ID, p.Revision, "retry")
	if e != nil || p.Job.ID == id {
		t.Fatal(e)
	}
	wait("succeeded")
	if p.Menus[0].Picks[0].File != "1" || calls.Load() != 2 {
		t.Fatal(p.Menus)
	}
}

func TestResponsesIgnoresLegacyActiveProposals(t *testing.T) {
	for _, state := range []string{"queued", "waiting", "running", "pending"} {
		t.Run(state, func(t *testing.T) {
			ctx := context.Background()
			root := fixture(t)
			plans := mealplan.New(root)
			old := New(root, &fakeAgent{}, plans)
			c := Conditions{Count: 2, Side: 2}
			legacy, err := old.Create(ctx, c, "ai")
			if err != nil {
				t.Fatal(err)
			}
			if state == "pending" {
				legacy.Job = nil
				legacy.Pending = true
			} else {
				legacy.Job.State = state
			}
			if err := old.write(legacy); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(root, "menu-proposals", legacy.ID+".json")
			before, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			s := New(root, nil, plans)
			var calls atomic.Int32
			s.StartWorker(agentclient.NewWorker(func(context.Context, agentclient.Request) (json.RawMessage, error) {
				calls.Add(1)
				return json.RawMessage(`{"interpretation":"ok","menus":[{"picks":[{"file":"r1"},{"file":"r2"}]}]}`), nil
			}))
			active, err := s.Active(ctx)
			if err != nil || len(active) != 0 {
				t.Fatalf("legacy blocks new requests: %d %v", len(active), err)
			}
			view, err := s.Get(ctx, legacy.ID)
			if err != nil || view.State != "unavailable" || view.Pending || view.Error == "" {
				t.Fatal("legacy polling did not stop")
			}
			if calls.Load() != 0 {
				t.Fatal("legacy request replayed")
			}
			current, err := s.Create(ctx, c, "ai")
			if err != nil || current.ID == legacy.ID || !agentclient.Local(current.Job) {
				t.Fatalf("same conditions reused old job: %v", err)
			}
			for i := 0; i < 200; i++ {
				current, err = s.Get(ctx, current.ID)
				if err != nil {
					t.Fatal(err)
				}
				if current.State == "succeeded" {
					break
				}
				time.Sleep(10 * time.Millisecond)
			}
			if current.State != "succeeded" || calls.Load() != 1 {
				t.Fatal("new proposal not completed exactly once")
			}
			stored, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(before, stored) {
				t.Fatal("legacy file changed")
			}
		})
	}
}
