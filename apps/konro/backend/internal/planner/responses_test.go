package planner

import (
	"context"
	"encoding/json"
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
