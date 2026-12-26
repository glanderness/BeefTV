package task

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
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

func failCloudTimelineTask(repo *repository.Repository, logInfo func(userID, taskID, msg, extra string), task *model.Task, stage, diagStage, message string) error {
	if task != nil {
		task.FailureDiagnostics = generation.SanitizeTaskDiagnostics(&model.TaskFailureDiagnostics{
			Source:          "upstream_response",
			Stage:           diagStage,
			ExecutionResult: "failed",
			Summary:         generation.DiagnosticSummary(message),
			CapturedAt:      time.Now().UTC().Format(time.RFC3339Nano),
		})
	}
	return FailTimelineTask(repo, logInfo, task, stage, message)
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
		return failCloudTimelineTask(repo, logInfo, task, "渲染失败", "cloud_render", "网页版云端合成服务未配置")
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
			return failCloudTimelineTask(repo, logInfo, task, "渲染超时", "cloud_render", TaskTimeoutMessage(task.Type))
		}
		return failCloudTimelineTask(repo, logInfo, task, "渲染失败", "cloud_render", err.Error())
	}
	if resource == nil {
		return failCloudTimelineTask(repo, logInfo, task, "渲染失败", "cloud_render", "保存云端渲染产物失败")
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
		return failCloudTimelineTask(repo, logInfo, task, "渲染失败", "cloud_render", "渲染结果序列化失败")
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
		return failCloudTimelineTask(repo, logInfo, task, "转写失败", "cloud_transcription", "网页版云端语音转写服务未配置")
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
		return failCloudTimelineTask(repo, logInfo, task, "转写失败", "cloud_transcription", err.Error())
	}
	payload, err := json.Marshal(result)
	if err != nil {
		return failCloudTimelineTask(repo, logInfo, task, "转写失败", "cloud_transcription", "转写结果序列化失败")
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
