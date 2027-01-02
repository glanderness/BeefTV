package editing

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/detachedexec"
)

func TestEditingDetachedExecHelperProcess(t *testing.T) {
	if os.Getenv("BEEFTV_EDITING_DETACHED_HELPER") != "1" {
		return
	}
	for i, arg := range os.Args {
		if arg == "--" && i+1 < len(os.Args) {
			if done, err := detachedexec.HandleHelperCommand(os.Args[i+1:]); done {
				if err != nil {
					fmt.Fprintln(os.Stderr, err)
					os.Exit(1)
				}
				os.Exit(0)
			}
		}
	}
	os.Exit(2)
}

func useEditingDetachedHelper(t *testing.T) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	detachedexec.SetHelperCommand(exe, []string{"-test.run=^TestEditingDetachedExecHelperProcess$", "--", detachedexec.HelperFlag}, []string{"BEEFTV_EDITING_DETACHED_HELPER=1"})
	t.Cleanup(func() { detachedexec.SetHelperCommand("", nil, nil) })
}

type countingFileSources struct {
	files map[string]string
	count *atomic.Int32
}

func (c *countingFileSources) Open(_ context.Context, sourceID string) (io.ReadCloser, error) {
	c.count.Add(1)
	p, ok := c.files[sourceID]
	if !ok {
		return nil, os.ErrNotExist
	}
	return os.Open(p)
}

func TestDetachedRenderSurvivesAppRestartAndResumesProgress(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix detached render test")
	}
	ffmpegBin, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg required")
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("ffprobe required")
	}
	useEditingDetachedHelper(t)

	dir := t.TempDir()
	clipPath := filepath.Join(dir, "clip.mp4")
	genCmd := exec.Command(ffmpegBin, "-v", "error", "-y",
		"-f", "lavfi", "-i", "testsrc2=s=640x360:r=24:d=4",
		"-f", "lavfi", "-i", "sine=f=440:r=44100:d=4",
		"-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", clipPath)
	if out, err := genCmd.CombinedOutput(); err != nil {
		t.Fatalf("generate clip failed: %v\n%s", err, out)
	}

	// Wrap real ffmpeg with a brief delay + invocation counter on actual encode calls only
	// (pass filter/encoder capability probes straight through).
	counterPath := filepath.Join(dir, "ffmpeg-starts.log")
	wrapperPath := filepath.Join(dir, "ffmpeg-wrapper.sh")
	wrapperScript := fmt.Sprintf("#!/bin/sh\ncase \"$*\" in *-filters*|*-encoders*|*-h\\ *|*-version*) exec %q \"$@\" ;; esac\necho start >> %q\nsleep 0.35\nexec %q \"$@\"\n", ffmpegBin, counterPath, ffmpegBin)
	if err := os.WriteFile(wrapperPath, []byte(wrapperScript), 0o700); err != nil {
		t.Fatal(err)
	}

	var openCalls atomic.Int32
	countingSources := &countingFileSources{
		files: map[string]string{"vid": clipPath},
		count: &openCalls,
	}

	makePlan := func() *Plan {
		opts := DefaultOptions()
		opts.Width, opts.Height, opts.FPS = 320, 180, 24
		p, err := Compile(Project{
			Version: 2,
			Tracks:  []Track{{ID: "v", Kind: KindVideo}},
			Clips:   []Clip{clip("c1", KindVideo, "v", 0, 2000, "resource:vid")},
		}, nil, opts)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}

	detachedRoot := filepath.Join(dir, "detached-runs")
	taskKey := "task-render-restart-1"

	// Process #1 starts render and detaches via ShouldDetach once FFmpeg has started rendering.
	var detachedOnce atomic.Bool
	r1 := &Renderer{
		Sources:         countingSources,
		FFmpeg:          wrapperPath,
		DetachedRoot:    detachedRoot,
		DetachedKey:     taskKey,
		IsTaskCancelled: func() bool { return false },
		ShouldDetach:    func() bool { return detachedOnce.Load() },
	}
	_, _, err = r1.Render(context.Background(), makePlan(), func(stage string, _ int) error {
		if stage == "正在渲染…" {
			go func() {
				time.Sleep(120 * time.Millisecond)
				detachedOnce.Store(true)
			}()
		}
		return nil
	})
	if !errors.Is(err, detachedexec.ErrDetached) {
		t.Fatalf("first Render expected ErrDetached, got %v", err)
	}
	opensAfterFirst := openCalls.Load()
	if opensAfterFirst != 1 {
		t.Fatalf("expected source materialized once, got %d", opensAfterFirst)
	}

	// Process #2 (fresh Renderer after restart) attaches to the SAME taskKey.
	var maxProgress int
	r2 := &Renderer{
		Sources:         countingSources,
		FFmpeg:          wrapperPath,
		DetachedRoot:    detachedRoot,
		DetachedKey:     taskKey,
		IsTaskCancelled: func() bool { return false },
	}
	out, cleanup, err := r2.Render(context.Background(), makePlan(), func(_ string, pct int) error {
		if pct > maxProgress {
			maxProgress = pct
		}
		return nil
	})
	if err != nil {
		t.Fatalf("second Render attach failed: %v", err)
	}
	defer cleanup()

	if out.Size <= 0 || out.DurationMs <= 0 {
		t.Fatalf("invalid resumed rendered output: %+v", out)
	}
	if openCalls.Load() != opensAfterFirst {
		t.Fatalf("expected resumed Render to skip re-materialization, opens=%d", openCalls.Load())
	}
	startsRaw, err := os.ReadFile(counterPath)
	if err != nil {
		t.Fatalf("read ffmpeg counter: %v", err)
	}
	if got := len(strings.Fields(string(startsRaw))); got != 1 {
		t.Fatalf("ffmpeg started %d times across restart, want 1", got)
	}
	if maxProgress < renderProgressMin {
		t.Fatalf("expected resumed progress >= %d, got %d", renderProgressMin, maxProgress)
	}
}

func TestCancelDetachedRenderStopsProcessAcrossRestart(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix detached render test")
	}
	ffmpegBin, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg required")
	}
	if _, err := exec.LookPath("ffprobe"); err != nil {
		t.Skip("ffprobe required")
	}
	useEditingDetachedHelper(t)

	dir := t.TempDir()
	clipPath := filepath.Join(dir, "clip.mp4")
	genCmd := exec.Command(ffmpegBin, "-v", "error", "-y",
		"-f", "lavfi", "-i", "testsrc2=s=320x180:r=24:d=2",
		"-f", "lavfi", "-i", "sine=f=440:r=44100:d=2",
		"-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", clipPath)
	if out, err := genCmd.CombinedOutput(); err != nil {
		t.Fatalf("generate clip failed: %v\n%s", err, out)
	}

	wrapperPath := filepath.Join(dir, "ffmpeg-slow.sh")
	wrapperScript := fmt.Sprintf("#!/bin/sh\ncase \"$*\" in *-filters*|*-encoders*|*-h\\ *|*-version*) exec %q \"$@\" ;; esac\nsleep 30\n", ffmpegBin)
	if err := os.WriteFile(wrapperPath, []byte(wrapperScript), 0o700); err != nil {
		t.Fatal(err)
	}

	var openCalls atomic.Int32
	opts := DefaultOptions()
	opts.Width, opts.Height, opts.FPS = 320, 180, 24
	plan, err := Compile(Project{
		Version: 2,
		Tracks:  []Track{{ID: "v", Kind: KindVideo}},
		Clips:   []Clip{clip("c1", KindVideo, "v", 0, 1000, "resource:vid")},
	}, nil, opts)
	if err != nil {
		t.Fatal(err)
	}

	detachedRoot := filepath.Join(dir, "detached-runs")
	taskKey := "task-render-cancel-1"
	var detachedCancel atomic.Bool
	r := &Renderer{
		Sources:         &countingFileSources{files: map[string]string{"vid": clipPath}, count: &openCalls},
		FFmpeg:          wrapperPath,
		DetachedRoot:    detachedRoot,
		DetachedKey:     taskKey,
		IsTaskCancelled: func() bool { return false },
		ShouldDetach:    func() bool { return detachedCancel.Load() },
	}
	_, _, err = r.Render(context.Background(), plan, func(stage string, _ int) error {
		if stage == "正在渲染…" {
			go func() {
				time.Sleep(150 * time.Millisecond)
				detachedCancel.Store(true)
			}()
		}
		return nil
	})
	if !errors.Is(err, detachedexec.ErrDetached) {
		t.Fatalf("expected ErrDetached, got %v", err)
	}

	CancelDetachedRender(detachedRoot, taskKey)

	baseDir := detachedexec.KeyDir(detachedRoot, "render", taskKey)
	if _, statErr := os.Stat(baseDir); !os.IsNotExist(statErr) {
		t.Fatalf("expected detached render dir cleaned up after CancelDetachedRender, statErr=%v", statErr)
	}
}
