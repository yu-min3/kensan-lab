package agentclient

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func mockResponses(t *testing.T, h http.HandlerFunc) *Responses {
	t.Helper()
	server := httptest.NewServer(h)
	t.Cleanup(server.Close)
	c := NewResponses()
	c.endpoint = server.URL + "/v1/responses"
	c.tokenFile = filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(c.tokenFile, []byte("first"), 0600); err != nil {
		t.Fatal(err)
	}
	return c
}

func sampleRequest() Request {
	return Request{Profile: "text", Prompt: "test", Input: map[string]string{"text": "test"}, OutputSchema: json.RawMessage(`{"type":"object","properties":{},"additionalProperties":false,"required":[]}`), IdempotencyKey: "internal-only"}
}

const completed = `{"status":"completed","output":[{"type":"message","status":"completed","role":"assistant","content":[{"type":"output_text","text":"{}"}]}]}`

func TestResponsesContract(t *testing.T) {
	var calls atomic.Int32
	c := mockResponses(t, func(w http.ResponseWriter, r *http.Request) {
		token := "first"
		if calls.Add(1) > 1 {
			token = "second"
		}
		if r.Method != "POST" || r.URL.Path != "/v1/responses" || r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("request")
		}
		var v map[string]any
		if json.NewDecoder(r.Body).Decode(&v) != nil || v["store"] != false || v["model"] != "lab-small" || v["input"] != `{"text":"test"}` || v["idempotency_key"] != nil {
			t.Error("payload")
		}
		format := v["text"].(map[string]any)["format"].(map[string]any)
		if format["type"] != "json_schema" || format["strict"] != true || format["schema"] == nil {
			t.Error("format")
		}
		w.Write([]byte(completed))
	})
	for i := 0; i < 2; i++ {
		out, err := c.Run(context.Background(), sampleRequest())
		if err != nil || string(out) != "{}" {
			t.Fatal(err)
		}
		if err := os.WriteFile(c.tokenFile, []byte("second"), 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestResponsesFailClosed(t *testing.T) {
	for _, v := range []struct {
		status int
		body   string
	}{
		{403, "private"}, {429, "private"}, {502, "private"}, {307, "private"},
		{200, strings.Replace(completed, "completed", "incomplete", 1)},
		{200, strings.Replace(completed, "output_text", "refusal", 1)},
		{200, strings.Replace(completed, "{}", "[]", 1)},
		{200, completed + strings.Repeat(" ", 1<<20)},
	} {
		var calls atomic.Int32
		c := mockResponses(t, func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			w.Header().Set("Location", "/redirect")
			w.WriteHeader(v.status)
			w.Write([]byte(v.body))
		})
		_, err := c.Run(context.Background(), sampleRequest())
		if err == nil || strings.Contains(err.Error(), "private") || calls.Load() != 1 {
			t.Fatalf("status %d: %v", v.status, err)
		}
	}
}
func TestResponsesInterrupted(t *testing.T) {
	for _, partial := range []bool{true, false} {
		var calls atomic.Int32
		c := mockResponses(t, func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			if partial {
				w.Write([]byte("{"))
				w.(http.Flusher).Flush()
			}
			time.Sleep(180 * time.Millisecond)
		})
		c.http.Timeout = 100 * time.Millisecond
		if _, err := c.Run(context.Background(), sampleRequest()); !errors.Is(err, ErrUnknownOutcome) || calls.Load() != 1 {
			t.Fatal(err)
		}
	}
}
