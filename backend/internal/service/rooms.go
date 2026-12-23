package service

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/store"
	"github.com/Jaiwin10/pollsy/backend/internal/tally"
)

var accentRe = regexp.MustCompile(`^(lime|coral|lavender|cobalt|butter|pink)$`)

const maxRoomsPerHost = 300

type RoomInput struct {
	Title    *string             `json:"title"`
	Settings *model.RoomSettings `json:"settings"`
}

func cleanRoomInput(in RoomInput) (title *string, settings *model.RoomSettings, err error) {
	if in.Title != nil {
		t := tally.CleanText(*in.Title)
		if l := utf8.RuneCountInString(t); l < 2 || l > 90 {
			return nil, nil, E(http.StatusBadRequest, "invalid_title", "Room name must be 2–90 characters.")
		}
		title = &t
	}
	if in.Settings != nil {
		st := *in.Settings
		if st.Accent == "" {
			st.Accent = "lime"
		}
		if !accentRe.MatchString(st.Accent) {
			return nil, nil, E(http.StatusBadRequest, "invalid_accent", "Unknown accent colour.")
		}
		settings = &st
	}
	return title, settings, nil
}

func (s *Service) CreateRoom(ctx context.Context, host bson.ObjectID, in RoomInput) (*model.Room, error) {
	if n, err := s.St.CountRooms(ctx, host); err != nil {
		return nil, err
	} else if n >= maxRoomsPerHost {
		return nil, E(http.StatusBadRequest, "too_many_rooms", "You have %d rooms, which is the limit. Delete a few old ones first.", n)
	}
	if in.Title == nil {
		t := "Untitled room"
		in.Title = &t
	}
	if in.Settings == nil {
		in.Settings = &model.RoomSettings{Reactions: true, Questions: true, Accent: "lime"}
	}
	title, settings, err := cleanRoomInput(in)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	r := &model.Room{
		ID: bson.NewObjectID(), HostID: host, Title: *title, Status: model.RoomDraft,
		Settings: *settings, PresenterKey: newSecret(), CreatedAt: now, UpdatedAt: now,
	}
	for attempt := 0; attempt < 6; attempt++ {
		r.Code = newRoomCode()
		err = s.St.InsertRoom(ctx, r)
		if !mongo.IsDuplicateKeyError(err) {
			break
		}
	}
	if err != nil {
		return nil, err
	}
	s.Log.Info("room created", "room", r.ID.Hex(), "code", r.Code)
	return r, nil
}

// OwnedRoom loads a room and checks that host owns it.
func (s *Service) OwnedRoom(ctx context.Context, host, roomID bson.ObjectID) (*model.Room, error) {
	r, err := s.St.RoomByID(ctx, roomID)
	if err != nil {
		return nil, notFound(err, ErrRoomNotFound)
	}
	if r.HostID != host {
		return nil, ErrForbidden
	}
	return r, nil
}

func (s *Service) RoomByCode(ctx context.Context, code string) (*model.Room, error) {
	code = strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(code), "-", ""))
	if len(code) != 6 {
		return nil, ErrRoomNotFound
	}
	r, err := s.St.RoomByCode(ctx, code)
	if err != nil {
		return nil, notFound(err, ErrRoomNotFound)
	}
	if r.Blocked {
		return nil, ErrRoomBlocked
	}
	return r, nil
}

func (s *Service) UpdateRoom(ctx context.Context, host, roomID bson.ObjectID, in RoomInput) (*model.Room, error) {
	if _, err := s.OwnedRoom(ctx, host, roomID); err != nil {
		return nil, err
	}
	title, settings, err := cleanRoomInput(in)
	if err != nil {
		return nil, err
	}
	set := bson.M{}
	if title != nil {
		set["title"] = *title
	}
	if settings != nil {
		set["settings"] = *settings
	}
	r, err := s.St.UpdateRoom(ctx, roomID, set)
	if err != nil {
		return nil, err
	}
	s.publishRoom(ctx, r)
	return r, nil
}

// SetRoomStatus moves the room through draft -> live -> ended (and back to live).
func (s *Service) SetRoomStatus(ctx context.Context, host, roomID bson.ObjectID, status string) (*model.Room, error) {
	r, err := s.OwnedRoom(ctx, host, roomID)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	set := bson.M{"status": status}
	switch status {
	case model.RoomLive:
		if r.Blocked {
			return nil, ErrRoomBlocked
		}
		if r.StartedAt == nil {
			set["startedAt"] = now
		}
	case model.RoomEnded:
		// Close whatever is still running so results are final.
		if r.ActiveActivityID != nil {
			if a, err := s.St.ActivityByID(ctx, *r.ActiveActivityID); err == nil && a.Status != model.ActClosed && a.Status != model.ActDraft {
				if _, err := s.closeActivity(ctx, a); err != nil {
					return nil, err
				}
			}
		}
		set["endedAt"] = now
	default:
		return nil, E(http.StatusBadRequest, "invalid_status", "Unknown room status.")
	}
	r, err = s.St.UpdateRoom(ctx, roomID, set)
	if err != nil {
		return nil, err
	}
	s.publishRoom(ctx, r)
	return r, nil
}

func (s *Service) DeleteRoom(ctx context.Context, host, roomID bson.ObjectID) error {
	r, err := s.OwnedRoom(ctx, host, roomID)
	if err != nil {
		return err
	}
	if r.System {
		return E(http.StatusBadRequest, "system_room", "The demo room can't be deleted.")
	}
	if err := s.St.DeleteRoom(ctx, roomID); err != nil {
		return err
	}
	_ = s.Lv.Publish(ctx, roomID.Hex(), "room.deleted", bson.M{})
	return nil
}

// RotatePresenterKey invalidates existing presenter links.
func (s *Service) RotatePresenterKey(ctx context.Context, host, roomID bson.ObjectID) (*model.Room, error) {
	if _, err := s.OwnedRoom(ctx, host, roomID); err != nil {
		return nil, err
	}
	return s.St.UpdateRoom(ctx, roomID, bson.M{"presenterKey": newSecret()})
}

// ---------------------------------------------------------------- joining

type JoinInput struct {
	Name  string `json:"name"`
	Via   string `json:"via"`
	Token string `json:"token"` // existing participant token for this room (rejoin)
}

type JoinResult struct {
	Token       string             `json:"token"`
	Participant *model.Participant `json:"participant"`
	Room        RoomPublic         `json:"room"`
	Rejoined    bool               `json:"rejoined"`
}

func cleanName(n string) (string, error) {
	n = tally.CleanText(n)
	if utf8.RuneCountInString(n) > 32 {
		return "", E(http.StatusBadRequest, "invalid_name", "Names can be up to 32 characters.")
	}
	if n != "" {
		for _, part := range strings.Fields(n) {
			if _, err := tally.NormalizeWord(part); err != nil && strings.Contains(err.Error(), "friendly") {
				return "", E(http.StatusBadRequest, "invalid_name", "Let's keep names friendly.")
			}
		}
	}
	return n, nil
}

func (s *Service) Join(ctx context.Context, code string, in JoinInput) (*JoinResult, error) {
	r, err := s.RoomByCode(ctx, code)
	if err != nil {
		return nil, err
	}
	if r.Status == model.RoomEnded {
		return nil, E(http.StatusGone, "room_ended", "This room has ended. Thanks for taking part!")
	}
	name, err := cleanName(in.Name)
	if err != nil {
		return nil, err
	}
	// Rejoin with an existing identity for this room (keeps one vote per device).
	if in.Token != "" {
		if id, err := s.ParseParticipant(in.Token); err == nil && id.RoomID == r.ID {
			if p, err := s.St.ParticipantByID(ctx, id.ID); err == nil {
				if name != "" && name != p.Name {
					_ = s.St.UpdateParticipantName(ctx, p.ID, name)
					p.Name = name
				}
				if r.Settings.RequireName && p.Name == "" {
					return nil, E(http.StatusBadRequest, "name_required", "This room asks for your name.")
				}
				return &JoinResult{Token: in.Token, Participant: p, Room: PublicRoom(r), Rejoined: true}, nil
			}
		}
	}
	if r.Settings.RequireName && name == "" {
		return nil, E(http.StatusBadRequest, "name_required", "This room asks for your name.")
	}
	via := in.Via
	if via != "link" && via != "code" && via != "qr" && via != "embed" {
		via = "link"
	}
	p := &model.Participant{ID: bson.NewObjectID(), RoomID: r.ID, Name: name, JoinedAt: time.Now().UTC(), Via: via}
	if err := s.St.InsertParticipant(ctx, p); err != nil {
		return nil, err
	}
	tok, err := s.participantToken(p)
	if err != nil {
		return nil, err
	}
	_ = s.St.IncRoomStats(ctx, r.ID, bson.M{"stats.participants": 1})
	s.pulse.add(r.ID, "joins", 1)
	s.announceJoins(r.ID)
	return &JoinResult{Token: tok, Participant: p, Room: PublicRoom(r)}, nil
}

// ---------------------------------------------------------------- views

// RoomPublic is what participants and presenter screens may see.
type RoomPublic struct {
	ID               string             `json:"id"`
	Code             string             `json:"code"`
	Title            string             `json:"title"`
	Status           string             `json:"status"`
	Settings         model.RoomSettings `json:"settings"`
	ActiveActivityID string             `json:"activeActivityId,omitempty"`
	Joined           int64              `json:"joined"`
	System           bool               `json:"system,omitempty"`
}

func PublicRoom(r *model.Room) RoomPublic {
	v := RoomPublic{ID: r.ID.Hex(), Code: r.Code, Title: r.Title, Status: r.Status, Settings: r.Settings, Joined: r.Stats.Participants, System: r.System}
	if r.ActiveActivityID != nil {
		v.ActiveActivityID = r.ActiveActivityID.Hex()
	}
	return v
}

// HostRoom adds host-only fields.
type HostRoom struct {
	*model.Room
	PresenterKey  string `json:"presenterKey"`
	ActivityCount int64  `json:"activityCount"`
}

func (s *Service) publishRoom(ctx context.Context, r *model.Room) {
	if err := s.Lv.Publish(ctx, r.ID.Hex(), "room", PublicRoom(r)); err != nil {
		s.Log.Warn("publish room failed", "room", r.ID.Hex(), "err", err)
	}
}

func (s *Service) ListRooms(ctx context.Context, host bson.ObjectID, q, status string) ([]HostRoom, error) {
	rooms, err := s.St.ListRooms(ctx, store.RoomFilter{HostID: host, Query: strings.TrimSpace(q), Status: status})
	if err != nil {
		return nil, err
	}
	out := make([]HostRoom, 0, len(rooms))
	for i := range rooms {
		n, _ := s.St.CountActivities(ctx, rooms[i].ID)
		out = append(out, HostRoom{Room: &rooms[i], PresenterKey: rooms[i].PresenterKey, ActivityCount: n})
	}
	return out, nil
}

func (s *Service) HostRoomView(ctx context.Context, r *model.Room) HostRoom {
	n, _ := s.St.CountActivities(ctx, r.ID)
	return HostRoom{Room: r, PresenterKey: r.PresenterKey, ActivityCount: n}
}

// ---------------------------------------------------------------- demo room

const DemoCode = "POLLSY"

// EnsureDemoRoom creates the public "lobby" room that powers the live demo on
// the landing page. Every vote in it is real and goes through the same
// pipeline as any other room.
func (s *Service) EnsureDemoRoom(ctx context.Context) error {
	if !s.Cfg.DemoRoom {
		return nil
	}
	r, err := s.St.RoomByCode(ctx, DemoCode)
	if err == nil {
		if r.ActiveActivityID != nil {
			if a, err := s.St.ActivityByID(ctx, *r.ActiveActivityID); err == nil {
				return s.ensureCounters(ctx, a)
			}
		}
		return nil
	}
	if !errors.Is(err, store.ErrNotFound) {
		return err
	}
	now := time.Now().UTC()
	r = &model.Room{
		ID: bson.NewObjectID(), HostID: bson.NilObjectID, Title: "The Pollsy Lobby", Code: DemoCode,
		Status: model.RoomLive, System: true, PresenterKey: newSecret(),
		Settings:  model.RoomSettings{Reactions: true, Accent: "lime"},
		CreatedAt: now, UpdatedAt: now, StartedAt: &now,
	}
	a := &model.Activity{
		ID: bson.NewObjectID(), RoomID: r.ID, Kind: model.KindChoice, Status: model.ActLive,
		Prompt: "What makes a meeting actually worth it?",
		Options: []model.Option{
			{Label: "A clear decision at the end"}, {Label: "Everyone gets heard"},
			{Label: "It ends early"}, {Label: "Good snacks, honestly"},
		},
		Settings:  model.ActivitySettings{Anonymous: true, AllowChange: true, Results: model.ShowLive},
		CreatedAt: now, UpdatedAt: now, OpenedAt: &now,
	}
	if err := tally.NormalizeActivity(a, newOptionID); err != nil {
		return err
	}
	r.ActiveActivityID = &a.ID
	if err := s.St.InsertRoom(ctx, r); err != nil {
		if mongo.IsDuplicateKeyError(err) {
			return nil // another instance won the race
		}
		return err
	}
	if err := s.St.InsertActivity(ctx, a); err != nil {
		return err
	}
	return s.ensureCounters(ctx, a)
}

// announceJoins coalesces a burst of joins into one "joined" broadcast per
// room every 500ms. Broadcasting every join to every socket is O(N²) when a
// whole lecture hall scans the QR code at once.
func (s *Service) announceJoins(roomID bson.ObjectID) {
	if _, pending := joinBatch.LoadOrStore(roomID, true); pending {
		return
	}
	time.AfterFunc(500*time.Millisecond, func() {
		joinBatch.Delete(roomID)
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if r, err := s.St.RoomByID(ctx, roomID); err == nil {
			_ = s.Lv.Publish(ctx, roomID.Hex(), "joined", bson.M{"joined": r.Stats.Participants})
		}
	})
}

var joinBatch sync.Map

// RecordPeak keeps the room's highest concurrent-online count.
func (s *Service) RecordPeak(ctx context.Context, roomID string, online int64) {
	if id, err := bson.ObjectIDFromHex(roomID); err == nil && online > 0 {
		_ = s.St.MaxPeakOnline(ctx, id, online)
	}
}
