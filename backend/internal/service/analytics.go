package service

import (
	"context"
	"encoding/csv"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
	"github.com/Jaiwin10/pollsy/backend/internal/store"
	"github.com/Jaiwin10/pollsy/backend/internal/tally"
)

type ActivityReport struct {
	Activity        model.Activity `json:"activity"`
	Results         *model.Results `json:"results"`
	Participation   float64        `json:"participation"`   // voters / people who joined, %
	MedianResponseS float64        `json:"medianResponseS"` // seconds from open to first answer
	Changed         int64          `json:"changed"`         // answers changed after first submission
}

type RoomReport struct {
	Room        HostRoom            `json:"room"`
	Activities  []ActivityReport    `json:"activities"`
	Pulse       []model.PulseBucket `json:"pulse"`
	Questions   []model.Question    `json:"questions"`
	Reactions   map[string]int64    `json:"reactions"`
	Leaderboard *Leaderboard        `json:"leaderboard,omitempty"`
	Totals      struct {
		Joined           int64   `json:"joined"`
		Answers          int64   `json:"answers"`
		Engaged          int64   `json:"engaged"`        // people who answered at least once
		EngagementRate   float64 `json:"engagementRate"` // engaged / joined, %
		AvgParticipation float64 `json:"avgParticipation"`
		DurationS        int64   `json:"durationS"`
	} `json:"totals"`
}

func (s *Service) Report(ctx context.Context, host, roomID bson.ObjectID) (*RoomReport, error) {
	r, err := s.OwnedRoom(ctx, host, roomID)
	if err != nil {
		return nil, err
	}
	acts, err := s.St.ActivitiesByRoom(ctx, roomID)
	if err != nil {
		return nil, err
	}
	joined, err := s.St.CountParticipants(ctx, roomID)
	if err != nil {
		return nil, err
	}
	rep := &RoomReport{Room: s.HostRoomView(ctx, r)}
	engaged := map[bson.ObjectID]bool{}
	var participationSum float64
	var counted int
	for i := range acts {
		a := &acts[i]
		votes, err := s.St.VotesByActivity(ctx, a.ID)
		if err != nil {
			return nil, err
		}
		counts := map[string]int64{}
		var delays []float64
		var changed int64
		for _, v := range votes {
			engaged[v.ParticipantID] = true
			if v.Rev > 1 {
				changed++
			}
			if a.OpenedAt != nil {
				if d := v.CreatedAt.Sub(*a.OpenedAt).Seconds(); d >= 0 {
					delays = append(delays, d)
				}
			}
		}
		res := a.Final
		if res == nil {
			counts, err = s.countsFromMongo(ctx, a)
			if err != nil {
				return nil, err
			}
			res = tally.Build(a, counts)
		}
		ar := ActivityReport{Activity: *a, Results: res, MedianResponseS: median(delays), Changed: changed}
		if joined > 0 && a.Status != model.ActDraft {
			ar.Participation = round1(float64(res.Voters) / float64(joined) * 100)
			participationSum += ar.Participation
			counted++
		}
		rep.Activities = append(rep.Activities, ar)
		rep.Totals.Answers += res.Voters
	}
	rep.Totals.Joined = joined
	rep.Totals.Engaged = int64(len(engaged))
	if joined > 0 {
		rep.Totals.EngagementRate = round1(float64(len(engaged)) / float64(joined) * 100)
	}
	if counted > 0 {
		rep.Totals.AvgParticipation = round1(participationSum / float64(counted))
	}
	if r.StartedAt != nil {
		end := time.Now()
		if r.EndedAt != nil {
			end = *r.EndedAt
		}
		rep.Totals.DurationS = int64(end.Sub(*r.StartedAt).Seconds())
	}
	if rep.Pulse, err = s.St.PulseByRoom(ctx, roomID); err != nil {
		return nil, err
	}
	if rep.Questions, err = s.St.QuestionsByRoom(ctx, roomID, true); err != nil {
		return nil, err
	}
	rep.Reactions = s.ReactionTotals(ctx, roomID)
	if rep.Leaderboard, err = s.LeaderboardFor(ctx, roomID, acts, nil); err != nil {
		return nil, err
	}
	return rep, nil
}

// Overview powers the host dashboard: totals, a per-room history strip and
// an engagement calendar (answers per day for the last 18 weeks).
type Overview struct {
	Rooms        int64            `json:"rooms"`
	LiveRooms    int64            `json:"liveRooms"`
	Participants int64            `json:"participants"`
	Answers      int64            `json:"answers"`
	Reactions    int64            `json:"reactions"`
	Questions    int64            `json:"questions"`
	Calendar     map[string]int64 `json:"calendar"` // YYYY-MM-DD -> answers
	Recent       []RecentRoom     `json:"recent"`
}

type RecentRoom struct {
	ID           string    `json:"id"`
	Title        string    `json:"title"`
	Code         string    `json:"code"`
	Status       string    `json:"status"`
	CreatedAt    time.Time `json:"createdAt"`
	Participants int64     `json:"participants"`
	Answers      int64     `json:"answers"`
}

func (s *Service) Overview(ctx context.Context, host bson.ObjectID, tz string) (*Overview, error) {
	if _, err := time.LoadLocation(tz); err != nil || tz == "" {
		tz = "UTC"
	}
	rooms, err := s.St.ListRooms(ctx, store.RoomFilter{HostID: host, Limit: 200})
	if err != nil {
		return nil, err
	}
	ov := &Overview{Calendar: map[string]int64{}, Recent: []RecentRoom{}}
	ids := bson.A{}
	for _, r := range rooms {
		ov.Rooms++
		if r.Status == model.RoomLive {
			ov.LiveRooms++
		}
		ov.Participants += r.Stats.Participants
		ov.Answers += r.Stats.Votes
		ov.Reactions += r.Stats.Reactions
		ov.Questions += r.Stats.Questions
		ids = append(ids, r.ID)
		if len(ov.Recent) < 12 {
			ov.Recent = append(ov.Recent, RecentRoom{ID: r.ID.Hex(), Title: r.Title, Code: r.Code, Status: r.Status,
				CreatedAt: r.CreatedAt, Participants: r.Stats.Participants, Answers: r.Stats.Votes})
		}
	}
	if len(ids) == 0 {
		return ov, nil
	}
	since := time.Now().UTC().AddDate(0, 0, -7*18)
	cur, err := s.St.Votes.Aggregate(ctx, bson.A{
		bson.M{"$match": bson.M{"roomId": bson.M{"$in": ids}, "createdAt": bson.M{"$gte": since}}},
		bson.M{"$group": bson.M{"_id": bson.M{"$dateToString": bson.M{"format": "%Y-%m-%d", "date": "$createdAt", "timezone": tz}}, "n": bson.M{"$sum": 1}}},
	})
	if err != nil {
		return nil, err
	}
	var rows []struct {
		ID string `bson:"_id"`
		N  int64  `bson:"n"`
	}
	if err := cur.All(ctx, &rows); err != nil {
		return nil, err
	}
	for _, row := range rows {
		ov.Calendar[row.ID] = row.N
	}
	return ov, nil
}

// ---------------------------------------------------------------- CSV

// WriteResultsCSV exports every activity's results in a room.
func (s *Service) WriteResultsCSV(ctx context.Context, host, roomID bson.ObjectID, w io.Writer) (string, error) {
	rep, err := s.Report(ctx, host, roomID)
	if err != nil {
		return "", err
	}
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"activity_no", "type", "question", "status", "answer", "count", "percent", "points", "first_places", "voters", "participation_pct"})
	for i, ar := range rep.Activities {
		a, res := ar.Activity, ar.Results
		base := []string{strconv.Itoa(i + 1), a.Kind, cell(a.Prompt), a.Status}
		tail := []string{strconv.FormatInt(res.Voters, 10), fmt.Sprintf("%.1f", ar.Participation)}
		switch a.Kind {
		case model.KindScale:
			for j, n := range res.Scale.Buckets {
				row := append(append([]string{}, base...), strconv.Itoa(res.Scale.Min+j), strconv.FormatInt(n, 10),
					pctStr(n, res.Voters), "", "")
				_ = cw.Write(append(row, tail...))
			}
			row := append(append([]string{}, base...), "average", fmt.Sprintf("%.2f", res.Scale.Average), "", "", "")
			_ = cw.Write(append(row, tail...))
		case model.KindWords:
			for _, wr := range res.Words {
				row := append(append([]string{}, base...), cell(wr.Word), strconv.FormatInt(wr.Count, 10), pctStr(wr.Count, res.Voters), "", "")
				_ = cw.Write(append(row, tail...))
			}
		default:
			for _, o := range res.Options {
				pts, firsts := "", ""
				if a.Kind == model.KindRank {
					pts, firsts = strconv.FormatInt(o.Points, 10), strconv.FormatInt(o.Firsts, 10)
				}
				row := append(append([]string{}, base...), cell(o.Label), strconv.FormatInt(o.Count, 10), fmt.Sprintf("%.1f", o.Pct), pts, firsts)
				_ = cw.Write(append(row, tail...))
			}
		}
	}
	cw.Flush()
	return slug(rep.Room.Title) + "-results.csv", cw.Error()
}

// WriteVotesCSV exports raw answers. Names appear only for identified
// (non-anonymous) activities; anonymous rows use a per-activity pseudonym.
func (s *Service) WriteVotesCSV(ctx context.Context, host, roomID bson.ObjectID, w io.Writer) (string, error) {
	r, err := s.OwnedRoom(ctx, host, roomID)
	if err != nil {
		return "", err
	}
	acts, err := s.St.ActivitiesByRoom(ctx, roomID)
	if err != nil {
		return "", err
	}
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"activity_no", "question", "submitted_at", "respondent", "answer", "times_changed"})
	for i := range acts {
		a := &acts[i]
		votes, err := s.St.VotesByActivity(ctx, a.ID)
		if err != nil {
			return "", err
		}
		labels := map[string]string{}
		for _, o := range a.Options {
			labels[o.ID] = o.Label
		}
		for j, v := range votes {
			who := fmt.Sprintf("respondent-%d", j+1)
			if !a.Settings.Anonymous && v.Name != "" {
				who = v.Name
			}
			_ = cw.Write([]string{strconv.Itoa(i + 1), cell(a.Prompt), v.CreatedAt.Format(time.RFC3339), cell(who),
				cell(describeAnswer(a, v.Payload, labels)), strconv.Itoa(v.Rev - 1)})
		}
	}
	cw.Flush()
	return slug(r.Title) + "-answers.csv", cw.Error()
}

func describeAnswer(a *model.Activity, p model.Payload, labels map[string]string) string {
	switch a.Kind {
	case model.KindScale:
		if p.Value != nil {
			return strconv.Itoa(*p.Value)
		}
	case model.KindWords:
		return strings.Join(p.Words, " | ")
	case model.KindRank:
		parts := []string{}
		for i, id := range p.Ranking {
			parts = append(parts, fmt.Sprintf("%d. %s", i+1, labels[id]))
		}
		return strings.Join(parts, " > ")
	default:
		parts := []string{}
		for _, id := range p.Choices {
			parts = append(parts, labels[id])
		}
		return strings.Join(parts, " | ")
	}
	return ""
}

// ---------------------------------------------------------------- helpers

func median(xs []float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	sort.Float64s(xs)
	m := len(xs) / 2
	if len(xs)%2 == 1 {
		return round1(xs[m])
	}
	return round1((xs[m-1] + xs[m]) / 2)
}

func round1(f float64) float64 { return float64(int64(f*10+0.5)) / 10 }

func pctStr(n, total int64) string {
	if total == 0 {
		return "0.0"
	}
	return fmt.Sprintf("%.1f", float64(n)/float64(total)*100)
}

// cell stops text typed by the public from running as a spreadsheet formula.
func cell(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}

func slug(s string) string {
	s = strings.ToLower(s)
	var b strings.Builder
	dash := false
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			dash = false
		} else if !dash && b.Len() > 0 {
			b.WriteByte('-')
			dash = true
		}
	}
	out := strings.TrimSuffix(b.String(), "-")
	if out == "" {
		return "pollsy-room"
	}
	if len(out) > 50 {
		out = out[:50]
	}
	return out
}
