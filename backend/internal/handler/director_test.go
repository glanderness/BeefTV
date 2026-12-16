package handler

import (
	"slices"
	"strings"
	"testing"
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
