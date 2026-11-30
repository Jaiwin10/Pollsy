package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/Jaiwin10/pollsy/backend/internal/config"
	"github.com/Jaiwin10/pollsy/backend/internal/live"
	"github.com/Jaiwin10/pollsy/backend/internal/service"
	"github.com/Jaiwin10/pollsy/backend/internal/store"
	"github.com/Jaiwin10/pollsy/backend/internal/ws"
)

func getenv(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

type harness struct {
	srv  *httptest.Server
	host *http.Client
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	st, err := store.Connect(ctx, getenv("TEST_MONGO_URI", "mongodb://127.0.0.1:27017/?replicaSet=rs0"), fmt.Sprintf("pollsy_apitest_%d", time.Now().UnixNano()))
	if err != nil {
		cancel()
		t.Skipf("mongo unavailable: %v", err)
	}
	lv, err := live.Connect(ctx, getenv("TEST_REDIS_URL", "redis://127.0.0.1:6379/9"))
	if err != nil {
		cancel()
		t.Skipf("redis unavailable: %v", err)
	}
	cfg := config.Config{Env: "test", JWTSecret: "test-secret-test-secret-test-secret!!", SessionTTL: time.Hour,
		AllowedOrigins: []string{"http://app.test"}, RLAPIPerMin: 100000, RLAuthPerMin: 100000, RLJoinPerMin: 100000,
		RLVotePer10s: 1000, RLReactPer5s: 1000, RLAskPerMin: 1000}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	svc := service.New(cfg, st, lv, log)
	hub := ws.NewHub(svc)
	go hub.Run(ctx)
	srv := httptest.NewServer(New(cfg, svc, hub, log).Router())
	t.Cleanup(func() {
		srv.Close()
		cancel()
		_ = st.DB.Drop(context.Background())
	})
	jar, _ := cookiejar.New(nil)
	return &harness{srv: srv, host: &http.Client{Jar: jar}}
}

func (h *harness) do(t *testing.T, c *http.Client, method, path string, body any, hdr ...string) (int, map[string]any) {
	t.Helper()
	var r io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		r = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, h.srv.URL+path, r)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	out := map[string]any{}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func get(m map[string]any, path ...string) any {
	var cur any = m
	for _, p := range path {
		mm, ok := cur.(map[string]any)
		if !ok {
			return nil
		}
		cur = mm[p]
	}
	return cur
}

func TestAuthAndGuards(t *testing.T) {
	h := newHarness(t)
	anon := &http.Client{}
	if code, _ := h.do(t, anon, "GET", "/api/rooms", nil); code != 401 {
		t.Fatalf("rooms without auth = %d", code)
	}
	if code, _ := h.do(t, anon, "POST", "/api/auth/register", map[string]any{"name": "A", "email": "a@b.co", "password": "longenough", "admin": true}); code != 400 {
		t.Fatalf("unknown field should be rejected, got %d", code)
	}
	if code, body := h.do(t, h.host, "POST", "/api/auth/register", map[string]any{"name": "Ada", "email": "ada@b.co", "password": "longenough"}); code != 201 {
		t.Fatalf("register = %d %v", code, body)
	}
	if code, body := h.do(t, h.host, "GET", "/api/auth/me", nil); code != 200 || get(body, "user", "email") != "ada@b.co" {
		t.Fatalf("me = %d %v", code, body)
	}
	if _, body := h.do(t, h.host, "GET", "/api/auth/me", nil); get(body, "user", "passwordHash") != nil {
		t.Fatal("password hash leaked")
	}
	if code, _ := h.do(t, h.host, "POST", "/api/rooms", map[string]any{"title": "Evil"}, "Origin", "https://evil.example"); code != 403 {
		t.Fatalf("cross-site POST = %d, want 403", code)
	}
	req, _ := http.NewRequest("POST", h.srv.URL+"/api/rooms", strings.NewReader("title=x"))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, _ := h.host.Do(req)
	if resp.StatusCode != 415 {
		t.Fatalf("form POST = %d, want 415", resp.StatusCode)
	}
	big := strings.Repeat("x", 70<<10)
	if code, _ := h.do(t, h.host, "POST", "/api/rooms", map[string]any{"title": big}); code != 413 {
		t.Fatalf("oversized body = %d, want 413", code)
	}
	if code, _ := h.do(t, h.host, "POST", "/api/auth/logout", nil); code != 204 {
		t.Fatal("logout failed")
	}
	if code, _ := h.do(t, h.host, "GET", "/api/auth/me", nil); code != 401 {
		t.Fatal("still signed in after logout")
	}
}

// The full live loop over real HTTP and WebSockets: host creates and launches
// a poll, a presenter screen and a participant connect, the participant votes
// and both sockets receive the new results with no refresh.
func TestLiveLoopOverWebSockets(t *testing.T) {
	h := newHarness(t)
	h.do(t, h.host, "POST", "/api/auth/register", map[string]any{"name": "Host", "email": "host@b.co", "password": "longenough"})
	_, rb := h.do(t, h.host, "POST", "/api/rooms", map[string]any{"title": "Live loop"})
	roomID, code, key := get(rb, "room", "id").(string), get(rb, "room", "code").(string), get(rb, "room", "presenterKey").(string)
	_, ab := h.do(t, h.host, "POST", "/api/rooms/"+roomID+"/activities", map[string]any{
		"kind": "choice", "prompt": "Tabs or spaces?", "options": []map[string]string{{"label": "Tabs"}, {"label": "Spaces"}},
		"settings": map[string]any{"anonymous": true, "results": "on_close"},
	})
	actID := get(ab, "activity", "id").(string)
	opt := get(ab, "activity", "options").([]any)[1].(map[string]any)["id"].(string)
	if c, b := h.do(t, h.host, "POST", "/api/activities/"+actID+"/control", map[string]any{"action": "launch"}); c != 200 {
		t.Fatalf("launch = %d %v", c, b)
	}

	_, jb := h.do(t, &http.Client{}, "POST", "/api/join/"+code, map[string]any{"name": "Pat", "via": "code"})
	token := jb["token"].(string)

	wsURL := "ws" + strings.TrimPrefix(h.srv.URL, "http") + "/ws/" + code
	dial := func(q string) *websocket.Conn {
		hdr := http.Header{"Origin": {"http://app.test"}}
		c, resp, err := websocket.DefaultDialer.Dial(wsURL+q, hdr)
		if err != nil {
			status := 0
			if resp != nil {
				status = resp.StatusCode
			}
			t.Fatalf("dial %s: %v (%d)", q, err, status)
		}
		t.Cleanup(func() { c.Close() })
		return c
	}
	presenter := dial("?role=presenter&k=" + key)
	part := dial("?role=participant&token=" + token)

	// Bad credentials and foreign origins are refused.
	if _, resp, err := websocket.DefaultDialer.Dial(wsURL+"?role=presenter&k=wrong", nil); err == nil || resp.StatusCode != 403 {
		t.Fatal("presenter with wrong key connected")
	}
	if _, _, err := websocket.DefaultDialer.Dial(wsURL+"?role=participant&token="+token, http.Header{"Origin": {"https://evil.example"}}); err == nil {
		t.Fatal("cross-origin socket accepted")
	}

	read := func(c *websocket.Conn, want string) map[string]any {
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			_ = c.SetReadDeadline(deadline)
			_, msg, err := c.ReadMessage()
			if err != nil {
				t.Fatalf("waiting for %s: %v", want, err)
			}
			var env map[string]any
			_ = json.Unmarshal(msg, &env)
			if env["t"] == want {
				return env
			}
		}
		t.Fatalf("no %s event", want)
		return nil
	}
	hello := read(presenter, "hello")
	if get(hello, "d", "activity", "prompt") != "Tabs or spaces?" {
		t.Fatalf("presenter hello wrong: %v", hello)
	}
	read(part, "hello")

	status, vb := h.do(t, &http.Client{}, "POST", "/api/live/activities/"+actID+"/votes",
		map[string]any{"payload": map[string]any{"choices": []string{opt}}, "requestId": "ws-test-0001"}, "Authorization", "Bearer "+token)
	if status != 201 || vb["status"] != "accepted" {
		t.Fatalf("vote = %d %v", status, vb)
	}

	pres := read(presenter, "results")
	if v := get(pres, "d", "results", "voters"); v != float64(1) {
		t.Fatalf("presenter results voters = %v", v)
	}
	if opts := get(pres, "d", "results", "options").([]any); opts[1].(map[string]any)["count"] != float64(1) {
		t.Fatalf("presenter should see distribution: %v", opts)
	}
	pr := read(part, "results")
	if get(pr, "d", "results", "options") != nil {
		t.Fatal("participant received distribution before close (visibility on_close)")
	}
	if get(pr, "d", "results", "voters") != float64(1) {
		t.Fatal("participant should still see the answer count")
	}
	if seq := pres["seq"].(float64); seq <= 0 {
		t.Fatal("events must carry a sequence number")
	}

	// Reaction over the socket reaches the presenter as a burst.
	_ = part.WriteMessage(websocket.TextMessage, []byte(`{"t":"react","e":"🔥"}`))
	burst := read(presenter, "reactions")
	if get(burst, "d", "burst", "🔥") != float64(1) {
		t.Fatalf("reaction burst wrong: %v", burst)
	}
}
