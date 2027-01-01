package editing

import (
	"context"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCompileAudioLoopAndCrossfadeValidation(t *testing.T) {
	hasAudio := true
	hasVideo := true
	sources := []SourceMeta{
		{ID: "v1", Kind: KindVideo, HasVideo: &hasVideo, HasAudio: &hasAudio, DurationMs: 5000, Width: 640, Height: 360},
		{ID: "a1", Kind: KindAudio, HasAudio: &hasAudio, DurationMs: 2000},
	}

	// Valid: audio loop (2s source looped across 6s timeline) + audioCrossfadeMs on hard cut
	project := Project{
		Version:    2,
		DurationMs: 6000,
		Tracks:     []Track{{ID: "v", Kind: KindVideo}, {ID: "a", Kind: KindAudio}},
		Clips: []Clip{
			{ID: "c1", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 0, DurationMs: 3000, Volume: 1},
			{ID: "c2", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 3000, DurationMs: 3000, SourceStartMs: 1000, Volume: 1, AudioCrossfadeMs: 200},
			{ID: "bed", Kind: KindAudio, TrackID: "a", NodeID: "a1", StartMs: 0, DurationMs: 6000, SourceStartMs: 200, Loop: true, LoopDurationMs: 1500, Volume: 0.35},
		},
	}
	plan, err := Compile(project, sources, Options{Width: 640, Height: 360, FPS: 24})
	if err != nil {
		t.Fatalf("expected valid loop + audioCrossfadeMs plan, got: %v", err)
	}
	if len(plan.Segments) != 2 || plan.Segments[1].AudioCrossfadeMs != 200 {
		t.Fatalf("expected AudioCrossfadeMs=200 on segment 1, got %+v", plan.Segments)
	}
	if len(plan.Audio) != 1 || !plan.Audio[0].Loop || plan.Audio[0].LoopDurationMs != 1500 {
		t.Fatalf("expected looped audio clip with LoopDurationMs=1500, got %+v", plan.Audio)
	}

	// Invalid: loop on video clip
	badLoop := project
	badLoop.Clips = []Clip{{ID: "c1", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 0, DurationMs: 3000, Loop: true, Volume: 1}}
	if _, err := Compile(badLoop, sources, Options{}); err == nil {
		t.Fatalf("expected loop on video clip to fail")
	}

	// Invalid: audioCrossfadeMs on first segment
	badFirst := project
	badFirst.Clips = []Clip{{ID: "c1", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 0, DurationMs: 3000, AudioCrossfadeMs: 150, Volume: 1}}
	if _, err := Compile(badFirst, sources, Options{}); err == nil {
		t.Fatalf("expected audioCrossfadeMs on first segment to fail")
	}

	// Invalid: audioCrossfadeMs exceeds MaxAudioCrossfadeMs
	badMax := project
	badMax.Clips = []Clip{
		{ID: "c1", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 0, DurationMs: 3000, Volume: 1},
		{ID: "c2", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 3000, DurationMs: 3000, AudioCrossfadeMs: 1500, Volume: 1},
	}
	if _, err := Compile(badMax, sources, Options{}); err == nil {
		t.Fatalf("expected audioCrossfadeMs > MaxAudioCrossfadeMs to fail")
	}

	// Invalid: audioCrossfadeMs combined with crossfade visual transition
	badCombo := project
	badCombo.Clips = []Clip{
		{ID: "c1", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 0, DurationMs: 3000, Volume: 1},
		{ID: "c2", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 3000, DurationMs: 3000, AudioCrossfadeMs: 150, TransitionIn: &Transition{Type: TransitionCrossfade, DurationMs: 300}, Volume: 1},
	}
	if _, err := Compile(badCombo, sources, Options{}); err == nil {
		t.Fatalf("expected audioCrossfadeMs + crossfade transition to fail")
	}

	// Invalid: loopDurationMs exceeds MaxLoopDurationMs
	badLoopMax := project
	badLoopMax.Clips = []Clip{
		{ID: "c1", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 0, DurationMs: 3000, Volume: 1},
		{ID: "bed", Kind: KindAudio, TrackID: "a", NodeID: "a1", StartMs: 0, DurationMs: 3000, Loop: true, LoopDurationMs: MaxLoopDurationMs + 1, Volume: 0.3},
	}
	if _, err := Compile(badLoopMax, sources, Options{}); err == nil {
		t.Fatalf("expected loopDurationMs > MaxLoopDurationMs to fail")
	}

	// Invalid: audioCrossfadeMs on overlay clip
	badOverlay := Project{
		Version:    2,
		DurationMs: 4000,
		Tracks:     []Track{{ID: "v1", Kind: KindVideo}, {ID: "v2", Kind: KindOverlay}},
		Clips: []Clip{
			{ID: "c1", Kind: KindVideo, TrackID: "v1", NodeID: "v1", StartMs: 0, DurationMs: 4000, Volume: 1},
			{ID: "ov", Kind: KindVideo, TrackID: "v2", NodeID: "v1", StartMs: 1000, DurationMs: 2000, AudioCrossfadeMs: 150, Overlay: &OverlayLayout{X: 0.5, Y: 0.5, Width: 0.3, Height: 0.3}},
		},
	}
	if _, err := Compile(badOverlay, sources, Options{}); err == nil {
		t.Fatalf("expected audioCrossfadeMs on overlay clip to fail")
	}

	// Valid: desktop path (sources == nil) with clip.SourceDurationMs and speed != 1 on looped audio (auto-derives LoopDurationMs = (2000-200)/2 = 900)
	desktopLoop := Project{
		Version:    2,
		DurationMs: 6000,
		Tracks:     []Track{{ID: "v", Kind: KindVideo}, {ID: "a", Kind: KindAudio}},
		Clips: []Clip{
			{ID: "c1", Kind: KindVideo, TrackID: "v", DirectMedia: &DirectMedia{ID: "v1", Kind: KindVideo, StorageKey: "resource:v1"}, StartMs: 0, DurationMs: 6000, SourceDurationMs: 8000, Volume: 1},
			{ID: "bed", Kind: KindAudio, TrackID: "a", DirectMedia: &DirectMedia{ID: "a1", Kind: KindAudio, StorageKey: "resource:a1"}, StartMs: 0, DurationMs: 6000, SourceStartMs: 200, SourceDurationMs: 2000, Speed: 2, Loop: true, Volume: 0.4},
		},
	}
	desktopPlan, err := Compile(desktopLoop, nil, Options{Width: 640, Height: 360, FPS: 24})
	if err != nil {
		t.Fatalf("expected desktop loop with speed=2 to compile, got: %v", err)
	}
	if len(desktopPlan.Audio) != 1 || desktopPlan.Audio[0].LoopDurationMs != 900 {
		t.Fatalf("expected desktop loop to auto-derive speed-scaled LoopDurationMs=900, got %+v", desktopPlan.Audio)
	}
	// Invalid: loop slice exceeds source duration after speed scaling (200 + 1000*2 = 2200 > 2000 + 100ms tolerance)
	speedLoopTooLong := project
	speedLoopTooLong.Clips = []Clip{
		{ID: "c1", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 0, DurationMs: 6000, Volume: 1},
		{ID: "bed", Kind: KindAudio, TrackID: "a", NodeID: "a1", StartMs: 0, DurationMs: 6000, SourceStartMs: 200, Speed: 2, Loop: true, LoopDurationMs: 1000, Volume: 0.4},
	}
	if _, err := Compile(speedLoopTooLong, sources, Options{Width: 640, Height: 360, FPS: 24}); err == nil {
		t.Fatalf("expected speed-scaled loop slice exceeding source duration to fail")
	}

	// Regression (caught by live end-to-end render): ApplySourceFacts must allow looped audio whose timeline duration exceeds source duration
	loopRenderPlan, err := Compile(Project{
		Version:    2,
		DurationMs: 45460,
		Tracks:     []Track{{ID: "v", Kind: KindVideo}, {ID: "a", Kind: KindAudio}},
		Clips: []Clip{
			{ID: "c1", Kind: KindVideo, TrackID: "v", DirectMedia: &DirectMedia{ID: "v1", Kind: KindVideo, StorageKey: "resource:v1"}, StartMs: 0, DurationMs: 45460, Volume: 1},
			{ID: "a1", Kind: KindAudio, TrackID: "a", DirectMedia: &DirectMedia{ID: "a1", Kind: KindAudio, StorageKey: "resource:a1"}, StartMs: 0, DurationMs: 45460, SourceStartMs: 0, Loop: true, LoopDurationMs: 6500, Volume: 0.32},
		},
	}, nil, Options{Width: 1280, Height: 720, FPS: 24})
	if err != nil {
		t.Fatalf("Compile loop render plan failed: %v", err)
	}
	if err := ApplySourceFacts(loopRenderPlan, map[string]SourceFacts{
		"v1": {HasVideo: true, HasAudio: true, DurationMs: 50000},
		"a1": {HasAudio: true, DurationMs: 7042},
	}); err != nil {
		t.Fatalf("ApplySourceFacts should accept looped audio (45.46s timeline over 7.04s source with 6.5s loop window), got: %v", err)
	}
	// ApplySourceFacts auto-derives LoopDurationMs from probed fact.DurationMs when omitted, and rejects oversized loop window
	autoLoopPlan := *loopRenderPlan
	autoLoopPlan.Audio = []AudioClip{{ClipID: "a1", TrackID: "a", SourceID: "a1", StartMs: 0, DurationMs: 45460, SourceStartMs: 500, Loop: true, Volume: 0.3}}
	if err := ApplySourceFacts(&autoLoopPlan, map[string]SourceFacts{
		"v1": {HasVideo: true, HasAudio: true, DurationMs: 50000},
		"a1": {HasAudio: true, DurationMs: 7042},
	}); err != nil {
		t.Fatalf("ApplySourceFacts auto-loop failed: %v", err)
	}
	if autoLoopPlan.Audio[0].LoopDurationMs != 6542 {
		t.Fatalf("expected auto-derived LoopDurationMs=6542, got %d", autoLoopPlan.Audio[0].LoopDurationMs)
	}
	badFactLoopPlan := *loopRenderPlan
	badFactLoopPlan.Audio = []AudioClip{{ClipID: "a1", TrackID: "a", SourceID: "a1", StartMs: 0, DurationMs: 45460, SourceStartMs: 0, Loop: true, LoopDurationMs: 8000, Volume: 0.3}}
	if err := ApplySourceFacts(&badFactLoopPlan, map[string]SourceFacts{
		"v1": {HasVideo: true, HasAudio: true, DurationMs: 50000},
		"a1": {HasAudio: true, DurationMs: 7042},
	}); err == nil {
		t.Fatalf("expected ApplySourceFacts to reject loopDurationMs > probed source duration")
	}
}

func TestRenderFFmpegAudioLoopAndAudioCrossfade(t *testing.T) {
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg is required")
	}
	ffprobe, err := exec.LookPath("ffprobe")
	if err != nil {
		t.Skip("ffprobe is required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	dir := t.TempDir()
	run := func(args ...string) {
		t.Helper()
		cmd := exec.CommandContext(ctx, ffmpeg, args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("ffmpeg %v failed: %v\n%s", args, err, out)
		}
	}
	run("-v", "error", "-y", "-f", "lavfi", "-i", "color=c=navy:s=320x180:r=24:d=4", "-f", "lavfi", "-i", "sine=frequency=220:duration=4", "-c:v", "libx264", "-c:a", "aac", "clip1.mp4")
	run("-v", "error", "-y", "-f", "lavfi", "-i", "color=c=maroon:s=320x180:r=24:d=4", "-f", "lavfi", "-i", "sine=frequency=330:duration=4", "-c:v", "libx264", "-c:a", "aac", "clip2.mp4")
	run("-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=110:duration=2", "-c:a", "pcm_s16le", "rain.wav")

	hasAudio := true
	hasVideo := true
	sources := []SourceMeta{
		{ID: "v1", Kind: KindVideo, HasVideo: &hasVideo, HasAudio: &hasAudio, DurationMs: 4000, Width: 320, Height: 180},
		{ID: "v2", Kind: KindVideo, HasVideo: &hasVideo, HasAudio: &hasAudio, DurationMs: 4000, Width: 320, Height: 180},
		{ID: "bed", Kind: KindAudio, HasAudio: &hasAudio, DurationMs: 2000},
	}
	norm := true
	project := Project{
		Version:    2,
		DurationMs: 5000,
		Tracks:     []Track{{ID: "v", Kind: KindVideo}, {ID: "a", Kind: KindAudio}},
		Clips: []Clip{
			{ID: "s1", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 0, DurationMs: 2500, SourceStartMs: 0, Volume: 1},
			{ID: "s2", Kind: KindVideo, TrackID: "v", NodeID: "v2", StartMs: 2500, DurationMs: 2500, SourceStartMs: 500, Volume: 1, AudioCrossfadeMs: 200},
			{ID: "rain", Kind: KindAudio, TrackID: "a", NodeID: "bed", StartMs: 0, DurationMs: 5000, SourceStartMs: 200, Loop: true, LoopDurationMs: 1200, Volume: 0.35, FadeInMs: 100, FadeOutMs: 200},
		},
		Output: &Options{Width: 320, Height: 180, FPS: 24, SampleRate: 44100, NormalizeLoudness: &norm},
	}
	plan, err := Compile(project, sources, Options{})
	if err != nil {
		t.Fatalf("Compile failed: %v", err)
	}
	outPath := filepath.Join(dir, "out.mp4")
	args := BuildFFmpegArgs(*plan, map[string]string{
		"v1":  filepath.Join(dir, "clip1.mp4"),
		"v2":  filepath.Join(dir, "clip2.mp4"),
		"bed": filepath.Join(dir, "rain.wav"),
	}, outPath)
	if len(args) == 0 {
		t.Fatalf("BuildFFmpegArgs returned nil")
	}
	cmd := exec.CommandContext(ctx, ffmpeg, args...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("render failed: %v\n%s", err, out)
	}
	probeOut, err := exec.CommandContext(ctx, ffprobe, "-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "compact", outPath).CombinedOutput()
	if err != nil {
		t.Fatalf("ffprobe failed: %v\n%s", err, probeOut)
	}
	s := string(probeOut)
	if !strings.Contains(s, "codec_type=video") || !strings.Contains(s, "codec_type=audio") {
		t.Fatalf("expected both video and audio streams, got: %s", s)
	}

	// Regression: mixed timeline with BOTH visual crossfade on one cut AND audioCrossfadeMs + speed=2 on another cut
	mixedProject := Project{
		Version:    2,
		DurationMs: 5500,
		Tracks:     []Track{{ID: "v", Kind: KindVideo}, {ID: "a", Kind: KindAudio}},
		Clips: []Clip{
			{ID: "m1", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 0, DurationMs: 2000, SourceStartMs: 0, Volume: 1},
			{ID: "m2", Kind: KindVideo, TrackID: "v", NodeID: "v2", StartMs: 2000, DurationMs: 2000, SourceStartMs: 0, Volume: 1, TransitionIn: &Transition{Type: TransitionCrossfade, DurationMs: 400}},
			{ID: "m3", Kind: KindVideo, TrackID: "v", NodeID: "v1", StartMs: 4000, DurationMs: 1500, SourceStartMs: 500, Speed: 2, Volume: 1, AudioCrossfadeMs: 200},
			{ID: "rain", Kind: KindAudio, TrackID: "a", NodeID: "bed", StartMs: 0, DurationMs: 5500, SourceStartMs: 100, Loop: true, LoopDurationMs: 800, Speed: 1.5, Volume: 0.3},
		},
		Output: &Options{Width: 320, Height: 180, FPS: 24, SampleRate: 44100, NormalizeLoudness: &norm},
	}
	mixedPlan, err := Compile(mixedProject, sources, Options{})
	if err != nil {
		t.Fatalf("Compile mixed crossfade+audioCrossfade failed: %v", err)
	}
	mixedOut := filepath.Join(dir, "mixed.mp4")
	mixedArgs := BuildFFmpegArgs(*mixedPlan, map[string]string{
		"v1":  filepath.Join(dir, "clip1.mp4"),
		"v2":  filepath.Join(dir, "clip2.mp4"),
		"bed": filepath.Join(dir, "rain.wav"),
	}, mixedOut)
	if len(mixedArgs) == 0 {
		t.Fatalf("BuildFFmpegArgs returned nil for mixed timeline")
	}
	mixedCmd := exec.CommandContext(ctx, ffmpeg, mixedArgs...)
	mixedCmd.Dir = dir
	if out, err := mixedCmd.CombinedOutput(); err != nil {
		t.Fatalf("mixed crossfade + audioCrossfadeMs render failed: %v\n%s", err, out)
	}
	mixedProbe, err := exec.CommandContext(ctx, ffprobe, "-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "compact", mixedOut).CombinedOutput()
	if err != nil {
		t.Fatalf("mixed ffprobe failed: %v\n%s", err, mixedProbe)
	}
	ms := string(mixedProbe)
	if !strings.Contains(ms, "codec_type=video") || !strings.Contains(ms, "codec_type=audio") {
		t.Fatalf("expected mixed output to have video and audio streams, got: %s", ms)
	}
}
