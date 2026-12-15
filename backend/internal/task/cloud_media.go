package task

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"io"
	"math"
	"strconv"
	"strings"
	"time"

	localasset "infinite-canvas/backend/internal/asset"
	cw "infinite-canvas/backend/internal/canvasworkflow"
	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const (
	maxCloudImageInputBytes    = int64(128 << 20)
	maxCloudDecodedImagePixels = int64(32 << 20)
)

func cloudTaskProgressUpdater(repo *repository.Repository, task *model.Task) func(string, int) error {
	return func(stage string, percent int) error {
		if repo != nil && task != nil {
			if latest, err := repo.Task(task.ID); err == nil && latest != nil && latest.Status == model.TaskStatusCancelled {
				return context.Canceled
			}
		}
		return UpdateTimelineTaskProgress(repo, task, stage, percent)
	}
}

func cloudJobAcceptedRecorder(repo *repository.Repository, task *model.Task) func(string) error {
	return func(jobID string) error {
		if repo == nil || task == nil || strings.TrimSpace(jobID) == "" {
			return nil
		}
		task.ProviderRequestID = strings.TrimSpace(jobID)
		return repo.UpdateTaskProviderState(task.ID, task.ProviderRequestID, "mps_polling", nil)
	}
}

func runCloudTimelineRender(
	ctx context.Context,
	repo *repository.Repository,
	resources *localasset.Service,
	deliver func(model.Task) error,
	logInfo func(userID, taskID, msg, extra string),
	task *model.Task,
	plan *editing.Plan,
) error {
	backend := resources.CloudMedia()
	if backend == nil {
		return FailTimelineTask(repo, logInfo, task, "渲染失败", "网页版云端合成服务未配置")
	}
	reqID := fmt.Sprintf("beeftv-render:%s:a%d", task.ID, max(1, task.Attempts))
	resource, err := backend.ComposeTimeline(
		ctx,
		task.UserID,
		reqID,
		strings.TrimSpace(task.ProviderRequestID),
		TimelineRenderArtifactIdentity(task.ID),
		plan,
		cloudJobAcceptedRecorder(repo, task),
		cloudTaskProgressUpdater(repo, task),
	)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return err
		}
		if errors.Is(err, context.DeadlineExceeded) {
			return FailTimelineTask(repo, logInfo, task, "渲染超时", TaskTimeoutMessage(task.Type))
		}
		return FailTimelineTask(repo, logInfo, task, "渲染失败", err.Error())
	}
	if resource == nil {
		return FailTimelineTask(repo, logInfo, task, "渲染失败", "保存云端渲染产物失败")
	}
	if err := UpdateTimelineTaskProgress(repo, task, "写入资源…", 92); err != nil {
		return err
	}
	result := TimelineRenderResult{
		Video:       map[string]any{"resourceId": resource.ID, "mimeType": "video/mp4", "fileName": TimelineRenderFileName, "durationMs": resource.DurationMs},
		ResourceID:  resource.ID,
		FileName:    TimelineRenderFileName,
		Size:        resource.Size,
		DurationMs:  resource.DurationMs,
		SubtitleSRT: plan.SubtitleSRT,
	}
	payload, err := json.Marshal(result)
	if err != nil {
		return FailTimelineTask(repo, logInfo, task, "渲染失败", "渲染结果序列化失败")
	}
	task.Status = model.TaskStatusSucceeded
	task.Stage = "渲染完成"
	task.Progress = 100
	task.ResultJSON = string(payload)
	completedAt := time.Now()
	task.CompletedAt = &completedAt
	if err := repo.SaveTaskCompletion(task, model.TaskStatusRunning, nil); err != nil {
		return fmt.Errorf("写入渲染完成态失败: %w", err)
	}
	if deliver != nil {
		if err := deliver(*task); err != nil {
			return fmt.Errorf("云端渲染完成后的素材交付失败：%w", err)
		}
	}
	if logInfo != nil {
		logInfo(task.UserID, task.ID, fmt.Sprintf("云端时间线渲染完成，时长 %.1fs", float64(resource.DurationMs)/1000), "")
	}
	return nil
}

func runCloudTimelineTranscription(
	ctx context.Context,
	repo *repository.Repository,
	resources *localasset.Service,
	logInfo func(userID, taskID, msg, extra string),
	task *model.Task,
	input TimelineTranscriptionInput,
) error {
	backend := resources.CloudMedia()
	if backend == nil {
		return FailTimelineTask(repo, logInfo, task, "转写失败", "网页版云端语音转写服务未配置")
	}
	reqID := fmt.Sprintf("beeftv-asr:%s:a%d", task.ID, max(1, task.Attempts))
	result, err := backend.TranscribeResource(
		ctx,
		task.UserID,
		input.ResourceID,
		input.Language,
		reqID,
		strings.TrimSpace(task.ProviderRequestID),
		cloudJobAcceptedRecorder(repo, task),
		cloudTaskProgressUpdater(repo, task),
	)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return err
		}
		return FailTimelineTask(repo, logInfo, task, "转写失败", err.Error())
	}
	payload, err := json.Marshal(result)
	if err != nil {
		return FailTimelineTask(repo, logInfo, task, "转写失败", "转写结果序列化失败")
	}
	task.Status = model.TaskStatusSucceeded
	task.Stage = "转写完成"
	task.Progress = 100
	task.ResultJSON = string(payload)
	completedAt := time.Now()
	task.CompletedAt = &completedAt
	if err := repo.SaveTaskCompletion(task, model.TaskStatusRunning, nil); err != nil {
		return fmt.Errorf("写入转写完成态失败: %w", err)
	}
	if logInfo != nil {
		logInfo(task.UserID, task.ID, fmt.Sprintf("云端时间线转写完成，段落 %d", len(result.Segments)), "")
	}
	return nil
}

func runCloudCanvasMedia(
	ctx context.Context,
	repo *repository.Repository,
	resources *localasset.Service,
	deliver func(model.Task) error,
	logFn func(userID, taskID, level, msg, payload string) error,
	logInfo func(userID, taskID, msg, extra string),
	task *model.Task,
	input CanvasMediaInput,
) error {
	if cw.IsReplacementLocalOperation(input.Node.OperationID) {
		return FailTimelineTask(repo, logInfo, task, "处理失败", "网页版暂不支持本地人物替换合成，请在桌面端使用")
	}
	var (
		resource *model.Resource
		err      error
	)
	switch input.Node.OperationID {
	case "video.crop":
		return FailTimelineTask(repo, logInfo, task, "处理失败", "网页版暂不支持视频画面裁切，请在桌面端使用")
	case "video.frame":
		return FailTimelineTask(repo, logInfo, task, "处理失败", "网页版请在画布节点中直接使用浏览器截帧")
	case "video.audio":
		backend := resources.CloudMedia()
		if backend == nil {
			return FailTimelineTask(repo, logInfo, task, "处理失败", "网页版云端媒体处理服务未配置")
		}
		reqID := fmt.Sprintf("%s:a%d", task.ID, max(1, task.Attempts))
		resource, err = backend.ExtractVideoAudioOnly(
			ctx,
			task.UserID,
			input.ResourceID,
			reqID,
			strings.TrimSpace(task.ProviderRequestID),
			task.ID+":0",
			cloudJobAcceptedRecorder(repo, task),
			cloudTaskProgressUpdater(repo, task),
		)
	case "image.crop", "image.resize":
		resource, err = resources.WithContext(ctx).RecoverOwned(task.UserID, task.ID+":0", func() (localasset.RecoveredArtifact, error) {
			return runPureGoCloudImageOp(ctx, resources, task.UserID, input)
		})
	default:
		return FailTimelineTask(repo, logInfo, task, "处理失败", "网页版暂不支持该画布媒体处理")
	}
	if handled, handleErr := finishCanvasMediaFailure(ctx, repo, logInfo, task, "处理失败", err); handled {
		return handleErr
	}
	if resource == nil {
		return FailTimelineTask(repo, logInfo, task, "处理失败", "云端媒体处理未返回有效产物")
	}
	value := map[string]any{
		"resourceId": resource.ID,
		"mimeType":   resource.MimeType,
		"width":      resource.Width,
		"height":     resource.Height,
		"durationMs": resource.DurationMs,
	}
	payload, err := json.Marshal(map[string]any{input.Node.MediaType: value, "resourceId": resource.ID})
	if err != nil {
		return err
	}
	task.Status = model.TaskStatusSucceeded
	task.Stage = "处理完成"
	task.Progress = 100
	task.ResultJSON = string(payload)
	now := time.Now()
	task.CompletedAt = &now
	if err := repo.SaveTaskCompletion(task, model.TaskStatusRunning, nil); err != nil {
		return err
	}
	if deliver != nil {
		if err := deliver(*task); err != nil && logFn != nil {
			_ = logFn(task.UserID, task.ID, "error", "媒体处理成功但交付待恢复", err.Error())
		}
	}
	return nil
}

func runPureGoCloudImageOp(ctx context.Context, resources *localasset.Service, userID string, input CanvasMediaInput) (localasset.RecoveredArtifact, error) {
	_, body, _, err := resources.CloudOpenStream(ctx, userID, input.ResourceID, maxCloudImageInputBytes)
	if err != nil {
		return localasset.RecoveredArtifact{}, err
	}
	defer body.Close()

	raw, err := io.ReadAll(io.LimitReader(body, maxCloudImageInputBytes+1))
	if err != nil {
		return localasset.RecoveredArtifact{}, fmt.Errorf("读取原图失败：%w", err)
	}
	if int64(len(raw)) > maxCloudImageInputBytes {
		return localasset.RecoveredArtifact{}, fmt.Errorf("原图大小超过允许上限")
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		return localasset.RecoveredArtifact{}, fmt.Errorf("无法解析原图尺寸：%w", err)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > maxCloudDecodedImagePixels {
		return localasset.RecoveredArtifact{}, fmt.Errorf("原图像素尺寸超出允许上限")
	}

	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return localasset.RecoveredArtifact{}, fmt.Errorf("无法解码原图：%w", err)
	}
	bounds := src.Bounds()
	srcW, srcH := bounds.Dx(), bounds.Dy()
	if srcW <= 0 || srcH <= 0 {
		return localasset.RecoveredArtifact{}, fmt.Errorf("图片尺寸无效")
	}

	var outImg image.Image
	switch input.Node.OperationID {
	case "image.crop":
		rx, _ := nodeFloat(input.Node.Config["x"])
		ry, _ := nodeFloat(input.Node.Config["y"])
		rw, _ := nodeFloat(input.Node.Config["width"])
		rh, _ := nodeFloat(input.Node.Config["height"])
		x0 := max(0, int(rx*float64(srcW)))
		y0 := max(0, int(ry*float64(srcH)))
		cwPx := max(1, int(math.Ceil(rw*float64(srcW))))
		chPx := max(1, int(math.Ceil(rh*float64(srcH))))
		x1 := min(srcW, x0+cwPx)
		y1 := min(srcH, y0+chPx)
		if x1 <= x0 || y1 <= y0 {
			return localasset.RecoveredArtifact{}, fmt.Errorf("裁切区域无效")
		}
		dst := image.NewNRGBA(image.Rect(0, 0, x1-x0, y1-y0))
		draw.Copy(dst, image.Point{}, src, image.Rect(bounds.Min.X+x0, bounds.Min.Y+y0, bounds.Min.X+x1, bounds.Min.Y+y1), draw.Src, nil)
		outImg = dst
	case "image.resize":
		edgeVal, _ := nodeFloat(input.Node.Config["longEdge"])
		edge := int(edgeVal)
		w, h := edge, max(1, int(math.Round(float64(srcH)*float64(edge)/float64(srcW))))
		if srcH > srcW {
			h = edge
			w = max(1, int(math.Round(float64(srcW)*float64(edge)/float64(srcH))))
		}
		var scaler draw.Interpolator = draw.BiLinear
		switch input.Node.Config["algorithm"] {
		case "high":
			scaler = draw.CatmullRom
		case "nearest":
			scaler = draw.NearestNeighbor
		}
		dst := image.NewNRGBA(image.Rect(0, 0, w, h))
		scaler.Scale(dst, dst.Rect, src, bounds, draw.Src, nil)
		outImg = dst
	default:
		return localasset.RecoveredArtifact{}, fmt.Errorf("不支持的图片处理")
	}

	var buf bytes.Buffer
	if err := png.Encode(&buf, outImg); err != nil {
		return localasset.RecoveredArtifact{}, err
	}
	b := outImg.Bounds()
	return localasset.RecoveredArtifact{
		Kind:     "image",
		FileName: "canvas-process.png",
		MimeType: "image/png",
		Size:     int64(buf.Len()),
		Width:    b.Dx(),
		Height:   b.Dy(),
		Body:     bytes.NewReader(buf.Bytes()),
	}, nil
}

func nodeFloat(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, !math.IsNaN(n) && !math.IsInf(n, 0)
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(n), 64)
		return f, err == nil
	default:
		return 0, false
	}
}
