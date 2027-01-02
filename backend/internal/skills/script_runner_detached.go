package skills

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"infinite-canvas/backend/internal/detachedexec"
	"infinite-canvas/backend/internal/kernel"
)

func detachedSkillRunDir(dataDir, userID, detachKey string) string {
	if strings.TrimSpace(dataDir) == "" || strings.TrimSpace(detachKey) == "" {
		return ""
	}
	return detachedexec.KeyDir(filepath.Join(dataDir, "detached-runs"), "skill", strings.TrimSpace(userID)+"\x00"+strings.TrimSpace(detachKey))
}

// CleanupDetachedSkillRun deletes the detached run directory after the caller has durably committed results.
func CleanupDetachedSkillRun(dataDir, userID, detachKey string) {
	runDir := detachedSkillRunDir(dataDir, userID, detachKey)
	if runDir != "" {
		detachedexec.CleanupDir(runDir)
	}
}

// CollectDetachedSkillResult returns a finished detached skill result from disk if exit.json already exists.
func CollectDetachedSkillResult(dataDir, userID, detachKey, canvasID, proposalID string, useOutputDir bool) (*ScriptRunResult, bool) {
	runDir := detachedSkillRunDir(dataDir, userID, detachKey)
	if runDir == "" {
		return nil, false
	}
	res, ok := detachedexec.ReadCompleted(runDir)
	if !ok || res == nil {
		return nil, false
	}
	var outputDir string
	if useOutputDir {
		outputDir = OutputDirForRun(dataDir, canvasID, proposalID)
	}
	return buildDetachedSkillResult(res, outputDir), true
}

// IsDetachedSkillRunOrphaned reports true when the detached run directory is gone or its
// supervisor exited without producing exit.json.
func IsDetachedSkillRunOrphaned(dataDir, userID, detachKey string) bool {
	runDir := detachedSkillRunDir(dataDir, userID, detachKey)
	if runDir == "" {
		return false
	}
	_, exitRec, alive, _ := detachedexec.Inspect(runDir)
	return !alive && exitRec == nil
}

func buildDetachedSkillResult(res *detachedexec.Result, outputDir string) *ScriptRunResult {
	stdoutText := strings.ToValidUTF8(string(res.Stdout), "\uFFFD")
	if res.StdoutTruncated {
		stdoutText += ScriptOutputTruncNotice
	}
	stderrText := strings.ToValidUTF8(string(res.Stderr), "\uFFFD")
	if res.StderrTruncated {
		stderrText += ScriptOutputTruncNotice
	}
	return &ScriptRunResult{
		ExitCode:        res.ExitCode,
		TimedOut:        res.TimedOut,
		Cancelled:       res.Cancelled,
		DurationMs:      res.DurationMs,
		Stdout:          stdoutText,
		Stderr:          stderrText,
		StdoutTruncated: res.StdoutTruncated,
		StderrTruncated: res.StderrTruncated,
		OutputFiles:     collectOutputFiles(outputDir),
	}
}

func (s *Service) executeDetachedSkillScript(
	ctx context.Context,
	userID string,
	req ScriptRunRequest,
	validated *ValidatedScriptRun,
	bundledNodePath string,
) (*ScriptRunResult, error) {
	detachedRoot := filepath.Join(s.dataDir, "detached-runs")
	detachedexec.PruneStale(detachedRoot, 24*time.Hour)
	runDir := detachedSkillRunDir(s.dataDir, userID, req.DetachKey)

	var outputDir string
	if validated.UseOutputDir && strings.TrimSpace(s.dataDir) != "" {
		runKey := sanitizePathSegment(req.ProposalID)
		if runKey == "" {
			runKey = sanitizePathSegment(req.DetachKey)
		}
		if runKey == "" {
			var b [8]byte
			_, _ = rand.Read(b[:])
			runKey = "run-" + hex.EncodeToString(b[:])
		}
		canvasKey := sanitizePathSegment(req.CanvasID)
		if canvasKey == "" {
			canvasKey = "workspace"
		}
		outputDir = filepath.Join(s.dataDir, "workspace-outputs", canvasKey, runKey)
		if err := os.MkdirAll(outputDir, 0o700); err != nil {
			return nil, kernel.WrapAppError(500, "无法准备脚本输出目录", err)
		}
	}

	var spec detachedexec.Spec
	var stdinBytes []byte
	if !detachedexec.HasMarker(runDir) {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		sandboxDir := filepath.Join(runDir, "sandbox")
		skillDir := filepath.Join(sandboxDir, "skill")
		homeDir := filepath.Join(sandboxDir, "home")
		tmpSubDir := filepath.Join(sandboxDir, "tmp")
		for _, dir := range []string{skillDir, homeDir, tmpSubDir} {
			if err := os.MkdirAll(dir, 0o700); err != nil {
				return nil, kernel.WrapAppError(500, "无法准备脚本隔离运行目录", err)
			}
		}
		if err := s.extractVerifiedSkillPackage(validated.Version, validated.Files, skillDir); err != nil {
			detachedexec.CleanupDir(runDir)
			return nil, err
		}
		argv := make([]string, 0, len(validated.PrefixArgs)+1+len(validated.Args))
		argv = append(argv, validated.PrefixArgs...)
		argv = append(argv, filepath.FromSlash(validated.ScriptPath))
		argv = append(argv, validated.Args...)
		spec = detachedexec.Spec{
			Command:        validated.InterpreterPath,
			Args:           argv,
			Dir:            skillDir,
			Env:            BuildCleanScriptEnv(homeDir, tmpSubDir, outputDir, bundledNodePath, runtime.GOOS),
			TimeoutSec:     validated.TimeoutSec,
			MaxStdoutBytes: MaxScriptOutputBytes,
			MaxStderrBytes: MaxScriptOutputBytes,
			Tags: detachedexec.Tags{
				Kind:      "skill",
				CanvasID:  strings.TrimSpace(req.CanvasID),
				SessionID: strings.TrimSpace(req.SessionID),
				TurnID:    strings.TrimSpace(req.TurnID),
				OpID:      strings.TrimSpace(req.DetachKey),
			},
		}
		if validated.Stdin != "" {
			stdinBytes = []byte(validated.Stdin)
		}
	}

	runID := s.registerActiveScriptRun(req.CanvasID, req.SessionID, req.TurnID, func() {
		_ = detachedexec.Cancel(runDir)
	})
	defer s.unregisterActiveScriptRun(runID)

	res, err := detachedexec.StartOrAttach(ctx, runDir, spec, detachedexec.AttachOptions{
		Stdin: stdinBytes,
	})
	if err != nil {
		if errors.Is(err, detachedexec.ErrDetached) {
			return nil, detachedexec.ErrDetached
		}
		if errors.Is(err, detachedexec.ErrSupervisorDied) {
			detachedexec.CleanupDir(runDir)
			return nil, kernel.NewAppError(500, "脚本独立执行进程意外退出，请重新运行")
		}
		if !detachedexec.HasMarker(runDir) {
			detachedexec.CleanupDir(runDir)
		}
		return nil, kernel.WrapAppError(500, "启动或续接脚本执行失败", err)
	}

	// NOTE: Do NOT call CleanupDir(runDir) here before the caller commits the result
	// into SQLite; callers invoke CleanupDetachedSkillRun after DB commit succeeds.
	if res.StartError != "" {
		detachedexec.CleanupDir(runDir)
		return nil, kernel.WrapAppError(500, "脚本启动失败", errors.New(res.StartError))
	}

	return buildDetachedSkillResult(res, outputDir), nil
}
