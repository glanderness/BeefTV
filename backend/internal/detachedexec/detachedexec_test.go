package detachedexec

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestDetachedExecHelperProcess(t *testing.T) {
	if os.Getenv("BEEFTV_DETACHED_EXEC_HELPER") != "1" {
		return
	}
	args := os.Args
	for i, arg := range args {
		if arg == "--" && i+1 < len(args) {
			if done, err := HandleHelperCommand(args[i+1:]); done {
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

func useTestHelper(t *testing.T) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	SetHelperCommand(exe, []string{"-test.run=^TestDetachedExecHelperProcess$", "--", HelperFlag}, []string{"BEEFTV_DETACHED_EXEC_HELPER=1"})
	t.Cleanup(func() { SetHelperCommand("", nil, nil) })
}

func shellCommand(script string) (string, []string) {
	if runtime.GOOS == "windows" {
		return "powershell", []string{"-NoProfile", "-Command", script}
	}
	return "/bin/sh", []string{"-c", script}
}

func TestStartOrAttachSurvivesFourRestartsWithoutRerunning(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell test script uses POSIX sh")
	}
	useTestHelper(t)

	root := t.TempDir()
	runDir := KeyDir(root, "test", "four-restarts")
	counterFile := filepath.Join(root, "starts.txt")

	cmd, args := shellCommand(fmt.Sprintf(`
		echo started >> %q
		for i in 1 2 3 4 5 6; do
			echo "line-$i"
			sleep 0.15
		done
		echo "err-tail" >&2
		exit 0
	`, counterFile))

	spec := Spec{
		Command:        cmd,
		Args:           args,
		TimeoutSec:     15,
		MaxStdoutBytes: 64 * 1024,
		MaxStderrBytes: 64 * 1024,
		Tags:           Tags{Kind: "skill", CanvasID: "c1", TurnID: "t1"},
	}

	// Simulate 4 consecutive caller restarts while the single command keeps running.
	for attempt := 0; attempt < 4; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
		res, err := StartOrAttach(ctx, runDir, spec, AttachOptions{PollInterval: 20 * time.Millisecond})
		cancel()
		if err == nil && res != nil {
			// Command finished before attempt 4 completed; still valid as long as we verify single start.
			break
		}
		if !errors.Is(err, ErrDetached) {
			t.Fatalf("attempt %d: expected ErrDetached, got err=%v", attempt, err)
		}
	}

	// Final attach collects all output from the start and waits to completion.
	var streamed bytes.Buffer
	var mu sync.Mutex
	res, err := StartOrAttach(context.Background(), runDir, spec, AttachOptions{
		PollInterval: 20 * time.Millisecond,
		OnStdoutChunk: func(chunk []byte) {
			mu.Lock()
			streamed.Write(chunk)
			mu.Unlock()
		},
	})
	if err != nil {
		t.Fatalf("final StartOrAttach failed: %v", err)
	}
	if !res.Reattached {
		t.Fatal("expected Reattached=true after simulated restarts")
	}
	if res.ExitCode != 0 || res.TimedOut || res.Cancelled {
		t.Fatalf("unexpected exit state: %+v", res)
	}

	startsData, err := os.ReadFile(counterFile)
	if err != nil {
		t.Fatalf("read counter file: %v", err)
	}
	startLines := strings.Fields(string(startsData))
	if len(startLines) != 1 {
		t.Fatalf("command started %d times, want 1", len(startLines))
	}

	wantStdout := "line-1\nline-2\nline-3\nline-4\nline-5\nline-6\n"
	if string(res.Stdout) != wantStdout {
		t.Fatalf("stdout = %q, want %q", string(res.Stdout), wantStdout)
	}
	if strings.TrimSpace(string(res.Stderr)) != "err-tail" {
		t.Fatalf("stderr = %q, want err-tail", string(res.Stderr))
	}
	if streamed.String() != wantStdout {
		t.Fatalf("streamed stdout = %q, want %q", streamed.String(), wantStdout)
	}
}

func TestCancelWorksAcrossRestart(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell test script uses POSIX sh")
	}
	useTestHelper(t)

	root := t.TempDir()
	runDir := KeyDir(root, "skill", "cancel-across-restart")
	cmd, args := shellCommand(`echo "started"; sleep 30; echo "never"`)
	spec := Spec{
		Command:        cmd,
		Args:           args,
		TimeoutSec:     60,
		MaxStdoutBytes: 64 * 1024,
		MaxStderrBytes: 64 * 1024,
		Tags:           Tags{Kind: "skill", CanvasID: "c-cancel", SessionID: "s-1", TurnID: "turn-1"},
	}

	// Start and immediately detach (simulating app restart).
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	_, err := StartOrAttach(ctx, runDir, spec, AttachOptions{PollInterval: 20 * time.Millisecond})
	cancel()
	if !errors.Is(err, ErrDetached) {
		t.Fatalf("expected ErrDetached, got %v", err)
	}

	// Cancel across restart by matching tags (without an active in-memory handle).
	count := CancelMatching(root, func(m Meta) bool {
		return m.Tags.CanvasID == "c-cancel" && m.Tags.TurnID == "turn-1"
	})
	if count != 1 {
		t.Fatalf("CancelMatching = %d, want 1", count)
	}

	res, err := StartOrAttach(context.Background(), runDir, spec, AttachOptions{PollInterval: 20 * time.Millisecond})
	if err != nil {
		t.Fatalf("attach after cancel failed: %v", err)
	}
	if !res.Cancelled {
		t.Fatalf("expected Cancelled=true, got %+v", res)
	}
	if strings.Contains(string(res.Stdout), "never") {
		t.Fatalf("cancelled command ran past stop: %q", string(res.Stdout))
	}
}

func TestTimeoutWorksAcrossRestart(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell test script uses POSIX sh")
	}
	useTestHelper(t)

	root := t.TempDir()
	runDir := KeyDir(root, "skill", "timeout-across-restart")
	cmd, args := shellCommand(`echo "tick"; sleep 15; echo "late"`)
	spec := Spec{
		Command:        cmd,
		Args:           args,
		DeadlineUnixMs: time.Now().Add(450 * time.Millisecond).UnixMilli(),
		MaxStdoutBytes: 64 * 1024,
		MaxStderrBytes: 64 * 1024,
	}

	// Detach after 100ms; let deadline expire while no caller is attached.
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	_, err := StartOrAttach(ctx, runDir, spec, AttachOptions{PollInterval: 20 * time.Millisecond})
	cancel()
	if !errors.Is(err, ErrDetached) {
		t.Fatalf("expected ErrDetached, got %v", err)
	}

	time.Sleep(600 * time.Millisecond)

	res, err := StartOrAttach(context.Background(), runDir, spec, AttachOptions{PollInterval: 20 * time.Millisecond})
	if err != nil {
		t.Fatalf("attach after timeout failed: %v", err)
	}
	if !res.TimedOut {
		t.Fatalf("expected TimedOut=true, got %+v", res)
	}
	if strings.Contains(string(res.Stdout), "late") {
		t.Fatalf("timed out command ran past deadline: %q", string(res.Stdout))
	}
}

func TestOutputCappingDoesNotBlockChild(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell test script uses POSIX sh")
	}
	useTestHelper(t)

	root := t.TempDir()
	runDir := KeyDir(root, "skill", "output-cap")
	cmd, args := shellCommand(`i=0; while [ $i -lt 2000 ]; do echo "0123456789abcdef0123456789abcdef"; i=$((i+1)); done`)
	spec := Spec{
		Command:        cmd,
		Args:           args,
		TimeoutSec:     10,
		MaxStdoutBytes: 1024,
		MaxStderrBytes: 1024,
	}

	res, err := StartOrAttach(context.Background(), runDir, spec, AttachOptions{PollInterval: 20 * time.Millisecond})
	if err != nil {
		t.Fatalf("StartOrAttach failed: %v", err)
	}
	if res.ExitCode != 0 {
		t.Fatalf("exitCode = %d, want 0", res.ExitCode)
	}
	if !res.StdoutTruncated || len(res.Stdout) != 1024 {
		t.Fatalf("truncated=%v len=%d, want true / 1024", res.StdoutTruncated, len(res.Stdout))
	}
}

func TestDeadSupervisorWithoutExitReturnsErrSupervisorDied(t *testing.T) {
	useTestHelper(t)
	root := t.TempDir()
	runDir := KeyDir(root, "skill", "dead-supervisor")
	if err := os.MkdirAll(runDir, 0o700); err != nil {
		t.Fatal(err)
	}
	// Write a meta with a definitely-dead PID (99999999) and no exit.json.
	if err := writeJSONAtomic(filepath.Join(runDir, metaFileName), Meta{
		SupervisorPID: 99999999,
		StartedAtMs:   time.Now().Add(-time.Minute).UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}

	_, err := StartOrAttach(context.Background(), runDir, Spec{Command: "/bin/true"}, AttachOptions{PollInterval: 20 * time.Millisecond})
	if !errors.Is(err, ErrSupervisorDied) {
		t.Fatalf("err = %v, want ErrSupervisorDied", err)
	}
}

func TestStaleLaunchLockRecoversWithoutHanging(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell test script uses POSIX sh")
	}
	useTestHelper(t)

	root := t.TempDir()
	runDir := KeyDir(root, "skill", "stale-launch-lock")
	if err := os.MkdirAll(runDir, 0o700); err != nil {
		t.Fatal(err)
	}
	// Simulate crashed launcher leaving launch.lock with dead PID and no meta/exit.
	if err := writeJSONAtomic(filepath.Join(runDir, launchLockFileName), launchLockRecord{
		LauncherPID: 99999999,
		CreatedAtMs: time.Now().Add(-time.Minute).UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}

	cmd, args := shellCommand(`echo "recovered-ok"`)
	res, err := StartOrAttach(context.Background(), runDir, Spec{
		Command:        cmd,
		Args:           args,
		TimeoutSec:     10,
		MaxStdoutBytes: 4096,
		MaxStderrBytes: 4096,
	}, AttachOptions{PollInterval: 20 * time.Millisecond})
	if err != nil {
		t.Fatalf("expected recovery from stale launch.lock, got err=%v", err)
	}
	if res.ExitCode != 0 || strings.TrimSpace(string(res.Stdout)) != "recovered-ok" {
		t.Fatalf("unexpected result: %+v", res)
	}
}

func TestPruneStalePreservesUnconsumedCompletedRun(t *testing.T) {
	root := t.TempDir()
	completedDir := KeyDir(root, "skill", "completed-old")
	abandonedDir := KeyDir(root, "skill", "abandoned-old")
	if err := os.MkdirAll(completedDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(abandonedDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := writeJSONAtomic(filepath.Join(completedDir, exitFileName), ExitRecord{
		ExitCode:     0,
		FinishedAtMs: time.Now().Add(-48 * time.Hour).UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}
	oldTime := time.Now().Add(-48 * time.Hour)
	_ = os.Chtimes(completedDir, oldTime, oldTime)
	_ = os.Chtimes(abandonedDir, oldTime, oldTime)

	PruneStale(root, 24*time.Hour)

	if _, err := os.Stat(filepath.Join(completedDir, exitFileName)); err != nil {
		t.Fatalf("PruneStale must NOT delete unconsumed completed run: %v", err)
	}
	if _, err := os.Stat(abandonedDir); !os.IsNotExist(err) {
		t.Fatalf("expected abandoned incomplete dir to be pruned, statErr=%v", err)
	}
}

func TestShouldDetachReturnsErrDetachedImmediatelyDuringDrain(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell test script uses POSIX sh")
	}
	useTestHelper(t)

	root := t.TempDir()
	runDir := KeyDir(root, "render", "drain-detach")
	cmd, args := shellCommand(`sleep 0.35; echo "done-after-drain"`)
	spec := Spec{Command: cmd, Args: args, TimeoutSec: 15}

	var draining atomic.Bool
	go func() {
		time.Sleep(100 * time.Millisecond)
		draining.Store(true)
	}()
	_, err := StartOrAttach(context.Background(), runDir, spec, AttachOptions{
		PollInterval: 20 * time.Millisecond,
		ShouldDetach: func() bool { return draining.Load() },
	})
	if !errors.Is(err, ErrDetached) {
		t.Fatalf("expected ErrDetached on drain, got %v", err)
	}
	res, err := StartOrAttach(context.Background(), runDir, spec, AttachOptions{PollInterval: 20 * time.Millisecond})
	if err != nil {
		t.Fatalf("reattach after drain failed: %v", err)
	}
	if strings.TrimSpace(string(res.Stdout)) != "done-after-drain" {
		t.Fatalf("stdout = %q, want done-after-drain", string(res.Stdout))
	}
}
