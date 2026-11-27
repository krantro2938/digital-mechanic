package rag

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"sync"
	"time"
)

// Gemini embeds text with the Gemini API (batchEmbedContents).
type Gemini struct {
	APIKey string
	Model  string
	Dim    int
	http   *http.Client
	mu     sync.Mutex
	cache  map[string][]float32
}

func NewGemini(apiKey, model string) *Gemini {
	return &Gemini{APIKey: apiKey, Model: model, Dim: 768, http: &http.Client{Timeout: 30 * time.Second}, cache: map[string][]float32{}}
}

func (g *Gemini) EmbedQuery(ctx context.Context, text string) ([]float32, error) {
	g.mu.Lock()
	if v, ok := g.cache[text]; ok {
		g.mu.Unlock()
		return v, nil
	}
	g.mu.Unlock()
	vs, err := g.Embed(ctx, []string{text}, "RETRIEVAL_QUERY")
	if err != nil {
		return nil, err
	}
	g.mu.Lock()
	g.cache[text] = vs[0]
	g.mu.Unlock()
	return vs[0], nil
}

// Embed returns unit-normalised vectors for up to 100 texts.
func (g *Gemini) Embed(ctx context.Context, texts []string, task string) ([][]float32, error) {
	type part struct {
		Text string `json:"text"`
	}
	type req struct {
		Model   string `json:"model"`
		Content struct {
			Parts []part `json:"parts"`
		} `json:"content"`
		TaskType             string `json:"taskType"`
		OutputDimensionality int    `json:"outputDimensionality"`
	}
	var body struct {
		Requests []req `json:"requests"`
	}
	for _, t := range texts {
		r := req{Model: "models/" + g.Model, TaskType: task, OutputDimensionality: g.Dim}
		r.Content.Parts = []part{{Text: t}}
		body.Requests = append(body.Requests, r)
	}
	payload, _ := json.Marshal(body)
	url := fmt.Sprintf("https://generativelanguage.googleapis.com/v1beta/models/%s:batchEmbedContents", g.Model)
	hreq, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	hreq.Header.Set("x-goog-api-key", g.APIKey)
	hreq.Header.Set("Content-Type", "application/json")
	resp, err := g.http.Do(hreq)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 {
		return nil, &HTTPError{Status: resp.StatusCode, Body: string(data)}
	}
	var out struct {
		Embeddings []struct {
			Values []float32 `json:"values"`
		} `json:"embeddings"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, err
	}
	if len(out.Embeddings) != len(texts) {
		return nil, fmt.Errorf("gemini returned %d embeddings for %d texts", len(out.Embeddings), len(texts))
	}
	vecs := make([][]float32, len(texts))
	for i, e := range out.Embeddings {
		vecs[i] = normalize(e.Values)
	}
	return vecs, nil
}

type HTTPError struct {
	Status int
	Body   string
}

func (e *HTTPError) Error() string {
	b := e.Body
	if len(b) > 300 {
		b = b[:300]
	}
	return fmt.Sprintf("gemini HTTP %d: %s", e.Status, b)
}

func normalize(v []float32) []float32 {
	var s float64
	for _, x := range v {
		s += float64(x) * float64(x)
	}
	n := float32(math.Sqrt(s))
	if n == 0 {
		return v
	}
	out := make([]float32, len(v))
	for i, x := range v {
		out[i] = x / n
	}
	return out
}
