package operations

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/taskbinding"
)

const maxEntityCardRepresentations = 8

// AssetUpserter 是 Domain 可选实现的素材写入接口，由 canvas_bridge 绑定当前事务提供。
type AssetUpserter interface {
	UpsertUserAsset(userID string, raw json.RawMessage) (canvas.UserDataSummary, error)
}

type assetUpserterWithOptions interface {
	UpsertUserAssetWithOptions(userID string, raw json.RawMessage, opts canvas.UpsertUserAssetOptions) (canvas.UserDataSummary, error)
}

func registerAssetEntityOps(r *Registry) {
	r.Register(Op{
		ReplaySafe:      true,
		AssistantCanvas: true,
		ID:              "asset.entity.upsert",
		Summary:         "创建/更新主体卡（防 AI 误改保护/多图/音色/自动同步画布）",
		Scope:           ScopeCanvas,
		Params:          json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{"id":{"type":"string"},"category":{"type":"string","enum":["character","environment","prop"]},"title":{"type":"string"},"folderId":{"type":"string"},"source":{"type":"string"},"definition":{"type":"object"},"representations":{"type":"array","maxItems":8,"items":{"type":"object","additionalProperties":false,"properties":{"id":{"type":"string"},"resourceId":{"type":"string"},"url":{"type":"string"},"role":{"type":"string"},"label":{"type":"string"},"notes":{"type":"string"},"width":{"type":"integer","minimum":0},"height":{"type":"integer","minimum":0}}}},"appendRepresentations":{"type":"boolean"},"voice":{"type":"object","additionalProperties":false,"properties":{"profileId":{"type":"string"},"voiceKey":{"type":"string"},"voiceName":{"type":"string"},"provider":{"type":"string"},"language":{"type":"string"},"voiceAge":{"type":"string"},"timbre":{"type":"string"},"sampleResourceId":{"type":"string"},"sampleUrl":{"type":"string"},"instructions":{"type":"string"}}},"tags":{"type":"array","items":{"type":"string"}},"projectName":{"type":"string"},"note":{"type":"string"},"expectedVersion":{"type":"integer","minimum":1},"locked":{"type":"boolean"},"projectExclusive":{"type":"boolean"},"unlockAndRelock":{"type":"boolean"},"forceOverwrite":{"type":"boolean"},"changeReason":{"type":"string"},"canvasId":{"type":"string"},"expectedRevision":{"type":"integer","minimum":0},"placeOnCanvas":{"type":"boolean"},"nodeId":{"type":"string"}}}`),
		Handler:         opAssetEntityUpsert,
	})
}

type entityUpsertRepInput struct {
	ID         string `json:"id"`
	ResourceID string `json:"resourceId"`
	URL        string `json:"url"`
	Role       string `json:"role"`
	Label      string `json:"label"`
	Notes      string `json:"notes"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
}

type entityUpsertVoiceInput struct {
	ProfileID        *string `json:"profileId"`
	VoiceKey         *string `json:"voiceKey"`
	VoiceName        *string `json:"voiceName"`
	Provider         *string `json:"provider"`
	Language         *string `json:"language"`
	VoiceAge         *string `json:"voiceAge"`
	Timbre           *string `json:"timbre"`
	SampleResourceID *string `json:"sampleResourceId"`
	SampleURL        *string `json:"sampleUrl"`
	Instructions     *string `json:"instructions"`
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
	Version          int                    `json:"version,omitempty"`
	Locked           bool                   `json:"locked,omitempty"`
	LockedAt         string                 `json:"lockedAt,omitempty"`
	ProjectExclusive bool                   `json:"projectExclusive,omitempty"`
	LastChangeNote   string                 `json:"lastChangeNote,omitempty"`
	Definition       map[string]any         `json:"definition"`
	Representations  []entityRepresentation `json:"representations,omitempty"`
	Voice            *entityVoiceBinding    `json:"voice,omitempty"`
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
	ProfileID        string `json:"profileId,omitempty"`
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
		FolderID              *string                 `json:"folderId"`
		Source                *string                 `json:"source"`
		Definition            map[string]any          `json:"definition"`
		Representations       *[]entityUpsertRepInput `json:"representations"`
		AppendRepresentations bool                    `json:"appendRepresentations"`
		Voice                 *entityUpsertVoiceInput `json:"voice"`
		Tags                  *[]string               `json:"tags"`
		ProjectName           *string                 `json:"projectName"`
		Note                  *string                 `json:"note"`
		ExpectedVersion       *int                    `json:"expectedVersion"`
		Locked                *bool                   `json:"locked"`
		ProjectExclusive      *bool                   `json:"projectExclusive"`
		UnlockAndRelock       bool                    `json:"unlockAndRelock"`
		ForceOverwrite        bool                    `json:"forceOverwrite"`
		ChangeReason          *string                 `json:"changeReason"`
		CanvasID              string                  `json:"canvasId"`
		ExpectedRevision      *int64                  `json:"expectedRevision"`
		PlaceOnCanvas         bool                    `json:"placeOnCanvas"`
		NodeID                string                  `json:"nodeId"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}

	if (args.UnlockAndRelock || args.ForceOverwrite) && ctx.Caller.Kind != CallerManual {
		return nil, Conflict("entity_card_locked", "自动化助手与外部客户端不可使用人工解锁重锁或强制覆盖保存", map[string]any{"locked": true})
	}
	canvasID := strings.TrimSpace(args.CanvasID)
	if canvasID == "" {
		canvasID = strings.TrimSpace(ctx.TurnCanvasID)
	}
	if args.PlaceOnCanvas {
		if canvasID == "" {
			return nil, InvalidArg("invalid_params", "placeOnCanvas 为 true 时必须提供 canvasId")
		}
		if args.ExpectedRevision == nil || *args.ExpectedRevision < 0 {
			return nil, InvalidArg("invalid_params", "placeOnCanvas 为 true 时必须提供 expectedRevision（请先从 canvas.get 读取当前 revision）")
		}
	}

	now := time.Now().UTC().Format(time.RFC3339Nano)
	id := strings.TrimSpace(args.ID)
	var existingModel *model.Asset
	var existingDoc *entityAssetDocument
	var existingRaw map[string]any
	if id != "" {
		existing, err := ctx.Domain.OwnedAsset(ctx.UserID, id)
		if err != nil {
			var bindErr *taskbinding.Error
			if errors.As(err, &bindErr) && bindErr.Status == 412 && bindErr.Reason == "output_not_ready" {
				if args.ExpectedVersion != nil {
					return nil, Conflict("entity_version_conflict", fmt.Sprintf("主体卡「%s」不存在或已被删除，无法保存覆盖", id), map[string]any{"currentVersion": 0})
				}
				if ctx.Caller.Kind != CallerManual {
					return nil, NotFound("asset_not_found", "指定主体卡不存在: "+id)
				}
				// Allow manual UI creates to pass a stable client-generated ID (idempotent create).
				existing = nil
			} else {
				return nil, mapDomainError(err)
			}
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
			var rawMap map[string]any
			if err := json.Unmarshal([]byte(existing.PayloadJSON), &rawMap); err == nil && rawMap != nil {
				existingRaw = rawMap
			}
			existingModel = existing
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

	// Build allowed resource scope set when running under a canvas-restricted AssistantScope.
	restrictedResources, err := canvasScopedAllowedResources(ctx, canvasID, existingModel)
	if err != nil {
		return nil, err
	}

	definition := map[string]any{}
	if existingDoc != nil && existingDoc.Data.Definition != nil {
		for k, v := range existingDoc.Data.Definition {
			definition[k] = v
		}
	}
	applyNormalizedEntityDefinition(definition, args.Definition)
	if category == string(model.AssetCategoryCharacter) {
		canonicalizeCharacterAppearance(definition)
	}

	var reps []entityRepresentation
	if existingDoc != nil {
		reps = append(reps, existingDoc.Data.Representations...)
	}
	if args.Representations != nil {
		incoming, err := buildValidatedEntityRepresentations(ctx, *args.Representations, reps, restrictedResources)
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
	var existingVoiceRaw map[string]any
	if existingRaw != nil {
		if dataMap, ok := existingRaw["data"].(map[string]any); ok {
			if vm, ok := dataMap["voice"].(map[string]any); ok {
				existingVoiceRaw = vm
			}
		}
	}
	if existingDoc != nil && category == "character" {
		voice = existingDoc.Data.Voice
	}
	if args.Voice != nil {
		if category != "character" {
			return nil, InvalidArg("voice_not_supported", "只有角色卡（character）支持绑定音色")
		}
		builtVoice, err := buildValidatedEntityVoice(ctx, args.Voice, voice, restrictedResources)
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
	if ctx.Caller.Kind == CallerManual {
		source = "主体卡"
		meta["savedToLibrary"] = true
	}
	if args.Source != nil && strings.TrimSpace(*args.Source) != "" && existingDoc == nil {
		source = strings.TrimSpace(*args.Source)
	}
	prevVersion := 0
	wasLocked := false
	lockedAt := ""
	projectExclusive := false
	lastChangeNote := ""
	if existingDoc != nil {
		prevVersion = normalizeEntityVersion(existingDoc.Data.Version)
		wasLocked = existingDoc.Data.Locked
		lockedAt = strings.TrimSpace(existingDoc.Data.LockedAt)
		projectExclusive = existingDoc.Data.ProjectExclusive
		lastChangeNote = strings.TrimSpace(existingDoc.Data.LastChangeNote)
		if strings.TrimSpace(existingDoc.CreatedAt) != "" {
			createdAt = existingDoc.CreatedAt
		}
		if strings.TrimSpace(existingDoc.Source) != "" {
			source = existingDoc.Source
		}
	}
	if args.ExpectedVersion != nil {
		if existingDoc == nil {
			return nil, Conflict("entity_version_conflict", fmt.Sprintf("主体卡「%s」不存在或已被删除，无法保存覆盖", id), map[string]any{"currentVersion": 0})
		}
		if !args.ForceOverwrite && *args.ExpectedVersion != prevVersion {
			return nil, Conflict("entity_version_conflict", fmt.Sprintf("主体卡「%s」刚在其他地方更新过，请先刷新最新内容后再修改", existingDoc.Title), map[string]any{"currentVersion": prevVersion, "asset": sanitizeForClient(existingRaw)})
		}
	}
	nextLocked := wasLocked
	if args.Locked != nil {
		nextLocked = *args.Locked
	}
	nextProjectExclusive := projectExclusive
	if args.ProjectExclusive != nil {
		nextProjectExclusive = *args.ProjectExclusive
	}
	changeReason := ""
	if args.ChangeReason != nil {
		changeReason = strings.TrimSpace(*args.ChangeReason)
	}
	if changeReason != "" {
		lastChangeNote = changeReason
	}

	probeDoc := entityAssetDocument{
		Category: category,
		Title:    title,
		Data:     entityAssetPayloadData{Definition: definition, Representations: reps, Voice: voice},
	}
	coreChanged := existingDoc == nil || entityDocContentSignature(*existingDoc) != entityDocContentSignature(probeDoc)
	exclusiveChanged := existingDoc != nil && nextProjectExclusive != projectExclusive
	allowAtomicRelock := wasLocked && nextLocked && ctx.Caller.Kind == CallerManual && (coreChanged || exclusiveChanged)

	if wasLocked && ctx.Caller.Kind != CallerManual && (!nextLocked || coreChanged || exclusiveChanged) {
		return nil, Conflict("entity_card_locked", fmt.Sprintf("主体卡「%s」已开启防 AI 误改保护，请先征得用户同意或在角色卡「资产管理」中开启「允许 AI 助手自动修改」后再试", existingDoc.Title), map[string]any{"currentVersion": prevVersion, "locked": true})
	}
	if canvasID != "" && !(wasLocked && nextLocked) {
		needCanvasID := strings.TrimSpace(stringFieldFromMap(meta, "canvasId")) == ""
		needProjectID := strings.TrimSpace(stringFieldFromMap(meta, "projectId")) == ""
		if needCanvasID || needProjectID {
			if rawCanvas, canvasErr := ctx.Domain.UserCanvasProject(ctx.UserID, canvasID); canvasErr == nil && len(rawCanvas) > 0 {
				if needCanvasID {
					meta["canvasId"] = canvasID
				}
				if needProjectID {
					var header struct {
						ProjectID string `json:"projectId"`
					}
					if json.Unmarshal(rawCanvas, &header) == nil && strings.TrimSpace(header.ProjectID) != "" {
						meta["projectId"] = strings.TrimSpace(header.ProjectID)
					}
				}
			}
		}
	}

	nextVersion := 1
	versionBumped := false
	if existingDoc != nil {
		nextVersion = prevVersion
		if coreChanged {
			nextVersion = prevVersion + 1
			versionBumped = true
		}
	}
	if nextLocked && !wasLocked {
		lockedAt = now
	} else if !nextLocked {
		lockedAt = ""
	}

	doc := entityAssetDocument{
		ID:       id,
		Kind:     "entity",
		Category: category,
		Title:    title,
		CoverURL: coverURL,
		Tags:     tags,
		Source:   source,
		Note:     note,
		Metadata: meta,
		Data: entityAssetPayloadData{
			Version:          nextVersion,
			Locked:           nextLocked,
			LockedAt:         lockedAt,
			ProjectExclusive: nextProjectExclusive,
			LastChangeNote:   lastChangeNote,
			Definition:       definition,
			Representations:  reps,
			Voice:            voice,
		},
		CreatedAt: createdAt,
		UpdatedAt: now,
	}
	if len(doc.Metadata) == 0 {
		doc.Metadata = nil
	}

	// Merge onto existing raw payload map so folderId, status, voice.profileId,
	// and any unknown extension fields are preserved losslessly across updates.
	mergedPayload := buildMergedEntityPayloadMap(existingRaw, existingModel, existingVoiceRaw, doc, args.Voice != nil)
	if args.FolderID != nil {
		if trimmedFolder := strings.TrimSpace(*args.FolderID); trimmedFolder != "" {
			mergedPayload["folderId"] = trimmedFolder
		} else {
			delete(mergedPayload, "folderId")
		}
	}
	encoded, err := json.Marshal(mergedPayload)
	if err != nil {
		return nil, AsError(err)
	}
	if allowAtomicRelock {
		optUpserter, hasOpts := ctx.Domain.(assetUpserterWithOptions)
		if !hasOpts || optUpserter == nil {
			return nil, newError(CodeInternal, "asset_upsert_unavailable", "当前工作区不支持原子解锁重锁保存", nil)
		}
		if _, err := optUpserter.UpsertUserAssetWithOptions(ctx.UserID, encoded, canvas.UpsertUserAssetOptions{AllowAtomicRelock: true}); err != nil {
			return nil, mapDomainError(err)
		}
	} else {
		if _, err := upserter.UpsertUserAsset(ctx.UserID, encoded); err != nil {
			return nil, mapDomainError(err)
		}
	}

	out := map[string]any{
		"assetId":             doc.ID,
		"category":            doc.Category,
		"title":               doc.Title,
		"created":             existingDoc == nil,
		"version":             nextVersion,
		"versionLabel":        entityVersionLabel(nextVersion),
		"previousVersion":     prevVersion,
		"versionBumped":       versionBumped,
		"locked":              nextLocked,
		"projectExclusive":    nextProjectExclusive,
		"representationCount": len(doc.Data.Representations),
		"hasVoice":            entityVoiceHasBinding(doc.Category, doc.Data.Voice),
		"asset":               sanitizeForClient(mergedPayload),
	}

	if args.PlaceOnCanvas {
		nodeID, node, revision, nodeCreated, err := placeOrUpdateEntityOnCanvas(ctx, canvasID, *args.ExpectedRevision, strings.TrimSpace(args.NodeID), doc)
		if err != nil {
			return nil, err
		}
		out["canvasId"] = canvasID
		out["nodeId"] = nodeID
		out["node"] = node
		out["revision"] = revision
		out["placedOnCanvas"] = true
		out["nodeCreated"] = nodeCreated
	} else if canvasID != "" && existingDoc != nil {
		if syncedCount, revision, syncErr := syncExistingEntityNodesOnCanvas(ctx, canvasID, doc); syncErr != nil {
			out["canvasSyncError"] = syncErr.Error()
		} else if syncedCount > 0 {
			out["canvasId"] = canvasID
			out["revision"] = revision
			out["syncedNodeCount"] = syncedCount
		}
	}

	return out, nil
}

// canvasScopedAllowedResources returns nil when caller has workspace-wide resource access
// (manual UI, external MCP, full-access assistant) and returns the set of resource IDs
// authorized on the current canvas / existing entity when restricted to canvas mode.
func canvasScopedAllowedResources(ctx *Context, canvasID string, existingModel *model.Asset) (map[string]bool, error) {
	if ctx == nil || ctx.Caller.Scope == nil {
		return nil, nil
	}
	probeFull := Op{ID: "canvas.create", Scope: ScopeCanvas, NoTurnCanvas: true}
	if ctx.Caller.Scope.Allows(&probeFull, json.RawMessage(`{}`)) == nil {
		return nil, nil
	}
	allowed := map[string]bool{}
	if strings.TrimSpace(canvasID) != "" {
		rawCanvas, err := ctx.Domain.UserCanvasProject(ctx.UserID, canvasID)
		if err != nil {
			return nil, mapDomainError(err)
		}
		refs := map[string]struct{}{}
		_ = assets.CollectOwnedDocumentReferences(string(rawCanvas), refs)
		for rid := range refs {
			allowed[rid] = true
		}
	}
	if existingModel != nil {
		refs := map[string]struct{}{}
		_ = assets.CollectOwnedDocumentReferences(existingModel.PayloadJSON, refs)
		for rid := range refs {
			allowed[rid] = true
		}
	}
	return allowed, nil
}

func isEmptyEntitySlice(val any) bool {
	switch s := val.(type) {
	case []string:
		return len(s) == 0
	case []any:
		return len(s) == 0
	default:
		return false
	}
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
	doc.Data.Version = normalizeEntityVersion(doc.Data.Version)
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

type entityDefinitionAliasGroup struct {
	canonical string
	aliases   []string
}

var entityDefinitionAliasGroups = []entityDefinitionAliasGroup{
	{canonical: "role", aliases: []string{"身份", "角色定位", "定位"}},
	{canonical: "appearance", aliases: []string{"外貌", "外貌特征", "脸型", "发型", "五官"}},
	{canonical: "physique", aliases: []string{"体型", "身材", "年龄"}},
	{canonical: "clothing", aliases: []string{"服装", "穿搭", "服饰"}},
	{canonical: "personality", aliases: []string{"性格", "气质"}},
	{canonical: "props", aliases: []string{"配饰", "道具", "随身物品"}},
	{canonical: "description", aliases: []string{"外观", "空间", "陈设", "描述", "类型"}},
	{canonical: "lighting", aliases: []string{"光源", "光影", "打光"}},
	{canonical: "atmosphere", aliases: []string{"氛围", "窗外", "环境"}},
	{canonical: "architecture", aliases: []string{"家具", "结构", "建筑"}},
	{canonical: "material", aliases: []string{"材质", "质感"}},
	{canonical: "sizeScale", aliases: []string{"尺寸", "比例"}},
	{canonical: "usage", aliases: []string{"状态", "摆放", "用途", "剧情功能"}},
	{canonical: "consistencyPrompt", aliases: []string{"一致性", "禁忌", "色彩规范"}},
}

func canonicalizeCharacterAppearance(definition map[string]any) {
	if len(definition) == 0 {
		return
	}
	appearance, _ := definition["appearance"].(string)
	appearance = strings.TrimSpace(appearance)
	consistency, _ := definition["consistencyPrompt"].(string)
	consistency = strings.TrimSpace(consistency)
	if appearance != "" {
		if consistency == "" {
			definition["consistencyPrompt"] = appearance
		} else if !strings.Contains(consistency, appearance) {
			definition["consistencyPrompt"] = consistency + "；" + appearance
		}
	}
	delete(definition, "appearance")
}

func applyNormalizedEntityDefinition(definition map[string]any, incoming map[string]any) {
	if len(incoming) == 0 {
		return
	}
	aliasToCanonical := make(map[string]string, 48)
	canonicalSet := make(map[string]struct{}, len(entityDefinitionAliasGroups))
	for _, group := range entityDefinitionAliasGroups {
		canonicalSet[group.canonical] = struct{}{}
		for _, alias := range group.aliases {
			aliasToCanonical[alias] = group.canonical
		}
	}

	cleaned := make(map[string]any, len(incoming))
	for rawKey, val := range incoming {
		key := strings.TrimSpace(rawKey)
		if key == "" {
			continue
		}
		cleaned[key] = val
		if _, isCanonical := canonicalSet[key]; isCanonical {
			continue
		}
		if _, isAlias := aliasToCanonical[key]; isAlias {
			continue
		}
		if val == nil || isEmptyEntitySlice(val) {
			delete(definition, key)
			continue
		}
		if s, ok := val.(string); ok {
			if trimmed := strings.TrimSpace(s); trimmed == "" {
				delete(definition, key)
			} else {
				definition[key] = trimmed
			}
			continue
		}
		definition[key] = val
	}

	for _, group := range entityDefinitionAliasGroups {
		if explicit, hasCanonical := cleaned[group.canonical]; hasCanonical {
			for _, alias := range group.aliases {
				delete(definition, alias)
			}
			if explicit == nil || isEmptyEntitySlice(explicit) {
				delete(definition, group.canonical)
			} else if s, ok := explicit.(string); ok {
				if trimmed := strings.TrimSpace(s); trimmed == "" {
					delete(definition, group.canonical)
				} else {
					definition[group.canonical] = trimmed
				}
			} else {
				definition[group.canonical] = explicit
			}
			continue
		}

		sawAlias := false
		parts := make([]string, 0, len(group.aliases))
		seenPart := make(map[string]struct{}, len(group.aliases))
		for _, alias := range group.aliases {
			val, ok := cleaned[alias]
			if !ok {
				continue
			}
			sawAlias = true
			if s, isStr := val.(string); isStr {
				if trimmed := strings.TrimSpace(s); trimmed != "" {
					if _, dup := seenPart[trimmed]; !dup {
						seenPart[trimmed] = struct{}{}
						parts = append(parts, trimmed)
					}
				}
			}
		}
		if !sawAlias {
			continue
		}
		for _, alias := range group.aliases {
			delete(definition, alias)
		}
		if len(parts) > 0 {
			definition[group.canonical] = strings.Join(parts, "；")
		} else {
			delete(definition, group.canonical)
		}
	}
}

func stringFieldFromMap(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	s, _ := m[key].(string)
	return s
}
