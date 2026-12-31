package operations

import (
	"regexp"
	"strings"
)

var templateBracketNodeMentionRe = regexp.MustCompile(`@\[(node):([^\]]+)\]|@\[(node-[^:\]]+)\]`)

// remapTemplatePromptMentions rewrites @[node:<oldID>] and malformed @[node-<oldID>]
// references inside prompt/composerContent according to idMap.
func remapTemplatePromptMentions(prompt string, idMap map[string]string) string {
	if !strings.Contains(prompt, "@[") || len(idMap) == 0 {
		return prompt
	}
	matches := templateBracketNodeMentionRe.FindAllStringSubmatchIndex(prompt, -1)
	if len(matches) == 0 {
		return prompt
	}
	var b strings.Builder
	b.Grow(len(prompt))
	last := 0
	changed := false
	for _, m := range matches {
		b.WriteString(prompt[last:m[0]])
		if m[2] >= 0 {
			oldID := strings.TrimSpace(prompt[m[4]:m[5]])
			if newID := idMap[oldID]; newID != "" {
				b.WriteString("@[node:")
				b.WriteString(newID)
				b.WriteByte(']')
				changed = true
			} else {
				b.WriteString(prompt[m[0]:m[1]])
			}
		} else if m[6] >= 0 {
			oldID := strings.TrimSpace(prompt[m[6]:m[7]])
			if newID := idMap[oldID]; newID != "" {
				b.WriteString("@[node:")
				b.WriteString(newID)
				b.WriteByte(']')
				changed = true
			} else {
				b.WriteString(prompt[m[0]:m[1]])
			}
		}
		last = m[1]
	}
	if !changed {
		return prompt
	}
	b.WriteString(prompt[last:])
	return b.String()
}

// remapTemplateNodeReferences updates embedded node IDs inside a template child node
// (used both on save to normalize external refs -> slot_N and on insert to remap old/slot IDs -> fresh IDs).
// When dropUnmapped is false (save time), IDs not present in idMap are preserved intact.
func remapTemplateNodeReferences(node map[string]any, idMap map[string]string, dropUnmapped bool) {
	if node == nil || len(idMap) == 0 {
		return
	}
	meta, ok := node["metadata"].(map[string]any)
	if !ok || meta == nil {
		return
	}
	for _, field := range []string{"prompt", "composerContent"} {
		if raw, ok := meta[field].(string); ok && strings.Contains(raw, "@[") {
			meta[field] = remapTemplatePromptMentions(raw, idMap)
		}
	}
	for _, field := range []string{"videoStartFrameNodeId", "videoEndFrameNodeId", "videoMiddleFrameNodeId", "audioLyricsNodeId", "generatedFromNodeId"} {
		if oldID, ok := meta[field].(string); ok && strings.TrimSpace(oldID) != "" {
			if newID := idMap[strings.TrimSpace(oldID)]; newID != "" {
				meta[field] = newID
			}
		}
	}
	if rawOrder, ok := meta["videoReferenceOrder"].([]any); ok && len(rawOrder) > 0 {
		remapped := make([]any, 0, len(rawOrder))
		for _, item := range rawOrder {
			oldID, ok := item.(string)
			if !ok {
				continue
			}
			trimmed := strings.TrimSpace(oldID)
			if newID := idMap[trimmed]; newID != "" {
				remapped = append(remapped, newID)
			} else if !dropUnmapped && trimmed != "" {
				remapped = append(remapped, trimmed)
			}
		}
		if len(remapped) > 0 {
			meta["videoReferenceOrder"] = remapped
		} else {
			delete(meta, "videoReferenceOrder")
		}
	}
}
