package detachedexec

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// HelperFlag triggers detached supervisor mode in desktop/server main before DB/UI init.
	HelperFlag = "--beeftv-detached-exec"

	specFileName        = "spec.json"
	stdinFileName       = "stdin.bin"
	metaFileName        = "meta.json"
	exitFileName        = "exit.json"
	stdoutFileName      = "stdout.log"
	stderrFileName      = "stderr.log"
	cancelFileName      = "cancel.req"
	launchLockFileName  = "launch.lock"
	supervisorLockName  = "supervisor.lock"
	defaultPollPeriod   = 60 * time.Millisecond
	deadGracePeriod     = 500 * time.Millisecond
	launchWaitGrace     = 5 * time.Second
	staleLaunchLockAge  = 10 * time.Second
	cancelWaitPeriod    = 3 * time.Second
	forceKillWaitPeriod = 2 * time.Second
)

var (
	// ErrDetached indicates the caller's context or drain ended while the detached command continues running.
	ErrDetached = errors.New("detached command continues running in background")
	// ErrSupervisorDied indicates the detached supervisor vanished without recording an exit file.
	ErrSupervisorDied = errors.New("detached command supervisor exited unexpectedly")
)

var (
	helperMu      sync.RWMutex
	helperEnabled atomic.Bool
	helperBinary  string
	helperArgs    []string
	helperEnv     []string
	defaultRoot   string
)

// EnableSelfHelper configures detached execution using the current binary.
// On Windows, stages a content-hashed copy under dataDir/bin so a running detached
// supervisor never holds a file lock on the installed BeefTV.exe during in-place updates.
func EnableSelfHelper(dataDir string) {
	exe, err := os.Executable()
	if err != nil || strings.TrimSpace(exe) == "" {
		return
	}
	target := exe
	if runtime.GOOS == "windows" && strings.TrimSpace(dataDir) != "" {
		if staged, stageErr := stageVersionedHelperBinary(exe, filepath.Join(dataDir, "bin")); stageErr == nil && staged != "" {
			target = staged
		}
	}
	helperMu.Lock()
	if strings.TrimSpace(dataDir) != "" {
		defaultRoot = filepath.Join(dataDir, "detached-runs")
	} else {
		defaultRoot = ""
	}
	helperMu.Unlock()
	SetHelperCommand(target, []string{HelperFlag}, nil)
}

// DefaultRoot returns the configured detached-runs root directory (if EnableSelfHelper was called with dataDir).
func DefaultRoot() string {
	helperMu.RLock()
	defer helperMu.RUnlock()
	return defaultRoot
}

type shutdownCtxKey struct{}

// WithShutdownContext attaches a server/process shutdown context to base so request
// handlers can decouple from client HTTP disconnects while still detaching cleanly
// on server shutdown.
func WithShutdownContext(base, shutdownCtx context.Context) context.Context {
	if base == nil {
		base = context.Background()
	}
	if shutdownCtx == nil {
		return base
	}
	return context.WithValue(base, shutdownCtxKey{}, shutdownCtx)
}

// ShutdownContext returns the server shutdown context stored on ctx, or
// context.Background() if none was attached.
func ShutdownContext(ctx context.Context) context.Context {
	if ctx != nil {
		if sc, ok := ctx.Value(shutdownCtxKey{}).(context.Context); ok && sc != nil {
			return sc
		}
	}
	return context.Background()
}

func stageVersionedHelperBinary(srcExe, binDir string) (string, error) {
	f, err := os.Open(srcExe)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		_ = f.Close()
		return "", err
	}
	_ = f.Close()
	sum := hex.EncodeToString(h.Sum(nil))[:12]
	ext := filepath.Ext(srcExe)
	dst := filepath.Join(binDir, "beeftv-detached-helper-"+sum+ext)
	if st, statErr := os.Stat(dst); statErr == nil && st.Mode().IsRegular() && st.Size() > 0 {
		return dst, nil
	}
	if err := os.MkdirAll(binDir, 0o700); err != nil {
		return "", err
	}
	src, err := os.Open(srcExe)
	if err != nil {
		return "", err
	}
	defer src.Close()
	tmp, err := os.CreateTemp(binDir, ".helper-*.tmp")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := io.Copy(tmp, src); err != nil {
		_ = tmp.Close()
		return "", err
	}
	if err := tmp.Chmod(0o700); err != nil {
		_ = tmp.Close()
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}
	if err := os.Rename(tmpPath, dst); err != nil {
		// Another process may have staged the identical hash concurrently.
		if st, statErr := os.Stat(dst); statErr == nil && st.Size() > 0 {
			return dst, nil
		}
		return "", err
	}
	cleanup = false
	return dst, nil
}

// SetHelperCommand overrides the helper binary/args/env (used by EnableSelfHelper and tests).
func SetHelperCommand(binary string, args []string, extraEnv []string) {
	helperMu.Lock()
	defer helperMu.Unlock()
	helperBinary = strings.TrimSpace(binary)
	helperArgs = append([]string(nil), args...)
	helperEnv = append([]string(nil), extraEnv...)
	helperEnabled.Store(helperBinary != "")
}

// Enabled reports whether a detached supervisor helper is configured.
func Enabled() bool {
	return helperEnabled.Load()
}

func currentHelper() (string, []string, []string) {
	helperMu.RLock()
	defer helperMu.RUnlock()
	return helperBinary, append([]string(nil), helperArgs...), append([]string(nil), helperEnv...)
}

// Tags identify the owning workspace/session/task for cross-restart cancellation.
type Tags struct {
	Kind      string `json:"kind,omitempty"`
	CanvasID  string `json:"canvasId,omitempty"`
	SessionID string `json:"sessionId,omitempty"`
	TurnID    string `json:"turnId,omitempty"`
	TaskID    string `json:"taskId,omitempty"`
	OpID      string `json:"opId,omitempty"`
}

// Spec describes a command executed by the detached supervisor.
type Spec struct {
	Command        string   `json:"command"`
	Args           []string `json:"args,omitempty"`
	Dir            string   `json:"dir,omitempty"`
	Env            []string `json:"env,omitempty"`
	HasStdin       bool     `json:"hasStdin,omitempty"`
	TimeoutSec     int      `json:"timeoutSec,omitempty"`
	DeadlineUnixMs int64    `json:"deadlineUnixMs,omitempty"`
	MaxStdoutBytes int      `json:"maxStdoutBytes,omitempty"`
	MaxStderrBytes int      `json:"maxStderrBytes,omitempty"`
	Tags           Tags     `json:"tags,omitempty"`
}

// Meta records live supervisor/child PIDs on disk so restarted callers can attach or stop.
type Meta struct {
	SupervisorPID int   `json:"supervisorPid"`
	ChildPID      int   `json:"childPid,omitempty"`
	StartedAtMs   int64 `json:"startedAtMs"`
	DeadlineMs    int64 `json:"deadlineMs,omitempty"`
	Tags          Tags  `json:"tags,omitempty"`
}

type launchLockRecord struct {
	LauncherPID int   `json:"launcherPid"`
	CreatedAtMs int64 `json:"createdAtMs"`
}

// ExitRecord is atomically written when the child exits, times out, or is cancelled.
type ExitRecord struct {
	ExitCode        int    `json:"exitCode"`
	TimedOut        bool   `json:"timedOut,omitempty"`
	Cancelled       bool   `json:"cancelled,omitempty"`
	DurationMs      int64  `json:"durationMs"`
	StdoutTruncated bool   `json:"stdoutTruncated,omitempty"`
	StderrTruncated bool   `json:"stderrTruncated,omitempty"`
	StartError      string `json:"startError,omitempty"`
	FinishedAtMs    int64  `json:"finishedAtMs"`
}

// Result combines the final exit record with captured stdout/stderr bytes.
type Result struct {
	ExitCode        int
	TimedOut        bool
	Cancelled       bool
	DurationMs      int64
	Stdout          []byte
	Stderr          []byte
	StdoutTruncated bool
	StderrTruncated bool
	StartError      string
	Reattached      bool
}

// AttachOptions configures how StartOrAttach streams output and handles detach/drain.
type AttachOptions struct {
	Stdin         []byte
	OnStdoutChunk func([]byte)
	OnStderrChunk func([]byte)
	ShouldDetach  func() bool
	PollInterval  time.Duration
}

// KeyDir builds a deterministic, safe subdirectory under rootDir for a logical run key.
func KeyDir(rootDir, prefix, key string) string {
	sum := sha256.Sum256([]byte(key))
	name := hex.EncodeToString(sum[:16])
	if cleanPrefix := sanitizePrefix(prefix); cleanPrefix != "" {
		name = cleanPrefix + "-" + name
	}
	return filepath.Join(rootDir, name)
}

func sanitizePrefix(raw string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// HandleHelperCommand checks args for HelperFlag and runs the detached supervisor if present.
func HandleHelperCommand(args []string) (bool, error) {
	for i, arg := range args {
		if arg == HelperFlag {
			if i+1 >= len(args) || strings.TrimSpace(args[i+1]) == "" {
				return true, fmt.Errorf("missing detached exec run directory")
			}
			return true, RunSupervisor(args[i+1])
		}
	}
	return false, nil
}

func hasLiveLaunchLock(runDir string) bool {
	data, err := os.ReadFile(filepath.Join(runDir, launchLockFileName))
	if err != nil {
		return false
	}
	var rec launchLockRecord
	if json.Unmarshal(data, &rec) != nil {
		return false
	}
	if rec.CreatedAtMs <= 0 || time.Since(time.UnixMilli(rec.CreatedAtMs)) > staleLaunchLockAge {
		return false
	}
	return rec.LauncherPID > 0 && isProcessAlive(rec.LauncherPID)
}

// HasMarker reports whether runDir already contains a detached run (exit, meta, live supervisor, or live launch).
func HasMarker(runDir string) bool {
	if strings.TrimSpace(runDir) == "" {
		return false
	}
	if _, err := os.Stat(filepath.Join(runDir, exitFileName)); err == nil {
		return true
	}
	if isSupervisorLocked(filepath.Join(runDir, supervisorLockName)) {
		return true
	}
	if _, err := os.Stat(filepath.Join(runDir, metaFileName)); err == nil {
		return true
	}
	return hasLiveLaunchLock(runDir)
}

// Inspect reads any existing metadata, exit record, and kernel-lock supervisor liveness for runDir.
func Inspect(runDir string) (*Meta, *ExitRecord, bool, error) {
	var meta *Meta
	var exitRec *ExitRecord
	if data, err := os.ReadFile(filepath.Join(runDir, metaFileName)); err == nil {
		var parsed Meta
		if jsonErr := json.Unmarshal(data, &parsed); jsonErr == nil {
			meta = &parsed
		}
	}
	if data, err := os.ReadFile(filepath.Join(runDir, exitFileName)); err == nil {
		var parsed ExitRecord
		if jsonErr := json.Unmarshal(data, &parsed); jsonErr == nil {
			exitRec = &parsed
		}
	}
	alive := isSupervisorLocked(filepath.Join(runDir, supervisorLockName))
	return meta, exitRec, alive, nil
}

// ReadCompleted returns the completed Result if exit.json already exists on disk, or (nil, false).
func ReadCompleted(runDir string) (*Result, bool) {
	_, exitRec, _, _ := Inspect(runDir)
	if exitRec == nil {
		return nil, false
	}
	res, err := buildResult(runDir, exitRec, AttachOptions{}, true)
	if err != nil {
		return nil, false
	}
	return res, true
}

// StartOrAttach either attaches to an already-started/finished detached run in runDir
// or launches a new detached supervisor for spec. Cancelling ctx or ShouldDetach detaches
// without killing the running command; use Cancel(runDir) to explicitly stop across restarts.
func StartOrAttach(ctx context.Context, runDir string, spec Spec, opts AttachOptions) (*Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if strings.TrimSpace(runDir) == "" {
		return nil, fmt.Errorf("detached exec run directory is required")
	}
	pollInterval := opts.PollInterval
	if pollInterval <= 0 {
		pollInterval = defaultPollPeriod
	}

	reattached := false
	meta, exitRec, alive, _ := Inspect(runDir)
	if exitRec != nil {
		return buildResult(runDir, exitRec, opts, true)
	}
	if alive {
		reattached = true
	} else if meta != nil {
		// Supervisor lock is not held, but meta.json exists. Allow a brief startup window
		// if supervisor was just spawned and hasn't acquired supervisor.lock yet.
		if meta.StartedAtMs > 0 && time.Since(time.UnixMilli(meta.StartedAtMs)) < launchWaitGrace && meta.SupervisorPID > 0 && isProcessAlive(meta.SupervisorPID) {
			reattached = true
		} else {
			time.Sleep(100 * time.Millisecond)
			if _, lateExit, lateAlive, _ := Inspect(runDir); lateExit != nil {
				return buildResult(runDir, lateExit, opts, true)
			} else if lateAlive {
				reattached = true
			} else {
				cleanupOrphanChild(meta)
				return nil, ErrSupervisorDied
			}
		}
	} else if hasLiveLaunchLock(runDir) {
		reattached = true
	} else {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if opts.ShouldDetach != nil && opts.ShouldDetach() {
			return nil, ErrDetached
		}
		// Remove any stale launch lock left by a crashed launcher before spawning.
		_ = os.Remove(filepath.Join(runDir, launchLockFileName))
		launched, err := launchSupervisor(runDir, spec, opts.Stdin)
		if err != nil {
			return nil, err
		}
		if !launched {
			reattached = true
		}
	}

	return waitAndTail(ctx, runDir, opts, pollInterval, reattached)
}

func cleanupOrphanChild(meta *Meta) {
	if meta == nil || meta.ChildPID <= 0 {
		return
	}
	if !isProcessAlive(meta.ChildPID) {
		return
	}
	_ = killManagedProcessGroup(meta.ChildPID)
	deadline := time.Now().Add(forceKillWaitPeriod)
	for time.Now().Before(deadline) {
		if !isProcessAlive(meta.ChildPID) {
			return
		}
		time.Sleep(40 * time.Millisecond)
	}
	_ = forceKillManagedProcessGroup(meta.ChildPID)
}

func launchSupervisor(runDir string, spec Spec, stdinData []byte) (bool, error) {
	bin, baseArgs, extraEnv := currentHelper()
	if bin == "" {
		return false, fmt.Errorf("detached exec helper is not configured")
	}
	if strings.TrimSpace(spec.Command) == "" {
		return false, fmt.Errorf("detached exec command is required")
	}
	if err := os.MkdirAll(runDir, 0o700); err != nil {
		return false, fmt.Errorf("create detached run dir: %w", err)
	}
	if spec.DeadlineUnixMs <= 0 && spec.TimeoutSec > 0 {
		spec.DeadlineUnixMs = time.Now().Add(time.Duration(spec.TimeoutSec) * time.Second).UnixMilli()
	}

	lockPath := filepath.Join(runDir, launchLockFileName)
	lockFile, lockErr := os.OpenFile(lockPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if lockErr != nil {
		if os.IsExist(lockErr) {
			return false, nil
		}
		return false, fmt.Errorf("acquire detached launch lock: %w", lockErr)
	}
	recBytes, _ := json.Marshal(launchLockRecord{
		LauncherPID: os.Getpid(),
		CreatedAtMs: time.Now().UnixMilli(),
	})
	_, _ = lockFile.Write(recBytes)
	_ = lockFile.Close()

	removeLockOnErr := true
	defer func() {
		if removeLockOnErr {
			_ = os.Remove(lockPath)
		}
	}()

	if len(stdinData) > 0 {
		spec.HasStdin = true
		if err := writeAtomicFile(filepath.Join(runDir, stdinFileName), stdinData, 0o600); err != nil {
			return false, fmt.Errorf("write detached stdin: %w", err)
		}
	}
	for _, name := range []string{stdoutFileName, stderrFileName} {
		f, err := os.OpenFile(filepath.Join(runDir, name), os.O_CREATE|os.O_WRONLY, 0o600)
		if err != nil {
			return false, fmt.Errorf("create detached %s: %w", name, err)
		}
		_ = f.Close()
	}
	if err := writeJSONAtomic(filepath.Join(runDir, specFileName), spec); err != nil {
		return false, fmt.Errorf("write detached spec: %w", err)
	}

	args := append(baseArgs, runDir)
	cmd := exec.Command(bin, args...)
	cmd.Stdin = nil
	cmd.Stdout = nil
	cmd.Stderr = nil
	if len(extraEnv) > 0 {
		cmd.Env = append(os.Environ(), extraEnv...)
	}
	configureDetachedSupervisor(cmd)
	if err := cmd.Start(); err != nil {
		return false, fmt.Errorf("start detached supervisor: %w", err)
	}
	removeLockOnErr = false
	// Reap supervisor asynchronously if this parent stays alive (prevents Unix zombies);
	// if this parent exits/crashes first, Setsid/DETACHED_PROCESS keeps the supervisor running.
	// RunSupervisor owns meta.json creation to avoid parent/supervisor rename races.
	go func() {
		_ = cmd.Wait()
	}()
	return true, nil
}

func waitAndTail(ctx context.Context, runDir string, opts AttachOptions, pollInterval time.Duration, reattached bool) (*Result, error) {
	var stdoutOffset int64
	var stderrOffset int64
	stdoutPath := filepath.Join(runDir, stdoutFileName)
	stderrPath := filepath.Join(runDir, stderrFileName)
	var deadSince time.Time
	waitStart := time.Now()

	drainLogs := func() {
		if opts.OnStdoutChunk != nil {
			stdoutOffset = tailChunk(stdoutPath, stdoutOffset, opts.OnStdoutChunk)
		}
		if opts.OnStderrChunk != nil {
			stderrOffset = tailChunk(stderrPath, stderrOffset, opts.OnStderrChunk)
		}
	}

	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()

	for {
		drainLogs()
		meta, exitRec, alive, _ := Inspect(runDir)
		if exitRec != nil {
			drainLogs()
			return buildResult(runDir, exitRec, AttachOptions{}, reattached)
		}
		if opts.ShouldDetach != nil && opts.ShouldDetach() {
			return nil, ErrDetached
		}
		if !alive {
			// Allow brief initial grace right after spawn before supervisor acquires supervisor.lock.
			startingUp := (meta != nil && meta.StartedAtMs > 0 && time.Since(time.UnixMilli(meta.StartedAtMs)) < launchWaitGrace && meta.SupervisorPID > 0 && isProcessAlive(meta.SupervisorPID)) ||
				(meta == nil && hasLiveLaunchLock(runDir) && time.Since(waitStart) < launchWaitGrace)
			if !startingUp {
				if deadSince.IsZero() {
					deadSince = time.Now()
				} else if time.Since(deadSince) >= deadGracePeriod {
					drainLogs()
					if _, lateExit, lateAlive, _ := Inspect(runDir); lateExit != nil {
						return buildResult(runDir, lateExit, AttachOptions{}, reattached)
					} else if !lateAlive {
						cleanupOrphanChild(meta)
						return nil, ErrSupervisorDied
					}
				}
			}
		} else {
			deadSince = time.Time{}
		}

		select {
		case <-ctx.Done():
			// If command already finished or an explicit cancel marker raced with ctx.Done,
			// prefer returning the final exit result instead of detaching.
			drainLogs()
			if _, lateExit, _, _ := Inspect(runDir); lateExit != nil {
				return buildResult(runDir, lateExit, AttachOptions{}, reattached)
			}
			if _, statErr := os.Stat(filepath.Join(runDir, cancelFileName)); statErr == nil {
				waitUntil := time.Now().Add(cancelWaitPeriod)
				for time.Now().Before(waitUntil) {
					if _, cancelExit, _, _ := Inspect(runDir); cancelExit != nil {
						drainLogs()
						return buildResult(runDir, cancelExit, AttachOptions{}, reattached)
					}
					time.Sleep(50 * time.Millisecond)
				}
			}
			return nil, ErrDetached
		case <-ticker.C:
		}
	}
}

func buildResult(runDir string, exitRec *ExitRecord, opts AttachOptions, reattached bool) (*Result, error) {
	stdoutBytes, _ := os.ReadFile(filepath.Join(runDir, stdoutFileName))
	stderrBytes, _ := os.ReadFile(filepath.Join(runDir, stderrFileName))
	if opts.OnStdoutChunk != nil && len(stdoutBytes) > 0 {
		opts.OnStdoutChunk(stdoutBytes)
	}
	if opts.OnStderrChunk != nil && len(stderrBytes) > 0 {
		opts.OnStderrChunk(stderrBytes)
	}
	return &Result{
		ExitCode:        exitRec.ExitCode,
		TimedOut:        exitRec.TimedOut,
		Cancelled:       exitRec.Cancelled,
		DurationMs:      exitRec.DurationMs,
		Stdout:          stdoutBytes,
		Stderr:          stderrBytes,
		StdoutTruncated: exitRec.StdoutTruncated,
		StderrTruncated: exitRec.StderrTruncated,
		StartError:      exitRec.StartError,
		Reattached:      reattached,
	}, nil
}

func tailChunk(path string, offset int64, cb func([]byte)) int64 {
	f, err := os.Open(path)
	if err != nil {
		return offset
	}
	defer f.Close()
	if offset > 0 {
		if _, err := f.Seek(offset, io.SeekStart); err != nil {
			return offset
		}
	}
	data, err := io.ReadAll(f)
	if err != nil || len(data) == 0 {
		return offset
	}
	cb(data)
	return offset + int64(len(data))
}

// Cancel stops a detached command across restarts by writing a cancel request marker,
// signalling the managed child if needed, and verifying actual termination before returning nil.
func Cancel(runDir string) error {
	if strings.TrimSpace(runDir) == "" {
		return nil
	}
	meta, exitRec, alive, _ := Inspect(runDir)
	if exitRec != nil && !alive {
		return nil
	}
	_ = writeAtomicFile(filepath.Join(runDir, cancelFileName), []byte("cancel\n"), 0o600)

	// If supervisor is alive, give it first crack at terminating its own direct child cleanly
	// via cancel.req so we never risk signalling a recycled PID.
	deadline := time.Now().Add(cancelWaitPeriod)
	for time.Now().Before(deadline) {
		curMeta, curExit, curAlive, _ := Inspect(runDir)
		if curMeta != nil {
			meta = curMeta
		}
		if !curAlive && (curExit != nil || meta == nil || meta.ChildPID <= 0 || !isProcessAlive(meta.ChildPID)) {
			return nil
		}
		if !curAlive && meta != nil && meta.ChildPID > 0 && isProcessAlive(meta.ChildPID) {
			// Supervisor already died without killing child: clean up child group directly.
			_ = killManagedProcessGroup(meta.ChildPID)
		}
		time.Sleep(50 * time.Millisecond)
	}

	// Escalate to force-kill if still alive after graceful wait.
	meta, _, alive, _ = Inspect(runDir)
	if meta != nil && meta.ChildPID > 0 && isProcessAlive(meta.ChildPID) {
		_ = forceKillManagedProcessGroup(meta.ChildPID)
	}
	forceDeadline := time.Now().Add(forceKillWaitPeriod)
	for time.Now().Before(forceDeadline) {
		curMeta, curExit, curAlive, _ := Inspect(runDir)
		if curMeta != nil {
			meta = curMeta
		}
		if !curAlive && (curExit != nil || meta == nil || meta.ChildPID <= 0 || !isProcessAlive(meta.ChildPID)) {
			return nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	if alive || (meta != nil && meta.ChildPID > 0 && isProcessAlive(meta.ChildPID)) {
		return fmt.Errorf("detached process did not exit after cancel")
	}
	return nil
}

// CancelMatching cancels all live detached runs (including orphaned children) under rootDir whose Meta matches.
func CancelMatching(rootDir string, match func(Meta) bool) int {
	if strings.TrimSpace(rootDir) == "" || match == nil {
		return 0
	}
	entries, err := os.ReadDir(rootDir)
	if err != nil {
		return 0
	}
	cancelled := 0
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		runDir := filepath.Join(rootDir, entry.Name())
		candidates := []string{runDir, filepath.Join(runDir, "exec")}
		for _, candidate := range candidates {
			meta, exitRec, alive, _ := Inspect(candidate)
			if meta == nil || exitRec != nil {
				continue
			}
			childAlive := meta.ChildPID > 0 && isProcessAlive(meta.ChildPID)
			if !alive && !childAlive {
				continue
			}
			if match(*meta) {
				_ = Cancel(candidate)
				cancelled++
			}
		}
	}
	return cancelled
}

// CleanupDir removes a completed or abandoned run directory.
func CleanupDir(runDir string) {
	if strings.TrimSpace(runDir) == "" {
		return
	}
	_ = os.RemoveAll(runDir)
}

// PruneStale removes abandoned incomplete run directories (no live supervisor and no unconsumed exit.json)
// older than maxAge. Completed unconsumed runs (with exit.json) are preserved until consumed by their owner.
func PruneStale(rootDir string, maxAge time.Duration) {
	if strings.TrimSpace(rootDir) == "" || maxAge <= 0 {
		return
	}
	entries, err := os.ReadDir(rootDir)
	if err != nil {
		return
	}
	cutoff := time.Now().Add(-maxAge)
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		info, infoErr := entry.Info()
		if infoErr != nil || info.ModTime().After(cutoff) {
			continue
		}
		dir := filepath.Join(rootDir, entry.Name())
		metaDirect, exitDirect, aliveDirect, _ := Inspect(dir)
		metaExec, exitExec, aliveExec, _ := Inspect(filepath.Join(dir, "exec"))
		if aliveDirect || aliveExec || exitDirect != nil || exitExec != nil {
			continue
		}
		if (metaDirect != nil && metaDirect.ChildPID > 0 && isProcessAlive(metaDirect.ChildPID)) ||
			(metaExec != nil && metaExec.ChildPID > 0 && isProcessAlive(metaExec.ChildPID)) {
			continue
		}
		_ = os.RemoveAll(dir)
	}
}
