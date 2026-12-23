// Package tally contains the pure, side-effect free rules of voting:
// validating activity definitions and answers, translating an answer into
// counter increments ("contribution"), and turning counters into results.
//
// Live counters are a flat map[string]int64 so that every activity kind can
// be aggregated by the same atomic Redis HINCRBY script:
//
//	_n         number of voters
//	o:<id>     choice / multi: votes for option <id>
//	v:<n>      scale: number of voters who picked value n
//	_sum       scale: sum of all values (average = _sum / _n)
//	p:<id>     rank: Borda points for option <id>
//	f:<id>     rank: number of first places for option <id>
//	w:<word>   words: number of people who submitted <word>
package tally

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
)

const VotersField = "_n"

var (
	ErrInvalid = errors.New("invalid answer")
)

// InvalidError carries a human readable reason.
type InvalidError struct{ Reason string }

func (e *InvalidError) Error() string { return e.Reason }
func (e *InvalidError) Unwrap() error { return ErrInvalid }

func invalid(format string, a ...any) error { return &InvalidError{Reason: fmt.Sprintf(format, a...)} }

// ---------------------------------------------------------------------------
// Activity definitions (host input)
// ---------------------------------------------------------------------------

const (
	MaxPromptLen      = 200
	MaxDescriptionLen = 400
	MaxOptionLen      = 80
	MaxOptions        = 10
	MaxWordLen        = 28
	MaxTimerSec       = 3600
	MaxQuizOptions    = 6
)

var validResults = map[string]bool{
	model.ShowLive: true, model.ShowAfterVote: true, model.ShowOnClose: true, model.ShowNever: true,
}

// NormalizeActivity validates and cleans a host-authored activity definition
// in place. Option IDs are generated server side when missing.
func NormalizeActivity(a *model.Activity, newID func() string) error {
	a.Prompt = cleanText(a.Prompt)
	a.Description = cleanText(a.Description)
	if l := utf8.RuneCountInString(a.Prompt); l < 3 || l > MaxPromptLen {
		return invalid("question must be 3–%d characters", MaxPromptLen)
	}
	if utf8.RuneCountInString(a.Description) > MaxDescriptionLen {
		return invalid("description must be at most %d characters", MaxDescriptionLen)
	}
	s := &a.Settings
	if s.Results == "" {
		s.Results = model.ShowLive
	}
	if !validResults[s.Results] {
		return invalid("unknown results visibility %q", s.Results)
	}
	if s.TimerSec < 0 || s.TimerSec > MaxTimerSec {
		return invalid("timer must be between 0 and %d seconds", MaxTimerSec)
	}

	if a.Kind != model.KindQuiz {
		s.Correct, s.Explain = nil, ""
	}
	switch a.Kind {
	case model.KindQuiz:
		if err := normalizeOptions(a, newID); err != nil {
			return err
		}
		if len(a.Options) > MaxQuizOptions {
			return invalid("a quiz question can have at most %d answers", MaxQuizOptions)
		}
		seen := map[string]bool{}
		correct := []string{}
		for _, id := range s.Correct {
			if hasOption(a, id) && !seen[id] {
				seen[id] = true
				correct = append(correct, id)
			}
		}
		if len(correct) == 0 {
			return invalid("mark the right answer")
		}
		if len(correct) == len(a.Options) {
			return invalid("at least one answer has to be wrong")
		}
		s.Correct = correct
		s.Explain = truncate(cleanText(s.Explain), 240)
		// A quiz is only fair if answers are final and the split stays hidden
		// until time is up. Players appear on the leaderboard by nickname.
		s.AllowChange, s.Anonymous, s.MaxPicks = false, false, 0
		if s.Results != model.ShowNever {
			s.Results = model.ShowOnClose
		}
	case model.KindChoice, model.KindMulti, model.KindRank:
		if err := normalizeOptions(a, newID); err != nil {
			return err
		}
		if a.Kind == model.KindMulti {
			if s.MaxPicks <= 0 || s.MaxPicks > len(a.Options) {
				s.MaxPicks = len(a.Options)
			}
		} else {
			s.MaxPicks = 0
		}
		if a.Kind == model.KindRank && len(a.Options) > 8 {
			return invalid("ranking supports at most 8 options")
		}
	case model.KindScale:
		a.Options = nil
		if s.ScaleMin == 0 && s.ScaleMax == 0 {
			s.ScaleMin, s.ScaleMax = 1, 5
		}
		if s.ScaleMin < 0 || s.ScaleMax > 10 || s.ScaleMax-s.ScaleMin < 1 {
			return invalid("scale must be within 0–10 and have at least two points")
		}
		s.MinLabel = truncate(cleanText(s.MinLabel), 40)
		s.MaxLabel = truncate(cleanText(s.MaxLabel), 40)
	case model.KindWords:
		a.Options = nil
		if s.MaxWords <= 0 {
			s.MaxWords = 1
		}
		if s.MaxWords > 3 {
			return invalid("word clouds accept at most 3 words per person")
		}
	default:
		return invalid("unknown activity type %q", a.Kind)
	}
	return nil
}

func normalizeOptions(a *model.Activity, newID func() string) error {
	if len(a.Options) < 2 {
		return invalid("add at least two answer options")
	}
	if len(a.Options) > MaxOptions {
		return invalid("at most %d answer options", MaxOptions)
	}
	seenLabel := map[string]bool{}
	seenID := map[string]bool{}
	for i := range a.Options {
		o := &a.Options[i]
		o.Label = cleanText(o.Label)
		if o.Label == "" || utf8.RuneCountInString(o.Label) > MaxOptionLen {
			return invalid("option %d must be 1–%d characters", i+1, MaxOptionLen)
		}
		key := strings.ToLower(o.Label)
		if seenLabel[key] {
			return invalid("option %q appears twice", o.Label)
		}
		seenLabel[key] = true
		if !validOptionID(o.ID) || seenID[o.ID] {
			o.ID = newID()
		}
		seenID[o.ID] = true
	}
	return nil
}

var optionIDRe = regexp.MustCompile(`^[a-z0-9]{2,12}$`)

func validOptionID(id string) bool { return optionIDRe.MatchString(id) }

// ---------------------------------------------------------------------------
// Answers (participant input)
// ---------------------------------------------------------------------------

// NormalizePayload validates a participant's answer against the activity and
// returns a canonical copy (deduplicated, trimmed, ordered where order does
// not matter) so equal answers compare equal.
func NormalizePayload(a *model.Activity, p model.Payload) (model.Payload, error) {
	switch a.Kind {
	case model.KindChoice, model.KindQuiz:
		if len(p.Choices) != 1 {
			return p, invalid("pick exactly one option")
		}
		if !hasOption(a, p.Choices[0]) {
			return p, invalid("unknown option")
		}
		return model.Payload{Choices: []string{p.Choices[0]}}, nil

	case model.KindMulti:
		if len(p.Choices) == 0 {
			return p, invalid("pick at least one option")
		}
		set := map[string]bool{}
		for _, c := range p.Choices {
			if !hasOption(a, c) {
				return p, invalid("unknown option")
			}
			set[c] = true
		}
		if len(set) > a.Settings.MaxPicks {
			return p, invalid("pick at most %d options", a.Settings.MaxPicks)
		}
		out := make([]string, 0, len(set))
		for _, o := range a.Options { // option order, not click order
			if set[o.ID] {
				out = append(out, o.ID)
			}
		}
		return model.Payload{Choices: out}, nil

	case model.KindScale:
		if p.Value == nil {
			return p, invalid("pick a value")
		}
		v := *p.Value
		if v < a.Settings.ScaleMin || v > a.Settings.ScaleMax {
			return p, invalid("value must be between %d and %d", a.Settings.ScaleMin, a.Settings.ScaleMax)
		}
		return model.Payload{Value: &v}, nil

	case model.KindRank:
		if len(p.Ranking) != len(a.Options) {
			return p, invalid("rank every option")
		}
		seen := map[string]bool{}
		for _, id := range p.Ranking {
			if !hasOption(a, id) || seen[id] {
				return p, invalid("ranking must contain each option exactly once")
			}
			seen[id] = true
		}
		return model.Payload{Ranking: append([]string(nil), p.Ranking...)}, nil

	case model.KindWords:
		if len(p.Words) == 0 {
			return p, invalid("type at least one word")
		}
		set := map[string]bool{}
		out := []string{}
		for _, w := range p.Words {
			nw, err := NormalizeWord(w)
			if err != nil {
				return p, err
			}
			if nw == "" || set[nw] {
				continue
			}
			set[nw] = true
			out = append(out, nw)
		}
		if len(out) == 0 {
			return p, invalid("type at least one word")
		}
		if len(out) > a.Settings.MaxWords {
			return p, invalid("at most %d words", a.Settings.MaxWords)
		}
		sort.Strings(out)
		return model.Payload{Words: out}, nil
	}
	return p, invalid("unknown activity type")
}

// NormalizeWord lowercases, trims and validates a word-cloud entry. Entries
// may be short phrases ("remote first") but only letters, digits, spaces,
// hyphens and apostrophes are allowed, and a small blocklist is applied.
func NormalizeWord(w string) (string, error) {
	w = strings.ToLower(strings.Join(strings.Fields(w), " "))
	if w == "" {
		return "", nil
	}
	if utf8.RuneCountInString(w) > MaxWordLen {
		return "", invalid("keep each entry under %d characters", MaxWordLen)
	}
	for _, r := range w {
		if !(unicode.IsLetter(r) || unicode.IsDigit(r) || r == ' ' || r == '-' || r == '\'') {
			return "", invalid("entries may only contain letters, numbers, spaces and hyphens")
		}
	}
	for _, part := range strings.FieldsFunc(w, func(r rune) bool { return r == ' ' || r == '-' }) {
		if blocked[part] {
			return "", invalid("let's keep it friendly — try another word")
		}
	}
	return w, nil
}

// A deliberately small blocklist; hosts can also hide any word live.
var blocked = map[string]bool{}

func init() {
	for _, w := range strings.Fields("fuck fucking shit bitch cunt dick pussy asshole bastard slut whore nigger nigga faggot retard rape") {
		blocked[w] = true
	}
}

func hasOption(a *model.Activity, id string) bool {
	for _, o := range a.Options {
		if o.ID == id {
			return true
		}
	}
	return false
}

// PayloadEqual reports whether two normalized payloads are identical.
func PayloadEqual(x, y model.Payload) bool {
	if (x.Value == nil) != (y.Value == nil) || (x.Value != nil && *x.Value != *y.Value) {
		return false
	}
	return eqStrings(x.Choices, y.Choices) && eqStrings(x.Ranking, y.Ranking) && eqStrings(x.Words, y.Words)
}

func eqStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// ---------------------------------------------------------------------------
// Contributions and deltas
// ---------------------------------------------------------------------------

// Contribution returns the counter increments one (normalized) answer adds.
func Contribution(a *model.Activity, p model.Payload) map[string]int64 {
	c := map[string]int64{VotersField: 1}
	switch a.Kind {
	case model.KindChoice, model.KindMulti, model.KindQuiz:
		for _, id := range p.Choices {
			c["o:"+id]++
		}
	case model.KindScale:
		if p.Value != nil {
			c["v:"+strconv.Itoa(*p.Value)]++
			c["_sum"] += int64(*p.Value)
		}
	case model.KindRank:
		n := len(p.Ranking)
		for i, id := range p.Ranking {
			c["p:"+id] += int64(n - 1 - i)
		}
		if n > 0 {
			c["f:"+p.Ranking[0]]++
		}
	case model.KindWords:
		for _, w := range p.Words {
			c["w:"+w]++
		}
	}
	return c
}

// Delta returns next - prev, dropping zero entries. prev may be nil (first vote).
func Delta(prev, next map[string]int64) map[string]int64 {
	d := map[string]int64{}
	for k, v := range next {
		d[k] += v
	}
	for k, v := range prev {
		d[k] -= v
	}
	for k, v := range d {
		if v == 0 {
			delete(d, k)
		}
	}
	return d
}

// Add accumulates src into dst.
func Add(dst, src map[string]int64) {
	for k, v := range src {
		dst[k] += v
	}
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

// MaxCloudWords bounds the word cloud payload.
const MaxCloudWords = 80

// Build converts raw counters into display-ready results.
func Build(a *model.Activity, counts map[string]int64) *model.Results {
	r := &model.Results{Voters: counts[VotersField]}
	switch a.Kind {
	case model.KindChoice, model.KindMulti, model.KindQuiz:
		for _, o := range a.Options {
			n := counts["o:"+o.ID]
			r.Options = append(r.Options, model.OptionResult{ID: o.ID, Label: o.Label, Count: n, Pct: pct(n, r.Voters)})
		}
	case model.KindRank:
		n := int64(len(a.Options))
		for _, o := range a.Options {
			pts := counts["p:"+o.ID]
			max := r.Voters * (n - 1)
			r.Options = append(r.Options, model.OptionResult{
				ID: o.ID, Label: o.Label, Points: pts, Firsts: counts["f:"+o.ID],
				Count: counts["f:"+o.ID], Pct: pct(pts, max),
			})
		}
	case model.KindScale:
		s := &model.ScaleResult{Min: a.Settings.ScaleMin, Max: a.Settings.ScaleMax}
		for v := s.Min; v <= s.Max; v++ {
			s.Buckets = append(s.Buckets, counts["v:"+strconv.Itoa(v)])
		}
		if r.Voters > 0 {
			s.Average = math.Round(float64(counts["_sum"])/float64(r.Voters)*100) / 100
		}
		r.Scale = s
	case model.KindWords:
		hidden := map[string]bool{}
		for _, w := range a.HiddenWords {
			hidden[w] = true
		}
		for k, v := range counts {
			if strings.HasPrefix(k, "w:") && v > 0 && !hidden[k[2:]] {
				r.Words = append(r.Words, model.WordResult{Word: k[2:], Count: v})
			}
		}
		sort.Slice(r.Words, func(i, j int) bool {
			if r.Words[i].Count != r.Words[j].Count {
				return r.Words[i].Count > r.Words[j].Count
			}
			return r.Words[i].Word < r.Words[j].Word
		})
		if len(r.Words) > MaxCloudWords {
			r.Words = r.Words[:MaxCloudWords]
		}
	}
	return r
}

func pct(n, total int64) float64 {
	if total <= 0 {
		return 0
	}
	return math.Round(float64(n)/float64(total)*1000) / 10
}

// ---------------------------------------------------------------------------
// Quiz scoring
// ---------------------------------------------------------------------------

// IsCorrect reports whether a quiz answer is right.
func IsCorrect(a *model.Activity, p model.Payload) bool {
	if len(p.Choices) != 1 {
		return false
	}
	for _, id := range a.Settings.Correct {
		if id == p.Choices[0] {
			return true
		}
	}
	return false
}

// Points scores a quiz answer: nothing when wrong; when right, 500 points plus
// up to 500 more for speed. Untimed questions are worth a flat 1,000. Scores
// are derived from the stored answer, so fixing an answer key re-scores everyone.
func Points(a *model.Activity, p model.Payload, elapsedMs int64) int64 {
	if !IsCorrect(a, p) {
		return 0
	}
	total := int64(a.Settings.TimerSec) * 1000
	if total <= 0 {
		return 1000
	}
	if elapsedMs < 0 {
		elapsedMs = 0
	}
	if elapsedMs > total {
		elapsedMs = total
	}
	return 1000 - 500*elapsedMs/total
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

// cleanText collapses whitespace and strips control characters.
func cleanText(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' {
			return -1
		}
		return r
	}, s)
	return strings.Join(strings.Fields(s), " ")
}

// CleanText is exported for other packages that accept free text.
func CleanText(s string) string { return cleanText(s) }

func truncate(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}
