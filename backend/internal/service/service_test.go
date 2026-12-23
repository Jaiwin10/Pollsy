package service

// Integration tests: these run against a real MongoDB replica set and Redis
// (the same engines used in production). They are skipped when neither is
// reachable. Configure with TEST_MONGO_URI / TEST_REDIS_URL.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/Jaiwin10/pollsy/backend/internal/config"
	"github.com/Jaiwin10/pollsy/backend/internal/live"
	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/store"
	"github.com/Jaiwin10/pollsy/backend/internal/tally"
)

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func newTestService(t *testing.T) *Service {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	dbName := fmt.Sprintf("pollsy_test_%d", time.Now().UnixNano())
	st, err := store.Connect(ctx, env("TEST_MONGO_URI", "mongodb://127.0.0.1:27017/?replicaSet=rs0"), dbName)
	if err != nil {
		t.Skipf("mongo unavailable: %v", err)
	}
	lv, err := live.Connect(ctx, env("TEST_REDIS_URL", "redis://127.0.0.1:6379/9"))
	if err != nil {
		t.Skipf("redis unavailable: %v", err)
	}
	t.Cleanup(func() {
		_ = st.DB.Drop(context.Background())
		_ = st.Close(context.Background())
		_ = lv.R.Close()
	})
	cfg := config.Config{Env: "test", JWTSecret: "test-secret-test-secret-test-secret!!", SessionTTL: time.Hour,
		RLVotePer10s: 1000, RLReactPer5s: 1000, RLAskPerMin: 1000}
	return New(cfg, st, lv, slog.New(slog.NewTextHandler(io.Discard, nil)))
}

type fixture struct {
	s    *Service
	host bson.ObjectID
	room *model.Room
}

func setup(t *testing.T) *fixture {
	s := newTestService(t)
	ctx := context.Background()
	u, err := s.Register(ctx, RegisterInput{Name: "Host", Email: fmt.Sprintf("h%d@example.com", time.Now().UnixNano()), Password: "password123"})
	if err != nil {
		t.Fatal(err)
	}
	title := "Test room"
	r, err := s.CreateRoom(ctx, u.ID, RoomInput{Title: &title})
	if err != nil {
		t.Fatal(err)
	}
	return &fixture{s: s, host: u.ID, room: r}
}

func (f *fixture) activity(t *testing.T, in ActivityInput) *model.Activity {
	t.Helper()
	a, err := f.s.CreateActivity(context.Background(), f.host, f.room.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func (f *fixture) launch(t *testing.T, a *model.Activity) *model.Activity {
	t.Helper()
	out, err := f.s.Control(context.Background(), f.host, a.ID, ActionLaunch)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func (f *fixture) join(t *testing.T) ParticipantIdentity {
	t.Helper()
	res, err := f.s.Join(context.Background(), f.room.Code, JoinInput{})
	if err != nil {
		t.Fatal(err)
	}
	id, err := f.s.ParseParticipant(res.Token)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func choiceInput(allowChange bool) ActivityInput {
	return ActivityInput{Kind: model.KindChoice, Prompt: "Pick one", Options: []model.Option{{Label: "Red"}, {Label: "Blue"}, {Label: "Green"}},
		Settings: model.ActivitySettings{Anonymous: true, AllowChange: allowChange, Results: model.ShowLive}}
}

func code(err error) string {
	var se *Error
	if errors.As(err, &se) {
		return se.Code
	}
	return ""
}

func waitPending(t *testing.T, s *Service) {
	t.Helper()
	for i := 0; i < 50; i++ {
		n, _ := s.St.CountPendingEvents(context.Background())
		if n == 0 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func assertConsistent(t *testing.T, f *fixture, a *model.Activity, wantVoters int64) {
	t.Helper()
	c, err := f.s.CheckConsistency(context.Background(), f.host, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !c.Match || c.MongoVoters != wantVoters || c.RedisVoters != wantVoters {
		t.Fatalf("inconsistent: %+v want voters=%d", c, wantVoters)
	}
}

// ---------------------------------------------------------------- tests

func TestAuth(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	in := RegisterInput{Name: "Ada", Email: "ADA@Example.com ", Password: "longpassword"}
	u, err := s.Register(ctx, in)
	if err != nil {
		t.Fatal(err)
	}
	if u.Email != "ada@example.com" || u.PasswordHash == "longpassword" {
		t.Fatal("email not normalised or password not hashed")
	}
	if _, err := s.Register(ctx, in); code(err) != "email_taken" {
		t.Fatalf("duplicate email: %v", err)
	}
	if _, err := s.Register(ctx, RegisterInput{Name: "x", Email: "x@example.com", Password: "short"}); code(err) != "weak_password" {
		t.Fatalf("weak password accepted: %v", err)
	}
	if _, err := s.Login(ctx, "ada@example.com", "wrongpassword"); code(err) != "bad_credentials" {
		t.Fatalf("wrong password: %v", err)
	}
	if _, err := s.Login(ctx, "nobody@example.com", "whatever123"); code(err) != "bad_credentials" {
		t.Fatalf("unknown email: %v", err)
	}
	u2, err := s.Login(ctx, " Ada@example.com", "longpassword")
	if err != nil || u2.ID != u.ID {
		t.Fatalf("login failed: %v", err)
	}
	tok, _ := s.HostToken(u2)
	if got, err := s.HostFromToken(ctx, tok); err != nil || got.ID != u.ID {
		t.Fatal("host token round trip failed")
	}
	if _, err := s.HostFromToken(ctx, tok+"x"); err == nil {
		t.Fatal("tampered token accepted")
	}
	if _, err := s.ParseParticipant(tok); err == nil {
		t.Fatal("host token accepted as participant token")
	}
}

func TestOwnership(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	other, _ := f.s.Register(ctx, RegisterInput{Name: "Eve", Email: "eve@example.com", Password: "password123"})
	a := f.activity(t, choiceInput(false))
	if _, err := f.s.Control(ctx, other.ID, a.ID, ActionLaunch); !errors.Is(err, ErrForbidden) {
		t.Fatalf("other host controlled activity: %v", err)
	}
	if _, err := f.s.Report(ctx, other.ID, f.room.ID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("other host read report: %v", err)
	}
	if err := f.s.DeleteRoom(ctx, other.ID, f.room.ID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("other host deleted room: %v", err)
	}
}

func TestVoteLifecycleAndPolicies(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	a := f.activity(t, choiceInput(false))
	p := f.join(t)
	vote := func(opt int, req string) (*VoteResult, error) {
		return f.s.CastVote(ctx, p, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[opt].ID}}, RequestID: req})
	}
	if _, err := vote(0, "request-0001"); code(err) != "not_open" {
		t.Fatalf("vote on draft: %v", err)
	}
	a = f.launch(t, a)
	if r, err := vote(0, "request-0001"); err != nil || r.Status != "accepted" {
		t.Fatalf("first vote: %v %v", r, err)
	}
	if r, err := vote(0, "request-0001"); err != nil || r.Status != "duplicate" {
		t.Fatalf("retry should be idempotent: %v %v", r, err)
	}
	if _, err := vote(1, "request-0002"); code(err) != "already_voted" {
		t.Fatalf("change should be refused when locked: %v", err)
	}
	if _, err := f.s.CastVote(ctx, p, a.ID, VoteInput{Payload: model.Payload{Choices: []string{"zzz"}}, RequestID: "request-0003"}); code(err) != "invalid" {
		t.Fatalf("invalid option accepted: %v", err)
	}
	if _, err := f.s.CastVote(ctx, p, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[0].ID}}, RequestID: "x"}); code(err) != "invalid_request_id" {
		t.Fatalf("bad request id accepted: %v", err)
	}
	if _, err := f.s.Control(ctx, f.host, a.ID, ActionPause); err != nil {
		t.Fatal(err)
	}
	p2 := f.join(t)
	if _, err := f.s.CastVote(ctx, p2, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[0].ID}}, RequestID: "request-0004"}); code(err) != "paused" {
		t.Fatalf("vote while paused: %v", err)
	}
	if _, err := f.s.Control(ctx, f.host, a.ID, ActionResume); err != nil {
		t.Fatal(err)
	}
	closed, err := f.s.Control(ctx, f.host, a.ID, ActionClose)
	if err != nil {
		t.Fatal(err)
	}
	if closed.Final == nil || closed.Final.Voters != 1 || closed.Final.Options[0].Count != 1 {
		t.Fatalf("final results wrong: %+v", closed.Final)
	}
	if _, err := f.s.CastVote(ctx, p2, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[0].ID}}, RequestID: "request-0005"}); code(err) != "closed" {
		t.Fatalf("vote after close: %v", err)
	}
	// Votes from another room are refused.
	title := "Other"
	r2, _ := f.s.CreateRoom(ctx, f.host, RoomInput{Title: &title})
	res, _ := f.s.Join(ctx, r2.Code, JoinInput{})
	outsider, _ := f.s.ParseParticipant(res.Token)
	if _, err := f.s.CastVote(ctx, outsider, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[0].ID}}, RequestID: "request-0006"}); code(err) != "wrong_room" {
		t.Fatalf("cross-room vote: %v", err)
	}
}

func TestVoteChangeMovesCounts(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	a := f.launch(t, f.activity(t, choiceInput(true)))
	p := f.join(t)
	for i, opt := range []int{0, 1, 2, 1} {
		if _, err := f.s.CastVote(ctx, p, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[opt].ID}}, RequestID: fmt.Sprintf("change-%04d", i)}); err != nil {
			t.Fatal(err)
		}
	}
	res, _, err := f.s.CurrentResults(ctx, a)
	if err != nil {
		t.Fatal(err)
	}
	if res.Voters != 1 || res.Options[0].Count != 0 || res.Options[1].Count != 1 || res.Options[2].Count != 0 {
		t.Fatalf("counts after changes wrong: %+v", res.Options)
	}
	assertConsistent(t, f, a, 1)
}

// 200 participants vote at the same time, and every request is sent twice
// concurrently (a double-tap or a network retry). Exactly 200 votes must be
// accepted and Redis must agree with MongoDB.
func TestConcurrentVotingWithDuplicates(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	a := f.launch(t, f.activity(t, choiceInput(false)))
	const n = 200
	people := make([]ParticipantIdentity, n)
	for i := range people {
		people[i] = f.join(t)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	status := map[string]int{}
	errs := 0
	for i, p := range people {
		for dup := 0; dup < 2; dup++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				r, err := f.s.CastVote(ctx, p, a.ID, VoteInput{
					Payload: model.Payload{Choices: []string{a.Options[i%3].ID}}, RequestID: fmt.Sprintf("load-%06d", i)})
				mu.Lock()
				defer mu.Unlock()
				if err != nil {
					if code(err) == "already_voted" {
						status["already_voted"]++
					} else {
						errs++
						t.Logf("vote error: %v", err)
					}
					return
				}
				status[r.Status]++
			}()
		}
	}
	wg.Wait()
	if errs > 0 {
		t.Fatalf("%d unexpected errors", errs)
	}
	if status["accepted"] != n {
		t.Fatalf("accepted=%d want %d (statuses %v)", status["accepted"], n, status)
	}
	waitPending(t, f.s)
	assertConsistent(t, f, a, n)
	res, _, _ := f.s.CurrentResults(ctx, a)
	if res.Options[0].Count != 67 || res.Options[1].Count != 67 || res.Options[2].Count != 66 {
		t.Fatalf("distribution wrong: %+v", res.Options)
	}
}

// Redis loses the counters mid-poll (restart without persistence). The next
// vote rebuilds them from MongoDB and nothing is lost or double counted.
func TestCountersRebuiltAfterRedisDataLoss(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	a := f.launch(t, f.activity(t, choiceInput(false)))
	for i := 0; i < 10; i++ {
		p := f.join(t)
		if _, err := f.s.CastVote(ctx, p, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[0].ID}}, RequestID: fmt.Sprintf("before-%04d", i)}); err != nil {
			t.Fatal(err)
		}
	}
	f.s.Lv.R.Del(ctx, "pollsy:act:"+a.ID.Hex()+":counts", "pollsy:act:"+a.ID.Hex()+":applied")
	for i := 0; i < 5; i++ {
		p := f.join(t)
		if _, err := f.s.CastVote(ctx, p, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[1].ID}}, RequestID: fmt.Sprintf("after-%04d", i)}); err != nil {
			t.Fatal(err)
		}
	}
	assertConsistent(t, f, a, 15)
	res, _, _ := f.s.CurrentResults(ctx, a)
	if res.Options[0].Count != 10 || res.Options[1].Count != 5 {
		t.Fatalf("rebuilt counts wrong: %+v", res.Options)
	}
}

// Redis is unreachable while votes arrive: votes are still accepted (durable
// in MongoDB, tally events left pending). When Redis returns, the reconciler
// applies the backlog exactly once. The outage is simulated at the network
// level with a TCP proxy that is cut and restored, like a real failure.
func TestVotesSurviveRedisOutage(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	proxy := newFlakyProxy(t, strings.Split(env("TEST_REDIS_URL", "redis://127.0.0.1:6379/9"), "/")[2]) // host:port
	lv, err := live.Connect(ctx, "redis://"+proxy.addr+"/9")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = lv.R.Close() })
	f.s.Lv = lv // before any background work starts: nothing else reads it yet
	a := f.launch(t, f.activity(t, choiceInput(false)))
	time.Sleep(200 * time.Millisecond) // let the launch broadcast finish

	proxy.down()
	for i := 0; i < 8; i++ {
		res, err := f.s.Join(ctx, f.room.Code, JoinInput{})
		if err != nil {
			t.Fatal(err)
		}
		p, _ := f.s.ParseParticipant(res.Token)
		if _, err := f.s.CastVote(ctx, p, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[2].ID}}, RequestID: fmt.Sprintf("outage-%04d", i)}); err != nil {
			t.Fatalf("vote during outage should still be accepted: %v", err)
		}
	}
	pending, _ := f.s.St.CountPendingEvents(ctx)
	if pending != 8 {
		t.Fatalf("pending events = %d, want 8", pending)
	}
	proxy.up()
	time.Sleep(2100 * time.Millisecond) // reconciler only picks events older than 2s
	f.s.reconcileOutbox(ctx)
	f.s.reconcileOutbox(ctx) // running twice must not double count
	pending, _ = f.s.St.CountPendingEvents(ctx)
	if pending != 0 {
		t.Fatalf("pending after reconcile = %d", pending)
	}
	assertConsistent(t, f, a, 8)
}

// flakyProxy forwards TCP to a target and can drop every connection on demand.
type flakyProxy struct {
	addr, target string
	mu           sync.Mutex
	ln           net.Listener
	conns        []net.Conn
}

func newFlakyProxy(t *testing.T, target string) *flakyProxy {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	p := &flakyProxy{addr: ln.Addr().String(), target: target}
	p.serve(ln)
	t.Cleanup(p.down)
	return p
}

func (p *flakyProxy) serve(ln net.Listener) {
	p.mu.Lock()
	p.ln = ln
	p.mu.Unlock()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			up, err := net.Dial("tcp", p.target)
			if err != nil {
				c.Close()
				continue
			}
			p.mu.Lock()
			p.conns = append(p.conns, c, up)
			p.mu.Unlock()
			go func() { _, _ = io.Copy(up, c); up.Close() }()
			go func() { _, _ = io.Copy(c, up); c.Close() }()
		}
	}()
}

func (p *flakyProxy) down() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.ln != nil {
		p.ln.Close()
		p.ln = nil
	}
	for _, c := range p.conns {
		c.Close()
	}
	p.conns = nil
}

func (p *flakyProxy) up() {
	ln, err := net.Listen("tcp", p.addr)
	if err != nil {
		panic(err)
	}
	p.serve(ln)
}

// Applying the same event twice (e.g. a crash after Redis applied it but
// before MongoDB recorded that) must not change the counts.
func TestApplyEventIsIdempotent(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	a := f.launch(t, f.activity(t, choiceInput(false)))
	p := f.join(t)
	if _, err := f.s.CastVote(ctx, p, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[0].ID}}, RequestID: "idem-000001"}); err != nil {
		t.Fatal(err)
	}
	evs, _ := f.s.St.EventsByActivity(ctx, a.ID)
	if len(evs) != 1 {
		t.Fatalf("events=%d", len(evs))
	}
	for i := 0; i < 3; i++ {
		applied, err := f.s.Lv.ApplyEvent(ctx, a.ID.Hex(), evs[0].ID, evs[0].Delta)
		if err != nil || applied {
			t.Fatalf("re-apply should be a no-op: applied=%v err=%v", applied, err)
		}
	}
	assertConsistent(t, f, a, 1)
}

func TestTimerExpiryClosesActivity(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	in := choiceInput(false)
	in.Settings.TimerSec = 1
	a := f.launch(t, f.activity(t, in))
	if a.Deadline == nil {
		t.Fatal("deadline not set")
	}
	time.Sleep(1100 * time.Millisecond)
	p := f.join(t)
	if _, err := f.s.CastVote(ctx, p, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[0].ID}}, RequestID: "late-000001"}); code(err) != "closed" {
		t.Fatalf("late vote: %v", err)
	}
	f.s.expireTimers(ctx)
	got, _ := f.s.St.ActivityByID(ctx, a.ID)
	if got.Status != model.ActClosed || got.Final == nil {
		t.Fatalf("activity not closed by timer: %s", got.Status)
	}
}

func TestLaunchingNextClosesCurrent(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	a1 := f.launch(t, f.activity(t, choiceInput(false)))
	a2 := f.activity(t, ActivityInput{Kind: model.KindWords, Prompt: "One word for today", Settings: model.ActivitySettings{MaxWords: 2}})
	f.launch(t, a2)
	got, _ := f.s.St.ActivityByID(ctx, a1.ID)
	if got.Status != model.ActClosed {
		t.Fatalf("previous activity should be closed, is %s", got.Status)
	}
	r, _ := f.s.St.RoomByID(ctx, f.room.ID)
	if r.Status != model.RoomLive || r.ActiveActivityID == nil || *r.ActiveActivityID != a2.ID {
		t.Fatal("room should be live on the new activity")
	}
}

func TestEditingLockedAfterVotes(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	a := f.launch(t, f.activity(t, choiceInput(false)))
	p := f.join(t)
	_, _ = f.s.CastVote(ctx, p, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[0].ID}}, RequestID: "edit-000001"})
	in := choiceInput(false)
	in.Options = in.Options[:2]
	if _, err := f.s.UpdateActivity(ctx, f.host, a.ID, in); code(err) != "has_votes" {
		t.Fatalf("option removal allowed after votes: %v", err)
	}
	in = choiceInput(false)
	in.Prompt = "Pick your favourite colour"
	if _, err := f.s.UpdateActivity(ctx, f.host, a.ID, in); err != nil {
		t.Fatalf("rewording should be allowed: %v", err)
	}
}

func TestParticipantVisibility(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	in := choiceInput(false)
	in.Settings.Results = model.ShowOnClose
	a := f.launch(t, f.activity(t, in))
	p := f.join(t)
	_, _ = f.s.CastVote(ctx, p, a.ID, VoteInput{Payload: model.Payload{Choices: []string{a.Options[0].ID}}, RequestID: "vis-0000001"})
	snap, err := f.s.Snapshot(ctx, f.room, Viewer{Role: RoleParticipant, Participant: &p})
	if err != nil {
		t.Fatal(err)
	}
	if snap.Results != nil {
		t.Fatal("participant saw results before close")
	}
	if snap.MyVote == nil || snap.MyVote.Choices[0] != a.Options[0].ID {
		t.Fatal("participant's own vote missing from snapshot")
	}
	host, _ := f.s.Snapshot(ctx, f.room, Viewer{Role: RoleHost})
	if host.Results == nil || host.Results.Voters != 1 {
		t.Fatal("host should always see results")
	}
	_, _ = f.s.Control(ctx, f.host, a.ID, ActionClose)
	snap, _ = f.s.Snapshot(ctx, f.room, Viewer{Role: RoleParticipant, Participant: &p})
	if snap.Results == nil {
		t.Fatal("participant should see results after close")
	}
}

func TestQuestionsAndModeration(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	asker, voter := f.join(t), f.join(t)
	q, err := f.s.Ask(ctx, asker, "  What's   the roadmap? ")
	if err != nil {
		t.Fatal(err)
	}
	if q.Text != "What's the roadmap?" || q.Status != model.QOpen {
		t.Fatalf("question not cleaned: %+v", q)
	}
	if _, err := f.s.Upvote(ctx, asker, q.ID); code(err) != "own_question" {
		t.Fatalf("self upvote: %v", err)
	}
	for i := 0; i < 3; i++ { // repeated upvotes count once
		if _, err := f.s.Upvote(ctx, voter, q.ID); err != nil {
			t.Fatal(err)
		}
	}
	got, _ := f.s.St.QuestionByID(ctx, q.ID)
	if got.Upvotes != 1 {
		t.Fatalf("upvotes=%d want 1", got.Upvotes)
	}
	if _, err := f.s.ModerateQuestion(ctx, f.host, q.ID, "hide"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.s.Upvote(ctx, voter, q.ID); code(err) != "question_closed" {
		t.Fatalf("upvote hidden question: %v", err)
	}
	// Moderated rooms hold new questions for approval.
	_, _ = f.s.UpdateRoom(ctx, f.host, f.room.ID, RoomInput{Settings: &model.RoomSettings{Questions: true, ModerateQuestions: true, Accent: "lime"}})
	q2, _ := f.s.Ask(ctx, asker, "Is this moderated?")
	if q2.Status != model.QPending {
		t.Fatalf("status=%s want pending", q2.Status)
	}
	snap, _ := f.s.Snapshot(ctx, f.room, Viewer{Role: RoleParticipant, Participant: &voter})
	for _, sq := range snap.Questions {
		if sq.ID == q2.ID || sq.ID == q.ID {
			t.Fatal("participant can see pending or hidden questions")
		}
	}
}

func TestJoinRules(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	if _, err := f.s.Join(ctx, "NOPE00", JoinInput{}); !errors.Is(err, ErrRoomNotFound) {
		t.Fatalf("unknown code: %v", err)
	}
	res, err := f.s.Join(ctx, " "+f.room.Code[:3]+"-"+f.room.Code[3:]+" ", JoinInput{Name: "Kai"})
	if err != nil {
		t.Fatalf("code with dash/space should work: %v", err)
	}
	again, err := f.s.Join(ctx, f.room.Code, JoinInput{Token: res.Token})
	if err != nil || !again.Rejoined || again.Participant.ID != res.Participant.ID {
		t.Fatalf("rejoin should keep identity: %v", err)
	}
	_, _ = f.s.UpdateRoom(ctx, f.host, f.room.ID, RoomInput{Settings: &model.RoomSettings{RequireName: true, Accent: "lime"}})
	if _, err := f.s.Join(ctx, f.room.Code, JoinInput{}); code(err) != "name_required" {
		t.Fatalf("name required: %v", err)
	}
	_, _ = f.s.SetRoomStatus(ctx, f.host, f.room.ID, model.RoomEnded)
	if _, err := f.s.Join(ctx, f.room.Code, JoinInput{Name: "Late"}); code(err) != "room_ended" {
		t.Fatalf("join ended room: %v", err)
	}
	var se *Error
	_, err = f.s.Join(ctx, f.room.Code, JoinInput{Name: "Late"})
	if !errors.As(err, &se) || se.Status != http.StatusGone {
		t.Fatal("ended room should be 410")
	}
}

func TestReportAndCSV(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	a := f.launch(t, f.activity(t, ActivityInput{Kind: model.KindScale, Prompt: "How confident are you?",
		Settings: model.ActivitySettings{ScaleMin: 1, ScaleMax: 5, Results: model.ShowLive}}))
	for i, v := range []int{5, 3, 4} {
		p := f.join(t)
		val := v
		if _, err := f.s.CastVote(ctx, p, a.ID, VoteInput{Payload: model.Payload{Value: &val}, RequestID: fmt.Sprintf("rep-%06d", i)}); err != nil {
			t.Fatal(err)
		}
	}
	f.join(t) // joined but never answered
	_, _ = f.s.Control(ctx, f.host, a.ID, ActionClose)
	rep, err := f.s.Report(ctx, f.host, f.room.ID)
	if err != nil {
		t.Fatal(err)
	}
	if rep.Totals.Joined != 4 || rep.Totals.Engaged != 3 || rep.Totals.EngagementRate != 75 {
		t.Fatalf("totals wrong: %+v", rep.Totals)
	}
	if rep.Activities[0].Results.Scale.Average != 4 || rep.Activities[0].Participation != 75 {
		t.Fatalf("activity report wrong: %+v", rep.Activities[0])
	}
	var w csvBuf
	name, err := f.s.WriteResultsCSV(ctx, f.host, f.room.ID, &w)
	if err != nil || name != "test-room-results.csv" || len(w.b) == 0 {
		t.Fatalf("csv export failed: %v %s", err, name)
	}
	_ = tally.VotersField
}

type csvBuf struct{ b []byte }

func (c *csvBuf) Write(p []byte) (int, error) { c.b = append(c.b, p...); return len(p), nil }
