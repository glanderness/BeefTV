package operations

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/canvas/capability"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/providerpreset"
)

func registerCanvasNodeConfigureOps(r *Registry) {
	properties := canvasNodeConfigurePatchProperties()
	params, _ := json.Marshal(map[string]any{"type": "object", "additionalProperties": false,
		"properties": map[string]any{"canvasId": map[string]any{"type": "string"}, "nodeId": map[string]any{"type": "string"},
			"kind": map[string]any{"type": "string", "enum": []string{"image", "video", "audio"}}, "expectedRevision": map[string]any{"type": "integer", "minimum": 1},
			"patch": map[string]any{"type": "object", "minProperties": 1, "additionalProperties": false, "properties": properties}},
		"required": []string{"canvasId", "nodeId", "kind", "expectedRevision", "patch"}})
	r.Register(Op{ReplaySafe: true, AssistantCanvas: true, ID: "canvas.node.configure", Summary: "设置媒体节点的提示词草稿与生成参数；不启动生成", Scope: ScopeCanvas, Params: params, Handler: opCanvasNodeConfigure})
}

// canvasNodeConfigurePatchProperties 是单节点与批量配置共用的可写字段表。
// 字段类型、枚举、范围与是否可清空全部来自 capability.PatchField，避免 schema 与 Go 校验漂移。
func canvasNodeConfigurePatchProperties() map[string]any {
	properties := map[string]any{}
	for _, kind := range []string{"image", "video", "audio"} {
		descriptor, _ := capability.BuiltinRegistry().Resolve(kind)
		for name, field := range descriptor.PatchFields {
			if name == "title" || name == "content" {
				continue
			}
			properties[name] = patchFieldSchema(name, field)
		}
	}
	return properties
}

func patchFieldSchema(name string, field capability.PatchField) map[string]any {
	property := map[string]any{"type": "string", "description": field.Description}
	switch field.Kind {
	case "number":
		if field.IntegerOnly {
			property["type"] = "integer"
		} else {
			property["type"] = "number"
		}
	case "boolean":
		property["type"] = "boolean"
	case "array":
		property["type"] = "array"
	case "object":
		property["type"] = "object"
	}
	if field.Minimum != nil {
		property["minimum"] = *field.Minimum
	}
	if field.Maximum != nil {
		property["maximum"] = *field.Maximum
	}
	if len(field.Enum) > 0 && !field.CaseInsensitive {
		if field.Clearable {
			baseType, _ := property["type"].(string)
			property["type"] = []string{baseType, "null"}
			values := make([]any, 0, len(field.Enum)+1)
			for _, value := range field.Enum {
				values = append(values, value)
			}
			property["enum"] = append(values, nil)
		} else {
			property["enum"] = field.Enum
		}
	} else if field.Clearable {
		baseType, _ := property["type"].(string)
		property["type"] = []string{baseType, "null"}
	}
	switch name {
	case "maskRegion":
		property["type"] = []string{"object", "null"}
		property["additionalProperties"] = false
		property["properties"] = map[string]any{
			"x":         map[string]any{"type": "number", "minimum": 0, "maximum": 1},
			"y":         map[string]any{"type": "number", "minimum": 0, "maximum": 1},
			"width":     map[string]any{"type": "number", "minimum": 0.01, "maximum": 1},
			"height":    map[string]any{"type": "number", "minimum": 0.01, "maximum": 1},
			"featherPx": map[string]any{"type": "number", "minimum": 0, "maximum": 64},
		}
		property["required"] = []string{"x", "y", "width", "height"}
	case "videoTranslationGlossaries":
		property["type"] = []string{"array", "null"}
		property["maxItems"] = 20
		property["items"] = map[string]any{
			"type":                 "object",
			"additionalProperties": false,
			"properties": map[string]any{
				"source": map[string]any{"type": "string", "maxLength": 50},
				"target": map[string]any{"type": "string", "maxLength": 50},
			},
			"required": []string{"source", "target"},
		}
	}
	return property
}

func opCanvasNodeConfigure(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		CanvasID         string                     `json:"canvasId"`
		NodeID           string                     `json:"nodeId"`
		Kind             string                     `json:"kind"`
		ExpectedRevision int64                      `json:"expectedRevision"`
		Patch            map[string]json.RawMessage `json:"patch"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if args.CanvasID == "" || args.NodeID == "" || args.ExpectedRevision <= 0 || len(args.Patch) == 0 {
		return nil, InvalidArg("invalid_params", "需要画布、节点、类型、当前版本和参数")
	}
	canvasRaw, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(canvasRaw, &doc); err != nil {
		return nil, AsError(err)
	}
	if revision := canvasRevision(doc); revision != args.ExpectedRevision {
		return nil, Conflict("revision_conflict", "画布已变化，请重新读取", map[string]any{"currentRevision": revision})
	}
	patch, err := prepareCanvasNodeConfigure(ctx, doc, args.NodeID, args.Kind, args.Patch)
	if err != nil {
		return nil, err
	}
	if _, err := ctx.Domain.UpdateUserCanvasNodeFields(ctx.UserID, args.CanvasID, args.NodeID, patch, args.ExpectedRevision); err != nil {
		return nil, mapDomainError(err)
	}
	return canvasWriteResult(ctx, args.CanvasID, func(doc map[string]any) map[string]any {
		node := findDocNode(doc, args.NodeID)
		out := map[string]any{"canvasId": args.CanvasID, "nodeId": args.NodeID, "node": node, "draftConfigured": true}
		if warnings := evaluateConfiguredNodesPromptWarnings(ctx, doc, args.CanvasID, []configuredNodeRef{{NodeID: args.NodeID, Kind: args.Kind}}); len(warnings) > 0 {
			out["promptWarnings"] = warnings
		}
		if skillID := recommendedSkillForConfiguredModel(ctx.Domain, nodeSelectedModel(node)); skillID != "" {
			out["recommendedSkillId"] = skillID
		}
		return out
	})
}

// prepareCanvasNodeConfigure 是单节点与批量配置共用的校验入口：只读文档、返回要写入的
// 规范化 patch，不写画布。批量操作必须先用它校验完全部节点，再统一提交一次。
func prepareCanvasNodeConfigure(ctx *Context, doc map[string]any, nodeID, kind string, raw map[string]json.RawMessage) (map[string]any, error) {
	if nodeID == "" || len(raw) == 0 {
		return nil, InvalidArg("invalid_params", "需要节点、类型和参数")
	}
	if kind != "image" && kind != "video" && kind != "audio" {
		return nil, InvalidArg("unsupported_node_kind", "仅媒体生成节点支持参数配置")
	}
	node := findDocNode(doc, nodeID)
	if node == nil {
		return nil, NotFound("node_not_found", "节点不在当前画布")
	}
	if node["type"] != kind {
		return nil, InvalidArg("node_kind_mismatch", "参数类型与目标节点不一致")
	}
	// 节点上已有的草稿参数先铺底、patch 再覆盖：只改 size 时也要能看出节点是不是正在拆图层。
	base := stringParameters(dependencyMetadata(node))
	patch, err := resolveGenerationDraft(ctx, kind, raw, base)
	if err != nil {
		return nil, err
	}
	if kind == "image" {
		mergeImageControlsPatchWithNode(node, raw, patch)
		newModel, hasModel := patch["model"].(string)
		effectiveModel := nodeSelectedModel(node)
		if hasModel && newModel != "" {
			effectiveModel = newModel
		}
		if hasModel && newModel != "" && newModel != nodeSelectedModel(node) {
			applyImageModelChangeCleanup(ctx.Domain, base, dependencyMetadata(node), raw, effectiveModel, patch)
		}
		if err := validateImageMaskRegionMutualExclusion(node, patch); err != nil {
			return nil, err
		}
		if err := validateImageControlsMutualExclusion(node, patch); err != nil {
			return nil, err
		}
	}
	if kind == "video" {
		if err := validateVideoTranslationPatchMutualExclusion(node, patch); err != nil {
			return nil, err
		}
		if err := validateVideoFrameNodeBindings(doc, nodeID, patch); err != nil {
			return nil, err
		}
		newModel, hasModel := patch["model"].(string)
		modelChanged := hasModel && newModel != "" && newModel != nodeSelectedModel(node)
		effectiveModel := nodeSelectedModel(node)
		if hasModel && newModel != "" {
			effectiveModel = newModel
		}
		merged := mergeParameters(base, stringParameters(patch))
		if modelChanged {
			if _, hasExplicitPreset := raw["videoScenePreset"]; !hasExplicitPreset {
				if prev := strings.ToLower(strings.TrimSpace(base["videoScenePreset"])); prev != "" && prev != "none" {
					patch["videoScenePreset"] = "none"
				}
			}
			if _, hasExplicitDR := raw["videoDynamicRange"]; !hasExplicitDR {
				if strings.EqualFold(strings.TrimSpace(base["videoDynamicRange"]), "hdr") {
					patch["videoDynamicRange"] = "sdr"
				}
			}
			if _, hasExplicitDraft := raw["draft"]; !hasExplicitDraft && strings.EqualFold(strings.TrimSpace(base["draft"]), "true") {
				if vc := modelVideoCapability(ctx.Domain, effectiveModel); vc != nil && !vc.Draft.Supported {
					patch["draft"] = "false"
					merged = mergeParameters(base, stringParameters(patch))
				}
			}
		} else if _, hasRes := patch["vquality"]; hasRes {
			if _, hasExplicitDR := raw["videoDynamicRange"]; !hasExplicitDR && strings.EqualFold(strings.TrimSpace(base["videoDynamicRange"]), "hdr") {
				if !modelSupportsHDRAtResolution(ctx.Domain, effectiveModel, merged["vquality"]) {
					patch["videoDynamicRange"] = "sdr"
				}
			}
		}
		if _, hasExplicitSize := raw["size"]; !hasExplicitSize && strings.TrimSpace(base["size"]) != "" {
			_, hasRes := patch["vquality"]
			_, hasOp := patch["videoEditOperation"]
			if modelChanged || hasRes || hasOp {
				videoCap := modelVideoCapability(ctx.Domain, effectiveModel)
				nodesByID := map[string]map[string]any{}
				for _, rawNode := range canvasNodes(doc) {
					if m, ok := rawNode.(map[string]any); ok {
						if nid := dependencyString(m, "id"); nid != "" {
							nodesByID[nid] = m
						}
					}
				}
				graph := newGenerationDependencyGraph(doc, nodesByID)
				refs := graph.references(nodeID, "video")
				hasMediaRefs := videoRefsContainMedia(graph, refs, nil) || len(extractPromptExternalAssetIDs(effectiveGenerationPrompt(dependencyMetadata(node)))) > 0
				effectiveOp := effectiveVideoRatioOperation(videoCap, merged["videoEditOperation"], hasMediaRefs)
				sanitized := videoCap.SanitizeVideoRatio(base["size"], merged["vquality"], effectiveOp)
				if sanitized != strings.TrimSpace(base["size"]) {
					patch["size"] = sanitized
				}
			}
		}
	}
	if kind == "audio" {
		if err := validateAudioLyricsNodeBinding(doc, nodeID, patch); err != nil {
			return nil, err
		}
	}
	if _, hasModel := patch["model"]; !hasModel {
		// 只改尺寸这类参数时 patch 里没有 model，用节点当前模型补上再校验，
		// 否则同一份规则只在换模型时才生效。
		merged := mergeParametersWithPatch(base, patch)
		if err := validateModelGenerationParameters(ctx.Domain, kind, nodeSelectedModel(node), merged); err != nil {
			return nil, err
		}
		if kind == "image" {
			if err := validateImageControlsForModel(ctx.Domain, nodeSelectedModel(node), patch); err != nil {
				return nil, err
			}
			if err := validateImageModelParameters(ctx.Domain, nodeSelectedModel(node), patch, merged); err != nil {
				return nil, err
			}
		}
		if kind == "video" {
			if err := validateVideoControlsForModel(ctx.Domain, nodeSelectedModel(node), patch, merged); err != nil {
				return nil, err
			}
		}
	}
	return patch, nil
}

// Single draft validator for a node edit and storyboard production preparation.
// base 是节点上已有的草稿参数（新建节点时为空），校验要看它和 patch 合并后的结果。
func resolveGenerationDraft(ctx *Context, kind string, raw map[string]json.RawMessage, base map[string]string) (map[string]any, error) {
	descriptor, _ := capability.BuiltinRegistry().Resolve(kind)
	patch := map[string]any{}
	for name, value := range raw {
		field, ok := descriptor.PatchFields[name]
		if !ok || name == "title" || name == "content" {
			return nil, InvalidArg("unsupported_field", "该类型不支持参数 "+name)
		}
		trimmedRaw := strings.TrimSpace(string(value))
		if trimmedRaw == "null" && field.Clearable {
			patch[name] = nil
			continue
		}
		if name == "count" {
			var count int
			if err := json.Unmarshal(value, &count); err != nil {
				return nil, InvalidArg("invalid_parameter", "count 必须是整数")
			}
			minCount, maxCount := 1.0, 8.0
			if field.Minimum != nil {
				minCount = *field.Minimum
			}
			if field.Maximum != nil {
				maxCount = *field.Maximum
			}
			if float64(count) < minCount || float64(count) > maxCount {
				return nil, InvalidArg("invalid_parameter", fmt.Sprintf("count 必须是 %s..%s 的整数", strconv.FormatFloat(minCount, 'f', -1, 64), strconv.FormatFloat(maxCount, 'f', -1, 64)))
			}
			patch[name] = float64(count)
			continue
		}
		if name == "seed" {
			var seed float64
			if err := json.Unmarshal(value, &seed); err != nil || math.IsNaN(seed) || math.IsInf(seed, 0) || math.Trunc(seed) != seed || math.Abs(seed) > 9007199254740991 {
				return nil, InvalidArg("invalid_parameter", "seed 必须是有效整数或 null")
			}
			patch[name] = seed
			continue
		}
		if name == "videoMiddleFrameTime" {
			var sec float64
			minSec, maxSec := 0.0, 600.0
			if field.Minimum != nil {
				minSec = *field.Minimum
			}
			if field.Maximum != nil {
				maxSec = *field.Maximum
			}
			if err := json.Unmarshal(value, &sec); err != nil || math.IsNaN(sec) || math.IsInf(sec, 0) || sec < minSec || sec > maxSec {
				return nil, InvalidArg("invalid_parameter", fmt.Sprintf("videoMiddleFrameTime 必须是 %s..%s 的数字或 null", strconv.FormatFloat(minSec, 'f', -1, 64), strconv.FormatFloat(maxSec, 'f', -1, 64)))
			}
			patch[name] = sec
			continue
		}
		if name == "videoTranslationGlossaries" {
			var items []struct {
				Source string `json:"source"`
				Target string `json:"target"`
			}
			if err := json.Unmarshal(value, &items); err != nil {
				return nil, InvalidArg("invalid_parameter", "videoTranslationGlossaries 必须是 [{source, target}] 数组或 null")
			}
			if len(items) > 20 {
				return nil, InvalidArg("invalid_parameter", "术语表最多支持 20 组词条")
			}
			cleaned := make([]any, 0, len(items))
			for _, item := range items {
				src := strings.TrimSpace(item.Source)
				dst := strings.TrimSpace(item.Target)
				if src == "" || dst == "" {
					return nil, InvalidArg("invalid_parameter", "术语表每组词条的 source 和 target 均不能为空")
				}
				if len([]rune(src)) > 50 || len([]rune(dst)) > 50 {
					return nil, InvalidArg("invalid_parameter", "术语表单个词条不能超过 50 个字符")
				}
				cleaned = append(cleaned, map[string]any{"source": src, "target": dst})
			}
			if len(cleaned) == 0 {
				patch[name] = nil
			} else {
				patch[name] = cleaned
			}
			continue
		}
		if name == "maskRegion" {
			normalized, err := normalizeImageMaskRegionPatch(value)
			if err != nil {
				return nil, err
			}
			patch[name] = normalized
			continue
		}
		if name == "imageControls" {
			normalized, err := normalizeImageControlsPatch(value)
			if err != nil {
				return nil, err
			}
			patch[name] = normalized
			continue
		}
		var text string
		if trimmedRaw == "null" || json.Unmarshal(value, &text) != nil || (field.MaxRunes > 0 && len([]rune(text)) > field.MaxRunes) {
			return nil, InvalidArg("invalid_parameter", name+" 必须是长度有限的字符串")
		}
		if text == "" && field.Clearable && field.ClearOnEmpty {
			patch[name] = nil
			continue
		}
		if err := validateDraftValue(name, text, field); err != nil {
			return nil, err
		}
		if name == "videoScenePreset" || name == "videoDynamicRange" || name == "outputFormat" {
			text = strings.ToLower(strings.TrimSpace(text))
		}
		patch[name] = text
	}
	if kind == "image" {
		if err := validateImageControlsPatchMutualExclusion(base, patch); err != nil {
			return nil, err
		}
	}
	if selected, exists := patch["model"]; exists {
		choice, err := ctx.Domain.ResolveAssistantGenerationModel(kind, selected.(string))
		if err != nil {
			return nil, mapDomainError(err)
		}
		if choice.KindMismatch {
			return nil, InvalidArg("generation_model_kind_mismatch", "所选模型不支持该媒体类型")
		}
		if choice.ModelKey == "" || choice.Display == "" {
			return nil, PreconditionFailed("generation_model_unavailable", "所选模型当前不可用", nil)
		}
		patch["model"] = choice.ModelKey
		if kind == "image" && base["model"] != "" && base["model"] != choice.ModelKey {
			applyImageModelChangeCleanup(ctx.Domain, base, nil, raw, choice.ModelKey, patch)
		}
		merged := mergeParametersWithPatch(base, patch)
		if err := validateModelGenerationParameters(ctx.Domain, kind, choice.ModelKey, merged); err != nil {
			return nil, err
		}
		if kind == "image" {
			if err := validateImageControlsForModel(ctx.Domain, choice.ModelKey, patch); err != nil {
				return nil, err
			}
			if err := validateImageModelParameters(ctx.Domain, choice.ModelKey, patch, merged); err != nil {
				return nil, err
			}
		}
		if kind == "video" {
			if err := validateVideoControlsForModel(ctx.Domain, choice.ModelKey, patch, merged); err != nil {
				return nil, err
			}
		}
	}
	return patch, nil
}

// validateModelGenerationParameters 用与真实请求同一份型号族规则，在写草稿、
// 准备分镜和提交整片之前拦住模型不接受的尺寸；等上游拒绝时请求已经发出去了。
func validateModelGenerationParameters(domain Domain, kind, modelKey string, params map[string]string) error {
	if kind == "video" {
		return validateVideoResolutionParameter(domain, modelKey, params["vquality"])
	}
	if kind == "audio" {
		return validateAudioOperationParameter(domain, modelKey, params["audioOperation"])
	}
	if kind != "image" {
		return nil
	}
	if err := validateImageOutputFormat(domain, modelKey, params["outputFormat"]); err != nil {
		return err
	}
	modelName := strings.TrimSpace(modelKey)
	if i := strings.LastIndex(modelName, "::"); i >= 0 {
		modelName = strings.TrimSpace(modelName[i+2:])
	}
	family := providerpreset.SeedreamFamily(modelName)
	if params["seedreamMode"] == "layers" && family != "5.5" && family != "pro" && family != "flash" {
		return InvalidArg("invalid_parameter", "当前模型不支持图层拆分（seedreamMode=layers），仅 Seedream 5.5 / 5.0 Pro / 5.0 Flash 支持")
	}
	if family == "" {
		return nil
	}
	if _, err := providerpreset.ResolveSeedreamSize(family, params["size"], params["seedreamMode"] == "layers"); err != nil {
		return InvalidArg("invalid_parameter", err.Error())
	}
	return nil
}

func recommendedSkillForConfiguredModel(domain Domain, modelKey string) string {
	if strings.TrimSpace(modelKey) == "" {
		return ""
	}
	reader, ok := domain.(ModelCatalogReader)
	if !ok || reader == nil {
		return ""
	}
	catalog, err := reader.AgentModelCatalog()
	if err != nil || catalog == nil {
		return ""
	}
	return recommendedSkillForCatalogModel(catalog, modelKey)
}

func recommendedSkillForCatalogModel(catalog *modelcatalog.CatalogResponse, modelKey string) string {
	if catalog == nil || strings.TrimSpace(modelKey) == "" {
		return ""
	}
	_, model, found := findEstimateModel(catalog, modelKey)
	if !found {
		return ""
	}
	guidance := modelcatalog.BuildDirectorGuidance(model)
	if guidance == nil {
		return ""
	}
	return strings.TrimSpace(guidance.RecommendedSkillID)
}

// validateVideoResolutionParameter 的合法取值来自同一份模型目录，避免助手写入
// 目录里不存在的档位，直到提交生成才被上游拒绝。
func validateVideoResolutionParameter(domain Domain, modelKey, value string) error {
	value = strings.TrimSpace(value)
	if value == "" {
		return nil
	}
	reader, ok := domain.(ModelCatalogReader)
	if !ok || reader == nil {
		return nil
	}
	catalog, err := reader.AgentModelCatalog()
	if err != nil || catalog == nil {
		return nil
	}
	_, model, found := findEstimateModel(catalog, modelKey)
	if !found {
		return nil
	}
	capability := estimateCapability(model.CapabilityConfig)
	if capability == nil || capability.Video == nil || len(capability.Video.Resolutions) == 0 {
		return nil
	}
	// auto/default/medium/high 是自动档位，不参与明确档位校验。
	if modelcatalog.IsAutomaticVideoResolution(value) {
		return nil
	}
	if modelcatalog.VideoResolutionNameRequest(capability.Video, value) != "" {
		return nil
	}
	return InvalidArg("invalid_parameter", "当前模型不支持 "+value+" 分辨率，可选 "+strings.Join(capability.Video.Resolutions, "、"))
}

func validateAudioOperationParameter(domain Domain, modelKey, operation string) error {
	operation = strings.TrimSpace(operation)
	if operation == "" || strings.TrimSpace(modelKey) == "" {
		return nil
	}
	reader, ok := domain.(ModelCatalogReader)
	if !ok || reader == nil {
		return nil
	}
	catalog, err := reader.AgentModelCatalog()
	if err != nil || catalog == nil {
		return nil
	}
	_, model, found := findEstimateModel(catalog, modelKey)
	if !found || len(model.MediaCapabilities) == 0 {
		return nil
	}
	var caps struct {
		Audio *struct {
			Operations []string `json:"operations"`
		} `json:"audio"`
	}
	if json.Unmarshal(model.MediaCapabilities, &caps) != nil || caps.Audio == nil || len(caps.Audio.Operations) == 0 {
		return nil
	}
	for _, op := range caps.Audio.Operations {
		if strings.EqualFold(strings.TrimSpace(op), operation) {
			return nil
		}
	}
	return InvalidArg("invalid_parameter", "当前模型不支持 audioOperation="+operation+"（支持 "+strings.Join(caps.Audio.Operations, "、")+"）；视频配音或音轨分离请先从 model.catalog 选择对应的专用模型键")
}

func modelVideoCapability(domain Domain, modelKey string) *modelcatalog.VideoCapabilityConfig {
	if strings.TrimSpace(modelKey) == "" {
		return nil
	}
	reader, ok := domain.(ModelCatalogReader)
	if !ok || reader == nil {
		return nil
	}
	catalog, err := reader.AgentModelCatalog()
	if err != nil || catalog == nil {
		return nil
	}
	_, model, found := findEstimateModel(catalog, modelKey)
	if !found {
		return nil
	}
	capCfg := estimateCapability(model.CapabilityConfig)
	if capCfg == nil {
		return nil
	}
	return capCfg.Video
}

func modelSupportsHDRAtResolution(domain Domain, modelKey, resolution string) bool {
	videoCap := modelVideoCapability(domain, modelKey)
	return videoCap != nil && videoCap.SupportsDynamicRangeHDR(resolution)
}

// validateVideoControlsForModel 按同一份模型目录校验 H3 提示词增强、随机种子、磁带磨损、中间帧时间、场景增强与 HDR 动态范围。
func validateVideoControlsForModel(domain Domain, modelKey string, patch map[string]any, merged map[string]string) error {
	if strings.TrimSpace(modelKey) == "" || len(patch) == 0 {
		return nil
	}
	reader, ok := domain.(ModelCatalogReader)
	if !ok || reader == nil {
		return nil
	}
	catalog, err := reader.AgentModelCatalog()
	if err != nil || catalog == nil {
		return nil
	}
	_, model, found := findEstimateModel(catalog, modelKey)
	if !found {
		return nil
	}
	capCfg := estimateCapability(model.CapabilityConfig)
	if capCfg == nil || capCfg.Video == nil {
		return nil
	}
	videoCap := capCfg.Video
	if mode, ok := patch["promptExpansionMode"].(string); ok && mode != "" && videoCap.Controls != nil {
		if len(videoCap.Controls.PromptExpansionModes) == 0 {
			return InvalidArg("invalid_parameter", "当前视频模型不支持提示词增强设置")
		}
		if !slices.Contains(videoCap.Controls.PromptExpansionModes, mode) {
			return InvalidArg("invalid_parameter", "当前模型不支持提示词增强档位 "+mode+"，可选 "+strings.Join(videoCap.Controls.PromptExpansionModes, "、"))
		}
	}
	if level, ok := patch["damageLevel"].(string); ok && level != "" && videoCap.Controls != nil {
		if len(videoCap.Controls.DamageLevels) == 0 {
			return InvalidArg("invalid_parameter", "当前视频模型不支持磁带磨损设置")
		}
		if !slices.Contains(videoCap.Controls.DamageLevels, level) {
			return InvalidArg("invalid_parameter", "当前模型不支持磁带磨损档位 "+level+"，可选 "+strings.Join(videoCap.Controls.DamageLevels, "、"))
		}
	}
	if seedVal, exists := patch["seed"]; exists && seedVal != nil && videoCap.Controls != nil {
		if videoCap.Controls.Seed == nil || !*videoCap.Controls.Seed {
			return InvalidArg("invalid_parameter", "当前视频模型不支持随机种子设置")
		}
	}
	if strings.EqualFold(strings.TrimSpace(merged["draft"]), "true") {
		if !videoCap.Draft.Supported {
			return InvalidArg("invalid_parameter", "当前视频模型不支持草稿试样模式")
		}
		if vq := strings.TrimSpace(merged["vquality"]); vq != "" && !modelcatalog.IsAutomaticVideoResolution(vq) && !strings.EqualFold(vq, "480p") {
			return InvalidArg("invalid_parameter", "草稿试样模式仅支持 480p 分辨率，请先将 vquality 设为 480p 或关闭 draft")
		}
	}
	if midTime, exists := patch["videoMiddleFrameTime"]; exists && midTime != nil {
		if videoCap.MiddleFrame != nil && !*videoCap.MiddleFrame {
			return InvalidArg("invalid_parameter", "当前视频模型不支持中间关键帧")
		}
	}
	if preset, ok := patch["videoScenePreset"].(string); ok && preset != "" && preset != "none" {
		if len(videoCap.ScenePresets) == 0 {
			return InvalidArg("invalid_parameter", "当前视频模型不支持场景增强设置")
		}
		if !videoCap.SupportsScenePreset(preset) {
			allowed := make([]string, 0, len(videoCap.ScenePresets)+1)
			for _, item := range videoCap.ScenePresets {
				allowed = append(allowed, item.ID)
			}
			allowed = append(allowed, "none")
			return InvalidArg("invalid_parameter", "当前模型不支持场景增强预设 "+preset+"，可选 "+strings.Join(allowed, "、"))
		}
	}
	if dr, ok := patch["videoDynamicRange"].(string); ok && strings.EqualFold(strings.TrimSpace(dr), "hdr") {
		if !videoCap.SupportsDynamicRange() {
			return InvalidArg("invalid_parameter", "当前视频模型不支持 HDR 动态范围")
		}
		effectiveRes := strings.TrimSpace(merged["vquality"])
		if !videoCap.SupportsDynamicRangeHDR(effectiveRes) {
			allowed := videoCap.Controls.DynamicRangeResolutions
			return InvalidArg("invalid_parameter", "当前模型仅在 "+strings.Join(allowed, "、")+" 分辨率下支持 HDR，请先切换分辨率")
		}
	}
	if rawSize, ok := patch["size"].(string); ok {
		upperSize := strings.ToUpper(strings.TrimSpace(rawSize))
		if videoCap.IsFourKRatioValue(upperSize) && !modelcatalog.VideoRatioAllowed(videoCap.Ratios, upperSize) {
			if !videoCap.SupportsFourKRatio(upperSize) {
				return InvalidArg("invalid_parameter", "当前模型不支持 "+upperSize+" 画幅")
			}
			effectiveRes := strings.TrimSpace(merged["vquality"])
			if effectiveRes == "" || modelcatalog.IsAutomaticVideoResolution(effectiveRes) {
				effectiveRes = strings.TrimSpace(videoCap.DefaultResolution)
			}
			if !modelcatalog.IsFourKVideoResolution(effectiveRes) {
				return InvalidArg("invalid_parameter", upperSize+" 画幅仅在 4K 分辨率下可用，请先设置 vquality=4k")
			}
			if !modelcatalog.AllowsFourKRatioOperation(merged["videoEditOperation"]) {
				return InvalidArg("invalid_parameter", upperSize+" 画幅不支持当前视频模式（"+strings.TrimSpace(merged["videoEditOperation"])+"），请使用常规画幅如 16:9")
			}
		}
	}
	return nil
}

func stringParameters(values map[string]any) map[string]string {
	params := map[string]string{}
	for key, value := range values {
		if text, ok := value.(string); ok {
			params[key] = text
		}
	}
	return params
}

// mergeParameters 把节点现状和本次 patch 合并，patch 覆盖节点。只传 patch 会漏掉
// 「节点正在拆图层、这次只改尺寸」这类组合。
func mergeParameters(base, patch map[string]string) map[string]string {
	merged := make(map[string]string, len(base)+len(patch))
	for key, value := range base {
		merged[key] = value
	}
	for key, value := range patch {
		merged[key] = value
	}
	return merged
}

// mergeParametersWithPatch 与 mergeParameters 相同，但将 patch 中显式置为 nil
// 的字段从 merged 删除，确保清空 outputFormat 等参数时校验不会误读旧值。
func mergeParametersWithPatch(base map[string]string, patch map[string]any) map[string]string {
	merged := make(map[string]string, len(base)+len(patch))
	for key, value := range base {
		merged[key] = value
	}
	for key, value := range patch {
		if value == nil {
			delete(merged, key)
			continue
		}
		if text, ok := value.(string); ok {
			merged[key] = text
		}
	}
	return merged
}

func validateDraftValue(name, value string, field capability.PatchField) error {
	if len(field.Enum) > 0 {
		candidate := value
		if field.CaseInsensitive {
			candidate = strings.TrimSpace(value)
		}
		for _, allowed := range field.Enum {
			if candidate == allowed || (field.CaseInsensitive && strings.EqualFold(candidate, allowed)) {
				return nil
			}
		}
		return InvalidArg("invalid_parameter", fmt.Sprintf("%s 必须是 %s 之一，当前为 %q", name, strings.Join(field.Enum, "、"), value))
	}
	switch name {
	case "seconds", "audioSpeed", "audioPitch", "audioVolume":
		number, err := strconv.ParseFloat(value, 64)
		if err != nil || math.IsNaN(number) || math.IsInf(number, 0) {
			return InvalidArg("invalid_parameter", name+" 必须是数字字符串")
		}
		switch name {
		case "seconds":
			if number <= 0 || number > 600 {
				return InvalidArg("invalid_parameter", "seconds 必须在 (0, 600] 秒之间")
			}
		case "audioSpeed":
			if number < 0.25 || number > 4 {
				return InvalidArg("invalid_parameter", "audioSpeed 必须在 0.25..4 之间")
			}
		case "audioPitch":
			if number < -12 || number > 12 {
				return InvalidArg("invalid_parameter", "audioPitch 必须在 -12..12 之间")
			}
		case "audioVolume":
			if number < 0 || number > 10 {
				return InvalidArg("invalid_parameter", "audioVolume 必须在 0..10 之间")
			}
		}
	case "mjStylize", "mjChaos":
		num, err := strconv.Atoi(strings.TrimSpace(value))
		if err != nil {
			return InvalidArg("invalid_parameter", name+" 必须是整数字符串")
		}
		maxVal := 1000
		if name == "mjChaos" {
			maxVal = 100
		}
		if num < 0 || num > maxVal {
			return InvalidArg("invalid_parameter", fmt.Sprintf("%s 必须在 0..%d 之间", name, maxVal))
		}
	case "audioSampleRate":
		rate, err := strconv.Atoi(strings.TrimSpace(value))
		if err != nil || rate < 8000 || rate > 96000 {
			return InvalidArg("invalid_parameter", "audioSampleRate 必须是 8000..96000 的整数字符串")
		}
	case "videoScenePreset":
		v := strings.ToLower(strings.TrimSpace(value))
		if v == "" || len(v) > 32 {
			return InvalidArg("invalid_parameter", "videoScenePreset 必须是 1..32 位字母、数字、下划线或连字符")
		}
		for _, ch := range v {
			if !((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-') {
				return InvalidArg("invalid_parameter", "videoScenePreset 必须是 1..32 位字母、数字、下划线或连字符")
			}
		}
	case "size", "quality", "vquality", "audioVoice":
		if strings.TrimSpace(value) == "" {
			return InvalidArg("invalid_parameter", name+" 不能为空")
		}
	}
	return nil
}

func validateImageMaskRegionMutualExclusion(node map[string]any, patch map[string]any) error {
	meta := dependencyMetadata(node)
	seedreamMode := strings.TrimSpace(dependencyString(meta, "seedreamMode"))
	if rawMode, exists := patch["seedreamMode"]; exists {
		seedreamMode = strings.TrimSpace(fmt.Sprint(rawMode))
	}
	hasMaskRegion := false
	if existing, ok := meta["maskRegion"].(map[string]any); ok && len(existing) > 0 {
		hasMaskRegion = true
	}
	if rawRegion, exists := patch["maskRegion"]; exists {
		hasMaskRegion = rawRegion != nil
	}
	if hasMaskRegion && strings.EqualFold(seedreamMode, "layers") {
		return InvalidArg("invalid_parameter", "图层拆分模式（seedreamMode=layers）不能同时使用局部重绘蒙版（maskRegion）")
	}
	return nil
}

func normalizeImageMaskRegionPatch(raw json.RawMessage) (map[string]any, error) {
	var spec struct {
		X         *float64 `json:"x"`
		Y         *float64 `json:"y"`
		Width     *float64 `json:"width"`
		Height    *float64 `json:"height"`
		FeatherPx *float64 `json:"featherPx"`
	}
	if err := decodeParams(raw, &spec); err != nil || spec.X == nil || spec.Y == nil || spec.Width == nil || spec.Height == nil {
		return nil, InvalidArg("invalid_parameter", "maskRegion 必须是仅包含 x/y/width/height（可选 featherPx）的对象或 null")
	}
	x, y, w, h := *spec.X, *spec.Y, *spec.Width, *spec.Height
	for _, v := range []float64{x, y, w, h} {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return nil, InvalidArg("invalid_parameter", "maskRegion 坐标必须是有效数字")
		}
	}
	if x < 0 || x >= 1 || y < 0 || y >= 1 || w <= 0 || h <= 0 || x+w > 1.001 || y+h > 1.001 {
		return nil, InvalidArg("invalid_parameter", "maskRegion 的 x/y/width/height 必须在 0..1 范围内且选区不越界")
	}
	if x+w > 1 {
		w = 1 - x
	}
	if y+h > 1 {
		h = 1 - y
	}
	round4 := func(v float64) float64 { return math.Round(v*10000) / 10000 }
	x, y, w, h = round4(x), round4(y), round4(w), round4(h)
	if w < 0.01 || h < 0.01 {
		return nil, InvalidArg("invalid_parameter", "maskRegion 裁剪后的 width 和 height 均不能小于 0.01")
	}
	out := map[string]any{
		"x":      x,
		"y":      y,
		"width":  w,
		"height": h,
	}
	if spec.FeatherPx != nil {
		fp := *spec.FeatherPx
		if math.IsNaN(fp) || math.IsInf(fp, 0) || fp < 0 || fp > 64 {
			return nil, InvalidArg("invalid_parameter", "maskRegion.featherPx 必须是 0..64 之间的数字")
		}
		out["featherPx"] = math.Round(fp*10) / 10
	}
	return out, nil
}

func validateVideoTranslationPatchMutualExclusion(node map[string]any, patch map[string]any) error {
	meta := dependencyMetadata(node)
	subText := strings.TrimSpace(dependencyString(meta, "videoTranslationSubtitleText"))
	if rawSub, exists := patch["videoTranslationSubtitleText"]; exists {
		if rawSub == nil {
			subText = ""
		} else {
			subText = strings.TrimSpace(fmt.Sprint(rawSub))
		}
	}
	hasGlossaries := false
	if existing, ok := meta["videoTranslationGlossaries"].([]any); ok && len(existing) > 0 {
		hasGlossaries = true
	}
	if rawGloss, exists := patch["videoTranslationGlossaries"]; exists {
		if rawGloss == nil {
			hasGlossaries = false
		} else if items, ok := rawGloss.([]any); ok {
			hasGlossaries = len(items) > 0
		}
	}
	if subText != "" && hasGlossaries {
		return InvalidArg("invalid_parameter", "自定义字幕（videoTranslationSubtitleText）与术语表（videoTranslationGlossaries）不能同时使用")
	}
	return nil
}

func validateVideoFrameNodeBindings(doc map[string]any, selfNodeID string, patch map[string]any) error {
	for _, key := range []string{"videoStartFrameNodeId", "videoEndFrameNodeId", "videoMiddleFrameNodeId"} {
		rawVal, exists := patch[key]
		if !exists {
			continue
		}
		refID := strings.TrimSpace(fmt.Sprint(rawVal))
		patch[key] = refID
		if refID == "" {
			continue
		}
		if refID == selfNodeID {
			return InvalidArg("invalid_frame_node", key+" 不能指向视频节点自身")
		}
		refNode := findDocNode(doc, refID)
		if refNode == nil {
			return NotFound("frame_node_not_found", key+" 指向的参考节点不在当前画布: "+refID)
		}
		refType, _ := refNode["type"].(string)
		if refType != "image" && refType != "drawing" {
			return InvalidArg("frame_node_kind_mismatch", key+" 只能绑定图片或绘图节点")
		}
	}
	return nil
}

func validateAudioLyricsNodeBinding(doc map[string]any, selfNodeID string, patch map[string]any) error {
	rawVal, exists := patch["audioLyricsNodeId"]
	if !exists || rawVal == nil {
		return nil
	}
	refID := strings.TrimSpace(fmt.Sprint(rawVal))
	patch["audioLyricsNodeId"] = refID
	if refID == "" {
		patch["audioLyricsNodeId"] = nil
		return nil
	}
	if refID == selfNodeID {
		return InvalidArg("invalid_lyrics_node", "audioLyricsNodeId 不能指向音频节点自身")
	}
	refNode := findDocNode(doc, refID)
	if refNode == nil {
		return NotFound("lyrics_node_not_found", "audioLyricsNodeId 指向的文本节点不在当前画布: "+refID)
	}
	refType, _ := refNode["type"].(string)
	if refType != "text" {
		return InvalidArg("lyrics_node_kind_mismatch", "audioLyricsNodeId 只能绑定文本节点")
	}
	nodesByID := map[string]map[string]any{}
	for _, rawNode := range canvasNodes(doc) {
		if m, ok := rawNode.(map[string]any); ok {
			if nid := dependencyString(m, "id"); nid != "" {
				nodesByID[nid] = m
			}
		}
	}
	graph := newGenerationDependencyGraph(doc, nodesByID)
	if !slices.Contains(graph.incoming[selfNodeID], refID) {
		return InvalidArg("lyrics_node_not_connected", "audioLyricsNodeId 指向的文本节点尚未连线到当前音频节点，请先连线后再绑定")
	}
	return nil
}
