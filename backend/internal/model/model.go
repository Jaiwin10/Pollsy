// Package model holds the persistent domain types stored in MongoDB.
package model

import (
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
)

type User struct {
	ID           bson.ObjectID `bson:"_id" json:"id"`
	Email        string        `bson:"email" json:"email"`
	Name         string        `bson:"name" json:"name"`
	PasswordHash string        `bson:"passwordHash" json:"-"`
	// Guest hosts try Pollsy without signing up. Registering upgrades the same
	// record, so nothing they made is lost; unclaimed guests expire.
	Guest bool `bson:"guest,omitempty" json:"guest,omitempty"`
	// TokenVersion is embedded in session tokens; bumping it signs out every device.
	TokenVersion int       `bson:"tokenVersion,omitempty" json:"-"`
	Admin        bool      `bson:"-" json:"admin,omitempty"` // derived from ADMIN_EMAILS
	CreatedAt    time.Time `bson:"createdAt" json:"createdAt"`
}

// Room status lifecycle: draft -> live -> ended. An ended room can be reopened.
const (
	RoomDraft = "draft"
	RoomLive  = "live"
	RoomEnded = "ended"
)

type RoomSettings struct {
	Reactions         bool   `bson:"reactions" json:"reactions"`
	Questions         bool   `bson:"questions" json:"questions"`
	ModerateQuestions bool   `bson:"moderateQuestions" json:"moderateQuestions"`
	RequireName       bool   `bson:"requireName" json:"requireName"`
	Accent            string `bson:"accent" json:"accent"`
	PublicResults     bool   `bson:"publicResults,omitempty" json:"publicResults"` // anyone with the link can view results
}

type RoomStats struct {
	Participants int64 `bson:"participants" json:"participants"`
	Votes        int64 `bson:"votes" json:"votes"`
	Reactions    int64 `bson:"reactions" json:"reactions"`
	Questions    int64 `bson:"questions" json:"questions"`
	PeakOnline   int64 `bson:"peakOnline" json:"peakOnline"`
}

type Room struct {
	ID               bson.ObjectID  `bson:"_id" json:"id"`
	HostID           bson.ObjectID  `bson:"hostId" json:"hostId"`
	Title            string         `bson:"title" json:"title"`
	Code             string         `bson:"code" json:"code"`
	Status           string         `bson:"status" json:"status"`
	ActiveActivityID *bson.ObjectID `bson:"activeActivityId,omitempty" json:"activeActivityId,omitempty"`
	Settings         RoomSettings   `bson:"settings" json:"settings"`
	PresenterKey     string         `bson:"presenterKey" json:"-"`
	Stats            RoomStats      `bson:"stats" json:"stats"`
	System           bool           `bson:"system,omitempty" json:"system,omitempty"`
	DailyKey         string         `bson:"dailyKey,omitempty" json:"-"`                // system room: the day its question belongs to
	Quick            bool           `bson:"quick,omitempty" json:"quick,omitempty"`     // made with the instant-poll composer
	Blocked          bool           `bson:"blocked,omitempty" json:"blocked,omitempty"` // taken down by an admin
	CreatedAt        time.Time      `bson:"createdAt" json:"createdAt"`
	UpdatedAt        time.Time      `bson:"updatedAt" json:"updatedAt"`
	StartedAt        *time.Time     `bson:"startedAt,omitempty" json:"startedAt,omitempty"`
	EndedAt          *time.Time     `bson:"endedAt,omitempty" json:"endedAt,omitempty"`
}

// Activity kinds.
const (
	KindChoice = "choice" // pick one
	KindMulti  = "multi"  // pick up to N
	KindScale  = "scale"  // rate on a numeric scale
	KindRank   = "rank"   // order all options
	KindWords  = "words"  // short free-text answers -> live word cloud
	KindQuiz   = "quiz"   // pick one, with right answers, points and a leaderboard
)

// Activity status lifecycle: draft -> live <-> paused -> closed (-> live again on reopen).
const (
	ActDraft  = "draft"
	ActLive   = "live"
	ActPaused = "paused"
	ActClosed = "closed"
)

// Participant result visibility.
const (
	ShowLive      = "live"       // results stream to participants immediately
	ShowAfterVote = "after_vote" // participants see results once they've answered
	ShowOnClose   = "on_close"   // participants see results when the host closes it
	ShowNever     = "never"      // only host and presenter screen see results
)

type Option struct {
	ID    string `bson:"id" json:"id"`
	Label string `bson:"label" json:"label"`
}

type ActivitySettings struct {
	Anonymous   bool   `bson:"anonymous" json:"anonymous"`
	AllowChange bool   `bson:"allowChange" json:"allowChange"`
	Results     string `bson:"results" json:"results"`
	TimerSec    int    `bson:"timerSec" json:"timerSec"`
	MaxPicks    int    `bson:"maxPicks,omitempty" json:"maxPicks,omitempty"`
	ScaleMin    int    `bson:"scaleMin,omitempty" json:"scaleMin,omitempty"`
	ScaleMax    int    `bson:"scaleMax,omitempty" json:"scaleMax,omitempty"`
	MinLabel    string `bson:"minLabel,omitempty" json:"minLabel,omitempty"`
	MaxLabel    string `bson:"maxLabel,omitempty" json:"maxLabel,omitempty"`
	MaxWords    int    `bson:"maxWords,omitempty" json:"maxWords,omitempty"`
	// Quiz only. Never sent to participants or screens before the question closes.
	Correct []string `bson:"correct,omitempty" json:"correct,omitempty"` // option IDs
	Explain string   `bson:"explain,omitempty" json:"explain,omitempty"` // shown with the answer
}

type Activity struct {
	ID           bson.ObjectID    `bson:"_id" json:"id"`
	RoomID       bson.ObjectID    `bson:"roomId" json:"roomId"`
	HostID       bson.ObjectID    `bson:"hostId" json:"-"`
	Order        int              `bson:"order" json:"order"`
	Kind         string           `bson:"kind" json:"kind"`
	Prompt       string           `bson:"prompt" json:"prompt"`
	Description  string           `bson:"description,omitempty" json:"description,omitempty"`
	Options      []Option         `bson:"options" json:"options"`
	Settings     ActivitySettings `bson:"settings" json:"settings"`
	Status       string           `bson:"status" json:"status"`
	ScreenHidden bool             `bson:"screenHidden" json:"screenHidden"`
	HiddenWords  []string         `bson:"hiddenWords,omitempty" json:"hiddenWords,omitempty"`
	Deadline     *time.Time       `bson:"deadline,omitempty" json:"deadline,omitempty"`
	RemainingSec int              `bson:"remainingSec,omitempty" json:"remainingSec,omitempty"`
	OpenedAt     *time.Time       `bson:"openedAt,omitempty" json:"openedAt,omitempty"`
	ClosedAt     *time.Time       `bson:"closedAt,omitempty" json:"closedAt,omitempty"`
	Final        *Results         `bson:"final,omitempty" json:"final,omitempty"`
	CreatedAt    time.Time        `bson:"createdAt" json:"createdAt"`
	UpdatedAt    time.Time        `bson:"updatedAt" json:"updatedAt"`
}

type Participant struct {
	ID       bson.ObjectID `bson:"_id" json:"id"`
	RoomID   bson.ObjectID `bson:"roomId" json:"roomId"`
	Name     string        `bson:"name,omitempty" json:"name,omitempty"`
	JoinedAt time.Time     `bson:"joinedAt" json:"joinedAt"`
	Via      string        `bson:"via,omitempty" json:"via,omitempty"` // link | code | qr
}

// Payload is a participant's answer. Which field is used depends on Activity.Kind.
type Payload struct {
	Choices []string `bson:"choices,omitempty" json:"choices,omitempty"` // choice, multi
	Value   *int     `bson:"value,omitempty" json:"value,omitempty"`     // scale
	Ranking []string `bson:"ranking,omitempty" json:"ranking,omitempty"` // rank
	Words   []string `bson:"words,omitempty" json:"words,omitempty"`     // words
}

// Vote is the durable record of one participant's answer to one activity.
// (activityId, participantId) is unique: one accepted vote per person per activity.
type Vote struct {
	ID            bson.ObjectID `bson:"_id" json:"id"`
	ActivityID    bson.ObjectID `bson:"activityId" json:"activityId"`
	RoomID        bson.ObjectID `bson:"roomId" json:"roomId"`
	ParticipantID bson.ObjectID `bson:"participantId" json:"-"`
	Name          string        `bson:"name,omitempty" json:"name,omitempty"`
	Payload       Payload       `bson:"payload" json:"payload"`
	RequestID     string        `bson:"requestId" json:"-"`
	ElapsedMs     int64         `bson:"elapsedMs,omitempty" json:"-"` // quiz: how long they took, by the server clock
	Rev           int           `bson:"rev" json:"rev"`
	CreatedAt     time.Time     `bson:"createdAt" json:"createdAt"`
	UpdatedAt     time.Time     `bson:"updatedAt" json:"updatedAt"`
}

// TallyEvent is a transactional-outbox record. It is written in the same
// MongoDB transaction as the vote it describes, and holds the exact change
// the vote makes to the live Redis counters. Applying it to Redis is
// idempotent (keyed by ID), so it can be retried safely until it succeeds.
type TallyEvent struct {
	ID         string           `bson:"_id"`
	ActivityID bson.ObjectID    `bson:"activityId"`
	RoomID     bson.ObjectID    `bson:"roomId"`
	Delta      map[string]int64 `bson:"delta"`
	Pending    bool             `bson:"pending,omitempty"`
	CreatedAt  time.Time        `bson:"createdAt"`
	AppliedAt  *time.Time       `bson:"appliedAt,omitempty"`
}

// Question status.
const (
	QPending  = "pending" // awaiting host approval (moderated rooms)
	QOpen     = "open"
	QAnswered = "answered"
	QHidden   = "hidden"
)

type Question struct {
	ID            bson.ObjectID `bson:"_id" json:"id"`
	RoomID        bson.ObjectID `bson:"roomId" json:"roomId"`
	ParticipantID bson.ObjectID `bson:"participantId" json:"-"`
	Name          string        `bson:"name,omitempty" json:"name,omitempty"`
	Text          string        `bson:"text" json:"text"`
	Status        string        `bson:"status" json:"status"`
	Upvotes       int64         `bson:"upvotes" json:"upvotes"`
	Spotlight     bool          `bson:"spotlight" json:"spotlight"`
	CreatedAt     time.Time     `bson:"createdAt" json:"createdAt"`
}

type Upvote struct {
	QuestionID    bson.ObjectID `bson:"questionId"`
	ParticipantID bson.ObjectID `bson:"participantId"`
	CreatedAt     time.Time     `bson:"createdAt"`
}

// PulseBucket aggregates room activity into 10-second buckets. It is the
// durable copy of the "Live Pulse" timeline.
type PulseBucket struct {
	RoomID    bson.ObjectID `bson:"roomId" json:"-"`
	T         time.Time     `bson:"t" json:"t"`
	Votes     int64         `bson:"votes" json:"votes"`
	Reactions int64         `bson:"reactions" json:"reactions"`
	Joins     int64         `bson:"joins" json:"joins"`
	Questions int64         `bson:"questions" json:"questions"`
}

// Results is the computed, display-ready view of an activity's tally.
type Results struct {
	Voters  int64          `bson:"voters" json:"voters"`
	Options []OptionResult `bson:"options,omitempty" json:"options,omitempty"`
	Scale   *ScaleResult   `bson:"scale,omitempty" json:"scale,omitempty"`
	Words   []WordResult   `bson:"words,omitempty" json:"words,omitempty"`
}

type OptionResult struct {
	ID     string  `bson:"id" json:"id"`
	Label  string  `bson:"label" json:"label"`
	Count  int64   `bson:"count" json:"count"`
	Pct    float64 `bson:"pct" json:"pct"`
	Points int64   `bson:"points,omitempty" json:"points,omitempty"` // rank: Borda points
	Firsts int64   `bson:"firsts,omitempty" json:"firsts,omitempty"` // rank: #1 placements
}

type ScaleResult struct {
	Min     int     `bson:"min" json:"min"`
	Max     int     `bson:"max" json:"max"`
	Average float64 `bson:"average" json:"average"`
	Buckets []int64 `bson:"buckets" json:"buckets"` // index 0 == Min
}

type WordResult struct {
	Word  string `bson:"word" json:"word"`
	Count int64  `bson:"count" json:"count"`
}

// AbuseReport is one participant flagging a room for the site admins.
type AbuseReport struct {
	ID            bson.ObjectID `bson:"_id" json:"id"`
	RoomID        bson.ObjectID `bson:"roomId" json:"roomId"`
	ParticipantID bson.ObjectID `bson:"participantId" json:"-"`
	Reason        string        `bson:"reason" json:"reason"`
	Resolved      bool          `bson:"resolved" json:"resolved"`
	CreatedAt     time.Time     `bson:"createdAt" json:"createdAt"`
}
