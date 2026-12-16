package operations

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/director"
)

func opDirectorExportPack(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string `json:"canvasId"`
		NodeID           string `json:"nodeId"`
		ShotID           string `json:"shotId"`
		Sequence         bool   `json:"sequence"`
		ExpectedRevision int64  `json:"expectedRevision"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || strings.TrimSpace(args.NodeID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 与 nodeId 必填")
	}
	doc, docRev, err := loadCanvasMapForDirector(ctx, args.CanvasID)
	if err != nil {
		return nil, err
	}
	if args.ExpectedRevision != docRev {
		return nil, Conflict("revision_conflict", "画布已更新，请刷新 revision", map[string]any{"currentRevision": docRev})
	}
	node := findMapNode(doc, args.NodeID)
	if node == nil {
		return nil, NotFound("node_not_found", "找不到目标 3D 导演片场节点")
	}
	if err := validateEditableDirectorNode(node); err != nil {
		return nil, err
	}
	spec := decodeNodeDirectorSpec(node, "")
	useSeq := args.Sequence || strings.EqualFold(strings.TrimSpace(args.ShotID), "all")
	shotID := strings.TrimSpace(args.ShotID)
	if shotID == "" || strings.EqualFold(shotID, "all") {
		shotID = spec.ActiveShotID
	}
	shot := spec.FindShot(shotID)
	if shot == nil {
		return nil, NotFound("shot_not_found", "找不到目标镜头")
	}
	var prompts director.CompiledPrompts
	if useSeq {
		prompts = director.BuildSequencePrompts(spec, shot.ID)
	} else {
		prompts = director.BuildShotPrompts(spec, shot.ID)
	}
	exportDuration := shot.DurationSec
	if useSeq {
		seqCompiled := director.CompileSequence(spec, nil)
		if seqCompiled.TotalDurationSec > 0 {
			exportDuration = seqCompiled.TotalDurationSec
		}
	}
	// Offscreen WebM preview recording supports up to 45s continuous multi-shot clips (matching HappyWan 2–45s).
	if exportDuration > director.MaxShotDurationSec {
		exportDuration = director.MaxShotDurationSec
	}

	var renderRes DirectorRenderResult
	viewportConnected := false
	if ctx.CanvasUIBridge != nil {
		specRaw, _ := json.Marshal(spec)
		_, srcURL := extractNodeResourceRef(findMapNode(doc, spec.Stage.SourceImageNodeID))
		depthURL := ""
		if spec.Stage.DepthMapResourceID != "" {
			depthURL = "/api/resources/" + spec.Stage.DepthMapResourceID + "/file"
		}
		res, renderErr := ctx.CanvasUIBridge.RequestDirectorRender(ctx.Context, ctx.UserID, args.CanvasID, DirectorRenderRequest{
			CanvasID:    args.CanvasID,
			NodeID:      args.NodeID,
			Kind:        "export_pack",
			ShotID:      shot.ID,
			Sequence:    useSeq,
			Spec:        specRaw,
			SourceImage: srcURL,
			DepthMapURL: depthURL,
			FPS:         shot.FPS,
			DurationSec: exportDuration,
			Resolution:  "1280x720",
		})
		if renderErr == nil {
			renderRes = res
			viewportConnected = true
		} else if ctx.Context != nil && ctx.Context.Err() != nil {
			return nil, ctx.Context.Err()
		}
	}

	// Reuse existing exported nodes for this shot when still present on canvas so re-export is idempotent and never hits 409 duplicate_node_title.
	existing := func(id string) string {
		if id == "" {
			return ""
		}
		if findMapNode(doc, id) != nil {
			return id
		}
		return ""
	}
	var firstNodeID, endNodeID, clayNodeID, heroNodeID, videoNodeID string
	if shot.Exported != nil {
		firstNodeID = existing(shot.Exported.FirstFrameNodeID)
		endNodeID = existing(shot.Exported.EndFrameNodeID)
		clayNodeID = existing(shot.Exported.ClayVideoNodeID)
		heroNodeID = existing(shot.Exported.HeroFrameNodeID)
		videoNodeID = existing(shot.Exported.FinalVideoNodeID)
	}

	shotLabel := shot.Name
	if useSeq && len(spec.Shots) > 1 {
		title := strings.TrimSpace(spec.Title)
		if title == "" {
			title = "多镜头"
		}
		shotLabel = fmt.Sprintf("%s（%d 镜连贯）", title, len(spec.Shots))
	}

	drafts := make([]canvas.NodeDraft, 0, 5)
	draftTargets := make([]*string, 0, 5)
	hasFirst := renderRes.FirstFrameResourceID != ""
	hasEnd := renderRes.EndFrameResourceID != ""
	hasClay := renderRes.ClayVideoResourceID != ""
	if hasFirst && firstNodeID == "" {
		drafts = append(drafts, canvas.NodeDraft{Title: uniqueCanvasNodeTitle(doc, shotLabel+" · 3D 首帧构图参考"), Type: "image"})
		draftTargets = append(draftTargets, &firstNodeID)
	}
	if hasEnd && endNodeID == "" {
		drafts = append(drafts, canvas.NodeDraft{Title: uniqueCanvasNodeTitle(doc, shotLabel+" · 3D 尾帧构图参考"), Type: "image"})
		draftTargets = append(draftTargets, &endNodeID)
	}
	if hasClay && clayNodeID == "" {
		drafts = append(drafts, canvas.NodeDraft{Title: uniqueCanvasNodeTitle(doc, shotLabel+" · 3D 白模运镜参考"), Type: "video"})
		draftTargets = append(draftTargets, &clayNodeID)
	}
	if heroNodeID == "" {
		drafts = append(drafts, canvas.NodeDraft{Title: uniqueCanvasNodeTitle(doc, shotLabel+" · 精修高清首帧"), Type: "image", Prompt: prompts.HeroFramePrompt})
		draftTargets = append(draftTargets, &heroNodeID)
	}
	if videoNodeID == "" {
		drafts = append(drafts, canvas.NodeDraft{Title: uniqueCanvasNodeTitle(doc, shotLabel+" · 电影成片"), Type: "video", Prompt: prompts.VideoMotionPrompt})
		draftTargets = append(draftTargets, &videoNodeID)
	}

	baseRevForPatch := docRev
	if len(drafts) > 0 {
		sum, created, err := ctx.Domain.CreateUserCanvasNodes(ctx.UserID, args.CanvasID, drafts, docRev)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if len(created) < len(drafts) {
			return nil, newError(CodeInternal, "export_nodes_failed", "未能创建两步法首帧与成片草稿节点", nil)
		}
		for i, target := range draftTargets {
			*target = created[i].ID
		}
		baseRevForPatch = sum.Revision
	}

	// Build explicit @[node:id] references only for nodes that exist on canvas (avoid dangling refs/edges).
	heroPromptRefs := make([]string, 0, 2+len(spec.Cast))
	if firstNodeID != "" {
		heroPromptRefs = append(heroPromptRefs, "@[node:"+firstNodeID+"]")
	}
	validSourceNodeID := ""
	if spec.Stage.SourceImageNodeID != "" && findMapNode(doc, spec.Stage.SourceImageNodeID) != nil {
		validSourceNodeID = spec.Stage.SourceImageNodeID
		heroPromptRefs = append(heroPromptRefs, "@[node:"+validSourceNodeID+"]")
	}
	validCharNodeIDs := make([]string, 0, len(spec.Cast))
	for _, member := range spec.Cast {
		if member.CharacterNodeID != "" && findMapNode(doc, member.CharacterNodeID) != nil {
			validCharNodeIDs = append(validCharNodeIDs, member.CharacterNodeID)
			heroPromptRefs = append(heroPromptRefs, "@[node:"+member.CharacterNodeID+"]")
		}
	}
	heroPrompt := prompts.HeroFramePrompt
	if len(heroPromptRefs) > 0 {
		heroPrompt = "参考构图与主体：" + strings.Join(heroPromptRefs, " ") + "。" + heroPrompt
	}
	videoPrompt := prompts.VideoMotionPrompt
	if clayNodeID != "" && heroNodeID != "" {
		videoPrompt = "首帧画风与主体参考 @[node:" + heroNodeID + "]，运镜与走位参考 @[node:" + clayNodeID + "]。" + videoPrompt
	} else if clayNodeID != "" {
		videoPrompt = "运镜与走位参考 @[node:" + clayNodeID + "]。" + videoPrompt
	}

	doc, baseRevForPatch, err = loadCanvasMapForDirector(ctx, args.CanvasID)
	if err != nil {
		return nil, err
	}
	directorNode := findMapNode(doc, args.NodeID)
	heroNode := findMapNode(doc, heroNodeID)
	videoNode := findMapNode(doc, videoNodeID)

	upserts := make([]map[string]any, 0, 6)
	renderW := renderRes.Width
	renderH := renderRes.Height
	if renderW <= 0 {
		renderW = 1280
	}
	if renderH <= 0 {
		renderH = 720
	}
	attachMediaNode := func(id, resID, url string, extra map[string]any) {
		if id == "" || resID == "" {
			return
		}
		if n := findMapNode(doc, id); n != nil {
			m, _ := n["metadata"].(map[string]any)
			if m == nil {
				m = map[string]any{}
			}
			m["status"] = "success"
			m["storageKey"] = "resource:" + resID
			m["content"] = url
			m["width"] = renderW
			m["height"] = renderH
			for k, v := range extra {
				m[k] = v
			}
			n["metadata"] = m
			upserts = append(upserts, n)
		}
	}
	attachMediaNode(firstNodeID, renderRes.FirstFrameResourceID, renderRes.FirstFrameURL, nil)
	attachMediaNode(endNodeID, renderRes.EndFrameResourceID, renderRes.EndFrameURL, nil)
	attachMediaNode(clayNodeID, renderRes.ClayVideoResourceID, renderRes.ClayVideoURL, map[string]any{"directorClayDraft": true})

	if heroNode != nil {
		hm, _ := heroNode["metadata"].(map[string]any)
		if hm == nil {
			hm = map[string]any{}
		}
		hm["composerContent"] = heroPrompt
		hm["prompt"] = heroPrompt
		if renderRes.FirstFrameResourceID != "" {
			hm["directorDraftFirstFrameUrl"] = renderRes.FirstFrameURL
			hm["directorDraftFirstFrameResourceId"] = renderRes.FirstFrameResourceID
		}
		heroNode["metadata"] = hm
		upserts = append(upserts, heroNode)
	}
	if videoNode != nil {
		vm, _ := videoNode["metadata"].(map[string]any)
		if vm == nil {
			vm = map[string]any{}
		}
		vm["composerContent"] = videoPrompt
		vm["prompt"] = videoPrompt
		vm["videoStartFrameNodeId"] = heroNodeID
		if exportDuration > 0 {
			vm["seconds"] = fmt.Sprintf("%d", int(exportDuration+0.5))
		}
		if renderRes.ClayVideoResourceID != "" {
			vm["directorClayVideoUrl"] = renderRes.ClayVideoURL
			vm["directorClayVideoResourceId"] = renderRes.ClayVideoResourceID
		}
		videoNode["metadata"] = vm
		upserts = append(upserts, videoNode)
	}

	shot.Exported = &director.ShotExportRefs{
		FirstFrameNodeID: firstNodeID,
		EndFrameNodeID:   endNodeID,
		ClayVideoNodeID:  clayNodeID,
		HeroFrameNodeID:  heroNodeID,
		FinalVideoNodeID: videoNodeID,
		UpdatedAt:        time.Now().UTC().Format(time.RFC3339),
	}
	spec = decodeNodeDirectorSpec(directorNode, "")
	for i := range spec.Shots {
		if spec.Shots[i].ID == shot.ID {
			spec.Shots[i].Exported = shot.Exported
		}
	}
	setNodeDirectorSpec(directorNode, spec)
	if directorNode != nil {
		upserts = append(upserts, directorNode)
	}

	edges := make([]map[string]any, 0, 8+len(spec.Cast))
	addEdge := func(fromID, toID string) {
		if fromID == "" || toID == "" || fromID == toID {
			return
		}
		edges = append(edges, map[string]any{
			"id":         fmt.Sprintf("edge-%s-%s", fromID, toID),
			"fromNodeId": fromID,
			"toNodeId":   toID,
		})
	}
	if firstNodeID != "" {
		addEdge(args.NodeID, firstNodeID)
		addEdge(firstNodeID, heroNodeID)
	} else {
		addEdge(args.NodeID, heroNodeID)
	}
	if endNodeID != "" {
		// Connect to director node for inspection/refinement; never wire unrefined clay into videoEndFrameNodeId.
		addEdge(args.NodeID, endNodeID)
	}
	if clayNodeID != "" {
		addEdge(args.NodeID, clayNodeID)
		addEdge(clayNodeID, videoNodeID)
	}
	if validSourceNodeID != "" {
		addEdge(validSourceNodeID, heroNodeID)
	}
	for _, charID := range validCharNodeIDs {
		addEdge(charID, heroNodeID)
	}
	addEdge(heroNodeID, videoNodeID)

	saved, err := ctx.Domain.PatchUserCanvasDocument(ctx.UserID, args.CanvasID, canvas.DocumentPatch{
		BaseRevision:      baseRevForPatch,
		UpsertNodes:       upserts,
		UpsertConnections: edges,
	})
	if err != nil {
		return nil, mapDomainError(err)
	}

	nextHint := "两步法视觉条件节点已就绪：请先对精修高清首帧节点调用 canvas.generation.propose 确认出图，再对电影成片节点生成最终视频。"
	warning := ""
	if !viewportConnected {
		warning = "当前未连接已打开的画布 3D 视口，本次仅创建/更新了文字提示词草稿，未导出 3D 首帧图与白模参考视频；请打开对应画布窗口后重新调用 director.export.pack（会复用当前节点补齐视觉参考）。"
		nextHint = warning
	}

	return map[string]any{
		"canvasId":                args.CanvasID,
		"nodeId":                  args.NodeID,
		"shotId":                  shot.ID,
		"revision":                saved.Summary.Revision,
		"firstFrameNodeId":        firstNodeID,
		"endFrameNodeId":          endNodeID,
		"clayVideoNodeId":         clayNodeID,
		"heroFrameNodeId":         heroNodeID,
		"finalVideoNodeId":        videoNodeID,
		"firstFrameUrl":           renderRes.FirstFrameURL,
		"firstFrameResourceId":    renderRes.FirstFrameResourceID,
		"endFrameUrl":             renderRes.EndFrameURL,
		"endFrameResourceId":      renderRes.EndFrameResourceID,
		"clayVideoUrl":            renderRes.ClayVideoURL,
		"clayVideoResourceId":     renderRes.ClayVideoResourceID,
		"viewportRendered":        viewportConnected,
		"requiresDesktopViewport": !viewportConnected,
		"warning":                 warning,
		"prompts":                 director.CompiledPrompts{HeroFramePrompt: heroPrompt, VideoMotionPrompt: videoPrompt},
		"nextStepHint":            nextHint,
	}, nil
}
