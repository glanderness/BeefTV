package canvas

import (
	"fmt"
	"strconv"
	"strings"
)

const (
	derivedAudioCardWidth  = 320.0
	derivedAudioCardHeight = 120.0
)

// VariableOutputOptions carries per-output enrichment applied atomically when
// expanding a single-root multi-output task (image layers, audio stems,
// video_translation companion audio + subtitles, etc.) onto the canvas.
type VariableOutputOptions struct {
	Layers                    map[int]map[string]any
	Titles                    map[int]string
	ExtraMetadata             map[int]map[string]any
	ReuseExisting             map[int]bool
	ExpectedClientOperationID string
	SourceNodeID              string
	SubtitleEntries           []map[string]any
	SubtitleUpdatedAt         string
}

// PrepareSeedreamOutputs expands a variable image response once, in the same
// owned canvas document as its original node. Persisted IDs also act as
// tombstones: deleting a generated sibling must not make the recovery worker
// recreate it.
func (s *Service) PrepareSeedreamOutputs(userID, canvasID, rootID, taskID string, outputs []TaskOutputBind, layers map[int]map[string]any) (TaskOutputBindResult, bool, error) {
	return s.PrepareVariableOutputs(userID, canvasID, rootID, taskID, outputs, VariableOutputOptions{Layers: layers})
}

// PrepareVariableOutputs expands a single-root multi-output task (images,
// audio stems, multi-output music, or video_translation companion audio and
// subtitles) once inside the same owned canvas document as its root node.
func (s *Service) PrepareVariableOutputs(userID, canvasID, rootID, taskID string, outputs []TaskOutputBind, opts VariableOutputOptions) (TaskOutputBindResult, bool, error) {
	for attempt := 0; attempt < bindRevisionAttempts; attempt++ {
		doc, err := s.loadCanvasDoc(userID, canvasID)
		if err != nil {
			return TaskOutputBindResult{}, false, err
		}
		if !prepareVariableOutputs(doc, rootID, taskID, outputs, opts) {
			return TaskOutputBindResult{}, false, nil
		}
		s.reconcileBoundCanvasDocMediaAssets(userID, doc, "")
		expected := canvasRevisionValue(doc)
		if expected <= 0 {
			expected = 1
		}
		summary, err := s.saveCanvasDocWithRevision(userID, canvasID, doc, expected)
		if err == nil {
			var root map[string]any
			if found := findCanvasNode(doc, rootID); found != nil {
				root = cloneNode(found)
			}
			return TaskOutputBindResult{Revision: summary.Revision, Node: root}, true, nil
		}
		if !isCanvasRevisionConflict(err) {
			return TaskOutputBindResult{}, false, err
		}
	}
	return TaskOutputBindResult{}, false, canvasRevisionConflict()
}

func prepareSeedreamOutputs(doc map[string]any, rootID, taskID string, outputs []TaskOutputBind, layers map[int]map[string]any) bool {
	return prepareVariableOutputs(doc, rootID, taskID, outputs, VariableOutputOptions{Layers: layers})
}

func prepareVariableOutputs(doc map[string]any, rootID, taskID string, outputs []TaskOutputBind, opts VariableOutputOptions) bool {
	if len(outputs) == 0 {
		return false
	}
	hasSingleRootEnrichment := len(opts.SubtitleEntries) > 0 || strings.TrimSpace(opts.Titles[0]) != "" || len(opts.ExtraMetadata[0]) > 0
	if len(outputs) < 2 && !hasSingleRootEnrichment {
		return false
	}
	root := findCanvasNode(doc, rootID)
	if root == nil || nodeString(nodeMetadata(root), "taskId") != taskID {
		return false
	}
	meta := nodeMetadata(root)
	declared := map[string]bool{}
	if ids, ok := meta["generationOutputNodeIds"].([]any); ok {
		for _, id := range ids {
			if text, ok := id.(string); ok {
				declared[text] = true
			}
		}
	}
	nodes := canvasDocNodes(doc)
	changed := false
	var layerNodes []map[string]any
	var layerSource map[string]any
	layerMode := nodeString(meta, "seedreamMode") == "layers"
	if layerMode {
		layerSource = seedreamLayerSource(doc, rootID)
	}
	var anchorNode map[string]any
	resolvedSourceID := strings.TrimSpace(opts.SourceNodeID)
	if resolvedSourceID != "" && resolvedSourceID != rootID {
		anchorNode = findCanvasNode(doc, resolvedSourceID)
	}
	if anchorNode == nil {
		if inferred := mediaOutputSource(doc, rootID); inferred != nil {
			anchorNode = inferred
			resolvedSourceID = nodeString(inferred, "id")
		}
	}
	// Preserve an immutable source for sibling settings while restoring output 0.
	template := cloneNode(root)
	x, y := seedreamNodePosition(root)
	width := seedreamNumber(root, "width", 340)
	height := seedreamNumber(root, "height", 240)
	for _, output := range outputs {
		if output.NodeID == "" || output.TaskID != taskID || output.OutputIndex < 0 || output.OutputIndex > 99 {
			continue
		}
		if output.OutputIndex > 0 && declared[output.NodeID] {
			continue
		}
		if output.OutputIndex == 0 && declared[output.NodeID] && !hasSingleRootEnrichment {
			continue
		}
		if output.OutputIndex == 0 && declared[output.NodeID] && hasSingleRootEnrichment {
			// Already expanded once: only fill missing/empty metadata, title, or
			// subtitles so later user edits on the root node are never overwritten.
			nm := nodeMetadata(root)
			updatedRoot := false
			if len(opts.SubtitleEntries) > 0 && !hasSubtitleEntries(nm["subtitleEntries"]) {
				nm["subtitleEntries"] = opts.SubtitleEntries
				if opts.SubtitleUpdatedAt != "" {
					nm["subtitleUpdatedAt"] = opts.SubtitleUpdatedAt
				}
				updatedRoot = true
			}
			if extra := opts.ExtraMetadata[0]; len(extra) > 0 {
				for k, v := range extra {
					if v == nil {
						continue
					}
					if k == "durationMs" && seedreamNumber(nm, "durationMs", 0) > 0 {
						continue
					}
					if existing, exists := nm[k]; !exists || isEmptyMetadataValue(existing) {
						nm[k] = v
						updatedRoot = true
					}
				}
			}
			if title := strings.TrimSpace(opts.Titles[0]); title != "" && output.MediaType == "audio" && isDefaultStemRootTitle(nodeString(root, "title")) {
				if nodeString(root, "title") != title {
					root["title"] = title
					updatedRoot = true
				}
			}
			if updatedRoot {
				root["metadata"] = nm
				changed = true
			}
			continue
		}
		node := findCanvasNode(doc, output.NodeID)
		createdSibling := false
		reusedSibling := false
		if output.OutputIndex == 0 {
			node = root
		} else if node != nil {
			if !opts.ReuseExisting[output.OutputIndex] || output.NodeID == resolvedSourceID {
				continue
			}
			if output.MediaType != "" && nodeString(node, "type") != output.MediaType {
				continue
			}
			existingMeta := nodeMetadata(node)
			existingOp := nodeString(existingMeta, "taskClientOperationId")
			existingTask := nodeString(existingMeta, "taskId")
			if opts.ExpectedClientOperationID != "" && existingOp != "" && existingOp != opts.ExpectedClientOperationID {
				continue
			}
			if existingTask != "" && existingTask != taskID && (opts.ExpectedClientOperationID == "" || existingOp != opts.ExpectedClientOperationID) {
				continue
			}
			reusedSibling = true
		} else if output.MediaType == "audio" {
			ax, ay := x, y
			aw := width
			if anchorNode != nil {
				ax, ay = seedreamNodePosition(anchorNode)
				aw = seedreamNumber(anchorNode, "width", 340)
			}
			px, py := ax+aw+96, ay+float64(output.OutputIndex-1)*(derivedAudioCardHeight+28)
			for tries := 0; tries < 1000 && seedreamPositionOccupied(nodes, px, py, derivedAudioCardWidth, derivedAudioCardHeight); tries++ {
				py += derivedAudioCardHeight + 28
			}
			title := strings.TrimSpace(opts.Titles[output.OutputIndex])
			if title == "" {
				title = fmt.Sprintf("音轨 %d", output.OutputIndex+1)
			}
			childMeta := map[string]any{
				"nodeRole":     "result",
				"resultOrigin": "generated",
			}
			node = map[string]any{
				"id":       output.NodeID,
				"type":     "audio",
				"title":    title,
				"position": map[string]any{"x": px, "y": py},
				"width":    derivedAudioCardWidth,
				"height":   derivedAudioCardHeight,
				"metadata": childMeta,
			}
			nodes = append(nodes, node)
			doc["nodes"] = nodes
			createdSibling = true
		} else {
			node = cloneNode(template)
			node["id"] = output.NodeID
			if layerSource == nil {
				px, py := x+width+80, y+float64(output.OutputIndex-1)*(height+80)
				for tries := 0; tries < 1000 && seedreamPositionOccupied(nodes, px, py, width, height); tries++ {
					py += height + 80
				}
				node["position"] = map[string]any{"x": px, "y": py}
			}
			node["title"] = fmt.Sprintf("%s · %d", nodeString(template, "title"), output.OutputIndex+1)
			childMeta := nodeMetadata(node)
			for _, key := range []string{"generationEffectKeys", "generationOutputNodeIds", "batchRootId", "batchChildIds", "primaryImageId", "assetId", "content", "storageKey", "previewContent", "imageLayer", "providerAsset", "imageHistory", "imageHistoryRemovedIds", "mimeType", "bytes", "naturalWidth", "naturalHeight"} {
				delete(childMeta, key)
			}
			if layerMode {
				for _, key := range []string{"locked", "manualSize", "freeResize"} {
					delete(childMeta, key)
				}
			}
			childMeta["isBatchRoot"] = false
			node["metadata"] = childMeta
			nodes = append(nodes, node)
			doc["nodes"] = nodes
			createdSibling = true
		}
		nm := nodeMetadata(node)
		nodeChanged := false
		if createdSibling || reusedSibling || !alreadyBound(nm, output) {
			if reusedSibling {
				for _, key := range []string{
					"generationSubmissionState",
					"taskClientOperationId",
					"durationMs",
					"bytes",
					"previewContent",
					"outputParameterWarning",
					"audioFormat",
					"audioSampleRate",
					"seedAudioToolOperation",
					"generatedFromNodeId",
				} {
					delete(nm, key)
				}
			}
			applyGenerationBindMetadata(nm, output)
			nodeChanged = true
		}
		if !hasTaskOutputIndex(nm, output.OutputIndex) {
			nm["taskOutputIndex"] = output.OutputIndex
			nodeChanged = true
		}
		if extra := opts.ExtraMetadata[output.OutputIndex]; len(extra) > 0 {
			for k, v := range extra {
				if v == nil {
					continue
				}
				if k == "durationMs" && output.OutputIndex == 0 {
					if cur := seedreamNumber(nm, "durationMs", 0); cur > 0 {
						continue
					}
				}
				if existing, exists := nm[k]; !exists || !metadataValueEqual(existing, v) {
					nm[k] = v
					nodeChanged = true
				}
			}
		}
		if output.OutputIndex > 0 && output.MediaType == "audio" && resolvedSourceID != "" && resolvedSourceID != output.NodeID {
			if _, hasOp := nm["seedAudioToolOperation"]; hasOp {
				if nodeString(nm, "generatedFromNodeId") == "" {
					nm["generatedFromNodeId"] = resolvedSourceID
					nodeChanged = true
				}
			}
		}
		if output.OutputIndex == 0 && len(opts.SubtitleEntries) > 0 {
			if !hasSubtitleEntries(nm["subtitleEntries"]) {
				nm["subtitleEntries"] = opts.SubtitleEntries
				if opts.SubtitleUpdatedAt != "" {
					nm["subtitleUpdatedAt"] = opts.SubtitleUpdatedAt
				}
				nodeChanged = true
			}
		}
		if layer, ok := opts.Layers[output.OutputIndex]; ok {
			nm["imageLayer"] = layer
			if name, _ := layer["name"].(string); strings.TrimSpace(name) != "" {
				if output.OutputIndex > 0 || isDefaultSeedreamLayerRootTitle(nodeString(node, "title")) {
					node["title"] = strings.TrimSpace(name)
				}
			} else if output.OutputIndex == 0 && isDefaultSeedreamLayerRootTitle(nodeString(node, "title")) {
				if bg, _ := layer["background"].(string); strings.EqualFold(strings.TrimSpace(bg), "opaque") {
					node["title"] = "背景图层"
				}
			}
			nodeChanged = true
		}
		if title := strings.TrimSpace(opts.Titles[output.OutputIndex]); title != "" && output.MediaType == "audio" {
			if output.OutputIndex > 0 && anchorNode != nil && !strings.Contains(title, "·") && strings.HasSuffix(title, "配音轨") {
				if sourceTitle := strings.TrimSpace(nodeString(anchorNode, "title")); sourceTitle != "" {
					title = sourceTitle + " · " + title
				}
			}
			if output.OutputIndex > 0 || isDefaultStemRootTitle(nodeString(node, "title")) {
				if nodeString(node, "title") != title {
					node["title"] = title
					nodeChanged = true
				}
			}
		}
		node["metadata"] = nm
		if layerSource != nil && (output.MediaType == "" || output.MediaType == "image") {
			layerNodes = append(layerNodes, node)
		}
		if output.OutputIndex > 0 && output.MediaType == "audio" && anchorNode != nil && resolvedSourceID != output.NodeID {
			if ensureCanvasConnection(doc, "media-output-"+taskID+"-"+strconv.Itoa(output.OutputIndex), resolvedSourceID, output.NodeID) {
				changed = true
			}
		}
		if !declared[output.NodeID] && len(outputs) >= 2 {
			declared[output.NodeID] = true
			changed = true
		} else if nodeChanged {
			changed = true
		}
	}
	if !changed {
		return false
	}
	if len(layerNodes) > 0 {
		arrangeSeedreamLayerBatch(doc, layerSource, layerNodes)
	}
	if len(outputs) >= 2 || len(declared) > 0 {
		ids := make([]any, 0, len(declared))
		// Output indices, not map iteration, define stable document order.
		for _, output := range outputs {
			if declared[output.NodeID] {
				ids = append(ids, output.NodeID)
			}
		}
		for _, id := range metaIDs(meta["generationOutputNodeIds"]) {
			found := false
			for _, v := range ids {
				if v == id {
					found = true
					break
				}
			}
			if !found {
				ids = append(ids, id)
			}
		}
		rm := nodeMetadata(root)
		rm["generationOutputNodeIds"] = ids
		root["metadata"] = rm
	}
	return true
}

func mediaOutputSource(doc map[string]any, rootID string) map[string]any {
	connections, _ := doc["connections"].([]any)
	var source map[string]any
	for _, raw := range connections {
		edge, _ := raw.(map[string]any)
		from := nodeString(edge, "fromNodeId")
		if from == "" || from == rootID || nodeString(edge, "toNodeId") != rootID {
			continue
		}
		node := findCanvasNode(doc, from)
		typ := canvasNodeType(node)
		if typ != "audio" && typ != "video" {
			continue
		}
		if source != nil && nodeString(source, "id") != from {
			return nil
		}
		source = node
	}
	return source
}

func isDefaultStemRootTitle(title string) bool {
	trimmed := strings.TrimSpace(title)
	if trimmed == "" || trimmed == "音频" || trimmed == "音频节点" {
		return true
	}
	return strings.HasSuffix(trimmed, "· 分轨中") || strings.HasSuffix(trimmed, "· 提取音轨中")
}

func hasTaskOutputIndex(nm map[string]any, want int) bool {
	switch v := nm["taskOutputIndex"].(type) {
	case int:
		return v == want
	case int64:
		return int(v) == want
	case float64:
		return int(v) == want
	default:
		return false
	}
}

func hasSubtitleEntries(raw any) bool {
	switch v := raw.(type) {
	case []any:
		return len(v) > 0
	case []map[string]any:
		return len(v) > 0
	default:
		return false
	}
}

func ensureCanvasConnection(doc map[string]any, id, fromID, toID string) bool {
	if fromID == "" || toID == "" || fromID == toID {
		return false
	}
	conns, _ := doc["connections"].([]any)
	for _, raw := range conns {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if nodeString(m, "fromNodeId") == fromID && nodeString(m, "toNodeId") == toID {
			return false
		}
	}
	doc["connections"] = append(conns, map[string]any{
		"id":         id,
		"fromNodeId": fromID,
		"toNodeId":   toID,
	})
	return true
}

func isDefaultSeedreamLayerRootTitle(title string) bool {
	trimmed := strings.TrimSpace(title)
	return trimmed == "" || trimmed == "图层拆分"
}

func metaIDs(value any) []string {
	var out []string
	if a, ok := value.([]any); ok {
		for _, v := range a {
			if s, ok := v.(string); ok {
				out = append(out, s)
			}
		}
	}
	return out
}
func isEmptyMetadataValue(raw any) bool {
	if raw == nil {
		return true
	}
	if s, ok := raw.(string); ok {
		return strings.TrimSpace(s) == ""
	}
	return false
}

func metadataNumericValue(raw any) (float64, bool) {
	switch v := raw.(type) {
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	case float64:
		return v, true
	default:
		return 0, false
	}
}

func metadataValueEqual(a, b any) bool {
	if na, okA := metadataNumericValue(a); okA {
		if nb, okB := metadataNumericValue(b); okB {
			return na == nb
		}
	}
	return fmt.Sprint(a) == fmt.Sprint(b)
}

func seedreamNumber(n map[string]any, key string, fallback float64) float64 {
	switch v := n[key].(type) {
	case float64:
		return v
	case int:
		return float64(v)
	case int64:
		return float64(v)
	default:
		return fallback
	}
}
func seedreamNodePosition(n map[string]any) (float64, float64) {
	p, _ := n["position"].(map[string]any)
	return seedreamNumber(p, "x", 0), seedreamNumber(p, "y", 0)
}
func seedreamPositionOccupied(nodes []any, x, y, w, h float64) bool {
	for _, raw := range nodes {
		n, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		nx, ny := seedreamNodePosition(n)
		nw := seedreamNumber(n, "width", 340)
		nh := seedreamNumber(n, "height", 240)
		if x < nx+nw+20 && x+w+20 > nx && y < ny+nh+20 && y+h+20 > ny {
			return true
		}
	}
	return false
}
