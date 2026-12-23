package service

import (
	"context"
	"errors"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/store"
	"github.com/Jaiwin10/pollsy/backend/internal/tally"
)

// The question of the day runs in the system room on the home page. One
// question per UTC day, in a fixed order; votes are as real as in any room.
var dailyQuestions = [][]string{
	{"What makes a meeting actually worth it?", "A clear decision at the end", "Everyone gets heard", "It ends early", "Good snacks, honestly"},
	{"Tea or coffee?", "Tea", "Coffee", "Both, in that order", "Neither"},
	{"When do you do your best thinking?", "Early morning", "Afternoon", "Late at night", "In the shower"},
	{"Which would you give up for a year?", "Social media", "Sugar", "Streaming", "Takeaway food"},
	{"How do you take notes?", "Paper", "Phone", "Laptop", "I trust my memory"},
	{"Pick a superpower", "Flying", "Being invisible", "Pausing time", "Speaking every language"},
	{"What should schools teach more of?", "Money", "Cooking", "Critical thinking", "Mental health"},
	{"Mountains or beach?", "Mountains", "Beach", "A city break", "My own sofa"},
	{"How many unread emails do you have?", "Zero", "Under 100", "Hundreds", "I’d rather not say"},
	{"What makes a great teacher?", "Patience", "Humour", "Deep knowledge", "Real passion"},
	{"Best way to say thank you?", "A handwritten note", "Food", "Saying it in person", "Returning the favour"},
	{"Would you travel to space if it was free?", "Yes, tonight", "Only if it’s safe", "No thanks"},
	{"What do you do when you’re stuck?", "Take a walk", "Ask someone", "Keep pushing", "Sleep on it"},
	{"Which is hardest to learn?", "A language", "An instrument", "Cooking", "Coding"},
	{"What’s your phone battery anxiety level?", "Panic at 50%", "Panic at 20%", "I live on 1%"},
	{"Films: cinema or home?", "Cinema", "Home", "Depends on the film"},
	{"What makes a city great?", "The food", "The people", "Public transport", "Green space"},
	{"Is a hot dog a sandwich?", "Yes", "No", "I need to sit down"},
	{"How early do you get to the airport?", "Three hours", "Two hours", "As they close the gate"},
	{"What would you do with an extra hour a day?", "Sleep", "Exercise", "Family and friends", "A hobby"},
	{"Which decade had the best music?", "70s", "80s", "90s", "2000s or later"},
	{"Working from home or the office?", "Home", "Office", "A mix", "A café"},
	{"What’s the best pet?", "Dog", "Cat", "Something with fins", "A very good plant"},
	{"Does pineapple belong on pizza?", "Absolutely", "Never", "I’ll eat anything"},
	{"What do you notice first about someone?", "Their smile", "Their voice", "How they treat others", "Their shoes"},
	{"Window seat or aisle?", "Window", "Aisle", "Middle, for the chaos"},
	{"What’s the best season?", "Spring", "Summer", "Autumn", "Winter"},
	{"Read the book or watch the film first?", "Book first", "Film first", "Only ever one"},
	{"How do you make big decisions?", "Lists", "Gut feeling", "Ask everyone", "Put it off"},
	{"What’s the most useful thing to get better at?", "Listening", "Writing", "Saying no", "Focus"},
}

const dailyKeep = 30 // days of history kept in the system room

func dayKey(t time.Time) string { return t.UTC().Format("2006-01-02") }

func dailyFor(t time.Time) *model.Activity {
	q := dailyQuestions[int(t.UTC().Unix()/86400)%len(dailyQuestions)]
	a := &model.Activity{Kind: model.KindChoice, Prompt: q[0],
		Settings: model.ActivitySettings{Anonymous: true, AllowChange: true, Results: model.ShowLive}}
	for _, o := range q[1:] {
		a.Options = append(a.Options, model.Option{Label: o})
	}
	return a
}

// rotateDaily launches today's question. The conditional update on dailyKey
// lets exactly one instance win when several run.
func (s *Service) rotateDaily(ctx context.Context) { s.rotateDailyAt(ctx, time.Now()) }

func (s *Service) rotateDailyAt(ctx context.Context, now time.Time) {
	if !s.Cfg.DemoRoom {
		return
	}
	r, err := s.St.UpdateRoomWhere(ctx, bson.M{"code": DemoCode, "system": true, "dailyKey": bson.M{"$ne": dayKey(now)}},
		bson.M{"$set": bson.M{"dailyKey": dayKey(now)}})
	if errors.Is(err, store.ErrNotFound) {
		return // already done today, or no system room
	}
	undo := func(err error) { // let the next tick try again
		s.Log.Error("daily question failed", "err", err)
		_, _ = s.St.UpdateRoomWhere(ctx, bson.M{"code": DemoCode, "dailyKey": dayKey(now)}, bson.M{"$unset": bson.M{"dailyKey": ""}})
	}
	if err != nil {
		s.Log.Error("daily question failed", "err", err)
		return
	}
	acts, err := s.St.ActivitiesByRoom(ctx, r.ID)
	if err != nil {
		undo(err)
		return
	}
	a := dailyFor(now)
	if err := tally.NormalizeActivity(a, newOptionID); err != nil {
		undo(err)
		return
	}
	order := 0
	if len(acts) > 0 {
		order = acts[len(acts)-1].Order + 1
	}
	a.ID, a.RoomID, a.Order, a.Status, a.CreatedAt, a.UpdatedAt = bson.NewObjectID(), r.ID, order, model.ActDraft, now.UTC(), now.UTC()
	if err := s.St.InsertActivity(ctx, a); err != nil {
		undo(err)
		return
	}
	if _, err := s.launch(ctx, r, a); err != nil {
		_ = s.St.DeleteActivity(ctx, a.ID)
		undo(err)
		return
	}
	for i := 0; i < len(acts)-dailyKeep; i++ {
		_ = s.St.DeleteActivity(ctx, acts[i].ID)
	}
}

type DailyResult struct {
	Prompt string  `json:"prompt"`
	Winner string  `json:"winner"`
	Pct    float64 `json:"pct"`
	Voters int64   `json:"voters"`
}

// LastDaily is the most recent finished question that anyone answered.
func (s *Service) LastDaily(ctx context.Context) (*DailyResult, error) {
	r, err := s.St.RoomByCode(ctx, DemoCode)
	if errors.Is(err, store.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	acts, err := s.St.ActivitiesByRoom(ctx, r.ID)
	if err != nil {
		return nil, err
	}
	for i := len(acts) - 1; i >= 0; i-- {
		f := acts[i].Final
		if acts[i].Status != model.ActClosed || f == nil || f.Voters == 0 {
			continue
		}
		best := f.Options[0]
		for _, o := range f.Options {
			if o.Count > best.Count {
				best = o
			}
		}
		return &DailyResult{Prompt: acts[i].Prompt, Winner: best.Label, Pct: best.Pct, Voters: f.Voters}, nil
	}
	return nil, nil
}
