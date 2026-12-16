package mediatools

import (
	"context"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func TestNormalizeProofReelOptions(t *testing.T) {
	got, err := NormalizeProofReelOptions(ProofReelOptions{})
	if err != nil {
		t.Fatalf("default normalize failed: %v", err)
	}
	if got.TargetDurationSec != DefaultProofReelTargetSec || got.AspectRatio != "9:16" || got.LabelText != DefaultProofReelLabel {
		t.Fatalf("unexpected defaults: %+v", got)
	}
	if _, err := NormalizeProofReelOptions(ProofReelOptions{TargetDurationSec: 20}); err == nil {
		t.Fatal("expected error for duration below 30s")
	}
	if _, err := NormalizeProofReelOptions(ProofReelOptions{TargetDurationSec: 50}); err == nil {
		t.Fatal("expected error for duration above 45s")
	}
	if _, err := NormalizeProofReelOptions(ProofReelOptions{AspectRatio: "4:3"}); err == nil {
		t.Fatal("expected error for unsupported aspectRatio")
	}
}

func TestBuildProofReelWithMixedImageAndVideoProducesCompliant30To45sMP4(t *testing.T) {
	ffmpegBin, err := ResolveFFmpeg()
	if err != nil || !SupportsH264Encode(ffmpegBin) {
		t.Skip("local ffmpeg with H.264 encode unavailable")
	}

	tmpDir := t.TempDir()
	imgPath := filepath.Join(tmpDir, "char-card.png")
	img := image.NewRGBA(image.Rect(0, 0, 360, 640))
	for y := 0; y < 640; y++ {
		for x := 0; x < 360; x++ {
			img.Set(x, y, color.RGBA{R: 40, G: 90, B: 180, A: 255})
		}
	}
	f, err := os.Create(imgPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(f, img); err != nil {
		f.Close()
		t.Fatal(err)
	}
	f.Close()

	vidPath := filepath.Join(tmpDir, "shot.mp4")
	args := []string{
		"-f", "lavfi", "-i", "color=c=0x1e293b:s=360x640:r=30:d=3",
	}
	args = append(args, PreferredH264VideoArgs(ffmpegBin, "veryfast", "24", "2M", "4M")...)
	args = append(args, "-movflags", "+faststart", vidPath)
	if err := runFFmpeg(context.Background(), ffmpegBin, args...); err != nil {
		t.Fatalf("create synthetic shot video failed: %v", err)
	}

	outDir := filepath.Join(tmpDir, "out")
	derived, err := BuildProofReel(context.Background(), []ProofReelStage{
		{Kind: "image", Path: imgPath},
		{Kind: "video", Path: vidPath},
	}, outDir, ProofReelOptions{
		TargetDurationSec: 32,
		AspectRatio:       "9:16",
	})
	if err != nil {
		t.Fatalf("BuildProofReel failed: %v", err)
	}
	if derived.Width != 720 || derived.Height != 1280 {
		t.Fatalf("expected 720x1280, got %dx%d", derived.Width, derived.Height)
	}
	if derived.DurationMs < 30000 || derived.DurationMs > 34000 {
		t.Fatalf("expected duration near 32000ms (within 30-34s), got %dms", derived.DurationMs)
	}
	facts, err := ProbeLocal(context.Background(), derived.Path)
	if err != nil {
		t.Fatalf("probe output failed: %v", err)
	}
	if !facts.HasVideo || !facts.HasAudio {
		t.Fatalf("expected both video and stereo silent audio tracks, got video=%v audio=%v", facts.HasVideo, facts.HasAudio)
	}
}
