package editing

import (
	"context"
	"errors"
	"image"
	"image/color"
	"image/png"
	"infinite-canvas/backend/internal/mediatools"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestCompileClipSpeedAndTransitionValidation(t *testing.T) {
	tracks := []Track{{ID: "v", Kind: KindVideo}, {ID: "a", Kind: KindAudio}}
	sources := []SourceMeta{
		{ID: "res-a", Kind: KindVideo, DurationMs: 4000},
		{ID: "res-b", Kind: KindVideo, DurationMs: 4000},
		{ID: "res-aud", Kind: KindAudio, DurationMs: 4000},
	}

	// Valid 0.5x slow-mo (6s output from 3s source) + 2.0x speed-up (2s output from 4s source) + crossfade + dip_to_black
	c1 := clip("c1", KindVideo, "v", 0, 6000, "resource:res-a")
	c1.Speed = 0.5
	c2 := clip("c2", KindVideo, "v", 6000, 2000, "resource:res-b")
	c2.Speed = 2.0
	c2.TransitionIn = &Transition{Type: TransitionCrossfade, DurationMs: 500}
	c3 := clip("c3", KindImage, "v", 8000, 2000, "resource:res-b")
	c3.TransitionIn = &Transition{Type: TransitionDipToBlack, DurationMs: 600}
	a1 := clip("a1", KindAudio, "a", 0, 1000, "resource:res-aud")
	a1.Speed = 4.0

	plan, err := Compile(Project{Version: 2, Tracks: tracks, Clips: []Clip{c1, c2, c3, a1}}, sources, DefaultOptions())
	if err != nil {
		t.Fatalf("valid speed + transitions rejected: %v", err)
	}
	if plan.DurationMs != 10000 {
		t.Fatalf("plan duration = %d, want 10000 (zero drift)", plan.DurationMs)
	}
	if plan.Segments[0].Speed != 0.5 || plan.Segments[1].Speed != 2.0 || plan.Audio[0].Speed != 4.0 {
		t.Fatalf("speeds lost in compiled plan: %+v %+v", plan.Segments, plan.Audio)
	}
	if plan.Segments[1].TransitionIn == nil || plan.Segments[1].TransitionIn.Type != TransitionCrossfade {
		t.Fatalf("crossfade lost in compiled plan: %+v", plan.Segments[1])
	}

	// 2x speed requiring 6s source from 4s source must fail ErrInsufficientDuration
	tooLong := clip("c-fast", KindVideo, "v", 0, 3000, "resource:res-a")
	tooLong.Speed = 2.0
	if _, err := Compile(Project{Version: 2, Tracks: tracks, Clips: []Clip{tooLong}}, sources, DefaultOptions()); !errors.Is(err, ErrInsufficientDuration) {
		t.Fatalf("expected ErrInsufficientDuration for 2x over-length clip, got %v", err)
	}

	// ApplySourceFacts enforces speed-adjusted source duration too
	planUnchecked, err := Compile(Project{Version: 2, Tracks: tracks, Clips: []Clip{tooLong}}, nil, DefaultOptions())
	if err != nil {
		t.Fatal(err)
	}
	if err := ApplySourceFacts(planUnchecked, map[string]SourceFacts{"res-a": {HasVideo: true, HasAudio: true, DurationMs: 4000}}); !errors.Is(err, ErrInsufficientDuration) {
		t.Fatalf("ApplySourceFacts expected ErrInsufficientDuration, got %v", err)
	}

	// Invalid speeds: <0.25, >4.0, image with speed != 1
	for _, badSpeed := range []float64{-1, 0.1, 4.5, math.NaN()} {
		bad := clip("bad", KindVideo, "v", 0, 1000, "resource:res-a")
		bad.Speed = badSpeed
		if _, err := Compile(Project{Version: 2, Tracks: tracks, Clips: []Clip{bad}}, sources, DefaultOptions()); !errors.Is(err, ErrInvalidSpeed) {
			t.Fatalf("speed %v: expected ErrInvalidSpeed, got %v", badSpeed, err)
		}
	}
	imgFast := clip("img-fast", KindImage, "v", 0, 1000, "resource:res-a")
	imgFast.Speed = 2.0
	if _, err := Compile(Project{Version: 2, Tracks: tracks, Clips: []Clip{imgFast}}, sources, DefaultOptions()); !errors.Is(err, ErrInvalidSpeed) {
		t.Fatalf("image clip speed 2.0 expected ErrInvalidSpeed, got %v", err)
	}

	// Invalid transitions: crossfade on first clip, crossfade after gap, unknown type, duration > 2000, duration >= clip duration
	firstCrossfade := clip("first", KindVideo, "v", 0, 2000, "resource:res-a")
	firstCrossfade.TransitionIn = &Transition{Type: TransitionCrossfade, DurationMs: 500}
	if _, err := Compile(Project{Version: 2, Tracks: tracks, Clips: []Clip{firstCrossfade}}, sources, DefaultOptions()); !errors.Is(err, ErrInvalidTransition) {
		t.Fatalf("crossfade on first clip expected ErrInvalidTransition, got %v", err)
	}
	afterGap := clip("after-gap", KindVideo, "v", 3000, 2000, "resource:res-b")
	afterGap.TransitionIn = &Transition{Type: TransitionCrossfade, DurationMs: 500}
	if _, err := Compile(Project{Version: 2, Tracks: tracks, Clips: []Clip{clip("head", KindVideo, "v", 0, 1000, "resource:res-a"), afterGap}}, sources, DefaultOptions()); !errors.Is(err, ErrInvalidTransition) {
		t.Fatalf("crossfade after gap expected ErrInvalidTransition, got %v", err)
	}
	badType := clip("bad-tr", KindVideo, "v", 0, 2000, "resource:res-a")
	badType.TransitionIn = &Transition{Type: "wipe", DurationMs: 500}
	if _, err := Compile(Project{Version: 2, Tracks: tracks, Clips: []Clip{badType}}, sources, DefaultOptions()); !errors.Is(err, ErrInvalidTransition) {
		t.Fatalf("unknown transition type expected ErrInvalidTransition, got %v", err)
	}
	tooLongTr := clip("long-tr", KindVideo, "v", 0, 3000, "resource:res-a")
	tooLongTr.TransitionIn = &Transition{Type: TransitionDipToBlack, DurationMs: 2500}
	if _, err := Compile(Project{Version: 2, Tracks: tracks, Clips: []Clip{tooLongTr}}, sources, DefaultOptions()); !errors.Is(err, ErrInvalidTransition) {
		t.Fatalf("transition > 2000ms expected ErrInvalidTransition, got %v", err)
	}
}

func TestRenderFFmpegCrossfadeDipToBlackAndSpeed(t *testing.T) {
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
	run := func(bin string, args ...string) string {
		t.Helper()
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Dir = dir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("%s failed: %v\n%s", bin, err, out)
		}
		return strings.TrimSpace(string(out))
	}

	// Create 4s pure-red (220Hz), 4s pure-blue (440Hz), and 4s pure-green (660Hz) video clips
	run(ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=320x180:r=30:d=4", "-f", "lavfi", "-i", "sine=frequency=220:duration=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "red.mp4")
	run(ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=blue:s=320x180:r=30:d=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "blue.mp4")
	run(ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=green:s=320x180:r=30:d=4", "-f", "lavfi", "-i", "sine=frequency=660:duration=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "green.mp4")

	// Shot 1: red 2.0s @ 0.5x slow-mo (1.0s source)
	// Shot 2: blue 2.0s @ 2.0x speed-up (4.0s source) with 600ms crossfade from red
	// Shot 3: green 2.0s @ 0.25x ultra slow-mo (0.5s source, chained atempo=0.5,atempo=0.5) with 600ms dip_to_black
	c1 := clip("c1", KindVideo, "v", 0, 2000, "resource:red")
	c1.Speed = 0.5
	c2 := clip("c2", KindVideo, "v", 2000, 2000, "resource:blue")
	c2.Speed = 2.0
	c2.TransitionIn = &Transition{Type: TransitionCrossfade, DurationMs: 600}
	c3 := clip("c3", KindVideo, "v", 4000, 2000, "resource:green")
	c3.Speed = 0.25
	c3.TransitionIn = &Transition{Type: TransitionDipToBlack, DurationMs: 600}

	burn := false
	plan, err := Compile(Project{
		Version: 2,
		Tracks:  []Track{{ID: "v", Kind: KindVideo}},
		Clips:   []Clip{c1, c2, c3},
	}, nil, Options{Width: 320, Height: 180, FPS: 30, SampleRate: 44100, BurnSubtitles: &burn})
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}
	if err := ApplySourceFacts(plan, map[string]SourceFacts{
		"red":   {HasVideo: true, HasAudio: true, DurationMs: 4000},
		"blue":  {HasVideo: true, HasAudio: true, DurationMs: 4000},
		"green": {HasVideo: true, HasAudio: true, DurationMs: 4000},
	}); err != nil {
		t.Fatalf("ApplySourceFacts: %v", err)
	}
	files := map[string]string{"red": "red.mp4", "blue": "blue.mp4", "green": "green.mp4"}
	args := BuildFFmpegArgs(*plan, files, "out.mp4")
	if len(args) == 0 {
		t.Fatal("BuildFFmpegArgs returned nil")
	}
	run(ffmpeg, args...)

	durStr := run(ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", "out.mp4")
	durSec, err := strconv.ParseFloat(durStr, 64)
	if err != nil || math.Abs(durSec-6.0) > 0.25 {
		t.Fatalf("expected 6.0s output duration (zero drift across crossfade + dip + speed), got %q (%v)", durStr, err)
	}

	sampleRGB := func(ts, name string) (uint8, uint8, uint8) {
		t.Helper()
		run(ffmpeg, "-v", "error", "-y", "-ss", ts, "-i", "out.mp4", "-frames:v", "1", name)
		f, err := os.Open(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		img, err := png.Decode(f)
		if err != nil {
			t.Fatal(err)
		}
		r, g, b, _ := img.At(160, 90).RGBA()
		return uint8(r >> 8), uint8(g >> 8), uint8(b >> 8)
	}

	// 1.0s: pure red
	r1, g1, b1 := sampleRGB("1.000", "f_red.png")
	if r1 < 180 || b1 > 60 {
		t.Fatalf("1.0s expected red, got (%d,%d,%d)", r1, g1, b1)
	}
	// 2.3s (midpoint of 2.0s..2.6s crossfade): blended red + blue
	rX, gX, bX := sampleRGB("2.300", "f_xfade.png")
	if rX < 50 || bX < 50 {
		t.Fatalf("2.3s expected crossfade blend of red+blue, got (%d,%d,%d)", rX, gX, bX)
	}
	// 3.1s: pure blue
	r2, g2, b2 := sampleRGB("3.100", "f_blue.png")
	if b2 < 180 || r2 > 60 {
		t.Fatalf("3.1s expected blue, got (%d,%d,%d)", r2, g2, b2)
	}
	// 4.0s (center of dip_to_black): near black
	rD, gD, bD := sampleRGB("4.000", "f_dip.png")
	if rD > 45 || gD > 45 || bD > 45 {
		t.Fatalf("4.0s expected dip-to-black near (0,0,0), got (%d,%d,%d)", rD, gD, bD)
	}
	// 5.2s: pure green
	r3, g3, b3 := sampleRGB("5.200", "f_green.png")
	if g3 < 100 || r3 > 60 || b3 > 60 {
		t.Fatalf("5.2s expected green, got (%d,%d,%d)", r3, g3, b3)
	}
}

func TestRenderFFmpegConcatThenConsecutiveCrossfadeAnd4xAudio(t *testing.T) {
	ffmpeg, err := ResolveFFmpegBinary()
	if err != nil {
		t.Skip("ffmpeg unavailable")
	}
	dir := t.TempDir()
	run := func(bin string, args ...string) string {
		t.Helper()
		cmd := exec.Command(bin, args...)
		cmd.Dir = dir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("%s %v failed: %v\n%s", bin, args, err, out)
		}
		return string(out)
	}
	makeClip := func(name, color, freq string) {
		run(ffmpeg, "-v", "error", "-y",
			"-f", "lavfi", "-i", "color=c="+color+":s=320x180:r=25:d=2",
			"-f", "lavfi", "-i", "sine=frequency="+freq+":sample_rate=44100:duration=2",
			"-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", name)
	}
	makeClip("v0.mp4", "red", "220")
	makeClip("v1.mp4", "blue", "330")
	makeClip("v2.mp4", "green", "440")
	makeClip("v3.mp4", "yellow", "550")
	run(ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=44100:duration=8", "-c:a", "pcm_s16le", "fast_bgm.wav")

	// v0 -> (hard cut concat) -> v1 -> (400ms crossfade) -> v2 -> (400ms crossfade) -> v3
	// plus 4.0x audio clip (chained atempo=2,atempo=2)
	c0 := clip("c0", KindVideo, "v", 0, 1000, "resource:v0")
	c1 := clip("c1", KindVideo, "v", 1000, 1000, "resource:v1")
	c2 := clip("c2", KindVideo, "v", 2000, 1000, "resource:v2")
	c2.TransitionIn = &Transition{Type: TransitionCrossfade, DurationMs: 400}
	c3 := clip("c3", KindVideo, "v", 3000, 1000, "resource:v3")
	c3.TransitionIn = &Transition{Type: TransitionCrossfade, DurationMs: 400}
	a0 := clip("a0", KindAudio, "a", 0, 2000, "resource:bgm")
	a0.Speed = 4.0

	burn := false
	plan, err := Compile(Project{
		Version: 2,
		Tracks: []Track{
			{ID: "v", Kind: KindVideo},
			{ID: "a", Kind: KindAudio},
		},
		Clips: []Clip{c0, c1, c2, c3, a0},
	}, nil, Options{Width: 320, Height: 180, FPS: 25, SampleRate: 44100, BurnSubtitles: &burn})
	if err != nil {
		t.Fatalf("Compile failed: %v", err)
	}
	if err := ApplySourceFacts(plan, map[string]SourceFacts{
		"v0":  {HasVideo: true, HasAudio: true, DurationMs: 2000},
		"v1":  {HasVideo: true, HasAudio: true, DurationMs: 2000},
		"v2":  {HasVideo: true, HasAudio: true, DurationMs: 2000},
		"v3":  {HasVideo: true, HasAudio: true, DurationMs: 2000},
		"bgm": {HasAudio: true, DurationMs: 8000},
	}); err != nil {
		t.Fatalf("ApplySourceFacts failed: %v", err)
	}
	args := BuildFFmpegArgs(*plan, map[string]string{
		"v0": "v0.mp4", "v1": "v1.mp4", "v2": "v2.mp4", "v3": "v3.mp4", "bgm": "fast_bgm.wav",
	}, "out.mp4")
	joined := strings.Join(args, " ")
	if !strings.Contains(joined, "atempo=2.000000,atempo=2.000000") {
		t.Fatalf("expected chained 4x atempo in args: %s", joined)
	}
	run(ffmpeg, args...)

	ffprobe, err := exec.LookPath("ffprobe")
	if err == nil {
		durOut := strings.TrimSpace(run(ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", "out.mp4"))
		durSec, parseErr := strconv.ParseFloat(durOut, 64)
		if parseErr != nil || durSec < 3.9 || durSec > 4.1 {
			t.Fatalf("expected ~4.0s output duration across concat+2x crossfade, got %q (err=%v)", durOut, parseErr)
		}
	}
}

type dirSourceOpener struct {
	files map[string]string
}

func (o dirSourceOpener) Open(_ context.Context, sourceID string) (io.ReadCloser, error) {
	path, ok := o.files[sourceID]
	if !ok {
		return nil, os.ErrNotExist
	}
	return os.Open(path)
}

func TestRenderBundledCompatibleCrossfadeVideoToImageAndSubtitles(t *testing.T) {
	ffmpeg, err := ResolveFFmpegBinary()
	if err != nil {
		t.Skip("ffmpeg unavailable")
	}
	ffprobe, err := mediatools.ResolveFFprobe()
	if err != nil {
		t.Skip("ffprobe unavailable")
	}
	if !mediatools.SupportsH264Encode(ffmpeg) {
		t.Skip("no H.264 encoder available")
	}
	for _, flt := range []string{"xfade", "acrossfade", "settb"} {
		if !mediatools.SupportsFFmpegFilter(ffmpeg, flt) {
			t.Fatalf("resolved ffmpeg %s is missing required crossfade filter %q", ffmpeg, flt)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	dir := t.TempDir()
	run := func(bin string, args ...string) string {
		t.Helper()
		cmd := exec.CommandContext(ctx, bin, args...)
		cmd.Dir = dir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("%s failed: %v\n%s", bin, err, out)
		}
		return strings.TrimSpace(string(out))
	}

	videoArgs := append([]string{"-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=640x360:r=24:d=5", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100:duration=5"},
		mediatools.PreferredH264VideoArgs(ffmpeg, "veryfast", "23", "2M", "4M")...)
	videoArgs = append(videoArgs, "-c:a", "aac", "-shortest", "v1.mp4")
	run(ffmpeg, videoArgs...)
	run(ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=3.36", "-c:a", "pcm_s16le", "aud.wav")

	img := image.NewRGBA(image.Rect(0, 0, 960, 640))
	for y := 0; y < 640; y++ {
		for x := 0; x < 960; x++ {
			img.Set(x, y, color.RGBA{R: 30, G: 90, B: 200, A: 255})
		}
	}
	imgPath := filepath.Join(dir, "img.png")
	f, err := os.Create(imgPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(f, img); err != nil {
		_ = f.Close()
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}

	burn := true
	norm := true
	c1 := clip("c1", KindVideo, "v", 0, 5000, "resource:v1")
	c1.Volume = 0.6
	c2 := clip("c2", KindImage, "v", 5000, 2500, "resource:img")
	c2.TransitionIn = &Transition{Type: TransitionCrossfade, DurationMs: 500}
	a1 := clip("a1", KindAudio, "a", 0, 3360, "resource:aud")
	s1 := clip("s1", KindSubtitle, "s", 200, 4200, "")
	s1.Text = "你好，欢迎使用 BeefTV 全功能实测"

	plan, err := Compile(Project{
		Version: ProjectVersion,
		Tracks: []Track{
			{ID: "v", Kind: KindVideo},
			{ID: "a", Kind: KindAudio},
			{ID: "s", Kind: KindSubtitle},
		},
		Clips: []Clip{c1, c2, a1, s1},
	}, nil, Options{
		Width:             1280,
		Height:            720,
		FPS:               24,
		SampleRate:        44100,
		BurnSubtitles:     &burn,
		NormalizeLoudness: &norm,
	})
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}

	renderer := &Renderer{
		Sources: dirSourceOpener{files: map[string]string{
			"v1":  filepath.Join(dir, "v1.mp4"),
			"img": imgPath,
			"aud": filepath.Join(dir, "aud.wav"),
		}},
		FFmpeg: ffmpeg,
	}
	rendered, cleanup, err := renderer.Render(ctx, plan, nil)
	if err != nil {
		t.Fatalf("Renderer.Render failed: %v", err)
	}
	defer cleanup()

	streams := run(ffprobe, "-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", rendered.Path)
	if !strings.Contains(streams, "video") || !strings.Contains(streams, "audio") {
		t.Fatalf("rendered output missing video or audio stream: %q", streams)
	}
	durStr := run(ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", rendered.Path)
	durSec, err := strconv.ParseFloat(durStr, 64)
	if err != nil || math.Abs(durSec-7.5) > 0.3 {
		t.Fatalf("expected ~7.5s output duration, got %q (err=%v)", durStr, err)
	}
}

func TestValidatePlanFFmpegFiltersMissingFilterMessage(t *testing.T) {
	dir := t.TempDir()
	mockFFmpeg := filepath.Join(dir, "mock-ffmpeg.sh")
	script := `#!/bin/sh
case "$*" in
  *-encoders*) echo " V..... libx264 H.264" ;;
  *-filters*) echo " .. null V->V Pass unchanged." ;;
  *) echo "unexpected ffmpeg invocation: $*" >&2; exit 99 ;;
esac
`
	if err := os.WriteFile(mockFFmpeg, []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	burn := false
	baseOpts := Options{Width: 320, Height: 180, FPS: 24, SampleRate: 44100, BurnSubtitles: &burn}

	cases := []struct {
		name string
		clip Clip
		want string
	}{
		{
			name: "crossfade",
			clip: func() Clip {
				c := clip("c2", KindImage, "v", 1000, 1000, "resource:img")
				c.TransitionIn = &Transition{Type: TransitionCrossfade, DurationMs: 500}
				return c
			}(),
			want: "叠化转场所需滤镜（xfade/acrossfade/settb）",
		},
		{
			name: "dip_to_black",
			clip: func() Clip {
				c := clip("c2", KindImage, "v", 1000, 1000, "resource:img")
				c.TransitionIn = &Transition{Type: TransitionDipToBlack, DurationMs: 500}
				return c
			}(),
			want: "黑场过渡所需滤镜（fade）",
		},
		{
			name: "atempo_audio",
			clip: func() Clip {
				a := clip("a1", KindAudio, "a", 0, 1000, "resource:aud")
				a.Speed = 2.0
				return a
			}(),
			want: "音频变速所需滤镜（atempo）",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			clips := []Clip{clip("c1", KindImage, "v", 0, 1000, "resource:img"), tc.clip}
			plan, err := Compile(Project{
				Version: ProjectVersion,
				Tracks:  []Track{{ID: "v", Kind: KindVideo}, {ID: "a", Kind: KindAudio}},
				Clips:   clips,
			}, nil, baseOpts)
			if err != nil {
				t.Fatalf("Compile: %v", err)
			}
			err = validatePlanFFmpegFilters(mockFFmpeg, *plan)
			if err == nil || !strings.Contains(err.Error(), "缺少") || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("validatePlanFFmpegFilters() = %v, want message containing %q", err, tc.want)
			}
		})
	}
}

func TestFitModeContainVsCoverRealFFmpeg(t *testing.T) {
	ffmpeg, err := ResolveFFmpegBinary()
	if err != nil {
		t.Skipf("ffmpeg unavailable: %v", err)
	}
	dir := t.TempDir()
	srcImg := filepath.Join(dir, "red-3x2.png")
	ctx := context.Background()
	gen := exec.CommandContext(ctx, ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=300x200:d=1", "-frames:v", "1", srcImg)
	if out, err := gen.CombinedOutput(); err != nil {
		t.Fatalf("generate test image: %v\n%s", err, out)
	}

	sampleCorner := func(fitMode string) (r, g, b byte) {
		c := clip("c1", KindImage, "v", 0, 500, "resource:img")
		c.FitMode = fitMode
		opts := DefaultOptions()
		opts.Width, opts.Height, opts.FPS = 320, 180, 10
		burn := false
		opts.BurnSubtitles = &burn
		plan, err := Compile(Project{
			Version: ProjectVersion,
			Tracks:  []Track{{ID: "v", Kind: KindVideo}},
			Clips:   []Clip{c},
		}, nil, opts)
		if err != nil {
			t.Fatalf("Compile(%q): %v", fitMode, err)
		}
		target := filepath.Join(dir, "out-"+fitMode+".mp4")
		args := BuildFFmpegArgs(*plan, map[string]string{"img": srcImg}, target)
		cmd := exec.CommandContext(ctx, ffmpeg, args...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("ffmpeg(%q): %v\n%s", fitMode, err, out)
		}
		pixCmd := exec.CommandContext(ctx, ffmpeg, "-v", "error", "-i", target, "-frames:v", "1", "-vf", "crop=4:4:4:4", "-pix_fmt", "rgb24", "-f", "rawvideo", "-")
		pix, err := pixCmd.CombinedOutput()
		if err != nil || len(pix) < 3 {
			t.Fatalf("sample pixel(%q): err=%v len=%d out=%s", fitMode, err, len(pix), string(pix))
		}
		return pix[0], pix[1], pix[2]
	}

	cr, cg, cb := sampleCorner(FitModeContain)
	if cr > 40 || cg > 40 || cb > 40 {
		t.Fatalf("contain corner expected black letterbox bar, got rgb(%d,%d,%d)", cr, cg, cb)
	}
	vr, vg, vb := sampleCorner(FitModeCover)
	if vr < 180 || vg > 60 || vb > 60 {
		t.Fatalf("cover corner expected filled red frame, got rgb(%d,%d,%d)", vr, vg, vb)
	}

	// Reject invalid fitMode or audio fitMode cleanly.
	bad := clip("bad", KindImage, "v", 0, 500, "resource:img")
	bad.FitMode = "stretch"
	if _, err := Compile(Project{Version: ProjectVersion, Tracks: []Track{{ID: "v", Kind: KindVideo}}, Clips: []Clip{bad}}, nil, DefaultOptions()); !errors.Is(err, ErrInvalidFitMode) {
		t.Fatalf("expected ErrInvalidFitMode for invalid mode, got %v", err)
	}
	aud := clip("a1", KindAudio, "a", 0, 500, "resource:aud")
	aud.FitMode = FitModeCover
	if _, err := Compile(Project{Version: ProjectVersion, Tracks: []Track{{ID: "a", Kind: KindAudio}}, Clips: []Clip{aud}}, nil, DefaultOptions()); !errors.Is(err, ErrInvalidFitMode) {
		t.Fatalf("expected ErrInvalidFitMode for audio clip, got %v", err)
	}
}
