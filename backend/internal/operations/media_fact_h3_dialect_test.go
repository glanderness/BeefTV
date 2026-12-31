package operations

import (
	"math"
	"strings"
	"testing"
)

func TestH3NormalizeNonDiegeticMusic(t *testing.T) {
	scrubCases := []string{
		"", "none", "N/A", "N/A (no piano, no score)", "no background music",
		"No music please", "without BGM", "no soundtrack", "无背景音乐", "无配乐", "不要音乐",
		"不要配乐", "无音乐",
	}
	for _, raw := range scrubCases {
		if got := normalizeH3NonDiegeticMusic(raw); got != "N/A" {
			t.Errorf("normalizeH3NonDiegeticMusic(%q) = %q, want N/A", raw, got)
		}
	}
	want := "tense low taiko drums and bowed erhu"
	if got := normalizeH3NonDiegeticMusic(want); got != want {
		t.Errorf("normalizeH3NonDiegeticMusic(%q) = %q, want %q", want, got, want)
	}
}

func TestH3Ref2VAWindowBoundaries(t *testing.T) {
	cases := []struct {
		dur       float64
		wantParts int
	}{
		{14.8, 1},
		{14.9, 2},
		{15.0, 2},
		{15.2, 2},
		{30.0, 3},
		{44.4, 3},
		{44.8, 4},
		{45.0, 4},
		{45.1, 4},
		{215.0, 13}, // clamped to 180s -> ceil(180/14.8)=13
	}
	for _, tc := range cases {
		wins := planH3Ref2VAWindows(tc.dur, 15)
		if len(wins) != tc.wantParts {
			t.Errorf("dur=%.1f: got %d windows (%+v), want %d", tc.dur, len(wins), wins, tc.wantParts)
			continue
		}
		for i, w := range wins {
			span := w[1] - w[0]
			if span > h3Ref2VAMaxWindowSec+1e-6 {
				t.Errorf("dur=%.1f win[%d]=%+v span=%.4f exceeds %.1f", tc.dur, i, w, span, h3Ref2VAMaxWindowSec)
			}
			if span < 1.0 {
				t.Errorf("dur=%.1f win[%d]=%+v created orphan tail span=%.4f", tc.dur, i, w, span)
			}
			if i > 0 && math.Abs(w[0]-wins[i-1][1]) > 1e-6 {
				t.Errorf("dur=%.1f gap between win[%d]=%+v and win[%d]=%+v", tc.dur, i-1, wins[i-1], i, w)
			}
		}
	}
}

func TestH3Ref2VAStraddlingShotAndNoFabricatedPicture2(t *testing.T) {
	ir := MediaFactIR{
		MediaMeta: MediaFactMeta{DurationSec: 29.6, AnalyzedSec: 29.6, HasAudio: true},
		Locations: []MediaFactLocation{
			{ID: "loc_in", Name: "暗阁室内", Details: "红灯笼青石板"},
			{ID: "loc_out", Name: "雨夜庭院", Details: "暴雨石阶"},
		},
		Entities: []MediaFactEntity{
			{ID: "hero", Role: "protagonist", Appearance: "玄衣女侠"},
			{ID: "guard", Role: "antagonist_group", Appearance: "青铜守卫"},
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 12, LocationID: "loc_in", Action: "主角潜入夺核", AudioCue: "轻响"},
			{Index: 2, StartSec: 12, EndSec: 18, LocationID: "loc_in", Action: "主角与守卫交锋", Dialogue: "站住！", AudioCue: "铁甲碰撞"},
			{Index: 3, StartSec: 18, EndSec: 29.6, LocationID: "loc_out", Action: "主角跃出庭院", AudioCue: "暴雨声"},
		},
	}
	res := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "minimax-h3-beeftv",
		IncludeAudio:       true,
		IncludeNegative:    true,
		ReplacementSubject: "玄衣女侠",
	})
	if res.PartCount != 2 {
		t.Fatalf("expected 2 x 14.8s windows for 29.6s, got %d", res.PartCount)
	}
	// Dialogue from shot [12, 18] (mid=15.0) must appear ONLY in window 2, never duplicated in both.
	w1Has := strings.Contains(res.Parts[0].Prompt, "站住！")
	w2Has := strings.Contains(res.Parts[1].Prompt, "站住！")
	if w1Has == w2Has {
		t.Fatalf("straddling shot dialogue must live in exactly one window (w1=%v, w2=%v)", w1Has, w2Has)
	}
	// Window 2 begins mid-shot so shot 2 must say Continue mid-action, NOT cut at 00:00.000.
	if !strings.Contains(res.Parts[1].Prompt, "Continue mid-action from the preceding segment") {
		t.Fatalf("expected continued-shot phrasing in window 2:\n%s", res.Parts[1].Prompt)
	}
	if strings.Contains(res.Parts[1].Prompt, "At 00:00.000, the camera cuts to") {
		t.Fatalf("window 2 must not emit 00:00.000 cut:\n%s", res.Parts[1].Prompt)
	}
	// Multiple entities -> neutral speaker label, never forcing <Subject 1>.
	if strings.Contains(res.Parts[1].Prompt, "<Subject 1> (S1) says: <d>[Chinese] 站住！</d>") {
		t.Fatalf("multi-entity window must not attribute unprefixed line to <Subject 1>:\n%s", res.Parts[1].Prompt)
	}
	if !strings.Contains(res.Parts[1].Prompt, "The speaking character (S1) says: <d>[Chinese] 站住！</d>") {
		t.Fatalf("expected neutral speaking character attribution:\n%s", res.Parts[1].Prompt)
	}
	// Never fabricate <Picture 2>, and resolve mixed locations per shot in window 2.
	if strings.Contains(res.Text, "<Picture 2>") {
		t.Fatalf("must not fabricate <Picture 2>:\n%s", res.Text)
	}
	if !strings.Contains(res.Parts[1].Prompt, "Setting: 雨夜庭院") {
		t.Fatalf("window 2 should resolve per-shot second location:\n%s", res.Parts[1].Prompt)
	}
}

func TestH3IncludeAudioFalseAndMultiSpeaker(t *testing.T) {
	ir := MediaFactIR{
		MediaMeta:  MediaFactMeta{DurationSec: 12, AnalyzedSec: 12, HasAudio: true},
		AudioFacts: MediaFactAudio{BGM: "dramatic strings", SpeechLanguage: "Chinese"},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 6, Action: "Hero speaks", Dialogue: "Hero: Hold on!", AudioCue: "footsteps"},
			{Index: 2, StartSec: 6, EndSec: 12, Action: "Guard replies", Dialogue: "Guard: Never!", AudioCue: "door slam"},
		},
	}
	silentBase := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:          FactOutputFrameAndVideo,
		TargetModel:         "minimax-h3-beeftv",
		IncludeAudio:        false,
		PreserveComposition: true,
		ReplacementSubject:  "玄衣女侠",
	})
	for _, forbid := range []string{"footsteps", "No human voices", "Lips remain closed", "dramatic strings"} {
		if strings.Contains(silentBase.Parts[0].Prompt, forbid) {
			t.Fatalf("includeAudio=false base-en leaked %q:\n%s", forbid, silentBase.Parts[0].Prompt)
		}
	}
	silentRef := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "minimax-h3-beeftv",
		IncludeAudio:       false,
		ReplacementSubject: "玄衣女侠",
	})
	for _, forbid := range []string{"footsteps", "door slam", "No human voices", "Lips remain closed", "dramatic strings"} {
		if strings.Contains(silentRef.Parts[0].Prompt, forbid) {
			t.Fatalf("includeAudio=false Ref2VA leaked %q:\n%s", forbid, silentRef.Parts[0].Prompt)
		}
	}
	// Multi-speaker with explicit prefixes assigns S1 and S2 separately, and English line ignores global Chinese hint.
	audioRef := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "minimax-h3-beeftv",
		IncludeAudio:       true,
		ReplacementSubject: "玄衣女侠",
	})
	for _, want := range []string{
		"Hero (S1) says: <d>[English] Hold on!</d>",
		"Guard (S2) says: <d>[English] Never!</d>",
	} {
		if !strings.Contains(audioRef.Parts[0].Prompt, want) {
			t.Fatalf("multi-speaker Ref2VA missing %q:\n%s", want, audioRef.Parts[0].Prompt)
		}
	}
}

func TestH3LanguageDetectionTimestampAndExpanderContract(t *testing.T) {
	langCases := []struct {
		text, hint, want string
	}{
		{"Hold the line!", "Chinese", "English"},
		{"早く逃げろ！", "", "Japanese"},
		{"빨리 피해!", "", "Korean"},
		{"快走吧！", "en", "Chinese"},
		{"Bonjour tout le monde", "fr", "French"},
		{"Hola amigos", "es", "Spanish"},
		{"...", "韩语", "Korean"},
		{"...", "普通话", "Chinese"},
	}
	for _, tc := range langCases {
		if got := detectH3DialogueLanguage(tc.text, tc.hint); got != tc.want {
			t.Errorf("detectH3DialogueLanguage(%q, %q) = %q, want %q", tc.text, tc.hint, got, tc.want)
		}
	}
	if got := formatH3Timestamp(59.9999); got != "01:00.000" {
		t.Errorf("formatH3Timestamp(59.9999) = %q, want 01:00.000", got)
	}

	// Contract matching minimax-h3-deploy-kit/prompt-rewriter/h3_prompt_expander.py:
	// I2VA parts must start with Part One alignment line (no legacy [H3 Shot ...] prefix)
	// and contain >=2 structured markers for automatic passthrough.
	ir := MediaFactIR{
		MediaMeta: MediaFactMeta{DurationSec: 12, AnalyzedSec: 12},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 6, Action: "jump"},
			{Index: 2, StartSec: 6, EndSec: 12, Action: "land"},
		},
	}
	res := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:          FactOutputFrameAndVideo,
		TargetModel:         "minimax-h3-beeftv",
		PreserveComposition: true,
		IncludeAudio:        true,
	})
	markers := []string{"integrated_multimodal_description:", "overall_soundscape:", "non_diegetic_music:", "subject_definitions:"}
	for i, part := range res.Parts {
		if !strings.HasPrefix(part.Prompt, "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.") {
			t.Fatalf("part %d must start directly with Part One alignment line (got %q)", i+1, part.Prompt[:min(len(part.Prompt), 90)])
		}
		hits := 0
		for _, m := range markers {
			if strings.Contains(part.Prompt, m) {
				hits++
			}
		}
		if hits < 2 {
			t.Fatalf("part %d has only %d expander passthrough markers (<2)", i+1, hits)
		}
	}
}

func TestH3Ref2VAWindowsAlignToActAndShotBoundaries(t *testing.T) {
	// 1. 90s multi-act Sintel-shaped IR with act transition at 74.75s (loc_hut -> loc_city).
	sintelIR := MediaFactIR{
		MediaMeta: MediaFactMeta{DurationSec: 90.0, AnalyzedSec: 90.0, HasAudio: true},
		Locations: []MediaFactLocation{
			{ID: "loc_mountain", Name: "Snow Mountain"},
			{ID: "loc_hut", Name: "Shaman Hut"},
			{ID: "loc_city", Name: "Desert City"},
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0.0, EndSec: 12.0, LocationID: "loc_mountain"},
			{Index: 2, StartSec: 12.0, EndSec: 25.0, LocationID: "loc_mountain"},
			{Index: 3, StartSec: 25.0, EndSec: 38.0, LocationID: "loc_mountain"},
			{Index: 4, StartSec: 38.0, EndSec: 51.0, LocationID: "loc_mountain"},
			{Index: 5, StartSec: 51.0, EndSec: 63.0, LocationID: "loc_hut"},
			{Index: 6, StartSec: 63.0, EndSec: 74.75, LocationID: "loc_hut"},
			{Index: 7, StartSec: 74.75, EndSec: 82.0, LocationID: "loc_city"},
			{Index: 8, StartSec: 82.0, EndSec: 90.0, LocationID: "loc_city"},
		},
	}
	wins := planH3Ref2VAWindowsForIR(sintelIR, 90.0, 15)
	if len(wins) == 0 {
		t.Fatal("expected non-empty windows for 90s IR")
	}
	sawActBoundary := false
	for i, w := range wins {
		span := w[1] - w[0]
		if span > h3Ref2VAMaxWindowSec+1e-6 || span < 2.0-1e-6 {
			t.Fatalf("win[%d]=%+v span=%.3f out of [2.0, %.1f]", i, w, span, h3Ref2VAMaxWindowSec)
		}
		if i > 0 && math.Abs(w[0]-wins[i-1][1]) > 1e-6 {
			t.Fatalf("gap between win[%d]=%+v and win[%d]=%+v", i-1, wins[i-1], i, w)
		}
		if math.Abs(w[1]-74.75) < 1e-6 {
			sawActBoundary = true
		}
	}
	if !sawActBoundary {
		t.Fatalf("expected a window boundary exactly at act transition 74.75s, got %+v", wins)
	}
	if math.Abs(wins[0][0]) > 1e-6 || math.Abs(wins[len(wins)-1][1]-90.0) > 1e-6 {
		t.Fatalf("windows do not tile [0, 90.0]: %+v", wins)
	}

	// 2. 43.7s single-location IR snaps cleanly to shot cuts [14.2, 28.9] without adding extra segments.
	validSingleIR := MediaFactIR{
		MediaMeta: MediaFactMeta{DurationSec: 43.7, AnalyzedSec: 43.7},
		Locations: []MediaFactLocation{{ID: "loc_a", Name: "Corridor"}},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0.0, EndSec: 14.2, LocationID: "loc_a"},
			{Index: 2, StartSec: 14.2, EndSec: 28.9, LocationID: "loc_a"},
			{Index: 3, StartSec: 28.9, EndSec: 43.7, LocationID: "loc_a"},
		},
	}
	vw := planH3Ref2VAWindowsForIR(validSingleIR, 43.7, 15)
	if len(vw) != 3 {
		t.Fatalf("expected 3 snapped windows for 43.7s IR, got %d: %+v", len(vw), vw)
	}
	if math.Abs(vw[0][1]-14.2) > 1e-6 || math.Abs(vw[1][1]-28.9) > 1e-6 || math.Abs(vw[2][1]-43.7) > 1e-6 {
		t.Fatalf("expected snapped windows [0,14.2],[14.2,28.9],[28.9,43.7], got %+v", vw)
	}

	// 3. Real 90s Sintel 28-shot cut layout with act boundaries at 53.167s (mountain->hut)
	// and 74.750s (hut->city): BOTH act boundaries must be exact window boundaries.
	realCuts := []float64{
		0.625, 3.792, 8.458, 12.500, 14.333, 22.250, 27.750, 31.292, 33.917,
		36.125, 37.625, 39.958, 40.542, 44.000, 47.208, 48.708, 53.167, 55.375,
		57.125, 57.708, 60.292, 62.458, 64.333, 67.292, 74.750, 76.458, 78.333,
	}
	var realShots []MediaFactShot
	prev := 0.0
	for idx, c := range append(realCuts, 90.0) {
		loc := "loc_mountain"
		if prev >= 53.167-1e-6 && prev < 74.750-1e-6 {
			loc = "loc_hut"
		} else if prev >= 74.750-1e-6 {
			loc = "loc_city"
		}
		realShots = append(realShots, MediaFactShot{Index: idx + 1, StartSec: prev, EndSec: c, LocationID: loc})
		prev = c
	}
	realWins := planH3Ref2VAWindowsForIR(MediaFactIR{
		MediaMeta: MediaFactMeta{DurationSec: 90.0, AnalyzedSec: 90.0, HasAudio: true},
		Locations: sintelIR.Locations,
		Shots:     realShots,
	}, 90.0, 15)
	var hit53, hit74 bool
	for i, w := range realWins {
		span := w[1] - w[0]
		if span > h3Ref2VAMaxWindowSec+1e-6 || span < 2.0-1e-6 {
			t.Fatalf("realSintel win[%d]=%+v span=%.3f out of [2.0, %.1f]", i, w, span, h3Ref2VAMaxWindowSec)
		}
		if w[0] < 53.167-1e-6 && w[1] > 53.167+1e-6 {
			t.Fatalf("realSintel win[%d]=%+v straddles act boundary 53.167s (all=%+v)", i, w, realWins)
		}
		if w[0] < 74.750-1e-6 && w[1] > 74.750+1e-6 {
			t.Fatalf("realSintel win[%d]=%+v straddles act boundary 74.750s (all=%+v)", i, w, realWins)
		}
		if math.Abs(w[1]-53.167) < 1e-6 {
			hit53 = true
		}
		if math.Abs(w[1]-74.750) < 1e-6 {
			hit74 = true
		}
	}
	if !hit53 || !hit74 {
		t.Fatalf("realSintel must hit BOTH 53.167s and 74.750s act boundaries (hit53=%v, hit74=%v, wins=%+v)", hit53, hit74, realWins)
	}

	// 4. Ping-pong cross-cut dialogue (alternating A/B every 6s for 60s) must NOT explode into 10 tiny windows.
	var pingPong []MediaFactShot
	for i := 0; i < 10; i++ {
		loc := "loc_a"
		if i%2 == 1 {
			loc = "loc_b"
		}
		pingPong = append(pingPong, MediaFactShot{Index: i + 1, StartSec: float64(i * 6), EndSec: float64((i + 1) * 6), LocationID: loc})
	}
	ppWins := planH3Ref2VAWindowsForIR(MediaFactIR{
		MediaMeta: MediaFactMeta{DurationSec: 60.0, AnalyzedSec: 60.0},
		Locations: []MediaFactLocation{{ID: "loc_a", Name: "A"}, {ID: "loc_b", Name: "B"}},
		Shots:     pingPong,
	}, 60.0, 15)
	// balancedCount for 60s is ceil(60/14.8)=5; guard caps act-splitting at balancedCount+3=8.
	if len(ppWins) > 8 {
		t.Fatalf("ping-pong cross-cut exploded into %d windows (>8): %+v", len(ppWins), ppWins)
	}
}
