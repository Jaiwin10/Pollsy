package service

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/tally"
)

func quizInput(prompt string, timer int) ActivityInput {
	return ActivityInput{Kind: model.KindQuiz, Prompt: prompt, Options: []model.Option{{ID: "aa", Label: "Right"}, {ID: "bb", Label: "Wrong"}, {ID: "cc", Label: "Also wrong"}},
		Settings: model.ActivitySettings{Correct: []string{"aa"}, TimerSec: timer, Explain: "Because.", AllowChange: true, Results: model.ShowLive}}
}

func (f *fixture) answer(t *testing.T, who ParticipantIdentity, a *model.Activity, opt string) {
	t.Helper()
	if _, err := f.s.CastVote(context.Background(), who, a.ID, VoteInput{Payload: model.Payload{Choices: []string{opt}}, RequestID: "req-" + who.ID.Hex() + a.ID.Hex()[18:]}); err != nil {
		t.Fatal(err)
	}
}

func TestQuizKeepsTheAnswerSecretAndScoresFairly(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	bad := quizInput("No key", 20)
	bad.Settings.Correct = []string{"zz"}
	if _, err := f.s.CreateActivity(ctx, f.host, f.room.ID, bad); code(err) != "invalid" {
		t.Fatalf("quiz without a right answer accepted: %v", err)
	}
	q1 := f.launch(t, f.activity(t, quizInput("First?", 20)))
	if q1.Settings.AllowChange || q1.Settings.Results != model.ShowOnClose {
		t.Fatalf("quiz settings not enforced: %+v", q1.Settings)
	}
	fast, slow, wrong := f.join(t), f.join(t), f.join(t)
	f.answer(t, fast, q1, "aa")
	f.answer(t, slow, q1, "aa")
	f.answer(t, wrong, q1, "bb")
	// Pretend the second player took 10 of the 20 seconds.
	if _, err := f.s.St.Votes.UpdateOne(ctx, bson.M{"participantId": slow.ID}, bson.M{"$set": bson.M{"elapsedMs": 10000}}); err != nil {
		t.Fatal(err)
	}
	see := func(who ParticipantIdentity) *Snapshot {
		snap, err := f.s.Snapshot(ctx, f.room, Viewer{Role: RoleParticipant, Participant: &who})
		if err != nil {
			t.Fatal(err)
		}
		return snap
	}
	if s := see(wrong); s.Activity.Settings.Correct != nil || s.Activity.Settings.Explain != "" || s.Results != nil || s.Leaderboard != nil {
		t.Fatal("answer, split or scores leaked while the question was open")
	}
	if _, err := f.s.Control(ctx, f.host, q1.ID, ActionClose); err != nil {
		t.Fatal(err)
	}
	s := see(slow)
	if len(s.Activity.Settings.Correct) != 1 || s.Results == nil || s.Leaderboard == nil || s.Leaderboard.Me == nil {
		t.Fatal("answer and standings should appear once closed")
	}
	if me := s.Leaderboard.Me; me.Points != 750 || me.Rank != 2 {
		t.Fatalf("slow but right: %+v, want 750 points in 2nd", me)
	}
	if top := s.Leaderboard.Top; len(top) != 3 || top[0].Points < 950 || top[2].Points != 0 {
		t.Fatalf("standings %+v", top)
	}
	if _, err := f.s.Control(ctx, f.host, q1.ID, ActionLaunch); code(err) != "quiz_revealed" {
		t.Fatalf("a revealed question was reopened: %v", err)
	}
	// Fixing the answer key re-scores everyone.
	fix := quizInput("First?", 20)
	fix.Settings.Correct = []string{"bb"}
	if _, err := f.s.UpdateActivity(ctx, f.host, q1.ID, fix); err != nil {
		t.Fatal(err)
	}
	if me := see(wrong).Leaderboard.Me; me.Rank != 1 || me.Points < 950 {
		t.Fatalf("re-score failed: %+v", me)
	}
	// Second, untimed question: the comeback shows as places gained.
	q2 := f.launch(t, f.activity(t, quizInput("Second?", 0)))
	f.answer(t, fast, q2, "aa")
	f.answer(t, slow, q2, "aa")
	if _, err := f.s.Control(ctx, f.host, q2.ID, ActionClose); err != nil {
		t.Fatal(err)
	}
	lb := see(wrong).Leaderboard
	if lb.Questions != 2 || lb.Top[0].Points != 1000 || lb.Me.Rank != 3 || lb.Me.Moved != -2 {
		t.Fatalf("after two questions: %+v me=%+v", lb.Top, lb.Me)
	}
}

func TestPublicResultsAreOptInAndHoldBackHiddenNumbers(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	open := f.activity(t, choiceInput(true))
	hiddenIn := choiceInput(true)
	hiddenIn.Settings.Results = model.ShowOnClose
	hidden := f.activity(t, hiddenIn)
	f.launch(t, open)
	f.launch(t, hidden)
	if _, err := f.s.PublicReport(ctx, f.room.Code); code(err) != "not_public" {
		t.Fatalf("private room was public: %v", err)
	}
	st := f.room.Settings
	st.PublicResults = true
	if _, err := f.s.UpdateRoom(ctx, f.host, f.room.ID, RoomInput{Settings: &st}); err != nil {
		t.Fatal(err)
	}
	rep, err := f.s.PublicReport(ctx, f.room.Code)
	if err != nil || len(rep.Activities) != 1 || rep.Activities[0].Activity.ID != open.ID.Hex() {
		t.Fatalf("expected only the visible question, got %+v %v", rep, err)
	}
	copyRoom, err := f.s.DuplicateRoom(ctx, f.host, f.room.ID)
	if err != nil {
		t.Fatal(err)
	}
	acts, _ := f.s.St.ActivitiesByRoom(ctx, copyRoom.ID)
	if len(acts) != 2 || acts[0].Status != model.ActDraft || copyRoom.Code == f.room.Code {
		t.Fatalf("copy is wrong: %+v", acts)
	}
}

func TestGuestsMergeAndExpire(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	member, _ := f.s.St.UserByID(ctx, f.host)
	g, _ := f.s.NewGuest(ctx)
	r, err := f.s.QuickPoll(ctx, g.ID, QuickInput{Prompt: "Tea or coffee?", Options: []string{"Tea", "Coffee"}})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.s.AdoptGuest(ctx, g, member); err != nil {
		t.Fatal(err)
	}
	if _, err := f.s.OwnedRoom(ctx, f.host, r.ID); err != nil {
		t.Fatalf("guest's poll wasn't moved to the account: %v", err)
	}
	old, _ := f.s.NewGuest(ctx)
	oldRoom, _ := f.s.QuickPoll(ctx, old.ID, QuickInput{Prompt: "Old poll?", Options: []string{"Yes", "No"}})
	fresh, _ := f.s.NewGuest(ctx)
	_, _ = f.s.St.UpdateUser(ctx, bson.M{"_id": old.ID}, bson.M{"$set": bson.M{"createdAt": time.Now().Add(-GuestLifetime - time.Hour)}})
	_, _ = f.s.St.UpdateUser(ctx, bson.M{"_id": f.host}, bson.M{"$set": bson.M{"createdAt": time.Now().Add(-10 * GuestLifetime)}})
	f.s.purgeGuests(ctx)
	if _, err := f.s.St.RoomByID(ctx, oldRoom.ID); err == nil {
		t.Fatal("expired guest's room is still there")
	}
	for _, id := range []bson.ObjectID{fresh.ID, f.host} {
		if _, err := f.s.St.UserByID(ctx, id); err != nil {
			t.Fatal("purge removed someone it shouldn't")
		}
	}
	if _, err := f.s.St.RoomByID(ctx, r.ID); err != nil {
		t.Fatal("purge removed a member's room")
	}
}

type fakeMail struct{ sent chan string }

func (m *fakeMail) Enabled() bool { return true }
func (m *fakeMail) Send(_ context.Context, _, _, text, _ string) error {
	m.sent <- text
	return nil
}

func TestPasswordResetIsPrivateAndSingleUse(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	if err := f.s.ForgotPassword(ctx, "x@example.com"); code(err) != "mail_off" {
		t.Fatalf("want mail_off, got %v", err)
	}
	m := &fakeMail{sent: make(chan string, 4)}
	f.s.Mail = m
	u, _ := f.s.St.UserByID(ctx, f.host)
	if err := f.s.ForgotPassword(ctx, "stranger@example.com"); err != nil {
		t.Fatalf("unknown address must look the same as a known one: %v", err)
	}
	if err := f.s.ForgotPassword(ctx, u.Email); err != nil {
		t.Fatal(err)
	}
	var tok string
	select {
	case text := <-m.sent:
		tok = strings.Fields(text[strings.Index(text, "/reset#")+7:])[0]
	case <-time.After(3 * time.Second):
		t.Fatal("no email")
	}
	session, _ := f.s.HostToken(u)
	if _, err := f.s.HostFromToken(ctx, tok); err == nil {
		t.Fatal("a reset link must not work as a session")
	}
	if _, err := f.s.ResetPassword(ctx, session, "attacker-pass"); err == nil {
		t.Fatal("a session must not work as a reset link")
	}
	if _, err := f.s.ResetPassword(ctx, tok, "a-new-password"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.s.Login(ctx, u.Email, "a-new-password"); err != nil {
		t.Fatal("new password doesn't work")
	}
	if _, err := f.s.HostFromToken(ctx, session); err == nil {
		t.Fatal("old sessions should end after a reset")
	}
	if _, err := f.s.ResetPassword(ctx, tok, "second-try-pass"); code(err) != "bad_reset" {
		t.Fatalf("reset link worked twice: %v", err)
	}
}

func TestReportAndTakeDown(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	a := f.launch(t, f.activity(t, choiceInput(true)))
	p := f.join(t)
	for range 2 { // a second report from the same person is folded into the first
		if err := f.s.ReportRoom(ctx, p, "Asks for passwords"); err != nil {
			t.Fatal(err)
		}
	}
	o, err := f.s.Admin(ctx)
	if err != nil || len(o.Reported) != 1 || len(o.Reported[0].Reasons) != 1 {
		t.Fatalf("reports %+v %v", o, err)
	}
	if err := f.s.BlockRoom(ctx, f.room.ID, true); err != nil {
		t.Fatal(err)
	}
	if _, err := f.s.Join(ctx, f.room.Code, JoinInput{}); code(err) != "room_blocked" {
		t.Fatalf("blocked room can be joined: %v", err)
	}
	if _, err := f.s.Control(ctx, f.host, a.ID, ActionLaunch); code(err) != "room_blocked" {
		t.Fatalf("host relaunched a blocked room: %v", err)
	}
	if o, _ := f.s.Admin(ctx); len(o.Reported) != 0 {
		t.Fatal("reports should be settled")
	}
}

func TestCSVNeutralisesFormulas(t *testing.T) {
	f := setup(t)
	in := choiceInput(true)
	in.Options[0].Label = "=HYPERLINK(1)"
	f.launch(t, f.activity(t, in))
	var b bytes.Buffer
	if _, err := f.s.WriteResultsCSV(context.Background(), f.host, f.room.ID, &b); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(b.String(), ",'=HYPERLINK(1),") {
		t.Fatalf("formula not neutralised: %s", b.String())
	}
}

func TestAIQuizDraft(t *testing.T) {
	f := setup(t)
	f.s.AI = &fakeAI{on: true, reply: `{"activities":[
		{"kind":"quiz","prompt":"Which gas do plants take in?","options":["Oxygen","Carbon dioxide","Helium","Neon"],"correct":1,"explain":"It feeds photosynthesis.","why":"Basics"},
		{"kind":"quiz","prompt":"Key out of range?","options":["A","B"],"correct":7,"why":"dropped"},
		{"kind":"choice","prompt":"Not a quiz?","options":["A","B"],"why":"dropped"}]}`}
	out, err := f.s.DraftActivities(context.Background(), f.host, DraftInput{Topic: "Photosynthesis", Mode: "quiz"})
	if err != nil || len(out) != 1 {
		t.Fatalf("got %d suggestions, %v", len(out), err)
	}
	s := out[0]
	if len(s.Settings.Correct) != 1 || s.Settings.Correct[0] != s.Options[1].ID || s.Settings.TimerSec != 20 {
		t.Fatalf("answer key lost: %+v", s)
	}
	f.activity(t, s.ActivityInput) // what the Studio sends back must be accepted
}

func TestDailyQuestionRotatesOnce(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	f.s.Cfg.DemoRoom = true
	if err := f.s.EnsureDemoRoom(ctx); err != nil {
		t.Fatal(err)
	}
	day := time.Date(2027, 1, 5, 9, 0, 0, 0, time.UTC)
	done := make(chan bool)
	for range 4 { // several instances wake up at once
		go func() { f.s.rotateDailyAt(ctx, day); done <- true }()
	}
	for range 4 {
		<-done
	}
	r, _ := f.s.St.RoomByCode(ctx, DemoCode)
	acts, _ := f.s.St.ActivitiesByRoom(ctx, r.ID)
	if len(acts) != 2 || acts[1].Prompt != dailyFor(day).Prompt || acts[1].Status != model.ActLive || acts[0].Status != model.ActClosed {
		t.Fatalf("rotation wrong: %+v", acts)
	}
	res, err := f.s.Join(ctx, DemoCode, JoinInput{})
	if err != nil {
		t.Fatal(err)
	}
	who, _ := f.s.ParseParticipant(res.Token)
	f.answer(t, who, &acts[1], acts[1].Options[1].ID)
	f.s.rotateDailyAt(ctx, day.AddDate(0, 0, 1))
	last, err := f.s.LastDaily(ctx)
	if err != nil || last == nil || last.Winner != acts[1].Options[1].Label || last.Voters != 1 {
		t.Fatalf("yesterday = %+v %v", last, err)
	}
	for i := range dailyQuestions { // every question must pass our own rules
		if err := tally.NormalizeActivity(dailyFor(day.AddDate(0, 0, i)), newOptionID); err != nil {
			t.Fatalf("question %d: %v", i, err)
		}
	}
}

func TestInstantPollClosesItself(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	in := QuickInput{Prompt: "Back in an hour?", Options: []string{"Yes", "No"}, CloseInMin: 60}
	r, err := f.s.QuickPoll(ctx, f.host, in)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := f.s.St.ActivityByID(ctx, *r.ActiveActivityID)
	if a.Deadline == nil || time.Until(*a.Deadline) < 59*time.Minute {
		t.Fatalf("deadline %v", a.Deadline)
	}
	_, _ = f.s.St.UpdateActivityWhere(ctx, bson.M{"_id": a.ID}, bson.M{"$set": bson.M{"deadline": time.Now().Add(-time.Second)}})
	f.s.expireTimers(ctx)
	if a, _ = f.s.St.ActivityByID(ctx, a.ID); a.Status != model.ActClosed {
		t.Fatal("still open")
	}
	in.CloseInMin = 99999999
	if _, err := f.s.QuickPoll(ctx, f.host, in); code(err) != "invalid_close" {
		t.Fatalf("want invalid_close, got %v", err)
	}
}
