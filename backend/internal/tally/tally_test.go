package tally

import (
	"errors"
	"strconv"
	"testing"

	"github.com/Jaiwin10/pollsy/backend/internal/model"
)

var seq int

func id() string { seq++; return "id" + strconv.Itoa(seq) }

func choice(kind string, labels ...string) *model.Activity {
	a := &model.Activity{Kind: kind, Prompt: "Which one?"}
	for _, l := range labels {
		a.Options = append(a.Options, model.Option{Label: l})
	}
	return a
}

func TestNormalizeActivity(t *testing.T) {
	cases := []struct {
		name string
		a    *model.Activity
		ok   bool
	}{
		{"valid choice", choice(model.KindChoice, "A", "B"), true},
		{"one option", choice(model.KindChoice, "A"), false},
		{"duplicate labels", choice(model.KindChoice, "Yes", " yes "), false},
		{"empty option", choice(model.KindMulti, "A", "  "), false},
		{"short prompt", &model.Activity{Kind: model.KindScale, Prompt: "Hi"}, false},
		{"unknown kind", &model.Activity{Kind: "poll", Prompt: "Valid prompt"}, false},
		{"scale default", &model.Activity{Kind: model.KindScale, Prompt: "Rate it"}, true},
		{"scale too wide", &model.Activity{Kind: model.KindScale, Prompt: "Rate it", Settings: model.ActivitySettings{ScaleMin: 0, ScaleMax: 11}}, false},
		{"words max 4", &model.Activity{Kind: model.KindWords, Prompt: "One word", Settings: model.ActivitySettings{MaxWords: 4}}, false},
		{"bad visibility", &model.Activity{Kind: model.KindWords, Prompt: "One word", Settings: model.ActivitySettings{Results: "sometimes"}}, false},
		{"bad timer", &model.Activity{Kind: model.KindWords, Prompt: "One word", Settings: model.ActivitySettings{TimerSec: -1}}, false},
	}
	for _, c := range cases {
		err := NormalizeActivity(c.a, id)
		if (err == nil) != c.ok {
			t.Errorf("%s: got err=%v, want ok=%v", c.name, err, c.ok)
		}
		if err != nil && !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: error should wrap ErrInvalid", c.name)
		}
	}
}

func TestNormalizeActivityDefaults(t *testing.T) {
	a := choice(model.KindMulti, "  Red  ", "Blue", "Green")
	if err := NormalizeActivity(a, id); err != nil {
		t.Fatal(err)
	}
	if a.Options[0].Label != "Red" || a.Options[0].ID == "" {
		t.Fatalf("options not cleaned: %+v", a.Options)
	}
	if a.Settings.MaxPicks != 3 || a.Settings.Results != model.ShowLive {
		t.Fatalf("defaults not applied: %+v", a.Settings)
	}
}

func ready(t *testing.T, a *model.Activity) *model.Activity {
	t.Helper()
	if err := NormalizeActivity(a, id); err != nil {
		t.Fatal(err)
	}
	return a
}

func ip(n int) *int { return &n }

func TestNormalizePayload(t *testing.T) {
	ch := ready(t, choice(model.KindChoice, "A", "B", "C"))
	mu := ready(t, choice(model.KindMulti, "A", "B", "C"))
	mu.Settings.MaxPicks = 2
	rk := ready(t, choice(model.KindRank, "A", "B", "C"))
	sc := ready(t, &model.Activity{Kind: model.KindScale, Prompt: "Rate it"})
	wd := ready(t, &model.Activity{Kind: model.KindWords, Prompt: "Describe", Settings: model.ActivitySettings{MaxWords: 2}})
	o := func(a *model.Activity, i int) string { return a.Options[i].ID }

	cases := []struct {
		name string
		a    *model.Activity
		p    model.Payload
		ok   bool
	}{
		{"choice ok", ch, model.Payload{Choices: []string{o(ch, 0)}}, true},
		{"choice two", ch, model.Payload{Choices: []string{o(ch, 0), o(ch, 1)}}, false},
		{"choice unknown", ch, model.Payload{Choices: []string{"nope"}}, false},
		{"multi ok", mu, model.Payload{Choices: []string{o(mu, 2), o(mu, 0)}}, true},
		{"multi too many", mu, model.Payload{Choices: []string{o(mu, 0), o(mu, 1), o(mu, 2)}}, false},
		{"multi dup counts once", mu, model.Payload{Choices: []string{o(mu, 0), o(mu, 0)}}, true},
		{"rank ok", rk, model.Payload{Ranking: []string{o(rk, 2), o(rk, 0), o(rk, 1)}}, true},
		{"rank missing", rk, model.Payload{Ranking: []string{o(rk, 2), o(rk, 0)}}, false},
		{"rank repeated", rk, model.Payload{Ranking: []string{o(rk, 2), o(rk, 2), o(rk, 1)}}, false},
		{"scale ok", sc, model.Payload{Value: ip(5)}, true},
		{"scale high", sc, model.Payload{Value: ip(6)}, false},
		{"scale nil", sc, model.Payload{}, false},
		{"words ok", wd, model.Payload{Words: []string{"Remote  First", "async"}}, true},
		{"words too many", wd, model.Payload{Words: []string{"a", "b", "c"}}, false},
		{"words symbols", wd, model.Payload{Words: []string{"<script>"}}, false},
		{"words blocked", wd, model.Payload{Words: []string{"shit"}}, false},
		{"words empty", wd, model.Payload{Words: []string{"   "}}, false},
	}
	for _, c := range cases {
		_, err := NormalizePayload(c.a, c.p)
		if (err == nil) != c.ok {
			t.Errorf("%s: got err=%v, want ok=%v", c.name, err, c.ok)
		}
	}

	// Canonical form: multi follows option order, words are lowercased & sorted.
	p, _ := NormalizePayload(mu, model.Payload{Choices: []string{o(mu, 2), o(mu, 0)}})
	if p.Choices[0] != o(mu, 0) {
		t.Errorf("multi not in option order: %v", p.Choices)
	}
	w, _ := NormalizePayload(wd, model.Payload{Words: []string{"Zebra", "apple"}})
	if w.Words[0] != "apple" || w.Words[1] != "zebra" {
		t.Errorf("words not canonical: %v", w.Words)
	}
}

func TestContributionDeltaAndBuild(t *testing.T) {
	rk := ready(t, choice(model.KindRank, "A", "B", "C"))
	a, b, c := rk.Options[0].ID, rk.Options[1].ID, rk.Options[2].ID
	first := Contribution(rk, model.Payload{Ranking: []string{a, b, c}})
	if first["p:"+a] != 2 || first["p:"+b] != 1 || first["p:"+c] != 0 || first["f:"+a] != 1 || first[VotersField] != 1 {
		t.Fatalf("rank contribution wrong: %v", first)
	}
	second := Contribution(rk, model.Payload{Ranking: []string{c, b, a}})
	d := Delta(first, second)
	if d[VotersField] != 0 || d["p:"+a] != -2 || d["p:"+c] != 2 || d["f:"+a] != -1 || d["f:"+c] != 1 {
		t.Fatalf("delta wrong: %v", d)
	}
	if _, ok := d["p:"+b]; ok {
		t.Fatalf("zero delta should be dropped: %v", d)
	}
	counts := map[string]int64{}
	Add(counts, first)
	Add(counts, d) // equivalent to the vote being changed
	r := Build(rk, counts)
	if r.Voters != 1 || r.Options[2].Points != 2 || r.Options[2].Firsts != 1 || r.Options[2].Pct != 100 {
		t.Fatalf("build wrong: %+v", r.Options)
	}

	sc := ready(t, &model.Activity{Kind: model.KindScale, Prompt: "Rate it"})
	sc.Settings.ScaleMin, sc.Settings.ScaleMax = 1, 5
	sum := map[string]int64{}
	for _, v := range []int{5, 4, 4} {
		Add(sum, Contribution(sc, model.Payload{Value: ip(v)}))
	}
	sr := Build(sc, sum).Scale
	if sr.Average != 4.33 || sr.Buckets[3] != 2 || sr.Buckets[4] != 1 {
		t.Fatalf("scale build wrong: %+v", sr)
	}

	wd := ready(t, &model.Activity{Kind: model.KindWords, Prompt: "Describe"})
	wd.HiddenWords = []string{"meh"}
	wc := map[string]int64{"w:bold": 3, "w:meh": 9, "w:fun": 3, VotersField: 12}
	wr := Build(wd, wc).Words
	if len(wr) != 2 || wr[0].Word != "bold" || wr[1].Word != "fun" {
		t.Fatalf("word cloud wrong: %+v", wr)
	}
}

func TestPayloadEqual(t *testing.T) {
	if !PayloadEqual(model.Payload{Value: ip(3)}, model.Payload{Value: ip(3)}) {
		t.Fatal("equal values")
	}
	if PayloadEqual(model.Payload{Value: ip(3)}, model.Payload{Value: ip(4)}) {
		t.Fatal("different values")
	}
	if PayloadEqual(model.Payload{Choices: []string{"a"}}, model.Payload{Choices: []string{"a", "b"}}) {
		t.Fatal("different choices")
	}
}
