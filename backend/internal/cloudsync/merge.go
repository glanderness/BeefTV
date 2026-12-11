package cloudsync

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"sort"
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

// MergeResult captures the outcome of a node-level 3-way canvas payload merge.
type MergeResult struct {
	PayloadJSON   string
	Title         string
	ConflictCount int
	ConflictNodes []ConflictNodeInfo
}

// MergeCanvasPayloads performs a 3-way node- and connection-level merge of
// base (last synced), remote (latest cloud), and local (unsynced edits).
//
// Disjoint edits merge cleanly. When the exact same node is modified
// concurrently on both local and remote, remote stays primary (original ID)
// while the local version is preserved inside a native collapsed BeefTV Frame
// (or directly collapsed when the conflicting node is itself a frame/workflow).
func MergeCanvasPayloads(baseJSON, remoteJSON, localJSON, actorLabel string) (MergeResult, error) {
	baseDoc, err := decodeCanvasMap(baseJSON, true)
	if err != nil {
		return MergeResult{}, fmt.Errorf("解析基线画布 JSON 失败: %w", err)
	}
	remoteDoc, err := decodeCanvasMap(remoteJSON, false)
	if err != nil {
		return MergeResult{}, fmt.Errorf("解析云端画布 JSON 失败: %w", err)
	}
	localDoc, err := decodeCanvasMap(localJSON, false)
	if err != nil {
		return MergeResult{}, fmt.Errorf("解析本地画布 JSON 失败: %w", err)
	}

	label := strings.TrimSpace(actorLabel)
	if label == "" {
		label = "本地"
	}

	hasBase := len(baseDoc) > 0
	baseNodes := indexObjectsByID(extractSlice(baseDoc, "nodes"), nodeKey)
	remoteNodes := indexObjectsByID(extractSlice(remoteDoc, "nodes"), nodeKey)
	localNodes := indexObjectsByID(extractSlice(localDoc, "nodes"), nodeKey)

	mergedNodes := make([]any, 0, len(remoteNodes.order)+len(localNodes.order))
	usedNodeIDs := make(map[string]struct{}, len(remoteNodes.order)+len(localNodes.order))
	var conflicts []ConflictNodeInfo

	allNodeIDs := orderedUnion(remoteNodes.order, localNodes.order)

	for _, id := range allNodeIDs {
		bNode, inBase := baseNodes.items[id]
		rNode, inRemote := remoteNodes.items[id]
		lNode, inLocal := localNodes.items[id]

		switch {
		case inRemote && inLocal:
			rDigest := canonicalDigest(rNode)
			lDigest := canonicalDigest(lNode)
			if rDigest == lDigest {
				mergedNodes = append(mergedNodes, cloneJSONValue(rNode))
				usedNodeIDs[id] = struct{}{}
				continue
			}
			if hasBase && inBase {
				bDigest := canonicalDigest(bNode)
				if rDigest == bDigest && lDigest != bDigest {
					mergedNodes = append(mergedNodes, cloneJSONValue(lNode))
					usedNodeIDs[id] = struct{}{}
					continue
				}
				if lDigest == bDigest && rDigest != bDigest {
					mergedNodes = append(mergedNodes, cloneJSONValue(rNode))
					usedNodeIDs[id] = struct{}{}
					continue
				}
			}
			// Concurrent edits to the same node: keep remote primary + native collapsed conflict copy.
			mergedNodes = append(mergedNodes, cloneJSONValue(rNode))
			usedNodeIDs[id] = struct{}{}

			conflictNodes, info := buildCollapsedConflictNodes(id, lNode, label, usedNodeIDs)
			for _, cn := range conflictNodes {
				if cid, _ := cn["id"].(string); cid != "" {
					usedNodeIDs[cid] = struct{}{}
				}
				mergedNodes = append(mergedNodes, cn)
			}
			conflicts = append(conflicts, info)

		case inLocal && !inRemote:
			if hasBase && inBase {
				if canonicalDigest(lNode) != canonicalDigest(bNode) {
					mergedNodes = append(mergedNodes, cloneJSONValue(lNode))
					usedNodeIDs[id] = struct{}{}
				}
			} else {
				mergedNodes = append(mergedNodes, cloneJSONValue(lNode))
				usedNodeIDs[id] = struct{}{}
			}

		case inRemote && !inLocal:
			if hasBase && inBase {
				if canonicalDigest(rNode) != canonicalDigest(bNode) {
					mergedNodes = append(mergedNodes, cloneJSONValue(rNode))
					usedNodeIDs[id] = struct{}{}
				}
			} else {
				mergedNodes = append(mergedNodes, cloneJSONValue(rNode))
				usedNodeIDs[id] = struct{}{}
			}
		}
	}

	baseConns := indexObjectsByID(extractSlice(baseDoc, "connections"), connectionKey)
	remoteConns := indexObjectsByID(extractSlice(remoteDoc, "connections"), connectionKey)
	localConns := indexObjectsByID(extractSlice(localDoc, "connections"), connectionKey)
	mergedConns := make([]any, 0, len(remoteConns.order)+len(localConns.order))
	for _, key := range orderedUnion(remoteConns.order, localConns.order) {
		bConn, inBase := baseConns.items[key]
		rConn, inRemote := remoteConns.items[key]
		lConn, inLocal := localConns.items[key]

		var chosen map[string]any
		switch {
		case inRemote && inLocal:
			if hasBase && inBase && canonicalDigest(rConn) == canonicalDigest(bConn) && canonicalDigest(lConn) != canonicalDigest(bConn) {
				chosen = lConn
			} else {
				chosen = rConn
			}
		case inLocal && !inRemote:
			if !hasBase || !inBase || canonicalDigest(lConn) != canonicalDigest(bConn) {
				chosen = lConn
			}
		case inRemote && !inLocal:
			if !hasBase || !inBase || canonicalDigest(rConn) != canonicalDigest(bConn) {
				chosen = rConn
			}
		}
		if chosen != nil && connectionEndpointsValid(chosen, usedNodeIDs) {
			mergedConns = append(mergedConns, cloneJSONValue(chosen))
		}
	}

	mergedDoc := make(map[string]any, len(remoteDoc)+len(localDoc))
	for k, v := range remoteDoc {
		mergedDoc[k] = cloneJSONValue(v)
	}
	for k, lVal := range localDoc {
		if k == "nodes" || k == "connections" {
			continue
		}
		if k == "viewport" {
			mergedDoc[k] = cloneJSONValue(lVal)
			continue
		}
		rVal, inRemote := remoteDoc[k]
		if !inRemote {
			if !hasBase || !mapHasKey(baseDoc, k) {
				mergedDoc[k] = cloneJSONValue(lVal)
			}
			continue
		}
		if hasBase {
			if bVal, inBase := baseDoc[k]; inBase {
				if canonicalDigest(rVal) == canonicalDigest(bVal) && canonicalDigest(lVal) != canonicalDigest(bVal) {
					mergedDoc[k] = cloneJSONValue(lVal)
				}
			}
		}
	}
	reconcileMergedFolderMeta(mergedDoc, remoteDoc, localDoc)
	mergedDoc["nodes"] = mergedNodes
	mergedDoc["connections"] = mergedConns

	encoded, err := json.Marshal(mergedDoc)
	if err != nil {
		return MergeResult{}, fmt.Errorf("编码合并后画布 JSON 失败: %w", err)
	}
	title, _ := mergedDoc["title"].(string)
	return MergeResult{
		PayloadJSON:   string(encoded),
		Title:         strings.TrimSpace(title),
		ConflictCount: len(conflicts),
		ConflictNodes: conflicts,
	}, nil
}

func reconcileMergedFolderMeta(mergedDoc, remoteDoc, localDoc map[string]any) {
	rawFolderID, _ := mergedDoc["folderId"].(string)
	folderID := strings.TrimSpace(rawFolderID)
	if folderID == "" {
		delete(mergedDoc, "libraryFolder")
		return
	}
	if lf, ok := mergedDoc["libraryFolder"].(map[string]any); ok && lf != nil {
		lfID, _ := lf["id"].(string)
		if strings.TrimSpace(lfID) == "" || strings.TrimSpace(lfID) == folderID {
			return
		}
	}
	for _, candidate := range []map[string]any{localDoc, remoteDoc} {
		if lf, ok := candidate["libraryFolder"].(map[string]any); ok && lf != nil {
			lfID, _ := lf["id"].(string)
			if strings.TrimSpace(lfID) == folderID {
				mergedDoc["libraryFolder"] = cloneJSONValue(lf)
				return
			}
		}
	}
	delete(mergedDoc, "libraryFolder")
}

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

// buildCollapsedConflictNodes produces native BeefTV collapsed conflict copies:
//   - For frame / reusable-workflow nodes: collapses the cloned node directly via
//     metadata.frame.collapsed=true (240x144).
//   - For all other nodes: wraps the cloned node inside a native collapsed
//     Frame container (type="frame", 240x144, metadata.frame.collapsed=true)
//     and sets child.parentId to that Frame so Canvas hides the child natively
//     until the user expands the Frame.
func buildCollapsedConflictNodes(origID string, localNode map[string]any, actorLabel string, usedIDs map[string]struct{}) ([]map[string]any, ConflictNodeInfo) {
	copyNode, _ := cloneJSONValue(localNode).(map[string]any)
	if copyNode == nil {
		copyNode = map[string]any{}
	}
	shortHash := shortDigest(origID + "|" + canonicalDigest(localNode))
	origTitle := extractNodeTitle(copyNode, origID)
	conflictTitle := fmt.Sprintf("%s（冲突副本 · %s）", origTitle, actorLabel)
	origX, origY := readNodePosition(copyNode)
	origW, origH := readNodeDimensions(copyNode)
	frameX := origX + conflictCopyOffsetPx
	frameY := origY + conflictCopyOffsetPx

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

func asFloat64(v any) float64 {
	switch n := v.(type) {
	case float64:
		return n
	case int:
		return float64(n)
	case int64:
		return float64(n)
	case json.Number:
		f, _ := n.Float64()
		return f
	default:
		return 0
	}
}

type indexedObjects struct {
	order []string
	items map[string]map[string]any
}

func indexObjectsByID(slice []any, keyFn func(map[string]any, int) string) indexedObjects {
	res := indexedObjects{
		order: make([]string, 0, len(slice)),
		items: make(map[string]map[string]any, len(slice)),
	}
	for idx, raw := range slice {
		obj, ok := raw.(map[string]any)
		if !ok || obj == nil {
			continue
		}
		key := keyFn(obj, idx)
		if _, exists := res.items[key]; !exists {
			res.order = append(res.order, key)
		}
		res.items[key] = obj
	}
	return res
}

func nodeKey(obj map[string]any, idx int) string {
	if id, ok := obj["id"].(string); ok && strings.TrimSpace(id) != "" {
		return strings.TrimSpace(id)
	}
	return fmt.Sprintf("__anon_node_%d", idx)
}

func connectionKey(obj map[string]any, idx int) string {
	if id, ok := obj["id"].(string); ok && strings.TrimSpace(id) != "" {
		return strings.TrimSpace(id)
	}
	from, to := connectionEndpoints(obj)
	if from != "" || to != "" {
		return from + "->" + to
	}
	return fmt.Sprintf("__anon_conn_%d", idx)
}

func connectionEndpoints(obj map[string]any) (string, string) {
	from, _ := obj["fromNodeId"].(string)
	to, _ := obj["toNodeId"].(string)
	if from == "" {
		from, _ = obj["source"].(string)
	}
	if to == "" {
		to, _ = obj["target"].(string)
	}
	return strings.TrimSpace(from), strings.TrimSpace(to)
}

func connectionEndpointsValid(obj map[string]any, nodeIDs map[string]struct{}) bool {
	from, to := connectionEndpoints(obj)
	if from != "" {
		if _, ok := nodeIDs[from]; !ok {
			return false
		}
	}
	if to != "" {
		if _, ok := nodeIDs[to]; !ok {
			return false
		}
	}
	return true
}

func orderedUnion(primary, secondary []string) []string {
	seen := make(map[string]struct{}, len(primary)+len(secondary))
	out := make([]string, 0, len(primary)+len(secondary))
	for _, id := range primary {
		if _, ok := seen[id]; !ok {
			seen[id] = struct{}{}
			out = append(out, id)
		}
	}
	for _, id := range secondary {
		if _, ok := seen[id]; !ok {
			seen[id] = struct{}{}
			out = append(out, id)
		}
	}
	return out
}

func extractSlice(doc map[string]any, key string) []any {
	if doc == nil {
		return nil
	}
	raw, ok := doc[key].([]any)
	if !ok {
		return nil
	}
	return raw
}

func decodeCanvasMap(raw string, allowEmpty bool) (map[string]any, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		if allowEmpty {
			return map[string]any{}, nil
		}
		return map[string]any{}, nil
	}
	var doc map[string]any
	dec := json.NewDecoder(strings.NewReader(trimmed))
	dec.UseNumber()
	if err := dec.Decode(&doc); err != nil {
		return nil, err
	}
	if doc == nil {
		return map[string]any{}, nil
	}
	return doc, nil
}

func cloneJSONValue(v any) any {
	switch item := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(item))
		for k, child := range item {
			out[k] = cloneJSONValue(child)
		}
		return out
	case []any:
		out := make([]any, len(item))
		for i, child := range item {
			out[i] = cloneJSONValue(child)
		}
		return out
	default:
		return v
	}
}

func mapHasKey(m map[string]any, key string) bool {
	if m == nil {
		return false
	}
	_, ok := m[key]
	return ok
}

// normalizeForDigest strips volatile timestamp keys (createdAt/updatedAt) and
// canonicalizes numeric JSON values (e.g. json.Number("100") == float64(100.0))
// so functionally identical nodes/documents always produce identical digests.
func normalizeForDigest(v any) any {
	switch item := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(item))
		for k, child := range item {
			if k == "createdAt" || k == "updatedAt" {
				continue
			}
			out[k] = normalizeForDigest(child)
		}
		return out
	case []any:
		out := make([]any, len(item))
		for i, child := range item {
			out[i] = normalizeForDigest(child)
		}
		return out
	case json.Number:
		if f, err := item.Float64(); err == nil {
			if math.Trunc(f) == f && f >= -1<<53 && f <= 1<<53 {
				return int64(f)
			}
			return f
		}
		return item.String()
	case float64:
		if math.Trunc(item) == item && item >= -1<<53 && item <= 1<<53 {
			return int64(item)
		}
		return item
	default:
		return v
	}
}

func canonicalDigest(v any) string {
	encoded, err := json.Marshal(normalizeForDigest(v))
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}

func shortDigest(input string) string {
	sum := sha256.Sum256([]byte(input))
	return hex.EncodeToString(sum[:])[:8]
}

// ComputeContentHash computes a deterministic SHA-256 content hash for a canvas
// ignoring volatile per-device keys (revision, timestamps, viewport).
func ComputeContentHash(title, payloadJSON string, drawings []SyncDrawingRef) string {
	doc, err := decodeCanvasMap(payloadJSON, true)
	if err != nil {
		sum := sha256.Sum256([]byte(title + "\n" + payloadJSON))
		return hex.EncodeToString(sum[:])
	}
	normalized := maps.Clone(doc)
	for _, volatile := range []string{"revision", "updatedAt", "createdAt", "archivedAt", "viewport", "remoteContentHash"} {
		delete(normalized, volatile)
	}
	if strings.TrimSpace(title) != "" {
		normalized["title"] = strings.TrimSpace(title)
	}
	sortedDrawings := make([]SyncDrawingRef, len(drawings))
	copy(sortedDrawings, drawings)
	sort.Slice(sortedDrawings, func(i, j int) bool {
		return sortedDrawings[i].DrawingID < sortedDrawings[j].DrawingID
	})
	normalizedDrawings := make([]any, 0, len(sortedDrawings))
	for _, d := range sortedDrawings {
		normalizedDrawings = append(normalizedDrawings, drawingDigestPayload(d))
	}
	envelope := map[string]any{
		"payload":  normalized,
		"drawings": normalizedDrawings,
	}
	return canonicalDigest(envelope)
}

func drawingDigestPayload(d SyncDrawingRef) map[string]any {
	return map[string]any{
		"drawing_id":          d.DrawingID,
		"engine":              d.Engine,
		"snapshot_json":       d.SnapshotJSON,
		"shape_count":         d.ShapeCount,
		"page_count":          d.PageCount,
		"preview_resource_id": d.PreviewResourceID,
		"render_resource_id":  d.RenderResourceID,
		"render_page_id":      d.RenderPageID,
		"render_width":        d.RenderWidth,
		"render_height":       d.RenderHeight,
		"render_mime_type":    d.RenderMimeType,
		"render_background":   d.RenderBackground,
		"render_storage_key":  d.RenderStorageKey,
	}
}

func drawingContentDigest(d SyncDrawingRef) string {
	return canonicalDigest(drawingDigestPayload(d))
}

// MergeDrawings performs a true 3-way merge of canvas drawings by drawing_id,
// propagating deletions cleanly when one side deleted an unmodified drawing.
func MergeDrawings(base, remote, local []SyncDrawingRef) []SyncDrawingRef {
	hasBase := base != nil
	baseByID := indexDrawings(base)
	remoteByID := indexDrawings(remote)
	localByID := indexDrawings(local)

	order := orderedUnion(drawingOrder(remote), drawingOrder(local))
	out := make([]SyncDrawingRef, 0, len(order))
	for _, id := range order {
		bDraw, inBase := baseByID[id]
		rDraw, inRemote := remoteByID[id]
		lDraw, inLocal := localByID[id]

		switch {
		case inRemote && inLocal:
			rDig := drawingContentDigest(rDraw)
			lDig := drawingContentDigest(lDraw)
			if rDig == lDig {
				out = append(out, rDraw)
				continue
			}
			if hasBase && inBase {
				bDig := drawingContentDigest(bDraw)
				if rDig == bDig && lDig != bDig {
					out = append(out, lDraw)
					continue
				}
				if lDig == bDig && rDig != bDig {
					out = append(out, rDraw)
					continue
				}
			}
			// Concurrent edits: remote takes precedence.
			out = append(out, rDraw)

		case inLocal && !inRemote:
			if hasBase && inBase {
				// Remote deleted it: keep only if local modified it.
				if drawingContentDigest(lDraw) != drawingContentDigest(bDraw) {
					out = append(out, lDraw)
				}
			} else {
				out = append(out, lDraw)
			}

		case inRemote && !inLocal:
			if hasBase && inBase {
				// Local deleted it: keep only if remote modified it.
				if drawingContentDigest(rDraw) != drawingContentDigest(bDraw) {
					out = append(out, rDraw)
				}
			} else {
				out = append(out, rDraw)
			}
		}
	}
	return out
}

func indexDrawings(list []SyncDrawingRef) map[string]SyncDrawingRef {
	out := make(map[string]SyncDrawingRef, len(list))
	for _, d := range list {
		if id := strings.TrimSpace(d.DrawingID); id != "" {
			out[id] = d
		}
	}
	return out
}

func drawingOrder(list []SyncDrawingRef) []string {
	out := make([]string, 0, len(list))
	for _, d := range list {
		if id := strings.TrimSpace(d.DrawingID); id != "" {
			out = append(out, id)
		}
	}
	return out
}
