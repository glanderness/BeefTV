package depthcapture

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"
)

func runCommand(ctx context.Context, python, toolDir, modelRuntime, device, inputPath, outputDir, goos string, onLine func(string), configure func(*exec.Cmd)) error {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return err
		}
	}
	backend := "pytorch"
	if device == "directml" {
		backend = "onnx"
	}
	command := exec.CommandContext(ctx, python, "-m", "depth_capture", inputPath,
		"--output-dir", outputDir, "--runtime-dir", modelRuntime, "--backend", backend, "--device", device,
		"--input-size", "280", "--max-resolution", "960", "--output-resolution", "source",
		"--max-seconds", "15", "--low-percentile", "2", "--high-percentile", "98", "--gamma", "1.25")
	command.Dir = toolDir
	command.Env = WorkerEnvForPlatform(toolDir, goos)
	if configure != nil {
		configure(command)
	} else {
		configureDepthCommand(command)
	}
	stdout, err := command.StdoutPipe()
	if err != nil {
		return fmt.Errorf("无法启动深度处理组件: %w", err)
	}
	var stderr bytes.Buffer
	command.Stderr = &stderr
	if err := command.Start(); err != nil {
		return fmt.Errorf("无法启动深度处理组件: %w", err)
	}
	scanner := bufio.NewScanner(stdout)
	for scanner.Scan() {
		line := scanner.Text()
		if onLine != nil {
			onLine(line)
		}
	}
	scanErr := scanner.Err()
	runErr := command.Wait()
	if scanErr != nil && runErr == nil {
		return scanErr
	}
	if runErr != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		message := strings.TrimSpace(stderr.String())
		if message == "" {
			message = runErr.Error()
		}
		return errors.New(message)
	}
	return nil
}
