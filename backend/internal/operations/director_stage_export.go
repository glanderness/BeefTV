package operations

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"time"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/director"
)

const (
	directorExportGapX          = 96.0
	directorExportRefW          = 300.0
	directorExportRefH          = 169.0
	directorExportRefGapY       = 56.0
	directorExportDraftW        = 480.0
	directorExportDraftH        = 270.0
	directorExportVideoOffsetY  = 180.0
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
		srcResID, srcURL := extractNodeResourceRef(findMapNode(doc, spec.Stage.SourceImageNodeID))
		if srcResID != "" {
			srcURL = "/api/resources/" + url.PathEscape(srcResID) + "/file"
		}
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

	// Short role-first node titles keep overview cards legible; put project/shot context on the group frame header.
	var shotSuffix string
	if !useSeq && len(spec.Shots) > 1 {
		for idx := range spec.Shots {
			if spec.Shots[idx].ID == shot.ID {
				shotSuffix = fmt.Sprintf(" · 镜%d", idx+1)
				break
			}
		}
	}
	groupTitle := strings.TrimSpace(shot.Name)
	if useSeq && len(spec.Shots) > 1 {
		title := strings.TrimSpace(spec.Title)
		if title == "" {
			title = "3D 导演导出"
		}
		groupTitle = fmt.Sprintf("%s（%d 镜连贯）", title, len(spec.Shots))
	} else if groupTitle == "" {
		groupTitle = strings.TrimSpace(spec.Title)
		if groupTitle == "" {
			groupTitle = "3D 导演导出"
		}
	}

	drafts := make([]canvas.NodeDraft, 0, 5)
	draftTargets := make([]*string, 0, 5)
	hasFirst := renderRes.FirstFrameResourceID != ""
	hasEnd := renderRes.EndFrameResourceID != ""
	hasClay := renderRes.ClayVideoResourceID != ""
	createdFirst := hasFirst && firstNodeID == ""
	createdEnd := hasEnd && endNodeID == ""
	createdClay := hasClay && clayNodeID == ""
	createdHero := heroNodeID == ""
	createdVideo := videoNodeID == ""
	if createdFirst {
		drafts = append(drafts, canvas.NodeDraft{Title: uniqueCanvasNodeTitle(doc, "首帧图"+shotSuffix), Type: "image"})
		draftTargets = append(draftTargets, &firstNodeID)
	}
	if createdEnd {
		drafts = append(drafts, canvas.NodeDraft{Title: uniqueCanvasNodeTitle(doc, "尾帧图"+shotSuffix), Type: "image"})
		draftTargets = append(draftTargets, &endNodeID)
	}
	if createdClay {
		drafts = append(drafts, canvas.NodeDraft{Title: uniqueCanvasNodeTitle(doc, "3D 白模"+shotSuffix), Type: "video"})
		draftTargets = append(draftTargets, &clayNodeID)
	}
	if createdHero {
		drafts = append(drafts, canvas.NodeDraft{Title: uniqueCanvasNodeTitle(doc, "精修首帧"+shotSuffix), Type: "image", Prompt: prompts.HeroFramePrompt})
		draftTargets = append(draftTargets, &heroNodeID)
	}
	if createdVideo {
		drafts = append(drafts, canvas.NodeDraft{Title: uniqueCanvasNodeTitle(doc, "电影成片"+shotSuffix), Type: "video", Prompt: prompts.VideoMotionPrompt})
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

	upserts := make([]map[string]any, 0, 7)
	renderW := renderRes.Width
	renderH := renderRes.Height
	if renderW <= 0 {
		renderW = 1280
	}
	if renderH <= 0 {
		renderH = 720
	}
	dirX, dirY, dirW, _ := nodeGeometry(directorNode, "director")
	refColX := dirX + dirW + directorExportGapX
	baseY := dirY
	hasRefCol := firstNodeID != "" || endNodeID != "" || clayNodeID != ""
	heroX := refColX
	if hasRefCol {
		heroX = refColX + directorExportRefW + directorExportGapX
	}
	videoX := heroX + directorExportDraftW + directorExportGapX
	videoY := baseY
	if clayNodeID != "" {
		videoY = baseY + directorExportVideoOffsetY
	}
	refRowStep := directorExportRefH + directorExportRefGapY
	positionNode := func(n map[string]any, x, y, w, h float64, apply bool) {
		if n == nil || !apply {
			return
		}
		n["position"] = map[string]any{"x": x, "y": y}
		n["width"] = w
		n["height"] = h
	}
	refRow := 0
	refPosY := func() float64 {
		y := baseY + float64(refRow)*refRowStep
		refRow++
		return y
	}
	firstY := baseY
	if firstNodeID != "" {
		firstY = refPosY()
	}
	endY := baseY
	if endNodeID != "" {
		endY = refPosY()
	}
	clayY := baseY
	if clayNodeID != "" {
		if refRow == 0 {
			// When clayVideo is the only ref node, place it on row 1 so clay->finalVideo clears heroFrame.
			clayY = baseY + refRowStep
		} else {
			clayY = refPosY()
		}
	}
	upsertedIDs := map[string]bool{}
	trackUpsert := func(n map[string]any) {
		if n == nil {
			return
		}
		if id, _ := n["id"].(string); id != "" && upsertedIDs[id] {
			return
		} else if id != "" {
			upsertedIDs[id] = true
		}
		upserts = append(upserts, n)
	}
	attachMediaNode := func(id, resID, url string, extra map[string]any, posX, posY float64, isNew bool) {
		if id == "" || resID == "" {
			return
		}
		if n := findMapNode(doc, id); n != nil {
			m, _ := n["metadata"].(map[string]any)
			if m == nil {
				m = map[string]any{}
			}
			m["status"] = "success"
			m["nodeRole"] = "result"
			m["resultOrigin"] = "derived"
			m["storageKey"] = "resource:" + resID
			m["content"] = url
			m["width"] = renderW
			m["height"] = renderH
			for k, v := range extra {
				m[k] = v
			}
			n["metadata"] = m
			positionNode(n, posX, posY, directorExportRefW, directorExportRefH, isNew)
			trackUpsert(n)
		}
	}
	attachMediaNode(firstNodeID, renderRes.FirstFrameResourceID, renderRes.FirstFrameURL, nil, refColX, firstY, createdFirst)
	attachMediaNode(endNodeID, renderRes.EndFrameResourceID, renderRes.EndFrameURL, nil, refColX, endY, createdEnd)
	attachMediaNode(clayNodeID, renderRes.ClayVideoResourceID, renderRes.ClayVideoURL, map[string]any{"directorClayDraft": true}, refColX, clayY, createdClay)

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
		hx, hy, hw, hh := nodeGeometry(heroNode, "image")
		shiftHero := createdHero || (hasRefCol && hx < heroX)
		if createdHero {
			positionNode(heroNode, heroX, baseY, directorExportDraftW, directorExportDraftH, true)
		} else if shiftHero {
			positionNode(heroNode, heroX, hy, hw, hh, true)
		}
		trackUpsert(heroNode)
	}
	if videoNode != nil {
		vm, _ := videoNode["metadata"].(map[string]any)
		if vm == nil {
			vm = map[string]any{}
		}
		vm["composerContent"] = videoPrompt
		vm["prompt"] = videoPrompt
		vm["videoStartFrameNodeId"] = heroNodeID
		if createdVideo && ctx.WorkspaceSettings != nil {
			if snap, err := ctx.WorkspaceSettings.GetWorkspaceSettings(ctx.Context); err == nil {
				switch strings.ToLower(strings.TrimSpace(snap.Preferences.VideoDefaultAudio)) {
				case "on":
					vm["generateAudio"] = "true"
				case "off":
					vm["generateAudio"] = "false"
				}
			}
		}
		if exportDuration > 0 {
			vm["seconds"] = fmt.Sprintf("%d", int(exportDuration+0.5))
		}
		if renderRes.ClayVideoResourceID != "" {
			vm["directorClayVideoUrl"] = renderRes.ClayVideoURL
			vm["directorClayVideoResourceId"] = renderRes.ClayVideoResourceID
		}
		videoNode["metadata"] = vm
		vx, vy, vw, vh := nodeGeometry(videoNode, "video")
		_, _, heroCurW, _ := nodeGeometry(heroNode, "image")
		heroCurX, _, _, _ := nodeGeometry(heroNode, "image")
		minVideoX := heroCurX + heroCurW + directorExportGapX
		if createdVideo {
			positionNode(videoNode, videoX, videoY, directorExportDraftW, directorExportDraftH, true)
		} else if vx < minVideoX || (clayNodeID != "" && vy < baseY+directorExportVideoOffsetY) {
			nextX := vx
			if nextX < minVideoX {
				nextX = minVideoX
			}
			nextY := vy
			if clayNodeID != "" && nextY < baseY+directorExportVideoOffsetY {
				nextY = baseY + directorExportVideoOffsetY
			}
			positionNode(videoNode, nextX, nextY, vw, vh, true)
		}
		trackUpsert(videoNode)
	}

	// Wrap exported nodes into one expanded group frame (leaving the director node outside left so multi-shot exports never conflict).
	isLinkedAssetFolder := func(n map[string]any) bool {
		if n == nil {
			return false
		}
		if meta, _ := n["metadata"].(map[string]any); meta != nil {
			if folder, _ := meta["folder"].(map[string]any); folder != nil {
				if afid, _ := folder["assetFolderId"].(string); strings.TrimSpace(afid) != "" {
					return true
				}
			}
		}
		return false
	}
	exportedNodes := make([]map[string]any, 0, 5)
	for _, eid := range []string{firstNodeID, endNodeID, clayNodeID, heroNodeID, videoNodeID} {
		if eid == "" {
			continue
		}
		if n := findMapNode(doc, eid); n != nil {
			if pid, _ := n["parentId"].(string); strings.TrimSpace(pid) != "" {
				if isLinkedAssetFolder(findMapNode(doc, pid)) {
					continue
				}
			}
			exportedNodes = append(exportedNodes, n)
		}
	}
	var groupRegionID string
	if len(exportedNodes) > 0 {
		var existingRegion map[string]any
		for _, n := range exportedNodes {
			if pid, _ := n["parentId"].(string); strings.TrimSpace(pid) != "" {
				if candidate := findMapNode(doc, pid); candidate != nil {
					if t, _ := candidate["type"].(string); t == "frame" && !isLinkedAssetFolder(candidate) {
						existingRegion = candidate
						groupRegionID = pid
						break
					}
				}
			}
		}
		if existingRegion != nil {
			for _, n := range exportedNodes {
				if pid, _ := n["parentId"].(string); strings.TrimSpace(pid) == "" {
					n["parentId"] = groupRegionID
					trackUpsert(n)
				}
			}
			allChildren := make([]map[string]any, 0, len(exportedNodes))
			seenChild := map[string]bool{}
			for _, item := range canvasNodes(doc) {
				if m, ok := item.(map[string]any); ok {
					if pid, _ := m["parentId"].(string); pid == groupRegionID {
						if id, _ := m["id"].(string); id != "" {
							seenChild[id] = true
						}
						allChildren = append(allChildren, m)
					}
				}
			}
			for _, n := range exportedNodes {
				if id, _ := n["id"].(string); !seenChild[id] {
					if pid, _ := n["parentId"].(string); pid == groupRegionID {
						allChildren = append(allChildren, n)
					}
				}
			}
			fitRegionToChildren(existingRegion, allChildren)
			trackUpsert(existingRegion)
		} else {
			groupRegionID = newDerivedNodeID("region")
			rx, ry, rw, rh := computeRegionBounds(exportedNodes)
			regionNode := map[string]any{
				"id":       groupRegionID,
				"type":     "frame",
				"title":    groupTitle,
				"position": map[string]any{"x": rx, "y": ry},
				"width":    rw,
				"height":   rh,
				"metadata": map[string]any{
					"workflowKind": "director_export",
					"frame": map[string]any{
						"collapsed":      false,
						"expandedWidth":  rw,
						"expandedHeight": rh,
					},
				},
			}
			for _, n := range exportedNodes {
				n["parentId"] = groupRegionID
				trackUpsert(n)
			}
			trackUpsert(regionNode)
		}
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
	trackUpsert(directorNode)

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

	nextHint := "两步法视觉条件节点已就绪：请先对精修首帧节点调用 canvas.generation.submit 生成首帧，再对电影成片节点生成最终视频。"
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
		"groupRegionId":           groupRegionID,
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
