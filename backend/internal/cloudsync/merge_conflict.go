package cloudsync

import (
	"fmt"
	"maps"
	"math"
	"strings"
)

const (
	conflictCopyOffsetPx  = 48.0
	frameCollapsedWidth   = 240.0
	frameCollapsedHeight  = 144.0
	frameChildOffsetX     = 24.0
	frameChildOffsetY     = 60.0
	frameMinExpandedW     = 360.0
	frameMinExpandedH     = 260.0
	frameExpandedPaddingW = 48.0
	frameExpandedPaddingH = 60.0
)

func isFrameLikeNode(node map[string]any) bool {
	nodeType, _ := node["type"].(string)
	return nodeType == "frame" || nodeType == "reusable-workflow"
}

func uniqueConflictID(baseID string, usedIDs map[string]struct{}) string {
	candidate := baseID
	for suffix := 2; ; suffix++ {
		if _, exists := usedIDs[candidate]; !exists {
			return candidate
		}
		candidate = fmt.Sprintf("%s_%d", baseID, suffix)
	}
}

func readNodePosition(node map[string]any) (float64, float64) {
	if pos, ok := node["position"].(map[string]any); ok && pos != nil {
		return asFloat64(pos["x"]), asFloat64(pos["y"])
	}
	if _, hasX := node["x"]; hasX {
		return asFloat64(node["x"]), asFloat64(node["y"])
	}
	return 0, 0
}

func readNodeDimensions(node map[string]any) (float64, float64) {
	w := asFloat64(node["width"])
	h := asFloat64(node["height"])
	if w <= 0 {
		w = 320
	}
	if h <= 0 {
		h = 200
	}
	return w, h
}

func stripConflictNodeGroupingFields(node map[string]any) {
	delete(node, "parentId")
	delete(node, "isBatchRoot")
	delete(node, "batchChildIds")
	delete(node, "batchRootId")
	if meta, ok := node["metadata"].(map[string]any); ok && meta != nil {
		delete(meta, "isBatchRoot")
		delete(meta, "batchChildIds")
		delete(meta, "batchRootId")
	}
}

func isConflictWrapperFrame(node map[string]any) bool {
	if node == nil {
		return false
	}
	nodeType, _ := node["type"].(string)
	if nodeType != "frame" {
		return false
	}
	id, _ := node["id"].(string)
	if !strings.Contains(id, "__conflict_frame_") {
		return false
	}
	meta, _ := node["metadata"].(map[string]any)
	if meta == nil {
		return false
	}
	isConflict, _ := meta["conflictCopy"].(bool)
	return isConflict
}

// pruneEmptyConflictWrapperFrames drops auto-generated conflict wrapper Frames
// whose child conflict copy was removed by a 3-way merge (for example, pulling
// a restored revision after the user expanded the old conflict Frame locally).
// Legitimate user-created empty Frames are never touched.
func pruneEmptyConflictWrapperFrames(nodes []any, usedNodeIDs map[string]struct{}) ([]any, map[string]struct{}) {
	if len(nodes) == 0 {
		return nodes, usedNodeIDs
	}
	referencedParents := make(map[string]struct{}, len(nodes))
	for _, raw := range nodes {
		m, ok := raw.(map[string]any)
		if !ok || m == nil {
			continue
		}
		if parentID, _ := m["parentId"].(string); strings.TrimSpace(parentID) != "" {
			referencedParents[strings.TrimSpace(parentID)] = struct{}{}
		}
	}
	filtered := make([]any, 0, len(nodes))
	for _, raw := range nodes {
		m, ok := raw.(map[string]any)
		if ok && isConflictWrapperFrame(m) {
			id, _ := m["id"].(string)
			if _, hasChild := referencedParents[id]; !hasChild {
				delete(usedNodeIDs, id)
				continue
			}
		}
		filtered = append(filtered, raw)
	}
	return filtered, usedNodeIDs
}

// buildCollapsedConflictNodes produces native BeefTV collapsed conflict copies:
//   - For frame / reusable-workflow nodes: collapses the cloned node directly via
//     metadata.frame.collapsed=true (240x144).
//   - For all other nodes: wraps the cloned node inside a native collapsed
//     Frame container (type="frame", 240x144, metadata.frame.collapsed=true)
//     and sets child.parentId to that Frame so Canvas hides the child natively
//     until the user expands the Frame.
//
// Placement anchors strictly below the primary (remote) node's bounding box
// with a vertical gap so the Frame (which renders behind regular nodes) is
// never hidden underneath the primary node.
func buildCollapsedConflictNodes(origID string, remoteNode, localNode map[string]any, actorLabel string, usedIDs map[string]struct{}) ([]map[string]any, ConflictNodeInfo) {
	copyNode, _ := cloneJSONValue(localNode).(map[string]any)
	if copyNode == nil {
		copyNode = map[string]any{}
	}
	shortHash := shortDigest(origID + "|" + canonicalDigest(localNode))
	origTitle := extractNodeTitle(copyNode, origID)
	conflictTitle := fmt.Sprintf("%s（冲突副本 · %s）", origTitle, actorLabel)
	anchorNode := remoteNode
	if anchorNode == nil {
		anchorNode = copyNode
	}
	anchorX, anchorY := readNodePosition(anchorNode)
	_, anchorH := readNodeDimensions(anchorNode)
	origW, origH := readNodeDimensions(copyNode)
	frameX := anchorX
	frameY := anchorY + anchorH + conflictCopyOffsetPx

	stripConflictNodeGroupingFields(copyNode)

	if isFrameLikeNode(copyNode) {
		conflictID := uniqueConflictID(fmt.Sprintf("%s__conflict_%s", origID, shortHash), usedIDs)
		copyNode["id"] = conflictID
		applyConflictNodeTitle(copyNode, conflictTitle)
		copyNode["position"] = map[string]any{"x": frameX, "y": frameY}
		copyNode["width"] = frameCollapsedWidth
		copyNode["height"] = frameCollapsedHeight

		meta, _ := copyNode["metadata"].(map[string]any)
		if meta == nil {
			meta = map[string]any{}
			copyNode["metadata"] = meta
		}
		meta["conflictCopy"] = true
		meta["conflictSourceNodeId"] = origID
		meta["conflictAuthor"] = actorLabel

		frameMeta, _ := meta["frame"].(map[string]any)
		if frameMeta == nil {
			frameMeta = map[string]any{}
		}
		expandedW := asFloat64(frameMeta["expandedWidth"])
		if expandedW <= 0 {
			expandedW = origW
		}
		expandedH := asFloat64(frameMeta["expandedHeight"])
		if expandedH <= 0 {
			expandedH = origH
		}
		frameMeta["collapsed"] = true
		frameMeta["expandedWidth"] = math.Max(expandedW, frameMinExpandedW)
		frameMeta["expandedHeight"] = math.Max(expandedH, frameMinExpandedH)
		meta["frame"] = frameMeta

		return []map[string]any{copyNode}, ConflictNodeInfo{
			OriginalNodeID: origID,
			ConflictNodeID: conflictID,
			OriginalTitle:  origTitle,
			ConflictTitle:  conflictTitle,
			Author:         actorLabel,
		}
	}

	frameID := uniqueConflictID(fmt.Sprintf("%s__conflict_frame_%s", origID, shortHash), usedIDs)
	reserved := maps.Clone(usedIDs)
	reserved[frameID] = struct{}{}
	conflictID := uniqueConflictID(fmt.Sprintf("%s__conflict_%s", origID, shortHash), reserved)

	expandedW := math.Max(origW+frameExpandedPaddingW, frameMinExpandedW)
	expandedH := math.Max(origH+frameExpandedPaddingH, frameMinExpandedH)

	frameNode := map[string]any{
		"id":       frameID,
		"type":     "frame",
		"title":    conflictTitle,
		"position": map[string]any{"x": frameX, "y": frameY},
		"width":    frameCollapsedWidth,
		"height":   frameCollapsedHeight,
		"metadata": map[string]any{
			"conflictCopy":         true,
			"conflictSourceNodeId": origID,
			"conflictAuthor":       actorLabel,
			"frame": map[string]any{
				"collapsed":      true,
				"expandedWidth":  expandedW,
				"expandedHeight": expandedH,
			},
		},
	}

	copyNode["id"] = conflictID
	copyNode["parentId"] = frameID
	applyConflictNodeTitle(copyNode, conflictTitle)
	copyNode["position"] = map[string]any{"x": frameX + frameChildOffsetX, "y": frameY + frameChildOffsetY}

	meta, _ := copyNode["metadata"].(map[string]any)
	if meta == nil {
		meta = map[string]any{}
		copyNode["metadata"] = meta
	}
	meta["conflictCopy"] = true
	meta["conflictSourceNodeId"] = origID
	meta["conflictAuthor"] = actorLabel

	return []map[string]any{frameNode, copyNode}, ConflictNodeInfo{
		OriginalNodeID:  origID,
		ConflictNodeID:  conflictID,
		ConflictFrameID: frameID,
		OriginalTitle:   origTitle,
		ConflictTitle:   conflictTitle,
		Author:          actorLabel,
	}
}

func extractNodeTitle(node map[string]any, fallback string) string {
	for _, key := range []string{"title", "label", "name"} {
		if s, ok := node[key].(string); ok && strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	if dataMap, ok := node["data"].(map[string]any); ok && dataMap != nil {
		for _, key := range []string{"title", "label", "name"} {
			if s, ok := dataMap[key].(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
	}
	return fallback
}

func applyConflictNodeTitle(node map[string]any, title string) {
	node["title"] = title
	if _, hasLabel := node["label"].(string); hasLabel {
		node["label"] = title
	}
	if dataMap, ok := node["data"].(map[string]any); ok && dataMap != nil {
		if _, hasTitle := dataMap["title"].(string); hasTitle {
			dataMap["title"] = title
		}
		if _, hasLabel := dataMap["label"].(string); hasLabel {
			dataMap["label"] = title
		}
	}
}
