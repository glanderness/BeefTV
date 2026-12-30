package operations

import (
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/providerpreset"
)

var midjourneySettingKeys = []string{"mjRaw", "mjQuality", "mjStylize", "mjChaos", "mjNo", "mjStyleCode"}

func midjourneyOptionsFromParameters(params map[string]string) providerpreset.MidjourneyPromptOptions {
	return providerpreset.MidjourneyPromptOptions{
		Raw:       params["mjRaw"],
		Quality:   params["mjQuality"],
		Stylize:   params["mjStylize"],
		Chaos:     params["mjChaos"],
		No:        params["mjNo"],
		StyleCode: params["mjStyleCode"],
	}
}

func fixedOutputsFromCapabilityMap(capConfig map[string]any) int {
	capCfg := estimateCapability(capConfig)
	if capCfg == nil || capCfg.Image == nil {
		return 0
	}
	return capCfg.Image.FixedOutputs
}

// fixedOutputsForCatalogModel resolves fixed batch output count for a catalog
// entry (preferring declared capabilityConfig.image.fixedOutputs and falling
// back to the built-in BeefTV contract when the model is managed by BeefTV).
func fixedOutputsForCatalogModel(channelID, shortKey string, found bool, model modelcatalog.PublicChannelModel) int {
	managedBeefTV := strings.EqualFold(strings.TrimSpace(channelID), beeftv.ChannelID)
	if found {
		if model.ManagedBeefTV != nil {
			managedBeefTV = *model.ManagedBeefTV
		}
		if fixed := fixedOutputsFromCapabilityMap(model.CapabilityConfig); fixed > 0 {
			return fixed
		}
	}
	if managedBeefTV {
		if contract, ok := providerpreset.BeefTVImageContract(shortKey); ok && contract.FixedOutputs > 0 {
			return contract.FixedOutputs
		}
	}
	return 0
}

// modelFixedImageOutputs returns the declared fixed batch output count (>0) for
// an image model from the live catalog, falling back to the built-in BeefTV
// contract when the catalog is offline or lacks the model entry.
func modelFixedImageOutputs(domain Domain, modelKey string) int {
	channelID, shortKey := splitEstimateModelKey(modelKey)
	if shortKey == "" {
		return 0
	}
	var found bool
	var foundModel modelcatalog.PublicChannelModel
	if reader, ok := domain.(ModelCatalogReader); ok && reader != nil {
		if catalog, err := reader.AgentModelCatalog(); err == nil && catalog != nil {
			if foundChID, model, ok := findEstimateModel(catalog, modelKey); ok {
				channelID, foundModel, found = foundChID, model, true
			}
		}
	}
	return fixedOutputsForCatalogModel(channelID, shortKey, found, foundModel)
}

func applyImageModelChangeCleanup(domain Domain, base map[string]string, prevMeta map[string]any, raw map[string]json.RawMessage, effectiveModel string, patch map[string]any) {
	if fixed := modelFixedImageOutputs(domain, effectiveModel); fixed > 1 {
		if _, hasExplicitCount := raw["count"]; !hasExplicitCount {
			patch["count"] = float64(fixed)
		}
	} else if _, hasExplicitCount := raw["count"]; !hasExplicitCount {
		prevCountRaw := base["count"]
		if prevMeta != nil && prevMeta["count"] != nil {
			prevCountRaw = fmt.Sprint(prevMeta["count"])
		}
		if prevCount, _ := strconv.Atoi(strings.TrimSpace(prevCountRaw)); prevCount > 1 {
			patch["count"] = float64(1)
		}
	}
	if !providerpreset.IsMidjourneyImageModel(effectiveModel) {
		for _, mjKey := range midjourneySettingKeys {
			if _, hasExplicit := raw[mjKey]; !hasExplicit && strings.TrimSpace(base[mjKey]) != "" {
				patch[mjKey] = nil
			}
		}
	}
	if _, hasExplicitFmt := raw["outputFormat"]; !hasExplicitFmt && strings.TrimSpace(base["outputFormat"]) != "" {
		if !modelSupportsImageOutputFormat(domain, effectiveModel, base["outputFormat"]) {
			patch["outputFormat"] = nil
		}
	}
}

func modelImageCapability(domain Domain, modelKey string) *modelcatalog.ImageCapabilityConfig {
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
	return capCfg.Image
}

func modelSupportsImageOutputFormat(domain Domain, modelKey, rawFormat string) bool {
	return validateImageOutputFormat(domain, modelKey, rawFormat) == nil
}

func validateImageOutputFormat(domain Domain, modelKey, rawFormat string) error {
	fmtVal := strings.TrimSpace(rawFormat)
	if fmtVal == "" {
		return nil
	}
	imgCap := modelImageCapability(domain, modelKey)
	if imgCap == nil {
		return nil
	}
	if !imgCap.OutputFormat.Supported {
		return InvalidArg("invalid_parameter", "当前图片模型不支持自定义输出格式 outputFormat")
	}
	if len(imgCap.OutputFormat.Values) == 0 {
		return nil
	}
	for _, allowed := range imgCap.OutputFormat.Values {
		if strings.EqualFold(strings.TrimSpace(allowed), fmtVal) {
			return nil
		}
	}
	return InvalidArg("invalid_parameter", "当前图片模型不支持 outputFormat="+fmtVal+"，可选 "+strings.Join(imgCap.OutputFormat.Values, "、"))
}

func validateImageModelParameters(domain Domain, modelKey string, patch map[string]any, merged map[string]string) error {
	if strings.TrimSpace(modelKey) == "" {
		return nil
	}
	if !providerpreset.IsMidjourneyImageModel(modelKey) {
		for _, key := range midjourneySettingKeys {
			rawVal, exists := patch[key]
			if !exists || rawVal == nil {
				continue
			}
			if strings.TrimSpace(fmt.Sprint(rawVal)) != "" {
				return InvalidArg("invalid_parameter", "Midjourney 风格参数（mjRaw/mjQuality/mjStylize/mjChaos/mjNo/mjStyleCode）仅适用于 Midjourney 图片模型")
			}
		}
	}
	if rawFmt, cleared := patch["outputFormat"]; !cleared || rawFmt != nil {
		if err := validateImageOutputFormat(domain, modelKey, merged["outputFormat"]); err != nil {
			return err
		}
	}
	if fixed := modelFixedImageOutputs(domain, modelKey); fixed > 1 {
		if rawCount, explicit := patch["count"]; explicit && rawCount != nil {
			var count int
			switch typed := rawCount.(type) {
			case float64:
				count = int(typed)
			case int:
				count = typed
			default:
				count, _ = strconv.Atoi(strings.TrimSpace(fmt.Sprint(typed)))
			}
			if count != fixed {
				return InvalidArg("invalid_parameter", fmt.Sprintf("当前图片模型每次固定生成 %d 张（单节点固定 1 批 %d 张），请省略 count 或设为 %d", fixed, fixed, fixed))
			}
		}
	}
	return nil
}

func normalizeImageControlsPatch(raw json.RawMessage) (map[string]any, error) {
	var parsed map[string]any
	if err := decodeParams(raw, &parsed); err != nil || parsed == nil {
		return nil, InvalidArg("invalid_parameter", "imageControls 必须是键值对象或 null")
	}
	cleaned := make(map[string]any, len(parsed))
	for k, v := range parsed {
		key := strings.TrimSpace(k)
		if key == "" || len(key) > 64 {
			return nil, InvalidArg("invalid_parameter", "imageControls 键名无效")
		}
		if v == nil {
			continue
		}
		switch typed := v.(type) {
		case string, bool:
			cleaned[key] = typed
		case float64:
			if math.IsNaN(typed) || math.IsInf(typed, 0) {
				return nil, InvalidArg("invalid_parameter", "imageControls."+key+" 必须是有效数字")
			}
			cleaned[key] = typed
		default:
			return nil, InvalidArg("invalid_parameter", "imageControls."+key+" 必须是字符串、数字或布尔值")
		}
	}
	if len(cleaned) == 0 {
		return nil, nil
	}
	return cleaned, nil
}

// mergeImageControlsPatchWithNode implements documented per-key merge/delete
// semantics: passing {"imageControls": null} clears the entire object, while
// passing {"imageControls": {"seed": null}} deletes only "seed" and preserves
// existing keys on the node.
func mergeImageControlsPatchWithNode(node map[string]any, raw map[string]json.RawMessage, patch map[string]any) {
	rawField, exists := raw["imageControls"]
	if !exists {
		return
	}
	if strings.TrimSpace(string(rawField)) == "null" {
		patch["imageControls"] = nil
		return
	}
	var parsed map[string]any
	if err := decodeParams(rawField, &parsed); err != nil || parsed == nil {
		return
	}
	meta := dependencyMetadata(node)
	merged := make(map[string]any)
	if existing, ok := meta["imageControls"].(map[string]any); ok {
		for k, v := range existing {
			merged[k] = v
		}
	}
	for k, v := range parsed {
		key := strings.TrimSpace(k)
		if key == "" {
			continue
		}
		if v == nil {
			delete(merged, key)
			continue
		}
		merged[key] = v
	}
	if len(merged) == 0 {
		patch["imageControls"] = nil
		return
	}
	patch["imageControls"] = merged
}

func validateImageControlsPatchMutualExclusion(base map[string]string, patch map[string]any) error {
	transparent := strings.EqualFold(strings.TrimSpace(base["transparentBackground"]), "true")
	if rawT, exists := patch["transparentBackground"]; exists {
		transparent = strings.EqualFold(strings.TrimSpace(fmt.Sprint(rawT)), "true")
	}
	consistentEdit := false
	if rawControls, exists := patch["imageControls"]; exists && rawControls != nil {
		if m, ok := rawControls.(map[string]any); ok {
			if b, isBool := m["consistent_edit"].(bool); isBool {
				consistentEdit = b
			}
		}
	}
	if transparent && consistentEdit {
		return InvalidArg("invalid_parameter", "持续一致编辑（consistent_edit）与透明背景（transparentBackground）互斥，请先关闭其中一项")
	}
	return nil
}

func validateImageControlsMutualExclusion(node map[string]any, patch map[string]any) error {
	meta := dependencyMetadata(node)
	transparent := strings.EqualFold(strings.TrimSpace(dependencyString(meta, "transparentBackground")), "true")
	if rawT, exists := patch["transparentBackground"]; exists {
		transparent = strings.EqualFold(strings.TrimSpace(fmt.Sprint(rawT)), "true")
	}
	consistentEdit := false
	if existing, ok := meta["imageControls"].(map[string]any); ok {
		if b, isBool := existing["consistent_edit"].(bool); isBool {
			consistentEdit = b
		}
	}
	if rawControls, exists := patch["imageControls"]; exists {
		if rawControls == nil {
			consistentEdit = false
		} else if m, ok := rawControls.(map[string]any); ok {
			if b, isBool := m["consistent_edit"].(bool); isBool {
				consistentEdit = b
			} else if _, has := m["consistent_edit"]; !has {
				consistentEdit = false
			}
		}
	}
	if transparent && consistentEdit {
		return InvalidArg("invalid_parameter", "持续一致编辑（consistent_edit）与透明背景（transparentBackground）互斥，请先关闭其中一项")
	}
	return nil
}

func validateImageControlsForModel(domain Domain, modelKey string, patch map[string]any) error {
	rawControls, exists := patch["imageControls"]
	if !exists || rawControls == nil || strings.TrimSpace(modelKey) == "" {
		return nil
	}
	controls, ok := rawControls.(map[string]any)
	if !ok || len(controls) == 0 {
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
	if capCfg == nil || capCfg.Image == nil || len(capCfg.Image.Controls) == 0 {
		return InvalidArg("invalid_parameter", "当前图片模型不支持扩展参数 imageControls")
	}
	for key, value := range controls {
		spec, allowed := capCfg.Image.Controls[key]
		if !allowed {
			return InvalidArg("invalid_parameter", "当前图片模型不支持参数 imageControls."+key)
		}
		if err := validateDeclaredImageControlValue(key, value, spec); err != nil {
			return err
		}
	}
	return nil
}

func validateDeclaredImageControlValue(key string, value any, spec modelcatalog.ImageControlSpec) error {
	switch strings.ToLower(strings.TrimSpace(spec.Type)) {
	case "boolean":
		if _, ok := value.(bool); !ok {
			return InvalidArg("invalid_parameter", "imageControls."+key+" 必须是布尔值")
		}
	case "integer", "number":
		num, ok := value.(float64)
		if !ok || math.IsNaN(num) || math.IsInf(num, 0) {
			return InvalidArg("invalid_parameter", "imageControls."+key+" 必须是数字")
		}
		if strings.EqualFold(spec.Type, "integer") && math.Trunc(num) != num {
			return InvalidArg("invalid_parameter", "imageControls."+key+" 必须是整数")
		}
		if spec.Min != nil && num < *spec.Min {
			return InvalidArg("invalid_parameter", fmt.Sprintf("imageControls.%s 不能小于 %v", key, *spec.Min))
		}
		if spec.Max != nil && num > *spec.Max {
			return InvalidArg("invalid_parameter", fmt.Sprintf("imageControls.%s 不能大于 %v", key, *spec.Max))
		}
		if strings.EqualFold(spec.Type, "integer") && spec.Step != nil && *spec.Step > 0 && math.Trunc(*spec.Step) == *spec.Step {
			step := int64(*spec.Step)
			base := int64(0)
			if spec.Min != nil && math.Trunc(*spec.Min) == *spec.Min {
				base = int64(*spec.Min)
			}
			if (int64(num)-base)%step != 0 {
				return InvalidArg("invalid_parameter", fmt.Sprintf("imageControls.%s 必须按步长 %v 取值", key, *spec.Step))
			}
		}
		if len(spec.Enum) > 0 && !numberMatchesImageControlEnum(num, spec.Enum) {
			return InvalidArg("invalid_parameter", "imageControls."+key+" 取值无效")
		}
	case "string":
		str, ok := value.(string)
		if !ok {
			return InvalidArg("invalid_parameter", "imageControls."+key+" 必须是字符串")
		}
		trimmed := strings.TrimSpace(str)
		if trimmed == "" {
			return InvalidArg("invalid_parameter", "imageControls."+key+" 不能为空字符串")
		}
		if len(spec.Enum) > 0 {
			matched := false
			for _, opt := range spec.Enum {
				if s, ok := opt.(string); ok && strings.EqualFold(s, trimmed) {
					matched = true
					break
				}
			}
			if !matched {
				return InvalidArg("invalid_parameter", "imageControls."+key+" 取值无效")
			}
		}
		if spec.MaxChars > 0 && len([]rune(str)) > spec.MaxChars {
			return InvalidArg("invalid_parameter", fmt.Sprintf("imageControls.%s 长度不能超过 %d 字符", key, spec.MaxChars))
		}
	}
	return nil
}

func numberMatchesImageControlEnum(num float64, options []any) bool {
	for _, opt := range options {
		switch v := opt.(type) {
		case float64:
			if v == num {
				return true
			}
		case int:
			if float64(v) == num {
				return true
			}
		case int64:
			if float64(v) == num {
				return true
			}
		}
	}
	return false
}
