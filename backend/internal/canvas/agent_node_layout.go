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

	// Match web/src/lib/canvas/canvas-node-size.ts fit limits 1:1 so backend
	// placement reserves room for 1:1 and portrait media that expand to 520px on decode.
	MediaNodeFitMaxWidth       = 720.0
	MediaNodeFitMaxHeight      = 520.0
	MediaNodeMinLandscapeWidth = 420.0
	MediaNodeMinLandscapeHeight = 236.0
	MediaNodeMinPortraitWidth  = 236.0
	MediaNodeMinPortraitHeight = 420.0
	mediaNeighborGapY          = 44.0 // clears 28px external node header + 16px margin
	mediaNeighborGapX          = 36.0
	minClampedMediaEdge        = 120.0
)

func mediaMinSizeForRatio(ratio float64) (float64, float64) {
	if ratio > 0 && ratio < 1 {
		return MediaNodeMinPortraitWidth, MediaNodeMinPortraitHeight
	}
	return MediaNodeMinLandscapeWidth, MediaNodeMinLandscapeHeight
}

// FitMediaNodeSize fits natural media dimensions into the default 720×520 card bounds.
func FitMediaNodeSize(naturalW, naturalH float64) (float64, float64) {
	return FitMediaNodeSizeBounded(naturalW, naturalH, MediaNodeFitMaxWidth, MediaNodeFitMaxHeight)
}

// FitMediaNodeSizeBounded matches frontend fitNodeSize(naturalW, naturalH, maxW, maxH).
func FitMediaNodeSizeBounded(naturalW, naturalH, maxW, maxH float64) (float64, float64) {
	w := math.Max(1, naturalW)
	h := math.Max(1, naturalH)
	if maxW <= 0 {
		maxW = MediaNodeFitMaxWidth
	}
	if maxH <= 0 {
		maxH = MediaNodeFitMaxHeight
	}
	minW, minH := mediaMinSizeForRatio(w / h)
	preferred := math.Min(1, math.Min(maxW/w, maxH/h))
	minimum := math.Max(minW/w, minH/h)
	scale := math.Max(preferred, minimum)
	return w * scale, h * scale
}

func isLayoutFixedMediaNode(node map[string]any) bool {
	meta := nodeMetadata(node)
	for _, key := range []string{"locked", "manualSize", "freeResize", "isBatchRoot"} {
		if v, _ := meta[key].(bool); v {
			return true
		}
	}
	if slot := meta["workflowSlot"]; slot != nil {
		switch v := slot.(type) {
		case bool:
			if v {
				return true
			}
		case string:
			if strings.TrimSpace(v) != "" {
				return true
			}
		default:
			return true
		}
	}
	if rootID, _ := meta["batchRootId"].(string); strings.TrimSpace(rootID) != "" {
		return true
	}
	if mode, _ := meta["seedreamMode"].(string); strings.EqualFold(strings.TrimSpace(mode), "layers") {
		return true
	}
	return false
}

// FitMediaNodeSizeAvoidingObstacles fits natural media dimensions within 720×520 while
// clamping growth so newly bound media does not invade non-overlapping sibling cards below or right.
func FitMediaNodeSizeAvoidingObstacles(doc map[string]any, node map[string]any, naturalW, naturalH float64) (float64, float64) {
	cur := layoutNodeRect(node)
	if isLayoutFixedMediaNode(node) || naturalW <= 0 || naturalH <= 0 {
		return cur.w, cur.h
	}
	targetID, _ := node["id"].(string)
	nodes := canvasDocNodes(doc)
	collapsedFrameIDs := collectCollapsedFrameIDs(nodes)
	collapsedBatchIDs := collectCollapsedBatchRootIDs(nodes)

	maxW, maxH := MediaNodeFitMaxWidth, MediaNodeFitMaxHeight
	reachW := math.Max(cur.w, MediaNodeFitMaxWidth)
	reachH := math.Max(cur.h, MediaNodeFitMaxHeight)
	for _, raw := range nodes {
		other, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if id, _ := other["id"].(string); id == targetID {
			continue
		}
		if canvasNodeType(other) == "frame" && !isCollapsedFrame(other) {
			continue
		}
		if parentID, _ := other["parentId"].(string); collapsedFrameIDs[strings.TrimSpace(parentID)] {
			continue
		}
		if batchRootID := nodeString(nodeMetadata(other), "batchRootId"); batchRootID != "" && collapsedBatchIDs[batchRootID] {
			continue
		}
		obs := layoutNodeRect(other)
		if cur.overlaps(obs, 0) {
			continue
		}
		if obs.y >= cur.y+cur.h-1 && obs.overlapsX(cur.x, reachW, mediaNeighborGapX) {
			if availH := obs.y - cur.y - mediaNeighborGapY; availH >= minClampedMediaEdge && availH < maxH {
				maxH = availH
			}
		}
		if obs.x >= cur.x+cur.w-1 && cur.y < obs.y+obs.h+mediaNeighborGapY && cur.y+reachH+mediaNeighborGapY > obs.y {
			if availW := obs.x - cur.x - mediaNeighborGapX; availW >= minClampedMediaEdge && availW < maxW {
				maxW = availW
			}
		}
	}
	w := math.Max(1, naturalW)
	h := math.Max(1, naturalH)
	if maxW < MediaNodeFitMaxWidth || maxH < MediaNodeFitMaxHeight {
		maxScale := math.Min(maxW/w, maxH/h)
		minW, minH := mediaMinSizeForRatio(w / h)
		preferred := math.Min(1, maxScale)
		minimum := math.Max(minW/w, minH/h)
		scale := math.Min(maxScale, math.Max(preferred, minimum))
		return w * scale, h * scale
	}
	return FitMediaNodeSizeBounded(w, h, maxW, maxH)
}

func collectCollapsedFrameIDs(nodes []any) map[string]bool {
	ids := map[string]bool{}
	for _, raw := range nodes {
		node, ok := raw.(map[string]any)
		if !ok || !isCollapsedFrame(node) {
			continue
		}
		if id, _ := node["id"].(string); strings.TrimSpace(id) != "" {
			ids[strings.TrimSpace(id)] = true
		}
	}
	return ids
}

func collectCollapsedBatchRootIDs(nodes []any) map[string]bool {
	ids := map[string]bool{}
	for _, raw := range nodes {
		node, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		meta := nodeMetadata(node)
		if isRoot, _ := meta["isBatchRoot"].(bool); !isRoot {
			continue
		}
		if expanded, _ := meta["imageBatchExpanded"].(bool); expanded {
			continue
		}
		if id, _ := node["id"].(string); strings.TrimSpace(id) != "" {
			ids[strings.TrimSpace(id)] = true
		}
	}
	return ids
}

func plannedDraftSlotHeight(draft NodeDraft, height float64) float64 {
	kind := strings.ToLower(strings.TrimSpace(draft.Type))
	if (kind == "image" || kind == "video") && height < MediaNodeFitMaxHeight {
		return MediaNodeFitMaxHeight
	}
	return height
}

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
	collapsedFrameIDs := collectCollapsedFrameIDs(nodes)
	collapsedBatchIDs := collectCollapsedBatchRootIDs(nodes)
	obstacles := make([]layoutRect, 0, len(nodes))
	for _, raw := range nodes {
		node, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		kind := canvasNodeType(node)
		if kind == "frame" && !isCollapsedFrame(node) {
			continue
		}
		if parentID, _ := node["parentId"].(string); collapsedFrameIDs[strings.TrimSpace(parentID)] {
			continue
		}
		if batchRootID := nodeString(nodeMetadata(node), "batchRootId"); batchRootID != "" && collapsedBatchIDs[batchRootID] {
			continue
		}
		rect := layoutNodeRect(node)
		if (kind == "image" || kind == "video") && rect.w == 720 && rect.h == 405 && !isLayoutFixedMediaNode(node) {
			meta := nodeMetadata(node)
			if nodeString(meta, "content") == "" && nodeString(meta, "storageKey") == "" && nodeString(meta, "previewContent") == "" {
				rect.h = MediaNodeFitMaxHeight
			}
		}
		obstacles = append(obstacles, rect)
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
		candBelow := candY >= desiredY
		bestBelow := bestY >= desiredY
		const downwardBiasPx = 400.0
		better := !found
		if !better {
			if candBelow == bestBelow {
				better = dist <= bestDist-1.0
			} else if candBelow {
				better = dist <= bestDist+downwardBiasPx
			} else {
				better = dist+downwardBiasPx < bestDist
			}
		}
		if better {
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
		clearanceGroupH := 0.0
		visualGroupH := 0.0
		for k, idx := range grp.indices {
			if sizes[idx][0] > groupW {
				groupW = sizes[idx][0]
			}
			slotH := plannedDraftSlotHeight(drafts[idx], sizes[idx][1])
			clearanceGroupH += slotH
			if k < len(grp.indices)-1 {
				visualGroupH += slotH + batchRowGap
			} else {
				visualGroupH += sizes[idx][1]
			}
			if k > 0 {
				clearanceGroupH += batchRowGap
			}
		}
		desiredY := refCenterY - visualGroupH/2
		startY := findClearColumnY(obstacles, anchorX, desiredY, groupW, clearanceGroupH)
		cursorY := startY
		for _, idx := range grp.indices {
			w, h := sizes[idx][0], sizes[idx][1]
			slotH := plannedDraftSlotHeight(drafts[idx], h)
			positions[idx] = [2]float64{anchorX, cursorY}
			obstacles = append(obstacles, layoutRect{x: anchorX, y: cursorY, w: w, h: slotH})
			cursorY += slotH + batchRowGap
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
			if slotH := plannedDraftSlotHeight(drafts[idx], sizes[idx][1]); slotH > rowHeights[r] {
				rowHeights[r] = slotH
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
