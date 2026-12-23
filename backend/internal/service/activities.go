package service

import (
	"context"
	"net/http"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/tally"
)

type ActivityInput struct {
	Kind        string                 `json:"kind"`
	Prompt      string                 `json:"prompt"`
	Description string                 `json:"description"`
	Options     []model.Option         `json:"options"`
	Settings    model.ActivitySettings `json:"settings"`
}

func (in ActivityInput) toActivity() *model.Activity {
	return &model.Activity{Kind: in.Kind, Prompt: in.Prompt, Description: in.Description,
		Options: append([]model.Option(nil), in.Options...), Settings: in.Settings}
}

func invalidErr(err error) error {
	if ie, ok := err.(*tally.InvalidError); ok {
		return E(http.StatusBadRequest, "invalid", "%s", ie.Reason)
	}
	return err
}

func (s *Service) ListActivities(ctx context.Context, host, roomID bson.ObjectID) ([]model.Activity, error) {
	if _, err := s.OwnedRoom(ctx, host, roomID); err != nil {
		return nil, err
	}
	return s.St.ActivitiesByRoom(ctx, roomID)
}

const maxActivitiesPerRoom = 60

func (s *Service) CreateActivity(ctx context.Context, host, roomID bson.ObjectID, in ActivityInput) (*model.Activity, error) {
	r, err := s.OwnedRoom(ctx, host, roomID)
	if err != nil {
		return nil, err
	}
	n, err := s.St.CountActivities(ctx, r.ID)
	if err != nil {
		return nil, err
	}
	if n >= maxActivitiesPerRoom {
		return nil, E(http.StatusBadRequest, "too_many", "A room can hold up to %d activities.", maxActivitiesPerRoom)
	}
	a := in.toActivity()
	if err := tally.NormalizeActivity(a, newOptionID); err != nil {
		return nil, invalidErr(err)
	}
	now := time.Now().UTC()
	a.ID, a.RoomID, a.HostID, a.Order, a.Status = bson.NewObjectID(), r.ID, host, int(n), model.ActDraft
	a.CreatedAt, a.UpdatedAt = now, now
	if err := s.St.InsertActivity(ctx, a); err != nil {
		return nil, err
	}
	_, _ = s.St.UpdateRoom(ctx, r.ID, bson.M{})
	return a, nil
}

// ownedActivity loads an activity and verifies the host owns its room.
func (s *Service) ownedActivity(ctx context.Context, host, actID bson.ObjectID) (*model.Activity, *model.Room, error) {
	a, err := s.St.ActivityByID(ctx, actID)
	if err != nil {
		return nil, nil, notFound(err, ErrActNotFound)
	}
	r, err := s.OwnedRoom(ctx, host, a.RoomID)
	if err != nil {
		return nil, nil, err
	}
	return a, r, nil
}

func (s *Service) UpdateActivity(ctx context.Context, host, actID bson.ObjectID, in ActivityInput) (*model.Activity, error) {
	a, _, err := s.ownedActivity(ctx, host, actID)
	if err != nil {
		return nil, err
	}
	votes, err := s.St.CountVotes(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	next := in.toActivity()
	if votes > 0 {
		// Answers already reference these options: only wording and settings may change.
		if next.Kind != a.Kind || len(next.Options) != len(a.Options) {
			return nil, E(http.StatusConflict, "has_votes", "This activity already has answers, so its type and options are locked. Duplicate it to make a new version.")
		}
		for i := range next.Options {
			next.Options[i].ID = a.Options[i].ID
		}
		if a.Kind == model.KindScale && (next.Settings.ScaleMin != a.Settings.ScaleMin || next.Settings.ScaleMax != a.Settings.ScaleMax) {
			return nil, E(http.StatusConflict, "has_votes", "The scale range is locked once people have answered.")
		}
	}
	if err := tally.NormalizeActivity(next, newOptionID); err != nil {
		return nil, invalidErr(err)
	}
	set := bson.M{"kind": next.Kind, "prompt": next.Prompt, "description": next.Description,
		"options": next.Options, "settings": next.Settings, "updatedAt": time.Now().UTC()}
	if a.Settings.TimerSec > 0 && next.Settings.TimerSec == 0 && a.Status == model.ActLive {
		set["deadline"] = nil
	}
	out, err := s.St.UpdateActivityWhere(ctx, bson.M{"_id": a.ID}, bson.M{"$set": set})
	if err != nil {
		return nil, err
	}
	if out.Status != model.ActDraft {
		s.publishActivity(ctx, out)
		s.pub.schedule(out)
	}
	return out, nil
}

func (s *Service) DeleteActivity(ctx context.Context, host, actID bson.ObjectID) error {
	a, r, err := s.ownedActivity(ctx, host, actID)
	if err != nil {
		return err
	}
	if a.Status == model.ActLive || a.Status == model.ActPaused {
		return E(http.StatusConflict, "is_live", "Close this activity before deleting it.")
	}
	if err := s.St.DeleteActivity(ctx, a.ID); err != nil {
		return err
	}
	if r.ActiveActivityID != nil && *r.ActiveActivityID == a.ID {
		if r2, err := s.St.UpdateRoomWhere(ctx, bson.M{"_id": r.ID}, bson.M{"$unset": bson.M{"activeActivityId": ""}}); err == nil {
			s.publishRoom(ctx, r2)
		}
	}
	return s.renumber(ctx, r.ID)
}

func (s *Service) DuplicateActivity(ctx context.Context, host, actID bson.ObjectID) (*model.Activity, error) {
	a, _, err := s.ownedActivity(ctx, host, actID)
	if err != nil {
		return nil, err
	}
	in := ActivityInput{Kind: a.Kind, Prompt: a.Prompt, Description: a.Description, Options: a.Options, Settings: a.Settings}
	return s.CreateActivity(ctx, host, a.RoomID, in)
}

// Reorder sets the order of a room's activities to match ids.
func (s *Service) Reorder(ctx context.Context, host, roomID bson.ObjectID, ids []string) ([]model.Activity, error) {
	if _, err := s.OwnedRoom(ctx, host, roomID); err != nil {
		return nil, err
	}
	acts, err := s.St.ActivitiesByRoom(ctx, roomID)
	if err != nil {
		return nil, err
	}
	if len(ids) != len(acts) {
		return nil, E(http.StatusBadRequest, "invalid_order", "The new order must include every activity once.")
	}
	known := map[string]bool{}
	for _, a := range acts {
		known[a.ID.Hex()] = true
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if !known[id] || seen[id] {
			return nil, E(http.StatusBadRequest, "invalid_order", "The new order must include every activity once.")
		}
		seen[id] = true
	}
	for i, id := range ids {
		oid, _ := bson.ObjectIDFromHex(id)
		if _, err := s.St.UpdateActivityWhere(ctx, bson.M{"_id": oid, "roomId": roomID}, bson.M{"$set": bson.M{"order": i}}); err != nil {
			return nil, err
		}
	}
	_ = s.Lv.Publish(ctx, roomID.Hex(), "activities.order", bson.M{"ids": ids})
	return s.St.ActivitiesByRoom(ctx, roomID)
}

func (s *Service) renumber(ctx context.Context, roomID bson.ObjectID) error {
	acts, err := s.St.ActivitiesByRoom(ctx, roomID)
	if err != nil {
		return err
	}
	for i, a := range acts {
		if a.Order != i {
			if _, err := s.St.UpdateActivityWhere(ctx, bson.M{"_id": a.ID}, bson.M{"$set": bson.M{"order": i}}); err != nil {
				return err
			}
		}
	}
	return nil
}

// ---------------------------------------------------------------- lifecycle

// Control actions a host can take on an activity.
const (
	ActionLaunch     = "launch" // open it (closing whatever else is running)
	ActionPause      = "pause"  // stop accepting answers temporarily
	ActionResume     = "resume"
	ActionClose      = "close"        // final: freeze results
	ActionFocus      = "focus"        // show it on screens without opening it
	ActionHideScreen = "hide_results" // hide results on the presenter screen
	ActionShowScreen = "show_results"
)

func (s *Service) Control(ctx context.Context, host, actID bson.ObjectID, action string) (*model.Activity, error) {
	a, r, err := s.ownedActivity(ctx, host, actID)
	if err != nil {
		return nil, err
	}
	switch action {
	case ActionLaunch:
		return s.launch(ctx, r, a)
	case ActionPause:
		return s.pause(ctx, a)
	case ActionResume:
		return s.resume(ctx, a)
	case ActionClose:
		if a.Status != model.ActLive && a.Status != model.ActPaused {
			return nil, E(http.StatusConflict, "not_live", "Only a running activity can be closed.")
		}
		return s.closeActivity(ctx, a)
	case ActionFocus:
		r2, err := s.St.UpdateRoom(ctx, r.ID, bson.M{"activeActivityId": a.ID})
		if err != nil {
			return nil, err
		}
		s.publishRoom(ctx, r2)
		s.publishActivity(ctx, a)
		s.pub.schedule(a)
		return a, nil
	case ActionHideScreen, ActionShowScreen:
		out, err := s.St.UpdateActivityWhere(ctx, bson.M{"_id": a.ID}, bson.M{"$set": bson.M{"screenHidden": action == ActionHideScreen}})
		if err != nil {
			return nil, err
		}
		s.publishActivity(ctx, out)
		s.pub.schedule(out)
		return out, nil
	}
	return nil, E(http.StatusBadRequest, "invalid_action", "Unknown action.")
}

func (s *Service) launch(ctx context.Context, r *model.Room, a *model.Activity) (*model.Activity, error) {
	if err := s.launchable(ctx, r, a); err != nil {
		return nil, err
	}
	// Only one activity runs at a time: close the current one first.
	if r.ActiveActivityID != nil && *r.ActiveActivityID != a.ID {
		if cur, err := s.St.ActivityByID(ctx, *r.ActiveActivityID); err == nil && (cur.Status == model.ActLive || cur.Status == model.ActPaused) {
			if _, err := s.closeActivity(ctx, cur); err != nil {
				return nil, err
			}
		}
	}
	if err := s.ensureCounters(ctx, a); err != nil {
		s.Log.Warn("counters not ready at launch; will rebuild later", "activity", a.ID.Hex(), "err", err)
	}
	now := time.Now().UTC()
	set := bson.M{"status": model.ActLive, "updatedAt": now, "remainingSec": 0}
	if a.OpenedAt == nil {
		set["openedAt"] = now
	}
	unset := bson.M{"closedAt": "", "final": ""}
	if a.Settings.TimerSec > 0 {
		set["deadline"] = now.Add(time.Duration(a.Settings.TimerSec) * time.Second)
	} else {
		unset["deadline"] = ""
	}
	out, err := s.St.UpdateActivityWhere(ctx, bson.M{"_id": a.ID}, bson.M{"$set": set, "$unset": unset})
	if err != nil {
		return nil, err
	}
	roomSet := bson.M{"activeActivityId": out.ID}
	if r.Status == model.RoomDraft || r.Status == model.RoomEnded {
		roomSet["status"] = model.RoomLive
		if r.StartedAt == nil {
			roomSet["startedAt"] = now
		}
	}
	r2, err := s.St.UpdateRoom(ctx, r.ID, roomSet)
	if err != nil {
		return nil, err
	}
	s.publishRoom(ctx, r2)
	s.publishActivity(ctx, out)
	s.pub.schedule(out)
	s.Log.Info("activity launched", "room", r.Code, "activity", out.ID.Hex())
	return out, nil
}

func (s *Service) pause(ctx context.Context, a *model.Activity) (*model.Activity, error) {
	if a.Status != model.ActLive {
		return nil, E(http.StatusConflict, "not_live", "Only a live activity can be paused.")
	}
	set := bson.M{"status": model.ActPaused, "updatedAt": time.Now().UTC()}
	if a.Deadline != nil {
		rem := int(time.Until(*a.Deadline).Round(time.Second).Seconds())
		if rem < 1 {
			rem = 1
		}
		set["remainingSec"] = rem
	}
	out, err := s.St.UpdateActivityWhere(ctx, bson.M{"_id": a.ID, "status": model.ActLive},
		bson.M{"$set": set, "$unset": bson.M{"deadline": ""}})
	if err != nil {
		return nil, notFound(err, E(http.StatusConflict, "state_changed", "This activity just changed state. Refresh and try again."))
	}
	s.publishActivity(ctx, out)
	return out, nil
}

func (s *Service) resume(ctx context.Context, a *model.Activity) (*model.Activity, error) {
	if a.Status != model.ActPaused {
		return nil, E(http.StatusConflict, "not_paused", "Only a paused activity can be resumed.")
	}
	now := time.Now().UTC()
	set := bson.M{"status": model.ActLive, "updatedAt": now, "remainingSec": 0}
	if a.RemainingSec > 0 {
		set["deadline"] = now.Add(time.Duration(a.RemainingSec) * time.Second)
	}
	out, err := s.St.UpdateActivityWhere(ctx, bson.M{"_id": a.ID, "status": model.ActPaused}, bson.M{"$set": set})
	if err != nil {
		return nil, notFound(err, E(http.StatusConflict, "state_changed", "This activity just changed state. Refresh and try again."))
	}
	s.publishActivity(ctx, out)
	return out, nil
}

// closeActivity freezes an activity. Final results are computed from
// MongoDB (the source of truth), not from the live Redis counters, and the
// live counters are then realigned to match.
func (s *Service) closeActivity(ctx context.Context, a *model.Activity) (*model.Activity, error) {
	now := time.Now().UTC()
	out, err := s.St.UpdateActivityWhere(ctx,
		bson.M{"_id": a.ID, "status": bson.M{"$in": bson.A{model.ActLive, model.ActPaused}}},
		bson.M{"$set": bson.M{"status": model.ActClosed, "closedAt": now, "updatedAt": now, "remainingSec": 0},
			"$unset": bson.M{"deadline": ""}})
	if err != nil {
		return nil, notFound(err, E(http.StatusConflict, "state_changed", "This activity was already closed."))
	}
	counts, err := s.countsFromMongo(ctx, out)
	if err != nil {
		return nil, err
	}
	final := tally.Build(out, counts)
	out, err = s.St.UpdateActivityWhere(ctx, bson.M{"_id": out.ID}, bson.M{"$set": bson.M{"final": final}})
	if err != nil {
		return nil, err
	}
	// Realign live counters with the durable result (also reports drift).
	if live, err := s.Lv.Counts(ctx, out.ID.Hex()); err == nil && live[tally.VotersField] != counts[tally.VotersField] {
		s.Log.Warn("live counters drifted; realigning", "activity", out.ID.Hex(),
			"redis", live[tally.VotersField], "mongo", counts[tally.VotersField])
		_ = s.Rebuild(ctx, out)
	}
	s.publishActivity(ctx, out)
	_ = s.Lv.Publish(ctx, out.RoomID.Hex(), "results", s.resultsEvent(out, final))
	_ = s.Lv.Publish(ctx, out.RoomID.Hex(), "activity.closed", bson.M{"activityId": out.ID.Hex()})
	s.Log.Info("activity closed", "activity", out.ID.Hex(), "voters", final.Voters)
	return out, nil
}

// HideWord removes a word from a live word cloud (moderation).
func (s *Service) HideWord(ctx context.Context, host, actID bson.ObjectID, word string, hide bool) (*model.Activity, error) {
	a, _, err := s.ownedActivity(ctx, host, actID)
	if err != nil {
		return nil, err
	}
	if a.Kind != model.KindWords {
		return nil, E(http.StatusBadRequest, "not_words", "Only word clouds have words to hide.")
	}
	w, _ := tally.NormalizeWord(word)
	op := "$addToSet"
	if !hide {
		op = "$pull"
	}
	out, err := s.St.UpdateActivityWhere(ctx, bson.M{"_id": a.ID}, bson.M{op: bson.M{"hiddenWords": w}})
	if err != nil {
		return nil, err
	}
	if out.Final != nil {
		counts, err := s.countsFromMongo(ctx, out)
		if err == nil {
			out.Final = tally.Build(out, counts)
			_, _ = s.St.UpdateActivityWhere(ctx, bson.M{"_id": out.ID}, bson.M{"$set": bson.M{"final": out.Final}})
		}
	}
	s.publishActivity(ctx, out)
	s.pub.schedule(out)
	return out, nil
}

// expireTimers closes activities whose countdown has finished. The status
// filter makes this safe to run on every instance concurrently.
func (s *Service) expireTimers(ctx context.Context) {
	acts, err := s.St.ExpiredActivities(ctx, time.Now().UTC())
	if err != nil {
		s.Log.Warn("expire timers query failed", "err", err)
		return
	}
	for i := range acts {
		if _, err := s.closeActivity(ctx, &acts[i]); err == nil {
			s.Log.Info("timer finished", "activity", acts[i].ID.Hex())
		}
	}
}

// ---------------------------------------------------------------- events

// PublicActivity is the activity as participants and screens see it.
type PublicActivity struct {
	ID           string                 `json:"id"`
	Kind         string                 `json:"kind"`
	Prompt       string                 `json:"prompt"`
	Description  string                 `json:"description,omitempty"`
	Options      []model.Option         `json:"options"`
	Settings     model.ActivitySettings `json:"settings"`
	Status       string                 `json:"status"`
	ScreenHidden bool                   `json:"screenHidden"`
	Deadline     *time.Time             `json:"deadline,omitempty"`
	RemainingSec int                    `json:"remainingSec,omitempty"`
	Order        int                    `json:"order"`
	ServerNow    time.Time              `json:"serverNow"`
}

func ToPublic(a *model.Activity) PublicActivity {
	st := a.Settings
	if a.Status != model.ActClosed { // never leak a quiz answer while it can still be used
		st.Correct, st.Explain = nil, ""
	}
	return PublicActivity{ID: a.ID.Hex(), Kind: a.Kind, Prompt: a.Prompt, Description: a.Description,
		Options: a.Options, Settings: st, Status: a.Status, ScreenHidden: a.ScreenHidden,
		Deadline: a.Deadline, RemainingSec: a.RemainingSec, Order: a.Order, ServerNow: time.Now().UTC()}
}

func (s *Service) publishActivity(ctx context.Context, a *model.Activity) {
	if err := s.Lv.Publish(ctx, a.RoomID.Hex(), "activity", ToPublic(a)); err != nil {
		s.Log.Warn("publish activity failed", "activity", a.ID.Hex(), "err", err)
	}
}

// ResultsEvent carries results plus the metadata the WebSocket hub needs to
// decide who may receive them.
type ResultsEvent struct {
	ActivityID   string         `json:"activityId"`
	Status       string         `json:"status"`
	Visibility   string         `json:"visibility"`
	ScreenHidden bool           `json:"screenHidden"`
	Results      *model.Results `json:"results"`
}

func (s *Service) resultsEvent(a *model.Activity, r *model.Results) ResultsEvent {
	return ResultsEvent{ActivityID: a.ID.Hex(), Status: a.Status, Visibility: a.Settings.Results, ScreenHidden: a.ScreenHidden, Results: r}
}

// ParticipantMaySee applies an activity's visibility rule for participants.
// ShowAfterVote is enforced by the client UI only (results are not sensitive,
// the rule exists to avoid anchoring people before they answer).
func ParticipantMaySee(visibility, status string) bool {
	switch visibility {
	case model.ShowLive, model.ShowAfterVote:
		return true
	case model.ShowOnClose:
		return status == model.ActClosed
	}
	return false
}
