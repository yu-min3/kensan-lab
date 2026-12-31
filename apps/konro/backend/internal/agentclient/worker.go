package agentclient

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"time"
)

// Worker is shared by the two Konro services in one replica. The existing
// draft/proposal file is the only durable state. Never hold its lock over HTTP.
type Worker struct {
	run    func(context.Context, Request) (json.RawMessage, error)
	slot   chan struct{}
	active sync.Map
}

func NewWorker(run func(context.Context, Request) (json.RawMessage, error)) *Worker {
	return &Worker{run: run, slot: make(chan struct{}, 1)}
}
func stamp() string { return time.Now().UTC().Format(time.RFC3339Nano) }
func NewAttempt() *Job {
	var id [16]byte
	rand.Read(id[:])
	return &Job{ID: "responses-" + hex.EncodeToString(id[:]), State: "queued", CreatedAt: stamp()}
}
func Local(j *Job) bool { return j != nil && strings.HasPrefix(j.ID, "responses-") }
func (w *Worker) Cancel(id string) {
	if v, ok := w.active.Load(id); ok {
		v.(context.CancelFunc)()
	}
}

// Persist is a compare-and-set under the service lock. It rejects stale
// revisions, replaced attempts and cancelled work. Persist running BEFORE I/O.
type Persist func(previous string, next Job) (bool, error)

func (w *Worker) Schedule(job Job, build func() (Request, error), persist Persist) {
	if !Local(&job) {
		return
	}
	if job.State == "running" {
		job.State, job.Reason, job.UpdatedAt = "failed", "outcome_unknown", stamp()
		if _, err := persist("running", job); err != nil {
			slog.Error("recovery failed", "attempt", job.ID)
		}
		return
	}
	if job.State != "queued" {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	if _, loaded := w.active.LoadOrStore(job.ID, cancel); loaded {
		cancel()
		return
	}
	go func() {
		defer cancel()
		defer w.active.Delete(job.ID)
		select {
		case w.slot <- struct{}{}:
			defer func() { <-w.slot }()
		case <-ctx.Done():
			return
		}
		if ctx.Err() != nil {
			return
		}
		job.State, job.UpdatedAt = "running", stamp()
		ok, err := persist("queued", job)
		if err != nil {
			slog.Error("cannot claim attempt", "attempt", job.ID)
		}
		if err != nil || !ok || ctx.Err() != nil {
			return
		}
		start := time.Now()
		req, err := build()
		if err == nil {
			job.Output, err = w.run(ctx, req)
		}
		if ctx.Err() != nil {
			return
		}
		job.State = "succeeded"
		if err != nil {
			job.State, job.Reason = "failed", "inference_failed"
			if errors.Is(err, ErrUnknownOutcome) {
				job.Reason = "outcome_unknown"
			}
		}
		job.UpdatedAt = stamp()
		applied, err := persist("running", job)
		slog.Info("konro inference", "attempt", job.ID, "elapsed_ms", time.Since(start).Milliseconds(), "state", job.State, "persisted", applied && err == nil)
	}()
}
