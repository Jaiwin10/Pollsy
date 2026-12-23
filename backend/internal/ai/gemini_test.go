package ai

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// A retired model (404) falls through to the next candidate, and the model
// that worked is remembered for the next call.
func TestFallsBackFromRetiredModel(t *testing.T) {
	var calls []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.URL.Path)
		if r.Header.Get("x-goog-api-key") != "k" {
			t.Error("key must be sent in the header")
		}
		if strings.Contains(r.URL.Path, "gemini-2.5-flash") {
			w.WriteHeader(404)
			_, _ = w.Write([]byte(`{"error":{"code":404,"message":"This model is no longer available to new users."}}`))
			return
		}
		_, _ = w.Write([]byte(`{"candidates":[{"content":{"parts":[{"text":"{\"ok\":true}"}]}}]}`))
	}))
	defer srv.Close()
	g := NewGemini("k", "gemini-2.5-flash")
	g.Base = srv.URL
	var out struct{ OK bool }
	if err := g.GenerateJSON(context.Background(), "s", "p", map[string]any{}, &out); err != nil || !out.OK {
		t.Fatalf("expected fallback success, got %v", err)
	}
	if !strings.Contains(calls[1], Fallbacks[0]) {
		t.Fatalf("second call should use %s, got %v", Fallbacks[0], calls)
	}
	calls = nil
	_ = g.GenerateJSON(context.Background(), "s", "p", map[string]any{}, &out)
	if len(calls) != 1 || !strings.Contains(calls[0], Fallbacks[0]) {
		t.Fatalf("working model should be tried first next time, got %v", calls)
	}
}

// Other errors (e.g. a bad key) are returned with Google's message, not retried.
func TestReportsOtherErrors(t *testing.T) {
	n := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n++
		w.WriteHeader(400)
		_, _ = w.Write([]byte(`{"error":{"code":400,"message":"API key not valid. Please pass a valid API key."}}`))
	}))
	defer srv.Close()
	g := NewGemini("bad", "gemini-3.8-flash")
	g.Base = srv.URL
	err := g.GenerateJSON(context.Background(), "s", "p", map[string]any{}, &struct{}{})
	var se *StatusError
	if !errors.As(err, &se) || se.Code != 400 || !strings.Contains(se.Msg, "API key not valid") || n != 1 {
		t.Fatalf("unexpected: %v (calls %d)", err, n)
	}
}

// Light thinking is requested first; a model that rejects the setting is
// retried without it, and thought parts are never parsed as the answer.
func TestThinkingFallbackAndThoughtParts(t *testing.T) {
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(b))
		if strings.Contains(string(b), "thinkingConfig") {
			w.WriteHeader(400)
			_, _ = w.Write([]byte(`{"error":{"code":400,"message":"Thinking level is not supported for this model."}}`))
			return
		}
		_, _ = w.Write([]byte(`{"candidates":[{"content":{"parts":[{"text":"draft…","thought":true},{"text":"{\"ok\":true}"}]}}]}`))
	}))
	defer srv.Close()
	g := NewGemini("k", "m1")
	g.Base = srv.URL
	var out struct{ OK bool }
	if err := g.GenerateJSON(context.Background(), "s", "p", map[string]any{}, &out); err != nil || !out.OK {
		t.Fatalf("got %v", err)
	}
	if len(bodies) != 2 || !strings.Contains(bodies[0], `"thinkingLevel":"low"`) || strings.Contains(bodies[1], "thinkingConfig") {
		t.Fatalf("unexpected request sequence: %v", bodies)
	}
}

// An overloaded model (503) is retried once, then the next model is used.
func TestOverloadedModelFallsThrough(t *testing.T) {
	RetryPause = 0
	var calls []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.URL.Path)
		if strings.Contains(r.URL.Path, "busy-model") {
			w.WriteHeader(503)
			_, _ = w.Write([]byte(`{"error":{"code":503,"message":"This model is currently experiencing high demand."}}`))
			return
		}
		_, _ = w.Write([]byte(`{"candidates":[{"content":{"parts":[{"text":"{\"ok\":true}"}]}}]}`))
	}))
	defer srv.Close()
	g := NewGemini("k", "busy-model")
	g.Base = srv.URL
	var out struct{ OK bool }
	if err := g.GenerateJSON(context.Background(), "s", "p", map[string]any{}, &out); err != nil || !out.OK {
		t.Fatalf("expected fallback after overload, got %v (calls %v)", err, calls)
	}
	if len(calls) != 3 || !strings.Contains(calls[2], Fallbacks[0]) {
		t.Fatalf("want 2 tries on busy model then %s, got %v", Fallbacks[0], calls)
	}
}

// A model that hangs doesn't hold the host up: the next one answers alongside it.
func TestSlowModelIsOvertaken(t *testing.T) {
	old := ModelPatience
	ModelPatience = 30 * time.Millisecond
	defer func() { ModelPatience = old }()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "slowpoke") {
			_, _ = io.ReadAll(r.Body)
			select {
			case <-r.Context().Done():
			case <-time.After(3 * time.Second):
			}
			return
		}
		_, _ = w.Write([]byte(`{"candidates":[{"content":{"parts":[{"text":"{\"ok\":true}"}]}}]}`))
	}))
	defer srv.Close()
	g := NewGemini("k", "slowpoke")
	g.Base = srv.URL
	var out struct{ OK bool }
	start := time.Now()
	if err := g.GenerateJSON(context.Background(), "s", "p", map[string]any{}, &out); err != nil || !out.OK {
		t.Fatalf("no answer: %v", err)
	}
	if d := time.Since(start); d > time.Second {
		t.Fatalf("waited %v for the slow model", d)
	}
}
