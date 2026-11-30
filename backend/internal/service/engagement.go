package service

import (
	"context"
	"net/http"
	"sync"
	"time"
	"unicode/utf8"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/tally"
)

// ---------------------------------------------------------------- live pulse

// PulseBucketSize is the resolution of the Live Pulse timeline.
const PulseBucketSize = 10 * time.Second

// pulseBuffer collects engagement increments in memory and flushes them in
// batches: to MongoDB (durable timeline) and to Redis Pub/Sub (live sparkline).
// Increments are additive, so several instances can flush independently.
type pulseBuffer struct {
	mu        sync.Mutex
	buckets   map[bson.ObjectID]map[time.Time]*model.PulseBucket
	reactions map[bson.ObjectID]map[string]int64
}

func newPulseBuffer() *pulseBuffer {
	return &pulseBuffer{buckets: map[bson.ObjectID]map[time.Time]*model.PulseBucket{}, reactions: map[bson.ObjectID]map[string]int64{}}
}

func (p *pulseBuffer) add(room bson.ObjectID, field string, n int64) {
	t := time.Now().UTC().Truncate(PulseBucketSize)
	p.mu.Lock()
	defer p.mu.Unlock()
	m := p.buckets[room]
	if m == nil {
		m = map[time.Time]*model.PulseBucket{}
		p.buckets[room] = m
	}
	b := m[t]
	if b == nil {
		b = &model.PulseBucket{RoomID: room, T: t}
		m[t] = b
	}
	switch field {
	case "votes":
		b.Votes += n
	case "reactions":
		b.Reactions += n
	case "joins":
		b.Joins += n
	case "questions":
		b.Questions += n
	}
}

func (p *pulseBuffer) addReaction(room bson.ObjectID, emoji string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	m := p.reactions[room]
	if m == nil {
		m = map[string]int64{}
		p.reactions[room] = m
	}
	m[emoji]++
}

func (p *pulseBuffer) drain() (map[bson.ObjectID]map[time.Time]*model.PulseBucket, map[bson.ObjectID]map[string]int64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	b, r := p.buckets, p.reactions
	p.buckets = map[bson.ObjectID]map[time.Time]*model.PulseBucket{}
	p.reactions = map[bson.ObjectID]map[string]int64{}
	return b, r
}

func (s *Service) flushPulse(ctx context.Context) {
	buckets, reactions := s.pulse.drain()
	var all []model.PulseBucket
	for room, m := range buckets {
		for _, b := range m {
			all = append(all, *b)
			_ = s.Lv.Publish(ctx, room.Hex(), "pulse", b)
		}
	}
	if err := s.St.FlushPulse(ctx, all); err != nil {
		s.Log.Warn("pulse flush failed; re-queueing", "err", err)
		for _, b := range all {
			s.pulse.add(b.RoomID, "votes", b.Votes)
			s.pulse.add(b.RoomID, "reactions", b.Reactions)
			s.pulse.add(b.RoomID, "joins", b.Joins)
			s.pulse.add(b.RoomID, "questions", b.Questions)
		}
	}
	for room, m := range reactions {
		var total int64
		for _, n := range m {
			total += n
		}
		_ = s.St.IncRoomStats(ctx, room, bson.M{"stats.reactions": total})
	}
}

func (s *Service) Pulse(ctx context.Context, roomID bson.ObjectID) ([]model.PulseBucket, error) {
	return s.St.PulseByRoom(ctx, roomID)
}

// ---------------------------------------------------------------- reactions

// Reactions are the room's emotional backchannel. They are deliberately
// ephemeral: totals live in Redis and the pulse timeline, not per-person.
var Reactions = []string{"🔥", "👏", "😂", "🤯", "💜", "👀"}

func validReaction(e string) bool {
	for _, r := range Reactions {
		if r == e {
			return true
		}
	}
	return false
}

// reactionBatch coalesces reactions per room into one broadcast every 250ms.
type reactionBatch struct {
	mu   sync.Mutex
	byRm map[bson.ObjectID]map[string]int64
}

var reactBatch = &reactionBatch{byRm: map[bson.ObjectID]map[string]int64{}}

func (s *Service) React(ctx context.Context, who ParticipantIdentity, emoji string) error {
	if !validReaction(emoji) {
		return E(http.StatusBadRequest, "invalid_reaction", "Unknown reaction.")
	}
	r, err := s.St.RoomByID(ctx, who.RoomID)
	if err != nil {
		return notFound(err, ErrRoomNotFound)
	}
	if !r.Settings.Reactions || r.Status != model.RoomLive {
		return E(http.StatusConflict, "reactions_off", "Reactions are turned off right now.")
	}
	ok, _, err := s.Lv.Allow(ctx, "react:"+who.ID.Hex(), s.Cfg.RLReactPer5s, 5*time.Second)
	if err != nil {
		s.Log.Warn("rate limiter unavailable", "err", err)
	}
	if !ok {
		return E(http.StatusTooManyRequests, "slow_down", "Easy there — give the room a second.")
	}
	_ = s.Lv.HIncr(ctx, "room:"+r.ID.Hex()+":reactions", emoji, 1)
	s.pulse.add(r.ID, "reactions", 1)
	s.pulse.addReaction(r.ID, emoji)
	reactBatch.mu.Lock()
	m := reactBatch.byRm[r.ID]
	if m == nil {
		m = map[string]int64{}
		reactBatch.byRm[r.ID] = m
		time.AfterFunc(250*time.Millisecond, func() {
			reactBatch.mu.Lock()
			burst := reactBatch.byRm[r.ID]
			delete(reactBatch.byRm, r.ID)
			reactBatch.mu.Unlock()
			c, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			_ = s.Lv.Publish(c, r.ID.Hex(), "reactions", bson.M{"burst": burst})
		})
	}
	m[emoji]++
	reactBatch.mu.Unlock()
	return nil
}

func (s *Service) ReactionTotals(ctx context.Context, roomID bson.ObjectID) map[string]int64 {
	m, err := s.Lv.HGetAll(ctx, "room:"+roomID.Hex()+":reactions")
	if err != nil {
		return map[string]int64{}
	}
	return m
}

// ---------------------------------------------------------------- Q&A

func (s *Service) Ask(ctx context.Context, who ParticipantIdentity, text string) (*model.Question, error) {
	r, err := s.St.RoomByID(ctx, who.RoomID)
	if err != nil {
		return nil, notFound(err, ErrRoomNotFound)
	}
	if !r.Settings.Questions || r.Status == model.RoomEnded {
		return nil, E(http.StatusConflict, "questions_off", "Questions are closed in this room.")
	}
	text = tally.CleanText(text)
	if l := utf8.RuneCountInString(text); l < 3 || l > 280 {
		return nil, E(http.StatusBadRequest, "invalid_question", "Questions must be 3–280 characters.")
	}
	ok, _, rlErr := s.Lv.Allow(ctx, "ask:"+who.ID.Hex(), s.Cfg.RLAskPerMin, time.Minute)
	if rlErr != nil {
		s.Log.Warn("rate limiter unavailable", "err", rlErr)
	}
	if !ok {
		return nil, E(http.StatusTooManyRequests, "slow_down", "You've asked a few in a row — give the host a minute.")
	}
	p, err := s.St.ParticipantByID(ctx, who.ID)
	if err != nil {
		return nil, notFound(err, E(http.StatusUnauthorized, "not_joined", "Join the room first."))
	}
	status := model.QOpen
	if r.Settings.ModerateQuestions {
		status = model.QPending
	}
	q := &model.Question{ID: bson.NewObjectID(), RoomID: r.ID, ParticipantID: who.ID, Name: p.Name,
		Text: text, Status: status, CreatedAt: time.Now().UTC()}
	if err := s.St.InsertQuestion(ctx, q); err != nil {
		return nil, err
	}
	_ = s.St.IncRoomStats(ctx, r.ID, bson.M{"stats.questions": 1})
	s.pulse.add(r.ID, "questions", 1)
	s.publishQuestion(ctx, q)
	return q, nil
}

func (s *Service) Upvote(ctx context.Context, who ParticipantIdentity, qid bson.ObjectID) (*model.Question, error) {
	q, err := s.St.QuestionByID(ctx, qid)
	if err != nil || q.RoomID != who.RoomID {
		return nil, E(http.StatusNotFound, "question_not_found", "That question is gone.")
	}
	if q.Status != model.QOpen {
		return nil, E(http.StatusConflict, "question_closed", "This question isn't open for votes.")
	}
	if q.ParticipantID == who.ID {
		return nil, E(http.StatusConflict, "own_question", "You can't upvote your own question.")
	}
	q, added, err := s.St.Upvote(ctx, qid, who.ID)
	if err != nil {
		return nil, err
	}
	if added {
		s.publishQuestion(ctx, q)
	}
	return q, nil
}

// ModerateQuestion: approve | answer | reopen | hide | spotlight | unspotlight.
func (s *Service) ModerateQuestion(ctx context.Context, host, qid bson.ObjectID, action string) (*model.Question, error) {
	q, err := s.St.QuestionByID(ctx, qid)
	if err != nil {
		return nil, E(http.StatusNotFound, "question_not_found", "That question is gone.")
	}
	if _, err := s.OwnedRoom(ctx, host, q.RoomID); err != nil {
		return nil, err
	}
	var set bson.M
	switch action {
	case "approve", "reopen":
		set = bson.M{"status": model.QOpen}
	case "answer":
		set = bson.M{"status": model.QAnswered, "spotlight": false}
	case "hide":
		set = bson.M{"status": model.QHidden, "spotlight": false}
	case "spotlight":
		// Only one question is spotlighted on the big screen at a time.
		cur, _ := s.St.QuestionsByRoom(ctx, q.RoomID, true)
		for _, other := range cur {
			if other.Spotlight && other.ID != q.ID {
				if o, err := s.St.UpdateQuestion(ctx, bson.M{"_id": other.ID}, bson.M{"$set": bson.M{"spotlight": false}}); err == nil {
					s.publishQuestion(ctx, o)
				}
			}
		}
		set = bson.M{"spotlight": true, "status": model.QOpen}
	case "unspotlight":
		set = bson.M{"spotlight": false}
	default:
		return nil, E(http.StatusBadRequest, "invalid_action", "Unknown action.")
	}
	q, err = s.St.UpdateQuestion(ctx, bson.M{"_id": qid}, bson.M{"$set": set})
	if err != nil {
		return nil, err
	}
	s.publishQuestion(ctx, q)
	return q, nil
}

// publishQuestion broadcasts a question update. Pending and hidden questions
// are sent on a host-only channel type so the hub never forwards them to
// participants or screens (hidden ones go out as a removal).
func (s *Service) publishQuestion(ctx context.Context, q *model.Question) {
	typ := "qa"
	if q.Status == model.QPending {
		typ = "qa.host"
	}
	if q.Status == model.QHidden {
		_ = s.Lv.Publish(ctx, q.RoomID.Hex(), "qa.removed", bson.M{"id": q.ID.Hex()})
		typ = "qa.host"
	}
	_ = s.Lv.Publish(ctx, q.RoomID.Hex(), typ, q)
}
