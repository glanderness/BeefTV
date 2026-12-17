package operations

import (
	"encoding/json"
	"strings"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/prompts"
)

func registerCanvasStyleOps(r *Registry) {
	r.Register(Op{
		AssistantCanvas: true,
		ReplaySafe:      true,
		ID:              "canvas.style.set",
		Summary:         "设置、更新或清除当前画布的项目画风节点（对手动与助手的图片/视频生成统一生效）",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{` +
			`"canvasId":{"type":"string","description":"当前画布 ID"},` +
			`"expectedRevision":{"type":"integer","minimum":1,"description":"当前画布版本号（防覆盖）"},` +
			`"title":{"type":"string","description":"画风名称（如：水墨叙事、都市真人短剧）；clear=true 时可省略"},` +
			`"prompt":{"type":"string","description":"核心画风描述（视觉媒介、色彩光影、材质质感，建议 60-200 字，不写负面词）；clear=true 时可省略"},` +
			`"description":{"type":"string","description":"可选一句话简介"},` +
			`"presetId":{"type":"string","description":"可选预设标识，省略时自动生成"},` +
			`"clear":{"type":"boolean","description":"设为 true 时移除当前画布的画风节点"}` +
			`},"required":["canvasId","expectedRevision"]}`),
		Handler: opCanvasStyleSet,
	})
}

func opCanvasStyleSet(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string `json:"canvasId"`
		ExpectedRevision int64  `json:"expectedRevision"`
		Title            string `json:"title"`
		Prompt           string `json:"prompt"`
		Description      string `json:"description"`
		PresetID         string `json:"presetId"`
		Clear            bool   `json:"clear"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	canvasID := strings.TrimSpace(args.CanvasID)
	if canvasID == "" {
		return nil, InvalidArg("invalid_params", "canvasId 必填")
	}
	if args.ExpectedRevision < 1 {
		return nil, InvalidArg("invalid_params", "expectedRevision 必须 >= 1")
	}
	if !args.Clear {
		if strings.TrimSpace(args.Title) == "" || strings.TrimSpace(args.Prompt) == "" {
			return nil, InvalidArg("invalid_params", "设置画风时 title 和 prompt 必填")
		}
	}

	rawDoc, err := ctx.Domain.UserCanvasProject(ctx.UserID, canvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(rawDoc, &doc); err != nil {
		return nil, AsError(err)
	}
	currentRev := canvasRevision(doc)
	if currentRev != args.ExpectedRevision {
		return nil, Conflict("revision_conflict", "画布已变化，请重新读取", map[string]any{"currentRevision": currentRev})
	}
	nodes, _ := doc["nodes"].([]any)

	if args.Clear {
		kept := make([]any, 0, len(nodes))
		removedIDs := make([]string, 0)
		for _, item := range nodes {
			node, ok := item.(map[string]any)
			if !ok {
				kept = append(kept, item)
				continue
			}
			meta := dependencyMetadata(node)
			if dependencyString(meta, "workflowKind") == "styleboard" {
				removedIDs = append(removedIDs, dependencyString(node, "id"))
				continue
			}
			kept = append(kept, item)
		}
		if len(removedIDs) == 0 {
			return map[string]any{"canvasId": canvasID, "cleared": false, "removedNodeIds": removedIDs, "revision": currentRev}, nil
		}
		doc["nodes"] = kept
		if conns, ok := doc["connections"].([]any); ok {
			removedSet := make(map[string]bool, len(removedIDs))
			for _, id := range removedIDs {
				removedSet[id] = true
			}
			keptConns := make([]any, 0, len(conns))
			for _, item := range conns {
				conn, ok := item.(map[string]any)
				if !ok {
					keptConns = append(keptConns, item)
					continue
				}
				if removedSet[dependencyString(conn, "fromNodeId")] || removedSet[dependencyString(conn, "toNodeId")] {
					continue
				}
				keptConns = append(keptConns, item)
			}
			doc["connections"] = keptConns
		}
		encoded, err := json.Marshal(doc)
		if err != nil {
			return nil, AsError(err)
		}
		summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, canvasID, args.ExpectedRevision, encoded)
		if err != nil {
			return nil, mapDomainError(err)
		}
		return map[string]any{"canvasId": canvasID, "cleared": true, "removedNodeIds": removedIDs, "revision": summary.Revision}, nil
	}

	title := strings.TrimSpace(args.Title)
	prompt := strings.TrimSpace(args.Prompt)
	desc := strings.TrimSpace(args.Description)
	presetID := strings.TrimSpace(args.PresetID)
	if presetID == "" {
		presetID = "custom-" + kernel.NewID()
	}

	var targetNode map[string]any
	nextRevision := 1
	dedupedNodes := make([]any, 0, len(nodes))
	for _, item := range nodes {
		node, ok := item.(map[string]any)
		if !ok {
			dedupedNodes = append(dedupedNodes, item)
			continue
		}
		meta := dependencyMetadata(node)
		if dependencyString(meta, "workflowKind") == "styleboard" {
			if targetNode == nil {
				targetNode = node
				if prevJSON := strings.TrimSpace(dependencyString(meta, "styleProfileJson")); prevJSON != "" {
					var prev prompts.StyleProfileDocument
					if json.Unmarshal([]byte(prevJSON), &prev) == nil && prev.Revision >= 1 {
						nextRevision = prev.Revision + 1
					}
				}
				dedupedNodes = append(dedupedNodes, item)
			}
			continue
		}
		dedupedNodes = append(dedupedNodes, item)
	}
	nodes = dedupedNodes
	doc["nodes"] = nodes

	profile := prompts.StyleProfileDocument{
		SchemaVersion: 1,
		PresetID:      presetID,
		Title:         title,
		Description:   desc,
		Tags:          []string{},
		Prompt:        prompt,
		Source:        "user",
		Revision:      nextRevision,
	}
	profileBytes, err := json.Marshal(profile)
	if err != nil {
		return nil, AsError(err)
	}
	profileJSON, err := prompts.ValidateStyleProfileJSON(string(profileBytes))
	if err != nil {
		return nil, InvalidArg("invalid_style_profile", err.Error())
	}

	created := false
	if targetNode == nil {
		created = true
		posX, posY := nextStyleBoardPosition(nodes)
		targetNode = map[string]any{
			"id":       "node-" + kernel.NewID(),
			"type":     "text",
			"title":    "画风 · " + title,
			"position": map[string]any{"x": posX, "y": posY},
			"width":    420,
			"height":   220,
			"metadata": map[string]any{},
		}
		doc["nodes"] = append(nodes, targetNode)
	} else {
		targetNode["title"] = "画风 · " + title
	}
	meta, _ := targetNode["metadata"].(map[string]any)
	if meta == nil {
		meta = map[string]any{}
		targetNode["metadata"] = meta
	}
	meta["workflowKind"] = "styleboard"
	meta["workflowTitle"] = "项目画风"
	meta["workflowDescription"] = desc
	meta["stylePresetId"] = presetID
	meta["styleProfileJson"] = profileJSON
	meta["content"] = prompt
	meta["prompt"] = prompt
	meta["status"] = "success"
	meta["fontSize"] = 14

	encoded, err := json.Marshal(doc)
	if err != nil {
		return nil, AsError(err)
	}
	summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, canvasID, args.ExpectedRevision, encoded)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return map[string]any{
		"canvasId": canvasID,
		"nodeId":   dependencyString(targetNode, "id"),
		"created":  created,
		"title":    title,
		"presetId": presetID,
		"revision": summary.Revision,
	}, nil
}

func nextStyleBoardPosition(nodes []any) (float64, float64) {
	if len(nodes) == 0 {
		return 120, 120
	}
	hasNode := false
	minX := 120.0
	minY := 120.0
	for _, rawNode := range nodes {
		node, ok := rawNode.(map[string]any)
		if !ok {
			continue
		}
		pos, _ := node["position"].(map[string]any)
		x, okX := digestFloat64(pos, "x")
		y, okY := digestFloat64(pos, "y")
		if !okX || !okY {
			continue
		}
		if !hasNode {
			minX, minY, hasNode = x, y, true
			continue
		}
		if x < minX {
			minX = x
		}
		if y < minY {
			minY = y
		}
	}
	if !hasNode {
		return 120, 120
	}
	return minX - 480, minY
}
