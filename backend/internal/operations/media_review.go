package operations

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

const (
	maxMediaReviewCompareWith = 2
	maxMediaReviewLabelRunes  = 64
)

// MediaReviewPart pairs one bounded media clip with an optional comparison label.
type MediaReviewPart struct {
	Label string    `json:"label,omitempty"`
	Part  MediaPart `json:"part"`
}

// MediaReviewer performs one bounded inference over bytes already authorized by
// the media operation. It has no tools, project writes, or recovery loop.
type MediaReviewer interface {
	ReviewMedia(context.Context, []MediaReviewPart, string) (MediaReviewObservation, error)
}

// MediaReviewAvailability reports whether the workspace currently has a usable
// multimodal review model configured without making any outbound model call.
type MediaReviewAvailability struct {
	Available bool   `json:"available"`
	Model     string `json:"model,omitempty"`
	Reason    string `json:"reason,omitempty"`
}

// MediaReviewAvailabilityChecker is optional: lets media.overview tell callers
// upfront whether media.review is ready or needs defaultModels.mediaReviewModel.
type MediaReviewAvailabilityChecker interface {
	MediaReviewAvailability(context.Context) MediaReviewAvailability
}

type MediaReviewObservation struct {
	Model     string          `json:"model"`
	RequestID string          `json:"requestId,omitempty"`
	Text      string          `json:"observations"`
	Usage     json.RawMessage `json:"usage,omitempty"`
}

type mediaReviewCompareArgs struct {
	Label           string `json:"label,omitempty"`
	NodeID          string `json:"nodeId,omitempty"`
	AssetID         string `json:"assetId,omitempty"`
	ResourceID      string `json:"resourceId,omitempty"`
	ExpectedVersion string `json:"expectedVersion"`
	StartMs         int64  `json:"startMs,omitempty"`
	EndMs           int64  `json:"endMs,omitempty"`
	Mode            string `json:"mode"`
}

type mediaReviewArgs struct {
	CanvasID        string                   `json:"canvasId"`
	NodeID          string                   `json:"nodeId,omitempty"`
	AssetID         string                   `json:"assetId,omitempty"`
	ResourceID      string                   `json:"resourceId,omitempty"`
	ExpectedVersion string                   `json:"expectedVersion"`
	StartMs         int64                    `json:"startMs"`
	EndMs           int64                    `json:"endMs"`
	Mode            string                   `json:"mode,omitempty"`
	Label           string                   `json:"label,omitempty"`
	CompareWith     []mediaReviewCompareArgs `json:"compareWith,omitempty"`
	Question        string                   `json:"question"`
}

type mediaReviewComparedReceipt struct {
	Label       string      `json:"label"`
	Mode        string      `json:"mode"`
	Source      MediaSource `json:"source"`
	DurationMs  int64       `json:"durationMs"`
	HasAudio    bool        `json:"hasAudio"`
	MediaSHA256 string      `json:"mediaSHA256"`
}

func registerMediaReview(r *Registry) {
	r.Register(Op{ID: "media.review", AssistantCanvas: true, ReadOnly: true, ReplayUnsafe: true, Scope: ScopeCanvas,
		Summary: "独立多模态审片（可能收费，单段≤15秒；video 模式优先合看画面与内嵌音轨，未读到音轨可补 mode=audio；可选 compareWith 附带 1–2 个对照参考图/视频/音频做跨镜一致性或版本对比）",
		Params:  json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"canvasId":{"type":"string","description":"所属画布 ID"},"nodeId":{"type":"string","description":"待审画布节点 ID（与 assetId 互斥；nodeId/assetId/resourceId 至少传其一；多图主体卡只传 nodeId 默认取主图）"},"assetId":{"type":"string","description":"待审素材库素材 ID（与 nodeId 互斥；含多资源时须搭配 resourceId）"},"resourceId":{"type":"string","description":"具体资源文件 ID（可搭配 nodeId/assetId 指定多图卡的三视图等副图，或单传已拥有的 resourceId）"},"expectedVersion":{"type":"string","description":"由 media.overview 返回的 source.version（防旧版本误审）"},"startMs":{"type":"integer","description":"待审片段起始毫秒；mode=image 时传 0，mode=video/audio 时须满足 0 <= startMs < endMs 且跨度 <= 15000"},"endMs":{"type":"integer","description":"待审片段结束毫秒；mode=image 时传 0，mode=video/audio 时跨度 <= 15000"},"mode":{"type":"string","enum":["video","audio","image"],"description":"主素材审片模态，省略默认 video"},"label":{"type":"string","description":"可选；主素材对照标签（最多 64 字，如“镜头2-新版”），省略时多素材对照默认称“待审主体”"},"compareWith":{"type":"array","maxItems":2,"description":"可选；附带 1–2 个对照参考素材做同屏跨镜一致性或新版/旧版对比（混合模态需审片模型同时支持对应模态）","items":{"type":"object","additionalProperties":false,"properties":{"label":{"type":"string","description":"可选；对照素材标签（最多 64 字，如“主角定妆图”或“旧版 v1”）"},"nodeId":{"type":"string","description":"对照画布节点 ID（与 assetId 互斥；nodeId/assetId/resourceId 至少传其一）"},"assetId":{"type":"string","description":"对照素材库素材 ID（与 nodeId 互斥，如原地重做后留存的旧版素材）"},"resourceId":{"type":"string","description":"具体对照资源文件 ID（多图角色卡查三视图时可配 nodeId+resourceId 或单传 resourceId）"},"expectedVersion":{"type":"string","description":"该对照素材经 media.overview 获取的 source.version"},"startMs":{"type":"integer","description":"对照片段起始毫秒；mode=image 时可省略或传 0，mode=video/audio 时必填且跨度 <= 15000"},"endMs":{"type":"integer","description":"对照片段结束毫秒；mode=image 时可省略或传 0，mode=video/audio 时必填且跨度 <= 15000"},"mode":{"type":"string","enum":["video","audio","image"],"description":"对照素材模态（必填）：image / video / audio"}},"required":["expectedVersion","mode"]}},"question":{"type":"string","description":"具体审查或对照问题（审片结果中的时间点从各自切片 startMs 起算）"}},"required":["canvasId","expectedVersion","startMs","endMs","question"]}`), Handler: runMediaReview})
}

func validateMediaReviewTarget(nodeID, assetID, resourceID, mode, expectedVersion, label string, startMs, endMs int64, prefix string) error {
	trimmedNode := strings.TrimSpace(nodeID)
	trimmedAsset := strings.TrimSpace(assetID)
	trimmedRes := strings.TrimSpace(resourceID)
	if trimmedNode == "" && trimmedAsset == "" && trimmedRes == "" {
		return InvalidArg("invalid_media_target", prefix+"请提供 nodeId、assetId 或 resourceId 之一")
	}
	if trimmedNode != "" && trimmedAsset != "" {
		return InvalidArg("invalid_media_target", prefix+"nodeId 与 assetId 不能同时传入，请只指定其中之一（可搭配 resourceId 指定具体文件）")
	}
	if mode != "video" && mode != "audio" && mode != "image" {
		return InvalidArg("invalid_media_mode", prefix+"mode 必须是 video、audio 或 image")
	}
	if strings.TrimSpace(expectedVersion) == "" {
		return InvalidArg("invalid_media_review", prefix+"请提供素材版本 expectedVersion")
	}
	if len([]rune(strings.TrimSpace(label))) > maxMediaReviewLabelRunes {
		return InvalidArg("invalid_media_review", prefix+"label 长度不能超过 64 个字符")
	}
	if mode == "image" {
		if startMs != 0 || endMs != 0 {
			return InvalidArg("invalid_media_review", prefix+"图片审片必须传 startMs=0、endMs=0")
		}
		return nil
	}
	if startMs < 0 || endMs <= startMs || endMs-startMs > 15000 {
		return InvalidArg("invalid_media_review", prefix+"请提供 15 秒以内的有效区间（0 <= startMs < endMs 且跨度 <= 15000ms）")
	}
	return nil
}

func extractMediaReviewPart(ctx *Context, canvasID, nodeID, assetID, resourceID, expectedVersion, mode string, startMs, endMs int64) (MediaResult, MediaPart, error) {
	inspectMode := mode
	if mode == "image" {
		inspectMode = "frames"
	}
	params, _ := json.Marshal(mediaArgs{
		CanvasID:        canvasID,
		NodeID:          nodeID,
		AssetID:         assetID,
		ResourceID:      resourceID,
		ExpectedVersion: expectedVersion,
		StartMs:         startMs,
		EndMs:           endMs,
		Mode:            inspectMode,
	})
	value, err := runMedia(ctx, "media.inspect", params)
	if err != nil {
		return MediaResult{}, MediaPart{}, err
	}
	media := value.(MediaResult)
	switch mode {
	case "image":
		if media.Image == nil || len(media.Content) != 1 || !strings.HasPrefix(media.Content[0].MimeType, "image/") {
			return MediaResult{}, MediaPart{}, InvalidArg("media_review_requires_image", "图片审片工具需要图片素材（若对照视频请传 mode=video 及 15 秒以内区间）")
		}
		return media, media.Content[0], nil
	case "audio":
		if len(media.Content) != 1 || media.Content[0].MimeType != "audio/wav" {
			return MediaResult{}, MediaPart{}, InvalidArg("media_review_requires_audio", "审片工具需要音频素材")
		}
		return media, media.Content[0], nil
	default:
		if len(media.Content) != 1 || media.Content[0].MimeType != "video/mp4" {
			return MediaResult{}, MediaPart{}, InvalidArg("media_review_requires_video", "审片工具需要视频素材")
		}
		return media, media.Content[0], nil
	}
}

func runMediaReview(ctx *Context, raw json.RawMessage) (any, error) {
	var args mediaReviewArgs
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if args.Mode == "" {
		args.Mode = "video"
	}
	if strings.TrimSpace(args.Question) == "" || len([]rune(args.Question)) > 4000 {
		return nil, InvalidArg("invalid_media_review", "请提供素材版本和审查问题")
	}
	if err := validateMediaReviewTarget(args.NodeID, args.AssetID, args.ResourceID, args.Mode, args.ExpectedVersion, args.Label, args.StartMs, args.EndMs, ""); err != nil {
		return nil, err
	}
	if len(args.CompareWith) > maxMediaReviewCompareWith {
		return nil, InvalidArg("invalid_media_review", fmt.Sprintf("compareWith 最多附带 %d 个对照素材", maxMediaReviewCompareWith))
	}
	for i, ref := range args.CompareWith {
		if err := validateMediaReviewTarget(ref.NodeID, ref.AssetID, ref.ResourceID, ref.Mode, ref.ExpectedVersion, ref.Label, ref.StartMs, ref.EndMs, fmt.Sprintf("compareWith[%d]：", i)); err != nil {
			return nil, err
		}
	}
	reviewer, ok := ctx.Domain.(MediaReviewer)
	if !ok {
		return nil, Unsupported("media_review_unavailable", "当前工作区未配置审片模型")
	}

	media, primaryPart, err := extractMediaReviewPart(ctx, args.CanvasID, args.NodeID, args.AssetID, args.ResourceID, args.ExpectedVersion, args.Mode, args.StartMs, args.EndMs)
	if err != nil {
		return nil, err
	}

	parts := make([]MediaReviewPart, 0, 1+len(args.CompareWith))
	parts = append(parts, MediaReviewPart{Label: strings.TrimSpace(args.Label), Part: primaryPart})

	comparedSources := make([]mediaReviewComparedReceipt, 0, len(args.CompareWith))
	for i, ref := range args.CompareWith {
		refMedia, refPart, refErr := extractMediaReviewPart(ctx, args.CanvasID, ref.NodeID, ref.AssetID, ref.ResourceID, ref.ExpectedVersion, ref.Mode, ref.StartMs, ref.EndMs)
		if refErr != nil {
			return nil, refErr
		}
		label := strings.TrimSpace(ref.Label)
		if label == "" {
			label = fmt.Sprintf("对照参考%d", i+1)
		}
		parts = append(parts, MediaReviewPart{Label: label, Part: refPart})
		comparedSources = append(comparedSources, mediaReviewComparedReceipt{
			Label:       label,
			Mode:        ref.Mode,
			Source:      refMedia.Source,
			DurationMs:  refMedia.DurationMs,
			HasAudio:    refMedia.HasAudio,
			MediaSHA256: refPart.SHA256,
		})
	}

	observation, err := reviewer.ReviewMedia(ctx.Context, parts, args.Question)
	if err != nil {
		return nil, err
	}
	note := "指定片段已交给审片模型；观察可能有遗漏，需与原始要求及可见画面对照。时间位置以截取片段起点为0，加上source.startMs后才是原素材位置。"
	switch {
	case len(comparedSources) > 0:
		note = "主素材与对照参考素材已一并交给独立多模态审片模型对比审查；视频/音频秒数以各自截取片段起点为0，需分别加上对应 source.startMs 才是原素材位置。观察可能有遗漏，若审片指出具体秒数缺陷，请结合该秒抽帧核实。"
	case args.Mode == "video" && media.HasAudio:
		note = "指定视频片段（含画面与内嵌音轨）已交给多模态审片模型审查；若结果已覆盖所需声音结论则无需重复调用 mode=audio，若模型提示未读到音轨或需专门核实对白/音效/配乐可对同区间补调 mode=audio。观察可能有遗漏，需与原始要求及可见画面对照。时间位置以截取片段起点为0，加上source.startMs后才是原素材位置。"
	case args.Mode == "audio":
		note = "指定音频片段已交给审片模型；观察可能有遗漏，需与原始要求及实际声音对照，不表示主模型亲自听取。时间位置以截取片段起点为0，加上source.startMs后才是原素材位置。"
	case args.Mode == "image":
		note = "指定图片已交给审片模型；观察可能有遗漏，需与原始要求及可见画面对照。"
	}
	resp := map[string]any{
		"source":      media.Source,
		"durationMs":  media.DurationMs,
		"hasAudio":    media.HasAudio,
		"mediaSHA256": primaryPart.SHA256,
		"review":      observation,
		"note":        note,
	}
	if len(comparedSources) > 0 {
		resp["comparedSources"] = comparedSources
	}
	return resp, nil
}
