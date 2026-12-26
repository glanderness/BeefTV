package editing

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseGlobalSettingDraftPathAndValidation(t *testing.T) {
	ini := `
[General]
currentCustomDraftPath="C:\\Users\\Alice\\Videos\\Jianying Drafts\\\x4e2d\x6587"
other=123
`
	got := ParseGlobalSettingDraftPath(ini)
	if !strings.Contains(got, "中文") {
		t.Fatalf("expected unicode unescaped path containing 中文, got %q", got)
	}
	if _, err := ValidateSafeDraftRoot("/tmp/../escape"); err == nil {
		t.Fatal("expected traversal path rejected")
	}
	if _, err := ValidateSafeDraftRoot("relative/path"); err == nil {
		t.Fatal("expected relative path rejected")
	}
	if got := SanitizeDraftFolderTitle(`a/b:c*d?"e<f>g|h`); strings.ContainsAny(got, `/:*?"<>|`) {
		t.Fatalf("expected illegal filename chars stripped, got %q", got)
	}
}

func TestExportDesktopDraftWritesValidJianyingAndCapCutBundle(t *testing.T) {
	root := t.TempDir()
	plan := Plan{
		Version:    PlanVersion,
		DurationMs: 6000,
		Output:     Output{Width: 1080, Height: 1920, FPS: 30, SampleRate: 44100},
		Segments: []Segment{
			{Kind: KindVideo, ClipID: "c1", SourceID: "res-v1", StartMs: 0, DurationMs: 4000, SourceStartMs: 500, Volume: 0.8, Speed: 1.5, HasAudio: true},
			{Kind: KindGap, StartMs: 4000, DurationMs: 500},
			{Kind: KindImage, ClipID: "c2", SourceID: "res-i1", StartMs: 4500, DurationMs: 1500, Volume: 0},
		},
		Audio: []AudioClip{
			{ClipID: "a1", SourceID: "res-a1", StartMs: 0, DurationMs: 6000, SourceStartMs: 0, Volume: 0.5, Speed: 1.0},
		},
		Subtitles: []Subtitle{
			{ClipID: "s1", StartMs: 200, DurationMs: 1800, Text: "第一句字幕"},
		},
	}
	opener := func(sourceID string) (string, io.ReadCloser, error) {
		switch sourceID {
		case "res-v1":
			return ".mp4", io.NopCloser(bytes.NewBufferString("fake-mp4")), nil
		case "res-i1":
			return "png", io.NopCloser(bytes.NewBufferString("fake-png")), nil
		default:
			return ".mp3", io.NopCloser(bytes.NewBufferString("fake-mp3")), nil
		}
	}

	res, err := ExportDesktopDraft(DraftExportRequest{
		App:         DraftAppCapCut,
		DraftRoot:   root,
		Title:       "爆款测试/01",
		Plan:        plan,
		Open:        opener,
		SourceNames: map[string]string{"res-v1": "镜头1.mp4", "res-i1": "封面.png", "res-a1": "配乐.mp3"},
	})
	if err != nil {
		t.Fatalf("ExportDesktopDraft failed: %v", err)
	}
	if res.VideoCount != 2 || res.AudioCount != 1 || res.SubtitleCount != 1 || res.MaterialCount != 3 {
		t.Fatalf("unexpected export counts: %+v", res)
	}
	for _, rel := range []string{"draft_content.json", "draft_meta_info.json", "draft_virtual_store.json", "Resources"} {
		if _, err := os.Stat(filepath.Join(res.DraftDir, rel)); err != nil {
			t.Fatalf("missing expected draft entry %s: %v", rel, err)
		}
	}

	raw, err := os.ReadFile(filepath.Join(res.DraftDir, "draft_content.json"))
	if err != nil {
		t.Fatal(err)
	}
	var content struct {
		Duration int64 `json:"duration"`
		Platform struct {
			AppSource string `json:"app_source"`
		} `json:"platform"`
		CanvasConfig struct {
			Width  int `json:"width"`
			Height int `json:"height"`
		} `json:"canvas_config"`
		Materials struct {
			Videos []map[string]any `json:"videos"`
			Audios []map[string]any `json:"audios"`
			Texts  []map[string]any `json:"texts"`
			Speeds []map[string]any `json:"speeds"`
		} `json:"materials"`
		Tracks []struct {
			Type     string           `json:"type"`
			Segments []map[string]any `json:"segments"`
		} `json:"tracks"`
	}
	if err := json.Unmarshal(raw, &content); err != nil {
		t.Fatal(err)
	}
	if content.Duration != 6_000_000 || content.Platform.AppSource != "cc" {
		t.Fatalf("unexpected duration/platform: %+v", content)
	}
	if content.CanvasConfig.Width != 1080 || content.CanvasConfig.Height != 1920 {
		t.Fatalf("unexpected canvas config: %+v", content.CanvasConfig)
	}
	if len(content.Materials.Videos) != 2 || len(content.Materials.Audios) != 1 || len(content.Materials.Texts) != 1 || len(content.Materials.Speeds) != 3 {
		t.Fatalf("unexpected material counts: v=%d a=%d t=%d s=%d", len(content.Materials.Videos), len(content.Materials.Audios), len(content.Materials.Texts), len(content.Materials.Speeds))
	}
	if len(content.Tracks) != 3 {
		t.Fatalf("expected 3 tracks (video/audio/text), got %d", len(content.Tracks))
	}
	// Verify first video segment microsecond source_timerange honors speed=1.5 (4000ms * 1.5 = 6000ms = 6_000_000us)
	srcRange := content.Tracks[0].Segments[0]["source_timerange"].(map[string]any)
	if int64(srcRange["start"].(float64)) != 500_000 || int64(srcRange["duration"].(float64)) != 6_000_000 {
		t.Fatalf("unexpected source_timerange: %#v", srcRange)
	}
	// Verify every copied material exists on disk
	for _, v := range content.Materials.Videos {
		if _, err := os.Stat(v["path"].(string)); err != nil {
			t.Fatalf("missing copied video material: %v", err)
		}
	}
}

func TestValidateSafeDraftRootRejectsUNCDeviceAndSymlink(t *testing.T) {
	for _, bad := range []string{`\\server\share\drafts`, `//server/share/drafts`, `\\?\C:\drafts`, `\\.\pipe\test`, "/tmp/../escape", "rel/dir"} {
		if _, err := ValidateSafeDraftRoot(bad); err == nil {
			t.Fatalf("expected %q to be rejected", bad)
		}
	}
	base := t.TempDir()
	realDir := filepath.Join(base, "real")
	if err := os.MkdirAll(realDir, 0o755); err != nil {
		t.Fatal(err)
	}
	linkDir := filepath.Join(base, "link")
	if err := os.Symlink(realDir, linkDir); err != nil {
		t.Skipf("symlink creation unavailable: %v", err)
	}
	if _, err := ValidateSafeDraftRoot(linkDir); err == nil {
		t.Fatal("expected symlink draft root to be rejected")
	}
	if _, err := ValidateSafeDraftRoot(filepath.Join(linkDir, "nested")); err == nil {
		t.Fatal("expected nested path under symlink to be rejected")
	}
}

func TestExportDesktopDraftReusedSourcesMaxDurationAndMultiTrackLanes(t *testing.T) {
	root := t.TempDir()
	plan := Plan{
		Version:    PlanVersion,
		DurationMs: 10000,
		Output:     Output{Width: 1920, Height: 1080, FPS: 30, SampleRate: 44100},
		Segments: []Segment{
			{Kind: KindVideo, ClipID: "v1", SourceID: "shared-src", StartMs: 0, DurationMs: 2000, SourceStartMs: 0, Speed: 1.0, HasAudio: true},
			{Kind: KindVideo, ClipID: "v2", SourceID: "shared-src", StartMs: 2000, DurationMs: 3001, SourceStartMs: 4000, Speed: 1.5, HasAudio: true},
		},
		Audio: []AudioClip{
			// Same sourceID used as video must receive a distinct UUID in materials.audios
			{ClipID: "a1", TrackID: "aud-1", SourceID: "shared-src", StartMs: 0, DurationMs: 4000, SourceStartMs: 0, Volume: 1},
			// Overlapping clip on the SAME trackID must split into a second audio lane
			{ClipID: "a2", TrackID: "aud-1", SourceID: "bgm-src", StartMs: 2000, DurationMs: 4000, SourceStartMs: 0, Volume: 0.4},
			// Clip on a distinct trackID must get its own audio track
			{ClipID: "a3", TrackID: "aud-2", SourceID: "bgm-src", StartMs: 5000, DurationMs: 3000, SourceStartMs: 0, Volume: 0.6},
		},
		Subtitles: []Subtitle{
			{ClipID: "s1", TrackID: "sub-1", StartMs: 0, DurationMs: 3000, Text: "字幕A"},
			{ClipID: "s2", TrackID: "sub-1", StartMs: 1500, DurationMs: 2500, Text: "重叠字幕B"},
		},
	}
	opener := func(sourceID string) (string, io.ReadCloser, error) {
		return ".mp4", io.NopCloser(bytes.NewBufferString("bytes-" + sourceID)), nil
	}
	res, err := ExportDesktopDraft(DraftExportRequest{
		App:       DraftAppJianying,
		DraftRoot: root,
		Title:     "多轨校验",
		Plan:      plan,
		Open:      opener,
	})
	if err != nil {
		t.Fatalf("ExportDesktopDraft failed: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(res.DraftDir, "draft_content.json"))
	if err != nil {
		t.Fatal(err)
	}
	var content struct {
		Materials struct {
			Videos []map[string]any `json:"videos"`
			Audios []map[string]any `json:"audios"`
		} `json:"materials"`
		Tracks []struct {
			Type     string           `json:"type"`
			Segments []map[string]any `json:"segments"`
		} `json:"tracks"`
	}
	if err := json.Unmarshal(raw, &content); err != nil {
		t.Fatal(err)
	}
	// 1. Video material duration uses max(endMs) with math.Round(3001 * 1.5) = 4502 => 4000+4502 = 8502ms = 8_502_000us
	if len(content.Materials.Videos) != 1 {
		t.Fatalf("expected 1 video material, got %d", len(content.Materials.Videos))
	}
	vidDur := int64(content.Materials.Videos[0]["duration"].(float64))
	if vidDur != 8_502_000 {
		t.Fatalf("expected max rounded video material duration 8502000us, got %d", vidDur)
	}
	// 2. Shared source in video + audio must have distinct UUIDs
	vidID := content.Materials.Videos[0]["id"].(string)
	for _, a := range content.Materials.Audios {
		if a["id"].(string) == vidID {
			t.Fatalf("audio material collided with video material UUID %s", vidID)
		}
	}
	if len(content.Materials.Audios) != 2 {
		t.Fatalf("expected 2 audio materials (shared-src + bgm-src), got %d", len(content.Materials.Audios))
	}
	// 3. Verify 1 video track + 3 audio lanes (aud-1 lane1, aud-1 lane2, aud-2) + 2 subtitle lanes
	var vTracks, aTracks, tTracks int
	for _, tr := range content.Tracks {
		switch tr.Type {
		case "video":
			vTracks++
		case "audio":
			aTracks++
		case "text":
			tTracks++
		}
	}
	if vTracks != 1 || aTracks != 3 || tTracks != 2 {
		t.Fatalf("expected tracks v=1 a=3 t=2, got v=%d a=%d t=%d", vTracks, aTracks, tTracks)
	}
}

func TestPreserveSubtitlesAndDraftFadesTransitionsSourceMeta(t *testing.T) {
	burnFalse := false
	project := Project{
		Version:    ProjectVersion,
		DurationMs: 6000,
		Tracks: []Track{
			{ID: "v1", Kind: KindVideo},
			{ID: "s1", Kind: KindSubtitle},
		},
		Clips: []Clip{
			{ID: "c1", Kind: KindVideo, NodeID: "res-v1", TrackID: "v1", StartMs: 0, DurationMs: 3000, Volume: 1, FadeInMs: 300},
			{ID: "c2", Kind: KindVideo, NodeID: "res-v2", TrackID: "v1", StartMs: 3000, DurationMs: 3000, Volume: 1, FadeOutMs: 500, TransitionIn: &Transition{Type: TransitionCrossfade, DurationMs: 400}},
			{ID: "sub1", Kind: KindSubtitle, TrackID: "s1", StartMs: 500, DurationMs: 2000, Text: "保持软字幕"},
		},
		Output: &Options{Width: 1920, Height: 1080, FPS: 30, BurnSubtitles: &burnFalse},
	}
	sources := []SourceMeta{
		{ID: "res-v1", Kind: KindVideo, DurationMs: 5000, Width: 1280, Height: 720},
		{ID: "res-v2", Kind: KindVideo, DurationMs: 4000, Width: 1920, Height: 1080},
	}
	plan, err := Compile(project, sources, Options{PreserveSubtitles: true})
	if err != nil {
		t.Fatalf("Compile failed: %v", err)
	}
	if len(plan.Subtitles) != 1 || plan.Subtitles[0].Text != "保持软字幕" {
		t.Fatalf("expected subtitles preserved with BurnSubtitles=false & PreserveSubtitles=true, got %#v", plan.Subtitles)
	}
	root := t.TempDir()
	metaMap := map[string]SourceMeta{"res-v1": sources[0], "res-v2": sources[1]}
	res, err := ExportDesktopDraft(DraftExportRequest{
		App:        DraftAppJianying,
		DraftRoot:  root,
		Title:      "转场淡出软字幕",
		Plan:       *plan,
		SourceMeta: metaMap,
		Open: func(sourceID string) (string, io.ReadCloser, error) {
			return ".mp4", io.NopCloser(bytes.NewBufferString("mp4-" + sourceID)), nil
		},
	})
	if err != nil {
		t.Fatalf("ExportDesktopDraft failed: %v", err)
	}
	if res.SubtitleCount != 1 {
		t.Fatalf("expected SubtitleCount=1, got %d", res.SubtitleCount)
	}
	raw, err := os.ReadFile(filepath.Join(res.DraftDir, "draft_content.json"))
	if err != nil {
		t.Fatal(err)
	}
	var content struct {
		Materials struct {
			Videos      []map[string]any `json:"videos"`
			AudioFades  []map[string]any `json:"audio_fades"`
			Transitions []map[string]any `json:"transitions"`
		} `json:"materials"`
	}
	if err := json.Unmarshal(raw, &content); err != nil {
		t.Fatal(err)
	}
	if len(content.Materials.AudioFades) != 2 {
		t.Fatalf("expected 2 audio_fades, got %#v", content.Materials.AudioFades)
	}
	if len(content.Materials.Transitions) != 1 || content.Materials.Transitions[0]["name"] != "叠化" {
		t.Fatalf("expected 1 crossfade transition, got %#v", content.Materials.Transitions)
	}
	if int(content.Materials.Videos[0]["width"].(float64)) != 1280 || int(content.Materials.Videos[0]["height"].(float64)) != 720 {
		t.Fatalf("expected probed dimensions 1280x720, got %#v", content.Materials.Videos[0])
	}
}
