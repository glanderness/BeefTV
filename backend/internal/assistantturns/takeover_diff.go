package assistantturns

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

// CanvasTakeoverSnapshot holds a lightweight deterministic digest of a canvas
// at the instant the user took over control from the assistant.
type CanvasTakeoverSnapshot struct {
	Revision int64
	Nodes    map[string]takeoverNodeDigest
	Edges    map[string]string
}

type takeoverNodeDigest struct {
	ID            string
	Title         string
	Type          string
	PromptHash    string
	ContentHash   string
	ConfigHash    string
	PositionKey   string
}

// CanvasTakeoverDiff summarizes concrete user edits made between takeover and handback.
type CanvasTakeoverDiff struct {
	Changed        bool     `json:"changed"`
	RevisionBefore int64    `json:"revisionBefore"`
	RevisionAfter  int64    `json:"revisionAfter"`
	AddedNodes     []string `json:"addedNodes,omitempty"`
	RemovedNodes   []string `json:"removedNodes,omitempty"`
	UpdatedNodes   []string `json:"updatedNodes,omitempty"`
	AddedEdges     int      `json:"addedEdges,omitempty"`
	RemovedEdges   int      `json:"removedEdges,omitempty"`
	Summary        string   `json:"summary"`
}

func hashJSONValue(v any) string {
	if v == nil {
		return ""
	}
	raw, err := json.Marshal(v)
	if err != nil || len(raw) == 0 || string(raw) == "null" || string(raw) == "\"\"" || string(raw) == "{}" {
		return ""
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:8])
}

func roundPos(v any) int {
	switch n := v.(type) {
	case float64:
		return int(n/10) * 10
	case int:
		return (n / 10) * 10
	default:
		return 0
	}
}

// CaptureCanvasTakeoverSnapshot extracts a lightweight deterministic snapshot from raw canvas JSON.
func CaptureCanvasTakeoverSnapshot(raw json.RawMessage) CanvasTakeoverSnapshot {
	snap := CanvasTakeoverSnapshot{
		Nodes: map[string]takeoverNodeDigest{},
		Edges: map[string]string{},
	}
	if len(raw) == 0 {
		return snap
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return snap
	}
	snap.Revision = DocumentRevision(doc)

	if nodes, ok := doc["nodes"].([]any); ok {
		for _, item := range nodes {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			id, _ := m["id"].(string)
			id = strings.TrimSpace(id)
			if id == "" {
				continue
			}
			title, _ := m["title"].(string)
			nodeType, _ := m["type"].(string)
			meta, _ := m["metadata"].(map[string]any)
			var promptVal any
			var configSubset map[string]any
			if meta != nil {
				promptVal = meta["prompt"]
				configSubset = map[string]any{}
				for _, key := range []string{"model", "aspectRatio", "duration", "resolution", "generateAudio", "voice", "storageKey", "assetId", "characterAssetId"} {
					if val, exists := meta[key]; exists && val != nil {
						configSubset[key] = val
					}
				}
			}
			posKey := ""
			if pos, ok := m["position"].(map[string]any); ok {
				posKey = fmt.Sprintf("%d,%d", roundPos(pos["x"]), roundPos(pos["y"]))
			}
			snap.Nodes[id] = takeoverNodeDigest{
				ID:          id,
				Title:       strings.TrimSpace(title),
				Type:        strings.TrimSpace(nodeType),
				PromptHash:  hashJSONValue(promptVal),
				ContentHash: hashJSONValue(m["content"]),
				ConfigHash:  hashJSONValue(configSubset),
				PositionKey: posKey,
			}
		}
	}

	if conns, ok := doc["connections"].([]any); ok {
		for _, item := range conns {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			id, _ := m["id"].(string)
			from, _ := m["fromNodeId"].(string)
			to, _ := m["toNodeId"].(string)
			if from == "" || to == "" {
				continue
			}
			key := strings.TrimSpace(id)
			if key == "" {
				key = from + "->" + to
			}
			snap.Edges[key] = from + "->" + to
		}
	}
	return snap
}

func formatNodeBrief(d takeoverNodeDigest) string {
	if d.Title != "" {
		return fmt.Sprintf("「%s」", d.Title)
	}
	if d.Type != "" {
		return fmt.Sprintf("%s(%s)", d.Type, d.ID)
	}
	return d.ID
}

// DiffCanvasTakeoverSnapshots computes a concise, human- and model-readable diff between two snapshots.
func DiffCanvasTakeoverSnapshots(before, after CanvasTakeoverSnapshot) CanvasTakeoverDiff {
	diff := CanvasTakeoverDiff{
		RevisionBefore: before.Revision,
		RevisionAfter:  after.Revision,
	}

	added := make([]string, 0)
	removed := make([]string, 0)
	updated := make([]string, 0)

	for id, afterNode := range after.Nodes {
		beforeNode, existed := before.Nodes[id]
		if !existed {
			added = append(added, formatNodeBrief(afterNode))
			continue
		}
		fields := make([]string, 0, 4)
		if beforeNode.Title != afterNode.Title {
			fields = append(fields, "标题")
		}
		if beforeNode.PromptHash != afterNode.PromptHash {
			fields = append(fields, "提示词")
		}
		if beforeNode.ContentHash != afterNode.ContentHash {
			fields = append(fields, "正文")
		}
		if beforeNode.ConfigHash != afterNode.ConfigHash {
			fields = append(fields, "配置/素材")
		}
		if len(fields) == 0 && beforeNode.PositionKey != afterNode.PositionKey {
			fields = append(fields, "位置")
		}
		if len(fields) > 0 {
			updated = append(updated, fmt.Sprintf("%s（%s）", formatNodeBrief(afterNode), strings.Join(fields, "、")))
		}
	}
	for id, beforeNode := range before.Nodes {
		if _, exists := after.Nodes[id]; !exists {
			removed = append(removed, formatNodeBrief(beforeNode))
		}
	}
	sort.Strings(added)
	sort.Strings(removed)
	sort.Strings(updated)

	beforeEdges := map[string]int{}
	for _, sig := range before.Edges {
		beforeEdges[sig]++
	}
	afterEdges := map[string]int{}
	for _, sig := range after.Edges {
		afterEdges[sig]++
	}
	for sig, count := range afterEdges {
		if diffCount := count - beforeEdges[sig]; diffCount > 0 {
			diff.AddedEdges += diffCount
		}
	}
	for sig, count := range beforeEdges {
		if diffCount := count - afterEdges[sig]; diffCount > 0 {
			diff.RemovedEdges += diffCount
		}
	}

	diff.AddedNodes = added
	diff.RemovedNodes = removed
	diff.UpdatedNodes = updated

	parts := make([]string, 0, 5)
	if len(updated) > 0 {
		parts = append(parts, fmt.Sprintf("修改了 %d 个节点：%s", len(updated), joinWithCap(updated, 6)))
	}
	if len(added) > 0 {
		parts = append(parts, fmt.Sprintf("新增了 %d 个节点：%s", len(added), joinWithCap(added, 6)))
	}
	if len(removed) > 0 {
		parts = append(parts, fmt.Sprintf("删除了 %d 个节点：%s", len(removed), joinWithCap(removed, 6)))
	}
	if diff.AddedEdges > 0 {
		parts = append(parts, fmt.Sprintf("新增 %d 条连线", diff.AddedEdges))
	}
	if diff.RemovedEdges > 0 {
		parts = append(parts, fmt.Sprintf("删除 %d 条连线", diff.RemovedEdges))
	}

	if len(parts) > 0 {
		diff.Changed = true
		diff.Summary = truncateRunes(strings.Join(parts, "；"), 1000)
	} else if after.Revision > before.Revision {
		diff.Changed = true
		diff.Summary = fmt.Sprintf("画布版本由 r%d 更新为 r%d", before.Revision, after.Revision)
	}
	return diff
}

func joinWithCap(items []string, maxItems int) string {
	if len(items) <= maxItems {
		return strings.Join(items, "、")
	}
	return fmt.Sprintf("%s 等 %d 项", strings.Join(items[:maxItems], "、"), len(items))
}

func truncateRunes(s string, maxRunes int) string {
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes]) + "…"
}
