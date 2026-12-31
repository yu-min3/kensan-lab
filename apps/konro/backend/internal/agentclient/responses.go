package agentclient

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"
)

// Responses performs one inference. The caller owns persistence and explicit
// retries. A missing response is not proof that the request was never billed.
type Responses struct {
	endpoint  string
	tokenFile string
	http      *http.Client
}

func NewResponses() *Responses {
	return &Responses{
		endpoint:  "http://ai-router.ai-gateway-lab.svc.cluster.local:8080/v1/responses",
		tokenFile: "/identity/token",
		http:      &http.Client{Timeout: 90 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}
}

var ErrUnknownOutcome = errors.New("推論結果を確認できません。自動再送は行いません")
var errInvalidResponse = errors.New("推論の応答形式が不正です")

func (c *Responses) Run(ctx context.Context, in Request) (json.RawMessage, error) {
	input, err := json.Marshal(in.Input)
	if err != nil || len(input) > 192<<10 || in.Profile != "text" || !json.Valid(in.OutputSchema) {
		return nil, errors.New("推論の入力形式かサイズを確認してください")
	}
	payload, err := json.Marshal(map[string]any{
		"model": "lab-small", "input": string(input), "instructions": in.Prompt, "store": false, "max_output_tokens": 4096,
		"text": map[string]any{"format": map[string]any{"type": "json_schema", "name": "konro", "strict": true, "schema": in.OutputSchema}},
	})
	if err != nil {
		return nil, errInvalidResponse
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, errors.New("推論の接続先が不正です")
	}
	// Reopen the projected token on each call so rotations take effect.
	token, err := os.ReadFile(c.tokenFile)
	if err != nil || len(token) > 16384 || strings.TrimSpace(string(token)) == "" {
		return nil, errors.New("推論用の認証情報を取得できません")
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(token)))
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, ErrUnknownOutcome
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("推論ゲートウェイの応答 HTTP %d", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, (1<<20)+1))
	if err != nil {
		return nil, ErrUnknownOutcome
	}
	if len(b) > 1<<20 {
		return nil, errInvalidResponse
	}
	var result struct {
		Status string
		Usage  struct {
			Input  int `json:"input_tokens"`
			Output int `json:"output_tokens"`
		}
		Output []struct {
			Type, Role, Status string
			Content            []struct{ Type, Text string }
		}
	}
	if json.Unmarshal(b, &result) != nil || result.Status != "completed" {
		return nil, errInvalidResponse
	}
	var value json.RawMessage
	for _, item := range result.Output {
		if item.Type == "reasoning" {
			continue
		}
		if item.Type != "message" || item.Role != "assistant" || item.Status != "completed" || len(item.Content) != 1 || value != nil {
			return nil, errInvalidResponse
		}
		part := item.Content[0]
		if part.Type == "refusal" {
			return nil, errors.New("推論が拒否されました")
		}
		value = json.RawMessage(strings.TrimSpace(part.Text))
		if part.Type != "output_text" || !json.Valid(value) || value[0] != '{' {
			return nil, errInvalidResponse
		}
	}
	if value == nil {
		return nil, errInvalidResponse
	}
	slog.Info("konro model usage", "model", "lab-small", "input_tokens", result.Usage.Input, "output_tokens", result.Usage.Output)
	return value, nil
}
