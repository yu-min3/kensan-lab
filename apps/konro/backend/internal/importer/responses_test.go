package importer

import (
	"context"
	"encoding/json"
	syncatomic "sync/atomic"
	"testing"
	"time"

	"github.com/yu-min3/kensan-lab/apps/konro/backend/internal/agentclient"
)

const aiOutput = `{"title":"スープ","ingredients":["玉ねぎ"],"servings":"","steps":["煮る"],"assessment":"確認済み"}`

func awaitState(t *testing.T, s *Service, id, state string) *Draft {
	t.Helper()
	for i := 0; i < 200; i++ {
		d, e := s.Get(context.Background(), id)
		if e != nil {
			t.Fatal(e)
		}
		if d.Job != nil && d.Job.State == state {
			return d
		}
		time.Sleep(time.Millisecond * 10)
	}
	t.Fatal(state)
	return nil
}
func TestResponsesRecoverOnlyQueued(t *testing.T) {
	root := t.TempDir()
	s := New(root, nil)
	var ids []string
	for _, state := range []string{"queued", "running", "legacy"} {
		d, e := s.Create(context.Background(), "", "玉ねぎを煮る")
		if e != nil {
			t.Fatal(e)
		}
		d.Job = agentclient.NewAttempt()
		d.Job.State = state
		if state == "legacy" {
			d.Job.ID = "old"
			d.Job.State = "running"
		}
		if e = s.write(d); e != nil {
			t.Fatal(e)
		}
		ids = append(ids, d.ID)
	}
	var calls syncatomic.Int32
	s = New(root, nil)
	s.StartWorker(agentclient.NewWorker(func(context.Context, agentclient.Request) (json.RawMessage, error) {
		calls.Add(1)
		return json.RawMessage(aiOutput), nil
	}))
	d := awaitState(t, s, ids[0], "succeeded")
	if d.Content.Title != "スープ" || d.Revision != 2 {
		t.Fatal(d)
	}
	d = awaitState(t, s, ids[1], "failed")
	if d.Job.Reason != "outcome_unknown" {
		t.Fatal(d)
	}
	awaitState(t, s, ids[2], "running")
	if calls.Load() != 1 {
		t.Fatal(calls.Load())
	}
}
func TestResponsesImportCancelAndRetry(t *testing.T) {
	ctx := context.Background()
	s := New(t.TempDir(), nil)
	var calls syncatomic.Int32
	stopped := make(chan struct{})
	started := make(chan struct{})
	s.StartWorker(agentclient.NewWorker(func(ctx context.Context, r agentclient.Request) (json.RawMessage, error) {
		if calls.Add(1) == 1 {
			close(started)
			<-ctx.Done()
			close(stopped)
		}
		return json.RawMessage(aiOutput), nil
	}))
	d, e := s.Import(ctx, "", "玉ねぎを煮る")
	if e != nil || d.Job == nil {
		t.Fatal(d, e)
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("not started")
	}
	for i := 0; i < 3; i++ {
		awaitState(t, s, d.ID, "running")
	}
	cancelled, e := s.Action(ctx, d.ID, d.Revision, "cancel")
	if e != nil {
		t.Fatal(e)
	}
	select {
	case <-stopped:
	case <-time.After(time.Second):
		t.Fatal("still running")
	}
	again, e := s.Start(ctx, d.ID, cancelled.Revision, "steps")
	if e != nil || again.Job.ID == d.Job.ID {
		t.Fatal(e)
	}
	awaitState(t, s, d.ID, "succeeded")
	if calls.Load() != 2 {
		t.Fatal(calls.Load())
	}
}
