package operations

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

const maxEntityCardRepresentations = 8

// AssetUpserter 是 Domain 可选实现的素材写入接口，由 canvas_bridge 绑定当前事务提供。
type AssetUpserter interface {
	UpsertUserAsset(userID string, raw json.RawMessage) (canvas.UserDataSummary, error)
}

func registerAssetEntityOps(r *Registry) {
	r.Register(Op{
		ReplaySafe:      true,
		AssistantCanvas: true,
		ID:              "asset.entity.upsert",
		Summary:         "创建或更新主体卡（角色/场景/道具卡），支持设定、参考图、音色并可选放到画布",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"id":{"type":"string","description":"更新时传 ID"},"category":{"type":"string","enum":["character","environment","prop"]},"title":{"type":"string","description":"新建必填"},"definition":{"type":"object","description":"设定字段如 role/appearance/clothing/description/lighting/material/consistencyPrompt"},"representations":{"type":"array","maxItems":8,"items":{"type":"object","additionalProperties":false,"properties":{"resourceId":{"type":"string"},"role":{"type":"string"},"label":{"type":"string"},"notes":{"type":"string"}},"required":["resourceId"]}},"appendRepresentations":{"type":"boolean"},"voice":{"type":"object","additionalProperties":false,"properties":{"voiceKey":{"type":"string"},"voiceName":{"type":"string"},"provider":{"type":"string"},"language":{"type":"string"},"voiceAge":{"type":"string"},"timbre":{"type":"string"},"sampleResourceId":{"type":"string"},"instructions":{"type":"string"}}},"tags":{"type":"array","items":{"type":"string"}},"projectName":{"type":"string"},"note":{"type":"string"},"canvasId":{"type":"string"},"expectedRevision":{"type":"integer","minimum":0},"placeOnCanvas":{"type":"boolean"},"nodeId":{"type":"string"}}}`),
		Handler: opAssetEntityUpsert,
	})
}

type entityUpsertRepInput struct {
	ResourceID string `json:"resourceId"`
	Role       string `json:"role"`
	Label      string `json:"label"`
	Notes      string `json:"notes"`
}

type entityUpsertVoiceInput struct {
	VoiceKey         string `json:"voiceKey"`
	VoiceName        string `json:"voiceName"`
	Provider         string `json:"provider"`
	Language         string `json:"language"`
	VoiceAge         string `json:"voiceAge"`
	Timbre           string `json:"timbre"`
	SampleResourceID string `json:"sampleResourceId"`
	Instructions     string `json:"instructions"`
}

type entityAssetDocument struct {
	ID        string                 `json:"id"`
	Kind      string                 `json:"kind"`
	Category  string                 `json:"category"`
	Title     string                 `json:"title"`
	CoverURL  string                 `json:"coverUrl"`
	Tags      []string               `json:"tags"`
	Source    string                 `json:"source,omitempty"`
	Note      string                 `json:"note,omitempty"`
	Metadata  map[string]any         `json:"metadata,omitempty"`
	Data      entityAssetPayloadData `json:"data"`
	CreatedAt string                 `json:"createdAt"`
	UpdatedAt string                 `json:"updatedAt"`
}

type entityAssetPayloadData struct {
	Definition      map[string]any         `json:"definition"`
	Representations []entityRepresentation `json:"representations,omitempty"`
	Voice           *entityVoiceBinding    `json:"voice,omitempty"`
}

type entityRepresentation struct {
	ID         string `json:"id"`
	Role       string `json:"role"`
	Label      string `json:"label,omitempty"`
	URL        string `json:"url,omitempty"`
	StorageKey string `json:"storageKey,omitempty"`
	ResourceID string `json:"resourceId,omitempty"`
	Width      int    `json:"width,omitempty"`
	Height     int    `json:"height,omitempty"`
	Notes      string `json:"notes,omitempty"`
}

type entityVoiceBinding struct {
	VoiceKey         string `json:"voiceKey,omitempty"`
	VoiceName        string `json:"voiceName,omitempty"`
	Provider         string `json:"provider,omitempty"`
	Language         string `json:"language,omitempty"`
	VoiceAge         string `json:"voiceAge,omitempty"`
	Timbre           string `json:"timbre,omitempty"`
	SampleResourceID string `json:"sampleResourceId,omitempty"`
	SampleStorageKey string `json:"sampleStorageKey,omitempty"`
	SampleURL        string `json:"sampleUrl,omitempty"`
	SampleMimeType   string `json:"sampleMimeType,omitempty"`
	SampleDurationMs int64  `json:"sampleDurationMs,omitempty"`
	Instructions     string `json:"instructions,omitempty"`
}

func opAssetEntityUpsert(ctx *Context, raw json.RawMessage) (any, error) {
	upserter, ok := ctx.Domain.(AssetUpserter)
	if !ok || upserter == nil {
		return nil, newError(CodeInternal, "asset_upsert_unavailable", "当前工作区不支持写入主体卡", nil)
	}
	var args struct {
		ID                    string                  `json:"id"`
		Category              string                  `json:"category"`
		Title                 *string                 `json:"title"`
		Definition            map[string]any          `json:"definition"`
		Representations       *[]entityUpsertRepInput `json:"representations"`
		AppendRepresentations bool                    `json:"appendRepresentations"`
		Voice                 *entityUpsertVoiceInput `json:"voice"`
		Tags                  *[]string               `json:"tags"`
		ProjectName           *string                 `json:"projectName"`
		Note                  *string                 `json:"note"`
		CanvasID              string                  `json:"canvasId"`
		ExpectedRevision      *int64                  `json:"expectedRevision"`
		PlaceOnCanvas         bool                    `json:"placeOnCanvas"`
		NodeID                string                  `json:"nodeId"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}

	now := time.Now().UTC().Format(time.RFC3339Nano)
	id := strings.TrimSpace(args.ID)
	var existingDoc *entityAssetDocument
	if id != "" {
		existing, err := ctx.Domain.OwnedAsset(ctx.UserID, id)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if existing != nil {
			if existing.Kind != "entity" {
				return nil, InvalidArg("asset_kind_mismatch", "指定素材不是主体卡，无法用主体卡接口覆盖")
			}
			if strings.TrimSpace(existing.PrimaryVersionID) != "" {
				return nil, InvalidArg("legacy_versioned_character", "该项目版本化角色请通过角色工作台编辑")
			}
			parsed, parseErr := parseEntityAssetDocument(existing)
			if parseErr != nil {
				return nil, InvalidArg("invalid_asset", "已有主体卡数据无法解析")
			}
			existingDoc = &parsed
		}
	} else {
		id = "entity-" + kernel.NewID()
	}

	category := strings.ToLower(strings.TrimSpace(args.Category))
	if category == "" {
		if existingDoc != nil {
			category = normalizeEntityCategory(existingDoc.Category)
		} else {
			category = "character"
		}
	}
	if category != "character" && category != "environment" && category != "prop" {
		return nil, InvalidArg("invalid_category", "category 只能是 character、environment 或 prop")
	}

	title := ""
	if existingDoc != nil {
		title = strings.TrimSpace(existingDoc.Title)
	}
	if args.Title != nil {
		title = strings.TrimSpace(*args.Title)
	}
	if title == "" {
		return nil, InvalidArg("invalid_params", "主体卡名称 title 不能为空")
	}
	if utf8.RuneCountInString(title) > 120 {
		return nil, InvalidArg("invalid_params", "主体卡名称不能超过 120 个字符")
	}

	definition := map[string]any{}
	if existingDoc != nil && existingDoc.Data.Definition != nil {
		for k, v := range existingDoc.Data.Definition {
			definition[k] = v
		}
	}
	for k, v := range args.Definition {
		key := strings.TrimSpace(k)
		if key == "" {
			continue
		}
		if v == nil {
			delete(definition, key)
			continue
		}
		if s, isStr := v.(string); isStr {
			trimmed := strings.TrimSpace(s)
			if trimmed == "" {
				delete(definition, key)
			} else {
				definition[key] = trimmed
			}
			continue
		}
		definition[key] = v
	}

	var reps []entityRepresentation
	if existingDoc != nil {
		reps = append(reps, existingDoc.Data.Representations...)
	}
	if args.Representations != nil {
		incoming, err := buildValidatedEntityRepresentations(ctx, *args.Representations)
		if err != nil {
			return nil, err
		}
		if args.AppendRepresentations {
			reps = mergeEntityRepresentations(reps, incoming)
		} else {
			reps = incoming
		}
		if len(reps) > maxEntityCardRepresentations {
			return nil, InvalidArg("too_many_representations", fmt.Sprintf("主体卡最多保存 %d 张参考图", maxEntityCardRepresentations))
		}
	}

	var voice *entityVoiceBinding
	if existingDoc != nil && category == "character" {
		voice = existingDoc.Data.Voice
	}
	if args.Voice != nil {
		if category != "character" {
			return nil, InvalidArg("voice_not_supported", "只有角色卡（character）支持绑定音色")
		}
		builtVoice, err := buildValidatedEntityVoice(ctx, args.Voice)
		if err != nil {
			return nil, err
		}
		voice = builtVoice
	}

	tags := []string{}
	if existingDoc != nil && len(existingDoc.Tags) > 0 {
		tags = append(tags, existingDoc.Tags...)
	}
	if args.Tags != nil {
		tags = normalizeUniqueTags(*args.Tags)
	}

	meta := map[string]any{}
	if existingDoc != nil && existingDoc.Metadata != nil {
		for k, v := range existingDoc.Metadata {
			meta[k] = v
		}
	}
	if args.ProjectName != nil {
		if trimmed := strings.TrimSpace(*args.ProjectName); trimmed != "" {
			meta["projectName"] = trimmed
		} else {
			delete(meta, "projectName")
		}
	}
	note := ""
	if existingDoc != nil {
		note = existingDoc.Note
	}
	if args.Note != nil {
		note = strings.TrimSpace(*args.Note)
	}

	cover := preferredEntityCover(reps)
	coverURL := ""
	if cover != nil {
		coverURL = cover.URL
	} else if existingDoc != nil && len(reps) == 0 && args.Representations == nil {
		coverURL = strings.TrimSpace(existingDoc.CoverURL)
	}

	createdAt := now
	source := "assistant"
	if existingDoc != nil {
		if strings.TrimSpace(existingDoc.CreatedAt) != "" {
			createdAt = existingDoc.CreatedAt
		}
		if strings.TrimSpace(existingDoc.Source) != "" {
			source = existingDoc.Source
		}
	}

	doc := entityAssetDocument{
		ID:        id,
		Kind:      "entity",
		Category:  category,
		Title:     title,
		CoverURL:  coverURL,
		Tags:      tags,
		Source:    source,
		Note:      note,
		Metadata:  meta,
		Data:      entityAssetPayloadData{Definition: definition, Representations: reps, Voice: voice},
		CreatedAt: createdAt,
		UpdatedAt: now,
	}
	if len(doc.Metadata) == 0 {
		doc.Metadata = nil
	}

	encoded, err := json.Marshal(doc)
	if err != nil {
		return nil, AsError(err)
	}
	if _, err := upserter.UpsertUserAsset(ctx.UserID, encoded); err != nil {
		return nil, mapDomainError(err)
	}

	out := map[string]any{
		"assetId":             doc.ID,
		"category":            doc.Category,
		"title":               doc.Title,
		"created":             existingDoc == nil,
		"representationCount": len(doc.Data.Representations),
		"hasVoice":            entityVoiceHasBinding(doc.Category, doc.Data.Voice),
		"asset":               sanitizeForClient(doc),
	}

	if args.PlaceOnCanvas {
		canvasID := strings.TrimSpace(args.CanvasID)
		if canvasID == "" || args.ExpectedRevision == nil || *args.ExpectedRevision < 0 {
			return nil, InvalidArg("invalid_params", "placeOnCanvas 为 true 时必须同时提供 canvasId 与 expectedRevision")
		}
		nodeID, node, revision, err := placeOrUpdateEntityOnCanvas(ctx, canvasID, *args.ExpectedRevision, strings.TrimSpace(args.NodeID), doc)
		if err != nil {
			return nil, err
		}
		out["canvasId"] = canvasID
		out["nodeId"] = nodeID
		out["node"] = node
		out["revision"] = revision
		out["placedOnCanvas"] = true
	}

	return out, nil
}

func buildValidatedEntityRepresentations(ctx *Context, items []entityUpsertRepInput) ([]entityRepresentation, error) {
	if len(items) > maxEntityCardRepresentations {
		return nil, InvalidArg("too_many_representations", fmt.Sprintf("主体卡最多保存 %d 张参考图", maxEntityCardRepresentations))
	}
	seen := map[string]bool{}
	out := make([]entityRepresentation, 0, len(items))
	for i, item := range items {
		rid := strings.TrimSpace(item.ResourceID)
		if rid == "" {
			return nil, InvalidArg("invalid_params", "参考图条目缺少 resourceId")
		}
		if seen[rid] {
			continue
		}
		res, err := ctx.Domain.OwnedReadyResource(ctx.UserID, rid)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if res == nil {
			return nil, NotFound("resource_not_found", "参考图资源不存在或尚未就绪: "+rid)
		}
		if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(res.MimeType)), "image/") {
			return nil, InvalidArg("invalid_representation_mime", "主体卡参考图必须是图片资源: "+rid)
		}
		seen[rid] = true
		role := strings.TrimSpace(item.Role)
		if role == "" {
			if i == 0 {
				role = "primary"
			} else {
				role = "variant"
			}
		}
		out = append(out, entityRepresentation{
			ID:         fmt.Sprintf("rep-%s", rid),
			Role:       role,
			Label:      strings.TrimSpace(item.Label),
			URL:        "/api/resources/" + res.ID + "/file",
			StorageKey: "resource:" + res.ID,
			ResourceID: res.ID,
			Width:      res.Width,
			Height:     res.Height,
			Notes:      strings.TrimSpace(item.Notes),
		})
	}
	return out, nil
}

func mergeEntityRepresentations(existing, incoming []entityRepresentation) []entityRepresentation {
	seen := make(map[string]bool, len(existing)+len(incoming))
	out := make([]entityRepresentation, 0, len(existing)+len(incoming))
	for _, item := range existing {
		key := strings.TrimSpace(item.ResourceID)
		if key == "" {
			key = strings.TrimPrefix(strings.TrimSpace(item.StorageKey), "resource:")
		}
		if key != "" {
			seen[key] = true
		}
		out = append(out, item)
	}
	for _, item := range incoming {
		key := strings.TrimSpace(item.ResourceID)
		if key != "" && seen[key] {
			continue
		}
		if key != "" {
			seen[key] = true
		}
		out = append(out, item)
	}
	return out
}

func buildValidatedEntityVoice(ctx *Context, input *entityUpsertVoiceInput) (*entityVoiceBinding, error) {
	if input == nil {
		return nil, nil
	}
	binding := &entityVoiceBinding{
		VoiceKey:     strings.TrimSpace(input.VoiceKey),
		VoiceName:    strings.TrimSpace(input.VoiceName),
		Provider:     strings.TrimSpace(input.Provider),
		Language:     strings.TrimSpace(input.Language),
		VoiceAge:     strings.TrimSpace(input.VoiceAge),
		Timbre:       strings.TrimSpace(input.Timbre),
		Instructions: strings.TrimSpace(input.Instructions),
	}
	if rid := strings.TrimSpace(input.SampleResourceID); rid != "" {
		res, err := ctx.Domain.OwnedReadyResource(ctx.UserID, rid)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if res == nil {
			return nil, NotFound("resource_not_found", "音色参考音频资源不存在或尚未就绪: "+rid)
		}
		if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(res.MimeType)), "audio/") {
			return nil, InvalidArg("invalid_voice_sample_mime", "角色音色样本必须是音频资源: "+rid)
		}
		binding.SampleResourceID = res.ID
		binding.SampleStorageKey = "resource:" + res.ID
		binding.SampleURL = "/api/resources/" + res.ID + "/file"
		binding.SampleMimeType = res.MimeType
		binding.SampleDurationMs = res.DurationMs
		if binding.Provider == "" {
			binding.Provider = "custom_sample"
		}
	}
	if binding.VoiceKey == "" && binding.SampleResourceID == "" && binding.VoiceName == "" && binding.Timbre == "" && binding.Instructions == "" {
		return nil, nil
	}
	return binding, nil
}

func normalizeUniqueTags(tags []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(tags))
	for _, raw := range tags {
		t := strings.TrimSpace(raw)
		if t == "" || seen[t] {
			continue
		}
		seen[t] = true
		out = append(out, t)
	}
	return out
}

func normalizeEntityCategory(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "environment":
		return "environment"
	case "prop":
		return "prop"
	default:
		return "character"
	}
}

func parseEntityAssetDocument(asset *model.Asset) (entityAssetDocument, error) {
	var doc entityAssetDocument
	if err := json.Unmarshal([]byte(asset.PayloadJSON), &doc); err != nil {
		return entityAssetDocument{}, err
	}
	if strings.TrimSpace(doc.ID) == "" {
		doc.ID = asset.ID
	}
	if strings.TrimSpace(doc.Kind) == "" {
		doc.Kind = asset.Kind
	}
	if strings.TrimSpace(doc.Category) == "" {
		doc.Category = string(asset.Category)
	}
	doc.Category = normalizeEntityCategory(doc.Category)
	if strings.TrimSpace(doc.Title) == "" {
		doc.Title = asset.Title
	}
	if doc.Data.Definition == nil {
		doc.Data.Definition = map[string]any{}
	}
	return doc, nil
}

func preferredEntityCover(reps []entityRepresentation) *entityRepresentation {
	if len(reps) == 0 {
		return nil
	}
	for _, role := range []string{"primary", "turnaround_sheet", "front"} {
		for i := range reps {
			if strings.TrimSpace(reps[i].Role) == role {
				return &reps[i]
			}
		}
	}
	return &reps[0]
}

func entityVoiceHasBinding(category string, voice *entityVoiceBinding) bool {
	if normalizeEntityCategory(category) != "character" || voice == nil {
		return false
	}
	return strings.TrimSpace(voice.VoiceKey) != "" ||
		strings.TrimSpace(voice.SampleResourceID) != "" ||
		strings.TrimSpace(voice.SampleStorageKey) != "" ||
		strings.TrimSpace(voice.SampleURL) != ""
}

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
	parts := []string{}
	switch category {
	case "environment":
		parts = append(parts, "【场景卡："+title+"】")
		parts = appendNonEmpty(parts, labeled("空间环境", trimmedDefString(def, "description")))
		parts = appendNonEmpty(parts, labeled("光影与时段", trimmedDefString(def, "lighting")))
		parts = appendNonEmpty(parts, labeled("氛围与色彩", trimmedDefString(def, "atmosphere")))
		parts = appendNonEmpty(parts, labeled("建筑与陈设", trimmedDefString(def, "architecture")))
		parts = appendNonEmpty(parts, labeled("一致性要求", trimmedDefString(def, "consistencyPrompt")))
	case "prop":
		parts = append(parts, "【道具卡："+title+"】")
		parts = appendNonEmpty(parts, labeled("外观与特征", trimmedDefString(def, "description")))
		parts = appendNonEmpty(parts, labeled("材质质感", trimmedDefString(def, "material")))
		parts = appendNonEmpty(parts, labeled("尺寸比例", trimmedDefString(def, "sizeScale")))
		parts = appendNonEmpty(parts, labeled("使用与状态", trimmedDefString(def, "usage")))
		parts = appendNonEmpty(parts, labeled("一致性要求", trimmedDefString(def, "consistencyPrompt")))
	default:
		parts = append(parts, "【角色卡："+title+"】")
		for _, field := range []string{"role", "appearance", "physique", "clothing", "personality", "props", "consistencyPrompt"} {
			parts = appendNonEmpty(parts, trimmedDefString(def, field))
		}
	}
	return strings.Join(parts, "\n")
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
	meta["workflowKind"] = "character"
	meta["entityCategory"] = category
	meta["entityRepresentationCount"] = len(doc.Data.Representations)
	meta["characterAssetId"] = doc.ID
	meta["characterVersionId"] = doc.UpdatedAt
	if strings.TrimSpace(doc.UpdatedAt) == "" {
		meta["characterVersionId"] = "unified-v1"
	}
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
		if inst := strings.TrimSpace(v.Instructions); inst != "" {
			meta["characterVoiceInstructions"] = inst
		} else {
			delete(meta, "characterVoiceInstructions")
		}
	} else {
		meta["characterVoiceStatus"] = "missing"
		delete(meta, "characterVoiceName")
		delete(meta, "characterVoiceProfile")
		delete(meta, "characterVoiceInstructions")
	}
	meta["status"] = "success"
}

func placeOrUpdateEntityOnCanvas(ctx *Context, canvasID string, expectedRevision int64, explicitNodeID string, entityDoc entityAssetDocument) (string, map[string]any, int64, error) {
	canvasRaw, err := ctx.Domain.UserCanvasProject(ctx.UserID, canvasID)
	if err != nil {
		return "", nil, 0, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(canvasRaw, &doc); err != nil {
		return "", nil, 0, AsError(err)
	}
	if revision := canvasRevision(doc); revision != expectedRevision {
		return "", nil, 0, Conflict("revision_conflict", "画布已变化，请重新读取", map[string]any{"currentRevision": revision})
	}
	nodes, _ := doc["nodes"].([]any)

	var targetNode map[string]any
	if explicitNodeID != "" {
		targetNode = findDocNode(doc, explicitNodeID)
		if targetNode == nil {
			return "", nil, 0, NotFound("node_not_found", "节点不属于指定画布")
		}
		if targetNode["type"] != "text" {
			return "", nil, 0, InvalidArg("node_kind_mismatch", "主体卡只能绑定到文本类型的主体卡节点")
		}
		if meta, _ := targetNode["metadata"].(map[string]any); meta != nil {
			if taskID, _ := meta["taskId"].(string); taskID != "" {
				return "", nil, 0, PreconditionFailed("node_has_task", "请使用独立参考节点，不覆盖已有任务节点", nil)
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

	if targetNode == nil {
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
		return "", nil, 0, AsError(err)
	}
	summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, canvasID, expectedRevision, encoded)
	if err != nil {
		return "", nil, 0, mapDomainError(err)
	}
	return fmt.Sprint(targetNode["id"]), targetNode, summary.Revision, nil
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

func appendEntityCardProductionReferenceMedia(
	input map[string]any,
	userID string,
	target GenerationTarget,
	nodeID string,
	node map[string]any,
	lookupResource func(resourceID string) (*model.Resource, error),
	lookupAsset func(userID, assetID string) (*model.Asset, error),
) error {
	meta := dependencyMetadata(node)
	assetID := strings.TrimSpace(dependencyString(meta, "characterAssetId"))
	var doc *entityAssetDocument
	if lookupAsset != nil && assetID != "" {
		asset, err := lookupAsset(userID, assetID)
		if err != nil {
			return err
		}
		if asset != nil && asset.Kind == "entity" {
			if parsed, parseErr := parseEntityAssetDocument(asset); parseErr == nil {
				doc = &parsed
			}
		}
	}

	imageResourceIDs := []string{}
	seenImg := map[string]bool{}
	addImgID := func(rid string) {
		rid = strings.TrimSpace(strings.TrimPrefix(rid, "resource:"))
		if rid == "" || seenImg[rid] {
			return
		}
		seenImg[rid] = true
		imageResourceIDs = append(imageResourceIDs, rid)
	}
	var voiceSampleRID string
	hasVoiceKey := false
	if doc != nil {
		if cover := preferredEntityCover(doc.Data.Representations); cover != nil {
			addImgID(cover.ResourceID)
			addImgID(cover.StorageKey)
		}
		for _, rep := range doc.Data.Representations {
			if len(imageResourceIDs) >= 4 {
				break
			}
			addImgID(rep.ResourceID)
			addImgID(rep.StorageKey)
		}
		if normalizeEntityCategory(doc.Category) == "character" && doc.Data.Voice != nil {
			voiceSampleRID = strings.TrimSpace(doc.Data.Voice.SampleResourceID)
			if voiceSampleRID == "" {
				voiceSampleRID = strings.TrimSpace(strings.TrimPrefix(doc.Data.Voice.SampleStorageKey, "resource:"))
			}
			hasVoiceKey = strings.TrimSpace(doc.Data.Voice.VoiceKey) != ""
		}
	}
	if len(imageResourceIDs) == 0 {
		if key := strings.TrimSpace(dependencyString(meta, "storageKey")); strings.HasPrefix(key, "resource:") {
			addImgID(key)
		}
	}

	injectedVoice := false
	if (target.Kind == "audio" || target.Kind == "video") && voiceSampleRID != "" && lookupResource != nil {
		res, err := lookupResource(voiceSampleRID)
		if err != nil {
			return err
		}
		if res != nil && res.UserID == userID && res.Status == model.ResourceStatusReady && strings.HasPrefix(strings.ToLower(res.MimeType), "audio/") {
			list, _ := input["referenceAudios"].([]any)
			input["referenceAudios"] = append(list, map[string]any{
				"id":         nodeID + ":voice",
				"storageKey": "resource:" + res.ID,
				"mimeType":   res.MimeType,
				"durationMs": res.DurationMs,
			})
			injectedVoice = true
		}
	}

	includeImages := target.Kind != "audio" || (!injectedVoice && !hasVoiceKey)
	if includeImages && lookupResource != nil {
		for idx, rid := range imageResourceIDs {
			res, err := lookupResource(rid)
			if err != nil {
				return err
			}
			if res == nil || res.UserID != userID || res.Status != model.ResourceStatusReady || !strings.HasPrefix(strings.ToLower(res.MimeType), "image/") {
				continue
			}
			itemID := nodeID
			if idx > 0 {
				itemID = fmt.Sprintf("%s:rep-%d", nodeID, idx+1)
			}
			list, _ := input["referenceImages"].([]any)
			input["referenceImages"] = append(list, map[string]any{
				"id":         itemID,
				"storageKey": "resource:" + res.ID,
				"mimeType":   res.MimeType,
				"width":      res.Width,
				"height":     res.Height,
			})
		}
	}

	refPrompt := ""
	if doc != nil {
		refPrompt = strings.TrimSpace(compileEntityReferencePrompt(*doc))
	} else {
		refPrompt = strings.TrimSpace(dependencyString(meta, "characterPrompt"))
	}
	if refPrompt != "" {
		existingPrompt, _ := input["prompt"].(string)
		if !strings.Contains(existingPrompt, refPrompt) {
			if strings.TrimSpace(existingPrompt) != "" {
				input["prompt"] = strings.TrimSpace(existingPrompt) + "\n\n" + refPrompt
			} else {
				input["prompt"] = refPrompt
			}
		}
	}
	return nil
}
