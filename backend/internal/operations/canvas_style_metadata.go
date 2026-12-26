package operations

import (
	"encoding/json"
	"sort"
	"strings"
)

func attachCanvasStyleBoardMetadata(input map[string]any, nodes map[string]map[string]any) {
	if input == nil || len(nodes) == 0 {
		return
	}
	meta, _ := input["metadata"].(map[string]any)
	if meta != nil {
		if existing, _ := meta["styleProfileJson"].(string); strings.TrimSpace(existing) != "" {
			return
		}
	}
	nodeIDs := make([]string, 0, len(nodes))
	for id := range nodes {
		nodeIDs = append(nodeIDs, id)
	}
	sort.Strings(nodeIDs)
	for _, id := range nodeIDs {
		node := nodes[id]
		nodeMeta := dependencyMetadata(node)
		if dependencyString(nodeMeta, "workflowKind") != "styleboard" {
			continue
		}
		profileJSON := strings.TrimSpace(dependencyString(nodeMeta, "styleProfileJson"))
		if profileJSON == "" {
			prompt := strings.TrimSpace(dependencyString(nodeMeta, "content"))
			if prompt == "" {
				prompt = strings.TrimSpace(dependencyString(nodeMeta, "prompt"))
			}
			if prompt == "" {
				continue
			}
			title := strings.TrimSpace(dependencyString(node, "title"))
			title = strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(title, "画风 ·"), "画风·"))
			if title == "" {
				title = "项目画风"
			}
			presetID := strings.TrimSpace(dependencyString(nodeMeta, "stylePresetId"))
			if presetID == "" {
				presetID = "canvas-style"
			}
			encoded, err := json.Marshal(map[string]any{
				"schemaVersion": 1,
				"presetId":      presetID,
				"title":         title,
				"description":   strings.TrimSpace(dependencyString(nodeMeta, "workflowDescription")),
				"tags":          []string{},
				"prompt":        prompt,
				"source":        "user",
				"revision":      1,
			})
			if err != nil {
				continue
			}
			profileJSON = string(encoded)
		}
		if meta == nil {
			meta = map[string]any{}
			input["metadata"] = meta
		}
		meta["styleProfileJson"] = profileJSON
		return
	}
}
