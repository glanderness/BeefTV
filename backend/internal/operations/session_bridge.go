package operations

import (
	"encoding/json"
	"errors"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"gorm.io/gorm"

	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/conversation"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
	localtask "infinite-canvas/backend/internal/task"
	"infinite-canvas/backend/internal/taskbinding"
)

func WorkspaceTask(repo *repository.Repository, userID, id string) (*model.Task, error) {
	if repo == nil {
		return nil, gorm.ErrRecordNotFound
	}
	return repo.TaskForUser(userID, id)
}

func GenerationOutputs(repo *repository.Repository, taskID string) ([]localtask.CanonicalOutput, error) {
	if repo == nil {
		return nil, nil
	}
	results, err := repo.GenerationOutputResults(taskID)
	if err != nil {
		return nil, err
	}
	outputs, err := localtask.DecodeOutputResults(results)
	if err != nil {
		return nil, &taskbinding.Error{Status: 412, Reason: localtask.MaterializeErrorDeliveryUnreadable, Message: "任务产物无法读取，不能当作已就绪结果绑定"}
	}
	return outputs, nil
}

func OwnedReadyResourceWithCanvas(repo *repository.Repository, canvasSvc *canvas.Service, userID, resourceID string) (*model.Resource, error) {
	if canvasSvc != nil && canvasSvc.HasCloudBackend() {
		return canvasSvc.CloudOwnedReadyResource(userID, resourceID)
	}
	return OwnedReadyResource(repo, userID, resourceID)
}

func OwnedReadyResource(repo *repository.Repository, userID, resourceID string) (*model.Resource, error) {
	resourceID = strings.TrimSpace(resourceID)
	if repo == nil || resourceID == "" {
		return nil, &taskbinding.Error{Status: 412, Reason: localtask.MaterializeErrorResourceMissing, Message: "任务资源不存在"}
	}
	resource, err := repo.ResourceForUser(userID, resourceID)
	if err == nil {
		if resource.Status != model.ResourceStatusReady {
			return nil, &taskbinding.Error{Status: 412, Reason: localtask.MaterializeErrorResourceNotReady, Message: "任务资源未就绪"}
		}
		return resource, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}
	if _, lookupErr := repo.Resource(resourceID); lookupErr == nil {
		return nil, &taskbinding.Error{Status: 403, Reason: localtask.MaterializeErrorResourceForeign, Message: "任务资源不属于当前用户"}
	}
	return nil, &taskbinding.Error{Status: 412, Reason: localtask.MaterializeErrorResourceMissing, Message: "任务资源不存在"}
}

func OwnedAsset(repo *repository.Repository, userID, assetID string) (*model.Asset, error) {
	assetID = strings.TrimSpace(assetID)
	if repo == nil || assetID == "" {
		return nil, &taskbinding.Error{Status: 412, Reason: "output_not_ready", Message: "任务素材尚未就绪"}
	}
	asset, err := repo.AssetForUser(userID, assetID)
	if err == nil {
		return asset, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}
	existing, lookupErr := repo.Asset(assetID)
	if lookupErr == nil && existing != nil && existing.UserID != userID {
		return nil, &taskbinding.Error{Status: 403, Reason: localtask.MaterializeErrorAssetForeign, Message: "任务素材不属于当前用户"}
	}
	return nil, &taskbinding.Error{Status: 412, Reason: "output_not_ready", Message: "任务素材尚未就绪"}
}

func populateTaskBindMetadata(patch *canvas.TaskOutputBind, task *model.Task) {
	if patch == nil || task == nil {
		return
	}
	patch.TaskType = task.Type
	patch.TaskPrompt = strings.TrimSpace(task.Prompt)
	patch.TaskModel = strings.TrimSpace(task.Model)
	if task.CompletedAt != nil && !task.CompletedAt.IsZero() {
		patch.TaskCompletedAt = task.CompletedAt.UTC().Format(time.RFC3339)
	} else if !task.CreatedAt.IsZero() {
		patch.TaskCompletedAt = task.CreatedAt.UTC().Format(time.RFC3339)
	}
	if strings.TrimSpace(task.InputJSON) != "" {
		var input struct {
			Config struct {
				Size    string `json:"size"`
				Quality string `json:"quality"`
			} `json:"config"`
		}
		if json.Unmarshal([]byte(task.InputJSON), &input) == nil {
			patch.TaskSize = strings.TrimSpace(input.Config.Size)
			patch.TaskQuality = strings.TrimSpace(input.Config.Quality)
		}
	}
}

func PrepareCanvasNodeBind(repo *repository.Repository, userID string, patch canvas.TaskOutputBind) (canvas.TaskOutputBind, *model.Task, error) {
	patch.AllowEmptyVideo = false
	patch.PendingClientOperationID = ""
	patch.TaskType = ""
	patch.TaskPrompt = ""
	patch.TaskModel = ""
	patch.TaskProviderRequestID = ""
	patch.TaskSize = ""
	patch.TaskQuality = ""
	patch.TaskCompletedAt = ""
	task, err := repo.TaskForUser(userID, patch.TaskID)
	if err != nil {
		return canvas.TaskOutputBind{}, nil, err
	}
	if task != nil {
		populateTaskBindMetadata(&patch, task)
		if task.ProjectID == patch.CanvasID && task.Type == "canvas_video" && task.Status == model.TaskStatusSucceeded {
			patch.TaskProviderRequestID = strings.TrimSpace(task.ProviderRequestID)
		}
	}
	if task != nil && task.UserID == userID && task.ProjectID == patch.CanvasID && task.Type == model.TaskTypeTimelineRender && task.Provider == "local" && task.Model == "ffmpeg" && task.Status == model.TaskStatusSucceeded {
		patch.AllowEmptyVideo = true
	}
	if task != nil && task.UserID == userID && task.ProjectID == patch.CanvasID && (task.Type == model.TaskTypeDepthCapture || task.Type == "canvas_video") && task.Status == model.TaskStatusSucceeded && task.ClientOperationID != nil {
		target := localtask.TargetBindingFromInput(task.InputJSON)
		if target.NodeID == patch.NodeID && target.Source == "canvas" {
			patch.PendingClientOperationID = strings.TrimSpace(*task.ClientOperationID)
		}
	}
	return patch, task, nil
}

// PrepareVariableImageOutputNodes is retained as a compatibility wrapper over
// PrepareVariableOutputNodes.
func PrepareVariableImageOutputNodes(repo *repository.Repository, canvasSvc *canvas.Service, task model.Task, outputs []localtask.CanonicalOutput) (canvas.TaskOutputBindResult, bool, error) {
	return PrepareVariableOutputNodes(repo, canvasSvc, task, outputs)
}

// PrepareVariableOutputNodes expands a single-root task that produced multiple
// ready outputs (image layers/multi-image, audio stem_separation or multi-audio
// music, video_translation companion audio + subtitles) into task-scoped
// sibling canvas nodes and edges inside the same canvas document.
func PrepareVariableOutputNodes(repo *repository.Repository, canvasSvc *canvas.Service, task model.Task, outputs []localtask.CanonicalOutput) (canvas.TaskOutputBindResult, bool, error) {
	root := localtask.VariableOutputRoot(task)
	if root == "" || task.ProjectID == "" || repo == nil || canvasSvc == nil || len(outputs) == 0 {
		return canvas.TaskOutputBindResult{}, false, nil
	}
	isStem := localtask.IsStemSeparationTask(task)
	isTrans := localtask.IsVideoTranslationTask(task)
	if len(outputs) < 2 && !isStem && !isTrans {
		return canvas.TaskOutputBindResult{}, false, nil
	}

	var inputMeta struct {
		Metadata struct {
			SourceNodeID        string `json:"sourceNodeId"`
			CompanionNodeID     string `json:"companionNodeId"`
			AudioFormat         string `json:"audioFormat"`
			AudioSampleRate     string `json:"audioSampleRate"`
			TargetLanguage      string `json:"targetLanguage"`
			TargetLanguageLabel string `json:"targetLanguageLabel"`
		} `json:"metadata"`
		Config struct {
			AudioFormat     string `json:"audioFormat"`
			AudioSampleRate string `json:"audioSampleRate"`
		} `json:"config"`
	}
	_ = json.Unmarshal([]byte(task.InputJSON), &inputMeta)
	sourceNodeID := strings.TrimSpace(inputMeta.Metadata.SourceNodeID)
	companionNodeID := strings.TrimSpace(inputMeta.Metadata.CompanionNodeID)
	audioFormat := strings.TrimSpace(inputMeta.Metadata.AudioFormat)
	if audioFormat == "" {
		audioFormat = strings.TrimSpace(inputMeta.Config.AudioFormat)
	}
	audioSampleRate := strings.TrimSpace(inputMeta.Metadata.AudioSampleRate)
	if audioSampleRate == "" {
		audioSampleRate = strings.TrimSpace(inputMeta.Config.AudioSampleRate)
	}

	var result struct {
		Layers []map[string]any `json:"imageLayers"`
		Audios []struct {
			StemType    string  `json:"stem_type"`
			Description string  `json:"description"`
			Duration    float64 `json:"duration"`
			DurationMs  int64   `json:"durationMs"`
			MimeType    string  `json:"mimeType"`
		} `json:"audios"`
		Audio *struct {
			StemType    string  `json:"stem_type"`
			Description string  `json:"description"`
			Duration    float64 `json:"duration"`
			DurationMs  int64   `json:"durationMs"`
			MimeType    string  `json:"mimeType"`
		} `json:"audio"`
		Metadata struct {
			Subtitles struct {
				TranslatedText      string `json:"translated_text"`
				TranslatedTextCamel string `json:"translatedText"`
				OriginText          string `json:"origin_text"`
				OriginTextCamel     string `json:"originText"`
			} `json:"subtitles"`
		} `json:"metadata"`
	}
	_ = json.Unmarshal([]byte(task.ResultJSON), &result)

	opts := canvas.VariableOutputOptions{
		Layers:        map[int]map[string]any{},
		Titles:        map[int]string{},
		ExtraMetadata: map[int]map[string]any{},
		ReuseExisting: map[int]bool{},
		SourceNodeID:  sourceNodeID,
	}
	for _, layer := range result.Layers {
		if index, ok := layer["imageIndex"].(float64); ok {
			opts.Layers[int(index)] = layer
		}
	}

	if isTrans {
		subText := strings.TrimSpace(firstNonEmptyString(
			result.Metadata.Subtitles.TranslatedText,
			result.Metadata.Subtitles.TranslatedTextCamel,
			result.Metadata.Subtitles.OriginText,
			result.Metadata.Subtitles.OriginTextCamel,
		))
		if subText != "" {
			if entries := parseSubtitleEntries(subText); len(entries) > 0 {
				opts.SubtitleEntries = entries
				if task.CompletedAt != nil && !task.CompletedAt.IsZero() {
					opts.SubtitleUpdatedAt = task.CompletedAt.UTC().Format(time.RFC3339)
				} else {
					opts.SubtitleUpdatedAt = time.Now().UTC().Format(time.RFC3339)
				}
			}
		}
	}

	if len(outputs) < 2 && len(opts.SubtitleEntries) == 0 && !isStem {
		return canvas.TaskOutputBindResult{}, false, nil
	}

	langLabel := strings.TrimSpace(inputMeta.Metadata.TargetLanguageLabel)
	if langLabel == "" {
		langLabel = strings.TrimSpace(inputMeta.Metadata.TargetLanguage)
	}
	hasDistinctSource := sourceNodeID != "" && sourceNodeID != companionNodeID && sourceNodeID != root

	patches := make([]canvas.TaskOutputBind, 0, len(outputs))
	for _, output := range outputs {
		mediaType := strings.TrimSpace(output.MediaType)
		if mediaType == "" {
			continue
		}
		if task.Type == "canvas_image" && mediaType != "image" {
			continue
		}
		if task.Type == "canvas_audio" && mediaType != "audio" {
			continue
		}
		if task.Type == "canvas_video" && output.OutputIndex > 0 && mediaType != "audio" {
			continue
		}
		nodeID := localtask.VariableOutputNodeID(task, output.OutputIndex, mediaType, companionNodeID)
		if nodeID == "" || output.MaterializedAssetID == "" || output.ResourceID == "" {
			continue
		}
		var (
			resource *model.Resource
			err      error
		)
		if canvasSvc.HasCloudBackend() {
			resource, err = canvasSvc.CloudOwnedReadyResource(task.UserID, output.ResourceID)
			if err != nil {
				var bindErr *taskbinding.Error
				if errors.As(err, &bindErr) && (bindErr.Reason == localtask.MaterializeErrorResourceMissing || bindErr.Reason == localtask.MaterializeErrorResourceNotReady) {
					continue
				}
				return canvas.TaskOutputBindResult{}, false, err
			}
		} else {
			resource, err = repo.ResourceForUser(task.UserID, output.ResourceID)
			if err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					continue
				}
				return canvas.TaskOutputBindResult{}, false, err
			}
		}
		asset, err := repo.AssetForUser(task.UserID, output.MaterializedAssetID)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				continue
			}
			return canvas.TaskOutputBindResult{}, false, err
		}
		if resource.Status != model.ResourceStatusReady || asset.UserID != task.UserID || resource.UserID != task.UserID {
			continue
		}
		var payload struct {
			Data struct {
				StorageKey string `json:"storageKey"`
				URL        string `json:"url"`
				DataURL    string `json:"dataUrl"`
			} `json:"data"`
		}
		if json.Unmarshal([]byte(asset.PayloadJSON), &payload) != nil {
			continue
		}
		owned := false
		for _, value := range []string{payload.Data.StorageKey, payload.Data.URL, payload.Data.DataURL} {
			owned = owned || assets.ResourceID(value) == resource.ID
		}
		if !owned || !strings.HasPrefix(resource.MimeType, mediaType+"/") {
			continue
		}
		patch := canvas.TaskOutputBind{
			CanvasID: task.ProjectID, NodeID: nodeID, TaskID: task.ID,
			OutputIndex: output.OutputIndex, EffectKey: localtask.AttachNodeEffectKey(task.ID, nodeID, output.OutputIndex),
			MediaType: mediaType, AssetID: asset.ID, ResourceID: resource.ID,
			StorageKey: "resource:" + resource.ID, Content: assets.FileURL(resource.ID),
			MimeType: resource.MimeType, Bytes: resource.Size, Width: resource.Width, Height: resource.Height,
		}
		if mediaType == "audio" {
			extra := map[string]any{}
			if audioFormat != "" {
				extra["audioFormat"] = audioFormat
			}
			if audioSampleRate != "" {
				extra["audioSampleRate"] = audioSampleRate
			}
			if task.Type == "canvas_audio" {
				var stemType, stemDesc string
				var durMs int64
				var stemMime string
				if output.OutputIndex < len(result.Audios) {
					a := result.Audios[output.OutputIndex]
					stemType, stemDesc, stemMime = a.StemType, a.Description, a.MimeType
					if a.DurationMs > 0 {
						durMs = a.DurationMs
					} else if a.Duration > 0 {
						durMs = int64(a.Duration*1000 + 0.5)
					}
				} else if output.OutputIndex == 0 && result.Audio != nil {
					stemType, stemDesc, stemMime = result.Audio.StemType, result.Audio.Description, result.Audio.MimeType
					if result.Audio.DurationMs > 0 {
						durMs = result.Audio.DurationMs
					} else if result.Audio.Duration > 0 {
						durMs = int64(result.Audio.Duration*1000 + 0.5)
					}
				}
				if durMs > 0 {
					patch.DurationMs = durMs
					extra["durationMs"] = durMs
				}
				if strings.TrimSpace(stemMime) != "" && patch.MimeType == "" {
					patch.MimeType = strings.TrimSpace(stemMime)
				}
				if strings.TrimSpace(stemDesc) != "" {
					extra["prompt"] = strings.TrimSpace(stemDesc)
				}
				if isStem {
					opts.Titles[output.OutputIndex] = formatStemLabel(stemType, stemDesc, output.OutputIndex)
					if hasDistinctSource {
						extra["seedAudioToolOperation"] = "stem_separation"
						extra["generatedFromNodeId"] = sourceNodeID
					}
				} else if output.OutputIndex > 0 {
					opts.Titles[output.OutputIndex] = formatStemLabel(stemType, stemDesc, output.OutputIndex)
				}
			} else if isTrans && output.OutputIndex > 0 {
				var durMs int64
				if result.Audio != nil {
					if result.Audio.DurationMs > 0 {
						durMs = result.Audio.DurationMs
					} else if result.Audio.Duration > 0 {
						durMs = int64(result.Audio.Duration*1000 + 0.5)
					}
					if strings.TrimSpace(result.Audio.MimeType) != "" && patch.MimeType == "" {
						patch.MimeType = strings.TrimSpace(result.Audio.MimeType)
					}
				}
				if durMs > 0 {
					patch.DurationMs = durMs
					extra["durationMs"] = durMs
				}
				if langLabel != "" {
					opts.Titles[output.OutputIndex] = langLabel + " 配音轨"
				} else {
					opts.Titles[output.OutputIndex] = "翻译配音轨"
				}
				if companionNodeID != "" && nodeID == companionNodeID {
					opts.ReuseExisting[output.OutputIndex] = true
				}
				if hasDistinctSource {
					extra["seedAudioToolOperation"] = "video_translation"
					extra["generatedFromNodeId"] = sourceNodeID
				}
			}
			if len(extra) > 0 {
				opts.ExtraMetadata[output.OutputIndex] = extra
			}
		}
		populateTaskBindMetadata(&patch, &task)
		patches = append(patches, patch)
	}
	hasSingleRootUpdate := len(opts.SubtitleEntries) > 0 || strings.TrimSpace(opts.Titles[0]) != "" || len(opts.ExtraMetadata[0]) > 0
	if len(patches) < 2 && !(len(patches) == 1 && patches[0].OutputIndex == 0 && hasSingleRootUpdate) {
		return canvas.TaskOutputBindResult{}, false, nil
	}
	sort.Slice(patches, func(i, j int) bool { return patches[i].OutputIndex < patches[j].OutputIndex })
	return canvasSvc.PrepareVariableOutputs(task.UserID, task.ProjectID, root, task.ID, patches, opts)
}

var stemTypeLabels = map[string]string{
	"speaker":       "人声",
	"vocal":         "人声",
	"vocals":        "人声",
	"voice":         "人声",
	"speech":        "人声",
	"sfx":           "音效",
	"sound_effects": "音效",
	"bgm":           "背景音乐",
	"music":         "背景音乐",
	"accompaniment": "伴奏",
	"drums":         "鼓点",
	"bass":          "贝斯",
	"composite":     "复合音轨",
	"other":         "其他音轨",
}

func formatStemLabel(stemType, description string, index int) string {
	normalized := strings.ToLower(strings.TrimSpace(stemType))
	base := stemTypeLabels[normalized]
	if base == "" {
		if normalized != "" {
			base = strings.TrimSpace(stemType)
		} else {
			base = "音轨 " + strconv.Itoa(index+1)
		}
	}
	desc := strings.TrimSpace(description)
	if desc == "" || strings.EqualFold(desc, base) || strings.EqualFold(desc, normalized) {
		return base
	}
	runes := []rune(desc)
	if len(runes) > 22 {
		desc = string(runes[:22]) + "…"
	}
	return base + " · " + desc
}

func firstNonEmptyString(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

var subtitleCueRegex = regexp.MustCompile(`(\d{1,2}:\d{2}(?::\d{2})?[,.]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[,.]\d{1,3})`)
var subtitleBlankLineRegex = regexp.MustCompile(`\r?\n\s*\r?\n`)
var subtitleVTTHeaderRegex = regexp.MustCompile(`(?i)^WEBVTT[^\r\n]*\r?\n+`)

func subtitleTimeToMs(ts string) int64 {
	normalized := strings.ReplaceAll(strings.TrimSpace(ts), ",", ".")
	parts := strings.Split(normalized, ":")
	var hours, minutes int64
	if len(parts) == 3 {
		hours, _ = strconv.ParseInt(parts[0], 10, 64)
	}
	if len(parts) >= 2 {
		minutes, _ = strconv.ParseInt(parts[len(parts)-2], 10, 64)
	}
	secPart := parts[len(parts)-1]
	secFields := strings.SplitN(secPart, ".", 2)
	seconds, _ := strconv.ParseInt(secFields[0], 10, 64)
	var ms int64
	if len(secFields) == 2 {
		msStr := secFields[1]
		for len(msStr) < 3 {
			msStr += "0"
		}
		if len(msStr) > 3 {
			msStr = msStr[:3]
		}
		ms, _ = strconv.ParseInt(msStr, 10, 64)
	}
	return hours*3_600_000 + minutes*60_000 + seconds*1_000 + ms
}

func parseSubtitleEntries(content string) []map[string]any {
	trimmed := strings.TrimSpace(content)
	if trimmed == "" {
		return nil
	}
	normalized := subtitleVTTHeaderRegex.ReplaceAllString(trimmed, "")
	blocks := subtitleBlankLineRegex.Split(normalized, -1)
	entries := make([]map[string]any, 0, len(blocks))
	for _, block := range blocks {
		lines := strings.Split(strings.TrimSpace(block), "\n")
		for i := range lines {
			lines[i] = strings.TrimRight(lines[i], "\r")
		}
		if len(lines) < 2 {
			continue
		}
		cueIdx := -1
		var match []string
		for i, line := range lines {
			if m := subtitleCueRegex.FindStringSubmatch(line); m != nil {
				cueIdx = i
				match = m
				break
			}
		}
		if cueIdx == -1 || cueIdx >= len(lines)-1 {
			continue
		}
		text := strings.TrimSpace(strings.Join(lines[cueIdx+1:], "\n"))
		if text == "" {
			continue
		}
		entries = append(entries, map[string]any{
			"index":   len(entries) + 1,
			"startMs": subtitleTimeToMs(match[1]),
			"endMs":   subtitleTimeToMs(match[2]),
			"text":    text,
		})
	}
	return entries
}

func UserConversation(repo *repository.Repository, tx *gorm.DB, userID, conversationID string) (taskbinding.ConversationView, error) {
	if repo == nil {
		return taskbinding.ConversationView{}, gorm.ErrRecordNotFound
	}
	row, err := repo.CreationConversation(tx, userID, conversationID)
	if err != nil {
		return taskbinding.ConversationView{}, err
	}
	view := taskbinding.ConversationView{
		ID:       row.ConversationID,
		Revision: row.Revision,
		Deleted:  row.Deleted,
	}
	if !row.Deleted {
		view.Document = []byte(row.Document)
	}
	return view, nil
}

func AttachConversationMessage(repo *repository.Repository, tx *gorm.DB, userID string, input taskbinding.MessageAttachInput) (taskbinding.ConversationView, error) {
	var svc *conversation.Service
	if repo == nil {
		svc = conversation.New(nil)
	} else {
		svc = conversation.New(conversation.NewStore(repo))
		if tx != nil {
			svc = svc.WithTx(tx)
		}
	}
	record, err := svc.AttachMessageResult(userID, conversation.AttachInput{
		ConversationID: input.ConversationID,
		MessageID:      input.MessageID,
		TaskID:         input.TaskID,
		EffectKey:      input.EffectKey,
		ResultURLs:     input.ResultURLs,
		Status:         input.Status,
		Content:        input.Content,
	})
	if err != nil {
		return taskbinding.ConversationView{}, MapConversationAttachError(err)
	}
	return taskbinding.ConversationView{
		ID:       record.ID,
		Revision: record.Revision,
		Deleted:  record.Deleted,
		Document: record.Document,
	}, nil
}

func MapConversationAttachError(err error) error {
	if err == nil {
		return nil
	}
	var convErr *conversation.Error
	if !errors.As(err, &convErr) {
		return err
	}
	switch convErr.Reason {
	case conversation.ReasonNotFound:
		return &taskbinding.Error{Status: 404, Reason: "conversation_deleted", Message: convErr.Message}
	case conversation.ReasonDeleted:
		return &taskbinding.Error{Status: 409, Reason: "conversation_deleted", Message: convErr.Message}
	case conversation.ReasonMessageTaskMismatch:
		return &taskbinding.Error{Status: 409, Reason: "message_task_mismatch", Message: convErr.Message}
	case conversation.ReasonStaleRevision, conversation.ReasonConflict:
		return &taskbinding.Error{Status: 409, Reason: "stale_revision", Message: convErr.Message}
	default:
		return &taskbinding.Error{Status: convErr.Status, Reason: convErr.Reason, Message: convErr.Message}
	}
}
