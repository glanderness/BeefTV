package operations

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/mediatools"
)

// ProofReelBuilder is an optional local media-deriver capability exposed by desktop asset.Service.
type ProofReelBuilder interface {
	BuildProofReel(ctx context.Context, userID string, sources []localasset.ProofReelSourceInput, opts mediatools.ProofReelOptions, idempotencyKey string) (*localasset.DerivedVideoResult, error)
}

func registerCanvasVideoProofReelOps(r *Registry) {
	r.Register(Op{
		AssistantCanvas: true,
		ReplaySafe:      true,
		ID:              "canvas.video.proof_reel",
		Category:        "media",
		Summary:         "免费本地将画布上的角色定妆、首帧、分镜视频与成片按序拼接成 30–45 秒 AI 制作过程证明视频（微信 12-01 / 平台原创申诉用）",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{` +
			`"canvasId":{"type":"string"},` +
			`"expectedRevision":{"type":"integer","minimum":0},` +
			`"nodeIds":{"type":"array","items":{"type":"string"},"minItems":1,"maxItems":12,"description":"可选，按展示顺序指定图片/视频节点 ID；省略时自动按「角色定妆→关键帧→分镜视频→终片」挑取画布已就绪节点"},` +
			`"targetDurationSec":{"type":"integer","minimum":30,"maximum":45,"description":"目标时长（30–45 秒，默认 36 秒）"},` +
			`"aspectRatio":{"type":"string","enum":["9:16","16:9"],"description":"输出画幅比例；省略时自动按画布成片方向推断，默认 9:16"},` +
			`"labelText":{"type":"string","maxLength":40,"description":"左上角过程标识文案，默认「AI制作过程证明」"},` +
			`"title":{"type":"string","description":"可选自定义新视频节点标题"}` +
			`},"required":["canvasId","expectedRevision"]}`),
		Handler: opCanvasVideoProofReel,
	})
}

type proofReelCandidate struct {
	nodeID     string
	kind       string
	title      string
	resourceID string
	node       map[string]any
}

func opCanvasVideoProofReel(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		CanvasID          string   `json:"canvasId"`
		ExpectedRevision  *int64   `json:"expectedRevision"`
		NodeIDs           []string `json:"nodeIds"`
		TargetDurationSec int      `json:"targetDurationSec"`
		AspectRatio       string   `json:"aspectRatio"`
		LabelText         string   `json:"labelText"`
		Title             string   `json:"title"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	args.CanvasID = strings.TrimSpace(args.CanvasID)
	if args.CanvasID == "" || args.ExpectedRevision == nil || *args.ExpectedRevision < 0 {
		return nil, InvalidArg("invalid_params", "canvasId 和 expectedRevision 必填")
	}
	if IsWebMode() {
		return nil, Unsupported("proof_reel_desktop_only", "网页版暂不支持本地 FFmpeg 合成过程证明视频，请在桌面端执行")
	}
	builder, ok := ctx.MediaDeriver.(ProofReelBuilder)
	if !ok || builder == nil {
		return nil, Unsupported("media_derive_unavailable", "当前工作区未启用本地过程证明视频合成能力")
	}

	docRaw, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(docRaw, &doc); err != nil {
		return nil, AsError(err)
	}
	if rev := canvasRevision(doc); rev != *args.ExpectedRevision {
		return nil, Conflict("revision_conflict", "画布已变化，请重新读取", map[string]any{"currentRevision": rev})
	}

	selected, err := selectProofReelCandidates(ctx, args.CanvasID, doc, args.NodeIDs)
	if err != nil {
		return nil, err
	}
	aspectRatio := strings.TrimSpace(args.AspectRatio)
	if aspectRatio == "" {
		aspectRatio = inferProofReelAspectRatio(selected)
	}
	normalized, err := mediatools.NormalizeProofReelOptions(mediatools.ProofReelOptions{
		TargetDurationSec: args.TargetDurationSec,
		AspectRatio:       aspectRatio,
		LabelText:         args.LabelText,
	})
	if err != nil {
		return nil, InvalidArg("invalid_params", err.Error())
	}

	sources := make([]localasset.ProofReelSourceInput, 0, len(selected))
	sourceNodeIDs := make([]string, 0, len(selected))
	anchorNode := selected[len(selected)-1].node
	for _, item := range selected {
		sources = append(sources, localasset.ProofReelSourceInput{
			Kind:       item.kind,
			ResourceID: item.resourceID,
		})
		sourceNodeIDs = append(sourceNodeIDs, item.nodeID)
	}

	deriveCtx, cancel := context.WithTimeout(ctx.Context, videoDeriveOpTimeout)
	defer cancel()
	derived, err := builder.BuildProofReel(deriveCtx, ctx.UserID, sources, normalized, ctx.OperationID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	if err := verifyTurnOpenBeforeDeriveCommit(ctx, args.CanvasID); err != nil {
		return nil, err
	}

	requestedTitle := strings.TrimSpace(args.Title)
	if requestedTitle == "" {
		requestedTitle = fmt.Sprintf("AI 制作过程证明（%ds）", normalized.TargetDurationSec)
	}
	nodes := canvasNodes(doc)
	doc["nodes"] = nodes
	title := canvasDeliveryTitle(doc, requestedTitle)
	srcX, srcY, srcW, _ := nodeGeometry(anchorNode, "video")
	nodeW, nodeH := derivedMediaNodeSize("video", derived.Video)
	nodeID := newDerivedNodeID("proof")
	primarySourceID := sourceNodeIDs[len(sourceNodeIDs)-1]
	nodes = append(nodes, buildDerivedMediaNode(nodeID, "video", title, srcX+srcW+96, srcY, nodeW, nodeH, derived.Video, primarySourceID, map[string]any{
		"derivedKind":         "proof_reel",
		"proofReelStageCount": len(sources),
		"proofReelTargetSec":  normalized.TargetDurationSec,
		"proofReelLabel":      normalized.LabelText,
		"proofSourceNodeIds":  sourceNodeIDs,
	}))
	doc["nodes"] = nodes
	encoded, err := json.Marshal(doc)
	if err != nil {
		return nil, AsError(err)
	}
	summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, args.CanvasID, *args.ExpectedRevision, encoded)
	if err != nil {
		return nil, mapDomainError(err)
	}
	durationMs := derived.DurationMs
	if durationMs <= 0 {
		durationMs = derived.Video.DurationMs
	}
	return map[string]any{
		"canvasId":      args.CanvasID,
		"nodeId":        nodeID,
		"title":         title,
		"resourceId":    derived.Video.ID,
		"mimeType":      derived.Video.MimeType,
		"width":         derived.Video.Width,
		"height":        derived.Video.Height,
		"durationMs":    durationMs,
		"stageCount":    len(sources),
		"sourceNodeIds": sourceNodeIDs,
		"aspectRatio":   normalized.AspectRatio,
		"revision":      summary.Revision,
		"local":         true,
		"charged":       false,
	}, nil
}

func selectProofReelCandidates(ctx *Context, canvasID string, doc map[string]any, explicitIDs []string) ([]proofReelCandidate, error) {
	if len(explicitIDs) > mediatools.MaxProofReelStages {
		return nil, InvalidArg("invalid_params", fmt.Sprintf("nodeIds 最多传 %d 个节点", mediatools.MaxProofReelStages))
	}
	if len(explicitIDs) > 0 {
		out := make([]proofReelCandidate, 0, len(explicitIDs))
		for _, rawID := range explicitIDs {
			nodeID := strings.TrimSpace(rawID)
			if nodeID == "" {
				continue
			}
			node := findDocNode(doc, nodeID)
			if node == nil {
				return nil, NotFound("node_not_found", fmt.Sprintf("节点 %s 不在当前画布", nodeID))
			}
			kind := strings.ToLower(strings.TrimSpace(digestString(node, "type")))
			if kind != "image" && kind != "video" {
				return nil, InvalidArg("node_kind_mismatch", fmt.Sprintf("节点 %s 类型为 %s，仅支持 image 或 video", nodeID, kind))
			}
			resourceID, err := resolveMediaResource(ctx, mediaArgs{CanvasID: canvasID, NodeID: nodeID})
			if err != nil {
				return nil, err
			}
			out = append(out, proofReelCandidate{
				nodeID:     nodeID,
				kind:       kind,
				title:      strings.TrimSpace(digestString(node, "title")),
				resourceID: resourceID,
				node:       node,
			})
		}
		if len(out) == 0 {
			return nil, InvalidArg("invalid_params", "nodeIds 不能为空")
		}
		return out, nil
	}

	var charImages []proofReelCandidate
	var keyframeImages []proofReelCandidate
	var shotVideos []proofReelCandidate
	var timelineFinals []proofReelCandidate
	var labeledFinals []proofReelCandidate
	seenResources := map[string]struct{}{}

	for _, rawNode := range canvasNodes(doc) {
		node, ok := rawNode.(map[string]any)
		if !ok {
			continue
		}
		nodeID := strings.TrimSpace(digestString(node, "id"))
		kind := strings.ToLower(strings.TrimSpace(digestString(node, "type")))
		if nodeID == "" || (kind != "image" && kind != "video") {
			continue
		}
		meta, _ := node["metadata"].(map[string]any)
		status := strings.ToLower(strings.TrimSpace(digestString(meta, "status")))
		switch status {
		case "loading", "pending", "running", "queued", "generating", "failed", "error", "canceled", "cancelled":
			continue
		}
		derivedKind := strings.ToLower(strings.TrimSpace(digestString(meta, "derivedKind")))
		if derivedKind == "proof_reel" || derivedKind == "separated_muted_video" {
			continue
		}
		resourceID := localPrimaryMediaResourceID(meta)
		if resourceID == "" {
			continue
		}
		res, resErr := ctx.Domain.OwnedReadyResource(ctx.UserID, resourceID)
		if resErr != nil || res == nil || (strings.TrimSpace(res.Provider) != "" && strings.TrimSpace(res.Provider) != "local") {
			continue
		}
		if _, dup := seenResources[resourceID]; dup {
			continue
		}
		seenResources[resourceID] = struct{}{}

		title := strings.TrimSpace(digestString(node, "title"))
		cand := proofReelCandidate{
			nodeID:     nodeID,
			kind:       kind,
			title:      title,
			resourceID: resourceID,
			node:       node,
		}
		if kind == "image" {
			if isProofCharacterImage(title, meta) {
				charImages = append(charImages, cand)
			} else {
				keyframeImages = append(keyframeImages, cand)
			}
			continue
		}
		lowerTitle := strings.ToLower(title)
		isTimelineFinal := derivedKind == "timeline_render" ||
			strings.EqualFold(digestString(meta, "taskType"), "timeline_render") ||
			strings.ToLower(strings.TrimSpace(digestString(meta, "resultOrigin"))) == "timeline" ||
			strings.EqualFold(digestString(meta, "workflowKind"), "final")
		if isTimelineFinal {
			timelineFinals = append(timelineFinals, cand)
		} else if derivedKind == "video_label" ||
			strings.Contains(lowerTitle, "成片") ||
			strings.Contains(lowerTitle, "合集") ||
			strings.Contains(lowerTitle, "终片") ||
			strings.Contains(lowerTitle, "总剪辑") ||
			strings.Contains(lowerTitle, "final") {
			labeledFinals = append(labeledFinals, cand)
		} else {
			shotVideos = append(shotVideos, cand)
		}
	}

	pick := func(list []proofReelCandidate, limit int) []proofReelCandidate {
		if len(list) <= limit {
			return list
		}
		return list[:limit]
	}
	finalVideos := make([]proofReelCandidate, 0, len(timelineFinals)+len(labeledFinals))
	finalVideos = append(finalVideos, timelineFinals...)
	finalVideos = append(finalVideos, labeledFinals...)

	combined := make([]proofReelCandidate, 0, mediatools.MaxProofReelStages)
	combined = append(combined, pick(charImages, 2)...)
	combined = append(combined, pick(keyframeImages, 3)...)
	combined = append(combined, pick(shotVideos, 4)...)
	combined = append(combined, pick(finalVideos, 2)...)
	if len(combined) > mediatools.MaxProofReelStages {
		combined = combined[:mediatools.MaxProofReelStages]
	}
	if len(combined) == 0 {
		return nil, PreconditionFailed("proof_reel_sources_empty", "当前画布没有可用于生成过程证明视频的已就绪图片或视频节点", nil)
	}
	return combined, nil
}

func localPrimaryMediaResourceID(meta map[string]any) string {
	if meta == nil {
		return ""
	}
	if id := strings.TrimSpace(digestString(meta, "resourceId")); id != "" {
		return id
	}
	for _, key := range []string{"storageKey", "content"} {
		if raw := digestString(meta, key); raw != "" {
			if id := assets.ResourceID(raw); id != "" {
				return id
			}
		}
	}
	return ""
}

func isProofCharacterImage(title string, meta map[string]any) bool {
	if strings.EqualFold(digestString(meta, "workflowKind"), "character") ||
		strings.EqualFold(digestString(meta, "entityCategory"), "character") ||
		strings.EqualFold(digestString(meta, "assetCategory"), "character") {
		return true
	}
	trimmed := strings.TrimSpace(title)
	return strings.HasPrefix(trimmed, "角色") || strings.Contains(trimmed, "定妆") || strings.Contains(trimmed, "三视图")
}

func inferProofReelAspectRatio(candidates []proofReelCandidate) string {
	for i := len(candidates) - 1; i >= 0; i-- {
		meta, _ := candidates[i].node["metadata"].(map[string]any)
		w := asFloat64(meta["naturalWidth"])
		if w <= 0 {
			w = asFloat64(meta["width"])
		}
		h := asFloat64(meta["naturalHeight"])
		if h <= 0 {
			h = asFloat64(meta["height"])
		}
		if w > 0 && h > 0 {
			if w > h {
				return "16:9"
			}
			return "9:16"
		}
	}
	return "9:16"
}

func asFloat64(v any) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case int:
		return float64(n)
	case int64:
		return float64(n)
	default:
		return 0
	}
}
