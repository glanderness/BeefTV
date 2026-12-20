package modelcatalog

import (
	"encoding/json"
	"maps"
	"math"
	"slices"
	"strings"
)

// ProjectControls filters raw video generation controls against the declared
// capability allowlist (closed-world). When c is nil, nothing is retained.
func (c *VideoGenerationControlsCapability) ProjectControls(raw any, includeSyncMode bool) (map[string]any, bool) {
	if c == nil {
		return nil, false
	}
	source, ok := raw.(map[string]any)
	if !ok || len(source) == 0 {
		return nil, false
	}
	next := map[string]any{}
	if c.Seed != nil && *c.Seed {
		switch seed := source["seed"].(type) {
		case float64:
			if !math.IsNaN(seed) && !math.IsInf(seed, 0) && math.Trunc(seed) == seed && math.Abs(seed) <= 9007199254740991 {
				next["seed"] = seed
			}
		case int:
			next["seed"] = seed
		case int64:
			if seed >= -9007199254740991 && seed <= 9007199254740991 {
				next["seed"] = seed
			}
		case json.Number:
			if v, err := seed.Int64(); err == nil && v >= -9007199254740991 && v <= 9007199254740991 {
				next["seed"] = v
			}
		}
	}
	if mode, ok := source["prompt_expansion_mode"].(string); ok {
		mode = strings.TrimSpace(mode)
		if mode != "" && len(c.PromptExpansionModes) > 0 && slices.Contains(c.PromptExpansionModes, mode) {
			next["prompt_expansion_mode"] = mode
		}
	}
	if level, ok := source["damage_level"].(string); ok {
		level = strings.TrimSpace(level)
		if level != "" && len(c.DamageLevels) > 0 && slices.Contains(c.DamageLevels, level) {
			next["damage_level"] = level
		}
	}
	if c.HasAny() {
		if safety, ok := source["enable_safety_checker"].(bool); ok {
			next["enable_safety_checker"] = safety
		}
		if includeSyncMode {
			if syncMode, ok := source["sync_mode"].(bool); ok {
				next["sync_mode"] = syncMode
			}
		}
	}
	if len(next) == 0 {
		return nil, false
	}
	return next, true
}

// ProjectVideoMetadata projects raw node/request metadata through a declared
// VideoCapabilityConfig using closed-world allowlisting so unsupported fields
// from another model can never leak into outbound video requests.
// When v is nil (undeclared/opaque custom channel), raw is returned as-is.
func (v *VideoCapabilityConfig) ProjectVideoMetadata(raw map[string]any) map[string]any {
	if v == nil || len(raw) == 0 {
		return raw
	}
	next := maps.Clone(raw)
	if rawControls, exists := next["videoH3Options"]; exists {
		if projected, ok := v.Controls.ProjectControls(rawControls, false); ok {
			next["videoH3Options"] = projected
		} else {
			delete(next, "videoH3Options")
		}
	}
	if v.MiddleFrame == nil || !*v.MiddleFrame {
		delete(next, "videoMiddleFrameNodeId")
		delete(next, "videoMiddleFrameTime")
	}
	if v.ReferenceOrder == nil || !*v.ReferenceOrder {
		delete(next, "videoReferenceOrder")
	}
	if !v.Draft.Supported {
		delete(next, "videoDraftTaskId")
	}
	if len(v.Operations) > 0 {
		if storedOp, ok := next["videoEditOperation"].(string); ok {
			storedOp = strings.TrimSpace(storedOp)
			if storedOp != "" && !slices.Contains(v.Operations, storedOp) {
				delete(next, "videoEditOperation")
			}
		}
	}
	return next
}
