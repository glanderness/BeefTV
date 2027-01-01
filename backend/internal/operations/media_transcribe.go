package operations

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"strings"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/transcription"
)

// MediaTranscriptionClientResolver resolves a transcription.Client for either
// free local Whisper (modelID == "") or paid cloud Whisper (modelID != "").
type MediaTranscriptionClientResolver interface {
	ResolveMediaTranscriptionClient(ctx context.Context, modelID string) (*transcription.Client, error)
}

type mediaTranscribeArgs struct {
	CanvasID        string `json:"canvasId"`
	NodeID          string `json:"nodeId,omitempty"`
	AssetID         string `json:"assetId,omitempty"`
	ResourceID      string `json:"resourceId,omitempty"`
	ExpectedVersion string `json:"expectedVersion,omitempty"`
	Language        string `json:"language,omitempty"`
	Model           string `json:"model,omitempty"`
	WordTimestamps  bool   `json:"wordTimestamps,omitempty"`
}

type mediaTranscribeOpener struct {
	opener   MediaSourceOpener
	userID   string
	mimeType string
}

func (o mediaTranscribeOpener) Open(ctx context.Context, resourceID string) (transcription.Media, io.ReadCloser, error) {
	reader, err := o.opener.OpenMediaResource(ctx, o.userID, resourceID)
	if err != nil {
		return transcription.Media{}, nil, err
	}
	return transcription.Media{MimeType: o.mimeType}, reader, nil
}

func registerMediaTranscribe(r *Registry) {
	r.Register(Op{
		ID:              "media.transcribe",
		AssistantCanvas: true,
		ReadOnly:        true,
		ReplayUnsafe:    true,
		Scope:           ScopeCanvas,
		Summary:         "音视频转写字幕与SRT（桌面端省略model走本地免费whisper，网页版省略model走云端ASR额度，指定model走云端模型）",
		Params: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{` +
			`"canvasId":{"type":"string"},` +
			`"nodeId":{"type":"string"},` +
			`"assetId":{"type":"string"},` +
			`"resourceId":{"type":"string"},` +
			`"expectedVersion":{"type":"string"},` +
			`"language":{"type":"string","description":"可选 ISO 语言码，如 zh、en；省略自动识别"},` +
			`"model":{"type":"string","description":"可选云端转写模型；省略使用本地免费 whisper.cpp，填官方模型 ID 走官方云端转写，填 <channelId>::<modelId> 走第三方 OpenAI 兼容 /v1/audio/transcriptions 转写"},` +
			`"wordTimestamps":{"type":"boolean","description":"可选，为 true 时在云端转写请求词级时间戳（timestamp_granularities[]=word）；若上游或本地不支持则优雅降级仅返回 segments 且 wordTimestampsAvailable=false"}` +
			`},"required":["canvasId"]}`),
		Handler: runMediaTranscribe,
	})
}

func resolveTranscriptionClientForOp(ctx *Context, modelID string) (*transcription.Client, error) {
	if resolver, ok := ctx.Domain.(MediaTranscriptionClientResolver); ok {
		client, err := resolver.ResolveMediaTranscriptionClient(ctx.Context, modelID)
		if err != nil {
			return nil, PreconditionFailed("media_transcribe_unavailable", err.Error(), nil)
		}
		if client == nil {
			return nil, PreconditionFailed("media_transcribe_unavailable", "转写服务未配置", nil)
		}
		return client, nil
	}
	if modelID != "" {
		return nil, Unsupported("media_transcribe_unavailable", "当前工作区不支持云端语音转写")
	}
	baseURL := transcription.ResolveLocalWhisperBaseURL()
	if baseURL == "" {
		return nil, PreconditionFailed("media_transcribe_unavailable", transcription.LocalWhisperUnconfiguredMessage, nil)
	}
	return transcription.NewClient(baseURL), nil
}

func runMediaTranscribe(ctx *Context, raw json.RawMessage) (any, error) {
	var args mediaTranscribeArgs
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	args.Model = strings.TrimSpace(args.Model)
	args.Language = strings.TrimSpace(args.Language)
	args.ExpectedVersion = strings.TrimSpace(args.ExpectedVersion)
	if len([]rune(args.Language)) > 32 || len([]rune(args.Model)) > 160 {
		return nil, InvalidArg("invalid_media_transcribe", "转写参数长度超出限制")
	}
	// Reject explicit paid cloud Whisper in read-only mode BEFORE resolving the
	// client so read-only callers never trigger outbound catalog refreshes.
	if args.Model != "" && ctx.Caller.ReadOnly {
		return nil, newError(CodeReadOnly, "read_only_client", "只读客户端不能调用云端付费语音转写", nil)
	}
	if args.Model != "" && ctx.Caller.Kind == CallerExternal {
		if guardErr := checkExternalPaidTranscribeGuardrail(ctx); guardErr != nil {
			return nil, guardErr
		}
	}

	resourceID, err := resolveMediaResource(ctx, mediaArgs{
		CanvasID:   args.CanvasID,
		NodeID:     args.NodeID,
		AssetID:    args.AssetID,
		ResourceID: args.ResourceID,
	})
	if err != nil {
		return nil, err
	}
	resource, err := ctx.Domain.OwnedReadyResource(ctx.UserID, resourceID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	if resource == nil || resource.Size > maxMediaSourceBytes {
		return nil, PreconditionFailed("media_too_large", "当前媒体转写支持 256 MiB 以内的素材", nil)
	}
	if !transcription.IsTranscribableMIME(resource.MimeType) {
		return nil, InvalidArg("media_transcribe_unsupported_mime", "仅支持音视频文件转写")
	}

	var version string
	if resource.Provider == model.ResourceProviderCloudSync && len(strings.TrimSpace(resource.ETag)) == 64 {
		version = strings.ToLower(strings.TrimSpace(resource.ETag))
		if args.ExpectedVersion != "" && version != args.ExpectedVersion {
			return nil, Conflict("stale_media_version", "素材内容已变化，请将 expectedVersion 设为 details.currentVersion（或省略 expectedVersion）后重试；如需先确认最新素材内容，可重新读取 media.overview", map[string]any{"currentVersion": version})
		}
	} else if args.ExpectedVersion != "" {
		opener, ok := ctx.Domain.(MediaSourceOpener)
		if !ok {
			return nil, Unsupported("media_unavailable", "当前工作区不支持媒体读取")
		}
		reader, openErr := opener.OpenMediaResource(ctx.Context, ctx.UserID, resourceID)
		if openErr != nil {
			return nil, PreconditionFailed("media_read_failed", "媒体读取失败", nil)
		}
		hash := sha256.New()
		n, copyErr := io.Copy(hash, io.LimitReader(reader, maxMediaSourceBytes+1))
		closeErr := reader.Close()
		if copyErr != nil || closeErr != nil {
			return nil, PreconditionFailed("media_read_failed", "媒体读取失败", nil)
		}
		if n > maxMediaSourceBytes {
			return nil, PreconditionFailed("media_too_large", "当前媒体转写支持 256 MiB 以内的素材", nil)
		}
		version = hex.EncodeToString(hash.Sum(nil))
		if version != args.ExpectedVersion {
			return nil, Conflict("stale_media_version", "素材内容已变化，请将 expectedVersion 设为 details.currentVersion（或省略 expectedVersion）后重试；如需先确认最新素材内容，可重新读取 media.overview", map[string]any{"currentVersion": version})
		}
	}

	if cloudDeriver, hasCloudMedia := ctx.MediaDeriver.(interface {
		CloudMedia() localasset.CloudMediaBackend
	}); args.Model == "" && hasCloudMedia && cloudDeriver != nil && cloudDeriver.CloudMedia() != nil {
		if ctx.Caller.ReadOnly {
			return nil, newError(CodeReadOnly, "read_only_client", "只读客户端不能调用云端语音转写", nil)
		}
		var permit *paidSyncPermit
		if ctx.Caller.Kind == CallerExternal {
			if guardErr := checkExternalPaidTranscribeGuardrail(ctx); guardErr != nil {
				return nil, guardErr
			}
		} else if ctx.Caller.Kind == CallerAssistant {
			if ctx.DB() == nil {
				return nil, PreconditionFailed("approval_required", "云端语音转写需要用户批准或有效制作预算包授权", map[string]any{
					"kind":   model.MandateKindMediaTranscribe,
					"reason": "no_active_mandate",
				})
			}
			digest := mediaTranscribeTargetDigest(args.CanvasID, args.NodeID, args.AssetID, resourceID, args.ExpectedVersion, "tencent-mps")
			var permitErr error
			permit, permitErr = acquirePaidSyncPermit(ctx, args.CanvasID, model.MandateKindMediaTranscribe, "media.transcribe", digest)
			if permitErr != nil {
				return nil, permitErr
			}
		}
		reqID := strings.TrimSpace(ctx.OperationID)
		if reqID != "" {
			reqID = "op-" + reqID
		} else {
			normLang := strings.TrimSpace(args.Language)
			if normLang == "" || strings.EqualFold(normLang, "auto") {
				normLang = "zh_en"
			}
			sum := sha256.Sum256([]byte(strings.Join([]string{
				"media-transcribe-v1",
				strings.TrimSpace(ctx.UserID),
				strings.TrimSpace(resource.Bucket),
				strings.ToLower(strings.TrimSpace(resource.ETag)),
				normLang,
				"srt",
			}, "\x00")))
			reqID = "asr-" + hex.EncodeToString(sum[:24])
		}
		result, cloudErr := cloudDeriver.CloudMedia().TranscribeResource(ctx.Context, ctx.UserID, resourceID, args.Language, reqID, "", nil, nil)
		if cloudErr != nil {
			if permit != nil {
				permit.Release()
			}
			return nil, PreconditionFailed("media_transcribe_failed", cloudErr.Error(), nil)
		}
		if permit != nil {
			permit.Settle("")
		}
		return map[string]any{
			"source": MediaSource{
				CanvasID:   args.CanvasID,
				NodeID:     args.NodeID,
				AssetID:    args.AssetID,
				ResourceID: resourceID,
				Version:    version,
			},
			"mode":                    "cloud",
			"provider":                "tencent-mps",
			"segments":                result.Segments,
			"srt":                     result.SRT,
			"language":                result.Language,
			"wordTimestampsAvailable": false,
		}, nil
	}

	opener, ok := ctx.Domain.(MediaSourceOpener)
	if !ok {
		return nil, Unsupported("media_unavailable", "当前工作区不支持媒体读取")
	}

	client, err := resolveTranscriptionClientForOp(ctx, args.Model)
	if err != nil {
		return nil, err
	}

	// Billing security: treat ANY non-empty model (requested OR resolved by workspace config)
	// as paid cloud Whisper requiring read-write privilege and atomic ProductionMandate / approval.
	effectiveModel := strings.TrimSpace(client.Model)
	if effectiveModel == "" {
		effectiveModel = args.Model
	}
	isPaidCloud := effectiveModel != ""

	var permit *paidSyncPermit
	if isPaidCloud {
		if ctx.Caller.ReadOnly {
			return nil, newError(CodeReadOnly, "read_only_client", "只读客户端不能调用云端付费语音转写", nil)
		}
		if ctx.Caller.Kind == CallerExternal {
			if guardErr := checkExternalPaidTranscribeGuardrail(ctx); guardErr != nil {
				return nil, guardErr
			}
		} else if ctx.Caller.Kind == CallerAssistant {
			if ctx.DB() == nil {
				return nil, PreconditionFailed("approval_required", "云端语音转写需要用户批准或有效制作预算包授权", map[string]any{
					"kind":   model.MandateKindMediaTranscribe,
					"reason": "no_active_mandate",
				})
			}
			digest := mediaTranscribeTargetDigest(args.CanvasID, args.NodeID, args.AssetID, resourceID, args.ExpectedVersion, effectiveModel)
			var permitErr error
			permit, permitErr = acquirePaidSyncPermit(ctx, args.CanvasID, model.MandateKindMediaTranscribe, "media.transcribe", digest)
			if permitErr != nil {
				return nil, permitErr
			}
		}
	}

	effectiveResourceID := resourceID
	effectiveMimeType := resource.MimeType
	if isPaidCloud {
		if cloudDeriver, hasCloudMedia := ctx.MediaDeriver.(interface {
			CloudMedia() localasset.CloudMediaBackend
		}); hasCloudMedia && cloudDeriver != nil && cloudDeriver.CloudMedia() != nil && !transcription.IsDirectCloudAudioMIME(resource.MimeType) {
			artifactKey := strings.ToLower(strings.TrimSpace(resource.ETag))
			if artifactKey == "" {
				artifactKey = strings.TrimSpace(resourceID)
			}
			artifactIdentity := "beeftv-asr-audio:" + artifactKey
			audioReqID := "asraud-" + strings.TrimSpace(ctx.OperationID)
			if audioReqID == "asraud-" {
				audioReqID = "asraud-" + artifactKey
			}
			audioRes, extractErr := cloudDeriver.CloudMedia().ExtractVideoAudioOnly(ctx.Context, ctx.UserID, resourceID, audioReqID, "", artifactIdentity, nil, nil)
			if extractErr != nil || audioRes == nil {
				if permit != nil {
					permit.Release()
				}
				msg := "云端音轨提取失败，请稍后重试"
				if extractErr != nil {
					msg = extractErr.Error()
				}
				return nil, PreconditionFailed("media_transcribe_failed", msg, nil)
			}
			effectiveResourceID = audioRes.ID
			if strings.TrimSpace(audioRes.MimeType) != "" {
				effectiveMimeType = audioRes.MimeType
			} else {
				effectiveMimeType = "audio/mpeg"
			}
		}
	}

	clientCopy := *client
	clientCopy.WordTimestamps = args.WordTimestamps
	executor := &transcription.Executor{
		Media:  mediaTranscribeOpener{opener: opener, userID: ctx.UserID, mimeType: effectiveMimeType},
		Client: &clientCopy,
	}
	result, runErr := executor.Run(ctx.Context, effectiveResourceID, args.Language, nil)
	if runErr != nil {
		if permit != nil {
			permit.Release()
		}
		return nil, PreconditionFailed("media_transcribe_failed", runErr.Error(), nil)
	}
	if permit != nil {
		permit.Settle("")
	}

	mode := "local"
	if isPaidCloud {
		mode = "cloud"
	}
	out := map[string]any{
		"source": MediaSource{
			CanvasID:   args.CanvasID,
			NodeID:     args.NodeID,
			AssetID:    args.AssetID,
			ResourceID: resourceID,
			Version:    version,
		},
		"mode":                    mode,
		"segments":                result.Segments,
		"srt":                     result.SRT,
		"language":                result.Language,
		"wordTimestampsAvailable": result.WordTimestampsAvailable,
	}
	if args.WordTimestamps && len(result.Words) > 0 {
		out["words"] = result.Words
	}
	if effectiveModel != "" {
		out["model"] = effectiveModel
	}
	return out, nil
}

func checkExternalPaidTranscribeGuardrail(ctx *Context) error {
	if ctx.Caller.EffectiveApprovalMode() == ApprovalModeAsk {
		return PermissionDenied(
			"generation_approval_required",
			"当前凭据设为「每次问我」，禁止外部 Agent 直接发起云端付费语音转写；桌面端可省略 model 使用免费本地 Whisper，或在「BeefTV MCP」页调整连接审批策略",
		)
	}
	return CheckExternalBusinessPaidGuardrail(ctx.DB())
}
