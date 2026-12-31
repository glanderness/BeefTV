package cloudmedia

import (
	"bytes"
	"encoding/json"
	"io"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/editing"
)

const (
	testSHA1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	testSHA2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	testSHA3 = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
)

// Mirrored strict PR-W2 request wire structs used to enforce DisallowUnknownFields() parity.
type prW2ComposeRequest struct {
	RequestID  string              `json:"request_id"`
	TeamID     string              `json:"team_id"`
	Quality    string              `json:"quality"`
	OutputName string              `json:"output_name"`
	Target     prW2ComposeTarget   `json:"target"`
	Tracks     []prW2ComposeTrack  `json:"tracks"`
}

type prW2ComposeTarget struct {
	Width       int64   `json:"width"`
	Height      int64   `json:"height"`
	Fps         float64 `json:"fps"`
	Codec       string  `json:"codec"`
	Container   string  `json:"container"`
	Bitrate     int64   `json:"bitrate,omitempty"`
	CanvasColor string  `json:"canvas_color,omitempty"`
}

type prW2ComposeTrack struct {
	Type  string                 `json:"type"`
	Items []prW2ComposeTrackItem `json:"items"`
}

type prW2ComposeTrackItem struct {
	Type               string               `json:"type"`
	SHA256             string               `json:"sha256,omitempty"`
	SourceStartTime    float64              `json:"source_start_time,omitempty"`
	SourceDuration     float64              `json:"source_duration,omitempty"`
	StartTime          float64              `json:"start_time,omitempty"`
	TrackStartTime     float64              `json:"track_start_time,omitempty"`
	Duration           float64              `json:"duration,omitempty"`
	Speed              *float64             `json:"speed,omitempty"`
	Volume             *float64             `json:"volume,omitempty"`
	FadeIn             *float64             `json:"fade_in,omitempty"`
	FadeOut            *float64             `json:"fade_out,omitempty"`
	AudioOperations    []prW2ComposeAudioOp `json:"audio_operations,omitempty"`
	Transition         string               `json:"transition,omitempty"`
	TransitionDuration *float64             `json:"transition_duration,omitempty"`
	Text               string               `json:"text,omitempty"`
	FontSize           int                  `json:"font_size,omitempty"`
	FontColor          string               `json:"font_color,omitempty"`
	X                  string               `json:"x,omitempty"`
	Y                  string               `json:"y,omitempty"`
	Width              string               `json:"width,omitempty"`
	Height             string               `json:"height,omitempty"`
}

type prW2ComposeAudioOp struct {
	Type     string   `json:"type"`
	Volume   *float64 `json:"volume,omitempty"`
	Duration *float64 `json:"duration,omitempty"`
}

type prW2EditRequest struct {
	RequestID       string             `json:"request_id"`
	TeamID          string             `json:"team_id"`
	Operation       string             `json:"operation"`
	OutputName      string             `json:"output_name"`
	Container       string             `json:"container"`
	SHA256          string             `json:"sha256"`
	StartTime       *float64           `json:"start_time"`
	EndTime         *float64           `json:"end_time"`
	DurationSeconds *float64           `json:"duration_seconds"`
	Width           int                `json:"width"`
	Height          int                `json:"height"`
	Fps             float64            `json:"fps"`
	LabelText       string             `json:"label_text"`
	Segments        []prW2TrimSegment  `json:"segments"`
	Clips           []prW2MergeClip    `json:"clips"`
}

type prW2TrimSegment struct {
	StartTime  float64 `json:"start_time"`
	EndTime    float64 `json:"end_time"`
	OutputName string  `json:"output_name"`
}

type prW2MergeClip struct {
	SHA256          string   `json:"sha256"`
	StartTime       *float64 `json:"start_time"`
	EndTime         *float64 `json:"end_time"`
	DurationSeconds *float64 `json:"duration_seconds"`
}

type prW2TranscribeRequest struct {
	RequestID       string   `json:"request_id"`
	TeamID          string   `json:"team_id"`
	SHA256          string   `json:"sha256"`
	Language        string   `json:"language"`
	Format          string   `json:"format"`
	TranslateTo     string   `json:"translate_to"`
	HotWordsLibrary string   `json:"hot_words_library"`
	DurationSeconds *float64 `json:"duration_seconds"`
	OutputName      string   `json:"output_name"`
}

func decodeStrictPRW2[T any](t *testing.T, v any) T {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal wire payload: %v", err)
	}
	var out T
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&out); err != nil {
		t.Fatalf("PR-W2 DisallowUnknownFields decode failed: %v\npayload=%s", err, string(raw))
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		t.Fatalf("unexpected trailing JSON token: %v", err)
	}
	return out
}

func basePlan() *editing.Plan {
	return &editing.Plan{
		DurationMs: 12000,
		Output: editing.Output{
			Width:         1920,
			Height:        1080,
			FPS:           30,
			BurnSubtitles: true,
			SubtitleStyle: &editing.SubtitleStyleOptions{Preset: "cinema-yellow", Scale: "lg"},
		},
		Segments: []editing.Segment{
			{
				Kind:          editing.KindVideo,
				SourceID:      "src-v1",
				StartMs:       0,
				DurationMs:    4000,
				SourceStartMs: 500,
				HasAudio:      true,
				Volume:        0.8,
				Speed:         1.0,
				// TransitionIn on very first item must NOT emit transition before first clip
				TransitionIn: &editing.Transition{Type: "crossfade", DurationMs: 500},
			},
			{
				Kind:       editing.KindGap,
				StartMs:    4000,
				DurationMs: 1000,
			},
			{
				Kind:         editing.KindImage,
				SourceID:     "src-img",
				StartMs:      5000,
				DurationMs:   3000,
				// TransitionIn right after a gap must NOT emit a transition adjacent to empty
				TransitionIn: &editing.Transition{Type: "crossfade", DurationMs: 1200},
			},
			{
				Kind:          editing.KindVideo,
				SourceID:      "src-v2",
				StartMs:       8000,
				DurationMs:    4000,
				SourceStartMs: 0,
				HasAudio:      true,
				Muted:         true,
				Volume:        1.0,
				// Valid transition strictly between two media items; 1400ms rounds to 1s integer
				TransitionIn: &editing.Transition{Type: "crossfade", DurationMs: 1400},
			},
		},
		Audio: []editing.AudioClip{
			{SourceID: "src-a1", StartMs: 0, DurationMs: 5000, Volume: 1.0, FadeInMs: 500, FadeOutMs: 500},
			{SourceID: "src-a2", StartMs: 2000, DurationMs: 4000, Volume: 0.5}, // overlaps -> lane 2
			{SourceID: "src-a3", StartMs: 5500, DurationMs: 2000, Volume: 0.7}, // fits on lane 1 after a1 ends at 5000
			{SourceID: "src-amuted", StartMs: 0, DurationMs: 3000, Volume: 1.0, Muted: true},
		},
		Subtitles: []editing.Subtitle{
			{StartMs: 500, DurationMs: 2000, Text: "第一句"},
			{StartMs: 1500, DurationMs: 2000, Text: "重叠 clamping"},
		},
	}
}

func TestTranslateTimelinePlanStrictContractAndLayout(t *testing.T) {
	shas := map[string]string{
		"src-v1":     testSHA1,
		"src-img":    testSHA2,
		"src-v2":     testSHA3,
		"src-a1":     testSHA1,
		"src-a2":     testSHA2,
		"src-a3":     testSHA3,
		"src-amuted": testSHA1,
	}
	reqID := boundedRequestID("render-", strings.Repeat("x", 150))
	if len(reqID) > maxMPSRequestIDLen {
		t.Fatalf("boundedRequestID len = %d > %d", len(reqID), maxMPSRequestIDLen)
	}
	req, err := TranslateTimelinePlan(basePlan(), shas, reqID, "team_123", "")
	if err != nil {
		t.Fatalf("TranslateTimelinePlan: %v", err)
	}
	wire := decodeStrictPRW2[prW2ComposeRequest](t, req)
	if wire.TeamID != "team_123" || wire.Quality != QualityStandard || wire.Target.Width != 1920 || wire.Target.Fps != 30 {
		t.Fatalf("unexpected header/target: %+v", wire)
	}
	// Tracks: 1 title (on top per MPS Z-order) + 1 video + 2 audio lanes (a3 reuses lane 1) = 4 tracks
	if len(wire.Tracks) != 4 {
		t.Fatalf("expected 4 tracks, got %d: %+v", len(wire.Tracks), wire.Tracks)
	}
	sub := wire.Tracks[0]
	if sub.Type != "title" || len(sub.Items) != 2 {
		t.Fatalf("expected title track first with 2 subtitles, got %+v", sub)
	}
	if sub.Items[1].TrackStartTime != 2.5 || sub.Items[0].FontSize != 48 || sub.Items[0].FontColor != "#FFE066FF" {
		t.Fatalf("unexpected subtitle timing/style: %+v", sub.Items)
	}
	vid := wire.Tracks[1]
	if vid.Type != "video" || len(vid.Items) != 5 {
		t.Fatalf("expected 5 items (video, empty, image, transition, video), got %+v", vid.Items)
	}
	if vid.Items[1].Type != "empty" || vid.Items[3].Type != "transition" {
		t.Fatalf("expected gap empty & inter-media transition, got %+v", vid.Items)
	}
	if vid.Items[3].TransitionDuration == nil || *vid.Items[3].TransitionDuration != 1 {
		t.Fatalf("expected integer transition duration 1s, got %+v", vid.Items[3].TransitionDuration)
	}
	if vid.Items[4].Volume == nil || *vid.Items[4].Volume != 0 {
		t.Fatalf("muted video segment should send 0 volume, got %+v", vid.Items[4].Volume)
	}
	// Audio tracks: never emit fade_in/fade_out or audio_operations
	for _, tr := range wire.Tracks[2:4] {
		if tr.Type != "audio" {
			t.Fatalf("expected audio track, got %s", tr.Type)
		}
		for _, it := range tr.Items {
			if it.FadeIn != nil || it.FadeOut != nil || len(it.AudioOperations) > 0 {
				t.Fatalf("must omit fade_in/fade_out/audio_operations for PR-W2 compat, got %+v", it)
			}
		}
	}

	// Also verify EditRequest & TranscribeRequest pass PR-W2 strict DisallowUnknownFields
	dur := 4.5
	decodeStrictPRW2[prW2EditRequest](t, EditRequest{
		RequestID:       boundedRequestID("sep-", "req-1"),
		TeamID:          "team_123",
		Operation:       OpTrimBatch,
		OutputName:      "trim",
		Container:       "mp4",
		SHA256:          testSHA1,
		DurationSeconds: &dur,
		Segments:        []TrimSegment{{StartTime: 0, EndTime: 2, OutputName: "seg_01"}},
	})
	decodeStrictPRW2[prW2TranscribeRequest](t, TranscribeRequest{
		RequestID:       boundedRequestID("asr-", "req-2"),
		TeamID:          "team_123",
		SHA256:          testSHA1,
		Language:        "zh_en",
		Format:          "srt",
		DurationSeconds: &dur,
		OutputName:      "transcript",
	})
}

func TestTranslateTimelinePlanValidationRejectsUnsupportedLimits(t *testing.T) {
	shas := map[string]string{"src-v1": testSHA1, "src-a1": testSHA2}

	t.Run("rejects video speed != 1", func(t *testing.T) {
		p := basePlan()
		p.Segments[0].Speed = 1.5
		if _, err := TranslateTimelinePlan(p, shas, "r1", "", QualityStandard); err == nil {
			t.Fatal("expected error for non-1.0 video speed")
		}
	})

	t.Run("rejects audio speed != 1", func(t *testing.T) {
		p := &editing.Plan{
			DurationMs: 3000,
			Output:     editing.Output{Width: 1280, Height: 720, FPS: 30},
			Segments:   []editing.Segment{{Kind: editing.KindVideo, SourceID: "src-v1", DurationMs: 3000}},
			Audio:      []editing.AudioClip{{SourceID: "src-a1", StartMs: 0, DurationMs: 3000, Volume: 1, Speed: 2.0}},
		}
		if _, err := TranslateTimelinePlan(p, shas, "r2", "", QualityStandard); err == nil {
			t.Fatal("expected error for non-1.0 audio speed")
		}
	})

	t.Run("rejects > 10 overlapping audio lanes", func(t *testing.T) {
		p := &editing.Plan{
			DurationMs: 5000,
			Output:     editing.Output{Width: 1280, Height: 720, FPS: 30},
			Segments:   []editing.Segment{{Kind: editing.KindVideo, SourceID: "src-v1", DurationMs: 5000}},
		}
		for i := 0; i < 11; i++ {
			p.Audio = append(p.Audio, editing.AudioClip{SourceID: "src-a1", StartMs: 0, DurationMs: 4000, Volume: 1})
		}
		if _, err := TranslateTimelinePlan(p, shas, "r3", "", QualityStandard); err == nil {
			t.Fatal("expected error when > 10 audio tracks overlap")
		}
	})

	t.Run("rejects > 4K, > 60fps, > 3600s, > 500 items", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			mod  func(*editing.Plan)
		}{
			{"4k+", func(p *editing.Plan) { p.Output.Width = 4096 }},
			{"fps60+", func(p *editing.Plan) { p.Output.FPS = 120 }},
			{"dur3600+", func(p *editing.Plan) { p.DurationMs = 3601 * 1000 }},
			{"items500+", func(p *editing.Plan) {
				p.Segments = make([]editing.Segment, 501)
				for i := range p.Segments {
					p.Segments[i] = editing.Segment{Kind: editing.KindVideo, SourceID: "src-v1", StartMs: int64(i * 100), DurationMs: 100}
				}
			}},
		} {
			t.Run(tc.name, func(t *testing.T) {
				p := &editing.Plan{
					DurationMs: 3000,
					Output:     editing.Output{Width: 1920, Height: 1080, FPS: 30},
					Segments:   []editing.Segment{{Kind: editing.KindVideo, SourceID: "src-v1", DurationMs: 3000}},
				}
				tc.mod(p)
				if _, err := TranslateTimelinePlan(p, shas, "r", "", QualityStandard); err == nil {
					t.Fatalf("expected rejection for %s", tc.name)
				}
			})
		}
	})
}

func TestIceBlueSubtitleAppearance(t *testing.T) {
	if _, color := mpsSubtitleAppearance(&editing.SubtitleStyleOptions{Preset: "ice-blue"}); color != "#87E8FFFF" {
		t.Fatalf("unexpected ice-blue color %q", color)
	}
}
