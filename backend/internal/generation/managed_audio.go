package generation

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/beeftv"
)

const (
	managedToolAudioMaxBytes int64 = 90 << 20
	managedToolVideoMaxBytes int64 = 200 << 20
)

func runManagedAudioTask(ctx context.Context, client *beeftv.MediaClient, input Input) (map[string]any, error) {
	request := beeftv.MediaRequest{TaskRef: SubmissionKeyFromContext(ctx), MediaType: "audio", Model: input.Config.Model}
	runtime, _ := RuntimeFromContext(ctx)
	if runtime.ManagedMedia == nil || request.TaskRef == "" {
		return nil, RequestPreparationError{Cause: errors.New("音频请求缺少持久化提交标识")}
	}
	sent, err := runtime.ManagedMedia.Sent(ctx)
	if err != nil {
		return nil, err
	}
	if sent {
		return executeManagedMedia(ctx, client, request, nil)
	}
	discovery, err := client.Discover(ctx)
	if err != nil {
		return nil, RequestPreparationError{Cause: err}
	}
	model := discovery.Models[input.Config.Model]
	capability, ok := model.Capabilities["audio"]
	if !ok || model.Version == "" {
		return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "当前模型暂不支持此音频生成方式", Action: "请切换支持该音频功能的模型后重试"}}
	}
	var localLimit int64
	if runtime.Limits != nil {
		localLimit, err = runtime.Limits.ResourceUploadBytes(ctx)
		if err != nil {
			return nil, RequestPreparationError{Cause: err}
		}
	}
	request.Operation = metadataString(input.Metadata, "audioOperation")
	if request.Operation == "" && len(capability.Operations) == 1 {
		request.Operation = capability.Operations[0]
	}
	if len(input.ReferenceImages) > 0 && !slices.Contains(capability.ReferenceKinds, "image") {
		return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "当前音频模型不支持参考图片", Action: "请切换支持全能参考的配音模型或移除参考图后重试"}}
	}
	if len(input.ReferenceAudios) > 0 && !slices.Contains(capability.ReferenceKinds, "audio") {
		return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "当前音频模型不支持参考音频", Action: "请切换支持全能参考的配音模型或移除参考音频后重试"}}
	}
	if len(input.ReferenceVideos) > 0 && !slices.Contains(capability.ReferenceKinds, "video") {
		return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "当前音频模型不支持参考视频", Action: "请移除参考视频或使用视频配音功能后重试"}}
	}
	if len(input.ReferenceImages) > 0 && len(input.ReferenceAudios) > 0 {
		return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "配音暂不支持同时传入参考图片与参考音频", Action: "请只保留其中一种参考素材后重试"}}
	}
	if request.Operation == "generate" {
		totalRefs := len(input.ReferenceImages) + len(input.ReferenceAudios) + len(input.ReferenceVideos)
		if totalRefs > 1 {
			return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "音乐生成单次仅支持传入 1 个参考素材（音频、图片或视频三选一）", Action: "请只保留其中 1 个参考节点后重试"}}
		}
		isInstrumental := false
		if value, exists := input.Metadata["audioIsInstrumental"]; exists {
			if b, ok := parseOptionalBool(value); ok {
				isInstrumental = b
			}
		}
		lyricsText := strings.TrimSpace(metadataString(input.Metadata, "audioLyrics"))
		musicMode := strings.ToLower(strings.TrimSpace(metadataString(input.Metadata, "audioMusicMode")))
		switch musicMode {
		case "":
		case "remix":
			if len(input.ReferenceAudios) != 1 || len(input.ReferenceImages) > 0 || len(input.ReferenceVideos) > 0 {
				return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "改词翻唱模式需要连接 1 段参考音频", Action: "请连接 1 段参考音频后再提交改词翻唱任务"}}
			}
		case "soundtrack":
			if len(input.ReferenceImages)+len(input.ReferenceVideos) != 1 || len(input.ReferenceAudios) > 0 {
				return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "画面配乐模式需要连接 1 张图片或 1 段视频", Action: "请连接 1 张参考图或 1 段参考视频后再提交画面配乐任务"}}
			}
		case "instrumental":
			if totalRefs > 0 {
				return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "纯音乐模式不支持连接参考素材", Action: "请断开参考素材或切换为改词翻唱/画面配乐模式后重试"}}
			}
			if lyricsText != "" && !isInstrumentalLyricsPlaceholder(lyricsText) {
				return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "纯音乐模式不支持填写歌词", Action: "请清空歌词或切换为歌词写歌模式后重试"}}
			}
			isInstrumental = true
		case "lyrics", "prompt":
			if totalRefs > 0 {
				return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "当前文字写歌模式不支持连接参考素材", Action: "请断开参考素材或切换为改词翻唱/画面配乐模式后重试"}}
			}
		default:
			return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "不支持的音乐模式：" + musicMode, Action: "请使用 prompt、lyrics、instrumental、remix 或 soundtrack"}}
		}
		if lyricsCtrl, hasLyrics := capability.Controls["lyrics"]; hasLyrics {
			activeRefKind := ""
			if len(input.ReferenceAudios) > 0 {
				activeRefKind = "audio"
			} else if len(input.ReferenceVideos) > 0 {
				activeRefKind = "video"
			} else if len(input.ReferenceImages) > 0 {
				activeRefKind = "image"
			}
			lyricsRequired := lyricsCtrl.Required || (len(lyricsCtrl.RequiredWhen) > 0 && imageControlVisible(lyricsCtrl.RequiredWhen, map[string]any{
				"reference_kind":  activeRefKind,
				"is_instrumental": isInstrumental,
			}, nil))
			if lyricsRequired && lyricsText == "" {
				reason := "当前参数条件下必须填写新歌词"
				if activeRefKind == "audio" {
					reason = "当前模式（歌曲混音/改词重唱）需要填写新歌词"
				}
				return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: reason, Action: "请在「新歌词」栏填入完整歌词（或将相连文本节点设为「用作歌词」）后重试"}}
			}
		}
	}
	refs := make([]beeftv.LocalMediaReference, 0, len(input.ReferenceImages)+len(input.ReferenceAudios)+len(input.ReferenceVideos))
	for _, image := range input.ReferenceImages {
		ref := managedReference(image, "reference")
		ref.Kind = "image"
		ref.MaxBytes = localLimit
		refs = append(refs, ref)
	}
	for _, video := range input.ReferenceVideos {
		role := "reference"
		if request.Operation == "video_dubbing" {
			role = "source"
		}
		ref := managedReference(video, role)
		ref.Kind = "video"
		ref.MaxBytes = localLimit
		if request.Operation == "video_dubbing" {
			ref.Purpose = beeftv.UploadPurposeMediaTool
			if ref.MaxBytes == 0 || ref.MaxBytes > managedToolVideoMaxBytes {
				ref.MaxBytes = managedToolVideoMaxBytes
			}
		}
		refs = append(refs, ref)
	}
	for _, audio := range input.ReferenceAudios {
		role := "reference"
		if request.Operation == "stem_separation" {
			role = "source"
		}
		ref := managedReference(audio, role)
		ref.Kind = "audio"
		ref.MaxBytes = localLimit
		if request.Operation == "stem_separation" {
			ref.Purpose = beeftv.UploadPurposeMediaTool
			if ref.MaxBytes == 0 || ref.MaxBytes > managedToolAudioMaxBytes {
				ref.MaxBytes = managedToolAudioMaxBytes
			}
		}
		refs = append(refs, ref)
	}
	request.Input.Prompt = WithSystemPrompt(input.Config, input.Prompt)
	formatKey, formatValue, formatErr := resolveManagedAudioFormat(capability, input.Config.AudioFormat)
	if formatErr != nil {
		return nil, formatErr
	}
	request.Options = map[string]any{}
	if formatKey != "" && formatValue != "" {
		request.Options[formatKey] = formatValue
	}
	if err := applyManagedAudioSampleRate(capability, input, formatValue, request.Options); err != nil {
		return nil, err
	}
	switch request.Operation {
	case "synthesize":
		instructions := strings.TrimSpace(input.Config.AudioInstructions)
		if !capability.SupportsOption("instructions") {
			instructions = ""
		}
		voice := strings.TrimSpace(input.Config.AudioVoice)
		if strings.EqualFold(voice, "auto") {
			voice = ""
		}
		voiceControl, hasVoiceControl := capability.Controls["voice"]
		supportsVoice := capability.SupportsOption("voice")
		voiceRequired := supportsVoice && (!hasVoiceControl || voiceControl.Required) && len(refs) == 0 && !capability.SupportsOption("instructions")
		if voice == "" && voiceRequired {
			return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "请选择当前模型支持的声音", Action: "请先在节点中选择可用音色后重试"}}
		}
		if voice != "" && supportsVoice {
			request.Options["voice"] = voice
		}
		if instructions != "" {
			request.Options["instructions"] = instructions
		}
		if emotion := strings.TrimSpace(input.Config.AudioEmotion); emotion != "" && capability.SupportsOption("emotion") {
			request.Options["emotion"] = emotion
		}
		if refText := strings.TrimSpace(input.Config.AudioRefText); refText != "" && capability.SupportsOption("ref_text") {
			request.Options["ref_text"] = refText
		}
		if lang := strings.TrimSpace(input.Config.AudioLanguage); lang != "" && capability.SupportsOption("language") {
			request.Options["language"] = lang
		}
		if err := applyManagedSpeechControls(capability, input, request.Options); err != nil {
			return nil, err
		}
	case "stem_separation":
		if len(input.ReferenceAudios) != 1 || len(input.ReferenceImages) > 0 || len(input.ReferenceVideos) > 0 {
			return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "音频分轨需要且仅支持 1 个源音频素材", Action: "请选择一个待分轨的音频节点后重试"}}
		}
	case "video_dubbing":
		if len(input.ReferenceVideos) != 1 || len(input.ReferenceImages) > 0 {
			return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "视频配音需要 1 个源视频素材", Action: "请选择一个待配音的视频节点后重试"}}
		}
		if strings.TrimSpace(request.Input.Prompt) == "" {
			return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "请填写视频配音的台词与声音描述", Action: "输入台词、情绪或音色要求后重试"}}
		}
		if err := applyManagedSpeechControls(capability, input, request.Options); err != nil {
			return nil, err
		}
	case "generate":
		isInstrumental := strings.EqualFold(strings.TrimSpace(metadataString(input.Metadata, "audioMusicMode")), "instrumental")
		if capability.SupportsOption("is_instrumental") {
			if value, exists := input.Metadata["audioIsInstrumental"]; exists {
				if b, ok := parseOptionalBool(value); ok {
					isInstrumental = isInstrumental || b
					request.Options["is_instrumental"] = isInstrumental
				}
			} else if isInstrumental {
				request.Options["is_instrumental"] = true
			}
		}
		if capability.SupportsOption("lyrics_optimizer") {
			if value, exists := input.Metadata["audioLyricsOptimizer"]; exists {
				if b, ok := parseOptionalBool(value); ok {
					request.Options["lyrics_optimizer"] = b
				}
			}
		}
		if !isInstrumental && strings.ToLower(strings.TrimSpace(metadataString(input.Metadata, "audioMusicMode"))) != "instrumental" && capability.SupportsOption("lyrics") {
			if value, exists := input.Metadata["audioLyrics"]; exists {
				if s, ok := value.(string); ok {
					if trimmed := strings.TrimSpace(s); trimmed != "" {
						request.Options["lyrics"] = trimmed
					}
				} else if value != nil {
					request.Options["lyrics"] = value
				}
			}
		}
		if !isInstrumental && capability.SupportsOption("gender") {
			if gender := strings.ToLower(strings.TrimSpace(metadataString(input.Metadata, "audioGender"))); gender != "" {
				request.Options["gender"] = gender
			}
		}
		if capability.SupportsOption("duration") {
			if rawDur, exists := input.Metadata["audioDuration"]; exists && rawDur != nil {
				rawStr, isStr := rawDur.(string)
				if !isStr || strings.TrimSpace(rawStr) != "" {
					dur, ok := parseOptionalPositiveInt(rawDur)
					if !ok {
						return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "目标音乐时长须为正整数秒", Action: "请调整目标时长或留空由模型自动决定后重试"}}
					}
					if ctrl, hasCtrl := capability.Controls["duration"]; hasCtrl {
						tooLow := ctrl.Min != nil && float64(dur) < *ctrl.Min
						tooHigh := ctrl.Max != nil && float64(dur) > *ctrl.Max
						if tooLow || tooHigh {
							reason := "目标音乐时长超出当前模型支持范围"
							if ctrl.Min != nil && ctrl.Max != nil {
								reason = fmt.Sprintf("目标音乐时长须为 %d～%d 秒之间的整数", int(math.Ceil(*ctrl.Min)), int(math.Floor(*ctrl.Max)))
							} else if ctrl.Min != nil {
								reason = fmt.Sprintf("目标音乐时长不能小于 %d 秒", int(math.Ceil(*ctrl.Min)))
							} else if ctrl.Max != nil {
								reason = fmt.Sprintf("目标音乐时长不能大于 %d 秒", int(math.Floor(*ctrl.Max)))
							}
							return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: reason, Action: "请调整目标时长或留空由模型自动决定后重试"}}
						}
					}
					request.Options["duration"] = dur
				}
			}
		}
		if !isInstrumental && capability.SupportsOption("styles") {
			if styles := parseOptionalStringSlice(input.Metadata["audioStyles"]); len(styles) > 0 {
				request.Options["styles"] = styles
			}
		}
		var startMs, endMs int
		hasStart, hasEnd := false, false
		if capability.SupportsOption("audio_start") {
			if start, ok := parseOptionalNonNegativeInt(input.Metadata["audioStart"]); ok {
				request.Options["audio_start"] = start
				startMs, hasStart = start, true
			}
		}
		if capability.SupportsOption("audio_end") {
			if end, ok := parseOptionalPositiveInt(input.Metadata["audioEnd"]); ok {
				request.Options["audio_end"] = end
				endMs, hasEnd = end, true
			}
		}
		if hasStart && hasEnd && endMs <= startMs {
			return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "配乐结束时间（audioEnd）必须大于起始时间（audioStart）", Action: "请调整起止毫秒数后重试"}}
		}
	default:
		return nil, RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "请选择当前音频模型支持的操作", Action: "请检查音频生成模式后重试"}}
	}
	return executeManagedMedia(ctx, client, request, refs)
}

func clampControlFloat(capability beeftv.MediaCapability, key string, val float64) float64 {
	if ctrl, ok := capability.Controls[key]; ok {
		if ctrl.Min != nil && val < *ctrl.Min {
			val = *ctrl.Min
		}
		if ctrl.Max != nil && val > *ctrl.Max {
			val = *ctrl.Max
		}
	}
	return val
}

func applyManagedSpeechControls(capability beeftv.MediaCapability, input Input, options map[string]any) error {
	if input.Config.AudioSpeed != "" && capability.SupportsOption("speed") {
		speed, err := strconv.ParseFloat(input.Config.AudioSpeed, 64)
		if err != nil || math.IsNaN(speed) || math.IsInf(speed, 0) {
			return RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "语速参数无效", Action: "请调整语速数值后重试"}}
		}
		options["speed"] = clampControlFloat(capability, "speed", speed)
	}
	if input.Config.AudioPitch != "" && capability.SupportsOption("pitch") {
		pitch, err := strconv.ParseFloat(input.Config.AudioPitch, 64)
		if err != nil || math.IsNaN(pitch) || math.IsInf(pitch, 0) {
			return RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "声调参数无效", Action: "请调整声调数值后重试"}}
		}
		rounded := int(math.Round(clampControlFloat(capability, "pitch", pitch)))
		if rounded != 0 {
			options["pitch"] = rounded
		}
	}
	if input.Config.AudioVolume != "" && capability.SupportsOption("volume") {
		volume, err := strconv.ParseFloat(input.Config.AudioVolume, 64)
		if err != nil || math.IsNaN(volume) || math.IsInf(volume, 0) {
			return RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "音量参数无效", Action: "请调整音量数值后重试"}}
		}
		clamped := clampControlFloat(capability, "volume", volume)
		if clamped != 1 {
			options["volume"] = clamped
		}
	}
	return nil
}

func applyManagedAudioSampleRate(capability beeftv.MediaCapability, input Input, formatValue string, options map[string]any) error {
	if !capability.SupportsOption("sample_rate") {
		return nil
	}
	raw := strings.TrimSpace(input.Config.AudioSampleRate)
	if raw == "" {
		raw = metadataString(input.Metadata, "audioSampleRate")
	}
	if formatValue == "ogg_opus" {
		options["sample_rate"] = 48000
		return nil
	}
	if raw == "" {
		return nil
	}
	rate, err := strconv.Atoi(raw)
	if err != nil || rate <= 0 {
		return RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "采样率参数无效", Action: "请选择模型支持的采样率后重试"}}
	}
	options["sample_rate"] = rate
	return nil
}

func resolveManagedAudioFormat(capability beeftv.MediaCapability, rawFormat string) (string, string, error) {
	requested := strings.ToLower(strings.TrimSpace(rawFormat))
	var formatKey string
	var control beeftv.MediaTaskControl
	hasControl := false
	for _, candidateKey := range []string{"output_format", "format"} {
		if spec, ok := capability.Controls[candidateKey]; ok {
			formatKey = candidateKey
			control = spec
			hasControl = true
			break
		}
	}
	if !hasControl {
		for _, candidateKey := range []string{"output_format", "format"} {
			if slices.Contains(capability.Options, candidateKey) {
				formatKey = candidateKey
				break
			}
		}
	}
	if hasControl && len(control.Enum) > 0 {
		allowed := make([]string, 0, len(control.Enum))
		for _, item := range control.Enum {
			if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
				allowed = append(allowed, strings.ToLower(strings.TrimSpace(s)))
			}
		}
		if len(allowed) > 0 {
			if requested == "" {
				return "", "", nil
			}
			for _, value := range allowed {
				if strings.EqualFold(value, requested) {
					return formatKey, value, nil
				}
			}
			return "", "", RequestPreparationError{Cause: PreparationUserError{
				Category: CategoryInvalidParams,
				Reason:   "当前模型不支持所选音频格式",
				Action:   "请选择模型支持的音频格式后重试",
			}}
		}
	}
	if formatKey != "" {
		if requested == "" {
			return "", "", nil
		}
		return formatKey, requested, nil
	}
	if requested != "" && requested != "mp3" {
		return "", "", RequestPreparationError{Cause: PreparationUserError{Category: CategoryInvalidParams, Reason: "当前模型不支持所选音频格式", Action: "请选择 MP3 格式后重试"}}
	}
	return "", "", nil
}

func parseOptionalBool(v any) (bool, bool) {
	switch val := v.(type) {
	case bool:
		return val, true
	case string:
		switch strings.ToLower(strings.TrimSpace(val)) {
		case "true", "1":
			return true, true
		case "false", "0":
			return false, true
		}
	}
	return false, false
}

func parseOptionalPositiveInt(v any) (int, bool) {
	n, ok := parseOptionalNonNegativeInt(v)
	if !ok || n <= 0 {
		return 0, false
	}
	return n, true
}

func parseOptionalNonNegativeInt(v any) (int, bool) {
	switch val := v.(type) {
	case int:
		if val >= 0 {
			return val, true
		}
	case float64:
		if !math.IsNaN(val) && !math.IsInf(val, 0) && val >= 0 && math.Trunc(val) == val {
			return int(val), true
		}
	case string:
		trimmed := strings.TrimSpace(val)
		if trimmed == "" {
			return 0, false
		}
		if n, err := strconv.Atoi(trimmed); err == nil && n >= 0 {
			return n, true
		}
	}
	return 0, false
}

func parseOptionalStringSlice(v any) []string {
	switch val := v.(type) {
	case []string:
		out := make([]string, 0, len(val))
		for _, item := range val {
			if t := strings.ToLower(strings.TrimSpace(item)); t != "" {
				out = append(out, t)
			}
		}
		return out
	case []any:
		out := make([]string, 0, len(val))
		for _, raw := range val {
			if s, ok := raw.(string); ok {
				if t := strings.ToLower(strings.TrimSpace(s)); t != "" {
					out = append(out, t)
				}
			}
		}
		return out
	case string:
		parts := strings.Split(val, ",")
		out := make([]string, 0, len(parts))
		for _, p := range parts {
			if t := strings.ToLower(strings.TrimSpace(p)); t != "" {
				out = append(out, t)
			}
		}
		return out
	}
	return nil
}

func isInstrumentalLyricsPlaceholder(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "[instrumental]", "instrumental", "(instrumental)", "no lyrics", "none", "n/a", "无", "纯音乐", "无歌词", "[纯音乐]":
		return true
	default:
		return false
	}
}
