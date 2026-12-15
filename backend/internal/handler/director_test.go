package handler

import (
	"slices"
	"strings"
	"testing"
)

func TestBuildDirectorWebMToMP4ArgsEnforcesConstant25FPS(t *testing.T) {
	args := buildDirectorWebMToMP4Args("ffmpeg", "/tmp/in.webm", "/tmp/out.mp4")
	if !slices.Contains(args, "-an") {
		t.Fatalf("expected -an in ffmpeg args, got %v", args)
	}
	if !slices.Contains(args, "+faststart") {
		t.Fatalf("expected +faststart in ffmpeg args, got %v", args)
	}
	vfIdx := slices.Index(args, "-vf")
	if vfIdx < 0 || vfIdx+1 >= len(args) {
		t.Fatalf("expected -vf filter in ffmpeg args, got %v", args)
	}
	vf := args[vfIdx+1]
	if !strings.Contains(vf, "fps=25") {
		t.Fatalf("expected constant fps=25 filter to avoid <24fps upstream rejection, got %q", vf)
	}
}
