package handler

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/mediatools"
)

func TestBuildDirectorWebMToMP4ArgsEnforcesConstant24FPS(t *testing.T) {
	args := buildDirectorWebMToMP4Args("ffmpeg", "/tmp/in.webm", "/tmp/out.mp4", 45)
	if !slices.Contains(args, "-an") {
		t.Fatalf("expected -an in ffmpeg args, got %v", args)
	}
	if !slices.Contains(args, "+faststart") {
		t.Fatalf("expected +faststart in ffmpeg args, got %v", args)
	}
	tIdx := slices.Index(args, "-t")
	if tIdx < 0 || tIdx+1 >= len(args) || args[tIdx+1] != "45.00" {
		t.Fatalf("expected -t 45.00 cap in ffmpeg args, got %v", args)
	}
	capped := buildDirectorWebMToMP4Args("ffmpeg", "/tmp/in.webm", "/tmp/out.mp4", 99)
	cIdx := slices.Index(capped, "-t")
	if cIdx < 0 || cIdx+1 >= len(capped) || capped[cIdx+1] != "45.00" {
		t.Fatalf("expected over-limit duration to clamp to 45.00, got %v", capped)
	}
	vfIdx := slices.Index(args, "-vf")
	if vfIdx < 0 || vfIdx+1 >= len(args) {
		t.Fatalf("expected -vf filter in ffmpeg args, got %v", args)
	}
	vf := args[vfIdx+1]
	if !strings.Contains(vf, "fps=24") {
		t.Fatalf("expected constant fps=24 filter matching 24fps contract, got %q", vf)
	}
}

func TestBuildDirectorFramesToMP4ArgsEnforcesFramerateAndCap(t *testing.T) {
	args := buildDirectorFramesToMP4Args("ffmpeg", "/tmp/frame_%05d.jpg", "/tmp/out.mp4", 12, 15)
	frIdx := slices.Index(args, "-framerate")
	if frIdx < 0 || frIdx+1 >= len(args) || args[frIdx+1] != "12.0000" {
		t.Fatalf("expected -framerate 12.0000 in args, got %v", args)
	}
	tIdx := slices.Index(args, "-t")
	if tIdx < 0 || tIdx+1 >= len(args) || args[tIdx+1] != "15.00" {
		t.Fatalf("expected -t 15.00 in args, got %v", args)
	}
	vfIdx := slices.Index(args, "-vf")
	if vfIdx < 0 || vfIdx+1 >= len(args) || !strings.Contains(args[vfIdx+1], "fps=24") {
		t.Fatalf("expected fps=24 filter in args, got %v", args)
	}
	clamped := buildDirectorFramesToMP4Args("ffmpeg", "/tmp/frame_%05d.jpg", "/tmp/out.mp4", 0, 90)
	if clamped[slices.Index(clamped, "-framerate")+1] != "12.0000" {
		t.Fatalf("expected invalid fps to default to 12.0000, got %v", clamped)
	}
	if clamped[slices.Index(clamped, "-t")+1] != "45.00" {
		t.Fatalf("expected over-limit duration to clamp to 45.00, got %v", clamped)
	}
	nanArgs := buildDirectorFramesToMP4Args("ffmpeg", "/tmp/frame_%05d.jpg", "/tmp/out.mp4", math.NaN(), math.NaN())
	if nanArgs[slices.Index(nanArgs, "-framerate")+1] != "12.0000" {
		t.Fatalf("expected NaN fps to default to 12.0000, got %v", nanArgs)
	}
	if slices.Contains(nanArgs, "-t") {
		t.Fatalf("expected NaN duration to omit -t, got %v", nanArgs)
	}
	if _, _, err := validateDirectorFrameBytes([]byte("not an image at all")); err == nil {
		t.Fatalf("expected invalid bytes to be rejected")
	}
}

func TestEncodeDirectorFramesToMP4ProducesExactDuration(t *testing.T) {
	if _, err := mediatools.ResolveFFmpeg(); err != nil {
		t.Skipf("ffmpeg not available: %v", err)
	}
	const (
		durSec = 3.0
		srcFPS = 10.0
		count  = 30
	)
	frames := make([][]byte, 0, count)
	for i := 0; i < count; i++ {
		img := image.NewRGBA(image.Rect(0, 0, 160, 90))
		c := color.RGBA{R: uint8((i * 8) % 255), G: 64, B: 128, A: 255}
		for y := 0; y < 90; y++ {
			for x := 0; x < 160; x++ {
				img.SetRGBA(x, y, c)
			}
		}
		var buf bytes.Buffer
		if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 75}); err != nil {
			t.Fatalf("encode jpeg frame %d: %v", i, err)
		}
		frames = append(frames, buf.Bytes())
	}

	frameDir := t.TempDir()
	for i, frame := range frames {
		if _, _, validErr := validateDirectorFrameBytes(frame); validErr != nil {
			t.Fatalf("validateDirectorFrameBytes frame %d: %v", i, validErr)
		}
		framePath := filepath.Join(frameDir, fmt.Sprintf("frame_%05d.jpg", i+1))
		if writeErr := os.WriteFile(framePath, frame, 0o600); writeErr != nil {
			t.Fatalf("write frame %d: %v", i, writeErr)
		}
	}
	mp4Bytes, err := encodeDirectorFrameDirToMP4(context.Background(), frameDir, "jpg", srcFPS, durSec)
	if err != nil {
		t.Fatalf("encodeDirectorFrameDirToMP4 failed: %v", err)
	}
	if len(mp4Bytes) < 1024 || !bytes.Contains(mp4Bytes[:64], []byte("ftyp")) {
		t.Fatalf("expected valid MP4 output with ftyp box, got %d bytes", len(mp4Bytes))
	}

	if ffprobeBin, probeErr := exec.LookPath("ffprobe"); probeErr == nil {
		tmpFile := filepath.Join(t.TempDir(), "encoded.mp4")
		if err := os.WriteFile(tmpFile, mp4Bytes, 0o600); err != nil {
			t.Fatalf("write mp4: %v", err)
		}
		out, err := exec.Command(ffprobeBin, "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", tmpFile).Output()
		if err != nil {
			t.Fatalf("ffprobe failed: %v", err)
		}
		actualDur, parseErr := strconv.ParseFloat(strings.TrimSpace(string(out)), 64)
		if parseErr != nil {
			t.Fatalf("parse ffprobe duration %q: %v", string(out), parseErr)
		}
		if actualDur < 2.8 || actualDur > 3.2 {
			t.Fatalf("expected deterministic duration ~3.0s, got %.3fs", actualDur)
		}
	}
}
