package operations

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

type parsedAudioCapability struct {
	Operations     []string
	ReferenceKinds []string
	Options        []string
	OutputFormats  []string
	Controls       map[string]parsedAudioControl
}

type parsedAudioControl struct {
	Max          *int           `json:"max"`
	Enum         []any          `json:"enum"`
	Default      any            `json:"default"`
	Required     bool           `json:"required"`
	RequiredWhen map[string]any `json:"required_when"`
}

func parseAudioModelCapability(domain Domain, modelKey string) (*parsedAudioCapability, bool) {
	if strings.TrimSpace(modelKey) == "" {
		return nil, false
	}
	reader, ok := domain.(ModelCatalogReader)
	if !ok || reader == nil {
		return nil, false
	}
	catalog, err := reader.AgentModelCatalog()
	if err != nil || catalog == nil {
		return nil, false
	}
	_, foundModel, found := findEstimateModel(catalog, modelKey)
	if !found || len(foundModel.MediaCapabilities) == 0 {
		return nil, false
	}
	return parseAudioCapabilityJSON(foundModel.MediaCapabilities)
}

func parseAudioCapabilityJSON(raw json.RawMessage) (*parsedAudioCapability, bool) {
	if len(raw) == 0 {
		return nil, false
	}
	var parsed struct {
		Audio *struct {
			Operations          []string                      `json:"operations"`
			ReferenceKinds      []string                      `json:"reference_kinds"`
			ReferenceKindsCamel []string                      `json:"referenceKinds"`
			Options             []string                      `json:"options"`
			OutputFormats       []string                      `json:"output_formats"`
			OutputFormatsCamel  []string                      `json:"outputFormats"`
			Controls            map[string]parsedAudioControl `json:"controls"`
		} `json:"audio"`
	}
	if json.Unmarshal(raw, &parsed) != nil || parsed.Audio == nil {
		return nil, false
	}
	refKinds := parsed.Audio.ReferenceKinds
	if len(refKinds) == 0 {
		refKinds = parsed.Audio.ReferenceKindsCamel
	}
	formats := parsed.Audio.OutputFormats
	if len(formats) == 0 {
		formats = parsed.Audio.OutputFormatsCamel
	}
	return &parsedAudioCapability{
		Operations:     parsed.Audio.Operations,
		ReferenceKinds: refKinds,
		Options:        parsed.Audio.Options,
		OutputFormats:  formats,
		Controls:       parsed.Audio.Controls,
	}, true
}

func (c *parsedAudioCapability) supportsOption(name string) bool {
	if c == nil {
		return false
	}
	if slices.Contains(c.Options, name) {
		return true
	}
	_, hasCtrl := c.Controls[name]
	return hasCtrl
}

func (c *parsedAudioCapability) enumValues(controlName string) []string {
	if c == nil {
		return nil
	}
	ctrl, ok := c.Controls[controlName]
	if !ok || len(ctrl.Enum) == 0 {
		return nil
	}
	out := make([]string, 0, len(ctrl.Enum))
	for _, item := range ctrl.Enum {
		if s := strings.TrimSpace(fmt.Sprint(item)); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func (c *parsedAudioCapability) defaultVoice() string {
	if c == nil {
		return ""
	}
	if ctrl, ok := c.Controls["voice"]; ok {
		if ctrl.Default != nil {
			if s := strings.TrimSpace(fmt.Sprint(ctrl.Default)); s != "" && s != "<nil>" {
				return s
			}
		}
		for _, candidate := range c.enumValues("voice") {
			if !strings.EqualFold(candidate, "auto") {
				return candidate
			}
		}
	}
	return ""
}

func (c *parsedAudioCapability) voiceRequired() bool {
	if c == nil || !c.supportsOption("voice") {
		return false
	}
	if ctrl, ok := c.Controls["voice"]; ok {
		return ctrl.Required
	}
	return false
}

func matchEnumCaseInsensitive(value string, allowed []string) (string, bool) {
	for _, candidate := range allowed {
		if strings.EqualFold(candidate, value) {
			return candidate, true
		}
	}
	return "", false
}

var knownBuiltinPresetVoiceSet = map[string]struct{}{
	// Qwen3-TTS built-in voices
	"vivian": {}, "serena": {}, "uncle_fu": {}, "dylan": {}, "eric": {},
	"ryan": {}, "aiden": {}, "ono_anna": {}, "sohee": {},
	// OpenAI built-in voices
	"alloy": {}, "ash": {}, "ballad": {}, "coral": {}, "echo": {},
	"fable": {}, "nova": {}, "onyx": {}, "sage": {}, "shimmer": {},
	"verse": {}, "marin": {}, "cedar": {},
	// MiniMax built-in voices
	"male-qn-qingse": {}, "male-qn-jingying": {}, "male-qn-badao": {}, "male-qn-daxuesheng": {},
	"female-shaonv": {}, "female-yujie": {}, "female-chengshu": {}, "female-tianmei": {},
	"presenter_male": {}, "presenter_female": {},
	"audiobook_male_1": {}, "audiobook_male_2": {}, "audiobook_female_1": {}, "audiobook_female_2": {},
	"clever_boy": {}, "cute_boy": {}, "lovely_girl": {},
	"junlang_nanyou": {}, "chunzhen_xuedi": {}, "qiaopi_mengmei": {},
}

// isKnownCrossFamilyPresetVoice reports whether value is a recognized built-in
// preset voice from another model family that is NOT in allowed. Unknown voice
// IDs (such as user custom/cloned voice IDs, even if named like female-custom-01
// or zh_myclone) return false so Agent and Web preserve them identically.
func isKnownCrossFamilyPresetVoice(value string, allowed []string) bool {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return false
	}
	if _, matched := matchEnumCaseInsensitive(trimmed, allowed); matched {
		return false
	}
	lower := strings.ToLower(trimmed)
	if lower == "auto" {
		return true
	}
	if _, ok := knownBuiltinPresetVoiceSet[lower]; ok {
		return true
	}
	supportsBigttsFamily := false
	for _, candidate := range allowed {
		lc := strings.ToLower(strings.TrimSpace(candidate))
		if strings.HasSuffix(lc, "_bigtts") || strings.HasPrefix(lc, "icl_") {
			supportsBigttsFamily = true
			break
		}
	}
	if !supportsBigttsFamily && (strings.HasSuffix(lower, "_bigtts") || strings.HasPrefix(lower, "icl_")) {
		return true
	}
	return false
}

// sanitizeAudioParametersForModel strips stale audio settings (such as another
// model's preset voice, emotion, or unsupported instructions/ref_text) using
// the catalog's declared media_capabilities while preserving custom/cloned
// voice IDs and ensuring required voices fall back to the model default.
func sanitizeAudioParametersForModel(domain Domain, modelKey string, parameters map[string]string) {
	if parameters == nil || strings.TrimSpace(modelKey) == "" {
		return
	}
	cap, ok := parseAudioModelCapability(domain, modelKey)
	if !ok {
		return
	}

	if !cap.supportsOption("voice") {
		delete(parameters, "audioVoice")
	} else {
		allowed := cap.enumValues("voice")
		defaultVoice := cap.defaultVoice()
		v := strings.TrimSpace(parameters["audioVoice"])
		if v != "" {
			if canonical, matched := matchEnumCaseInsensitive(v, allowed); matched {
				parameters["audioVoice"] = canonical
			} else if len(allowed) > 0 && isKnownCrossFamilyPresetVoice(v, allowed) {
				if cap.voiceRequired() && defaultVoice != "" {
					parameters["audioVoice"] = defaultVoice
				} else {
					delete(parameters, "audioVoice")
				}
			}
		} else if cap.voiceRequired() && defaultVoice != "" && !cap.supportsOption("instructions") && !slices.Contains(cap.ReferenceKinds, "audio") {
			parameters["audioVoice"] = defaultVoice
		}
	}

	if !cap.supportsOption("emotion") {
		delete(parameters, "audioEmotion")
	} else if v := strings.TrimSpace(parameters["audioEmotion"]); v != "" {
		if allowed := cap.enumValues("emotion"); len(allowed) > 0 {
			if canonical, matched := matchEnumCaseInsensitive(v, allowed); matched {
				parameters["audioEmotion"] = canonical
			} else {
				delete(parameters, "audioEmotion")
			}
		}
	}

	if !cap.supportsOption("language") {
		delete(parameters, "audioLanguage")
	} else if v := strings.TrimSpace(parameters["audioLanguage"]); v != "" {
		if allowed := cap.enumValues("language"); len(allowed) > 0 {
			if canonical, matched := matchEnumCaseInsensitive(v, allowed); matched {
				parameters["audioLanguage"] = canonical
			} else {
				delete(parameters, "audioLanguage")
			}
		}
	}

	for paramKey, optKey := range map[string]string{
		"audioInstructions":    "instructions",
		"audioRefText":         "ref_text",
		"audioSpeed":           "speed",
		"audioPitch":           "pitch",
		"audioVolume":          "volume",
		"audioSampleRate":      "sample_rate",
		"audioLyrics":          "lyrics",
		"audioIsInstrumental":  "is_instrumental",
		"audioLyricsOptimizer": "lyrics_optimizer",
		"audioGender":          "gender",
		"audioDuration":        "duration",
		"audioStyles":          "styles",
		"audioStart":           "audio_start",
		"audioEnd":             "audio_end",
	} {
		if !cap.supportsOption(optKey) {
			delete(parameters, paramKey)
		}
	}
	if v := strings.TrimSpace(parameters["audioGender"]); v != "" {
		if allowed := cap.enumValues("gender"); len(allowed) > 0 {
			if canonical, matched := matchEnumCaseInsensitive(v, allowed); matched {
				parameters["audioGender"] = canonical
			} else {
				delete(parameters, "audioGender")
			}
		}
	}

	if v := strings.TrimSpace(parameters["audioFormat"]); v != "" {
		allowedFormats := cap.enumValues("output_format")
		if len(allowedFormats) == 0 {
			allowedFormats = cap.enumValues("format")
		}
		if len(allowedFormats) == 0 {
			allowedFormats = cap.OutputFormats
		}
		if len(allowedFormats) > 0 {
			if canonical, matched := matchEnumCaseInsensitive(v, allowedFormats); matched {
				parameters["audioFormat"] = canonical
			} else {
				delete(parameters, "audioFormat")
			}
		}
	}
}

// resolveBoundAudioLyricsText resolves the effective lyrics text for an audio
// node. When audioLyricsNodeId points to a connected text node, that node's
// text is authoritative even when empty (never falling back to stale inline
// audioLyrics).
func resolveBoundAudioLyricsText(graph generationDependencyGraph, nodes map[string]map[string]any, nodeID string, meta map[string]any) (string, bool) {
	if lyricsNodeID := strings.TrimSpace(dependencyString(meta, "audioLyricsNodeId")); lyricsNodeID != "" && slices.Contains(graph.incoming[nodeID], lyricsNodeID) {
		if src := nodes[lyricsNodeID]; src != nil && dependencyString(src, "type") == "text" {
			srcMeta := dependencyMetadata(src)
			for _, k := range []string{"content", "composerContent", "prompt"} {
				if txt := strings.TrimSpace(dependencyString(srcMeta, k)); txt != "" {
					return txt, true
				}
			}
			return "", true
		}
	}
	return strings.TrimSpace(dependencyString(meta, "audioLyrics")), false
}

func matchesAudioRequiredWhen(cond map[string]any, values map[string]any) bool {
	if len(cond) == 0 {
		return false
	}
	for key, expected := range cond {
		actual, ok := values[key]
		if !ok {
			return false
		}
		if expectedBool, isBool := expected.(bool); isBool {
			actualBool, okBool := actual.(bool)
			if !okBool {
				actualBool = strings.EqualFold(strings.TrimSpace(fmt.Sprint(actual)), "true") || strings.TrimSpace(fmt.Sprint(actual)) == "1"
			}
			if actualBool != expectedBool {
				return false
			}
			continue
		}
		if !strings.EqualFold(strings.TrimSpace(fmt.Sprint(actual)), strings.TrimSpace(fmt.Sprint(expected))) {
			return false
		}
	}
	return true
}

func activeAudioReferenceKind(refs []string, nodes map[string]map[string]any, externalAssets []ExternalAssetTargetRef) string {
	hasAudio, hasVideo, hasImage := false, false, false
	for _, refID := range refs {
		switch dependencyString(nodes[refID], "type") {
		case "audio":
			hasAudio = true
		case "video":
			hasVideo = true
		case "image", "drawing":
			hasImage = true
		}
	}
	for _, ext := range externalAssets {
		switch strings.ToLower(strings.TrimSpace(ext.Kind)) {
		case "audio":
			hasAudio = true
		case "video":
			hasVideo = true
		case "image":
			hasImage = true
		}
	}
	if hasAudio {
		return "audio"
	}
	if hasVideo {
		return "video"
	}
	if hasImage {
		return "image"
	}
	return ""
}

func validateProposalAudioLyrics(domain Domain, modelKey string, meta map[string]any, refs []string, nodes map[string]map[string]any, externalAssets []ExternalAssetTargetRef, resolvedLyrics string) error {
	audioCap, ok := parseAudioModelCapability(domain, modelKey)
	if !ok {
		return nil
	}
	audioOp := strings.ToLower(strings.TrimSpace(dependencyString(meta, "audioOperation")))
	if audioOp != "" && audioOp != "generate" {
		return nil
	}
	lyricsCtrl, hasLyrics := audioCap.Controls["lyrics"]
	if !hasLyrics {
		return nil
	}
	musicMode := strings.ToLower(strings.TrimSpace(dependencyString(meta, "audioMusicMode")))
	activeRefKind := activeAudioReferenceKind(refs, nodes, externalAssets)
	if musicMode == "remix" && activeRefKind != "audio" {
		return InvalidArg("missing_audio_reference", "改词翻唱模式请先连入 1 段参考音频")
	}
	if strings.TrimSpace(resolvedLyrics) != "" {
		return nil
	}
	isInstrumental := strings.EqualFold(strings.TrimSpace(dependencyString(meta, "audioIsInstrumental")), "true") || musicMode == "instrumental"
	required := lyricsCtrl.Required || matchesAudioRequiredWhen(lyricsCtrl.RequiredWhen, map[string]any{
		"reference_kind":  activeRefKind,
		"is_instrumental": isInstrumental,
	})
	if !required && musicMode == "remix" {
		required = true
	}
	if !required {
		return nil
	}
	if activeRefKind == "audio" || musicMode == "remix" {
		return InvalidArg("missing_audio_lyrics", "改词翻唱模式必须填写新歌词：请直填 audioLyrics 或将相连文本节点 ID 填入 audioLyricsNodeId")
	}
	return InvalidArg("missing_audio_lyrics", "当前参数条件下必须填写新歌词：请直填 audioLyrics 或将相连文本节点 ID 填入 audioLyricsNodeId")
}

func validateAudioRemixPrompt(meta map[string]any, refs []string, nodes map[string]map[string]any, externalAssets []ExternalAssetTargetRef) error {
	musicMode := strings.ToLower(strings.TrimSpace(dependencyString(meta, "audioMusicMode")))
	activeRefKind := activeAudioReferenceKind(refs, nodes, externalAssets)
	if (musicMode == "remix" || (musicMode == "" && activeRefKind == "audio")) && effectiveGenerationPrompt(meta) == "" {
		return InvalidArg("missing_prompt", "改词翻唱模式必须填写风格与人声提示词（prompt）")
	}
	return nil
}

func applyProposalAudioLyricsAndValidate(domain Domain, modelKey string, graph generationDependencyGraph, nodes map[string]map[string]any, nodeID string, meta map[string]any, refs []string, externalAssets []ExternalAssetTargetRef, paramsMap map[string]string) error {
	resolvedLyrics, usedBinding := resolveBoundAudioLyricsText(graph, nodes, nodeID, meta)
	if usedBinding {
		if resolvedLyrics != "" {
			paramsMap["audioLyrics"] = resolvedLyrics
		} else {
			delete(paramsMap, "audioLyrics")
		}
		sanitizeAudioParametersForModel(domain, modelKey, paramsMap)
	}
	if err := validateProposalAudioLyrics(domain, modelKey, meta, refs, nodes, externalAssets, resolvedLyrics); err != nil {
		return err
	}
	if isMusicGenerateTarget(domain, modelKey, meta) {
		if err := validateAudioRemixPrompt(meta, refs, nodes, externalAssets); err != nil {
			return err
		}
	}
	return nil
}
