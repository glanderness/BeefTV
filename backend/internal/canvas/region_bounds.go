package canvas

import (
	"math"
	"regexp"
	"strconv"
	"strings"
)

// Region geometry constants mirrored 1:1 with web/src/lib/canvas/canvas-frame.ts.
// Because the region header pill floats outside above the box (bottom-full),
// inner top padding only needs to clear child nodes' own external header (~28px)
// plus the symmetric breathing margin (28px) so cards are visually balanced on all sides.
const (
	RegionChildHeaderClearance = 28.0
	RegionPadding              = 28.0
	RegionTopPadding           = RegionChildHeaderClearance + RegionPadding
	RegionCollapsedWidth       = 360.0
	RegionCollapsedHeight      = 280.0
	RegionDefaultWidth         = 760.0
	RegionDefaultHeight        = 520.0
	RegionMinWidth             = 360.0
	RegionMinHeight            = 240.0

	defaultMediaPlaceholderWidth  = 720.0
	defaultMediaPlaceholderHeight = 405.0
)

var nodeRatioPattern = regexp.MustCompile(`(?i)^(\d+(?:\.\d+)?)(?:x|:)(\d+(?:\.\d+)?)`)

// IsExpandableLocalRegion returns true for expanded, unlocked local frame regions
// (excluding linked asset-library folders and legacy reusable workflows).
func IsExpandableLocalRegion(node map[string]any) bool {
	if node == nil || canvasNodeType(node) != "frame" {
		return false
	}
	meta, _ := node["metadata"].(map[string]any)
	if locked, _ := meta["locked"].(bool); locked {
		return false
	}
	if folder, ok := meta["folder"].(map[string]any); ok {
		if assetFolderID, _ := folder["assetFolderId"].(string); strings.TrimSpace(assetFolderID) != "" {
			return false
		}
	}
	if frameMeta, ok := meta["frame"].(map[string]any); ok {
		if collapsed, _ := frameMeta["collapsed"].(bool); collapsed {
			return false
		}
	}
	return true
}

// ComputeRegionBounds returns the enclosing rectangle around children with unified padding.
func ComputeRegionBounds(children []map[string]any) (x, y, width, height float64) {
	if len(children) == 0 {
		return 120, 120, RegionDefaultWidth, RegionDefaultHeight
	}
	left, top := math.Inf(1), math.Inf(1)
	right, bottom := math.Inf(-1), math.Inf(-1)
	for _, child := range children {
		cx, cy := RegionNodePos(child)
		cw := RegionFloat(child["width"], 320)
		ch := RegionFloat(child["height"], 240)
		left = math.Min(left, cx)
		top = math.Min(top, cy)
		right = math.Max(right, cx+cw)
		bottom = math.Max(bottom, cy+ch)
	}
	x = left - RegionPadding
	y = top - RegionTopPadding
	width = math.Max(RegionMinWidth, (right-left)+RegionPadding*2)
	height = math.Max(RegionMinHeight, (bottom-top)+RegionTopPadding+RegionPadding)
	return x, y, width, height
}

// FitRegionToChildren tightly fits a region around its children (updating expanded bounds even while collapsed).
func FitRegionToChildren(region map[string]any, children []map[string]any) {
	if len(children) == 0 {
		return
	}
	x, y, w, h := ComputeRegionBounds(children)
	meta := ensureRegionMetadataMap(region)
	frameMeta := ensureRegionSubMap(meta, "frame")
	collapsed, _ := frameMeta["collapsed"].(bool)
	frameMeta["expandedWidth"] = w
	frameMeta["expandedHeight"] = h
	if !collapsed {
		region["position"] = map[string]any{"x": x, "y": y}
		region["width"] = w
		region["height"] = h
	}
}

// ExpandRegionToIncludeChildren grows a region only when children overflow its padded bounds.
func ExpandRegionToIncludeChildren(region map[string]any, children []map[string]any) bool {
	if len(children) == 0 {
		return false
	}
	rx, ry := RegionNodePos(region)
	rw := RegionFloat(region["width"], RegionDefaultWidth)
	rh := RegionFloat(region["height"], RegionDefaultHeight)
	cx, cy, cw, ch := ComputeRegionBounds(children)
	left := math.Min(rx, cx)
	top := math.Min(ry, cy)
	right := math.Max(rx+rw, cx+cw)
	bottom := math.Max(ry+rh, cy+ch)
	nextW := right - left
	nextH := bottom - top
	if left == rx && top == ry && nextW == rw && nextH == rh {
		return false
	}
	region["position"] = map[string]any{"x": left, "y": top}
	region["width"] = nextW
	region["height"] = nextH
	meta := ensureRegionMetadataMap(region)
	frameMeta := ensureRegionSubMap(meta, "frame")
	frameMeta["expandedWidth"] = nextW
	frameMeta["expandedHeight"] = nextH
	return true
}

// ExpandParentRegionForNode expands nodeID's parent region (if it is an expanded, unlocked local region)
// so persisted documents match the rendered union envelope after resizes or moves.
func ExpandParentRegionForNode(doc map[string]any, nodeID string) bool {
	if doc == nil || strings.TrimSpace(nodeID) == "" {
		return false
	}
	target := findCanvasNode(doc, nodeID)
	if target == nil {
		return false
	}
	parentID, _ := target["parentId"].(string)
	parentID = strings.TrimSpace(parentID)
	if parentID == "" {
		return false
	}
	parent := findCanvasNode(doc, parentID)
	if !IsExpandableLocalRegion(parent) {
		return false
	}
	children := make([]map[string]any, 0)
	for _, raw := range canvasDocNodes(doc) {
		if m, ok := raw.(map[string]any); ok {
			if pid, _ := m["parentId"].(string); strings.TrimSpace(pid) == parentID {
				children = append(children, m)
			}
		}
	}
	return ExpandRegionToIncludeChildren(parent, children)
}

// NodeSizeFromRatio mirrors frontend nodeSizeFromRatio in web/src/lib/canvas/canvas-node-size.ts.
func NodeSizeFromRatio(size string, baseWidth, baseHeight float64) (float64, float64, bool) {
	raw := strings.TrimSpace(size)
	if raw == "" || strings.EqualFold(raw, "auto") {
		return 0, 0, false
	}
	var w, h float64
	upper := strings.ToUpper(raw)
	lower := strings.ToLower(raw)
	if m := nodeRatioPattern.FindStringSubmatch(raw); len(m) == 3 {
		w, _ = strconv.ParseFloat(m[1], 64)
		h, _ = strconv.ParseFloat(m[2], 64)
	} else {
		switch {
		case upper == "UHD":
			w, h = 16, 9
		case upper == "DCI":
			w, h = 256, 135
		case strings.Contains(raw, "竖") || strings.Contains(lower, "portrait") || strings.Contains(raw, "9:16"):
			w, h = 9, 16
		case strings.Contains(raw, "横") || strings.Contains(lower, "landscape") || strings.Contains(raw, "16:9"):
			w, h = 16, 9
		case strings.Contains(raw, "1:1") || strings.Contains(lower, "square"):
			w, h = 1, 1
		case strings.Contains(raw, "3:4"):
			w, h = 3, 4
		case strings.Contains(raw, "4:3"):
			w, h = 4, 3
		case strings.Contains(raw, "2:3"):
			w, h = 2, 3
		case strings.Contains(raw, "3:2"):
			w, h = 3, 2
		}
	}
	if math.IsNaN(w) || math.IsInf(w, 0) || math.IsNaN(h) || math.IsInf(h, 0) || w <= 0 || h <= 0 {
		return 0, 0, false
	}
	ratio := w / math.Max(1, h)
	if ratio < 0.25 || ratio > 4 {
		return baseWidth, baseHeight, true
	}
	candW, candH := baseWidth, baseWidth/ratio
	if ratio < baseWidth/baseHeight {
		candW, candH = baseHeight*ratio, baseHeight
	}
	fw, fh := FitMediaNodeSizeBounded(candW, candH, baseWidth, baseHeight)
	return fw, fh, true
}

// ResizePlaceholderForRatio resizes an empty image/video placeholder to match its configured target ratio,
// keeping the node centered (matching frontend applyNodeConfigPatch).
func ResizePlaceholderForRatio(node map[string]any, size string) bool {
	if node == nil {
		return false
	}
	nodeType := canvasNodeType(node)
	if nodeType != "image" && nodeType != "video" {
		return false
	}
	meta, _ := node["metadata"].(map[string]any)
	if hasMediaResourceMetadata(meta) {
		return false
	}
	if isLayoutFixedMediaNode(node) {
		return false
	}
	baseW, baseH := defaultMediaPlaceholderWidth, defaultMediaPlaceholderHeight
	if descriptor, ok := canvasCapabilityRegistry.Resolve(nodeType); ok {
		if descriptor.DefaultWidth > 0 {
			baseW = descriptor.DefaultWidth
		}
		if descriptor.DefaultHeight > 0 {
			baseH = descriptor.DefaultHeight
		}
	}
	nextW, nextH, ok := NodeSizeFromRatio(size, baseW, baseH)
	if !ok {
		return false
	}
	curX, curY := RegionNodePos(node)
	curW := RegionFloat(node["width"], baseW)
	curH := RegionFloat(node["height"], baseH)
	if math.Abs(nextW-curW) < 0.5 && math.Abs(nextH-curH) < 0.5 {
		return false
	}
	node["width"] = nextW
	node["height"] = nextH
	node["position"] = map[string]any{
		"x": curX + curW/2 - nextW/2,
		"y": curY + curH/2 - nextH/2,
	}
	return true
}

// RegionNodePos returns a node's x/y position with 0 fallbacks.
func RegionNodePos(node map[string]any) (float64, float64) {
	pos, _ := node["position"].(map[string]any)
	return RegionFloat(pos["x"], 0), RegionFloat(pos["y"], 0)
}

// RegionFloat extracts a finite float64 from a JSON-decoded number with a fallback.
func RegionFloat(v any, fallback float64) float64 {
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

func hasMediaResourceMetadata(meta map[string]any) bool {
	if meta == nil {
		return false
	}
	for _, key := range []string{"content", "storageKey", "previewContent"} {
		if value, _ := meta[key].(string); strings.TrimSpace(value) != "" {
			return true
		}
	}
	return false
}

func ensureRegionMetadataMap(node map[string]any) map[string]any {
	if meta, ok := node["metadata"].(map[string]any); ok && meta != nil {
		return meta
	}
	meta := map[string]any{}
	node["metadata"] = meta
	return meta
}

func ensureRegionSubMap(parent map[string]any, key string) map[string]any {
	if sub, ok := parent[key].(map[string]any); ok && sub != nil {
		return sub
	}
	sub := map[string]any{}
	parent[key] = sub
	return sub
}
