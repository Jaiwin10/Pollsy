// Package ai is a minimal Google Gemini client that asks for structured JSON.
// AI is optional in Pollsy: with no API key every AI endpoint reports that the
// feature is off and the rest of the product works unchanged.
package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

var ErrDisabled = errors.New("ai disabled")

type Gemini struct {
	Key   string
	Model string
	HTTP  *http.Client
	Base  string

	mu      sync.Mutex
	working string // the model that last answered, tried first
}

// Fallbacks are tried, in order, when Google reports a model as retired or
// unknown. "gemini-flash-latest" is Google's alias for the current Flash model.
var Fallbacks = []string{"gemini-3.8-flash", "gemini-flash-latest", "gemini-flash-lite-latest"}

// StatusError is a non-200 reply from the Gemini API.
type StatusError struct {
	Code int
	Msg  string
}

func (e *StatusError) Error() string { return fmt.Sprintf("gemini status %d: %s", e.Code, e.Msg) }

func NewGemini(key, model string) *Gemini {
	return &Gemini{Key: key, Model: model, HTTP: &http.Client{Timeout: 90 * time.Second},
		Base: "https://generativelanguage.googleapis.com/v1beta"}
}

func (g *Gemini) Enabled() bool { return g != nil && g.Key != "" }

type part struct {
	Text    string `json:"text"`
	Thought bool   `json:"thought,omitempty"`
}
type content struct {
	Role  string `json:"role,omitempty"`
	Parts []part `json:"parts"`
}

// GenerateJSON sends a system instruction and prompt, constrains the reply to
// `schema` (an OpenAPI-style schema object) and decodes it into out.
func (g *Gemini) GenerateJSON(ctx context.Context, system, prompt string, schema map[string]any, out any) error {
	if !g.Enabled() {
		return ErrDisabled
	}
	g.mu.Lock()
	candidates := []string{}
	for _, m := range append([]string{g.working, g.Model}, Fallbacks...) {
		if m != "" && !contains(candidates, m) {
			candidates = append(candidates, m)
		}
	}
	g.mu.Unlock()
	// Ask the best model first. If it is refused we move on at once; if it is
	// merely slow, the next one starts alongside it and the first good answer wins.
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	type reply struct {
		model string
		raw   json.RawMessage
		err   error
	}
	replies := make(chan reply, len(candidates))
	started, waiting := 0, 0
	start := func() {
		if started == len(candidates) {
			return
		}
		m := candidates[started]
		started++
		waiting++
		go func() {
			var raw json.RawMessage
			err := g.tryModel(ctx, m, system, prompt, schema, &raw)
			replies <- reply{m, raw, err}
		}()
	}
	start()
	hedge := time.NewTicker(ModelPatience)
	defer hedge.Stop()
	var err error
	for waiting > 0 {
		select {
		case <-hedge.C:
			start()
		case r := <-replies:
			waiting--
			if r.err == nil {
				if r.err = json.Unmarshal(r.raw, out); r.err == nil {
					g.mu.Lock()
					g.working = r.model
					g.mu.Unlock()
					return nil
				}
			}
			err = r.err
			var se *StatusError
			retired := errors.As(err, &se) && (se.Code == http.StatusNotFound || strings.Contains(strings.ToLower(se.Msg), "no longer available"))
			if !retired && !(se != nil && overloaded(se.Code)) {
				return err
			}
			start()
		}
	}
	return err
}

// ModelPatience is how long to wait on one model before also asking the next.
var ModelPatience = 6 * time.Second

// tryModel asks one model, adapting to a rejected thinking setting and giving
// an overloaded model one more chance after a short pause.
func (g *Gemini) tryModel(ctx context.Context, model, system, prompt string, schema map[string]any, out any) error {
	// Light reasoning first (much faster); if the model rejects the setting, retry without it.
	err := g.generate(ctx, model, system, prompt, schema, out, true)
	var se *StatusError
	if errors.As(err, &se) && se.Code == http.StatusBadRequest && strings.Contains(strings.ToLower(se.Msg), "think") {
		err = g.generate(ctx, model, system, prompt, schema, out, false)
	}
	if errors.As(err, &se) && err != nil && overloaded(se.Code) {
		select {
		case <-ctx.Done():
			return err
		case <-time.After(RetryPause):
		}
		return g.generate(ctx, model, system, prompt, schema, out, true)
	}
	return err
}

// RetryPause is how long to wait before retrying an overloaded model.
var RetryPause = 1500 * time.Millisecond

func overloaded(code int) bool {
	return code == http.StatusServiceUnavailable || code == http.StatusTooManyRequests || code == http.StatusInternalServerError
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}

func (g *Gemini) generate(ctx context.Context, model, system, prompt string, schema map[string]any, out any, fast bool) error {
	cfg := map[string]any{
		"responseMimeType": "application/json",
		"responseSchema":   schema,
		"temperature":      0.6,
	}
	if fast {
		cfg["thinkingConfig"] = map[string]any{"thinkingLevel": "low"}
	}
	body := map[string]any{
		"systemInstruction": content{Parts: []part{{Text: system}}},
		"contents":          []content{{Role: "user", Parts: []part{{Text: prompt}}}},
		"generationConfig":  cfg,
	}
	b, _ := json.Marshal(body)
	url := fmt.Sprintf("%s/models/%s:generateContent", g.Base, model)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-goog-api-key", g.Key)
	resp, err := g.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("gemini request: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if resp.StatusCode != http.StatusOK {
		msg := strings.TrimSpace(string(raw))
		if len(msg) > 300 {
			msg = msg[:300]
		}
		var e struct {
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(raw, &e) == nil && e.Error.Message != "" {
			msg = e.Error.Message
		}
		return &StatusError{Code: resp.StatusCode, Msg: msg}
	}
	var r struct {
		Candidates []struct {
			Content      content `json:"content"`
			FinishReason string  `json:"finishReason"`
		} `json:"candidates"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return fmt.Errorf("gemini decode: %w", err)
	}
	if len(r.Candidates) == 0 || len(r.Candidates[0].Content.Parts) == 0 {
		return errors.New("gemini returned no content")
	}
	var text strings.Builder
	for _, p := range r.Candidates[0].Content.Parts {
		if p.Thought {
			continue
		}
		text.WriteString(p.Text)
	}
	if err := json.Unmarshal([]byte(text.String()), out); err != nil {
		return fmt.Errorf("gemini JSON: %w", err)
	}
	return nil
}
