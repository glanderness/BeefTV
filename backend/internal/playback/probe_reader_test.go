package playback

import (
	"bytes"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestProbeVideoFPSReaderFromFFmpegMP4s(t *testing.T) {
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg not on PATH")
	}

	cases := []struct {
		name    string
		rate    string
		wantFPS float64
		tol     float64
	}{
		{name: "ntsc_23976", rate: "24000/1001", wantFPS: 23.976, tol: 0.05},
		{name: "cfr_24", rate: "24", wantFPS: 24.0, tol: 0.05},
		{name: "cfr_30", rate: "30", wantFPS: 30.0, tol: 0.05},
	}

	dir := t.TempDir()
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			out := filepath.Join(dir, tc.name+".mp4")
			cmd := exec.Command(
				ffmpeg, "-y", "-hide_banner", "-v", "error",
				"-f", "lavfi", "-i", "testsrc=duration=2:size=160x90:rate="+tc.rate,
				"-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
				out,
			)
			if output, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("ffmpeg failed: %v (%s)", err, string(output))
			}
			f, err := os.Open(out)
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			info, err := f.Stat()
			if err != nil {
				t.Fatal(err)
			}
			got := ProbeVideoFPSReader(f, info.Size())
			if math.Abs(got-tc.wantFPS) > tc.tol {
				t.Fatalf("ProbeVideoFPSReader(%s) = %.4f, want %.4f ± %.2f", tc.name, got, tc.wantFPS, tc.tol)
			}
		})
	}

	if got := ProbeVideoFPSReader(bytes.NewReader([]byte("not an mp4")), 10); got != 0 {
		t.Fatalf("garbage ProbeVideoFPSReader = %.4f, want 0", got)
	}
}
