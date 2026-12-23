package service

import (
	"context"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
)

// Roles that can watch a room live.
const (
	RoleHost        = "host"
	RoleParticipant = "participant"
	RolePresenter   = "presenter"
)

// Snapshot is the authoritative state of a room for one viewer. Clients load
// it on connect and after any detected gap in the event sequence, so missed
// Pub/Sub messages can never leave a screen permanently wrong.
type Snapshot struct {
	Role        string             `json:"role"`
	Room        RoomPublic         `json:"room"`
	Seq         int64              `json:"seq"`
	Online      int64              `json:"online"`
	Activity    *PublicActivity    `json:"activity"`
	Results     *model.Results     `json:"results"`
	Position    int                `json:"position"`
	Total       int                `json:"total"`
	MyVote      *model.Payload     `json:"myVote,omitempty"`
	Questions   []model.Question   `json:"questions"`
	MyUpvotes   []string           `json:"myUpvotes,omitempty"`
	Reactions   map[string]int64   `json:"reactions"`
	Degraded    bool               `json:"degraded"`
	Participant *model.Participant `json:"participant,omitempty"`
	Leaderboard *Leaderboard       `json:"leaderboard,omitempty"` // after a quiz question closes, and at the end
	Nickname    string             `json:"nickname,omitempty"`    // shown on leaderboards when no name was given
}

type Viewer struct {
	Role        string
	Participant *ParticipantIdentity
}

func (s *Service) Snapshot(ctx context.Context, r *model.Room, v Viewer) (*Snapshot, error) {
	snap := &Snapshot{Role: v.Role, Seq: s.Lv.Seq(ctx, r.ID.Hex()), Questions: []model.Question{}}
	// Re-read the room after taking the sequence number so state is never older than seq.
	if fresh, err := s.St.RoomByID(ctx, r.ID); err == nil {
		r = fresh
	}
	snap.Room = PublicRoom(r)
	online, err := s.Lv.Online(ctx, r.ID.Hex())
	if err != nil {
		snap.Degraded = true
	}
	snap.Online = online
	snap.Reactions = s.ReactionTotals(ctx, r.ID)

	acts, err := s.St.ActivitiesByRoom(ctx, r.ID)
	if err != nil {
		return nil, err
	}
	snap.Total = len(acts)
	if r.ActiveActivityID != nil {
		for i := range acts {
			a := &acts[i]
			if a.ID != *r.ActiveActivityID {
				continue
			}
			pub := ToPublic(a)
			snap.Activity, snap.Position = &pub, i+1
			if a.Status != model.ActDraft {
				res, degraded, err := s.CurrentResults(ctx, a)
				if err != nil {
					return nil, err
				}
				snap.Degraded = snap.Degraded || degraded
				switch v.Role {
				case RoleHost:
					snap.Results = res
				case RolePresenter:
					if !a.ScreenHidden {
						snap.Results = res
					}
				case RoleParticipant:
					if ParticipantMaySee(a.Settings.Results, a.Status) {
						snap.Results = res
					}
				}
			}
			if v.Participant != nil {
				if vote, err := s.St.VoteFor(ctx, a.ID, v.Participant.ID); err == nil {
					snap.MyVote = &vote.Payload
				}
			}
		}
	}

	if r.Settings.Questions || v.Role == RoleHost {
		qs, err := s.St.QuestionsByRoom(ctx, r.ID, v.Role == RoleHost)
		if err != nil {
			return nil, err
		}
		snap.Questions = qs
		if v.Participant != nil && len(qs) > 0 {
			ids := make([]bson.ObjectID, 0, len(qs))
			for _, q := range qs {
				ids = append(ids, q.ID)
			}
			if ups, err := s.St.UpvotedBy(ctx, ids, v.Participant.ID); err == nil {
				for id := range ups {
					snap.MyUpvotes = append(snap.MyUpvotes, id)
				}
			}
		}
	}
	quizDone := snap.Activity != nil && snap.Activity.Kind == model.KindQuiz && snap.Activity.Status == model.ActClosed
	if quizDone || r.Status == model.RoomEnded {
		var me *bson.ObjectID
		if v.Participant != nil {
			me = &v.Participant.ID
		}
		if lb, err := s.LeaderboardFor(ctx, r.ID, acts, me); err != nil {
			s.Log.Warn("leaderboard unavailable", "room", r.ID.Hex(), "err", err)
		} else {
			snap.Leaderboard = lb
		}
	}
	if v.Participant != nil {
		snap.Nickname = Nickname(v.Participant.ID)
		if p, err := s.St.ParticipantByID(ctx, v.Participant.ID); err == nil {
			snap.Participant = p
		}
	}
	return snap, nil
}
