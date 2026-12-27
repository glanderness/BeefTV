package operations

import (
	"encoding/json"
	"math"
	"strings"
)

const (
	regionHeaderHeight    = 36.0
	regionPadding         = 36.0
	regionTopPadding      = regionHeaderHeight + regionPadding
	regionCollapsedWidth  = 360.0
	regionCollapsedHeight = 280.0
	regionDefaultWidth    = 760.0
	regionDefaultHeight   = 520.0
)

func registerCanvasRegionOps(r *Registry) {
	params := json.RawMessage(`{
		"type": "object",
		"additionalProperties": false,
		"properties": {
			"canvasId": {"type": "string"},
			"expectedRevision": {"type": "integer", "minimum": 0},
			"action": {"type": "string", "enum": ["create", "add_nodes", "remove_nodes", "toggle_collapse", "unpack"], "description": "分组操作：create 创建可折叠分组（可同时收纳节点）、add_nodes 移入节点、remove_nodes 移出节点、toggle_collapse 折叠或展开分组、unpack 解散分组并保留内部节点"},
			"regionId": {"type": "string", "description": "目标分组节点 ID（add_nodes / remove_nodes / toggle_collapse / unpack 必填）"},
			"title": {"type": "string", "description": "分组标题（create 可选，默认未命名分组）"},
			"tag": {"type": "string", "enum": ["free", "episode", "storyboard", "character", "styleboard", "reference_set", "playbook"], "description": "可选分组标签（如剧集/分镜/角色/画风/引用/玩法）"},
			"nodeIds": {"type": "array", "items": {"type": "string"}, "description": "要收纳或移出的非容器节点 ID 列表"},
			"collapsed": {"type": "boolean", "description": "是否折叠为封面卡（create / toggle_collapse 可选）"}
		},
		"required": ["canvasId", "expectedRevision", "action"]
	}`)
	r.Register(Op{
		ReplaySafe:      true,
		AssistantCanvas: true,
		ID:              "canvas.region.manage",
		Summary:         "管理画布可折叠分组：创建分组/剧集/玩法、收纳或移出节点、折叠/展开分组或解散分组",
		Scope:           ScopeCanvas,
		Params:          params,
		Handler:         opCanvasRegionManage,
	})
}

func opCanvasRegionManage(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string   `json:"canvasId"`
		ExpectedRevision *int64   `json:"expectedRevision"`
		Action           string   `json:"action"`
		RegionID         string   `json:"regionId"`
		Title            string   `json:"title"`
		Tag              string   `json:"tag"`
		NodeIDs          []string `json:"nodeIds"`
		Collapsed        *bool    `json:"collapsed"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" || args.ExpectedRevision == nil || *args.ExpectedRevision < 0 {
		return nil, InvalidArg("invalid_params", "canvasId 和有效 expectedRevision 必填")
	}
	docRaw, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(docRaw, &doc); err != nil {
		return nil, AsError(err)
	}
	nodes := canvasNodes(doc)
	nodeMap := make(map[string]map[string]any, len(nodes))
	for _, item := range nodes {
		if m, ok := item.(map[string]any); ok {
			if id, _ := m["id"].(string); id != "" {
				nodeMap[id] = m
			}
		}
	}

	result := map[string]any{"canvasId": args.CanvasID, "action": args.Action}

	switch args.Action {
	case "create":
		children, err := resolveRegionTargetNodes(nodeMap, args.NodeIDs)
		if err != nil {
			return nil, err
		}
		regionID := newDerivedNodeID("region")
		title := strings.TrimSpace(args.Title)
		if title == "" {
			title = "未命名分组"
		}
		x, y, expandedW, expandedH := computeRegionBounds(children)
		collapsed := args.Collapsed != nil && *args.Collapsed
		w, h := expandedW, expandedH
		if collapsed {
			w, h = regionCollapsedWidth, regionCollapsedHeight
		}
		meta := map[string]any{
			"frame": map[string]any{
				"collapsed":      collapsed,
				"expandedWidth":  expandedW,
				"expandedHeight": expandedH,
			},
		}
		if tag := strings.TrimSpace(args.Tag); tag != "" && tag != "free" {
			meta["workflowKind"] = tag
		}
		regionNode := map[string]any{
			"id":       regionID,
			"type":     "frame",
			"title":    title,
			"position": map[string]any{"x": x, "y": y},
			"width":    w,
			"height":   h,
			"metadata": meta,
		}
		for _, child := range children {
			child["parentId"] = regionID
		}
		doc["nodes"] = append(nodes, regionNode)
		result["regionId"] = regionID
		result["title"] = title
		result["collapsed"] = collapsed
		result["childIds"] = extractNodeIDs(children)

	case "add_nodes":
		region, err := requireLocalRegion(nodeMap, args.RegionID)
		if err != nil {
			return nil, err
		}
		if len(args.NodeIDs) == 0 {
			return nil, InvalidArg("invalid_params", "nodeIds 至少需要 1 个节点")
		}
		targets, err := resolveRegionTargetNodes(nodeMap, args.NodeIDs)
		if err != nil {
			return nil, err
		}
		for _, child := range targets {
			child["parentId"] = args.RegionID
		}
		fitRegionToChildren(region, collectRegionChildren(nodes, args.RegionID))
		result["regionId"] = args.RegionID
		result["addedNodeIds"] = extractNodeIDs(targets)

	case "remove_nodes":
		region, err := requireLocalRegion(nodeMap, args.RegionID)
		if err != nil {
			return nil, err
		}
		if len(args.NodeIDs) == 0 {
			return nil, InvalidArg("invalid_params", "nodeIds 至少需要 1 个节点")
		}
		removed := make([]string, 0, len(args.NodeIDs))
		for _, id := range args.NodeIDs {
			child, ok := nodeMap[id]
			if !ok {
				continue
			}
			if pid, _ := child["parentId"].(string); pid == args.RegionID {
				delete(child, "parentId")
				removed = append(removed, id)
			}
		}
		if len(removed) > 0 {
			if remaining := collectRegionChildren(nodes, args.RegionID); len(remaining) > 0 {
				fitRegionToChildren(region, remaining)
			}
		}
		result["regionId"] = args.RegionID
		result["removedNodeIds"] = removed

	case "toggle_collapse":
		region, err := requireLocalRegion(nodeMap, args.RegionID)
		if err != nil {
			return nil, err
		}
		meta := ensureNodeMetadataMap(region)
		frameMeta := ensureSubMap(meta, "frame")
		currentCollapsed, _ := frameMeta["collapsed"].(bool)
		nextCollapsed := !currentCollapsed
		if args.Collapsed != nil {
			nextCollapsed = *args.Collapsed
		}
		if nextCollapsed != currentCollapsed {
			if nextCollapsed {
				expandedW := regionFloat(region["width"], regionDefaultWidth)
				expandedH := regionFloat(region["height"], regionDefaultHeight)
				frameMeta["expandedWidth"] = expandedW
				frameMeta["expandedHeight"] = expandedH
				frameMeta["collapsed"] = true
				region["width"] = regionCollapsedWidth
				region["height"] = regionCollapsedHeight
			} else {
				expandedW := regionFloat(frameMeta["expandedWidth"], regionDefaultWidth)
				expandedH := regionFloat(frameMeta["expandedHeight"], regionDefaultHeight)
				frameMeta["collapsed"] = false
				frameMeta["expandedWidth"] = expandedW
				frameMeta["expandedHeight"] = expandedH
				region["width"] = expandedW
				region["height"] = expandedH
				if children := collectRegionChildren(nodes, args.RegionID); len(children) > 0 {
					expandRegionToIncludeChildren(region, children)
				}
			}
		}
		result["regionId"] = args.RegionID
		result["collapsed"] = nextCollapsed

	case "unpack":
		if _, err := requireLocalRegion(nodeMap, args.RegionID); err != nil {
			return nil, err
		}
		unpacked := make([]string, 0)
		kept := make([]any, 0, len(nodes))
		for _, item := range nodes {
			m, ok := item.(map[string]any)
			if !ok {
				kept = append(kept, item)
				continue
			}
			if id, _ := m["id"].(string); id == args.RegionID {
				continue
			}
			if pid, _ := m["parentId"].(string); pid == args.RegionID {
				delete(m, "parentId")
				if id, _ := m["id"].(string); id != "" {
					unpacked = append(unpacked, id)
				}
			}
			kept = append(kept, m)
		}
		doc["nodes"] = kept
		result["regionId"] = args.RegionID
		result["unpackedNodeIds"] = unpacked

	default:
		return nil, InvalidArg("invalid_action", "不支持的区域操作")
	}

	encoded, err := json.Marshal(doc)
	if err != nil {
		return nil, AsError(err)
	}
	summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, args.CanvasID, *args.ExpectedRevision, encoded)
	if err != nil {
		return nil, mapDomainError(err)
	}
	result["revision"] = summary.Revision
	return result, nil
}

func requireLocalRegion(nodeMap map[string]map[string]any, regionID string) (map[string]any, error) {
	if strings.TrimSpace(regionID) == "" {
		return nil, InvalidArg("invalid_params", "regionId 必填")
	}
	region, ok := nodeMap[regionID]
	if !ok {
		return nil, NotFound("region_not_found", "区域不属于这个画布")
	}
	nodeType, _ := region["type"].(string)
	if nodeType != "frame" {
		return nil, InvalidArg("not_a_region", "目标节点不是可折叠区域")
	}
	if meta, ok := region["metadata"].(map[string]any); ok {
		if folder, ok := meta["folder"].(map[string]any); ok {
			if assetFolderID, _ := folder["assetFolderId"].(string); strings.TrimSpace(assetFolderID) != "" {
				return nil, InvalidArg("linked_asset_folder_readonly", "关联素材库目录的文件夹不支持直接修改结构")
			}
		}
	}
	return region, nil
}

func resolveRegionTargetNodes(nodeMap map[string]map[string]any, ids []string) ([]map[string]any, error) {
	seen := make(map[string]bool, len(ids))
	result := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		node, ok := nodeMap[id]
		if !ok {
			return nil, NotFound("node_not_in_canvas", "节点不属于这个画布: "+id)
		}
		nodeType, _ := node["type"].(string)
		if nodeType == "frame" || nodeType == "reusable-workflow" {
			return nil, InvalidArg("nested_region_not_supported", "区域不能嵌套在另一个区域内: "+id)
		}
		result = append(result, node)
	}
	return result, nil
}

func collectRegionChildren(nodes []any, regionID string) []map[string]any {
	children := make([]map[string]any, 0)
	for _, item := range nodes {
		if m, ok := item.(map[string]any); ok {
			if pid, _ := m["parentId"].(string); pid == regionID {
				children = append(children, m)
			}
		}
	}
	return children
}

func computeRegionBounds(children []map[string]any) (x, y, width, height float64) {
	if len(children) == 0 {
		return 120, 120, regionDefaultWidth, regionDefaultHeight
	}
	left, top := math.Inf(1), math.Inf(1)
	right, bottom := math.Inf(-1), math.Inf(-1)
	for _, child := range children {
		cx, cy := nodePos(child)
		cw := regionFloat(child["width"], 320)
		ch := regionFloat(child["height"], 240)
		left = math.Min(left, cx)
		top = math.Min(top, cy)
		right = math.Max(right, cx+cw)
		bottom = math.Max(bottom, cy+ch)
	}
	x = left - regionPadding
	y = top - regionTopPadding
	width = math.Max(360, (right-left)+regionPadding*2)
	height = math.Max(240, (bottom-top)+regionTopPadding+regionPadding)
	return x, y, width, height
}

func fitRegionToChildren(region map[string]any, children []map[string]any) {
	if len(children) == 0 {
		return
	}
	x, y, w, h := computeRegionBounds(children)
	meta := ensureNodeMetadataMap(region)
	frameMeta := ensureSubMap(meta, "frame")
	collapsed, _ := frameMeta["collapsed"].(bool)
	frameMeta["expandedWidth"] = w
	frameMeta["expandedHeight"] = h
	if !collapsed {
		region["position"] = map[string]any{"x": x, "y": y}
		region["width"] = w
		region["height"] = h
	}
}

func expandRegionToIncludeChildren(region map[string]any, children []map[string]any) {
	if len(children) == 0 {
		return
	}
	rx, ry := nodePos(region)
	rw := regionFloat(region["width"], regionDefaultWidth)
	rh := regionFloat(region["height"], regionDefaultHeight)
	cx, cy, cw, ch := computeRegionBounds(children)
	left := math.Min(rx, cx)
	top := math.Min(ry, cy)
	right := math.Max(rx+rw, cx+cw)
	bottom := math.Max(ry+rh, cy+ch)
	nextW := right - left
	nextH := bottom - top
	if left == rx && top == ry && nextW == rw && nextH == rh {
		return
	}
	region["position"] = map[string]any{"x": left, "y": top}
	region["width"] = nextW
	region["height"] = nextH
	meta := ensureNodeMetadataMap(region)
	frameMeta := ensureSubMap(meta, "frame")
	frameMeta["expandedWidth"] = nextW
	frameMeta["expandedHeight"] = nextH
}

func nodePos(node map[string]any) (float64, float64) {
	pos, _ := node["position"].(map[string]any)
	return regionFloat(pos["x"], 0), regionFloat(pos["y"], 0)
}

func regionFloat(v any, fallback float64) float64 {
	switch n := v.(type) {
	case float64:
		if !math.IsNaN(n) && !math.IsInf(n, 0) {
			return n
		}
	case int:
		return float64(n)
	case int64:
		return float64(n)
	}
	return fallback
}

func ensureNodeMetadataMap(node map[string]any) map[string]any {
	if meta, ok := node["metadata"].(map[string]any); ok && meta != nil {
		return meta
	}
	meta := map[string]any{}
	node["metadata"] = meta
	return meta
}

func ensureSubMap(parent map[string]any, key string) map[string]any {
	if sub, ok := parent[key].(map[string]any); ok && sub != nil {
		return sub
	}
	sub := map[string]any{}
	parent[key] = sub
	return sub
}

func extractNodeIDs(nodes []map[string]any) []string {
	ids := make([]string, 0, len(nodes))
	for _, node := range nodes {
		if id, _ := node["id"].(string); id != "" {
			ids = append(ids, id)
		}
	}
	return ids
}
