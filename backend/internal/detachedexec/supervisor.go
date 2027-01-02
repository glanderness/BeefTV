package detachedexec

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// RunSupervisor runs inside the detached helper process and manages one child execution.
func RunSupervisor(runDir string) error {
	lockFile, err := acquireSupervisorLock(filepath.Join(runDir, supervisorLockName))
	if err != nil {
		// Another supervisor already owns this runDir.
		return nil
	}
	defer releaseSupervisorLock(lockFile)
	// Remove launch.lock now that the supervisor holds the kernel lock.
	_ = os.Remove(filepath.Join(runDir, launchLockFileName))

	if _, statErr := os.Stat(filepath.Join(runDir, exitFileName)); statErr == nil {
		return nil
	}

	specBytes, err := os.ReadFile(filepath.Join(runDir, specFileName))
	if err != nil {
		return err
	}
	var spec Spec
	if err := json.Unmarshal(specBytes, &spec); err != nil {
		return err
	}

	started := time.Now()
	meta := Meta{
		SupervisorPID: os.Getpid(),
		StartedAtMs:   started.UnixMilli(),
		DeadlineMs:    spec.DeadlineUnixMs,
		Tags:          spec.Tags,
	}

	cmd := exec.Command(spec.Command, spec.Args...)
	if strings.TrimSpace(spec.Dir) != "" {
		cmd.Dir = spec.Dir
	}
	if len(spec.Env) > 0 {
		cmd.Env = spec.Env
	}
	configureManagedChild(cmd)
	cmd.WaitDelay = 2 * time.Second

	if spec.HasStdin {
		stdinBytes, readErr := os.ReadFile(filepath.Join(runDir, stdinFileName))
		if readErr != nil {
			_ = os.Remove(filepath.Join(runDir, specFileName))
			writeExitRecord(runDir, ExitRecord{
				ExitCode:     -1,
				DurationMs:   time.Since(started).Milliseconds(),
				StartError:   fmt.Sprintf("read stdin: %v", readErr),
				FinishedAtMs: time.Now().UnixMilli(),
			})
			return nil
		}
		cmd.Stdin = bytes.NewReader(stdinBytes)
	} else {
		cmd.Stdin = bytes.NewReader(nil)
	}

	stdoutWriter, err := newBoundedFileWriter(filepath.Join(runDir, stdoutFileName), spec.MaxStdoutBytes)
	if err != nil {
		writeExitRecord(runDir, ExitRecord{ExitCode: -1, StartError: err.Error(), FinishedAtMs: time.Now().UnixMilli()})
		return nil
	}
	defer stdoutWriter.Close()
	stderrWriter, err := newBoundedFileWriter(filepath.Join(runDir, stderrFileName), spec.MaxStderrBytes)
	if err != nil {
		writeExitRecord(runDir, ExitRecord{ExitCode: -1, StartError: err.Error(), FinishedAtMs: time.Now().UnixMilli()})
		return nil
	}
	defer stderrWriter.Close()

	cmd.Stdout = stdoutWriter
	cmd.Stderr = stderrWriter

	if _, statErr := os.Stat(filepath.Join(runDir, cancelFileName)); statErr == nil {
		_ = os.Remove(filepath.Join(runDir, stdinFileName))
		_ = os.Remove(filepath.Join(runDir, specFileName))
		writeExitRecord(runDir, ExitRecord{
			ExitCode:     -1,
			Cancelled:    true,
			DurationMs:   time.Since(started).Milliseconds(),
			FinishedAtMs: time.Now().UnixMilli(),
		})
		return nil
	}

	if err := cmd.Start(); err != nil {
		_ = os.Remove(filepath.Join(runDir, stdinFileName))
		_ = os.Remove(filepath.Join(runDir, specFileName))
		writeExitRecord(runDir, ExitRecord{
			ExitCode:     -1,
			DurationMs:   time.Since(started).Milliseconds(),
			StartError:   err.Error(),
			FinishedAtMs: time.Now().UnixMilli(),
		})
		return nil
	}

	meta.ChildPID = cmd.Process.Pid
	_ = writeJSONAtomic(filepath.Join(runDir, metaFileName), meta)
	// Clean sensitive spec/stdin files as soon as child has spawned.
	_ = os.Remove(filepath.Join(runDir, stdinFileName))
	_ = os.Remove(filepath.Join(runDir, specFileName))

	waitDone := make(chan error, 1)
	go func() {
		waitDone <- cmd.Wait()
	}()

	var (
		cancelled bool
		timedOut  bool
		runErr    error
	)

	var deadlineCh <-chan time.Time
	var deadlineTimer *time.Timer
	if spec.DeadlineUnixMs > 0 {
		remaining := time.Until(time.UnixMilli(spec.DeadlineUnixMs))
		if remaining < 0 {
			remaining = 0
		}
		deadlineTimer = time.NewTimer(remaining)
		defer deadlineTimer.Stop()
		deadlineCh = deadlineTimer.C
	}

	cancelTicker := time.NewTicker(80 * time.Millisecond)
	defer cancelTicker.Stop()
	cancelPath := filepath.Join(runDir, cancelFileName)

waitLoop:
	for {
		select {
		case runErr = <-waitDone:
			break waitLoop
		case <-deadlineCh:
			timedOut = true
			_ = killManagedProcessGroup(cmd.Process.Pid)
			select {
			case runErr = <-waitDone:
			case <-time.After(2 * time.Second):
				_ = forceKillManagedProcessGroup(cmd.Process.Pid)
				select {
				case runErr = <-waitDone:
				case <-time.After(3 * time.Second):
				}
			}
			break waitLoop
		case <-cancelTicker.C:
			if _, statErr := os.Stat(cancelPath); statErr == nil {
				cancelled = true
				_ = killManagedProcessGroup(cmd.Process.Pid)
				select {
				case runErr = <-waitDone:
				case <-time.After(2 * time.Second):
					_ = forceKillManagedProcessGroup(cmd.Process.Pid)
					select {
					case runErr = <-waitDone:
					case <-time.After(3 * time.Second):
					}
				}
				break waitLoop
			}
		}
	}

	if !cancelled {
		if _, statErr := os.Stat(cancelPath); statErr == nil {
			cancelled = true
		}
	}

	_ = stdoutWriter.Sync()
	_ = stderrWriter.Sync()

	exitCode := 0
	if runErr != nil {
		var exitErr *exec.ExitError
		if errors.As(runErr, &exitErr) {
			exitCode = exitErr.ExitCode()
		} else {
			exitCode = -1
		}
	} else if timedOut || cancelled {
		exitCode = -1
	}

	writeExitRecord(runDir, ExitRecord{
		ExitCode:        exitCode,
		TimedOut:        timedOut,
		Cancelled:       cancelled,
		DurationMs:      time.Since(started).Milliseconds(),
		StdoutTruncated: stdoutWriter.Truncated(),
		StderrTruncated: stderrWriter.Truncated(),
		FinishedAtMs:    time.Now().UnixMilli(),
	})
	return nil
}

func writeExitRecord(runDir string, rec ExitRecord) {
	_ = writeJSONAtomic(filepath.Join(runDir, exitFileName), rec)
}

type boundedFileWriter struct {
	mu        sync.Mutex
	file      *os.File
	maxBytes  int
	written   int
	truncated bool
}

func newBoundedFileWriter(path string, maxBytes int) (*boundedFileWriter, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}
	return &boundedFileWriter{file: f, maxBytes: maxBytes}, nil
}

func (w *boundedFileWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	total := len(p)
	if w.maxBytes <= 0 {
		_, err := w.file.Write(p)
		w.written += total
		return total, err
	}
	remaining := w.maxBytes - w.written
	if remaining <= 0 {
		w.truncated = true
		return total, nil
	}
	if len(p) > remaining {
		_, err := w.file.Write(p[:remaining])
		w.written += remaining
		w.truncated = true
		return total, err
	}
	_, err := w.file.Write(p)
	w.written += len(p)
	return total, err
}

func (w *boundedFileWriter) Truncated() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.truncated
}

func (w *boundedFileWriter) Sync() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return nil
	}
	return w.file.Sync()
}

func (w *boundedFileWriter) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return nil
	}
	err := w.file.Close()
	w.file = nil
	return err
}

func writeJSONAtomic(path string, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return writeAtomicFile(path, data, 0o600)
}

func writeAtomicFile(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".detached-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	var renameErr error
	for attempt := 0; attempt < 4; attempt++ {
		renameErr = os.Rename(tmpPath, path)
		if renameErr == nil {
			break
		}
		if runtime.GOOS != "windows" {
			break
		}
		time.Sleep(time.Duration(attempt+1) * 20 * time.Millisecond)
	}
	if renameErr != nil {
		return renameErr
	}
	cleanup = false
	return nil
}
