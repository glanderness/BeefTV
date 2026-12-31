package editing

import (
	"context"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

func TestBoundedEncoderLogRetainsEarlySplitFontFailure(t *testing.T) {
	log := &ffmpegLogTail{max: 64 << 10}
	_, _ = log.Write([]byte("[libass] failed to find any fall"))
	_, _ = log.Write([]byte("back font\n"))
	_, _ = log.Write([]byte(strings.Repeat("frame=100 encoding progress\n", 5000)))
	if len(log.Text()) > 64<<10 {
		t.Fatal("encoder log exceeded its bound")
	}
	if strings.Contains(log.Text(), "fallback") {
		t.Fatal("fixture did not evict early warning")
	}
	if !log.FontFailure() {
		t.Fatal("long encoding hid a subtitle font failure")
	}
}

func TestBuildFFmpegArgsLayout(t *testing.T) {
	plan, err := Compile(Project{
		Version: 2,
		Tracks:  []Track{{ID: "track-video-1", Kind: KindVideo}},
		Clips: []Clip{
			clip("clip-a", KindVideo, "track-video-1", 0, 2000, "resource:res-a"),
			clip("clip-b", KindVideo, "track-video-1", 5000, 1000, "resource:res-b"),
		},
	}, nil, DefaultOptions())
	if err != nil {
		t.Fatal(err)
	}
	plan.Segments[0].HasAudio = true
	plan.Segments[2].HasAudio = true
	files := map[string]string{plan.Segments[0].SourceID: "src-0.mp4", plan.Segments[2].SourceID: "src-1.mp4"}

	args := BuildFFmpegArgs(*plan, files, "render-output.mp4")
	joined := strings.Join(args, " ")
	if len(args) == 0 {
		t.Fatal("args empty, want ffmpeg arguments")
	}
	for _, want := range []string{
		"-filter_complex",
		"concat=n=3:v=1:a=1",
		"[vout]", "[aout]",
		"libx264", "aac",
		"color=c=black:s=1920x1080:r=30",
		"anullsrc=r=44100:cl=stereo",
		"render-output.mp4",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("args missing %q: %s", want, joined)
		}
	}
	if !strings.Contains(joined, "[5:a]") {
		t.Fatalf("args missing final audio input label [5:a]: %s", joined)
	}
	if BuildFFmpegArgs(Plan{}, nil, "out.mp4") != nil {
		t.Fatal("args for empty plan: want nil")
	}
}

func TestBuildFFmpegArgsSilentFallbackUniqueLabels(t *testing.T) {
	plan := Plan{
		Output:     Output{Width: 1920, Height: 1080, FPS: 30, SampleRate: 44100},
		DurationMs: 2000,
		Segments: []Segment{
			{Kind: KindVideo, SourceID: "a", DurationMs: 1000, HasAudio: false, Volume: 1},
			{Kind: KindVideo, SourceID: "b", DurationMs: 1000, HasAudio: false, Volume: 1},
		},
	}
	args := BuildFFmpegArgs(plan, map[string]string{"a": "src-0.mp4", "b": "src-1.mp4"}, "out.mp4")
	joined := strings.Join(args, " ")
	if strings.Count(joined, "-i anullsrc=") != 2 || strings.Count(joined, ",atrim=duration=1.000[a") != 2 {
		t.Fatalf("silent labels not unique: %s", joined)
	}
}

func TestBuildFFmpegArgsMissingSourceReturnsNil(t *testing.T) {
	plan := Plan{
		Output:     Output{Width: 1920, Height: 1080, FPS: 30, SampleRate: 44100},
		DurationMs: 1000,
		Segments:   []Segment{{Kind: KindVideo, SourceID: "missing", DurationMs: 1000, Volume: 1}},
	}
	if args := BuildFFmpegArgs(plan, nil, "x.mp4"); args != nil {
		t.Fatal("missing source must fail")
	}
}

func TestSubtitleFontFailure(t *testing.T) {
	if !SubtitleFontFailure("fontselect: failed to find any fallback with glyph 0x4E2D") || SubtitleFontFailure("fontselect: using Chinese font") {
		t.Fatal("font failure detection")
	}
	for _, message := range []string{
		"can't find selected font provider", "fontselect: failed to find any fallback with glyph 0x4E2D",
		"couldn't find font family", "missing glyph 0x4E2D", "no fonts found",
	} {
		if !SubtitleFontFailure(message) {
			t.Fatalf("successful exit masked missing subtitles: %s", message)
		}
	}
	for _, normal := range []string{
		"Glyph 0x4E2D not found, selecting one more font for (Arial, 400, 0)",
		"fontselect: (Arial, 400, 0) -> NotoSansCJK, 0, NotoSansCJK",
	} {
		if SubtitleFontFailure(normal) {
			t.Fatalf("normal fallback rejected: %s", normal)
		}
	}
}

type fileSources map[string]string

func (s fileSources) Open(_ context.Context, sourceID string) (io.ReadCloser, error) {
	path := s[sourceID]
	if path == "" {
		return nil, os.ErrNotExist
	}
	return os.Open(path)
}

func TestRendererMaterializeMissingSource(t *testing.T) {
	plan := &Plan{Segments: []Segment{{Kind: KindVideo, ClipID: "missing", SourceID: "missing", DurationMs: 1000, Volume: 1}}}
	// materialize runs only after the binary lookup. A sentinel path skips the
	// host ffmpeg search, so a missing source still fails closed without ffmpeg.
	renderer := &Renderer{FFmpeg: "/no/such/ffmpeg"}
	if _, cleanup, err := renderer.Render(context.Background(), plan, nil); err == nil {
		if cleanup != nil {
			cleanup()
		}
		t.Fatal("missing reference accepted")
	} else if !strings.Contains(err.Error(), "时间线引用的媒体") && err != ErrNoMedia {
		t.Fatalf("err=%v", err)
	}
}

func TestRendererRejectsEmptyPlan(t *testing.T) {
	renderer := &Renderer{FFmpeg: "/no/such/ffmpeg"}
	if _, cleanup, err := renderer.Render(context.Background(), &Plan{}, nil); err != ErrNoMedia {
		if cleanup != nil {
			cleanup()
		}
		t.Fatalf("err=%v want ErrNoMedia", err)
	}
}

func TestRendererRejectsNonMediaFakeOutput(t *testing.T) {
	src := requireTinyAVSource(t)
	plan := shortVideoPlan()
	renderer := &Renderer{FFmpeg: writeFakeFFmpeg(t, `out=""; for arg in "$@"; do out=$arg; done; printf 'not-a-media-file' > "$out"; exit 0`), Sources: fileSources{"src": src}}
	_, cleanup, err := renderer.Render(context.Background(), plan, nil)
	if cleanup != nil {
		cleanup()
	}
	if err == nil || !strings.Contains(err.Error(), "有效媒体") {
		t.Fatalf("err=%v, want non-media output rejected", err)
	}
}

func TestRendererKeepsBoundedFFmpegLogOnFailure(t *testing.T) {
	src := requireTinyAVSource(t)
	plan := shortVideoPlan()
	renderer := &Renderer{FFmpeg: writeFakeFFmpeg(t, `
i=0
while [ "$i" -lt 8000 ]; do
  printf 'ffmpeg debug line %s padding-padding-padding-padding\n' "$i" >&2
  i=$((i+1))
done
printf 'UNIQUE_TAIL_MARKER_boom\n' >&2
exit 1
`), Sources: fileSources{"src": src}}
	_, cleanup, err := renderer.Render(context.Background(), plan, nil)
	if cleanup != nil {
		cleanup()
	}
	if err == nil {
		t.Fatal("want ffmpeg failure")
	}
	message := err.Error()
	if !strings.Contains(message, "UNIQUE_TAIL_MARKER_boom") {
		t.Fatalf("error missing log tail: %s", message)
	}
	if len(message) > 600 {
		t.Fatalf("error retained unbounded stderr: %d bytes", len(message))
	}
}

func TestOutputDurationWithinPlanAllowsEncoderSlack(t *testing.T) {
	if !outputDurationWithinPlan(1000, 1080, 30) || !outputDurationWithinPlan(1000, 920, 30) {
		t.Fatal("normal container slack rejected")
	}
	if outputDurationWithinPlan(1000, 2000, 30) || outputDurationWithinPlan(1000, 0, 30) || outputDurationWithinPlan(0, 1000, 30) {
		t.Fatal("large duration drift accepted")
	}
}

func TestRendererAcceptsOneFrameAtSupportedLowFPS(t *testing.T) {
	src := requireTinyAVSource(t)
	plan := shortVideoPlan()
	plan.Output.FPS = 1
	plan.DurationMs = 500
	plan.Segments[0].DurationMs = 500
	renderer := &Renderer{Sources: fileSources{"src": src}}
	output, cleanup, err := renderer.Render(context.Background(), plan, nil)
	if cleanup != nil {
		defer cleanup()
	}
	if err != nil {
		t.Fatalf("supported 1 fps plan rejected: %v", err)
	}
	if output.DurationMs <= 0 {
		t.Fatal("empty duration")
	}
}

func TestBuildFFmpegArgsNormalizeLoudness(t *testing.T) {
	norm := true
	project := Project{
		Version: ProjectVersion,
		Tracks:  []Track{{ID: "v1", Kind: KindVideo}},
		Clips:   []Clip{clip("c1", KindVideo, "v1", 0, 2000, "resource:res-a")},
		Output:  &Options{Width: 1080, Height: 1920, FPS: 30, SampleRate: 48000, NormalizeLoudness: &norm},
	}
	plan, err := Compile(project, nil, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if !plan.Output.NormalizeLoudness {
		t.Fatal("expected NormalizeLoudness preserved on compiled plan")
	}
	files := map[string]string{plan.Segments[0].SourceID: "in.mp4"}
	// Silent plan (HasAudio=false, no audio clips) must NOT inject loudnorm.
	plan.Segments[0].HasAudio = false
	silentArgs := strings.Join(BuildFFmpegArgs(*plan, files, "out.mp4"), " ")
	if silentArgs == "" || strings.Contains(silentArgs, "loudnorm=") {
		t.Fatalf("silent timeline should skip loudnorm, got: %s", silentArgs)
	}
	// Audible plan injects loudnorm + resample before atrim.
	plan.Segments[0].HasAudio = true
	audibleArgs := strings.Join(BuildFFmpegArgs(*plan, files, "out.mp4"), " ")
	if !strings.Contains(audibleArgs, "loudnorm=I=-15:TP=-1.5:LRA=11,aresample=48000,atrim=duration=2.000[aout]") {
		t.Fatalf("audible normalized timeline missing loudnorm chain: %s", audibleArgs)
	}
	// DisableLoudnorm opt-out skips loudnorm gracefully.
	disabledArgs := strings.Join(BuildFFmpegArgs(*plan, files, "out.mp4", EncodeOptions{DisableLoudnorm: true}), " ")
	if disabledArgs == "" || strings.Contains(disabledArgs, "loudnorm=") {
		t.Fatalf("DisableLoudnorm should skip loudnorm, got: %s", disabledArgs)
	}
	if !strings.Contains(audibleArgs, "-map_chapters -1 -movflags +faststart") {
		t.Fatalf("expected -map_chapters -1 in output args: %s", audibleArgs)
	}
}

func TestBuildFFmpegArgsPerClipLoudnormMultiSegment(t *testing.T) {
	plan := Plan{
		Output:     Output{Width: 640, Height: 360, FPS: 24, SampleRate: 48000, NormalizeLoudness: true},
		DurationMs: 7500,
		Segments: []Segment{
			{Kind: KindVideo, SourceID: "a", DurationMs: 3000, HasAudio: true, Volume: 1},
			{Kind: KindVideo, SourceID: "b", DurationMs: 3000, HasAudio: true, Volume: 0.5},
			{Kind: KindVideo, SourceID: "c", DurationMs: 1500, HasAudio: true, Volume: 1},
			{Kind: KindVideo, SourceID: "d", DurationMs: 3000, HasAudio: true, Muted: true, Volume: 1},
		},
	}
	files := map[string]string{"a": "a.mp4", "b": "b.mp4", "c": "c.mp4", "d": "d.mp4"}
	joined := strings.Join(BuildFFmpegArgs(plan, files, "out.mp4"), " ")
	wantA := "loudnorm=I=-15:TP=-1.5:LRA=11,aresample=48000,volume=1.000"
	wantB := "loudnorm=I=-15:TP=-1.5:LRA=11,aresample=48000,volume=0.500"
	if !strings.Contains(joined, wantA) || !strings.Contains(joined, wantB) {
		t.Fatalf("expected per-clip loudnorm before volume on >=2s audible video segments, got: %s", joined)
	}
	// Total loudnorm occurrences: 2 per-clip (a, b) + 1 final bus = 3 (c <2s and d muted skipped).
	if got := strings.Count(joined, "loudnorm=I=-15:TP=-1.5:LRA=11,aresample=48000"); got != 3 {
		t.Fatalf("expected 3 loudnorm stages (2 per-clip + 1 bus), got %d: %s", got, joined)
	}
	disabled := strings.Join(BuildFFmpegArgs(plan, files, "out.mp4", EncodeOptions{DisableLoudnorm: true}), " ")
	if strings.Contains(disabled, "loudnorm=") {
		t.Fatalf("DisableLoudnorm should disable both per-clip and bus loudnorm: %s", disabled)
	}
}

func TestRendererPerClipLoudnessReducesMultiSegmentJump(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg required")
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("ffprobe required")
	}
	dir := t.TempDir()
	makeClip := func(name, vol string) string {
		p := filepath.Join(dir, name)
		cmd := exec.Command("ffmpeg", "-v", "error", "-y",
			"-f", "lavfi", "-i", "color=c=black:s=320x180:r=24:d=4",
			"-f", "lavfi", "-i", "sine=frequency=440:duration=4",
			"-af", "volume="+vol,
			"-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", p)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("makeClip(%s): %v %s", name, err, out)
		}
		return p
	}
	clipQuiet := makeClip("quiet.mp4", "-28dB")
	clipLoud := makeClip("loud.mp4", "-12dB")
	plan := &Plan{
		Output:     Output{Width: 320, Height: 180, FPS: 24, SampleRate: 48000, NormalizeLoudness: true},
		DurationMs: 8000,
		Segments: []Segment{
			{Kind: KindVideo, ClipID: "c1", SourceID: "quiet", StartMs: 0, DurationMs: 4000, HasAudio: true, Volume: 1},
			{Kind: KindVideo, ClipID: "c2", SourceID: "loud", StartMs: 4000, DurationMs: 4000, HasAudio: true, Volume: 1},
		},
	}
	renderer := &Renderer{Sources: fileSources{"quiet": clipQuiet, "loud": clipLoud}}
	output, cleanup, err := renderer.Render(context.Background(), plan, nil)
	if cleanup != nil {
		defer cleanup()
	}
	if err != nil {
		t.Fatalf("Renderer.Render: %v", err)
	}
	meanVolRe := regexp.MustCompile(`mean_volume:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*dB`)
	measure := func(startSec, durSec string) float64 {
		out, err := exec.Command("ffmpeg", "-v", "info", "-ss", startSec, "-t", durSec, "-i", output.Path, "-af", "volumedetect", "-f", "null", "-").CombinedOutput()
		if err != nil {
			t.Fatalf("volumedetect failed: %v\n%s", err, string(out))
		}
		m := meanVolRe.FindStringSubmatch(string(out))
		if len(m) < 2 {
			t.Fatalf("mean_volume missing in volumedetect output:\n%s", string(out))
		}
		v, err := strconv.ParseFloat(m[1], 64)
		if err != nil {
			t.Fatalf("parse mean_volume %q: %v", m[1], err)
		}
		return v
	}
	meanA := measure("0.5", "3.0")
	meanB := measure("4.5", "3.0")
	if diff := math.Abs(meanA - meanB); diff > 4.0 {
		t.Fatalf("expected multi-segment loudness jump <= 4.0 dB after per-clip leveling, got A=%.2f dB B=%.2f dB (diff=%.2f dB)", meanA, meanB, diff)
	}
}

func TestRendererOffloadsFilterComplexAndUsesRelativePaths(t *testing.T) {
	src := requireTinyAVSource(t)
	cases := []struct {
		name     string
		helpLine string
		wantFlag string
	}{
		{
			name:     "ffmpeg8_slash_flag",
			helpLine: "-filter_complex_script <filename>  deprecated, use -/filter_complex instead",
			wantFlag: "-/filter_complex",
		},
		{
			name:     "ffmpeg9_slash_flag",
			helpLine: "-filter_complex <graph_description>  create a complex filtergraph",
			wantFlag: "-/filter_complex",
		},
		{
			name:     "ffmpeg6_legacy_script_flag",
			helpLine: "-filter_complex_script <filename>  read complex filtergraph description from a file",
			wantFlag: "-filter_complex_script",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			plan := shortVideoPlan()
			captureArgs := filepath.Join(t.TempDir(), "captured-args.txt")
			captureFilter := filepath.Join(t.TempDir(), "captured-filter.txt")
			renderer := &Renderer{
				FFmpeg: writeFakeFFmpeg(t, fmt.Sprintf(`
for arg in "$@"; do
  if [ "$arg" = "-filters" ]; then
    printf ' ... null             V->V       Pass the source unchanged to the output.\n'
    exit 0
  fi
  if [ "$arg" = "-encoders" ]; then
    printf ' V..... libx264              libx264 H.264\n'
    exit 0
  fi
  if [ "$arg" = "-h" ]; then
    printf '%%s\n' %q
    exit 0
  fi
done
printf '%%s\n' "$@" > %q
if [ -f %q ]; then cp %q %q; fi
exit 1
`, tc.helpLine, captureArgs, renderFilterScriptName, renderFilterScriptName, captureFilter)),
				Sources: fileSources{"src": src},
			}
			_, cleanup, err := renderer.Render(context.Background(), plan, nil)
			if cleanup != nil {
				cleanup()
			}
			if err == nil {
				t.Fatal("expected fake ffmpeg failure")
			}
			rawArgs, err := os.ReadFile(captureArgs)
			if err != nil {
				t.Fatalf("read captured args: %v", err)
			}
			args := strings.Split(strings.TrimSpace(string(rawArgs)), "\n")
			hasScriptFlag := false
			for i, arg := range args {
				if arg == "-filter_complex" {
					t.Fatalf("Renderer must offload -filter_complex to script: %v", args)
				}
				if arg == tc.wantFlag && i+1 < len(args) && args[i+1] == renderFilterScriptName {
					hasScriptFlag = true
				}
				if arg == "-i" && i+1 < len(args) {
					in := args[i+1]
					if !strings.HasPrefix(in, "anullsrc=") && !strings.HasPrefix(in, "color=") && strings.ContainsAny(in, `/\`) {
						t.Fatalf("input path should be relative to workDir, got %q", in)
					}
				}
			}
			if !hasScriptFlag {
				t.Fatalf("args missing %s %s: %v", tc.wantFlag, renderFilterScriptName, args)
			}
			if last := args[len(args)-1]; last != renderOutputName {
				t.Fatalf("output target = %q, want relative %q", last, renderOutputName)
			}
			filterBody, err := os.ReadFile(captureFilter)
			if err != nil {
				t.Fatalf("filter script not written to workDir: %v", err)
			}
			if !strings.Contains(string(filterBody), "concat=n=1:v=1:a=1[vbase][abase]") {
				t.Fatalf("unexpected filter script content: %s", string(filterBody))
			}
		})
	}
}

func TestOffloadFilterComplexKeepsManySegmentsUnderWindowsCmdLineLimit(t *testing.T) {
	const segments = 60
	plan := Plan{
		DurationMs: segments * 5000,
		Output:     Output{Width: 1920, Height: 1080, FPS: 30, SampleRate: 48000, NormalizeLoudness: true},
	}
	relFiles := make(map[string]string, segments)
	for i := 0; i < segments; i++ {
		id := fmt.Sprintf("res_%03d", i)
		relFiles[id] = fmt.Sprintf("src-%d.mp4", i)
		plan.Segments = append(plan.Segments, Segment{
			Kind:       KindVideo,
			SourceID:   id,
			StartMs:    int64(i) * 5000,
			DurationMs: 5000,
			HasAudio:   true,
			Volume:     1.0,
		})
	}
	args := BuildFFmpegArgs(plan, relFiles, renderOutputName, EncodeOptions{
		ProtocolWhitelist: "file,pipe",
		ProgressPipe:      "pipe:1",
	})
	workDir := t.TempDir()
	offloaded, err := offloadFilterComplexToScript(args, workDir, renderFilterScriptName, "-/filter_complex")
	if err != nil {
		t.Fatalf("offloadFilterComplexToScript: %v", err)
	}
	cmdLen := len(`C:\Users\Administrator\AppData\Local\BeefTV\resources\ffmpeg\ffmpeg.exe`)
	for _, a := range offloaded {
		cmdLen += 1 + len(a)
	}
	// Windows CreateProcessW hard limit is 32,767 UTF-16 code units.
	if cmdLen >= 16000 {
		t.Fatalf("command line too long for Windows (%d chars)", cmdLen)
	}
	scriptBytes, err := os.ReadFile(filepath.Join(workDir, renderFilterScriptName))
	if err != nil || len(scriptBytes) < 10000 {
		t.Fatalf("expected full filter script written to disk, err=%v len=%d", err, len(scriptBytes))
	}
}

func shortVideoPlan() *Plan {
	return &Plan{
		Output:     Output{Width: 320, Height: 180, FPS: 30, SampleRate: 44100},
		DurationMs: 1000,
		Segments:   []Segment{{Kind: KindVideo, ClipID: "v", SourceID: "src", DurationMs: 1000, Volume: 1}},
	}
}

func writeFakeFFmpeg(t *testing.T, script string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "ffmpeg")
	body := "#!/bin/sh\n" + script + "\n"
	if err := os.WriteFile(path, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	return path
}

func requireTinyAVSource(t *testing.T) string {
	t.Helper()
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg required")
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("ffprobe required")
	}
	src := filepath.Join(t.TempDir(), "source.mp4")
	cmd := exec.Command("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=320x180:r=30:d=1", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:v", "libx264", "-c:a", "aac", src)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("source fixture: %v %s", err, out)
	}
	return src
}
