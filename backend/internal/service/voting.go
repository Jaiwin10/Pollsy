package service

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"sync"
	"time"

	"github.com/google/uuid"
	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"

	"github.com/Jaiwin10/pollsy/backend/internal/live"
	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/store"
	"github.com/Jaiwin10/pollsy/backend/internal/tally"
)

/*
Vote pipeline — how an answer becomes a live number

 1. Validate: token -> participant, activity is live and in their room,
    timer not expired, answer is valid for the activity type.
 2. MongoDB transaction (majority write concern):
      - upsert the participant's vote (unique on activityId+participantId),
      - insert a TallyEvent with the exact counter delta, marked pending.
    A retried request with the same requestId is recognised and answered
    with the stored result; no second event is written.
 3. After commit, apply the event to Redis with a Lua script that only
    increments if the event ID was never applied before (SADD guard).
 4. Mark the event applied in MongoDB.
 5. Schedule a debounced "results" broadcast via Redis Pub/Sub.

If step 3 or 4 fails (Redis down, process crash) the event stays pending and
the reconciler re-applies it; the SADD guard makes the retry harmless. If the
counters themselves are lost (Redis restart/eviction) they are rebuilt from
a consistent MongoDB snapshot. Only votes durably committed to MongoDB ever
reach the live counters, and each committed change is counted once.
*/

type VoteInput struct {
	Payload   model.Payload `json:"payload"`
	RequestID string        `json:"requestId"`
}

type VoteResult struct {
	Status  string        `json:"status"` // accepted | updated | unchanged | duplicate
	Payload model.Payload `json:"payload"`
	Rev     int           `json:"rev"`
}

var requestIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

var errVoteRace = errors.New("concurrent first vote")

func (s *Service) CastVote(ctx context.Context, who ParticipantIdentity, actID bson.ObjectID, in VoteInput) (*VoteResult, error) {
	if !requestIDRe.MatchString(in.RequestID) {
		return nil, E(http.StatusBadRequest, "invalid_request_id", "Missing or malformed request id.")
	}
	a, err := s.St.ActivityByID(ctx, actID)
	if err != nil {
		return nil, notFound(err, ErrActNotFound)
	}
	if a.RoomID != who.RoomID {
		return nil, E(http.StatusForbidden, "wrong_room", "This question belongs to another room.")
	}
	switch a.Status {
	case model.ActPaused:
		s.Stats.VotesRejected.Add(1)
		return nil, E(http.StatusConflict, "paused", "Voting is paused for a moment.")
	case model.ActClosed:
		s.Stats.VotesRejected.Add(1)
		return nil, E(http.StatusConflict, "closed", "Voting has closed for this question.")
	case model.ActLive:
	default:
		return nil, E(http.StatusConflict, "not_open", "This question isn't open yet.")
	}
	if a.Deadline != nil && time.Now().After(*a.Deadline) {
		s.Stats.VotesRejected.Add(1)
		return nil, E(http.StatusConflict, "closed", "Time's up for this question.")
	}
	payload, err := tally.NormalizePayload(a, in.Payload)
	if err != nil {
		s.Stats.VotesRejected.Add(1)
		return nil, invalidErr(err)
	}
	var elapsed int64
	if a.Kind == model.KindQuiz {
		elapsed = quizElapsed(a, time.Now())
	}
	name := ""
	if !a.Settings.Anonymous {
		if p, err := s.St.ParticipantByID(ctx, who.ID); err == nil {
			name = p.Name
		}
	}

	var (
		res   *VoteResult
		ev    *model.TallyEvent
		isNew bool
	)
	for attempt := 0; attempt < 3; attempt++ {
		res, ev, isNew = nil, nil, false
		err = s.St.Tx(ctx, func(ctx context.Context) error {
			res, ev, isNew = nil, nil, false
			now := time.Now().UTC()
			prev, err := s.St.VoteFor(ctx, a.ID, who.ID)
			var prevContribution map[string]int64
			switch {
			case err == nil:
				if prev.RequestID == in.RequestID {
					res = &VoteResult{Status: "duplicate", Payload: prev.Payload, Rev: prev.Rev}
					return nil
				}
				if tally.PayloadEqual(prev.Payload, payload) {
					res = &VoteResult{Status: "unchanged", Payload: prev.Payload, Rev: prev.Rev}
					return nil
				}
				if !a.Settings.AllowChange {
					return E(http.StatusConflict, "already_voted", "You've already answered this one.")
				}
				prevContribution = tally.Contribution(a, prev.Payload)
				r, err := s.St.Votes.UpdateOne(ctx, bson.M{"_id": prev.ID, "rev": prev.Rev}, bson.M{"$set": bson.M{
					"payload": payload, "requestId": in.RequestID, "rev": prev.Rev + 1, "updatedAt": now, "name": name,
				}})
				if err != nil {
					return err
				}
				if r.MatchedCount == 0 {
					return errVoteRace
				}
				res = &VoteResult{Status: "updated", Payload: payload, Rev: prev.Rev + 1}
			case errors.Is(err, store.ErrNotFound):
				v := model.Vote{ID: bson.NewObjectID(), ActivityID: a.ID, RoomID: a.RoomID, ParticipantID: who.ID,
					Name: name, Payload: payload, RequestID: in.RequestID, Rev: 1, ElapsedMs: elapsed, CreatedAt: now, UpdatedAt: now}
				if _, err := s.St.Votes.InsertOne(ctx, v); err != nil {
					if mongo.IsDuplicateKeyError(err) {
						return errVoteRace
					}
					return err
				}
				isNew = true
				res = &VoteResult{Status: "accepted", Payload: payload, Rev: 1}
			default:
				return err
			}
			delta := tally.Delta(prevContribution, tally.Contribution(a, payload))
			ev = &model.TallyEvent{ID: uuid.NewString(), ActivityID: a.ID, RoomID: a.RoomID, Delta: delta, Pending: true, CreatedAt: now}
			_, err = s.St.Events.InsertOne(ctx, ev)
			return err
		})
		if !errors.Is(err, errVoteRace) {
			break
		}
	}
	if err != nil {
		var se *Error
		if errors.As(err, &se) {
			if se.Code == "already_voted" {
				s.Stats.VotesDuplicate.Add(1)
			}
			return nil, err
		}
		if errors.Is(err, errVoteRace) {
			s.Stats.VotesDuplicate.Add(1)
			return nil, E(http.StatusConflict, "already_voted", "You've already answered this one.")
		}
		s.Log.Error("vote transaction failed", "activity", a.ID.Hex(), "err", err)
		return nil, ErrUnavailable
	}
	if ev == nil { // duplicate request or unchanged answer: nothing to count
		s.Stats.VotesDuplicate.Add(1)
		return res, nil
	}
	s.Stats.VotesAccepted.Add(1)
	s.applyEvents(ctx, a, []model.TallyEvent{*ev})
	if isNew {
		if err := s.St.IncRoomStats(ctx, a.RoomID, bson.M{"stats.votes": 1}); err != nil {
			s.Log.Warn("room stats update failed", "err", err)
		}
	}
	s.pulse.add(a.RoomID, "votes", 1)
	return res, nil
}

// ---------------------------------------------------------------- applying

// applyEvents pushes committed tally events into Redis, rebuilding the
// counters from MongoDB if they are missing, then marks them applied.
func (s *Service) applyEvents(ctx context.Context, a *model.Activity, evs []model.TallyEvent) {
	done := make([]string, 0, len(evs))
	for _, ev := range evs {
		_, err := s.Lv.ApplyEvent(ctx, a.ID.Hex(), ev.ID, ev.Delta)
		if errors.Is(err, live.ErrNotReady) {
			// Counters were lost or never created: rebuild from MongoDB. The
			// rebuild snapshot includes this (already committed) event.
			if err = s.Rebuild(ctx, a); err == nil {
				_, err = s.Lv.ApplyEvent(ctx, a.ID.Hex(), ev.ID, ev.Delta)
			}
		}
		if err != nil {
			s.Stats.EventsDeferred.Add(1)
			s.Log.Warn("tally event deferred to reconciler", "event", ev.ID, "err", err)
			continue
		}
		s.Stats.EventsApplied.Add(1)
		done = append(done, ev.ID)
	}
	if len(done) > 0 {
		if err := s.St.MarkEventsApplied(ctx, done); err != nil {
			// Harmless: the reconciler will re-apply, and the SADD guard drops it.
			s.Log.Warn("mark applied failed", "err", err)
		}
		s.pub.schedule(a)
	}
}

// reconcileOutbox re-applies tally events that were committed to MongoDB
// but not confirmed in Redis (crash, Redis outage, network error).
func (s *Service) reconcileOutbox(ctx context.Context) {
	evs, err := s.St.PendingEvents(ctx, time.Now().Add(-2*time.Second), 500)
	if err != nil || len(evs) == 0 {
		return
	}
	if err := s.Lv.Ping(ctx); err != nil {
		return // Redis still down; try again next tick
	}
	byAct := map[bson.ObjectID][]model.TallyEvent{}
	for _, e := range evs {
		byAct[e.ActivityID] = append(byAct[e.ActivityID], e)
	}
	for id, list := range byAct {
		a, err := s.St.ActivityByID(ctx, id)
		if err != nil {
			continue
		}
		s.applyEvents(ctx, a, list)
		s.Stats.ReconciledLater.Add(int64(len(list)))
	}
	s.Log.Info("reconciled pending tally events", "count", len(evs))
}

// ---------------------------------------------------------------- rebuild

// ensureCounters makes sure live counters exist for an activity.
func (s *Service) ensureCounters(ctx context.Context, a *model.Activity) error {
	if _, err := s.Lv.Counts(ctx, a.ID.Hex()); err == nil {
		return nil
	} else if !errors.Is(err, live.ErrNotReady) {
		return err
	}
	return s.Rebuild(ctx, a)
}

// Rebuild recomputes an activity's live counters from MongoDB.
//
// It reads every vote and every tally-event ID from one consistent snapshot,
// installs those counters and IDs atomically, then re-applies any event that
// was not part of the snapshot. Because every application is guarded by its
// event ID, the result equals "all committed votes, each counted once" no
// matter how rebuilds and live votes interleave.
func (s *Service) Rebuild(ctx context.Context, a *model.Activity) error {
	unlock, ok, err := s.Lv.Lock(ctx, a.ID.Hex(), 15*time.Second)
	if err != nil {
		return err
	}
	if !ok { // someone else is rebuilding; wait briefly for them
		for i := 0; i < 30; i++ {
			time.Sleep(100 * time.Millisecond)
			if _, err := s.Lv.Counts(ctx, a.ID.Hex()); err == nil {
				return nil
			}
		}
		return errors.New("rebuild in progress")
	}
	defer unlock()

	counts := map[string]int64{}
	snapshotIDs := map[string]bool{}
	ids := []string{}
	err = s.St.SnapshotTx(ctx, func(ctx context.Context) error {
		counts = map[string]int64{}
		snapshotIDs = map[string]bool{}
		ids = ids[:0]
		cur, err := s.St.Votes.Find(ctx, bson.M{"activityId": a.ID})
		if err != nil {
			return err
		}
		for cur.Next(ctx) {
			var v model.Vote
			if err := cur.Decode(&v); err != nil {
				return err
			}
			tally.Add(counts, tally.Contribution(a, v.Payload))
		}
		if err := cur.Err(); err != nil {
			return err
		}
		evs, err := s.St.EventsByActivity(ctx, a.ID)
		if err != nil {
			return err
		}
		for _, e := range evs {
			snapshotIDs[e.ID] = true
			ids = append(ids, e.ID)
		}
		return nil
	})
	if err != nil {
		return err
	}
	for k, v := range counts {
		if v == 0 {
			delete(counts, k)
		}
	}
	if err := s.Lv.ReplaceCounters(ctx, a.ID.Hex(), counts, ids); err != nil {
		return err
	}
	s.Stats.Rebuilds.Add(1)
	// Events committed after the snapshot (or applied to the old hash just
	// before the swap) are applied now; already-included ones are skipped.
	evs, err := s.St.EventsByActivity(ctx, a.ID)
	if err != nil {
		return err
	}
	for _, e := range evs {
		if snapshotIDs[e.ID] {
			continue
		}
		if _, err := s.Lv.ApplyEvent(ctx, a.ID.Hex(), e.ID, e.Delta); err != nil {
			return err
		}
	}
	s.Log.Info("live counters rebuilt from MongoDB", "activity", a.ID.Hex(), "voters", counts[tally.VotersField])
	return nil
}

// countsFromMongo aggregates the authoritative counters from stored votes.
func (s *Service) countsFromMongo(ctx context.Context, a *model.Activity) (map[string]int64, error) {
	votes, err := s.St.VotesByActivity(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	counts := map[string]int64{}
	for _, v := range votes {
		tally.Add(counts, tally.Contribution(a, v.Payload))
	}
	return counts, nil
}

// verifyCounters is a watchdog for live activities: if the Redis voter count
// disagrees with MongoDB twice in a row, the counters are rebuilt.
var suspect sync.Map

func (s *Service) verifyCounters(ctx context.Context) {
	acts, err := s.St.LiveActivities(ctx)
	if err != nil {
		return
	}
	pending, _ := s.St.CountPendingEvents(ctx)
	if pending > 0 {
		return // reconciler has work to do first
	}
	for i := range acts {
		a := &acts[i]
		key := a.ID.Hex()
		liveCounts, err := s.Lv.Counts(ctx, key)
		if errors.Is(err, live.ErrNotReady) {
			_ = s.Rebuild(ctx, a)
			continue
		}
		if err != nil {
			return
		}
		n, err := s.St.CountVotes(ctx, a.ID)
		if err != nil {
			return
		}
		if liveCounts[tally.VotersField] == n {
			suspect.Delete(key)
			continue
		}
		if _, seen := suspect.LoadOrStore(key, true); seen {
			s.Log.Warn("counter drift detected; rebuilding", "activity", key, "redis", liveCounts[tally.VotersField], "mongo", n)
			_ = s.Rebuild(ctx, a)
			suspect.Delete(key)
			s.pub.schedule(a)
		}
	}
}

// ---------------------------------------------------------------- results

// CurrentResults returns live results from Redis, falling back to MongoDB.
// The bool reports whether the fallback (degraded mode) was used.
func (s *Service) CurrentResults(ctx context.Context, a *model.Activity) (*model.Results, bool, error) {
	if a.Status == model.ActClosed && a.Final != nil {
		return a.Final, false, nil
	}
	counts, err := s.Lv.Counts(ctx, a.ID.Hex())
	if err == nil {
		return tally.Build(a, counts), false, nil
	}
	if errors.Is(err, live.ErrNotReady) {
		if rerr := s.Rebuild(ctx, a); rerr == nil {
			if counts, err = s.Lv.Counts(ctx, a.ID.Hex()); err == nil {
				return tally.Build(a, counts), false, nil
			}
		}
	}
	counts, merr := s.countsFromMongo(ctx, a)
	if merr != nil {
		return nil, true, merr
	}
	return tally.Build(a, counts), true, nil
}

// Consistency compares live Redis counters with MongoDB for an activity.
type Consistency struct {
	RedisVoters int64 `json:"redisVoters"`
	MongoVoters int64 `json:"mongoVoters"`
	Match       bool  `json:"match"`
	Pending     int64 `json:"pendingEvents"`
}

func (s *Service) CheckConsistency(ctx context.Context, host, actID bson.ObjectID) (*Consistency, error) {
	a, _, err := s.ownedActivity(ctx, host, actID)
	if err != nil {
		return nil, err
	}
	mc, err := s.countsFromMongo(ctx, a)
	if err != nil {
		return nil, err
	}
	rc, err := s.Lv.Counts(ctx, a.ID.Hex())
	if err != nil {
		rc = map[string]int64{}
	}
	pending, _ := s.St.Events.CountDocuments(ctx, bson.M{"activityId": a.ID, "pending": true})
	// Compare the union of keys; a missing key and a zero counter are equal.
	match := true
	for k, v := range mc {
		if rc[k] != v {
			match = false
		}
	}
	for k, v := range rc {
		if mc[k] != v {
			match = false
		}
	}
	return &Consistency{RedisVoters: rc[tally.VotersField], MongoVoters: mc[tally.VotersField], Match: match, Pending: pending}, nil
}

// resultsPublisher coalesces bursts of votes into at most one results
// broadcast per activity every ~120ms.
type resultsPublisher struct {
	s       *Service
	mu      sync.Mutex
	pending map[bson.ObjectID]*model.Activity
}

func newResultsPublisher(s *Service) *resultsPublisher {
	return &resultsPublisher{s: s, pending: map[bson.ObjectID]*model.Activity{}}
}

func (p *resultsPublisher) schedule(a *model.Activity) {
	p.mu.Lock()
	_, already := p.pending[a.ID]
	p.pending[a.ID] = a
	p.mu.Unlock()
	if already {
		return
	}
	time.AfterFunc(120*time.Millisecond, func() {
		p.mu.Lock()
		act := p.pending[a.ID]
		delete(p.pending, a.ID)
		p.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		// Re-read so status/visibility/hidden words are current.
		if fresh, err := p.s.St.ActivityByID(ctx, act.ID); err == nil {
			act = fresh
		}
		res, _, err := p.s.CurrentResults(ctx, act)
		if err != nil {
			p.s.Log.Warn("results broadcast skipped", "activity", act.ID.Hex(), "err", err)
			return
		}
		if err := p.s.Lv.Publish(ctx, act.RoomID.Hex(), "results", p.s.resultsEvent(act, res)); err != nil {
			p.s.Log.Warn("results publish failed", "err", err)
		}
	})
}
