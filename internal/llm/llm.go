// Package llm is a minimal OpenAI-compatible Chat Completions client with tool calling
// and provider fallback (primary first, backups when the primary fails).
package llm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"sync"
	"time"

	"digitalmechanic/internal/config"
)

type FunctionCall struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type ToolCall struct {
	ID       string       `json:"id"`
	Type     string       `json:"type"`
	Function FunctionCall `json:"function"`
}

type Message struct {
	Role       string     `json:"role"`
	Content    string     `json:"content"`
	ToolCalls  []ToolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
}

type FunctionDef struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Parameters  map[string]any `json:"parameters"`
}

type Tool struct {
	Type     string      `json:"type"`
	Function FunctionDef `json:"function"`
}

type Request struct {
	Messages []Message
	Tools    []Tool
	// ForceTool, when set, requires the model to call this tool on this step.
	ForceTool   string
	MaxTokens   int
	Temperature float64
	// Tag names the agent step in the call log (vehicle, check, action, step).
	Tag string
}

// Usage is the token count reported by the provider for one call.
type Usage struct {
	In  int `json:"prompt_tokens"`
	Out int `json:"completion_tokens"`
}

type Response struct {
	Message  Message
	Provider string
	Model    string
	Elapsed  time.Duration
	Usage    Usage
}

type Client struct {
	providers []config.Provider
	http      *http.Client

	logMu  sync.Mutex
	logOut *os.File
}

// LogTo appends one JSON line per model call to path: step tag, model, tokens, latency, tools chosen.
// The log is the basis for cost estimates and for reviewing how the agent reached an answer.
func (c *Client) LogTo(path string) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	c.logOut = f
	return nil
}

func (c *Client) logCall(req Request, resp Response) {
	if c.logOut == nil {
		return
	}
	var tools []string
	for _, t := range resp.Message.ToolCalls {
		tools = append(tools, t.Function.Name)
	}
	line, _ := json.Marshal(map[string]any{
		"time": time.Now().Format(time.RFC3339), "tag": req.Tag, "provider": resp.Provider, "model": resp.Model,
		"tokens_in": resp.Usage.In, "tokens_out": resp.Usage.Out, "ms": resp.Elapsed.Milliseconds(),
		"tools": tools, "answer_chars": len([]rune(resp.Message.Content)),
	})
	c.logMu.Lock()
	defer c.logMu.Unlock()
	c.logOut.Write(append(line, '\n'))
}

func New(providers []config.Provider) *Client {
	return &Client{providers: providers, http: &http.Client{Timeout: 90 * time.Second}}
}

func (c *Client) Configured() bool { return len(c.providers) > 0 }

func (c *Client) Providers() []string {
	var out []string
	for _, p := range c.providers {
		out = append(out, p.Name+":"+p.Model)
	}
	return out
}

// Chat sends the request to the first provider that answers successfully.
func (c *Client) Chat(ctx context.Context, req Request) (Response, error) {
	if len(c.providers) == 0 {
		return Response{}, errors.New("LLM не настроен: задайте LLM_BASE_URL, LLM_API_KEY, LLM_MODEL в .env")
	}
	var errs []error
	for _, p := range c.providers {
		for attempt := 0; attempt < 2; attempt++ {
			resp, retry, err := c.call(ctx, p, req)
			if err == nil {
				c.logCall(req, resp)
				return resp, nil
			}
			errs = append(errs, fmt.Errorf("%s: %w", p.Name, err))
			log.Printf("llm %s attempt %d failed: %v", p.Name, attempt+1, err)
			if !retry || ctx.Err() != nil {
				break
			}
			time.Sleep(time.Duration(attempt+1) * 700 * time.Millisecond)
		}
	}
	return Response{}, errors.Join(errs...)
}

func (c *Client) call(ctx context.Context, p config.Provider, req Request) (Response, bool, error) {
	body := map[string]any{
		"model":       p.Model,
		"messages":    req.Messages,
		"temperature": req.Temperature,
	}
	if req.MaxTokens > 0 {
		body["max_tokens"] = req.MaxTokens
	}
	if len(req.Tools) > 0 {
		body["tools"] = req.Tools
		if req.ForceTool != "" {
			body["tool_choice"] = map[string]any{"type": "function", "function": map[string]string{"name": req.ForceTool}}
		}
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return Response{}, false, err
	}
	start := time.Now()
	hreq, err := http.NewRequestWithContext(ctx, http.MethodPost, p.BaseURL+"/chat/completions", bytes.NewReader(payload))
	if err != nil {
		return Response{}, false, err
	}
	hreq.Header.Set("Authorization", "Bearer "+p.APIKey)
	hreq.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(hreq)
	if err != nil {
		return Response{}, true, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		retry := resp.StatusCode == 429 || resp.StatusCode >= 500 || resp.StatusCode == 404
		return Response{}, retry, fmt.Errorf("HTTP %d: %s", resp.StatusCode, truncate(string(data), 300))
	}
	var out struct {
		Choices []struct {
			Message struct {
				Role      string     `json:"role"`
				Content   *string    `json:"content"`
				ToolCalls []ToolCall `json:"tool_calls"`
			} `json:"message"`
		} `json:"choices"`
		Usage Usage `json:"usage"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return Response{}, true, fmt.Errorf("decode: %w", err)
	}
	if len(out.Choices) == 0 {
		return Response{}, true, errors.New("empty choices")
	}
	m := out.Choices[0].Message
	msg := Message{Role: "assistant", ToolCalls: m.ToolCalls}
	if m.Content != nil {
		msg.Content = *m.Content
	}
	for i := range msg.ToolCalls {
		if msg.ToolCalls[i].Type == "" {
			msg.ToolCalls[i].Type = "function"
		}
	}
	return Response{Message: msg, Provider: p.Name, Model: p.Model, Elapsed: time.Since(start), Usage: out.Usage}, false, nil
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}
