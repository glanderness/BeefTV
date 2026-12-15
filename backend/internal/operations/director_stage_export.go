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
	prompts := director.BuildShotPrompts(spec, shot.ID)
	exportDuration := shot.DurationSec
	if useSeq {
		seqCompiled := director.CompileSequence(spec, nil)
		if seqCompiled.TotalDurationSec > 0 {
			exportDuration = seqCompiled.TotalDurationSec
		}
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
		}
	}

	drafts := make([]canvas.NodeDraft, 0, 5)
	hasFirst := renderRes.FirstFrameResourceID != ""
	hasEnd := renderRes.EndFrameResourceID != ""
	hasClay := renderRes.ClayVideoResourceID != ""
	if hasFirst {
		drafts = append(drafts, canvas.NodeDraft{Title: shot.Name + " · 3D 首帧构图参考", Type: "image"})
	}
	if hasEnd {
		drafts = append(drafts, canvas.NodeDraft{Title: shot.Name + " · 3D 尾帧构图参考", Type: "image"})
	}
	if hasClay {
		drafts = append(drafts, canvas.NodeDraft{Title: shot.Name + " · 3D 白模运镜参考", Type: "video"})
	}
	heroIdx := len(drafts)
	drafts = append(drafts, canvas.NodeDraft{Title: shot.Name + " · 精修高清首帧", Type: "image", Prompt: prompts.HeroFramePrompt})
	videoIdx := len(drafts)
	drafts = append(drafts, canvas.NodeDraft{Title: shot.Name + " · 电影成片", Type: "video", Prompt: prompts.VideoMotionPrompt})

	sum, created, err := ctx.Domain.CreateUserCanvasNodes(ctx.UserID, args.CanvasID, drafts, docRev)
	if err != nil {
		return nil, mapDomainError(err)
	}
	if len(created) < len(drafts) {
		return nil, newError(CodeInternal, "export_nodes_failed", "未能创建两步法首帧与成片草稿节点", nil)
	}

	var firstNodeID, endNodeID, clayNodeID string
	cursor := 0
	if hasFirst {
		firstNodeID = created[cursor].ID
		cursor++
	}
	if hasEnd {
		endNodeID = created[cursor].ID
		cursor++
	}
	if hasClay {
		clayNodeID = created[cursor].ID
	}
	heroNodeID := created[heroIdx].ID
	videoNodeID := created[videoIdx].ID

	// Build explicit @[node:id] references so generation selects our visual condition nodes directly.
	heroPromptRefs := make([]string, 0, 2+len(spec.Cast))
	if firstNodeID != "" {
		heroPromptRefs = append(heroPromptRefs, "@[node:"+firstNodeID+"]")
	}
	if spec.Stage.SourceImageNodeID != "" {
		heroPromptRefs = append(heroPromptRefs, "@[node:"+spec.Stage.SourceImageNodeID+"]")
	}
	for _, member := range spec.Cast {
		if member.CharacterNodeID != "" {
			heroPromptRefs = append(heroPromptRefs, "@[node:"+member.CharacterNodeID+"]")
		}
	}
	heroPrompt := prompts.HeroFramePrompt
	if len(heroPromptRefs) > 0 {
		heroPrompt = "参考构图与主体：" + strings.Join(heroPromptRefs, " ") + "。" + heroPrompt
	}
	videoPrompt := prompts.VideoMotionPrompt
	if clayNodeID != "" {
		videoPrompt = "运镜与走位参考 @[node:" + clayNodeID + "]。" + videoPrompt
	}

	doc, _, err = loadCanvasMapForDirector(ctx, args.CanvasID)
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
	if spec.Stage.SourceImageNodeID != "" {
		addEdge(spec.Stage.SourceImageNodeID, heroNodeID)
	}
	for _, member := range spec.Cast {
		if member.CharacterNodeID != "" {
			addEdge(member.CharacterNodeID, heroNodeID)
		}
	}
	addEdge(heroNodeID, videoNodeID)

	saved, err := ctx.Domain.PatchUserCanvasDocument(ctx.UserID, args.CanvasID, canvas.DocumentPatch{
		BaseRevision:      sum.Revision,
		UpsertNodes:       upserts,
		UpsertConnections: edges,
	})
	if err != nil {
		return nil, mapDomainError(err)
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
		"prompts":                 director.CompiledPrompts{HeroFramePrompt: heroPrompt, VideoMotionPrompt: videoPrompt},
		"nextStepHint":            "两步法视觉条件节点已就绪：请先对精修高清首帧节点调用 canvas.generation.propose 确认出图，再对电影成片节点生成最终视频。",
	}, nil
}
