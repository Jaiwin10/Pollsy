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
	"time"
)

var ErrDisabled = errors.New("ai disabled")

type Gemini struct {
	Key   string
	Model string
	HTTP  *http.Client
	Base  string
}

func NewGemini(key, model string) *Gemini {
	return &Gemini{Key: key, Model: model, HTTP: &http.Client{Timeout: 45 * time.Second},
		Base: "https://generativelanguage.googleapis.com/v1beta"}
}

func (g *Gemini) Enabled() bool { return g != nil && g.Key != "" }

type part struct {
	Text string `json:"text"`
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
	body := map[string]any{
		"systemInstruction": content{Parts: []part{{Text: system}}},
		"contents":          []content{{Role: "user", Parts: []part{{Text: prompt}}}},
		"generationConfig": map[string]any{
			"responseMimeType": "application/json",
			"responseSchema":   schema,
			"temperature":      0.6,
		},
	}
	b, _ := json.Marshal(body)
	url := fmt.Sprintf("%s/models/%s:generateContent", g.Base, g.Model)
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
		return fmt.Errorf("gemini status %d: %s", resp.StatusCode, msg)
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
		text.WriteString(p.Text)
	}
	if err := json.Unmarshal([]byte(text.String()), out); err != nil {
		return fmt.Errorf("gemini JSON: %w", err)
	}
	return nil
}
