package operations

import (
	"regexp"
	"strconv"
	"strings"
)

// productionBracketMentionPattern matches canonical @[node:id] / @[external:id]
// tokens plus malformed missing-colon @[node-id] tokens emitted by agents.
var productionBracketMentionPattern = regexp.MustCompile(`@\[(node|external):([^\]]+)\]|@\[(node-[^:\]]+)\]`)

func rewriteProductionPromptMentions(input map[string]any, target GenerationTarget, nodes map[string]map[string]any) {
	if input == nil {
		return
	}
	prompt, _ := input["prompt"].(string)
	if !strings.Contains(prompt, "@[") {
		return
	}
	matches := productionBracketMentionPattern.FindAllStringSubmatchIndex(prompt, -1)
	if len(matches) == 0 {
		return
	}
	nodeTokens := buildProductionNodeMentionSlots(input, target, nodes)
	extTokens := buildProductionExternalMentionSlots(input)
	if len(nodeTokens) == 0 && len(extTokens) == 0 {
		return
	}
	var b strings.Builder
	b.Grow(len(prompt))
	last := 0
	changed := false
	for _, match := range matches {
		b.WriteString(prompt[last:match[0]])
		var replacement string
		if match[2] >= 0 {
			kind := prompt[match[2]:match[3]]
			id := strings.TrimSpace(prompt[match[4]:match[5]])
			if kind == "external" {
				replacement = extTokens[id]
				if replacement == "" {
					replacement = extTokens["external:"+id]
				}
			} else {
				replacement = nodeTokens[id]
			}
		} else if match[6] >= 0 {
			id := strings.TrimSpace(prompt[match[6]:match[7]])
			replacement = nodeTokens[id]
		}
		if replacement != "" {
			b.WriteString(replacement)
			if needsASCIIBoundarySpace(prompt[match[1]:]) {
				b.WriteByte(' ')
			}
			changed = true
		} else {
			b.WriteString(prompt[match[0]:match[1]])
		}
		last = match[1]
	}
	if !changed {
		return
	}
	b.WriteString(prompt[last:])
	input["prompt"] = b.String()
}

func needsASCIIBoundarySpace(rest string) bool {
	if rest == "" {
		return false
	}
	ch := rest[0]
	return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_'
}

func buildProductionNodeMentionSlots(input map[string]any, target GenerationTarget, nodes map[string]map[string]any) map[string]string {
	slots := map[string]string{}
	recordSlot := func(id, token string) {
		id = strings.TrimSpace(id)
		if id == "" || token == "" {
			return
		}
		if _, exists := slots[id]; !exists {
			slots[id] = token
		}
	}
	addMediaList := func(field, label string, stripVoiceSuffix, stripRepSuffix bool) {
		items, _ := input[field].([]any)
		for i, raw := range items {
			item, _ := raw.(map[string]any)
			id := strings.TrimSpace(dependencyString(item, "id"))
			if id == "" {
				continue
			}
			token := "@" + label + strconv.Itoa(i+1)
			recordSlot(id, token)
			if stripVoiceSuffix && strings.HasSuffix(id, ":voice") {
				recordSlot(strings.TrimSuffix(id, ":voice"), token)
			}
			if stripRepSuffix {
				if idx := strings.Index(id, ":rep-"); idx > 0 {
					recordSlot(id[:idx], token)
				}
			}
		}
	}
	if target.Kind == "video" {
		// Omni-reference video targets prepend a 【角色与参考素材】 block using
		// @角色N / @场景N / @道具N when entity cards are attached. Match those labels
		// first so @[node:<entityNodeId>] stays aligned with the emitted header.
		prompt, _ := input["prompt"].(string)
		if strings.Contains(prompt, "【角色与参考素材】") {
			roleCounts := map[string]int{"character": 0, "environment": 0, "prop": 0}
			for _, id := range target.ReferenceNodeIDs {
				meta := dependencyMetadata(nodes[id])
				if dependencyString(meta, "workflowKind") != "character" || strings.TrimSpace(dependencyString(meta, "characterAssetId")) == "" {
					continue
				}
				category := normalizeEntityCategory(dependencyString(meta, "entityCategory"))
				roleCounts[category]++
				kindWord := "角色"
				if category == "environment" {
					kindWord = "场景"
				} else if category == "prop" {
					kindWord = "道具"
				}
				token := "@" + kindWord + strconv.Itoa(roleCounts[category])
				if strings.Contains(prompt, token+" 与") {
					recordSlot(id, token)
				}
			}
		}
	}
	addMediaList("referenceAudios", "音频", target.Kind == "audio", false)
	addMediaList("referenceImages", "图片", false, true)
	addMediaList("referenceVideos", "视频", false, false)
	return slots
}

func buildProductionExternalMentionSlots(input map[string]any) map[string]string {
	slots := map[string]string{}
	recordSlot := func(id, token string) {
		id = strings.TrimSpace(id)
		if id == "" || token == "" {
			return
		}
		if _, exists := slots[id]; !exists {
			slots[id] = token
		}
	}
	for _, spec := range []struct{ field, label string }{
		{"referenceAudios", "音频"},
		{"referenceImages", "图片"},
		{"referenceVideos", "视频"},
	} {
		items, _ := input[spec.field].([]any)
		for i, raw := range items {
			item, _ := raw.(map[string]any)
			if _, hasProviderAsset := item["providerAsset"]; !hasProviderAsset {
				continue
			}
			id := strings.TrimSpace(dependencyString(item, "id"))
			token := "@" + spec.label + strconv.Itoa(i+1)
			recordSlot(id, token)
			recordSlot(strings.TrimPrefix(id, "external:"), token)
		}
	}
	return slots
}
