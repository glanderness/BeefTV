package director

import (
	"encoding/json"
	"strings"
)

// SpecFromNodeMap extracts and normalizes DirectorStageSpec from a raw canvas node map.
func SpecFromNodeMap(node map[string]any, fallbackTitle string) DirectorStageSpec {
	if node == nil {
		return DefaultStageSpec(fallbackTitle)
	}
	meta, _ := node["metadata"].(map[string]any)
	title, _ := node["title"].(string)
	if strings.TrimSpace(fallbackTitle) != "" {
		title = fallbackTitle
	}
	if meta == nil {
		return DefaultStageSpec(title)
	}
	rawDS, ok := meta["directorStage"]
	if !ok || rawDS == nil {
		return DefaultStageSpec(title)
	}
	encoded, err := json.Marshal(rawDS)
	if err != nil {
		return DefaultStageSpec(title)
	}
	var spec DirectorStageSpec
	if err := json.Unmarshal(encoded, &spec); err != nil {
		return DefaultStageSpec(title)
	}
	if strings.TrimSpace(spec.Title) == "" {
		spec.Title = title
	}
	spec.Normalize()
	return spec
}

// WriteSpecToNodeMap normalizes spec and writes it into node["metadata"]["directorStage"].
func WriteSpecToNodeMap(node map[string]any, spec DirectorStageSpec) {
	if node == nil {
		return
	}
	spec.Normalize()
	raw, _ := json.Marshal(spec)
	var dsMap map[string]any
	_ = json.Unmarshal(raw, &dsMap)
	meta, _ := node["metadata"].(map[string]any)
	if meta == nil {
		meta = map[string]any{}
	}
	meta["directorStage"] = dsMap
	node["metadata"] = meta
	if spec.Title != "" {
		node["title"] = spec.Title
	}
}

// ExtractNodeResourceRef returns the owned resourceId and URL referenced by a canvas media node.
func ExtractNodeResourceRef(node map[string]any) (resourceID string, url string) {
	if node == nil {
		return "", ""
	}
	meta, _ := node["metadata"].(map[string]any)
	if meta == nil {
		return "", ""
	}
	storageKey, _ := meta["storageKey"].(string)
	if strings.HasPrefix(storageKey, "resource:") {
		resourceID = strings.TrimPrefix(storageKey, "resource:")
	}
	if c, _ := meta["content"].(string); strings.TrimSpace(c) != "" {
		url = strings.TrimSpace(c)
	}
	return strings.TrimSpace(resourceID), url
}
