package service

import (
	"context"
	"net/http"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/tally"
)

// ---------------------------------------------------------------- instant polls

type QuickInput struct {
	Prompt  string   `json:"prompt"`
	Options []string `json:"options"`
	Multi   bool     `json:"multi"`
	// Close voting by itself after this many minutes; 0 leaves it to the host.
	CloseInMin int `json:"closeInMin"`
}

const maxPollMinutes = 30 * 24 * 60

// QuickPoll turns one question into a live room in a single step.
func (s *Service) QuickPoll(ctx context.Context, host bson.ObjectID, in QuickInput) (*model.Room, error) {
	act := ActivityInput{Kind: model.KindChoice, Prompt: in.Prompt,
		Settings: model.ActivitySettings{Anonymous: true, AllowChange: true, Results: model.ShowAfterVote}}
	if in.Multi {
		act.Kind = model.KindMulti
	}
	for _, o := range in.Options {
		if tally.CleanText(o) != "" {
			act.Options = append(act.Options, model.Option{Label: o})
		}
	}
	if in.CloseInMin < 0 || in.CloseInMin > maxPollMinutes {
		return nil, E(http.StatusBadRequest, "invalid_close", "A poll can stay open for up to 30 days.")
	}
	probe := act.toActivity() // validate before creating anything
	if err := tally.NormalizeActivity(probe, newOptionID); err != nil {
		return nil, invalidErr(err)
	}
	title := probe.Prompt
	if rs := []rune(title); len(rs) > 80 {
		title = string(rs[:79]) + "…"
	}
	r, err := s.CreateRoom(ctx, host, RoomInput{Title: &title, Settings: &model.RoomSettings{Accent: "lime", PublicResults: true}})
	if err != nil {
		return nil, err
	}
	if _, err := s.St.UpdateRoom(ctx, r.ID, bson.M{"quick": true}); err != nil {
		return nil, err
	}
	a, err := s.CreateActivity(ctx, host, r.ID, act)
	if err != nil {
		return nil, err
	}
	if _, err := s.Control(ctx, host, a.ID, ActionLaunch); err != nil {
		return nil, err
	}
	if in.CloseInMin > 0 { // the timer worker closes it
		deadline := time.Now().UTC().Add(time.Duration(in.CloseInMin) * time.Minute)
		if _, err := s.St.UpdateActivityWhere(ctx, bson.M{"_id": a.ID}, bson.M{"$set": bson.M{"deadline": deadline}}); err != nil {
			return nil, err
		}
	}
	return s.St.RoomByID(ctx, r.ID)
}

// DuplicateRoom copies a room's setup, with no answers, ready to run again.
func (s *Service) DuplicateRoom(ctx context.Context, host, roomID bson.ObjectID) (*model.Room, error) {
	r, err := s.OwnedRoom(ctx, host, roomID)
	if err != nil {
		return nil, err
	}
	acts, err := s.St.ActivitiesByRoom(ctx, roomID)
	if err != nil {
		return nil, err
	}
	title := r.Title
	if rs := []rune(title); len(rs) > 83 {
		title = string(rs[:83])
	}
	title += " (copy)"
	st := r.Settings
	nr, err := s.CreateRoom(ctx, host, RoomInput{Title: &title, Settings: &st})
	if err != nil {
		return nil, err
	}
	for _, a := range acts {
		if _, err := s.CreateActivity(ctx, host, nr.ID, ActivityInput{Kind: a.Kind, Prompt: a.Prompt, Description: a.Description,
			Options: a.Options, Settings: a.Settings}); err != nil {
			return nil, err
		}
	}
	return nr, nil
}

// ---------------------------------------------------------------- public results

type PublicResult struct {
	Activity PublicActivity `json:"activity"`
	Results  *model.Results `json:"results"`
}

type PublicReport struct {
	Title      string         `json:"title"`
	Code       string         `json:"code"`
	Status     string         `json:"status"`
	Joined     int64          `json:"joined"`
	Answers    int64          `json:"answers"`
	Date       time.Time      `json:"date"`
	Activities []PublicResult `json:"activities"`
}

// PublicReport is the shareable results page. Hosts switch it on per room. It
// holds totals only (no names, questions or individual answers) and never
// shows a question's numbers before the audience itself could see them.
func (s *Service) PublicReport(ctx context.Context, code string) (*PublicReport, error) {
	r, err := s.RoomByCode(ctx, code)
	if err != nil {
		return nil, err
	}
	if !r.Settings.PublicResults || r.Status == model.RoomDraft {
		return nil, E(http.StatusNotFound, "not_public", "The host hasn't shared these results.")
	}
	acts, err := s.St.ActivitiesByRoom(ctx, r.ID)
	if err != nil {
		return nil, err
	}
	rep := &PublicReport{Title: r.Title, Code: r.Code, Status: r.Status, Joined: r.Stats.Participants, Date: r.CreatedAt, Activities: []PublicResult{}}
	if r.StartedAt != nil {
		rep.Date = *r.StartedAt
	}
	for i := range acts {
		a := &acts[i]
		if a.Status == model.ActDraft || !ParticipantMaySee(a.Settings.Results, a.Status) {
			continue
		}
		res, _, err := s.CurrentResults(ctx, a)
		if err != nil {
			return nil, err
		}
		rep.Answers += res.Voters
		rep.Activities = append(rep.Activities, PublicResult{Activity: ToPublic(a), Results: res})
	}
	return rep, nil
}
