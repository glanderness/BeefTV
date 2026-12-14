package depthcapture

import (
	"context"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/model"
)

func (s *Service) Process(ctx context.Context, task *model.Task) error {
	if task == nil {
		return ErrBadInput
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if !Supported(s.goos, s.goarch) {
		return s.failUnlessCanceled(ctx, task, stageUnavailable, ErrUnsupportedOS.Error())
	}
	input, err := ParseInput(task.InputJSON)
	if err != nil {
		return s.failUnlessCanceled(ctx, task, stageFailed, err.Error())
	}
	if s.media == nil {
		return s.failUnlessCanceled(ctx, task, stageFailed, ErrMissingVideo.Error())
	}
	resource, reader, err := s.media.Open(task.UserID, input.ResourceID)
	if err != nil || resource == nil || reader == nil {
		return s.failUnlessCanceled(ctx, task, stageFailed, ErrMissingVideo.Error())
	}
	defer reader.Close()
	if !strings.HasPrefix(resource.MimeType, "video/") {
		return s.failUnlessCanceled(ctx, task, stageFailed, ErrNotVideo.Error())
	}
	if OverDuration(resource.DurationMs) {
		return s.failUnlessCanceled(ctx, task, stageTooLong, ErrTooLong.Error())
	}
	started := time.Now()
	platform := PlatformID(s.goos)
	choice, err := ChooseDevice(s.goos, s.goarch)
	if err != nil {
		return s.failUnlessCanceled(ctx, task, stageUnavailable, err.Error())
	}
	python, toolDir, modelRuntime, err := s.resolveRuntime(ctx, task, platform, choice.Variant)
	if err != nil {
		return s.failUnlessCanceled(ctx, task, stageComponent, err.Error())
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := s.progress(task, "准备视频", 8); err != nil {
		return err
	}
	workDir, err := s.mkdirTemp("", "beeftv-depth-*")
	if err != nil {
		return s.failUnlessCanceled(ctx, task, stageFailed, ErrTempDir.Error())
	}
	defer os.RemoveAll(workDir)
	inputPath := filepath.Join(workDir, "input.mp4")
	inputFile, err := os.OpenFile(inputPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return s.failUnlessCanceled(ctx, task, stageFailed, ErrPrepareInput.Error())
	}
	_, copyErr := io.Copy(inputFile, reader)
	closeErr := inputFile.Close()
	if copyErr != nil || closeErr != nil {
		return s.failUnlessCanceled(ctx, task, stageFailed, ErrReadInput.Error())
	}
	outputDir := filepath.Join(workDir, "output")
	if err := os.MkdirAll(outputDir, 0o700); err != nil {
		return s.failUnlessCanceled(ctx, task, stageFailed, ErrPrepareOutput.Error())
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := s.progress(task, "加载深度模型", 15); err != nil {
		return err
	}
	runErr := s.run(ctx, python, toolDir, modelRuntime, choice.Device, inputPath, outputDir, func(line string) {
		switch {
		case strings.Contains(line, "[2/3]"):
			_ = s.progress(task, "分析视频", 35)
		case strings.Contains(line, "[3/3]"):
			_ = s.progress(task, "生成结果视频", 82)
		}
	})
	if runErr != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return s.fail(task, stageFailed, workerFailureSummary(runErr.Error()))
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	matches, _ := filepath.Glob(filepath.Join(outputDir, "*_depth_preview.mp4"))
	if len(matches) != 1 {
		return s.failUnlessCanceled(ctx, task, stageOutput, ErrNoPreview.Error())
	}
	if err := s.progress(task, "保存到素材库", 92); err != nil {
		return err
	}
	preview := matches[0]
	if previewInfo, statErr := os.Stat(preview); statErr != nil {
		return s.failUnlessCanceled(ctx, task, stageOutput, ErrOpenPreview.Error())
	} else if previewInfo.Size() <= 0 {
		return s.failUnlessCanceled(ctx, task, stageOutput, ErrEmptyPreview.Error())
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	facts, err := s.probeOutput(ctx, preview)
	if err != nil || !facts.HasVideo || facts.Width <= 0 || facts.Height <= 0 || facts.DurationMs <= 0 {
		return s.failUnlessCanceled(ctx, task, stageOutput, "无法读取深度结果视频的实际尺寸和时长")
	}
	// 补帧会替换预览文件；Windows 不允许替换仍被打开的文件，所以补帧完成后才打开。
	if facts.FPS > 0 && facts.FPS < 29.95 && ensureMinimumPreviewFPS(ctx, preview, s.configure) == nil {
		if conformed, probeErr := s.probeOutput(ctx, preview); probeErr == nil && conformed.HasVideo && conformed.Width > 0 && conformed.Height > 0 && conformed.DurationMs > 0 {
			facts = conformed
		}
	}
	file, err := os.Open(preview)
	if err != nil {
		return s.failUnlessCanceled(ctx, task, stageOutput, ErrOpenPreview.Error())
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || info.Size() <= 0 {
		return s.failUnlessCanceled(ctx, task, stageOutput, ErrEmptyPreview.Error())
	}
	stored, err := s.media.SaveVideo(task.UserID, OutputName, info.Size(), facts.Width, facts.Height, facts.DurationMs, file, "depth:"+task.ID)
	if err != nil {
		return s.failUnlessCanceled(ctx, task, stageSave, err.Error())
	}
	runtimeVersion := "v1"
	if s.goos == "windows" {
		runtimeVersion = "v3"
	}
	result := Result{
		ResourceID:     stored.ID,
		FileName:       OutputName,
		Size:           stored.Size,
		DurationMs:     stored.DurationMs,
		Width:          stored.Width,
		Height:         stored.Height,
		FPS:            facts.FPS,
		Device:         choice.Device,
		FallbackReason: choice.FallbackReason,
		RuntimeVersion: runtimeVersion,
		ProcessingMs:   time.Since(started).Milliseconds(),
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if s.tasks == nil {
		return nil
	}
	return s.tasks.Complete(task, result)
}

func ensureMinimumPreviewFPS(ctx context.Context, previewPath string, configure func(*exec.Cmd)) error {
	ffmpeg, err := mediatools.ResolveFFmpeg()
	if err != nil {
		return err
	}
	conformedPath := previewPath + ".30fps.mp4"
	cmdArgs := []string{"-y", "-hide_banner", "-loglevel", "error", "-i", previewPath, "-r", "30", "-an"}
	cmdArgs = append(cmdArgs, mediatools.PreferredH264VideoArgs(ffmpeg, "", "18", "6M", "10M")...)
	cmdArgs = append(cmdArgs, "-movflags", "+faststart", conformedPath)
	cmd := exec.CommandContext(ctx, ffmpeg, cmdArgs...)
	if configure != nil {
		configure(cmd)
	} else {
		configureDepthCommand(cmd)
	}
	if err := cmd.Run(); err != nil {
		_ = os.Remove(conformedPath)
		return err
	}
	if err := os.Rename(conformedPath, previewPath); err != nil {
		_ = os.Remove(conformedPath)
		return err
	}
	return nil
}
