package operations

import (
	"fmt"
	"math"
	"strings"
)

// CanvasGroupTemplateSlot 描述分组模板中来自组外上游的待替换输入槽位（如主角卡、场景/巨物图、参考视频）。
type CanvasGroupTemplateSlot struct {
	SlotID         string  `json:"slotId"`
	Title          string  `json:"title"`
	NodeType       string  `json:"nodeType"`
	SlotKind       string  `json:"slotKind,omitempty"`
	EntityCategory string  `json:"entityCategory,omitempty"`
	RoleHint       string  `json:"roleHint,omitempty"`
	OffsetX        float64 `json:"offsetX"`
	OffsetY        float64 `json:"offsetY"`
	Width          float64 `json:"width"`
	Height         float64 `json:"height"`
}

func inferTemplateSlotEntityHint(category string) string {
	switch normalizeEntityCategory(category) {
	case "environment":
		return "替换场景卡"
	case "prop":
		return "替换道具卡"
	default:
		return "替换角色卡"
	}
}

func inferTemplateSlotRoleHint(nodeType, title string) string {
	low := strings.ToLower(strings.TrimSpace(title))
	switch {
	case strings.Contains(low, "主角") || strings.Contains(low, "角色") || strings.Contains(low, "人物"):
		return "替换主角图"
	case strings.Contains(low, "场景") || strings.Contains(low, "背景") || strings.Contains(low, "环境"):
		return "替换场景图"
	case strings.Contains(low, "产品") || strings.Contains(low, "商品") || strings.Contains(low, "品牌"):
		return "替换商品/产品图"
	case strings.Contains(low, "原片") || strings.Contains(low, "参考视频"):
		return "替换参考视频"
	}
	switch nodeType {
	case "video":
		return "替换参考视频"
	case "audio":
		return "替换参考音频"
	case "text":
		return "替换参考文本"
	default:
		return "替换参考图"
	}
}

func defaultSlotNodeSize(nodeType string) (float64, float64) {
	switch nodeType {
	case "video":
		return 320, 220
	case "audio":
		return 280, 120
	case "text":
		return 260, 160
	default:
		return 240, 240
	}
}

func resolveTemplateSlotNodeTypeName(nodeType string) string {
	switch strings.ToLower(strings.TrimSpace(nodeType)) {
	case "image", "drawing", "colorgrade", "character":
		return "image"
	case "video":
		return "video"
	case "audio":
		return "audio"
	case "text", "script", "prompt":
		return "text"
	default:
		return ""
	}
}

func resolveTemplateSlotNodeType(srcNode map[string]any) string {
	nodeType, _ := srcNode["type"].(string)
	if strings.EqualFold(strings.TrimSpace(nodeType), "media-conversion") {
		if meta, ok := srcNode["metadata"].(map[string]any); ok {
			if mc, ok := meta["mediaConversion"].(map[string]any); ok {
				switch strings.ToLower(strings.TrimSpace(fmt.Sprint(mc["outputKind"]))) {
				case "video":
					return "video"
				case "audio":
					return "audio"
				}
			}
		}
		return "image"
	}
	return resolveTemplateSlotNodeTypeName(nodeType)
}

func resolveTemplateSlotSpec(srcNode map[string]any) (nodeType, slotKind, entityCategory string) {
	if meta, ok := srcNode["metadata"].(map[string]any); ok && isEntityCardNode(meta) {
		return "text", "entity", normalizeEntityCategory(dependencyString(meta, "entityCategory"))
	}
	return resolveTemplateSlotNodeType(srcNode), "", ""
}

func sanitizeTemplateInputSlots(slots []CanvasGroupTemplateSlot) []CanvasGroupTemplateSlot {
	if len(slots) == 0 {
		return nil
	}
	out := make([]CanvasGroupTemplateSlot, 0, len(slots))
	for _, slot := range slots {
		slotID := strings.TrimSpace(slot.SlotID)
		if slotID == "" {
			continue
		}
		nodeType := resolveTemplateSlotNodeTypeName(slot.NodeType)
		if nodeType == "" {
			nodeType = "image"
		}
		slotKind := strings.TrimSpace(slot.SlotKind)
		entityCategory := ""
		if slotKind == "entity" {
			nodeType = "text"
			entityCategory = normalizeEntityCategory(slot.EntityCategory)
		} else {
			slotKind = ""
		}
		defW, defH := defaultSlotNodeSize(nodeType)
		title := strings.TrimSpace(slot.Title)
		if title == "" {
			title = fmt.Sprintf("参考素材 %d", len(out)+1)
		}
		w, h := slot.Width, slot.Height
		if w <= 0 || math.IsNaN(w) || math.IsInf(w, 0) {
			w = defW
		}
		if h <= 0 || math.IsNaN(h) || math.IsInf(h, 0) {
			h = defH
		}
		offsetX := slot.OffsetX
		if math.IsNaN(offsetX) || math.IsInf(offsetX, 0) {
			offsetX = -(w + 96)
		}
		offsetY := slot.OffsetY
		if math.IsNaN(offsetY) || math.IsInf(offsetY, 0) {
			offsetY = float64(len(out)) * 280
		}
		roleHint := strings.TrimSpace(slot.RoleHint)
		if roleHint == "" {
			if slotKind == "entity" {
				roleHint = inferTemplateSlotEntityHint(entityCategory)
			} else {
				roleHint = inferTemplateSlotRoleHint(nodeType, title)
			}
		}
		out = append(out, CanvasGroupTemplateSlot{
			SlotID:         slotID,
			Title:          title,
			NodeType:       nodeType,
			SlotKind:       slotKind,
			EntityCategory: entityCategory,
			RoleHint:       roleHint,
			OffsetX:        offsetX,
			OffsetY:        offsetY,
			Width:          w,
			Height:         h,
		})
	}
	return out
}

// collectExternalInputSlots 收集起点在组外、终点在组内的跨边界连线，为每个去重后的外部上游节点生成可替换槽位。
func collectExternalInputSlots(
	allNodes []any,
	allConnections []any,
	childIDSet map[string]struct{},
	groupX, groupY float64,
) ([]CanvasGroupTemplateSlot, []map[string]any, map[string]string) {
	nodeByID := make(map[string]map[string]any, len(allNodes))
	for _, item := range allNodes {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		if id, _ := m["id"].(string); id != "" {
			nodeByID[id] = m
		}
	}

	slotIDByOld := make(map[string]string)
	slots := make([]CanvasGroupTemplateSlot, 0)
	boundaryConns := make([]map[string]any, 0)
	nextY := 0.0

	for _, item := range allConnections {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		fromID, _ := m["fromNodeId"].(string)
		toID, _ := m["toNodeId"].(string)
		if _, toInGroup := childIDSet[toID]; !toInGroup {
			continue
		}
		if _, fromInGroup := childIDSet[fromID]; fromInGroup {
			continue
		}
		srcNode := nodeByID[fromID]
		if srcNode == nil {
			continue
		}
		nodeType, slotKind, entityCategory := resolveTemplateSlotSpec(srcNode)
		if nodeType == "" {
			continue
		}
		slotID, exists := slotIDByOld[fromID]
		if !exists {
			slotID = fmt.Sprintf("slot_%d", len(slots)+1)
			slotIDByOld[fromID] = slotID
			title, _ := srcNode["title"].(string)
			title = strings.TrimSpace(title)
			if title == "" {
				title = fmt.Sprintf("参考素材 %d", len(slots)+1)
			}
			defW, defH := defaultSlotNodeSize(nodeType)
			w := math.Round(regionFloat(srcNode["width"], defW))
			h := math.Round(regionFloat(srcNode["height"], defH))
			if w <= 0 {
				w = defW
			}
			if h <= 0 {
				h = defH
			}
			offsetX := math.Round(-(w + 96))
			offsetY := math.Round(nextY)
			if sx, sy := nodePos(srcNode); sx < groupX && math.Abs(sy-groupY) < 1200 {
				// 保持与原图相对分组左上角的垂直顺序，避免全部重叠
				candidateY := math.Round(sy - groupY)
				if candidateY >= nextY {
					offsetY = candidateY
				}
			}
			nextY = offsetY + h + 40
			roleHint := inferTemplateSlotRoleHint(nodeType, title)
			if slotKind == "entity" {
				roleHint = inferTemplateSlotEntityHint(entityCategory)
			}
			slots = append(slots, CanvasGroupTemplateSlot{
				SlotID:         slotID,
				Title:          title,
				NodeType:       nodeType,
				SlotKind:       slotKind,
				EntityCategory: entityCategory,
				RoleHint:       roleHint,
				OffsetX:        offsetX,
				OffsetY:        offsetY,
				Width:          w,
				Height:         h,
			})
		}
		c := cloneMapJSON(m)
		c["fromNodeId"] = slotID
		boundaryConns = append(boundaryConns, c)
	}
	return slots, boundaryConns, slotIDByOld
}

// buildTemplateSlotNodes 在分组左侧创建干净的待替换占位节点，不放进分组框内以免被当成待生成节点误扣费。
func buildTemplateSlotNodes(slots []CanvasGroupTemplateSlot, originX, originY float64) ([]map[string]any, map[string]string) {
	nodes := make([]map[string]any, 0, len(slots))
	idMap := make(map[string]string, len(slots))
	for _, slot := range slots {
		if slot.SlotID == "" {
			continue
		}
		nodeType := resolveTemplateSlotNodeTypeName(slot.NodeType)
		if nodeType == "" {
			nodeType = "image"
		}
		newID := newDerivedNodeID("node")
		idMap[slot.SlotID] = newID
		title := strings.TrimSpace(slot.Title)
		if !strings.HasPrefix(title, "[待替换]") {
			title = "[待替换] " + title
		}
		defW, defH := defaultSlotNodeSize(nodeType)
		w, h := slot.Width, slot.Height
		if w <= 0 {
			w = defW
		}
		if h <= 0 {
			h = defH
		}
		meta := map[string]any{
			"status":           "idle",
			"templateSlot":     true,
			"templateSlotHint": slot.RoleHint,
		}
		if slot.SlotKind == "entity" {
			nodeType = "text"
			meta["workflowKind"] = "character"
			meta["entityCategory"] = normalizeEntityCategory(slot.EntityCategory)
			meta["templateSlotKind"] = "entity"
			if meta["templateSlotHint"] == "" {
				meta["templateSlotHint"] = inferTemplateSlotEntityHint(slot.EntityCategory)
			}
		}
		nodes = append(nodes, map[string]any{
			"id":       newID,
			"type":     nodeType,
			"title":    title,
			"position": map[string]any{"x": math.Round(originX + slot.OffsetX), "y": math.Round(originY + slot.OffsetY)},
			"width":    w,
			"height":   h,
			"metadata": meta,
		})
	}
	return nodes, idMap
}
