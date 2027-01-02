package mediatools

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func makeTestAudioWAV(t *testing.T, dir string, durationSec string) string {
	t.Helper()
	ffmpegBin, err := ResolveFFmpeg()
	if err != nil {
		t.Skipf("ffmpeg unavailable: %v", err)
	}
	outPath := filepath.Join(dir, "source.wav")
	if err := runFFmpeg(context.Background(), ffmpegBin, "-f", "lavfi", "-i", "sine=frequency=440:duration="+durationSec, "-c:a", "pcm_s16le", outPath); err != nil {
		t.Fatalf("failed to generate test wav: %v", err)
	}
	return outPath
}

func TestTrimAudioSegmentsNativeFFmpeg(t *testing.T) {
	dir := t.TempDir()
	src := makeTestAudioWAV(t, dir, "4")
	outDir := filepath.Join(dir, "out")

	segments, sourceDur, err := TrimAudioSegments(context.Background(), src, outDir, []VideoTrimRange{
		{StartMs: 0, EndMs: 1500},
		{StartMs: 1500, EndMs: 4000},
	})
	if err != nil {
		t.Fatalf("TrimAudioSegments failed: %v", err)
	}
	if sourceDur < 3800 {
		t.Fatalf("expected ~4000ms source duration, got %d", sourceDur)
	}
	if len(segments) != 2 {
		t.Fatalf("expected 2 segments, got %d", len(segments))
	}
	if segments[0].DurationMs < 1300 || segments[0].DurationMs > 1700 {
		t.Fatalf("unexpected seg 0 duration: %d", segments[0].DurationMs)
	}
	if segments[1].DurationMs < 2300 || segments[1].DurationMs > 2700 {
		t.Fatalf("unexpected seg 1 duration: %d", segments[1].DurationMs)
	}
	if segments[0].Size <= 0 || segments[1].Size <= 0 {
		t.Fatalf("expected non-empty segment files")
	}

	if _, _, err := TrimAudioSegments(context.Background(), src, outDir, []VideoTrimRange{{StartMs: 1000, EndMs: 1000}}); err == nil {
		t.Fatalf("expected invalid range error")
	}
	if _, _, err := TrimAudioSegments(context.Background(), src, outDir, []VideoTrimRange{{StartMs: 5000, EndMs: 6000}}); err == nil {
		t.Fatalf("expected out-of-range error")
	}
}

func TestTrimAudioSegmentsRejectsSilentVideoWithoutAudio(t *testing.T) {
	dir := t.TempDir()
	ffmpegBin, err := ResolveFFmpeg()
	if err != nil {
		t.Skipf("ffmpeg unavailable: %v", err)
	}
	silentVideo := filepath.Join(dir, "silent.mp4")
	if err := runFFmpeg(context.Background(), ffmpegBin, "-f", "lavfi", "-i", "color=c=black:s=64x64:d=1", "-an", silentVideo); err != nil {
		t.Fatalf("failed to generate silent video: %v", err)
	}
	_, _, err = TrimAudioSegments(context.Background(), silentVideo, filepath.Join(dir, "out"), []VideoTrimRange{{StartMs: 0, EndMs: 500}})
	if !errors.Is(err, ErrNoAudioTrack) {
		t.Fatalf("expected ErrNoAudioTrack, got %v", err)
	}
}
