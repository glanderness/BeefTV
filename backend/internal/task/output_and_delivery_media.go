package task

import (
	"encoding/json"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/channelurl"
	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/taskruntime"
)

func SummariesForOutput(tasks []model.Task) []Summary {
	result := make([]Summary, 0, len(tasks))
	for _, task := range tasks {
		result = append(result, SummaryForOutput(task))
	}
	return result
}

func SummaryForOutput(task model.Task) Summary {
	task = CorrectPersistedVODParameterFailure(task)
	task = CorrectPersistedGatewayTimeoutFailure(task)
	errorText, errorCode := taskFailureView(task)
	previewURL, previewKind, previewPosterURL := MediaPreviewWithPoster(task.ResultJSON, task.Type)
	return Summary{
		ID:                        task.ID,
		TraceID:                   task.TraceID,
		ProjectID:                 task.ProjectID,
		ClientOperationID:         task.ClientOperationID,
		Type:                      task.Type,
		Status:                    task.Status,
		Stage:                     task.Stage,
		Progress:                  task.Progress,
		Prompt:                    kernel.TruncateRunes(task.Prompt, 500),
		Operation:                 task.Operation,
		Provider:                  task.Provider,
		Model:                     task.Model,
		ProviderRequestID:         task.ProviderRequestID,
		ProviderCancelStatus:      task.ProviderCancelStatus,
		ProviderCancelError:       task.ProviderCancelError,
		ProviderCancelAttempts:    task.ProviderCancelAttempts,
		ProviderCancelRequestedAt: task.ProviderCancelRequestedAt,
		ProviderCancelledAt:       task.ProviderCancelledAt,
		Error:                     errorText,
		ErrorCode:                 errorCode,
		FailureDiagnostics:        generation.SanitizeTaskDiagnostics(task.FailureDiagnostics),
		PreviewURL:                previewURL,
		PreviewKind:               previewKind,
		PreviewPosterURL:          previewPosterURL,
		Attempts:                  task.Attempts,
		StartedAt:                 task.StartedAt,
		CompletedAt:               task.CompletedAt,
		CreatedAt:                 task.CreatedAt,
		UpdatedAt:                 task.UpdatedAt,
		ClientContext:             ClientContextFromInput(task.InputJSON),
	}
}

func ClientContextFromInput(raw string) *ClientContext {
	var input struct {
		Metadata struct {
			Source          string `json:"source"`
			SceneID         string `json:"sceneId"`
			NodeID          string `json:"nodeId"`
			ConversationID  string `json:"conversationId"`
			MessageID       string `json:"messageId"`
			BatchIndex      int    `json:"batchIndex"`
			BatchCount      int    `json:"batchCount"`
			DomainProjectID string `json:"domainProjectId"`
			ChapterID       string `json:"chapterId"`
			Operation       string `json:"operation"`
			ShotID          string `json:"shotId"`
			WorkflowStepID  string `json:"workflowStepId"`
			ArtifactType    string `json:"artifactType"`
		} `json:"metadata"`
	}
	if json.Unmarshal([]byte(raw), &input) != nil {
		return nil
	}
	metadata := input.Metadata
	ctx := &ClientContext{NodeID: metadata.NodeID}
	if metadata.Source == "director-panorama" && metadata.SceneID != "" {
		ctx.Source = metadata.Source
		ctx.SceneID = metadata.SceneID
		return ctx
	}
	if metadata.Source == "create-page" && metadata.ConversationID != "" && metadata.MessageID != "" {
		ctx.ConversationID = metadata.ConversationID
		ctx.MessageID = metadata.MessageID
		ctx.BatchIndex = metadata.BatchIndex
		ctx.BatchCount = metadata.BatchCount
		return ctx
	}
	if metadata.ShotID != "" && metadata.WorkflowStepID != "" {
		ctx.DomainProjectID = metadata.DomainProjectID
		ctx.ShotID = metadata.ShotID
		ctx.WorkflowStepID = metadata.WorkflowStepID
		ctx.ArtifactType = metadata.ArtifactType
		return ctx
	}
	chapterOperation := ""
	if metadata.Operation == "chapter_character_breakdown" {
		chapterOperation = "characters"
	} else if metadata.Source == "short-drama-chapter-storyboard" {
		chapterOperation = "storyboard"
	}
	if chapterOperation == "" || metadata.DomainProjectID == "" || metadata.ChapterID == "" {
		if ctx.NodeID == "" {
			return nil
		}
		return ctx
	}
	ctx.DomainProjectID = metadata.DomainProjectID
	ctx.ChapterID = metadata.ChapterID
	ctx.ChapterOperation = chapterOperation
	return ctx
}

func MediaPreviewWithPoster(raw string, taskType string) (string, string, string) {
	if strings.TrimSpace(raw) == "" {
		return "", "", ""
	}
	var payload any
	if json.Unmarshal([]byte(raw), &payload) != nil {
		return "", "", ""
	}
	defaultKind := "image"
	lowerType := strings.ToLower(taskType)
	if strings.Contains(lowerType, "video") {
		defaultKind = "video"
	} else if strings.Contains(lowerType, "audio") {
		defaultKind = "audio"
	}
	previewURL, previewKind := findTaskMediaPreview(payload, defaultKind)
	posterURL := findTaskMediaPoster(payload)
	if previewKind == "image" && posterURL == "" {
		posterURL = previewURL
	}
	return previewURL, previewKind, posterURL
}

func findTaskMediaPoster(value any) string {
	switch item := value.(type) {
	case []any:
		for _, child := range item {
			if posterURL := findTaskMediaPoster(child); posterURL != "" {
				return posterURL
			}
		}
	case map[string]any:
		for _, key := range []string{"posterUrl", "posterURL", "thumbnailUrl", "thumbnailURL", "coverUrl", "coverURL", "poster", "thumbnail", "cover"} {
			child, exists := item[key]
			if !exists {
				continue
			}
			if previewURL, previewKind := findTaskMediaPreview(child, "image"); previewURL != "" && previewKind == "image" {
				return previewURL
			}
		}
		for _, child := range item {
			if posterURL := findTaskMediaPoster(child); posterURL != "" {
				return posterURL
			}
		}
	}
	return ""
}

func findTaskMediaPreview(value any, hint string) (string, string) {
	switch item := value.(type) {
	case string:
		text := strings.TrimSpace(item)
		if !assets.IsFileURL(text) && !strings.HasPrefix(text, "http://") && !strings.HasPrefix(text, "https://") {
			return "", ""
		}
		kind := hint
		lower := strings.ToLower(text)
		if strings.Contains(lower, ".mp4") || strings.Contains(lower, ".webm") || strings.Contains(lower, ".mov") {
			kind = "video"
		} else if strings.Contains(lower, ".mp3") || strings.Contains(lower, ".wav") || strings.Contains(lower, ".ogg") || strings.Contains(lower, ".flac") || strings.Contains(lower, ".aac") || strings.Contains(lower, ".m4a") {
			kind = "audio"
		} else if kind != "video" && kind != "audio" {
			kind = "image"
		}
		return text, kind
	case []any:
		for _, child := range item {
			if previewURL, previewKind := findTaskMediaPreview(child, hint); previewURL != "" {
				return previewURL, previewKind
			}
		}
	case map[string]any:
		for _, key := range []string{"images", "image", "video", "audios", "audio", "dataUrl", "url", "resultUrl", "outputUrl"} {
			child, exists := item[key]
			if !exists {
				continue
			}
			childHint := hint
			if key == "video" {
				childHint = "video"
			} else if key == "images" || key == "image" {
				childHint = "image"
			} else if key == "audios" || key == "audio" {
				childHint = "audio"
			}
			if previewURL, previewKind := findTaskMediaPreview(child, childHint); previewURL != "" {
				return previewURL, previewKind
			}
		}
	}
	return "", ""
}

func TaskForOutput(task model.Task) *model.Task {
	task = CorrectPersistedVODParameterFailure(task)
	task = CorrectPersistedGatewayTimeoutFailure(task)
	task.FailureDiagnostics = generation.SanitizeTaskDiagnostics(task.FailureDiagnostics)
	task.InputJSON = PublicTaskInputJSON(task.InputJSON)
	task.LogicalModelRevisionID = ""
	task.RouteID = ""
	task.ChannelModelID = ""
	task.Error, task.ErrorCode = taskFailureView(task)
	return &task
}

func taskFailureView(task model.Task) (string, string) {
	if isLocalRenderFailureTask(task) {
		return localRenderFailureView(task)
	}
	errorText, errorCode := PersistedFailureView(task.Error, task.Stage, task.ErrorCode)
	hasRemoteSource := strings.TrimSpace(task.ProviderRequestID) != "" || (task.FailureDiagnostics != nil && task.FailureDiagnostics.Source != "" && task.FailureDiagnostics.Source != "local_media")
	isLocalMedia := !hasRemoteSource && (task.Provider == LocalExecutorRenderProvider || (task.FailureDiagnostics != nil && task.FailureDiagnostics.Source == "local_media"))
	if isLocalMedia && task.Status == model.TaskStatusFailed && errorCode == string(generation.CategoryInvalidParams) && strings.Contains(errorText, "模型不接受当前参数") {
		diagCode := "local_media_failed"
		if task.FailureDiagnostics != nil && strings.TrimSpace(task.FailureDiagnostics.ProviderCode) != "" {
			diagCode = strings.TrimSpace(task.FailureDiagnostics.ProviderCode)
		}
		return "本地媒体处理失败（未调用云端 AI 模型）。请检查素材文件完整性与格式后重试。", diagCode
	}
	return errorText, errorCode
}

func isLocalRenderFailureTask(task model.Task) bool {
	if strings.TrimSpace(task.ProviderRequestID) != "" {
		return false
	}
	if task.FailureDiagnostics != nil && task.FailureDiagnostics.Source != "" && task.FailureDiagnostics.Source != "local_render" {
		return false
	}
	return task.Type == model.TaskTypeTimelineRender || (task.FailureDiagnostics != nil && task.FailureDiagnostics.Source == "local_render")
}

func localRenderFailureView(task model.Task) (string, string) {
	raw := strings.TrimSpace(task.Error)
	if raw == "" {
		return "", ""
	}
	diagCode := ""
	if task.FailureDiagnostics != nil {
		diagCode = strings.TrimSpace(task.FailureDiagnostics.ProviderCode)
	}
	if diagCode == "" {
		diagCode = strings.TrimSpace(task.ErrorCode)
	}
	if diagCode == "" || diagCode == string(generation.CategoryInvalidParams) || diagCode == string(generation.CategoryUnknown) {
		_, diagCode = classifyLocalTaskFailure(task.Type, task.Stage, raw)
	}
	if isUserFacingLocalRenderMessage(raw) {
		return raw, diagCode
	}
	switch diagCode {
	case "ffmpeg_missing_filter":
		return "当前本地媒体引擎缺少所需转场或变速滤镜。请更新 BeefTV 到最新版本，或暂时取消转场/倍速后重试。", diagCode
	case "ffmpeg_stalled":
		return "本地成片渲染长时间无进展，已自动中止。请缩短时间线、降低输出分辨率或重试。", diagCode
	case "ffmpeg_timeout":
		return "本地成片渲染超时。请缩短时间线长度或降低输出分辨率后重试。", diagCode
	case "ffmpeg_font_error":
		return "本地字幕渲染失败，缺少可用中文字体。请检查系统字体或暂时关闭「烧录字幕」后重试。", diagCode
	case "ffmpeg_encoder_unavailable":
		return "当前设备缺少 H.264 本地视频编码器，无法导出成片。请重新安装官方安装包后重试。", diagCode
	case "render_output_invalid":
		return "成片渲染结果校验失败（文件为空或缺少音视频轨）。请检查时间线素材完整性后重试。", diagCode
	case "render_compile_failed":
		return "时间线片段或输出参数校验未通过，无法开始渲染。请检查轨道、片段时长与素材引用后重试。", diagCode
	case "render_persist_failed":
		return "成片已渲染但写入本地资源库失败。请检查磁盘空间后重试。", diagCode
	default:
		return "本地剪辑渲染失败（未调用云端 AI 模型）。请检查时间线中的转场、倍速、字幕或素材格式后重试；如需排查可复制诊断信息。", diagCode
	}
}

func isUserFacingLocalRenderMessage(raw string) bool {
	lower := strings.ToLower(raw)
	if strings.HasPrefix(lower, "ffmpeg 渲染失败") || strings.HasPrefix(lower, "ffmpeg 渲染超时") {
		return false
	}
	for _, marker := range []string{"avfiltergraph", "error : invalid argument", ": invalid argument", "error opening input", "invalid data found", "filter_complex", "[vbase]", "[abase]", "[aout]", "[vout]", "模型不接受当前参数"} {
		if strings.Contains(lower, marker) {
			return false
		}
	}
	for _, r := range raw {
		if r >= 0x4e00 && r <= 0x9fff {
			return true
		}
	}
	return false
}

func isUnconfirmedSubmissionStage(stage string) bool {
	return stage == "submission_unknown" || stage == model.TaskStageRecoveryStopped
}

// PersistedFailureView 是任务失败对外的文案与类目：优先使用失败当时保存的类目与脱敏文案。
// 旧任务没有该类目时才按文案重新归类；未确认/未发出两个阶段保持按阶段给出的固定文案。
func PersistedFailureView(message, stage, errorCode string) (string, string) {
	unconfirmed := isUnconfirmedSubmissionStage(stage)
	preserveTimeout := unconfirmed && strings.TrimSpace(errorCode) == string(generation.CategoryTimeout)
	preserveManagedAuth := unconfirmed && strings.TrimSpace(errorCode) == string(generation.CategorySubmissionUncertain) && beeftv.IsPersistedMediaTaskAuthMessage(message)
	if strings.TrimSpace(errorCode) != "" && strings.TrimSpace(message) != "" && ((!unconfirmed && stage != taskruntime.StageRequestNotSent) || preserveTimeout || preserveManagedAuth) {
		// A saved unknown is a conclusion too; the API keeps reporting it as no category.
		if category := generation.PersistedFailure(message, errorCode).Category; category != generation.CategoryUnknown {
			return message, string(category)
		}
		return message, ""
	}
	code := generation.PersistedFailureErrorCode(message, stage)
	if code == string(generation.CategoryUnknown) && !generation.IsContentModerationFailure(message) {
		code = ""
	}
	if generation.IsContentModerationFailure(message) && code == "" {
		code = generation.ContentModerationErrorCode
	}
	return SafePersistedFailureMessage(message, stage), code
}

func SafePersistedFailureMessage(message, stage string) string {
	if strings.TrimSpace(message) == "" {
		return ""
	}
	if isUnconfirmedSubmissionStage(stage) {
		return (generation.Failure{Category: generation.CategorySubmissionUncertain}).UserMessage()
	}
	return generation.ClassifyText(message).UserMessage()
}

func PublicTaskInputJSON(raw string) string {
	if strings.TrimSpace(raw) == "" {
		return ""
	}
	var input map[string]any
	if err := json.Unmarshal([]byte(raw), &input); err != nil {
		return ""
	}
	public := map[string]any{}
	if input["mode"] == "video" {
		config, _ := input["config"].(map[string]any)
		counts := func(key string) int { items, _ := input[key].([]any); return len(items) }
		parameters := map[string]any{"imageCount": counts("referenceImages"), "videoCount": counts("referenceVideos"), "audioCount": counts("referenceAudios")}
		for _, key := range []string{"model", "size"} {
			if value, ok := config[key].(string); ok {
				parameters[key] = value
			}
		}
		base, _ := config["baseUrl"].(string)
		u, _ := url.Parse(base)
		host := ""
		if u != nil {
			host = strings.ToLower(u.Hostname())
		}
		parameters["affectedChannel"] = config["credentialRef"] == "beeftv" || channelurl.IsBeefTVHost(host)
		if capCfg, ok := config["capabilityConfig"].(map[string]any); ok {
			if videoCfg, ok := capCfg["video"].(map[string]any); ok {
				if constrained, ok := videoCfg["taskTypeConstraints"].(bool); ok {
					parameters["taskTypeConstraints"] = constrained
				}
				if frameAdaptive, ok := videoCfg["frameRatioAdaptive"].(bool); ok {
					parameters["frameRatioAdaptive"] = frameAdaptive
				}
			}
		}
		public["videoParameters"] = parameters
	}
	for _, key := range []string{"mode", "metadata", "workflowStepId", "domainProjectId", "assetVersionId", "resourceId", "mediaType", "role"} {
		if value, ok := input[key]; ok {
			public[key] = value
		}
	}
	if len(public) == 0 {
		return ""
	}
	data, _ := json.Marshal(public)
	return string(data)
}

func CorrectPersistedVODParameterFailure(task model.Task) model.Task {
	d := task.FailureDiagnostics
	if task.Type != "canvas_image" || task.Status != model.TaskStatusFailed || task.Stage != "submission_unknown" || d == nil || d.OmittedRequests != 0 || len(d.Requests) != 1 {
		return task
	}
	r := d.Requests[0]
	if !r.Dispatched || r.Outcome != "http_error" || r.HTTPStatus != 400 || r.ProviderCode != d.ProviderCode || d.HTTPStatus != 400 || (r.ProviderCode != "vod_image_invalid_params" && r.ProviderCode != "vod_image_invalid_media") {
		return task
	}
	raw, _ := json.Marshal(map[string]any{"error": map[string]string{"code": r.ProviderCode}})
	failure := generation.ClassifyError(generation.HTTPError{StatusCode: 400, Body: string(raw)})
	task.Stage = "生成失败"
	task.Error = failure.UserMessage()
	task.ErrorCode = failure.ErrorCode()
	task.FailureDiagnostics = generation.SanitizeTaskDiagnostics(d)
	task.FailureDiagnostics.Summary = failure.UserMessage()
	task.FailureDiagnostics.Stage = task.Stage
	return task
}

func CorrectPersistedGatewayTimeoutFailure(task model.Task) model.Task {
	d := task.FailureDiagnostics
	if task.Status != model.TaskStatusFailed || task.Stage != "submission_unknown" || d == nil || d.HTTPStatus != 524 {
		return task
	}
	if strings.TrimSpace(task.ErrorCode) == string(generation.CategoryTimeout) && strings.Contains(task.Error, "524") {
		return task
	}
	failure := generation.ClassifyHTTP(524, "", "")
	task.Error = failure.UserMessage()
	task.ErrorCode = failure.ErrorCode()
	task.FailureDiagnostics = generation.SanitizeTaskDiagnostics(d)
	task.FailureDiagnostics.Summary = failure.UserMessage()
	return task
}

func CompletionInputJSON(task model.Task, resultJSON []byte, decryptInput func(string) (string, error), encryptSecret func(string) (string, error)) (string, error) {
	public := PublicTaskInputJSON(task.InputJSON)
	if task.Type != "canvas_image" {
		return public, nil
	}
	var result struct {
		Images []struct {
			URL     string `json:"url"`
			DataURL string `json:"dataUrl"`
		} `json:"images"`
	}
	if err := json.Unmarshal(resultJSON, &result); err != nil {
		return "", err
	}
	remote := false
	for _, imageItem := range result.Images {
		remote = remote || strings.HasPrefix(imageItem.URL, "https://") || strings.HasPrefix(imageItem.URL, "http://")
		remote = remote || strings.HasPrefix(imageItem.DataURL, "https://") || strings.HasPrefix(imageItem.DataURL, "http://")
	}
	if !remote {
		return public, nil
	}
	plain, err := decryptInput(task.InputJSON)
	if err != nil {
		return "", err
	}
	var input map[string]json.RawMessage
	if err := json.Unmarshal([]byte(plain), &input); err != nil {
		return "", err
	}
	if len(input["config"]) == 0 {
		return public, nil
	}
	var original map[string]json.RawMessage
	if err := json.Unmarshal(input["config"], &original); err != nil {
		return "", err
	}
	config := map[string]json.RawMessage{}
	for _, key := range []string{"channelId", "channelModelKey", "providerModelKey", "variantId", "apiFormat", "interfaceType", "baseUrl", "apiKey", "secretKey", "headers", "credentialRef", "model"} {
		if value, ok := original[key]; ok {
			config[key] = value
		}
	}
	configJSON, err := json.Marshal(config)
	if err != nil {
		return "", err
	}
	cipher, err := encryptSecret(string(configJSON))
	if err != nil {
		return "", err
	}
	payload := map[string]any{}
	if public != "" {
		if err := json.Unmarshal([]byte(public), &payload); err != nil {
			return "", err
		}
	}
	payload["imageDeliveryCipher"] = cipher
	encoded, err := json.Marshal(payload)
	return string(encoded), err
}

func OutcomeFactsForTasks(repo *repository.Repository, tasks []model.Task, stageRequestNotSent string) map[string]OutcomeFacts {
	ids := make([]string, 0, len(tasks))
	for _, task := range tasks {
		if task.Status != model.TaskStatusQueued && task.Status != model.TaskStatusRunning && task.Status != model.TaskStatusSucceeded {
			ids = append(ids, task.ID)
		}
	}
	evidence, err := repo.ImageRecoveryEvidence(ids)
	facts := make(map[string]OutcomeFacts, len(tasks))
	for _, task := range tasks {
		f := OutcomeFacts{Unreadable: err != nil, RequestNotSent: task.Stage == stageRequestNotSent}
		if e, ok := evidence[task.ID]; ok {
			f.HasImageReceipt = e.HasReceipt
			if e.Attempt != nil && e.Attempt.RouteRun == task.RouteRun {
				f.DispatchState = e.Attempt.DispatchState
				if e.Submission != nil && e.Submission.UserID == task.UserID {
					f.ImageResponseAccepted = e.Submission.ResponseAccepted
				}
			}
		}
		facts[task.ID] = f
	}
	return facts
}

type DeliveryProgressRegistry struct {
	mu      sync.Mutex
	entries map[string]model.TaskDeliveryOutputProgress
}

func (r *DeliveryProgressRegistry) Record(identity string, progress model.TaskDeliveryOutputProgress) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.entries == nil {
		r.entries = map[string]model.TaskDeliveryOutputProgress{}
	}
	progress.UpdatedAt = time.Now().UnixMilli()
	r.entries[identity] = progress
}

func (r *DeliveryProgressRegistry) Clear(identity string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.entries, identity)
}

func (r *DeliveryProgressRegistry) ForTask(taskID string) *model.TaskDeliveryProgress {
	if r == nil {
		return nil
	}
	prefix := strings.TrimSpace(taskID) + ":"
	r.mu.Lock()
	defer r.mu.Unlock()
	outputs := make([]model.TaskDeliveryOutputProgress, 0, len(r.entries))
	for identity, progress := range r.entries {
		if strings.HasPrefix(identity, prefix) {
			outputs = append(outputs, progress)
		}
	}
	if len(outputs) == 0 {
		return nil
	}
	sort.Slice(outputs, func(i, j int) bool { return outputs[i].OutputIndex < outputs[j].OutputIndex })
	return &model.TaskDeliveryProgress{Outputs: outputs}
}

func DeliveryOutputIndex(identity string) int {
	if index := strings.LastIndex(identity, ":"); index >= 0 {
		if parsed, err := strconv.Atoi(identity[index+1:]); err == nil {
			return parsed
		}
	}
	return 0
}

func DeliveryProgressFromOutbound(identity string, progress outbound.ResumableProgress) model.TaskDeliveryOutputProgress {
	return model.TaskDeliveryOutputProgress{
		OutputIndex:     DeliveryOutputIndex(identity),
		DownloadedBytes: progress.DownloadedBytes,
		TotalBytes:      progress.TotalBytes,
		BytesPerSecond:  progress.BytesPerSecond,
		State:           progress.State,
	}
}

type ReferenceProgressPort struct {
	Map    *sync.Map
	TaskID string
	mu     sync.Mutex
	closed bool
	value  *generation.ReferenceProgress
}

func NewReferenceProgressPort(store *sync.Map, taskID string) *ReferenceProgressPort {
	p := &ReferenceProgressPort{Map: store, TaskID: taskID}
	store.Store(taskID, p)
	return p
}

func (p *ReferenceProgressPort) ReportReference(value generation.ReferenceProgress) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.closed {
		p.value = &value
	}
}

func (p *ReferenceProgressPort) ClearReference() {
	p.mu.Lock()
	p.closed = true
	p.value = nil
	p.mu.Unlock()
	if p.Map != nil {
		p.Map.CompareAndDelete(p.TaskID, p)
	}
}

func ReferenceProgressForTask(store *sync.Map, taskID string) *generation.ReferenceProgress {
	if store == nil {
		return nil
	}
	value, ok := store.Load(taskID)
	if !ok {
		return nil
	}
	p, ok := value.(*ReferenceProgressPort)
	if !ok || p == nil {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.value == nil {
		return nil
	}
	progress := *p.value
	return &progress
}

const (
	TextStreamFlushBytes    = 2 << 10
	TextStreamFlushInterval = 500 * time.Millisecond
)

type TextStreamPublisher struct {
	UserID   string
	TaskID   string
	Append   func(userID, taskID, delta string) error
	LogWarn  func(userID, taskID, msg, payload string)
	Sink     func(string) error
	mu       sync.Mutex
	buffer   strings.Builder
	timer    *time.Timer
	disabled bool
	closed   bool
}

func (p *TextStreamPublisher) Publish(delta string) {
	if p == nil || delta == "" {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.disabled || p.closed {
		return
	}
	p.buffer.WriteString(delta)
	if p.buffer.Len() >= TextStreamFlushBytes {
		p.flushLocked()
		return
	}
	if p.timer == nil {
		p.timer = time.AfterFunc(TextStreamFlushInterval, p.flush)
	}
}

func (p *TextStreamPublisher) Close() {
	if p == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.closed = true
	p.flushLocked()
}

func (p *TextStreamPublisher) flush() {
	if p == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.flushLocked()
}

func (p *TextStreamPublisher) flushLocked() {
	if p.timer != nil {
		p.timer.Stop()
		p.timer = nil
	}
	if p.disabled || p.buffer.Len() == 0 {
		return
	}
	content := p.buffer.String()
	p.buffer.Reset()
	var err error
	if p.Sink != nil {
		err = p.Sink(content)
	} else if p.Append != nil {
		err = p.Append(p.UserID, p.TaskID, content)
	}
	if err != nil {
		p.disabled = true
		if p.LogWarn != nil {
			p.LogWarn(p.UserID, p.TaskID, "文本流持久化已降级", err.Error())
		}
	}
}
