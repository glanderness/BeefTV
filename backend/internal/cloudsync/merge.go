package cloudsync

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"sort"
	"strings"
)

const conflictCopyOffsetPx = 48.0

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
// while the local version is preserved as a collapsed conflict copy node
// offset by (+48, +48) with metadata.conflictCopy=true so no work is lost.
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

	// Deterministic union order: start with remote order, then any local-only additions.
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
					// Changed only locally.
					mergedNodes = append(mergedNodes, cloneJSONValue(lNode))
					usedNodeIDs[id] = struct{}{}
					continue
				}
				if lDigest == bDigest && rDigest != bDigest {
					// Changed only remotely.
					mergedNodes = append(mergedNodes, cloneJSONValue(rNode))
					usedNodeIDs[id] = struct{}{}
					continue
				}
			}
			// Concurrent edits to the same node: keep remote primary + collapsed local conflict copy.
			mergedNodes = append(mergedNodes, cloneJSONValue(rNode))
			usedNodeIDs[id] = struct{}{}

			conflictCopy, info := buildCollapsedConflictCopy(id, lNode, label, usedNodeIDs)
			usedNodeIDs[info.ConflictNodeID] = struct{}{}
			mergedNodes = append(mergedNodes, conflictCopy)
			conflicts = append(conflicts, info)

		case inLocal && !inRemote:
			if hasBase && inBase {
				// Remote deleted it. Keep only if local actually modified it; otherwise honor deletion.
				if canonicalDigest(lNode) != canonicalDigest(bNode) {
					mergedNodes = append(mergedNodes, cloneJSONValue(lNode))
					usedNodeIDs[id] = struct{}{}
				}
			} else {
				// Added locally.
				mergedNodes = append(mergedNodes, cloneJSONValue(lNode))
				usedNodeIDs[id] = struct{}{}
			}

		case inRemote && !inLocal:
			if hasBase && inBase {
				// Local deleted it. Keep only if remote modified it; otherwise honor deletion.
				if canonicalDigest(rNode) != canonicalDigest(bNode) {
					mergedNodes = append(mergedNodes, cloneJSONValue(rNode))
					usedNodeIDs[id] = struct{}{}
				}
			} else {
				// Added remotely.
				mergedNodes = append(mergedNodes, cloneJSONValue(rNode))
				usedNodeIDs[id] = struct{}{}
			}
		}
	}

	// Merge connections cleanly using 3-way set merge, pruning dangling edges.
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

	// Merge top-level canvas metadata keys: remote base + local-only modifications.
	mergedDoc := make(map[string]any, len(remoteDoc)+len(localDoc))
	for k, v := range remoteDoc {
		mergedDoc[k] = cloneJSONValue(v)
	}
	for k, lVal := range localDoc {
		if k == "nodes" || k == "connections" {
			continue
		}
		if k == "viewport" {
			// Keep local viewport as device preference.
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

func buildCollapsedConflictCopy(origID string, localNode map[string]any, actorLabel string, usedIDs map[string]struct{}) (map[string]any, ConflictNodeInfo) {
	copyNode, _ := cloneJSONValue(localNode).(map[string]any)
	if copyNode == nil {
		copyNode = map[string]any{}
	}

	shortHash := shortDigest(origID + "|" + canonicalDigest(localNode))
	conflictID := fmt.Sprintf("%s__conflict_%s", origID, shortHash)
	for suffix := 2; ; suffix++ {
		if _, exists := usedIDs[conflictID]; !exists {
			break
		}
		conflictID = fmt.Sprintf("%s__conflict_%s_%d", origID, shortHash, suffix)
	}
	copyNode["id"] = conflictID

	origTitle := extractNodeTitle(copyNode, origID)
	conflictTitle := fmt.Sprintf("%s（冲突副本 · %s）", origTitle, actorLabel)
	applyConflictNodeTitle(copyNode, conflictTitle)

	// Mark collapsed on canonical node fields so both current and future renderers collapse it.
	copyNode["collapsed"] = true
	if dataMap, ok := copyNode["data"].(map[string]any); ok && dataMap != nil {
		dataMap["collapsed"] = true
	}

	meta, ok := copyNode["metadata"].(map[string]any)
	if !ok || meta == nil {
		meta = map[string]any{}
		copyNode["metadata"] = meta
	}
	meta["conflictCopy"] = true
	meta["conflictSourceNodeId"] = origID
	meta["conflictAuthor"] = actorLabel
	meta["collapsed"] = true
	if frame, ok := meta["frame"].(map[string]any); ok && frame != nil {
		frame["collapsed"] = true
	}

	offsetNodePosition(copyNode, conflictCopyOffsetPx, conflictCopyOffsetPx)

	return copyNode, ConflictNodeInfo{
		OriginalNodeID: origID,
		ConflictNodeID: conflictID,
		OriginalTitle:  origTitle,
		ConflictTitle:  conflictTitle,
		Author:         actorLabel,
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

func offsetNodePosition(node map[string]any, dx, dy float64) {
	if pos, ok := node["position"].(map[string]any); ok && pos != nil {
		pos["x"] = asFloat64(pos["x"]) + dx
		pos["y"] = asFloat64(pos["y"]) + dy
		return
	}
	if _, hasX := node["x"]; hasX {
		node["x"] = asFloat64(node["x"]) + dx
		node["y"] = asFloat64(node["y"]) + dy
		return
	}
	node["position"] = map[string]any{"x": dx, "y": dy}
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

func canonicalDigest(v any) string {
	encoded, err := json.Marshal(v)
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
	envelope := map[string]any{
		"payload":  normalized,
		"drawings": sortedDrawings,
	}
	return canonicalDigest(envelope)
}

// MergeDrawings merges remote and local canvas drawings by drawing_id.
func MergeDrawings(remote, local []SyncDrawingRef) []SyncDrawingRef {
	byID := make(map[string]SyncDrawingRef, len(remote)+len(local))
	order := make([]string, 0, len(remote)+len(local))
	for _, d := range remote {
		if d.DrawingID == "" {
			continue
		}
		byID[d.DrawingID] = d
		order = append(order, d.DrawingID)
	}
	for _, d := range local {
		if d.DrawingID == "" {
			continue
		}
		existing, ok := byID[d.DrawingID]
		if !ok {
			byID[d.DrawingID] = d
			order = append(order, d.DrawingID)
			continue
		}
		if d.Revision > existing.Revision {
			byID[d.DrawingID] = d
		}
	}
	out := make([]SyncDrawingRef, 0, len(order))
	for _, id := range order {
		out = append(out, byID[id])
	}
	return out
}
