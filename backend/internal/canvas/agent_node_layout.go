package canvas

import (
	"math"
	"sort"
	"strings"
)

const (
	referenceAnchorGapX = 120.0
	placementClearance  = 36.0
	defaultNodeOriginX  = 120.0
	defaultNodeOriginY  = 160.0
)

type layoutRect struct {
	x float64
	y float64
	w float64
	h float64
}

func (r layoutRect) overlaps(other layoutRect, clearance float64) bool {
	return r.x < other.x+other.w+clearance &&
		r.x+r.w+clearance > other.x &&
		r.y < other.y+other.h+clearance &&
		r.y+r.h+clearance > other.y
}

func (r layoutRect) overlapsX(x, w, clearance float64) bool {
	return x < r.x+r.w+clearance && x+w+clearance > r.x
}

func layoutNodeRect(node map[string]any) layoutRect {
	pos, _ := node["position"].(map[string]any)
	x, _ := pos["x"].(float64)
	y, _ := pos["y"].(float64)
	width, _ := node["width"].(float64)
	height, _ := node["height"].(float64)
	if width <= 0 || height <= 0 {
		fallbackW, fallbackH := 320.0, 220.0
		if descriptor, ok := canvasCapabilityRegistry.Resolve(canvasNodeType(node)); ok {
			if descriptor.DefaultWidth > 0 {
				fallbackW = descriptor.DefaultWidth
			}
			if descriptor.DefaultHeight > 0 {
				fallbackH = descriptor.DefaultHeight
			}
		}
		if width <= 0 {
			width = fallbackW
		}
		if height <= 0 {
			height = fallbackH
		}
	}
	return layoutRect{x: x, y: y, w: width, h: height}
}

func isCollapsedFrame(node map[string]any) bool {
	if canvasNodeType(node) != "frame" {
		return false
	}
	meta, _ := node["metadata"].(map[string]any)
	frame, _ := meta["frame"].(map[string]any)
	collapsed, _ := frame["collapsed"].(bool)
	return collapsed
}

// collectLayoutObstacles 收集参与避让的既有矩形。
// 展开态 frame 只是子节点的背景容器，不计入障碍物；折叠态 frame 仍占可视空间，
// 但折叠态 frame 内部隐藏的子节点不再占据画布空间，予以跳过。
func collectLayoutObstacles(nodes []any) []layoutRect {
	collapsedFrameIDs := map[string]bool{}
	for _, raw := range nodes {
		node, ok := raw.(map[string]any)
		if !ok || !isCollapsedFrame(node) {
			continue
		}
		if id, _ := node["id"].(string); strings.TrimSpace(id) != "" {
			collapsedFrameIDs[strings.TrimSpace(id)] = true
		}
	}
	obstacles := make([]layoutRect, 0, len(nodes))
	for _, raw := range nodes {
		node, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if canvasNodeType(node) == "frame" && !isCollapsedFrame(node) {
			continue
		}
		if parentID, _ := node["parentId"].(string); collapsedFrameIDs[strings.TrimSpace(parentID)] {
			continue
		}
		obstacles = append(obstacles, layoutNodeRect(node))
	}
	return obstacles
}

func resolveReferenceRects(nodeByID map[string]layoutRect, refIDs []string) ([]string, []layoutRect) {
	if len(refIDs) == 0 {
		return nil, nil
	}
	seen := make(map[string]bool, len(refIDs))
	ids := make([]string, 0, len(refIDs))
	for _, raw := range refIDs {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] {
			continue
		}
		if _, ok := nodeByID[id]; !ok {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return nil, nil
	}
	sort.Strings(ids)
	rects := make([]layoutRect, 0, len(ids))
	for _, id := range ids {
		rects = append(rects, nodeByID[id])
	}
	return ids, rects
}

func findClearColumnY(obstacles []layoutRect, x, desiredY, w, h float64) float64 {
	target := layoutRect{x: x, y: desiredY, w: w, h: h}
	if !columnRectBlocked(obstacles, target) {
		return desiredY
	}
	candidates := make([]float64, 0, len(obstacles)*2+2)
	maxBottom := desiredY
	minTop := desiredY
	for _, obs := range obstacles {
		if !obs.overlapsX(x, w, placementClearance) {
			continue
		}
		if bottom := obs.y + obs.h; bottom > maxBottom {
			maxBottom = bottom
		}
		if obs.y < minTop {
			minTop = obs.y
		}
		candidates = append(candidates,
			obs.y+obs.h+batchRowGap,
			obs.y-batchRowGap-h,
		)
	}
	candidates = append(candidates, maxBottom+batchRowGap, minTop-batchRowGap-h)

	found := false
	bestY := desiredY
	bestDist := 0.0
	for _, candY := range candidates {
		if columnRectBlocked(obstacles, layoutRect{x: x, y: candY, w: w, h: h}) {
			continue
		}
		dist := math.Abs(candY - desiredY)
		if !found || dist <= bestDist-1.0 || (math.Abs(dist-bestDist) < 1.0 && candY >= desiredY && bestY < desiredY) {
			found = true
			bestY = candY
			bestDist = dist
		}
	}
	if !found {
		return maxBottom + batchRowGap
	}
	return bestY
}

func columnRectBlocked(obstacles []layoutRect, target layoutRect) bool {
	for _, obs := range obstacles {
		if target.overlaps(obs, placementClearance) {
			return true
		}
	}
	return false
}

// planCanvasNodePositions 计算本批新建节点的落位坐标：
// - 带有可解析 ReferenceNodeIDs 的草稿按参考集合分组，锚定在参考节点正右侧并纵向扇形展开、自动避让障碍物；
// - 无参考节点（或参考节点不在当前画布）的草稿沿用既有的全局最右边缘紧凑网格排布。
func planCanvasNodePositions(existing []any, drafts []NodeDraft, sizes [][2]float64) [][2]float64 {
	positions := make([][2]float64, len(drafts))
	nodeByID := make(map[string]layoutRect, len(existing))
	for _, raw := range existing {
		node, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if id, _ := node["id"].(string); strings.TrimSpace(id) != "" {
			nodeByID[strings.TrimSpace(id)] = layoutNodeRect(node)
		}
	}
	obstacles := collectLayoutObstacles(existing)

	type refGroup struct {
		refs    []layoutRect
		indices []int
	}
	groups := make([]*refGroup, 0)
	groupByKey := make(map[string]*refGroup)
	unrefIndices := make([]int, 0)

	for i, draft := range drafts {
		ids, refs := resolveReferenceRects(nodeByID, draft.ReferenceNodeIDs)
		if len(ids) == 0 {
			unrefIndices = append(unrefIndices, i)
			continue
		}
		key := strings.Join(ids, "\x00")
		grp, ok := groupByKey[key]
		if !ok {
			grp = &refGroup{refs: refs}
			groupByKey[key] = grp
			groups = append(groups, grp)
		}
		grp.indices = append(grp.indices, i)
	}

	// A. 有参考节点的衍生分组：锚定在参考节点最右边缘 + referenceAnchorGapX，同组纵向居中扇形排开。
	for _, grp := range groups {
		maxRight := grp.refs[0].x + grp.refs[0].w
		centerYSum := 0.0
		for _, ref := range grp.refs {
			if right := ref.x + ref.w; right > maxRight {
				maxRight = right
			}
			centerYSum += ref.y + ref.h/2
		}
		anchorX := maxRight + referenceAnchorGapX
		refCenterY := centerYSum / float64(len(grp.refs))

		groupW := 0.0
		groupH := 0.0
		for k, idx := range grp.indices {
			if sizes[idx][0] > groupW {
				groupW = sizes[idx][0]
			}
			groupH += sizes[idx][1]
			if k > 0 {
				groupH += batchRowGap
			}
		}
		desiredY := refCenterY - groupH/2
		startY := findClearColumnY(obstacles, anchorX, desiredY, groupW, groupH)
		cursorY := startY
		for _, idx := range grp.indices {
			w, h := sizes[idx][0], sizes[idx][1]
			positions[idx] = [2]float64{anchorX, cursorY}
			obstacles = append(obstacles, layoutRect{x: anchorX, y: cursorY, w: w, h: h})
			cursorY += h + batchRowGap
		}
	}

	// B. 无参考节点：从既有全部节点（含空展开态 frame）+ 本批已落位障碍物的最右边缘起排。
	if len(unrefIndices) > 0 {
		cursorX := defaultNodeOriginX
		for _, raw := range existing {
			if node, ok := raw.(map[string]any); ok {
				rect := layoutNodeRect(node)
				if right := rect.x + rect.w + nodePlacementGap; right > cursorX {
					cursorX = right
				}
			}
		}
		for _, obs := range obstacles {
			if right := obs.x + obs.w + nodePlacementGap; right > cursorX {
				cursorX = right
			}
		}
		cols := len(unrefIndices)
		if len(unrefIndices) >= 4 {
			cols = int(math.Ceil(math.Sqrt(float64(len(unrefIndices)))))
			if cols > 3 {
				cols = 3
			}
		}
		rows := (len(unrefIndices) + cols - 1) / cols
		colWidths := make([]float64, cols)
		rowHeights := make([]float64, rows)
		for pos, idx := range unrefIndices {
			c := pos % cols
			r := pos / cols
			if sizes[idx][0] > colWidths[c] {
				colWidths[c] = sizes[idx][0]
			}
			if sizes[idx][1] > rowHeights[r] {
				rowHeights[r] = sizes[idx][1]
			}
		}
		colOffsets := make([]float64, cols)
		offsetX := 0.0
		for c, w := range colWidths {
			colOffsets[c] = offsetX
			offsetX += w + batchColGap
		}
		rowOffsets := make([]float64, rows)
		offsetY := 0.0
		for r, h := range rowHeights {
			rowOffsets[r] = offsetY
			offsetY += h + batchRowGap
		}
		for pos, idx := range unrefIndices {
			positions[idx] = [2]float64{
				cursorX + colOffsets[pos%cols],
				defaultNodeOriginY + rowOffsets[pos/cols],
			}
		}
	}

	return positions
}
