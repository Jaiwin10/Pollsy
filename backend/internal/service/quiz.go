package service

import (
	"context"
	"encoding/binary"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/tally"
)

/*
Quiz scoring

Points are never stored. Each answer records how long it took by the server
clock, and the leaderboard is computed from closed quiz questions on demand.
That makes scores tamper-proof and lets a host fix a wrong answer key later.
When a question closes, every phone asks for its rank at roughly the same
moment, so the computed board is cached until any quiz question changes.
*/

type LeaderEntry struct {
	Rank    int    `json:"rank"`
	Name    string `json:"name"`
	Points  int64  `json:"points"`
	Correct int    `json:"correct"`
	Gained  int64  `json:"gained"` // from the most recently closed question
	Moved   int    `json:"moved"`  // places climbed since the previous question
}

type Leaderboard struct {
	Top       []LeaderEntry `json:"top"`
	Players   int           `json:"players"`
	Questions int           `json:"questions"`
	Me        *LeaderEntry  `json:"me,omitempty"`
}

type board struct {
	key       string
	entries   []LeaderEntry
	index     map[bson.ObjectID]int
	questions int
	used      time.Time
}

type boardCache struct {
	mu    sync.Mutex
	rooms map[bson.ObjectID]*boardSlot
}

type boardSlot struct {
	mu sync.Mutex // one computation at a time per room; the rest wait and reuse it
	b  *board
}

func (c *boardCache) slot(room bson.ObjectID) *boardSlot {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.rooms == nil || len(c.rooms) > 2000 { // bounded: worst case is one recompute per room
		c.rooms = map[bson.ObjectID]*boardSlot{}
	}
	sl := c.rooms[room]
	if sl == nil {
		sl = &boardSlot{}
		c.rooms[room] = sl
	}
	return sl
}

const leaderboardTop = 10

// LeaderboardFor returns the room's standings, or nil when no quiz question
// has closed yet. acts must be the room's activities.
func (s *Service) LeaderboardFor(ctx context.Context, roomID bson.ObjectID, acts []model.Activity, me *bson.ObjectID) (*Leaderboard, error) {
	var quiz []model.Activity
	var key strings.Builder
	for _, a := range acts {
		if a.Kind == model.KindQuiz && a.Status == model.ActClosed {
			quiz = append(quiz, a)
			key.WriteString(a.ID.Hex() + a.UpdatedAt.Format(time.RFC3339Nano))
		}
	}
	if len(quiz) == 0 {
		return nil, nil
	}
	sl := s.board.slot(roomID)
	sl.mu.Lock()
	b := sl.b
	if b == nil || b.key != key.String() || time.Since(b.used) > time.Minute {
		nb, err := s.computeBoard(ctx, quiz)
		if err != nil {
			sl.mu.Unlock()
			return nil, err
		}
		nb.key, nb.used = key.String(), time.Now()
		b, sl.b = nb, nb
	}
	sl.mu.Unlock()

	out := &Leaderboard{Players: len(b.entries), Questions: b.questions, Top: b.entries}
	if len(out.Top) > leaderboardTop {
		out.Top = out.Top[:leaderboardTop]
	}
	if me != nil {
		if i, ok := b.index[*me]; ok {
			e := b.entries[i]
			out.Me = &e
		}
	}
	return out, nil
}

func (s *Service) computeBoard(ctx context.Context, quiz []model.Activity) (*board, error) {
	last := quiz[0]
	byID := map[bson.ObjectID]*model.Activity{}
	ids := make([]bson.ObjectID, 0, len(quiz))
	for i := range quiz {
		byID[quiz[i].ID] = &quiz[i]
		ids = append(ids, quiz[i].ID)
		if quiz[i].ClosedAt != nil && (last.ClosedAt == nil || quiz[i].ClosedAt.After(*last.ClosedAt)) {
			last = quiz[i]
		}
	}
	votes, err := s.St.QuizVotes(ctx, ids)
	if err != nil {
		return nil, err
	}
	type score struct {
		id              bson.ObjectID
		points, gained  int64
		correct         int
		elapsed, before int64 // time on right answers breaks ties
	}
	scores := map[bson.ObjectID]*score{}
	for _, v := range votes {
		sc := scores[v.ParticipantID]
		if sc == nil {
			sc = &score{id: v.ParticipantID}
			scores[v.ParticipantID] = sc
		}
		a := byID[v.ActivityID]
		p := tally.Points(a, v.Payload, v.ElapsedMs)
		sc.points += p
		if p > 0 {
			sc.correct++
			sc.elapsed += v.ElapsedMs
		}
		if a.ID == last.ID {
			sc.gained = p
		} else if p > 0 {
			sc.before += v.ElapsedMs
		}
	}
	list := make([]*score, 0, len(scores))
	pids := make([]bson.ObjectID, 0, len(scores))
	for id, sc := range scores {
		list = append(list, sc)
		pids = append(pids, id)
	}
	names, err := s.St.ParticipantNames(ctx, pids)
	if err != nil {
		return nil, err
	}
	order := func(points func(*score) int64, elapsed func(*score) int64) {
		sort.Slice(list, func(i, j int) bool {
			x, y := list[i], list[j]
			if points(x) != points(y) {
				return points(x) > points(y)
			}
			if elapsed(x) != elapsed(y) {
				return elapsed(x) < elapsed(y)
			}
			return x.id.Hex() < y.id.Hex()
		})
	}
	prev := map[bson.ObjectID]int{}
	if len(quiz) > 1 {
		order(func(s *score) int64 { return s.points - s.gained }, func(s *score) int64 { return s.before })
		for i, sc := range list {
			prev[sc.id] = i + 1
		}
	}
	order(func(s *score) int64 { return s.points }, func(s *score) int64 { return s.elapsed })
	b := &board{index: make(map[bson.ObjectID]int, len(list)), questions: len(quiz)}
	for i, sc := range list {
		name := names[sc.id]
		if name == "" {
			name = Nickname(sc.id)
		}
		e := LeaderEntry{Rank: i + 1, Name: name, Points: sc.points, Correct: sc.correct, Gained: sc.gained}
		if p, ok := prev[sc.id]; ok {
			e.Moved = p - e.Rank
		}
		b.index[sc.id] = i
		b.entries = append(b.entries, e)
	}
	return b, nil
}

// quizElapsed is how long a question had been answerable, excluding pauses.
func quizElapsed(a *model.Activity, now time.Time) int64 {
	var ms int64
	switch {
	case a.Deadline != nil && a.Settings.TimerSec > 0:
		ms = int64(a.Settings.TimerSec)*1000 - a.Deadline.Sub(now).Milliseconds()
	case a.OpenedAt != nil:
		ms = now.Sub(*a.OpenedAt).Milliseconds()
	}
	if ms < 0 {
		return 0
	}
	return ms
}

// launchable refuses launches that would be unsafe or unfair.
func (s *Service) launchable(ctx context.Context, r *model.Room, a *model.Activity) error {
	if r.Blocked {
		return ErrRoomBlocked
	}
	if a.Kind == model.KindQuiz && a.Status == model.ActClosed {
		n, err := s.St.CountVotes(ctx, a.ID)
		if err != nil {
			return err
		}
		if n > 0 {
			return E(http.StatusConflict, "quiz_revealed", "The answer to this one is already out. Duplicate the question to ask it again.")
		}
	}
	return nil
}

var (
	nickAdj  = strings.Fields("Brave Calm Clever Cosmic Curious Daring Dizzy Eager Electric Fancy Gentle Golden Happy Jolly Keen Lucky Mellow Mighty Nimble Noble Plucky Quick Quiet Rapid Royal Silver Sleepy Snappy Sunny Swift Witty Zesty")
	nickNoun = strings.Fields("Otter Falcon Panda Tiger Heron Koala Lynx Mango Comet Badger Beacon Cactus Dolphin Ember Gecko Hippo Iguana Jackal Kiwi Lemur Magpie Narwhal Ocelot Penguin Quokka Raven Sparrow Toucan Walrus Yak Zebra Wombat")
)

// Nickname gives an anonymous player a stable, friendly leaderboard name.
func Nickname(id bson.ObjectID) string {
	h := binary.BigEndian.Uint32(id[8:12]) // counter bytes: neighbours differ
	h *= 2654435761                        // Knuth's multiplicative hash spreads them out
	return nickAdj[(h>>27)%32] + " " + nickNoun[(h>>22)%32]
}
