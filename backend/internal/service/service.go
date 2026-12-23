// Package service holds Pollsy's business logic. Handlers in package api are
// thin: they parse/authorise requests and call into this package.
package service

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Jaiwin10/pollsy/backend/internal/config"
	"github.com/Jaiwin10/pollsy/backend/internal/live"
	"github.com/Jaiwin10/pollsy/backend/internal/store"
)

// Error is a business error with an HTTP status and a stable machine code.
type Error struct {
	Status int    `json:"-"`
	Code   string `json:"code"`
	Msg    string `json:"message"`
}

func (e *Error) Error() string { return e.Msg }

func E(status int, code, msg string, a ...any) *Error {
	return &Error{Status: status, Code: code, Msg: fmt.Sprintf(msg, a...)}
}

var (
	ErrUnauthorized = E(http.StatusUnauthorized, "unauthorized", "Please sign in to continue.")
	ErrForbidden    = E(http.StatusForbidden, "forbidden", "You don't have access to this room.")
	ErrRoomNotFound = E(http.StatusNotFound, "room_not_found", "We couldn't find a room with that code.")
	ErrRoomBlocked  = E(http.StatusGone, "room_blocked", "This room was taken down for breaking the terms of use.")
	ErrActNotFound  = E(http.StatusNotFound, "activity_not_found", "That activity doesn't exist.")
	ErrUnavailable  = E(http.StatusServiceUnavailable, "unavailable", "We're having trouble saving right now. Please try again in a moment.")
)

func notFound(err error, e *Error) error {
	if errors.Is(err, store.ErrNotFound) {
		return e
	}
	return err
}

type Service struct {
	Cfg   config.Config
	St    *store.Store
	Lv    *live.Live
	Log   *slog.Logger
	pulse *pulseBuffer
	pub   *resultsPublisher
	AI    AIProvider
	Mail  Mailer
	board boardCache

	Stats Stats
}

// Stats are process-level counters exposed on the health endpoint and used by
// the load-test report.
type Stats struct {
	VotesAccepted   atomic.Int64
	VotesDuplicate  atomic.Int64
	VotesRejected   atomic.Int64
	EventsApplied   atomic.Int64
	EventsDeferred  atomic.Int64
	Rebuilds        atomic.Int64
	ReconciledLater atomic.Int64
}

func New(cfg config.Config, st *store.Store, lv *live.Live, log *slog.Logger) *Service {
	s := &Service{Cfg: cfg, St: st, Lv: lv, Log: log}
	s.pulse = newPulseBuffer()
	s.pub = newResultsPublisher(s)
	return s
}

// Run starts background workers; it returns when ctx is cancelled.
func (s *Service) Run(ctx context.Context) {
	var wg sync.WaitGroup
	loops := []struct {
		name  string
		every time.Duration
		fn    func(context.Context)
	}{
		{"reconcile-outbox", 2 * time.Second, s.reconcileOutbox},
		{"expire-timers", 1 * time.Second, s.expireTimers},
		{"verify-counters", 30 * time.Second, s.verifyCounters},
		{"flush-pulse", 3 * time.Second, s.flushPulse},
		{"daily-question", time.Minute, s.rotateDaily},
		{"purge-guests", 20 * time.Minute, s.purgeGuests},
	}
	for _, l := range loops {
		wg.Add(1)
		go func() {
			defer wg.Done()
			t := time.NewTicker(l.every)
			defer t.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-t.C:
					func() {
						defer func() {
							if r := recover(); r != nil {
								s.Log.Error("worker panic", "worker", l.name, "panic", r)
							}
						}()
						c, cancel := context.WithTimeout(ctx, 20*time.Second)
						defer cancel()
						l.fn(c)
					}()
				}
			}
		}()
	}
	<-ctx.Done()
	fc, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	s.flushPulse(fc)
	wg.Wait()
}

// ---------------------------------------------------------------- ids/codes

// Room codes avoid look-alike characters (0/O, 1/I/L) so they can be read
// aloud and typed from a projector without mistakes.
const codeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

func randomString(alphabet string, n int) string {
	b := make([]byte, n)
	max := big.NewInt(int64(len(alphabet)))
	for i := range b {
		v, _ := rand.Int(rand.Reader, max)
		b[i] = alphabet[v.Int64()]
	}
	return string(b)
}

func newRoomCode() string { return randomString(codeAlphabet, 6) }

func newOptionID() string { return randomString("abcdefghijkmnpqrstuvwxyz23456789", 6) }

func newSecret() string {
	return randomString("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", 32)
}
