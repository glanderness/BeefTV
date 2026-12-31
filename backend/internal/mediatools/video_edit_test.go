package mediatools

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
)

func createTestVideo(t *testing.T, dir, name string, width, height int, durationSec string, withAudio bool, extraOutputArgs ...string) string {
	t.Helper()
	ffmpegBin, err := ResolveFFmpeg()
	if err != nil {
		t.Skipf("native ffmpeg unavailable: %v", err)
	}
	outPath := filepath.Join(dir, name)
	args := []string{
		"-nostdin", "-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "testsrc2=size=" + itoa(width) + "x" + itoa(height) + ":rate=24:duration=" + durationSec,
	}
	if withAudio {
		args = append(args, "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration="+durationSec)
	}
	if width%2 != 0 || height%2 != 0 {
		// Encode odd-dimension test fixtures with mpeg4 (supports odd frames in MP4)
		// so TrimVideoSegments can exercise odd-dimension input scaling into H.264.
		args = append(args, "-c:v", "mpeg4", "-pix_fmt", "yuv420p")
	} else {
		args = append(args, PreferredH264VideoArgs(ffmpegBin, "ultrafast", "28", "2M", "4M")...)
	}
	if withAudio {
		args = append(args, "-c:a", "aac", "-shortest")
	} else {
		args = append(args, "-an")
	}
	args = append(args, extraOutputArgs...)
	args = append(args, outPath)
	if out, err := exec.Command(ffmpegBin, args...).CombinedOutput(); err != nil {
		t.Fatalf("createTestVideo(%s) failed: %v\n%s", name, err, string(out))
	}
	return outPath
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	var digits [20]byte
	i := len(digits)
	for v > 0 {
		i--
		digits[i] = byte('0' + v%10)
		v /= 10
	}
	return string(digits[i:])
}

func TestCropVideoNativeFFmpeg(t *testing.T) {
	if _, err := ResolveFFmpeg(); err != nil {
		t.Skip("native ffmpeg unavailable")
	}
	dir := t.TempDir()
	src := createTestVideo(t, dir, "src.mp4", 320, 240, "1.5", true)

	outDir := filepath.Join(dir, "crop-out")
	derived, err := CropVideo(context.Background(), src, outDir, VideoCropRect{X: 40, Y: 20, Width: 161, Height: 121})
	if err != nil {
		t.Fatalf("CropVideo failed: %v", err)
	}
	// Odd dimensions must clamp cleanly to even H.264-compatible dimensions.
	if derived.Width != 160 || derived.Height != 120 {
		t.Fatalf("got dimensions %dx%d, want 160x120", derived.Width, derived.Height)
	}
	facts, err := ProbeLocal(context.Background(), derived.Path)
	if err != nil {
		t.Fatalf("ProbeLocal cropped output failed: %v", err)
	}
	if !facts.HasVideo || !facts.HasAudio {
		t.Fatalf("expected video+audio in cropped output, got hasVideo=%v hasAudio=%v", facts.HasVideo, facts.HasAudio)
	}
}

func createRotatedTestVideo(t *testing.T, dir, name string, codedWidth, codedHeight int, durationSec string, rotationDeg string) string {
	t.Helper()
	ffmpegBin, err := ResolveFFmpeg()
	if err != nil {
		t.Skipf("native ffmpeg unavailable: %v", err)
	}
	base := createTestVideo(t, dir, "base-"+name, codedWidth, codedHeight, durationSec, false)
	outPath := filepath.Join(dir, name)
	if out, err := exec.Command(ffmpegBin,
		"-nostdin", "-hide_banner", "-loglevel", "error", "-y",
		"-display_rotation:v:0", rotationDeg,
		"-i", base,
		"-c", "copy",
		outPath,
	).CombinedOutput(); err != nil {
		t.Fatalf("createRotatedTestVideo(%s) failed: %v\n%s", name, err, string(out))
	}
	return outPath
}

func TestCropVideoRotatedDisplayDimensions(t *testing.T) {
	if _, err := ResolveFFmpeg(); err != nil {
		t.Skip("native ffmpeg unavailable")
	}
	dir := t.TempDir()
	// Coded 320x180 with 90-degree display matrix rotation -> display dimensions 180x320.
	rotated := createRotatedTestVideo(t, dir, "portrait-rot90.mp4", 320, 180, "1.0", "90")
	facts, err := ProbeLocal(context.Background(), rotated)
	if err != nil {
		t.Fatalf("ProbeLocal rotated failed: %v", err)
	}
	dispW, dispH := displayDimensions(facts)
	if dispW != 180 || dispH != 320 {
		t.Fatalf("expected rotated display dimensions 180x320, got %dx%d (rotation=%d)", dispW, dispH, facts.Rotation)
	}

	// Crop the lower half of the 180x320 vertical display (y=200 > coded height 180).
	derived, err := CropVideo(context.Background(), rotated, filepath.Join(dir, "crop-rot"), VideoCropRect{X: 10, Y: 200, Width: 120, Height: 100})
	if err != nil {
		t.Fatalf("CropVideo on rotated vertical video failed: %v", err)
	}
	if derived.Width != 120 || derived.Height != 100 {
		t.Fatalf("got rotated crop dimensions %dx%d, want 120x100", derived.Width, derived.Height)
	}
}

func TestTrimVideoSegmentsNativeFFmpeg(t *testing.T) {
	if _, err := ResolveFFmpeg(); err != nil {
		t.Skip("native ffmpeg unavailable")
	}
	dir := t.TempDir()
	src := createTestVideo(t, dir, "src.mp4", 320, 180, "3.0", true)

	outDir := filepath.Join(dir, "trim-out")
	outputs, sourceDur, err := TrimVideoSegments(context.Background(), src, outDir, []VideoTrimRange{
		{StartMs: 250, EndMs: 1250},
		{StartMs: 1500, EndMs: 2600},
	})
	if err != nil {
		t.Fatalf("TrimVideoSegments failed: %v", err)
	}
	if sourceDur < 2500 {
		t.Fatalf("unexpected sourceDurationMs=%d", sourceDur)
	}
	if len(outputs) != 2 {
		t.Fatalf("got %d outputs, want 2", len(outputs))
	}
	for i, item := range outputs {
		if item.Width != 320 || item.Height != 180 {
			t.Fatalf("segment %d dimensions=%dx%d, want 320x180", i, item.Width, item.Height)
		}
		if item.DurationMs < 700 || item.DurationMs > 1600 {
			t.Fatalf("segment %d durationMs=%d out of expected bounds", i, item.DurationMs)
		}
	}

	if _, _, err := TrimVideoSegments(context.Background(), src, outDir, []VideoTrimRange{{StartMs: 1000, EndMs: 1000}}); err == nil {
		t.Fatalf("expected invalid zero-length range to fail")
	}
}

func TestTrimVideoSegmentsOddDimensions(t *testing.T) {
	if _, err := ResolveFFmpeg(); err != nil {
		t.Skip("native ffmpeg unavailable")
	}
	dir := t.TempDir()
	oddSrc := createTestVideo(t, dir, "odd.mp4", 321, 181, "1.5", false)

	outputs, _, err := TrimVideoSegments(context.Background(), oddSrc, filepath.Join(dir, "trim-odd"), []VideoTrimRange{
		{StartMs: 0, EndMs: 1000},
	})
	if err != nil {
		t.Fatalf("TrimVideoSegments on odd dimensions failed: %v", err)
	}
	if len(outputs) != 1 || outputs[0].Width != 320 || outputs[0].Height != 180 {
		t.Fatalf("unexpected odd-dimension trim output: %+v", outputs)
	}
}

func TestMergeVideosNormalizedAndRotated(t *testing.T) {
	if _, err := ResolveFFmpeg(); err != nil {
		t.Skip("native ffmpeg unavailable")
	}
	dir := t.TempDir()
	clipA := createTestVideo(t, dir, "a.mp4", 320, 180, "1.0", true)
	clipB := createTestVideo(t, dir, "b.mp4", 320, 180, "1.0", true)
	clipSilentDiffSize := createTestVideo(t, dir, "c.mp4", 180, 320, "1.0", false)

	// 1) Same-size clips merge cleanly through normalized filter_complex.
	sameOut, err := MergeVideos(context.Background(), []string{clipA, clipB}, filepath.Join(dir, "merge-same"))
	if err != nil {
		t.Fatalf("MergeVideos (identical) failed: %v", err)
	}
	if sameOut.Width != 320 || sameOut.Height != 180 {
		t.Fatalf("merged identical dimensions=%dx%d, want 320x180", sameOut.Width, sameOut.Height)
	}
	if sameOut.DurationMs < 1700 || sameOut.DurationMs > 2600 {
		t.Fatalf("merged identical durationMs=%d out of expected bounds", sameOut.DurationMs)
	}

	// 2) Mixed resolution + mixed audio/silent normalizes audio and canvas cleanly.
	mixedOut, err := MergeVideos(context.Background(), []string{clipA, clipSilentDiffSize}, filepath.Join(dir, "merge-mixed"))
	if err != nil {
		t.Fatalf("MergeVideos (mixed) failed: %v", err)
	}
	if mixedOut.Width != 320 || mixedOut.Height != 180 {
		t.Fatalf("merged mixed dimensions=%dx%d, want 320x180", mixedOut.Width, mixedOut.Height)
	}
	facts, err := ProbeLocal(context.Background(), mixedOut.Path)
	if err != nil {
		t.Fatalf("ProbeLocal merged mixed failed: %v", err)
	}
	if !facts.HasVideo || !facts.HasAudio {
		t.Fatalf("expected video+audio in merged mixed output, got hasVideo=%v hasAudio=%v", facts.HasVideo, facts.HasAudio)
	}
	if mixedOut.DurationMs < 1700 || mixedOut.DurationMs > 2600 {
		t.Fatalf("merged mixed durationMs=%d out of expected bounds", mixedOut.DurationMs)
	}

	// 3) Rotated vertical first clip preserves portrait display dimensions (180x320).
	rotated := createRotatedTestVideo(t, dir, "rot90.mp4", 320, 180, "1.0", "90")
	rotMerged, err := MergeVideos(context.Background(), []string{rotated, clipSilentDiffSize}, filepath.Join(dir, "merge-rot"))
	if err != nil {
		t.Fatalf("MergeVideos (rotated) failed: %v", err)
	}
	if rotMerged.Width != 180 || rotMerged.Height != 320 {
		t.Fatalf("merged rotated dimensions=%dx%d, want 180x320", rotMerged.Width, rotMerged.Height)
	}
}

func TestDerivedMP4StripsLongChapterDataTrack(t *testing.T) {
	ffmpegBin, err := ResolveFFmpeg()
	if err != nil {
		t.Skip("native ffmpeg unavailable")
	}
	ffprobeBin, err := exec.LookPath("ffprobe")
	if err != nil {
		t.Skip("ffprobe unavailable")
	}
	dir := t.TempDir()
	base := createTestVideo(t, dir, "base.mp4", 320, 180, "2.0", true)
	metaPath := filepath.Join(dir, "chapters.txt")
	meta := ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=600000\ntitle=FullMovie\n"
	if err := os.WriteFile(metaPath, []byte(meta), 0o600); err != nil {
		t.Fatal(err)
	}
	src := filepath.Join(dir, "with-chapters.mp4")
	if out, err := exec.Command(ffmpegBin,
		"-nostdin", "-hide_banner", "-loglevel", "error", "-y",
		"-i", base,
		"-i", metaPath,
		"-map_metadata", "1",
		"-c", "copy",
		src,
	).CombinedOutput(); err != nil {
		t.Fatalf("create chaptered fixture: %v\n%s", err, string(out))
	}

	probe := func(path string) (chapters int, streams []struct {
		CodecType string `json:"codec_type"`
		Duration  string `json:"duration"`
	}) {
		t.Helper()
		out, err := exec.Command(ffprobeBin, "-v", "error", "-show_streams", "-show_chapters", "-of", "json", path).Output()
		if err != nil {
			t.Fatalf("ffprobe %s: %v", path, err)
		}
		var payload struct {
			Chapters []json.RawMessage `json:"chapters"`
			Streams  []struct {
				CodecType string `json:"codec_type"`
				Duration  string `json:"duration"`
			} `json:"streams"`
		}
		if err := json.Unmarshal(out, &payload); err != nil {
			t.Fatalf("decode ffprobe %s: %v", path, err)
		}
		return len(payload.Chapters), payload.Streams
	}

	srcChapters, _ := probe(src)
	if srcChapters == 0 {
		t.Skip("ffmpeg build did not mux chapter stream into test fixture")
	}

	assertClean := func(label, path string) {
		t.Helper()
		chapters, streams := probe(path)
		if chapters != 0 {
			t.Errorf("%s (%s): expected 0 chapters, got %d", label, path, chapters)
		}
		for _, st := range streams {
			if st.CodecType == "data" || st.CodecType == "subtitle" {
				t.Errorf("%s (%s): unexpected %s stream (duration=%s)", label, path, st.CodecType, st.Duration)
			}
			if st.Duration != "" && st.Duration != "N/A" {
				dur, err := strconv.ParseFloat(st.Duration, 64)
				if err == nil && dur > 3.0 {
					t.Errorf("%s (%s): stream %s duration=%.2fs exceeds 3.0s", label, path, st.CodecType, dur)
				}
			}
		}
	}

	sep, err := SeparateVideoAudio(context.Background(), src, filepath.Join(dir, "sep"))
	if err != nil {
		t.Fatalf("SeparateVideoAudio: %v", err)
	}
	assertClean("SeparateVideoAudio.MutedVideo", sep.MutedVideo.Path)

	trimmed, _, err := TrimVideoSegments(context.Background(), src, filepath.Join(dir, "trim"), []VideoTrimRange{{StartMs: 0, EndMs: 1500}})
	if err != nil || len(trimmed) != 1 {
		t.Fatalf("TrimVideoSegments: err=%v len=%d", err, len(trimmed))
	}
	assertClean("TrimVideoSegments[0]", trimmed[0].Path)

	split, err := SplitVideoShots(context.Background(), src, filepath.Join(dir, "split"), VideoShotSplitOptions{
		CutsMs:           []int64{1000},
		CreateVideoClips: true,
	})
	if err != nil || len(split.Shots) == 0 {
		t.Fatalf("SplitVideoShots: err=%v", err)
	}
	for i, sh := range split.Shots {
		if sh.Video == nil {
			t.Fatalf("shot %d missing video clip", i+1)
		}
		assertClean("SplitVideoShots", sh.Video.Path)
	}
}
