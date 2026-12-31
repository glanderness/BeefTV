package editing

import (
	"context"
	"errors"
	"image"
	"image/color"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestCompileOverlayTrackAndLayoutValidation(t *testing.T) {
	project := Project{
		Version:    ProjectVersion,
		DurationMs: 4000,
		Tracks: []Track{
			{ID: "v1", Kind: KindVideo},
			{ID: "ov1", Kind: KindOverlay},
		},
		Clips: []Clip{
			{ID: "main-1", Kind: KindVideo, NodeID: "src-main", TrackID: "v1", StartMs: 0, DurationMs: 4000, Volume: 1},
			{
				ID: "pip-1", Kind: KindVideo, NodeID: "src-pip", TrackID: "ov1", StartMs: 500, DurationMs: 3000,
				Overlay: &OverlayLayout{X: 0.04, Y: 0.66, Width: 0.22, Height: 0.28, Shape: OverlayShapeCircle, Opacity: 0.95, BorderWidth: 4, BorderColor: "#FFFFFF"},
			},
			{
				ID: "card-1", Kind: KindImage, NodeID: "src-card", TrackID: "ov1", StartMs: 1000, DurationMs: 2000,
				Overlay: &OverlayLayout{X: 0.56, Y: 0.14, Width: 0.38, Height: 0.42, Shape: OverlayShapeRounded, Opacity: 0.9},
			},
		},
	}
	sources := []SourceMeta{
		{ID: "src-main", Kind: KindVideo, DurationMs: 5000},
		{ID: "src-pip", Kind: KindVideo, DurationMs: 5000},
		{ID: "src-card", Kind: KindImage},
	}

	plan, err := Compile(project, sources, Options{Width: 640, Height: 360, FPS: 30})
	if err != nil {
		t.Fatalf("Compile overlay project failed: %v", err)
	}
	if len(plan.Segments) != 1 {
		t.Fatalf("expected 1 main segment, got %d", len(plan.Segments))
	}
	if len(plan.Overlays) != 2 {
		t.Fatalf("expected 2 overlays, got %d", len(plan.Overlays))
	}
	if plan.Overlays[0].ClipID != "pip-1" || plan.Overlays[0].Layout.Shape != OverlayShapeCircle {
		t.Fatalf("unexpected first overlay: %+v", plan.Overlays[0])
	}
	if plan.Overlays[1].ClipID != "card-1" || plan.Overlays[1].Layout.Shape != OverlayShapeRounded {
		t.Fatalf("unexpected second overlay: %+v", plan.Overlays[1])
	}
	ids := plan.VisualSourceIDs()
	if len(ids) != 3 {
		t.Fatalf("expected 3 visual source IDs including overlays, got %v", ids)
	}

	// Reject out-of-bounds overlay layout.
	bad := project
	bad.Clips = []Clip{
		project.Clips[0],
		{ID: "bad-ov", Kind: KindImage, NodeID: "src-card", TrackID: "ov1", StartMs: 0, DurationMs: 1000, Overlay: &OverlayLayout{X: 0.9, Y: 0.1, Width: 0.3, Height: 0.3}},
	}
	if _, err := Compile(bad, sources, Options{Width: 640, Height: 360, FPS: 30}); !errors.Is(err, ErrInvalidOverlay) {
		t.Fatalf("expected ErrInvalidOverlay for out-of-bounds overlay, got %v", err)
	}
}

func TestNativeFFmpegRenderWithCirclePiPAndTransparentCardOverlay(t *testing.T) {
	ffmpegBin, err := ResolveFFmpegBinary()
	if err != nil {
		t.Skipf("ffmpeg unavailable: %v", err)
	}
	tmp := t.TempDir()

	// 1. Blue main background video (2s @ 640x360)
	mainVid := filepath.Join(tmp, "main.mp4")
	if out, err := exec.Command(ffmpegBin, "-y", "-f", "lavfi", "-i", "color=c=0x0A1B3D:s=640x360:r=24:d=2",
		"-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "2",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", mainVid).CombinedOutput(); err != nil {
		t.Fatalf("gen main video: %v\n%s", err, string(out))
	}

	// 2. Warm orange PiP speaker video (2s @ 320x180)
	pipVid := filepath.Join(tmp, "pip.mp4")
	if out, err := exec.Command(ffmpegBin, "-y", "-f", "lavfi", "-i", "color=c=0xF59E0B:s=320x180:r=24:d=2",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", pipVid).CombinedOutput(); err != nil {
		t.Fatalf("gen pip video: %v\n%s", err, string(out))
	}

	// 3. Semi-transparent green card PNG with transparent corners
	cardPng := filepath.Join(tmp, "card.png")
	img := image.NewNRGBA(image.Rect(0, 0, 200, 120))
	for y := 0; y < 120; y++ {
		for x := 0; x < 200; x++ {
			if x >= 20 && x < 180 && y >= 20 && y < 100 {
				img.SetNRGBA(x, y, color.NRGBA{R: 34, G: 197, B: 94, A: 255})
			} else {
				img.SetNRGBA(x, y, color.NRGBA{R: 0, G: 0, B: 0, A: 0})
			}
		}
	}
	f, err := os.Create(cardPng)
	if err != nil {
		t.Fatalf("create card png: %v", err)
	}
	if err := png.Encode(f, img); err != nil {
		t.Fatalf("encode card png: %v", err)
	}
	_ = f.Close()

	burn := false
	project := Project{
		Version:    ProjectVersion,
		DurationMs: 2000,
		Tracks: []Track{
			{ID: "v1", Kind: KindVideo},
			{ID: "ov1", Kind: KindOverlay},
		},
		Clips: []Clip{
			{ID: "main", Kind: KindVideo, NodeID: "main", TrackID: "v1", StartMs: 0, DurationMs: 2000, Volume: 1},
			{
				ID: "pip", Kind: KindVideo, NodeID: "pip", TrackID: "ov1", StartMs: 0, DurationMs: 2000,
				FadeInMs: 120, FadeOutMs: 120,
				Overlay: &OverlayLayout{X: 0.05, Y: 0.55, Width: 0.25, Height: 0.40, Shape: OverlayShapeCircle, Opacity: 1.0, BorderWidth: 3, BorderColor: "#FFFFFF"},
			},
			{
				ID: "card", Kind: KindImage, NodeID: "card", TrackID: "ov1", StartMs: 200, DurationMs: 1600,
				Overlay: &OverlayLayout{X: 0.55, Y: 0.15, Width: 0.35, Height: 0.40, Shape: OverlayShapeRounded, Opacity: 1.0},
			},
		},
	}
	sources := []SourceMeta{
		{ID: "main", Kind: KindVideo, DurationMs: 2000},
		{ID: "pip", Kind: KindVideo, DurationMs: 2000},
		{ID: "card", Kind: KindImage},
	}
	plan, err := Compile(project, sources, Options{Width: 640, Height: 360, FPS: 24, BurnSubtitles: &burn})
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}
	outPath := filepath.Join(tmp, "rendered.mp4")
	files := map[string]string{"main": mainVid, "pip": pipVid, "card": cardPng}
	args := BuildFFmpegArgs(*plan, files, outPath, EncodeOptions{DisableLoudnorm: true})
	if len(args) == 0 {
		t.Fatalf("BuildFFmpegArgs returned empty args")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if out, err := exec.CommandContext(ctx, ffmpegBin, args...).CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg render with overlays failed: %v\n%s", err, string(out))
	}

	// Extract frame at 1.0s and verify:
	// - center of circle PiP is warm orange
	// - corner of circle PiP bounding box is still deep blue (transparent circular mask!)
	// - center of PNG card is bright green
	// - transparent border of PNG card is still deep blue (alpha preserved!)
	framePng := filepath.Join(tmp, "frame.png")
	if out, err := exec.Command(ffmpegBin, "-y", "-ss", "1.0", "-i", outPath, "-frames:v", "1", framePng).CombinedOutput(); err != nil {
		t.Fatalf("extract frame: %v\n%s", err, string(out))
	}
	rf, err := os.Open(framePng)
	if err != nil {
		t.Fatalf("open frame: %v", err)
	}
	defer rf.Close()
	decoded, err := png.Decode(rf)
	if err != nil {
		t.Fatalf("decode frame: %v", err)
	}
	ox, oy, ow, oh := OverlayPixelBox(plan.Overlays[0].Layout, 640, 360)
	// Circle center -> orange (R high, B low)
	cr, cg, cb, _ := decoded.At(ox+ow/2, oy+oh/2).RGBA()
	if cr>>8 < 180 || cb>>8 > 80 {
		t.Fatalf("expected orange at circle PiP center (%d,%d), got RGB(%d,%d,%d)", ox+ow/2, oy+oh/2, cr>>8, cg>>8, cb>>8)
	}
	// Circle bounding box top-left corner -> deep blue background (B > R)
	br, bg, bb, _ := decoded.At(ox+2, oy+2).RGBA()
	if bb>>8 <= br>>8 {
		t.Fatalf("expected blue background outside circle corner (%d,%d), got RGB(%d,%d,%d)", ox+2, oy+2, br>>8, bg>>8, bb>>8)
	}
	// Green PNG card center -> green (G high)
	cx, cy, cw, ch := OverlayPixelBox(plan.Overlays[1].Layout, 640, 360)
	gr, gg, gb, _ := decoded.At(cx+cw/2, cy+ch/2).RGBA()
	if gg>>8 < 150 || gr>>8 > 100 {
		t.Fatalf("expected green at card center (%d,%d), got RGB(%d,%d,%d)", cx+cw/2, cy+ch/2, gr>>8, gg>>8, gb>>8)
	}
	// Transparent PNG border -> still blue background!
	tr, tg, tb, _ := decoded.At(cx+4, cy+4).RGBA()
	if tb>>8 <= tr>>8 {
		t.Fatalf("expected blue through transparent PNG corner (%d,%d), got RGB(%d,%d,%d)", cx+4, cy+4, tr>>8, tg>>8, tb>>8)
	}
}
