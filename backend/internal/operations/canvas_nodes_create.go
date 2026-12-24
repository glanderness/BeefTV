package operations

import (
	"encoding/json"
	"infinite-canvas/backend/internal/canvas"
	"strings"
)

func canvasNodesCreateSchema() json.RawMessage {
	return json.RawMessage(`{"type":"object","properties":{"canvasId":{"type":"string"},"expectedRevision":{"type":"integer"},"groupTitle":{"type":"string","description":"可选；为本批新建节点自动套上一个展开态分组框并命名（建议 3 个及以上相关节点时使用）"},"nodes":{"type":"array","items":{"type":"object","properties":{"title":{"type":"string"},"type":{"type":"string"},"content":{"type":"string","description":"文本节点正文，或媒体节点初始提示词草稿"},"prompt":{"type":"string","description":"初始提示词草稿别名"},"referenceNodeIds":{"type":"array","items":{"type":"string"},"description":"可选；创建时自动连线的上游参考节点 ID"}},"required":["title","type"]}}},"required":["canvasId","nodes","expectedRevision"]}`)
}

func opCanvasNodesCreate(ctx *Context, params json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string `json:"canvasId"`
		ExpectedRevision int64  `json:"expectedRevision"`
		GroupTitle       string `json:"groupTitle"`
		Nodes            []struct {
			Title            string   `json:"title"`
			Type             string   `json:"type"`
			Content          string   `json:"content"`
			Prompt           string   `json:"prompt"`
			ReferenceNodeIDs []string `json:"referenceNodeIds"`
			// Plugin tools pass their node data here; it stays out of the
			// model-facing schema so the assistant's tool definitions do not grow.
			PluginData map[string]any `json:"pluginData"`
		} `json:"nodes"`
	}
	if err := decodeParams(params, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" {
		return nil, InvalidArg("invalid_params", "canvasId 必填")
	}
	if len(args.Nodes) == 0 {
		return nil, InvalidArg("invalid_batch", "nodes 至少需要 1 项")
	}
	drafts := make([]canvas.NodeDraft, 0, len(args.Nodes))
	hasReferences := false
	for _, node := range args.Nodes {
		hasContent := strings.TrimSpace(node.Content) != ""
		hasPrompt := strings.TrimSpace(node.Prompt) != ""
		if hasContent && hasPrompt && strings.TrimSpace(node.Content) != strings.TrimSpace(node.Prompt) {
			return nil, InvalidArg("conflicting_patch_fields", "content 与 prompt 不能同时传入不同内容")
		}
		initialText := node.Content
		if strings.TrimSpace(initialText) == "" {
			initialText = node.Prompt
		}
		if len(node.ReferenceNodeIDs) > 0 {
			hasReferences = true
		}
		drafts = append(drafts, canvas.NodeDraft{
			Title:            node.Title,
			Type:             node.Type,
			Prompt:           initialText,
			ReferenceNodeIDs: node.ReferenceNodeIDs,
			PluginData:       node.PluginData,
		})
	}
	groupTitle := strings.TrimSpace(args.GroupTitle)
	var createdNodes []canvas.CreatedNode
	var createdEdgeIDs []string
	var regionID string
	if groupTitle == "" && !hasReferences {
		var err error
		_, createdNodes, err = ctx.Domain.CreateUserCanvasNodes(ctx.UserID, args.CanvasID, drafts, args.ExpectedRevision)
		if err != nil {
			return nil, mapDomainError(err)
		}
	} else {
		if args.ExpectedRevision <= 0 {
			return nil, InvalidArg("invalid_params", "写操作必须带上读取时的 expectedRevision")
		}
		rawDoc, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
		if err != nil {
			return nil, mapDomainError(err)
		}
		var doc map[string]any
		if err := json.Unmarshal(rawDoc, &doc); err != nil || doc == nil {
			return nil, InvalidArg("invalid_canvas_document", "画布数据格式无效")
		}
		if curRev := canvasRevision(doc); curRev != args.ExpectedRevision {
			return nil, Conflict("revision_conflict", "画布已更新，请重新读取 revision 后重试", map[string]any{"currentRevision": curRev})
		}
		createdNodes, err = canvas.CreateCanvasNodesInDoc(doc, drafts)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if hasReferences {
			pairs := make([]canvasEdgePair, 0)
			for i, node := range args.Nodes {
				if i >= len(createdNodes) {
					break
				}
				toID := createdNodes[i].ID
				for _, fromID := range node.ReferenceNodeIDs {
					pairs = append(pairs, canvasEdgePair{FromNodeID: fromID, ToNodeID: toID})
				}
			}
			createdEdgeIDs, _, _, err = appendValidatedCanvasEdgesInDoc(doc, pairs)
			if err != nil {
				return nil, err
			}
		}
		if groupTitle != "" {
			nodes := canvasNodes(doc)
			nodeMap := make(map[string]map[string]any, len(nodes))
			for _, item := range nodes {
				if m, ok := item.(map[string]any); ok {
					if id, _ := m["id"].(string); id != "" {
						nodeMap[id] = m
					}
				}
			}
			children := make([]map[string]any, 0, len(createdNodes))
			for _, cn := range createdNodes {
				if m, ok := nodeMap[cn.ID]; ok {
					t, _ := m["type"].(string)
					if t != "frame" && t != "reusable-workflow" {
						children = append(children, m)
					}
				}
			}
			if len(children) > 0 {
				regionID = newDerivedNodeID("region")
				rx, ry, rw, rh := computeRegionBounds(children)
				regionNode := map[string]any{
					"id":       regionID,
					"type":     "frame",
					"title":    groupTitle,
					"position": map[string]any{"x": rx, "y": ry},
					"width":    rw,
					"height":   rh,
					"metadata": map[string]any{
						"frame": map[string]any{
							"collapsed":      false,
							"expandedWidth":  rw,
							"expandedHeight": rh,
						},
					},
				}
				for _, child := range children {
					child["parentId"] = regionID
				}
				doc["nodes"] = append(nodes, regionNode)
			}
		}
		encoded, err := json.Marshal(doc)
		if err != nil {
			return nil, AsError(err)
		}
		if _, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, args.CanvasID, args.ExpectedRevision, encoded); err != nil {
			return nil, mapDomainError(err)
		}
	}
	return canvasWriteResult(ctx, args.CanvasID, func(doc map[string]any) map[string]any {
		created := make([]map[string]any, 0, len(createdNodes))
		for _, node := range createdNodes {
			created = append(created, map[string]any{"id": node.ID, "title": node.Title, "type": node.Type})
		}
		res := map[string]any{"canvasId": args.CanvasID, "created": created}
		if len(createdEdgeIDs) > 0 {
			res["createdEdgeIds"] = createdEdgeIDs
		}
		if regionID != "" {
			res["regionId"] = regionID
			res["groupTitle"] = groupTitle
		}
		return res
	})
}
