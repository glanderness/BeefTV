package operations

import (
	"encoding/json"
	"strings"
)

type ProjectDramaUpsertInput struct {
	ProjectID   string `json:"projectId"`
	Name        string `json:"name"`
	AspectRatio string `json:"aspectRatio"`
	Description string `json:"description"`
	UnitID      string `json:"unitId"`
	UnitTitle   string `json:"unitTitle"`
	SourceText  string `json:"sourceText"`
	UnitStatus  string `json:"unitStatus"`
	CanvasID    string `json:"canvasId"`
}

type ProjectUnitShotInput struct {
	Title           string `json:"title"`
	Description     string `json:"description"`
	PlotDescription string `json:"plotDescription"`
	Action          string `json:"action"`
	Dialogue        string `json:"dialogue"`
	ShotSize        string `json:"shotSize"`
	CameraAngle     string `json:"cameraAngle"`
	CameraMovement  string `json:"cameraMovement"`
	DurationMs      int64  `json:"durationMs"`
	ImagePrompt     string `json:"imagePrompt"`
	VideoPrompt     string `json:"videoPrompt"`
}

type ProjectUnitShotsUpsertInput struct {
	ProjectID string                 `json:"projectId"`
	CanvasID  string                 `json:"canvasId"`
	UnitID    string                 `json:"unitId"`
	Shots     []ProjectUnitShotInput `json:"shots"`
}

type ProjectCharacterLockInput struct {
	ProjectID         string `json:"projectId"`
	CanvasID          string `json:"canvasId"`
	AssetID           string `json:"assetId"`
	Name              string `json:"name"`
	WardrobeAnchor    string `json:"wardrobeAnchor"`
	AppearanceNotes   string `json:"appearanceNotes"`
	VoiceProfileID    string `json:"voiceProfileId"`
	VoiceInstruction  string `json:"voiceInstruction"`
	PrimaryResourceID string `json:"primaryResourceId"`
}

type ProjectDeliveryPrecheckInput struct {
	ProjectID string `json:"projectId"`
	CanvasID  string `json:"canvasId"`
	UnitID    string `json:"unitId"`
}

// ProjectDramaOperator exposes multi-episode short-drama domain actions
// to operations without introducing a package dependency on internal/project.
type ProjectDramaOperator interface {
	ProjectDramaUpsert(userID string, input ProjectDramaUpsertInput) (map[string]any, error)
	ProjectUnitShotsUpsert(userID string, input ProjectUnitShotsUpsertInput) (map[string]any, error)
	ProjectCharacterLock(userID string, input ProjectCharacterLockInput) (map[string]any, error)
	ProjectDeliveryPrecheck(userID string, input ProjectDeliveryPrecheckInput) (map[string]any, error)
}

func registerProjectDramaOps(r *Registry) {
	r.Register(Op{
		AssistantCanvas: true,
		ReplaySafe:      true,
		ID:              "project.drama.upsert",
		Summary:         "创建或更新短剧工作室项目与分集剧本（写入主数据库并与画布双向关联）",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{` +
			`"projectId":{"type":"string","description":"可选短剧项目 ID；省略则新建 short-drama 项目"},` +
			`"name":{"type":"string","description":"剧名/项目名称"},` +
			`"aspectRatio":{"type":"string","description":"画幅比例，如 9:16 或 16:9，默认 9:16"},` +
			`"description":{"type":"string","description":"短剧一句话梗概"},` +
			`"unitId":{"type":"string","description":"可选分集 ID；省略且传入正文或标题时新建分集"},` +
			`"unitTitle":{"type":"string","description":"分集标题，如 第1集·暴雨夜"},` +
			`"sourceText":{"type":"string","description":"分集剧本文本"},` +
			`"unitStatus":{"type":"string","description":"分集状态，如 draft / in_progress / completed"},` +
			`"canvasId":{"type":"string","description":"可选需挂载关联的画布 ID"}` +
			`}}`),
		Handler: opProjectDramaUpsert,
	})
	r.Register(Op{
		AssistantCanvas: true,
		ReplaySafe:      true,
		ID:              "project.unit.shots_upsert",
		Summary:         "批量写入或更新短剧某一集的结构化分镜表，并同步推进剧本工作流状态",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{` +
			`"projectId":{"type":"string","description":"可选短剧项目 ID；省略时可由 canvasId 自动解析"},` +
			`"canvasId":{"type":"string","description":"当前画布 ID（在画布/短剧助手模式下必填，也可自动解析关联项目）"},` +
			`"unitId":{"type":"string","description":"目标分集 ID"},` +
			`"shots":{"type":"array","description":"本集分镜数组（1–200 条）","items":{"type":"object","properties":{` +
			`"title":{"type":"string"},` +
			`"description":{"type":"string"},` +
			`"plotDescription":{"type":"string"},` +
			`"action":{"type":"string"},` +
			`"dialogue":{"type":"string"},` +
			`"shotSize":{"type":"string"},` +
			`"cameraAngle":{"type":"string"},` +
			`"cameraMovement":{"type":"string"},` +
			`"durationMs":{"type":"integer","minimum":1000},` +
			`"imagePrompt":{"type":"string"},` +
			`"videoPrompt":{"type":"string"}` +
			`},"required":["title","description"]}}` +
			`},"required":["unitId","shots"]}`),
		Handler: opProjectUnitShotsUpsert,
	})
	r.Register(Op{
		AssistantCanvas: true,
		ReplaySafe:      true,
		ID:              "project.character.lock",
		Summary:         "创建或锁定短剧角色卡（服装关键词、外貌人设、定妆母图与专属 TTS 音色）",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{` +
			`"projectId":{"type":"string","description":"可选短剧项目 ID；省略时可由 canvasId 自动解析"},` +
			`"canvasId":{"type":"string","description":"当前画布 ID（在画布/短剧助手模式下必填，也可自动解析关联项目）"},` +
			`"assetId":{"type":"string","description":"已有角色资产 ID；省略则创建新角色"},` +
			`"name":{"type":"string","description":"角色名（新建时必填）"},` +
			`"wardrobeAnchor":{"type":"string","description":"固定服装关键词，防止跨镜走形"},` +
			`"appearanceNotes":{"type":"string","description":"年龄、气质、发型与面容描述"},` +
			`"voiceProfileId":{"type":"string","description":"可选专属 TTS 音色 ID"},` +
			`"voiceInstruction":{"type":"string","description":"可选语气与停顿指令"},` +
			`"primaryResourceId":{"type":"string","description":"可选一手定妆图资源 ID"}` +
			`}}`),
		Handler: opProjectCharacterLock,
	})
	r.Register(Op{
		AssistantCanvas: true,
		ReadOnly:        true,
		ReplaySafe:      true,
		ID:              "project.delivery.precheck",
		Summary:         "读取短剧项目/分集的成片交付准备度、角色绑定状态与 0 元过审体检清单",
		Scope:           ScopeCanvas,
		Params: json.RawMessage(`{"type":"object","properties":{` +
			`"projectId":{"type":"string","description":"可选短剧项目 ID；省略时可由 canvasId 自动解析"},` +
			`"canvasId":{"type":"string","description":"当前画布 ID（在画布/短剧助手模式下必填，也可自动解析关联项目）"},` +
			`"unitId":{"type":"string","description":"可选分集 ID，省略时默认检查第一集"}` +
			`}}`),
		Handler: opProjectDeliveryPrecheck,
	})
}

func requireProjectDramaOperator(ctx *Context) (ProjectDramaOperator, error) {
	if ctx == nil || ctx.Domain == nil {
		return nil, Unsupported("project_drama_unavailable", "当前工作区暂不支持短剧项目操作")
	}
	operator, ok := ctx.Domain.(ProjectDramaOperator)
	if !ok {
		return nil, Unsupported("project_drama_unavailable", "当前工作区暂不支持短剧项目操作")
	}
	return operator, nil
}

func opProjectDramaUpsert(ctx *Context, raw json.RawMessage) (any, error) {
	var args ProjectDramaUpsertInput
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	operator, err := requireProjectDramaOperator(ctx)
	if err != nil {
		return nil, err
	}
	out, err := operator.ProjectDramaUpsert(ctx.UserID, args)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return out, nil
}

func opProjectUnitShotsUpsert(ctx *Context, raw json.RawMessage) (any, error) {
	var args ProjectUnitShotsUpsertInput
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if (strings.TrimSpace(args.ProjectID) == "" && strings.TrimSpace(args.CanvasID) == "") || strings.TrimSpace(args.UnitID) == "" {
		return nil, InvalidArg("invalid_params", "unitId 不能为空，且 projectId 或 canvasId 至少传一项")
	}
	if len(args.Shots) == 0 || len(args.Shots) > 200 {
		return nil, InvalidArg("invalid_params", "shots 数量必须在 1 到 200 之间")
	}
	operator, err := requireProjectDramaOperator(ctx)
	if err != nil {
		return nil, err
	}
	out, err := operator.ProjectUnitShotsUpsert(ctx.UserID, args)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return out, nil
}

func opProjectCharacterLock(ctx *Context, raw json.RawMessage) (any, error) {
	var args ProjectCharacterLockInput
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.ProjectID) == "" && strings.TrimSpace(args.CanvasID) == "" {
		return nil, InvalidArg("invalid_params", "projectId 或 canvasId 至少传一项")
	}
	if strings.TrimSpace(args.AssetID) == "" && strings.TrimSpace(args.Name) == "" {
		return nil, InvalidArg("invalid_params", "新建角色卡时 name 不能为空")
	}
	operator, err := requireProjectDramaOperator(ctx)
	if err != nil {
		return nil, err
	}
	out, err := operator.ProjectCharacterLock(ctx.UserID, args)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return out, nil
}

func opProjectDeliveryPrecheck(ctx *Context, raw json.RawMessage) (any, error) {
	var args ProjectDeliveryPrecheckInput
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.ProjectID) == "" && strings.TrimSpace(args.CanvasID) == "" {
		return nil, InvalidArg("invalid_params", "projectId 或 canvasId 至少传一项")
	}
	operator, err := requireProjectDramaOperator(ctx)
	if err != nil {
		return nil, err
	}
	out, err := operator.ProjectDeliveryPrecheck(ctx.UserID, args)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return out, nil
}
