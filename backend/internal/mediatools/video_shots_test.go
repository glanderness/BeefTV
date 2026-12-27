package mediatools

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestMergeSceneCutsToShotsDebouncesFlashClustersAndCompacts(t *testing.T) {
	// Real flash-cluster timestamps from a 30s action viral clip:
	// 9.78-9.95s (4 frames), 14.99s, 16.99-17.07s (2 frames), 19.32s,
	// 20.98-21.07s (2 frames), 22.81-23.65s (8 frames).
	raw := []int64{
		9784, 9867, 9908, 9950,
		14988,
		16986, 17069,
		19317,
		20983, 21066,
		22814, 23147, 23231, 23314, 23397, 23480, 23564, 23647,
		29400, // trailing sliver < 1500ms must be dropped
	}
	shots, cuts := MergeSceneCutsToShots(raw, 30000, 1500, 12)
	wantCuts := []int64{9784, 14988, 16986, 19317, 20983, 22814}
	if !reflect.DeepEqual(cuts, wantCuts) {
		t.Fatalf("debounced cuts = %v, want %v", cuts, wantCuts)
	}
	if len(shots) != 7 {
		t.Fatalf("shot count = %d, want 7 (%+v)", len(shots), shots)
	}
	if shots[0].StartMs != 0 || shots[0].EndMs != 9784 || shots[6].EndMs != 30000 {
		t.Fatalf("unexpected boundary shots: first=%+v last=%+v", shots[0], shots[6])
	}
	for i, s := range shots {
		if s.ShotNumber != i+1 || s.DurationMs != s.EndMs-s.StartMs || s.KeyframeTimeMs < s.StartMs || s.KeyframeTimeMs >= s.EndMs {
			t.Fatalf("invalid shot %d: %+v", i, s)
		}
	}

	// Compacting to maxShots=4 must merge the shortest adjacent segments cleanly.
	compacted, compactCuts := MergeSceneCutsToShots(raw, 30000, 1500, 4)
	if len(compacted) != 4 || len(compactCuts) != 3 {
		t.Fatalf("expected 4 shots / 3 cuts, got %d / %d (%+v)", len(compacted), len(compactCuts), compacted)
	}
	if compacted[0].StartMs != 0 || compacted[len(compacted)-1].EndMs != 30000 {
		t.Fatalf("compacted shots lost total span: %+v", compacted)
	}

	// Zero cuts produces a single full-duration shot.
	single, noCuts := MergeSceneCutsToShots(nil, 10000, 1500, 12)
	if len(single) != 1 || len(noCuts) != 0 || single[0].DurationMs != 10000 {
		t.Fatalf("unexpected single-take result: shots=%+v cuts=%v", single, noCuts)
	}
}

func TestNormalizeVideoShotSplitOptionsValidation(t *testing.T) {
	defaults, err := NormalizeVideoShotSplitOptions(VideoShotSplitOptions{CreateVideoClips: true})
	if err != nil {
		t.Fatalf("defaults failed: %v", err)
	}
	if defaults.SceneThreshold != DefaultVideoShotThreshold || defaults.MinShotMs != DefaultVideoMinShotMs || defaults.MaxShots != DefaultVideoMaxShots {
		t.Fatalf("unexpected defaults: %+v", defaults)
	}
	for _, bad := range []VideoShotSplitOptions{
		{SceneThreshold: 0.04},
		{SceneThreshold: 0.95},
		{MinShotMs: 100},
		{MaxShots: 1},
		{MaxShots: 61},
		{CutsMs: []int64{0, 2000}},
		{CutsMs: []int64{1000, 2000, 3000}, MaxShots: 3},
	} {
		if _, err := NormalizeVideoShotSplitOptions(bad); err == nil {
			t.Fatalf("expected error for invalid options %+v", bad)
		}
	}

	// Fast-cut bounds (0.05 threshold, 300ms minShotMs, 60 maxShots) must be accepted.
	fastCut, err := NormalizeVideoShotSplitOptions(VideoShotSplitOptions{
		SceneThreshold: 0.05,
		MinShotMs:      300,
		MaxShots:       60,
	})
	if err != nil {
		t.Fatalf("fast-cut bounds failed: %v", err)
	}
	if fastCut.SceneThreshold != 0.05 || fastCut.MinShotMs != 300 || fastCut.MaxShots != 60 {
		t.Fatalf("unexpected fast-cut normalized options: %+v", fastCut)
	}

	// Explicit 14 cuts omitting maxShots must default to MaxVideoMaxShots(60) and keep all 15 shots.
	fourteenCuts := make([]int64, 14)
	for i := range fourteenCuts {
		fourteenCuts[i] = int64((i + 1) * 1500)
	}
	explicit14, err := NormalizeVideoShotSplitOptions(VideoShotSplitOptions{CutsMs: fourteenCuts})
	if err != nil {
		t.Fatalf("14 explicit cuts failed: %v", err)
	}
	if explicit14.MaxShots != MaxVideoMaxShots {
		t.Fatalf("expected MaxShots=%d for explicit cuts, got %d", MaxVideoMaxShots, explicit14.MaxShots)
	}
	shots15, cuts14, err := buildExplicitShots(explicit14.CutsMs, 30000, explicit14.MaxShots)
	if err != nil || len(shots15) != 15 || len(cuts14) != 14 {
		t.Fatalf("expected 15 shots / 14 cuts, got %d / %d (err=%v)", len(shots15), len(cuts14), err)
	}
	// Out-of-range explicit cuts must return an error rather than silently copying the whole video.
	if _, _, err := buildExplicitShots([]int64{50000, 60000}, 30000, MaxVideoMaxShots); err == nil {
		t.Fatal("expected error when all explicit cuts fall outside video duration")
	}
}

func TestSplitVideoShotsFFmpegAutoAndExplicit(t *testing.T) {
	ffmpegBin, err := ResolveFFmpeg()
	if err != nil {
		t.Skipf("ffmpeg unavailable: %v", err)
	}
	if !SupportsH264Encode(ffmpegBin) {
		t.Skip("h264 encoder unavailable")
	}

	dir := t.TempDir()
	srcPath := filepath.Join(dir, "three-scenes.mp4")
	// Build a 6-second 3-scene video (2s black, 2s white, 2s black) with 440Hz audio so luma scene cuts trigger cleanly.
	args := []string{
		"-f", "lavfi", "-i", "color=c=black:s=320x180:d=2:r=24",
		"-f", "lavfi", "-i", "color=c=white:s=320x180:d=2:r=24",
		"-f", "lavfi", "-i", "color=c=black:s=320x180:d=2:r=24",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=6",
		"-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
		"-map", "[v]", "-map", "3:a",
	}
	args = append(args, PreferredH264VideoArgs(ffmpegBin, "ultrafast", "28", "1000k", "1500k")...)
	args = append(args, "-c:a", "aac", "-shortest", srcPath)
	if err := runFFmpeg(context.Background(), ffmpegBin, args...); err != nil {
		t.Fatalf("build synthetic 3-scene video: %v", err)
	}

	autoDir := filepath.Join(dir, "auto-out")
	autoRes, err := SplitVideoShots(context.Background(), srcPath, autoDir, VideoShotSplitOptions{
		SceneThreshold:   0.30,
		MinShotMs:        1200,
		MaxShots:         8,
		CreateVideoClips: true,
		CreateKeyframes:  true,
	})
	if err != nil {
		t.Fatalf("SplitVideoShots auto: %v", err)
	}
	if autoRes.DetectionMode != "auto_scene" || len(autoRes.Shots) != 3 {
		t.Fatalf("expected 3 auto-detected scenes, got mode=%s count=%d cuts=%v", autoRes.DetectionMode, len(autoRes.Shots), autoRes.CutsMs)
	}
	for _, shot := range autoRes.Shots {
		if shot.Video == nil || shot.Keyframe == nil {
			t.Fatalf("missing video or keyframe on shot %+v", shot)
		}
		if _, err := os.Stat(shot.Video.Path); err != nil || shot.Video.Size <= 0 || shot.Video.DurationMs < 1500 {
			t.Fatalf("invalid derived video clip for shot %d: %+v (%v)", shot.ShotNumber, shot.Video, err)
		}
		if _, err := os.Stat(shot.Keyframe.Path); err != nil || shot.Keyframe.Width != 320 || shot.Keyframe.Height != 180 {
			t.Fatalf("invalid keyframe for shot %d: %+v (%v)", shot.ShotNumber, shot.Keyframe, err)
		}
	}

	explicitDir := filepath.Join(dir, "explicit-out")
	explicitRes, err := SplitVideoShots(context.Background(), srcPath, explicitDir, VideoShotSplitOptions{
		CutsMs:           []int64{3000},
		CreateVideoClips: false,
		CreateKeyframes:  true,
	})
	if err != nil {
		t.Fatalf("SplitVideoShots explicit: %v", err)
	}
	if explicitRes.DetectionMode != "explicit_cuts" || len(explicitRes.Shots) != 2 {
		t.Fatalf("expected 2 explicit shots, got %+v", explicitRes)
	}
	if explicitRes.Shots[0].Video != nil || explicitRes.Shots[0].Keyframe == nil {
		t.Fatalf("expected keyframe-only output, got %+v", explicitRes.Shots[0])
	}
}

func TestSelectSharpestKeyframePrefersCrispFrameAndGuardsFlashes(t *testing.T) {
	ffmpegBin, err := ResolveFFmpeg()
	if err != nil {
		t.Skipf("ffmpeg unavailable: %v", err)
	}
	if !SupportsH264Encode(ffmpegBin) {
		t.Skip("h264 encoder unavailable")
	}

	// Build a 3-second single-shot clip: first 1.0s solid flat gray (smoke wall),
	// middle 1.2s high-contrast checkerboard (sharp detail), last 0.8s solid flat gray.
	dir := t.TempDir()
	srcPath := filepath.Join(dir, "sharp-mid.mp4")
	args := []string{
		"-f", "lavfi", "-i", "color=c=#808080:s=320x180:d=1:r=24",
		"-f", "lavfi", "-i", "testsrc2=s=320x180:d=1.2:r=24",
		"-f", "lavfi", "-i", "color=c=#808080:s=320x180:d=0.8:r=24",
		"-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
		"-map", "[v]",
	}
	args = append(args, PreferredH264VideoArgs(ffmpegBin, "ultrafast", "24", "1500k", "2000k")...)
	args = append(args, srcPath)
	if err := runFFmpeg(context.Background(), ffmpegBin, args...); err != nil {
		t.Fatalf("build synthetic sharpness clip: %v", err)
	}
	// Verify SplitVideoShots persists the sharpness-selected KeyframeTimeMs on both the shot range and extracted keyframe.
	// Use explicit cut at 2500ms so shot 1 spans [0..2500]ms cleanly regardless of concat frame rounding.
	splitRes, err := SplitVideoShots(context.Background(), srcPath, filepath.Join(dir, "shots"), VideoShotSplitOptions{
		CutsMs:          []int64{2500},
		CreateKeyframes: true,
	})
	if err != nil {
		t.Fatalf("SplitVideoShots: %v", err)
	}
	if len(splitRes.Shots) != 2 || splitRes.Shots[0].Keyframe == nil {
		t.Fatalf("unexpected SplitVideoShots result: %+v", splitRes.Shots)
	}
	if splitRes.Shots[0].KeyframeTimeMs != splitRes.Shots[0].Keyframe.TimeMs {
		t.Fatalf("stale shot KeyframeTimeMs=%d vs extracted Keyframe.TimeMs=%d", splitRes.Shots[0].KeyframeTimeMs, splitRes.Shots[0].Keyframe.TimeMs)
	}
	if splitRes.Shots[0].KeyframeTimeMs < 1000 || splitRes.Shots[0].KeyframeTimeMs > 2200 {
		t.Fatalf("expected SplitVideoShots keyframe inside crisp middle [1000..2200]ms, got %dms", splitRes.Shots[0].KeyframeTimeMs)
	}

	// Flash guard drops transient white/black clusters (neighbor within 700ms) across
	// limited-range yuv420p (235/16) and full-range (250/3), keeps 10-bit yuv420p10le
	// mid-gray (505/1023) and planar RGB gbrp (mean[0] is G), and preserves standalone
	// solid black/white scenes (>700ms from neighbors).
	logText := "[Parsed_showinfo_2] pts_time:1.000 fmt:yuv420p mean:[235 128 128]\n" +
		"[Parsed_showinfo_2] pts_time:1.500 fmt:yuv420p mean:[250 250 250]\n" +
		"[Parsed_showinfo_2] pts_time:2.000 fmt:yuv420p mean:[110 105 98]\n" +
		"[Parsed_showinfo_2] pts_time:2.500 fmt:yuv420p10le mean:[505 514 514]\n" +
		"[Parsed_showinfo_2] pts_time:3.000 fmt:gbrp mean:[0 255 0]\n" +
		"[Parsed_showinfo_2] pts_time:3.500 fmt:yuv420p mean:[16 128 128]\n" +
		"[Parsed_showinfo_2] pts_time:4.000 fmt:yuv420p mean:[3 3 3]\n"
	guarded := ParseShowInfoSceneCuts(logText, 0, 5000, 0, true)
	if !reflect.DeepEqual(guarded, []int64{2000, 2500, 3000}) {
		t.Fatalf("flash-guarded cuts = %v, want [2000 2500 3000]", guarded)
	}
	unguarded := ParseShowInfoSceneCuts(logText, 0, 5000, 0, false)
	if !reflect.DeepEqual(unguarded, []int64{1000, 1500, 2000, 2500, 3000, 3500, 4000}) {
		t.Fatalf("unguarded cuts = %v, want all 7 timestamps", unguarded)
	}
	solidScenes := "[Parsed_showinfo_2] pts_time:2.000 fmt:yuv420p mean:[235 128 128]\n" +
		"[Parsed_showinfo_2] pts_time:4.000 fmt:yuv420p mean:[16 128 128]\n"
	if got := ParseShowInfoSceneCuts(solidScenes, 0, 6000, 0, true); !reflect.DeepEqual(got, []int64{2000, 4000}) {
		t.Fatalf("standalone solid black/white scene cuts must be kept: got %v, want [2000 4000]", got)
	}
}
