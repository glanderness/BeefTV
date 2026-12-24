package operations

import (
	"encoding/json"
	"fmt"
	"strings"

	"infinite-canvas/backend/internal/kernel"
)

func trimmedDefString(def map[string]any, key string) string {
	if def == nil {
		return ""
	}
	s, _ := def[key].(string)
	return strings.TrimSpace(s)
}

func entityAliases(def map[string]any) []string {
	if def == nil {
		return nil
	}
	raw, ok := def["aliases"].([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
			out = append(out, strings.TrimSpace(s))
		}
	}
	return out
}

func mergeEntityVisualAnchorParts(parts ...string) []string {
	out := make([]string, 0, len(parts))
	for _, raw := range parts {
		text := strings.TrimSpace(raw)
		if text == "" {
			continue
		}
		skip := false
		firstSubsumed := -1
		for i, existing := range out {
			if existing == text || strings.Contains(existing, text) {
				skip = true
				break
			}
			if firstSubsumed < 0 && strings.Contains(text, existing) {
				firstSubsumed = i
			}
		}
		if skip {
			continue
		}
		if firstSubsumed >= 0 {
			out[firstSubsumed] = text
			writeIdx := firstSubsumed + 1
			for i := firstSubsumed + 1; i < len(out); i++ {
				if !strings.Contains(text, out[i]) {
					out[writeIdx] = out[i]
					writeIdx++
				}
			}
			out = out[:writeIdx]
		} else {
			out = append(out, text)
		}
	}
	return out
}

func compileEntityVoiceStyle(voice *entityVoiceBinding, def map[string]any) string {
	var lang, age, timbre, instructions string
	if voice != nil {
		lang = strings.TrimSpace(voice.Language)
		age = strings.TrimSpace(voice.VoiceAge)
		timbre = strings.TrimSpace(voice.Timbre)
		instructions = strings.TrimSpace(voice.Instructions)
	}
	if lang == "" {
		lang = trimmedDefString(def, "voiceLanguage")
	}
	if age == "" {
		age = trimmedDefString(def, "voiceAge")
	}
	if timbre == "" {
		timbre = trimmedDefString(def, "voiceTimbre")
	}
	return strings.Join(mergeEntityVisualAnchorParts(lang, age, timbre, instructions), "，")
}

func entityRepresentationRoleLabel(role, category string) string {
	switch strings.TrimSpace(role) {
	case "primary":
		switch normalizeEntityCategory(category) {
		case "environment":
			return "主视角"
		case "prop":
			return "主视图"
		default:
			return "主定妆"
		}
	case "turnaround_sheet":
		return "三视图"
	case "front":
		return "正面"
	case "side":
		return "侧面"
	case "back":
		return "背面"
	case "outfit":
		return "换装"
	case "expression":
		return "表情"
	case "expression_sheet":
		return "表情表"
	case "angle":
		return "多角度"
	case "lighting":
		return "光影变体"
	case "detail":
		return "细节"
	case "variant":
		return "变体"
	default:
		if trimmed := strings.TrimSpace(role); trimmed != "" {
			return trimmed
		}
		return "参考图"
	}
}

func entityRepresentationAnnotation(category string, rep entityRepresentation) string {
	roleLabel := entityRepresentationRoleLabel(rep.Role, category)
	label := strings.TrimSpace(rep.Label)
	if label == "" {
		return roleLabel
	}
	if label == roleLabel || strings.Contains(label, roleLabel) {
		return label
	}
	if strings.TrimSpace(rep.Role) == "" || strings.TrimSpace(rep.Role) == "primary" {
		return label
	}
	return roleLabel + "·" + label
}

func compileEntityReferencePrompt(doc entityAssetDocument) string {
	category := normalizeEntityCategory(doc.Category)
	def := doc.Data.Definition
	title := strings.TrimSpace(doc.Title)
	if title == "" {
		title = "未命名主体"
	}
	labeled := func(label, val string) string {
		if val == "" {
			return ""
		}
		return label + "：" + val
	}
	appendNonEmpty := func(list []string, val string) []string {
		if val != "" {
			return append(list, val)
		}
		return list
	}
	lines := []string{}
	switch category {
	case "environment":
		desc := trimmedDefString(def, "description")
		consistency := trimmedDefString(def, "consistencyPrompt")
		if desc != "" && consistency != "" && strings.Contains(desc, consistency) {
			consistency = ""
		}
		lines = appendNonEmpty(lines, labeled("空间环境", desc))
		lines = appendNonEmpty(lines, labeled("光影与时段", trimmedDefString(def, "lighting")))
		lines = appendNonEmpty(lines, labeled("氛围与色彩", trimmedDefString(def, "atmosphere")))
		lines = appendNonEmpty(lines, labeled("建筑与陈设", trimmedDefString(def, "architecture")))
		lines = appendNonEmpty(lines, labeled("一致性要求", consistency))
		if len(lines) == 0 {
			return ""
		}
		return "【场景卡：" + title + "】\n" + strings.Join(lines, "\n")
	case "prop":
		desc := trimmedDefString(def, "description")
		consistency := trimmedDefString(def, "consistencyPrompt")
		if desc != "" && consistency != "" && strings.Contains(desc, consistency) {
			consistency = ""
		}
		lines = appendNonEmpty(lines, labeled("外观与特征", desc))
		lines = appendNonEmpty(lines, labeled("材质质感", trimmedDefString(def, "material")))
		lines = appendNonEmpty(lines, labeled("尺寸比例", trimmedDefString(def, "sizeScale")))
		lines = appendNonEmpty(lines, labeled("使用与状态", trimmedDefString(def, "usage")))
		lines = appendNonEmpty(lines, labeled("一致性要求", consistency))
		if len(lines) == 0 {
			return ""
		}
		return "【道具卡：" + title + "】\n" + strings.Join(lines, "\n")
	default:
		// 角色卡只注入固定外貌与画风锚点，不再把随剧情变化的服装、道具、身份、性格强塞进镜头提示词。
		lines = mergeEntityVisualAnchorParts(
			trimmedDefString(def, "appearance"),
			trimmedDefString(def, "consistencyPrompt"),
		)
		if len(lines) == 0 {
			return ""
		}
		return "【角色卡：" + title + "】\n" + strings.Join(lines, "\n")
	}
}

func applyEntityCardNodeMetadata(node map[string]any, doc entityAssetDocument) {
	category := normalizeEntityCategory(doc.Category)
	cover := preferredEntityCover(doc.Data.Representations)
	hasVoice := entityVoiceHasBinding(category, doc.Data.Voice)
	compiledPrompt := compileEntityReferencePrompt(doc)

	node["title"] = doc.Title
	meta, _ := node["metadata"].(map[string]any)
	if meta == nil {
		meta = map[string]any{}
		node["metadata"] = meta
	}
	version := normalizeEntityVersion(doc.Data.Version)
	meta["workflowKind"] = "character"
	meta["entityCategory"] = category
	meta["entityRepresentationCount"] = len(doc.Data.Representations)
	meta["entityVersion"] = version
	if doc.Data.Locked {
		meta["entityLocked"] = true
	} else {
		delete(meta, "entityLocked")
	}
	if doc.Data.ProjectExclusive {
		meta["entityProjectExclusive"] = true
	} else {
		delete(meta, "entityProjectExclusive")
	}
	meta["characterAssetId"] = doc.ID
	meta["characterVersionId"] = entityVersionLabel(version)
	meta["characterName"] = doc.Title
	meta["characterPrompt"] = compiledPrompt
	meta["content"] = compiledPrompt
	meta["characterDefinition"] = doc.Data.Definition
	if aliases := entityAliases(doc.Data.Definition); len(aliases) > 0 {
		meta["characterAliases"] = aliases
	} else {
		delete(meta, "characterAliases")
	}
	if cover != nil {
		coverURL := strings.TrimSpace(cover.URL)
		if coverURL == "" && strings.TrimSpace(cover.ResourceID) != "" {
			coverURL = "/api/resources/" + strings.TrimSpace(cover.ResourceID) + "/file"
		}
		if coverURL != "" {
			meta["characterCoverUrl"] = coverURL
		} else {
			delete(meta, "characterCoverUrl")
		}
		storageKey := strings.TrimSpace(cover.StorageKey)
		if storageKey == "" && strings.TrimSpace(cover.ResourceID) != "" {
			storageKey = "resource:" + strings.TrimSpace(cover.ResourceID)
		}
		if storageKey != "" {
			meta["storageKey"] = storageKey
		} else {
			delete(meta, "storageKey")
		}
		meta["characterVisualStatus"] = "ready"
	} else if strings.TrimSpace(doc.CoverURL) != "" {
		meta["characterCoverUrl"] = strings.TrimSpace(doc.CoverURL)
		delete(meta, "storageKey")
		meta["characterVisualStatus"] = "ready"
	} else {
		delete(meta, "characterCoverUrl")
		delete(meta, "storageKey")
		meta["characterVisualStatus"] = "missing"
	}
	voiceStyle := ""
	if category == "character" {
		voiceStyle = compileEntityVoiceStyle(doc.Data.Voice, doc.Data.Definition)
	}
	if hasVoice && doc.Data.Voice != nil {
		v := doc.Data.Voice
		meta["characterVoiceStatus"] = "ready"
		voiceName := strings.TrimSpace(v.VoiceName)
		if voiceName == "" {
			voiceName = strings.TrimSpace(v.VoiceKey)
		}
		if voiceName == "" {
			voiceName = "自定义音频样本"
		}
		meta["characterVoiceName"] = voiceName
		provider := strings.TrimSpace(v.Provider)
		if provider == "" {
			if strings.TrimSpace(v.SampleResourceID) != "" || strings.TrimSpace(v.SampleStorageKey) != "" {
				provider = "custom_sample"
			} else {
				provider = "openai_compatible"
			}
		}
		profile := map[string]any{"name": voiceName, "provider": provider}
		if lang := strings.TrimSpace(v.Language); lang != "" {
			profile["language"] = lang
		}
		if timbre := strings.TrimSpace(v.Timbre); timbre != "" {
			profile["timbre"] = timbre
		}
		meta["characterVoiceProfile"] = profile
		if voiceStyle != "" {
			meta["characterVoiceInstructions"] = voiceStyle
		} else {
			delete(meta, "characterVoiceInstructions")
		}
	} else {
		meta["characterVoiceStatus"] = "missing"
		delete(meta, "characterVoiceName")
		delete(meta, "characterVoiceProfile")
		if voiceStyle != "" {
			meta["characterVoiceInstructions"] = voiceStyle
		} else {
			delete(meta, "characterVoiceInstructions")
		}
	}
	meta["status"] = "success"
}

func placeOrUpdateEntityOnCanvas(
	ctx *Context,
	canvasID string,
	expectedRevision int64,
	explicitNodeID string,
	entityDoc entityAssetDocument,
) (string, map[string]any, int64, bool, error) {
	canvasRaw, err := ctx.Domain.UserCanvasProject(ctx.UserID, canvasID)
	if err != nil {
		return "", nil, 0, false, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(canvasRaw, &doc); err != nil {
		return "", nil, 0, false, AsError(err)
	}
	if revision := canvasRevision(doc); revision != expectedRevision {
		return "", nil, 0, false, Conflict("revision_conflict", "画布已变化，请重新读取", map[string]any{"currentRevision": revision})
	}
	nodes, _ := doc["nodes"].([]any)

	var targetNode map[string]any
	if explicitNodeID != "" {
		targetNode = findDocNode(doc, explicitNodeID)
		if targetNode == nil {
			return "", nil, 0, false, NotFound("node_not_found", "节点不属于指定画布")
		}
		if targetNode["type"] != "text" {
			return "", nil, 0, false, InvalidArg("node_kind_mismatch", "主体卡只能绑定到文本类型的主体卡节点")
		}
		if meta, _ := targetNode["metadata"].(map[string]any); meta != nil {
			if taskID, _ := meta["taskId"].(string); taskID != "" {
				return "", nil, 0, false, PreconditionFailed("node_has_task", "请使用独立参考节点，不覆盖已有任务节点", nil)
			}
		}
	} else {
		for _, rawNode := range nodes {
			candidate, ok := rawNode.(map[string]any)
			if !ok {
				continue
			}
			meta, _ := candidate["metadata"].(map[string]any)
			if dependencyString(meta, "workflowKind") == "character" && dependencyString(meta, "characterAssetId") == entityDoc.ID {
				targetNode = candidate
				break
			}
		}
	}

	nodeCreated := false
	if targetNode == nil {
		nodeCreated = true
		nodeID := "node-" + kernel.NewID()
		posX, posY := nextEntityCardPosition(nodes)
		targetNode = map[string]any{
			"id":       nodeID,
			"type":     "text",
			"title":    entityDoc.Title,
			"position": map[string]any{"x": posX, "y": posY},
			"width":    280,
			"height":   320,
			"metadata": map[string]any{},
		}
		doc["nodes"] = append(nodes, targetNode)
	}

	applyEntityCardNodeMetadata(targetNode, entityDoc)
	encoded, err := json.Marshal(doc)
	if err != nil {
		return "", nil, 0, false, AsError(err)
	}
	summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, canvasID, expectedRevision, encoded)
	if err != nil {
		return "", nil, 0, false, mapDomainError(err)
	}
	return fmt.Sprint(targetNode["id"]), targetNode, summary.Revision, nodeCreated, nil
}

// syncExistingEntityNodesOnCanvas refreshes any bound entity card nodes on canvasID
// after asset.entity.upsert updates the entity record without placeOnCanvas=true.
func syncExistingEntityNodesOnCanvas(ctx *Context, canvasID string, entityDoc entityAssetDocument) (int, int64, error) {
	for attempt := 0; attempt < 2; attempt++ {
		canvasRaw, err := ctx.Domain.UserCanvasProject(ctx.UserID, canvasID)
		if err != nil {
			return 0, 0, mapDomainError(err)
		}
		var doc map[string]any
		if err := json.Unmarshal(canvasRaw, &doc); err != nil {
			return 0, 0, AsError(err)
		}
		nodes, _ := doc["nodes"].([]any)
		synced := 0
		for _, rawNode := range nodes {
			candidate, ok := rawNode.(map[string]any)
			if !ok {
				continue
			}
			meta, _ := candidate["metadata"].(map[string]any)
			if dependencyString(meta, "workflowKind") == "character" && dependencyString(meta, "characterAssetId") == entityDoc.ID {
				if dependencyString(meta, "characterVersionPolicy") == "pinned" {
					continue
				}
				before, _ := json.Marshal(candidate)
				applyEntityCardNodeMetadata(candidate, entityDoc)
				after, _ := json.Marshal(candidate)
				if string(before) != string(after) {
					synced++
				}
			}
		}
		if synced == 0 {
			return 0, canvasRevision(doc), nil
		}
		encoded, err := json.Marshal(doc)
		if err != nil {
			return 0, 0, AsError(err)
		}
		summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, canvasID, canvasRevision(doc), encoded)
		if err == nil {
			return synced, summary.Revision, nil
		}
		if attempt == 0 {
			continue
		}
		return 0, 0, mapDomainError(err)
	}
	return 0, 0, nil
}

func nextEntityCardPosition(nodes []any) (float64, float64) {
	if len(nodes) == 0 {
		return 120, 120
	}
	minX := 120.0
	maxY := 0.0
	hasEntity := false
	for _, rawNode := range nodes {
		node, ok := rawNode.(map[string]any)
		if !ok {
			continue
		}
		pos, _ := node["position"].(map[string]any)
		x, _ := digestFloat64(pos, "x")
		y, _ := digestFloat64(pos, "y")
		h, okH := digestFloat64(node, "height")
		if !okH || h <= 0 {
			h = 260
		}
		meta, _ := node["metadata"].(map[string]any)
		if dependencyString(meta, "workflowKind") == "character" {
			if !hasEntity {
				minX = x
				maxY = y + h
				hasEntity = true
			} else if y+h > maxY {
				maxY = y + h
			}
		} else if !hasEntity && x < minX {
			minX = x
		}
	}
	if hasEntity {
		return minX, maxY + 48
	}
	return minX - 340, 120
}
