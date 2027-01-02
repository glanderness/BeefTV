package editing

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"infinite-canvas/backend/internal/detachedexec"
	"infinite-canvas/backend/internal/mediatools"
)

const (
	detachedRenderDefaultTimeout = 60 * 60 // 60 minutes cap when caller has no deadline
)

// DetachedRoot returns the detached execution directory for a workspace dataDir.
func DetachedRoot(dataDir string) string {
	if strings.TrimSpace(dataDir) == "" {
		return ""
	}
	return filepath.Join(dataDir, "detached-runs")
}

// CancelDetachedRenderInDataDir stops any detached render under dataDir for taskID.
func CancelDetachedRenderInDataDir(dataDir, taskID string) {
	CancelDetachedRender(DetachedRoot(dataDir), taskID)
}

// CancelDetachedRender stops any detached FFmpeg render running for taskID across restarts.
// Only deletes baseDir after the detached process has confirmed exit.
func CancelDetachedRender(detachedRoot, taskID string) {
	if strings.TrimSpace(detachedRoot) == "" || strings.TrimSpace(taskID) == "" {
		return
	}
	baseDir := detachedexec.KeyDir(detachedRoot, "render", strings.TrimSpace(taskID))
	execDir := filepath.Join(baseDir, "exec")
	if err := detachedexec.Cancel(execDir); err == nil {
		detachedexec.CleanupDir(baseDir)
	}
}

func (r *Renderer) renderDetached(ctx context.Context, plan *Plan, progress Progress) (RenderedOutput, func(), error) {
	detachedexec.PruneStale(r.DetachedRoot, 24*time.Hour)
	baseDir := detachedexec.KeyDir(r.DetachedRoot, "render", strings.TrimSpace(r.DetachedKey))
	workDir := filepath.Join(baseDir, "work")
	execDir := filepath.Join(baseDir, "exec")
	target := filepath.Join(workDir, renderOutputName)

	cleanup := func() { detachedexec.CleanupDir(baseDir) }
	fail := func(err error) (RenderedOutput, func(), error) {
		cleanup()
		return RenderedOutput{}, nil, err
	}

	var spec detachedexec.Spec
	if !detachedexec.HasMarker(execDir) {
		ffmpegBin, err := r.ffmpegBinary()
		if err != nil {
			return RenderedOutput{}, nil, err
		}
		if err := reportProgress(progress, "准备媒体…", 10); err != nil {
			return RenderedOutput{}, nil, err
		}
		// Clean any interrupted partial staging before starting fresh.
		detachedexec.CleanupDir(baseDir)
		files, err := r.materializeIntoDir(ctx, plan, workDir)
		if err != nil {
			return fail(err)
		}
		facts := map[string]SourceFacts{}
		for sourceID, path := range files {
			fact, probeErr := Probe(ctx, path)
			if probeErr != nil {
				return fail(probeErr)
			}
			facts[sourceID] = fact
		}
		if err := ApplySourceFacts(plan, facts); err != nil {
			return fail(err)
		}
		if plan.SubtitleSRT != "" {
			if err := os.WriteFile(filepath.Join(workDir, SubtitleFileName), []byte(plan.SubtitleSRT), 0o600); err != nil {
				return fail(fmt.Errorf("写入字幕文件失败"))
			}
		}
		hasFilterListing := mediatools.SupportsFFmpegFilter(ffmpegBin, "null")
		if hasFilterListing && !mediatools.SupportsH264Encode(ffmpegBin) {
			return fail(fmt.Errorf("本机媒体编码器缺少 H.264 视频编码支持"))
		}
		if hasFilterListing {
			if err := validatePlanFFmpegFilters(ffmpegBin, *plan); err != nil {
				return fail(err)
			}
		}
		encodeOpts := EncodeOptions{
			VideoCodecArgs:    mediatools.PreferredH264VideoArgs(ffmpegBin, "veryfast", "23", "6M", "10M"),
			ProtocolWhitelist: "file,pipe",
			ProgressPipe:      "pipe:1",
			DisableLoudnorm:   hasFilterListing && !mediatools.SupportsFFmpegFilter(ffmpegBin, "loudnorm"),
		}
		if plan.Output.BurnSubtitles && plan.SubtitleSRT != "" && hasFilterListing && !mediatools.SupportsFFmpegFilter(ffmpegBin, "subtitles") {
			overlays, overlayErr := RasterizeSubtitleOverlays(workDir, *plan)
			if overlayErr != nil {
				return fail(overlayErr)
			}
			encodeOpts.SubtitleOverlays = overlays
		}
		relFiles := make(map[string]string, len(files))
		for sourceID, path := range files {
			relFiles[sourceID] = filepath.Base(path)
		}
		args := BuildFFmpegArgs(*plan, relFiles, renderOutputName, encodeOpts)
		if len(args) == 0 {
			return fail(fmt.Errorf("无法生成渲染命令"))
		}
		if hasFilterListing {
			args, err = offloadFilterComplexToScript(args, workDir, renderFilterScriptName, mediatools.FilterComplexScriptFlag(ffmpegBin))
			if err != nil {
				return fail(err)
			}
		}
		var deadlineMs int64
		var timeoutSec int
		if deadline, ok := ctx.Deadline(); ok {
			if time.Until(deadline) <= 0 {
				return fail(context.DeadlineExceeded)
			}
			deadlineMs = deadline.UnixMilli()
		} else {
			timeoutSec = detachedRenderDefaultTimeout
		}
		spec = detachedexec.Spec{
			Command:        ffmpegBin,
			Args:           args,
			Dir:            workDir,
			TimeoutSec:     timeoutSec,
			DeadlineUnixMs: deadlineMs,
			// Leave stdout/stderr uncapped on disk so long renders never freeze
			// -progress updates or drop late fatal FFmpeg diagnostics; ffmpegLogTail
			// already bounds in-memory stderr retention to 64 KiB.
			MaxStdoutBytes: 0,
			MaxStderrBytes: 0,
			Tags: detachedexec.Tags{
				Kind:   "timeline_render",
				TaskID: strings.TrimSpace(r.DetachedKey),
			},
		}
		if err := reportProgress(progress, "正在渲染…", renderProgressMin); err != nil {
			return fail(err)
		}
	}

	stallTimeout := defaultRenderStallTimeout
	if r != nil && r.StallTimeout > 0 {
		stallTimeout = r.StallTimeout
	}
	attachCtx, cancelAttach := context.WithCancel(ctx)
	defer cancelAttach()

	var monitor *ffmpegProgressMonitor
	monitor = newFFmpegProgressMonitor(plan.DurationMs, stallTimeout, func(percent int) error {
		return reportProgress(progress, "正在渲染…", percent)
	}, func() {
		// Only kill detached FFmpeg on an actual render stall; DB close or transient
		// progress write errors during shutdown must detach without killing FFmpeg.
		if monitor != nil && monitor.StallError() != nil {
			_ = detachedexec.Cancel(execDir)
		}
		cancelAttach()
	})
	stopWatchdog := monitor.startWatchdog()
	logTail := &ffmpegLogTail{max: ffmpegLogTailMax}

	res, err := detachedexec.StartOrAttach(attachCtx, execDir, spec, detachedexec.AttachOptions{
		OnStdoutChunk: func(chunk []byte) { _, _ = monitor.Write(chunk) },
		OnStderrChunk: func(chunk []byte) { _, _ = logTail.Write(chunk) },
		ShouldDetach:  r.ShouldDetach,
	})
	stopWatchdog()

	if stallErr := monitor.StallError(); stallErr != nil && ctx.Err() == nil {
		_ = detachedexec.Cancel(execDir)
		return fail(stallErr)
	}
	if err != nil {
		if errors.Is(err, detachedexec.ErrDetached) {
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				_ = detachedexec.Cancel(execDir)
				return fail(fmt.Errorf("ffmpeg 渲染超时：%s", ffmpegErrorDetail(logTail.Text(), context.DeadlineExceeded)))
			}
			if r.IsTaskCancelled != nil && r.IsTaskCancelled() {
				_ = detachedexec.Cancel(execDir)
				return fail(context.Canceled)
			}
			if r.ShouldDetach != nil && r.ShouldDetach() {
				return RenderedOutput{}, nil, detachedexec.ErrDetached
			}
			if progressErr := monitor.ProgressError(); progressErr != nil && ctx.Err() == nil {
				// Transient progress write failure (e.g. shutdown DB close): detach cleanly without killing FFmpeg.
				return RenderedOutput{}, nil, detachedexec.ErrDetached
			}
			// App is restarting or shutting down: keep detached FFmpeg alive and preserve workDir.
			return RenderedOutput{}, nil, detachedexec.ErrDetached
		}
		if errors.Is(err, detachedexec.ErrSupervisorDied) {
			return fail(fmt.Errorf("本地渲染独立进程意外退出，请重新渲染"))
		}
		return fail(fmt.Errorf("ffmpeg 渲染启动或续接失败：%w", err))
	}
	if progressErr := monitor.ProgressError(); progressErr != nil && ctx.Err() == nil {
		return RenderedOutput{}, nil, detachedexec.ErrDetached
	}

	output := logTail.Text()
	if output == "" && len(res.Stderr) > 0 {
		_, _ = logTail.Write(res.Stderr)
		output = logTail.Text()
	}
	if res.StartError != "" {
		return fail(fmt.Errorf("ffmpeg 渲染失败：%s", res.StartError))
	}
	if res.TimedOut {
		return fail(fmt.Errorf("ffmpeg 渲染超时：%s", ffmpegErrorDetail(output, context.DeadlineExceeded)))
	}
	if res.Cancelled {
		return fail(context.Canceled)
	}
	if res.ExitCode != 0 || (plan.SubtitleSRT != "" && logTail.FontFailure()) {
		return fail(fmt.Errorf("ffmpeg 渲染失败：%s", ffmpegErrorDetail(output, fmt.Errorf("exit status %d", res.ExitCode))))
	}
	outputFacts, size, err := verifyRenderedOutput(ctx, target, plan)
	if err != nil {
		return fail(err)
	}
	width, height := plan.Output.Width, plan.Output.Height
	if width <= 0 {
		width = DefaultWidth
	}
	if height <= 0 {
		height = DefaultHeight
	}
	return RenderedOutput{
		Path:        target,
		Size:        size,
		Width:       width,
		Height:      height,
		DurationMs:  outputFacts.DurationMs,
		SubtitleSRT: plan.SubtitleSRT,
	}, cleanup, nil
}
