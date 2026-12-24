package operations

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"

	"infinite-canvas/backend/internal/modelcatalog"
)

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
