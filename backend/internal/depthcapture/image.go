package depthcapture

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// CaptureImageDepth extracts a normalized single-image depth PNG using the installed local depth runtime.
func (s *Service) CaptureImageDepth(ctx context.Context, imagePath, outPath string) (ImageDepthResult, error) {
	if s == nil {
		return ImageDepthResult{}, errors.New("深度处理服务未初始化")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return ImageDepthResult{}, err
	}
	if !Supported(s.goos, s.goarch) {
		return ImageDepthResult{}, ErrUnsupportedOS
	}
	src := strings.TrimSpace(imagePath)
	dst := strings.TrimSpace(outPath)
	if src == "" || dst == "" {
		return ImageDepthResult{}, errors.New("输入图片和输出路径不能为空")
	}
	if s.stat(src) != nil {
		return ImageDepthResult{}, fmt.Errorf("找不到输入图片：%s", src)
	}
	choice, err := ChooseDevice(s.goos, s.goarch)
	if err != nil {
		return ImageDepthResult{}, err
	}
	platform := PlatformID(s.goos)
	python, toolDir, modelRuntime, err := s.resolveRuntime(ctx, nil, platform, choice.Variant)
	if err != nil {
		return ImageDepthResult{}, err
	}
	started := time.Now()
	result, err := s.runImage(ctx, python, toolDir, modelRuntime, choice.Device, src, dst)
	if err != nil {
		return ImageDepthResult{}, err
	}
	if result.ProcessingMs <= 0 {
		result.ProcessingMs = time.Since(started).Milliseconds()
	}
	if strings.TrimSpace(result.OutputPath) == "" {
		result.OutputPath = dst
	}
	return result, nil
}

func runImageCommand(ctx context.Context, python, toolDir, modelRuntime, device, imagePath, outPath, goos string, configure func(*exec.Cmd)) (ImageDepthResult, error) {
	return runImageCommandWithScriptDir(ctx, python, toolDir, "", modelRuntime, device, imagePath, outPath, goos, configure)
}

func runImageCommandWithScriptDir(ctx context.Context, python, toolDir, scriptDir, modelRuntime, device, imagePath, outPath, goos string, configure func(*exec.Cmd)) (ImageDepthResult, error) {
	if dir := filepath.Dir(outPath); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return ImageDepthResult{}, fmt.Errorf("创建深度输出目录失败: %w", err)
		}
	}
	args := []string{
		"-m", "depth_capture",
		"--image", imagePath,
		"--output", outPath,
		"--runtime-dir", modelRuntime,
		"--backend", backendForDevice(device),
		"--device", device,
		"--input-size", "392",
		"--max-resolution", "1024",
	}
	var lines []string
	err := executeDepthCommandWithScriptDir(ctx, python, args, toolDir, scriptDir, goos, func(line string) {
		lines = append(lines, line)
	}, configure)
	if err != nil {
		return ImageDepthResult{}, errors.New(workerFailureSummary(err.Error()))
	}
	info, statErr := os.Stat(outPath)
	if statErr != nil || info.Size() <= 0 {
		return ImageDepthResult{}, ErrEmptyPreview
	}

	var parsed struct {
		Width   int     `json:"width"`
		Height  int     `json:"height"`
		Backend string  `json:"backend"`
		Device  string  `json:"device"`
		Seconds float64 `json:"seconds"`
	}
	rawJSON := strings.TrimSpace(strings.Join(lines, "\n"))
	if idx := strings.LastIndex(rawJSON, "{"); idx >= 0 {
		_ = json.Unmarshal([]byte(rawJSON[idx:]), &parsed)
	}
	return ImageDepthResult{
		OutputPath:   outPath,
		Width:        parsed.Width,
		Height:       parsed.Height,
		Backend:      parsed.Backend,
		Device:       parsed.Device,
		ProcessingMs: int64(parsed.Seconds * 1000),
	}, nil
}
