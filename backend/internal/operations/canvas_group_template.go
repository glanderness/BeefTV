package operations

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
)

const (
	canvasGroupTemplateSettingPrefix = "canvas_group_templates:"
	maxCanvasGroupTemplatesPerUser   = 200
	maxCanvasGroupTemplateBytes      = 512 * 1024
	maxCanvasGroupTemplatesTotalByte = 16 * 1024 * 1024
)

var canvasGroupTemplateMu sync.Mutex

// CanvasGroupTemplate 描述一条可跨项目复用的画布分组模板（分组框 + 归一化子节点 + 内部连线）。
type CanvasGroupTemplate struct {
	ID              string                    `json:"id"`
	BuiltIn         bool                      `json:"builtIn,omitempty"`
	Title           string                    `json:"title"`
	Description     string                    `json:"description,omitempty"`
	Tags            []string                  `json:"tags,omitempty"`
	NodeCount       int                       `json:"nodeCount"`
	ConnectionCount int                       `json:"connectionCount"`
	RunnableCount   int                       `json:"runnableCount"`
	InputSlotCount  int                       `json:"inputSlotCount,omitempty"`
	InputSlots      []CanvasGroupTemplateSlot `json:"inputSlots,omitempty"`
	CreatedAt       string                    `json:"createdAt"`
	UpdatedAt       string                    `json:"updatedAt"`
	Group           map[string]any            `json:"group"`
	Nodes           []map[string]any          `json:"nodes"`
	Connections     []map[string]any          `json:"connections"`
}

func canvasGroupTemplateSettingKey(userID string) string {
	trimmed := strings.TrimSpace(userID)
	if trimmed == "" {
		trimmed = "owner"
	}
	return canvasGroupTemplateSettingPrefix + trimmed
}

func loadCanvasGroupTemplatesLocked(db *gorm.DB, userID string) ([]CanvasGroupTemplate, error) {
	if db == nil {
		return []CanvasGroupTemplate{}, nil
	}
	var setting model.SystemSetting
	err := db.Where("key = ?", canvasGroupTemplateSettingKey(userID)).First(&setting).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return []CanvasGroupTemplate{}, nil
	}
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(setting.ValueJSON) == "" {
		return []CanvasGroupTemplate{}, nil
	}
	var items []CanvasGroupTemplate
	if err := json.Unmarshal([]byte(setting.ValueJSON), &items); err != nil {
		return nil, fmt.Errorf("解析分组模板失败: %w", err)
	}
	sort.SliceStable(items, func(i, j int) bool {
		return items[i].UpdatedAt > items[j].UpdatedAt
	})
	return items, nil
}

func saveCanvasGroupTemplatesLocked(db *gorm.DB, userID string, items []CanvasGroupTemplate) error {
	if db == nil {
		return errors.New("数据库不可用")
	}
	sort.SliceStable(items, func(i, j int) bool {
		return items[i].UpdatedAt > items[j].UpdatedAt
	})
	encoded, err := json.Marshal(items)
	if err != nil {
		return err
	}
	if len(encoded) > maxCanvasGroupTemplatesTotalByte {
		return InvalidArg("template_storage_full", "分组模板总容量已达上限（16 MB），请清理旧模板后再保存")
	}
	key := canvasGroupTemplateSettingKey(userID)
	var existing model.SystemSetting
	err = db.Where("key = ?", key).First(&existing).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return db.Create(&model.SystemSetting{
			Key:       key,
			ValueJSON: string(encoded),
			UpdatedBy: userID,
		}).Error
	}
	if err != nil {
		return err
	}
	return db.Model(&model.SystemSetting{}).
		Where("key = ?", key).
		Updates(map[string]any{"value_json": string(encoded), "updated_by": userID}).Error
}

// ListCanvasGroupTemplates 返回指定用户的全部分组模板（按更新时间倒序）。
func ListCanvasGroupTemplates(db *gorm.DB, userID string) ([]CanvasGroupTemplate, error) {
	canvasGroupTemplateMu.Lock()
	defer canvasGroupTemplateMu.Unlock()
	return loadCanvasGroupTemplatesLocked(db, userID)
}

// UpsertCanvasGroupTemplate 新增或更新指定用户的分组模板。
func UpsertCanvasGroupTemplate(db *gorm.DB, userID string, input CanvasGroupTemplate) (CanvasGroupTemplate, error) {
	canvasGroupTemplateMu.Lock()
	defer canvasGroupTemplateMu.Unlock()

	normalized, err := normalizeCanvasGroupTemplateInput(input)
	if err != nil {
		return CanvasGroupTemplate{}, err
	}
	items, err := loadCanvasGroupTemplatesLocked(db, userID)
	if err != nil {
		return CanvasGroupTemplate{}, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	replaced := false
	for i := range items {
		if items[i].ID == normalized.ID {
			if normalized.CreatedAt == "" {
				normalized.CreatedAt = items[i].CreatedAt
			}
			normalized.UpdatedAt = now
			items[i] = normalized
			replaced = true
			break
		}
	}
	if !replaced {
		if len(items) >= maxCanvasGroupTemplatesPerUser {
			return CanvasGroupTemplate{}, InvalidArg("template_limit_reached", fmt.Sprintf("分组模板数量已达上限（%d 个）", maxCanvasGroupTemplatesPerUser))
		}
		if normalized.CreatedAt == "" {
			normalized.CreatedAt = now
		}
		normalized.UpdatedAt = now
		items = append([]CanvasGroupTemplate{normalized}, items...)
	}
	if err := saveCanvasGroupTemplatesLocked(db, userID, items); err != nil {
		return CanvasGroupTemplate{}, err
	}
	return normalized, nil
}

// UpdateCanvasGroupTemplateMeta 更新指定分组模板的标题、描述或标签（省略的字段保持原值）。
func UpdateCanvasGroupTemplateMeta(db *gorm.DB, userID, id string, title, description *string, tags []string) (CanvasGroupTemplate, error) {
	canvasGroupTemplateMu.Lock()
	defer canvasGroupTemplateMu.Unlock()

	id = strings.TrimSpace(id)
	if id == "" {
		return CanvasGroupTemplate{}, InvalidArg("invalid_params", "模板 ID 必填")
	}
	items, err := loadCanvasGroupTemplatesLocked(db, userID)
	if err != nil {
		return CanvasGroupTemplate{}, err
	}
	for i := range items {
		if items[i].ID != id {
			continue
		}
		if title != nil {
			if t := strings.TrimSpace(*title); t != "" {
				items[i].Title = t
				if items[i].Group != nil {
					items[i].Group["title"] = t
				}
			}
		}
		if description != nil {
			items[i].Description = strings.TrimSpace(*description)
		}
		if tags != nil {
			items[i].Tags = cleanTemplateTags(tags)
		}
		items[i].UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		if err := saveCanvasGroupTemplatesLocked(db, userID, items); err != nil {
			return CanvasGroupTemplate{}, err
		}
		return items[i], nil
	}
	return CanvasGroupTemplate{}, NotFound("not_found", "未找到指定分组模板")
}

// DeleteCanvasGroupTemplate 删除指定分组模板。
func DeleteCanvasGroupTemplate(db *gorm.DB, userID, id string) error {
	canvasGroupTemplateMu.Lock()
	defer canvasGroupTemplateMu.Unlock()

	id = strings.TrimSpace(id)
	if id == "" {
		return InvalidArg("invalid_params", "模板 ID 必填")
	}
	if FindBuiltinCanvasGroupTemplate(id) != nil {
		return InvalidArg("builtin_template_readonly", "官方内置模板不支持删除")
	}
	items, err := loadCanvasGroupTemplatesLocked(db, userID)
	if err != nil {
		return err
	}
	next := make([]CanvasGroupTemplate, 0, len(items))
	found := false
	for _, item := range items {
		if item.ID == id {
			found = true
			continue
		}
		next = append(next, item)
	}
	if !found {
		return NotFound("not_found", "未找到指定分组模板")
	}
	return saveCanvasGroupTemplatesLocked(db, userID, next)
}

func cleanTemplateTags(tags []string) []string {
	seen := make(map[string]struct{}, len(tags))
	out := make([]string, 0, len(tags))
	for _, tag := range tags {
		t := strings.TrimSpace(tag)
		if t == "" {
			continue
		}
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		out = append(out, t)
		if len(out) >= 8 {
			break
		}
	}
	return out
}

func normalizeCanvasGroupTemplateInput(input CanvasGroupTemplate) (CanvasGroupTemplate, error) {
	if input.Group == nil {
		return CanvasGroupTemplate{}, InvalidArg("invalid_template", "模板缺少分组定义")
	}
	if len(input.Nodes) == 0 {
		return CanvasGroupTemplate{}, InvalidArg("invalid_template", "分组模板至少需要包含 1 个节点")
	}
	rawBytes, err := json.Marshal(input)
	if err != nil {
		return CanvasGroupTemplate{}, InvalidArg("invalid_template", "模板数据序列化失败")
	}
	if len(rawBytes) > maxCanvasGroupTemplateBytes {
		return CanvasGroupTemplate{}, InvalidArg("template_too_large", "单个分组模板不能超过 512 KB，建议勾选清空已生成的成品图/视频后再保存")
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		id = newDerivedNodeID("gtpl")
	}
	if FindBuiltinCanvasGroupTemplate(id) != nil {
		return CanvasGroupTemplate{}, InvalidArg("reserved_template_id", "不能使用官方内置模板保留 ID")
	}
	input.BuiltIn = false
	title := strings.TrimSpace(input.Title)
	if title == "" {
		if gt, _ := input.Group["title"].(string); strings.TrimSpace(gt) != "" {
			title = strings.TrimSpace(gt)
		} else {
			title = "未命名分组模板"
		}
	}
	input.ID = id
	input.Title = title
	input.Description = strings.TrimSpace(input.Description)
	input.Tags = cleanTemplateTags(input.Tags)
	input.Group["title"] = title
	input.NodeCount = len(input.Nodes)
	if input.Connections == nil {
		input.Connections = []map[string]any{}
	}
	input.ConnectionCount = len(input.Connections)
	if input.RunnableCount < 0 {
		input.RunnableCount = 0
	}
	input.InputSlots = sanitizeTemplateInputSlots(input.InputSlots)
	input.InputSlotCount = len(input.InputSlots)
	return input, nil
}

func registerCanvasGroupTemplateOps(r *Registry) {
	params := json.RawMessage(`{
		"type": "object",
		"additionalProperties": false,
		"properties": {
			"action": {"type": "string", "enum": ["list", "save", "insert", "delete"], "description": "分组模板操作：list 列出已保存的分组模板、save 将画布中指定分组存为跨项目模板、insert 将模板实例化插入到目标画布、delete 删除模板"},
			"canvasId": {"type": "string", "description": "画布 ID（save / insert 必填）"},
			"expectedRevision": {"type": "integer", "minimum": 0, "description": "目标画布预期版本（insert 必填）"},
			"regionId": {"type": "string", "description": "要保存为模板的分组节点 ID（save 必填）"},
			"templateId": {"type": "string", "description": "分组模板 ID（insert / delete 必填）"},
			"title": {"type": "string", "description": "模板名称（save 可选，默认使用当前分组标题）"},
			"description": {"type": "string", "description": "模板用途简介（save 可选）"},
			"tags": {"type": "array", "items": {"type": "string"}, "description": "可选标签列表"},
			"clearGeneratedResults": {"type": "boolean", "description": "保存时是否清空已生成的图片/视频/音频结果以保留纯提示词与模型配置骨架（默认 true）"},
			"x": {"type": "number", "description": "插入分组的画布左上角 X 坐标（insert 可选）"},
			"y": {"type": "number", "description": "插入分组的画布左上角 Y 坐标（insert 可选）"}
		},
		"required": ["action"]
	}`)
	r.Register(Op{
		ReplaySafe:      true,
		AssistantCanvas: true,
		ID:              "canvas.group_template.manage",
		Summary:         "管理可跨项目复用的画布分组模板：列出模板、将分组存为模板、插入到任意画布或删除模板",
		Scope:           ScopeCanvas,
		Params:          params,
		Handler:         opCanvasGroupTemplateManage,
	})
}

func opCanvasGroupTemplateManage(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		Action                string   `json:"action"`
		CanvasID              string   `json:"canvasId"`
		ExpectedRevision      *int64   `json:"expectedRevision"`
		RegionID              string   `json:"regionId"`
		TemplateID            string   `json:"templateId"`
		Title                 string   `json:"title"`
		Description           string   `json:"description"`
		Tags                  []string `json:"tags"`
		ClearGeneratedResults *bool    `json:"clearGeneratedResults"`
		X                     *float64 `json:"x"`
		Y                     *float64 `json:"y"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	db := ctx.DB()
	switch args.Action {
	case "list":
		items, err := ListCanvasGroupTemplates(db, ctx.UserID)
		if err != nil {
			return nil, AsError(err)
		}
		summaries := make([]map[string]any, 0, len(items))
		for _, item := range items {
			summaries = append(summaries, map[string]any{
				"id":              item.ID,
				"title":           item.Title,
				"description":     item.Description,
				"tags":            item.Tags,
				"nodeCount":       item.NodeCount,
				"connectionCount": item.ConnectionCount,
				"runnableCount":   item.RunnableCount,
				"inputSlotCount":  len(item.InputSlots),
				"updatedAt":       item.UpdatedAt,
			})
		}
		builtins := BuiltinCanvasGroupTemplates()
		builtinSummaries := make([]map[string]any, 0, len(builtins))
		for _, item := range builtins {
			builtinSummaries = append(builtinSummaries, map[string]any{
				"id":              item.ID,
				"builtIn":         true,
				"title":           item.Title,
				"description":     item.Description,
				"tags":            item.Tags,
				"nodeCount":       item.NodeCount,
				"connectionCount": item.ConnectionCount,
				"runnableCount":   item.RunnableCount,
				"inputSlotCount":  len(item.InputSlots),
				"updatedAt":       item.UpdatedAt,
			})
		}
		return map[string]any{
			"action":           "list",
			"templates":        summaries,
			"count":            len(summaries),
			"builtinTemplates": builtinSummaries,
			"builtinCount":     len(builtinSummaries),
		}, nil

	case "delete":
		if FindBuiltinCanvasGroupTemplate(args.TemplateID) != nil {
			return nil, InvalidArg("builtin_template_readonly", "官方内置模板不支持删除")
		}
		if err := DeleteCanvasGroupTemplate(db, ctx.UserID, args.TemplateID); err != nil {
			return nil, err
		}
		return map[string]any{"action": "delete", "templateId": strings.TrimSpace(args.TemplateID), "deleted": true}, nil

	case "save":
		if strings.TrimSpace(args.CanvasID) == "" || strings.TrimSpace(args.RegionID) == "" {
			return nil, InvalidArg("invalid_params", "save 操作需要提供 canvasId 和 regionId")
		}
		docRaw, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
		if err != nil {
			return nil, mapDomainError(err)
		}
		var doc map[string]any
		if err := json.Unmarshal(docRaw, &doc); err != nil {
			return nil, AsError(err)
		}
		clearGenerated := true
		if args.ClearGeneratedResults != nil {
			clearGenerated = *args.ClearGeneratedResults
		}
		tpl, err := extractTemplateFromCanvasDoc(doc, strings.TrimSpace(args.RegionID), args.Title, args.Description, args.Tags, clearGenerated)
		if err != nil {
			return nil, err
		}
		saved, err := UpsertCanvasGroupTemplate(db, ctx.UserID, tpl)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"action":          "save",
			"templateId":      saved.ID,
			"title":           saved.Title,
			"nodeCount":       saved.NodeCount,
			"connectionCount": saved.ConnectionCount,
			"runnableCount":   saved.RunnableCount,
			"inputSlotCount":  saved.InputSlotCount,
		}, nil

	case "insert":
		if strings.TrimSpace(args.CanvasID) == "" || args.ExpectedRevision == nil || *args.ExpectedRevision < 0 || strings.TrimSpace(args.TemplateID) == "" {
			return nil, InvalidArg("invalid_params", "insert 操作需要提供 canvasId、expectedRevision 和 templateId")
		}
		items, err := ListCanvasGroupTemplates(db, ctx.UserID)
		if err != nil {
			return nil, AsError(err)
		}
		var target *CanvasGroupTemplate
		for i := range items {
			if items[i].ID == strings.TrimSpace(args.TemplateID) {
				target = &items[i]
				break
			}
		}
		if target == nil {
			target = FindBuiltinCanvasGroupTemplate(args.TemplateID)
		}
		if target == nil {
			return nil, NotFound("not_found", "未找到指定分组模板")
		}
		docRaw, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
		if err != nil {
			return nil, mapDomainError(err)
		}
		var doc map[string]any
		if err := json.Unmarshal(docRaw, &doc); err != nil {
			return nil, AsError(err)
		}
		originX, originY := resolveTemplateInsertOrigin(canvasNodes(doc), target.InputSlots, args.X, args.Y)
		newGroup, newChildren, newSlots, newConns := instantiateTemplateWithSlotsForCanvas(*target, originX, originY)
		nodes := canvasNodes(doc)
		nodes = append(nodes, newGroup)
		for _, slotNode := range newSlots {
			nodes = append(nodes, slotNode)
		}
		for _, child := range newChildren {
			nodes = append(nodes, child)
		}
		doc["nodes"] = nodes
		conns := canvasConnections(doc)
		for _, conn := range newConns {
			conns = append(conns, conn)
		}
		doc["connections"] = conns
		encoded, err := json.Marshal(doc)
		if err != nil {
			return nil, AsError(err)
		}
		summary, _, err := ctx.Domain.CommitUserCanvasDocument(ctx.UserID, args.CanvasID, *args.ExpectedRevision, encoded)
		if err != nil {
			return nil, mapDomainError(err)
		}
		childIDs := make([]string, 0, len(newChildren))
		for _, child := range newChildren {
			if id, _ := child["id"].(string); id != "" {
				childIDs = append(childIDs, id)
			}
		}
		slotIDs := make([]string, 0, len(newSlots))
		for _, slotNode := range newSlots {
			if id, _ := slotNode["id"].(string); id != "" {
				slotIDs = append(slotIDs, id)
			}
		}
		return map[string]any{
			"action":          "insert",
			"canvasId":        args.CanvasID,
			"revision":        summary.Revision,
			"templateId":      target.ID,
			"regionId":        newGroup["id"],
			"childIds":        childIDs,
			"slotNodeIds":     slotIDs,
			"connectionCount": len(newConns),
		}, nil

	default:
		return nil, InvalidArg("invalid_action", "action 必须是 list / save / insert / delete")
	}
}

func cloneMapJSON(src map[string]any) map[string]any {
	raw, err := json.Marshal(src)
	if err != nil {
		return map[string]any{}
	}
	var dst map[string]any
	if err := json.Unmarshal(raw, &dst); err != nil {
		return map[string]any{}
	}
	return dst
}

func extractTemplateFromCanvasDoc(doc map[string]any, regionID, titleOverride, description string, tags []string, clearGenerated bool) (CanvasGroupTemplate, error) {
	nodes := canvasNodes(doc)
	var region map[string]any
	children := make([]map[string]any, 0)
	childIDSet := make(map[string]struct{})
	for _, item := range nodes {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		id, _ := m["id"].(string)
		if id == regionID {
			region = m
			continue
		}
		if pid, _ := m["parentId"].(string); pid == regionID {
			children = append(children, m)
			childIDSet[id] = struct{}{}
		}
	}
	if region == nil {
		return CanvasGroupTemplate{}, NotFound("region_not_found", "画布中未找到指定分组")
	}
	if t, _ := region["type"].(string); t != "frame" {
		return CanvasGroupTemplate{}, InvalidArg("not_a_group", "目标节点不是分组")
	}
	if len(children) == 0 {
		return CanvasGroupTemplate{}, InvalidArg("empty_group", "分组内没有节点，无法保存为模板")
	}
	gx, gy := nodePos(region)
	groupCopy := cloneMapJSON(region)
	groupCopy["position"] = map[string]any{"x": 0.0, "y": 0.0}
	if meta, ok := groupCopy["metadata"].(map[string]any); ok {
		if frameMeta, ok := meta["frame"].(map[string]any); ok {
			frameMeta["collapsed"] = false
			if ew := regionFloat(frameMeta["expandedWidth"], 0); ew > 0 {
				groupCopy["width"] = ew
			}
			if eh := regionFloat(frameMeta["expandedHeight"], 0); eh > 0 {
				groupCopy["height"] = eh
			}
		}
		delete(meta, "folder")
	}

	normChildren := make([]map[string]any, 0, len(children))
	runnableCount := 0
	for _, child := range children {
		c := cloneMapJSON(child)
		cx, cy := nodePos(child)
		c["position"] = map[string]any{"x": math.Round(cx - gx), "y": math.Round(cy - gy)}
		c["parentId"] = regionID
		if clearGenerated {
			stripGeneratedNodeOutputs(c)
		}
		if isTemplateNodeRunnable(c) {
			runnableCount++
		}
		normChildren = append(normChildren, c)
	}

	allConns := canvasConnections(doc)
	normConns := make([]map[string]any, 0)
	for _, item := range allConns {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		fromID, _ := m["fromNodeId"].(string)
		toID, _ := m["toNodeId"].(string)
		if _, okFrom := childIDSet[fromID]; !okFrom {
			continue
		}
		if _, okTo := childIDSet[toID]; !okTo {
			continue
		}
		normConns = append(normConns, cloneMapJSON(m))
	}
	inputSlots, boundaryConns, slotIDByOld := collectExternalInputSlots(nodes, allConns, childIDSet, gx, gy)
	normConns = append(normConns, boundaryConns...)
	if len(slotIDByOld) > 0 {
		for _, child := range normChildren {
			remapTemplateNodeReferences(child, slotIDByOld, false)
		}
	}

	title := strings.TrimSpace(titleOverride)
	if title == "" {
		if gt, _ := region["title"].(string); strings.TrimSpace(gt) != "" {
			title = strings.TrimSpace(gt)
		} else {
			title = "未命名分组模板"
		}
	}
	return CanvasGroupTemplate{
		Title:           title,
		Description:     strings.TrimSpace(description),
		Tags:            cleanTemplateTags(tags),
		NodeCount:       len(normChildren),
		ConnectionCount: len(normConns),
		RunnableCount:   runnableCount,
		InputSlotCount:  len(inputSlots),
		InputSlots:      inputSlots,
		Group:           groupCopy,
		Nodes:           normChildren,
		Connections:     normConns,
	}, nil
}

func stripGeneratedNodeOutputs(node map[string]any) {
	nodeType, _ := node["type"].(string)
	if nodeType != "image" && nodeType != "video" && nodeType != "audio" {
		return
	}
	meta, ok := node["metadata"].(map[string]any)
	if !ok {
		return
	}
	origin, _ := meta["resultOrigin"].(string)
	if origin == "upload" || origin == "library" || origin == "imported" {
		return
	}
	delete(meta, "content")
	delete(meta, "storageKey")
	delete(meta, "taskId")
	delete(meta, "status")
	delete(meta, "taskStatus")
	delete(meta, "taskStage")
	delete(meta, "taskProgress")
	delete(meta, "taskOutcome")
	delete(meta, "taskUpdatedAt")
	delete(meta, "taskCompletedAt")
	delete(meta, "taskFailureDiagnostics")
	delete(meta, "error")
	delete(meta, "errorMessage")
	delete(meta, "errorDetails")
	delete(meta, "imageHistory")
	delete(meta, "videoPreview")
	delete(meta, "previewContent")
	delete(meta, "previewStorageKey")
	delete(meta, "videoPreviewUrl")
	delete(meta, "videoPreviewStorageKey")
	delete(meta, "resultOrigin")
	delete(meta, "generationSubmissionState")
	delete(meta, "generationErrorCode")
	delete(meta, "boundEntityVersions")
	delete(meta, "videoDraftTaskId")
	delete(meta, "providerAsset")
	delete(meta, "externalAssetReferences")
}

func isTemplateNodeRunnable(node map[string]any) bool {
	nodeType, _ := node["type"].(string)
	if nodeType != "image" && nodeType != "video" && nodeType != "audio" {
		return false
	}
	meta, _ := node["metadata"].(map[string]any)
	if meta == nil {
		return false
	}
	origin, _ := meta["resultOrigin"].(string)
	if origin == "upload" || origin == "library" || origin == "imported" {
		return false
	}
	if prompt, _ := meta["prompt"].(string); strings.TrimSpace(prompt) != "" {
		return true
	}
	if composer, _ := meta["composerContent"].(string); strings.TrimSpace(composer) != "" {
		return true
	}
	return false
}

func resolveTemplateInsertOrigin(existingNodes []any, slots []CanvasGroupTemplateSlot, xOverride, yOverride *float64) (float64, float64) {
	if xOverride != nil && yOverride != nil {
		return *xOverride, *yOverride
	}
	leftPadding := 0.0
	topPadding := 0.0
	for _, slot := range slots {
		if slot.OffsetX < 0 && -slot.OffsetX > leftPadding {
			leftPadding = -slot.OffsetX
		}
		if slot.OffsetY < 0 && -slot.OffsetY > topPadding {
			topPadding = -slot.OffsetY
		}
	}
	if len(existingNodes) == 0 {
		return math.Round(120 + leftPadding), math.Round(120 + topPadding)
	}
	maxRight := 0.0
	minTop := math.MaxFloat64
	found := false
	for _, item := range existingNodes {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		x, y := nodePos(m)
		w := regionFloat(m["width"], 300)
		if !found || x+w > maxRight {
			maxRight = x + w
		}
		if !found || y < minTop {
			minTop = y
		}
		found = true
	}
	if !found {
		return math.Round(120 + leftPadding), math.Round(120 + topPadding)
	}
	originX := math.Round(maxRight + 120 + leftPadding)
	originY := math.Round(minTop)
	if originY+topPadding < 120 {
		originY = math.Round(120 + topPadding)
	} else if topPadding > 0 {
		originY = math.Round(originY + topPadding)
	}
	return originX, originY
}

func instantiateTemplateWithSlotsForCanvas(tpl CanvasGroupTemplate, originX, originY float64) (map[string]any, []map[string]any, []map[string]any, []map[string]any) {
	newGroupID := newDerivedNodeID("group")
	idMap := make(map[string]string, len(tpl.Nodes)+len(tpl.InputSlots)+1)
	if oldGroupID, _ := tpl.Group["id"].(string); oldGroupID != "" {
		idMap[oldGroupID] = newGroupID
	}
	for _, child := range tpl.Nodes {
		if oldID, _ := child["id"].(string); oldID != "" {
			idMap[oldID] = newDerivedNodeID("node")
		}
	}
	slotNodes, slotIDMap := buildTemplateSlotNodes(tpl.InputSlots, originX, originY)
	for slotID, newID := range slotIDMap {
		idMap[slotID] = newID
	}

	group := cloneMapJSON(tpl.Group)
	group["id"] = newGroupID
	group["title"] = tpl.Title
	group["position"] = map[string]any{"x": originX, "y": originY}
	if meta, ok := group["metadata"].(map[string]any); ok {
		if frameMeta, ok := meta["frame"].(map[string]any); ok {
			frameMeta["collapsed"] = false
		}
	}

	children := make([]map[string]any, 0, len(tpl.Nodes))
	for _, child := range tpl.Nodes {
		c := cloneMapJSON(child)
		oldID, _ := child["id"].(string)
		newID := idMap[oldID]
		if newID == "" {
			newID = newDerivedNodeID("node")
		}
		c["id"] = newID
		c["parentId"] = newGroupID
		cx, cy := nodePos(child)
		c["position"] = map[string]any{"x": math.Round(originX + cx), "y": math.Round(originY + cy)}
		remapTemplateNodeReferences(c, idMap, true)
		children = append(children, c)
	}

	conns := make([]map[string]any, 0, len(tpl.Connections))
	for _, conn := range tpl.Connections {
		fromOld, _ := conn["fromNodeId"].(string)
		toOld, _ := conn["toNodeId"].(string)
		fromNew := idMap[fromOld]
		toNew := idMap[toOld]
		if fromNew == "" || toNew == "" {
			continue
		}
		c := cloneMapJSON(conn)
		c["id"] = newDerivedNodeID("conn")
		c["fromNodeId"] = fromNew
		c["toNodeId"] = toNew
		conns = append(conns, c)
	}
	return group, children, slotNodes, conns
}
