package operations

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"infinite-canvas/backend/internal/creativebible"
	"infinite-canvas/backend/internal/modelcatalog"
)

// PromptPrecheckWarning 描述提交付费生成前的 0 成本提示词/模型约束提醒。
// 仅作为结构化建议返给助手或调用方修正，不强行阻断创作者手动提交。
type PromptPrecheckWarning struct {
	NodeID   string `json:"nodeId"`
	Code     string `json:"code"`
	Severity string `json:"severity"` // "high" | "medium"
	Blocking bool   `json:"blocking"`
	Message  string `json:"message"`
	FixHint  string `json:"fixHint,omitempty"`
}

type promptPrecheckInput struct {
	NodeID           string
	Kind             string
	ModelKey         string
	Prompt           string
	Parameters       map[string]string
	ReferenceNodeIDs []string
	ExternalAssets   []ExternalAssetTargetRef
	Locale           string
}

var (
	reDecimalTimeRange       = regexp.MustCompile(`(?i)(?:^|[^\d.])(?:\d+\.\d+\s*(?:s|秒)?\s*[-–~]\s*\d+(?:\.\d+)?|\d+\s*(?:s|秒)?\s*[-–~]\s*\d+\.\d+)\s*(?:s\b|秒)`)
	reDecimalTimeHeader      = regexp.MustCompile(`(?i)(?:^|[\n；;。!！])\s*(?:\[|【)?(?:第\s*)?\d+\.\d+\s*(?:s|秒)(?:\]|】)?\s*(?:[:：起处切时]|\s)`)
	reIntegerTimeRange       = regexp.MustCompile(`(?i)(?:^|[^\d.])(\d+)\s*[-–~]\s*(\d+)\s*(?:s\b|秒)|(?:^|[^\d.])(\d+)\s*(?:s|秒)\s*[-–~]\s*(\d+)\s*(?:s\b|秒)`)
	reDurationModifierBefore = regexp.MustCompile(`(?:停顿|停留|持续|保持|维持|等待|静默|沉默|顿|隔|约|大概|大约|缓冲|预留|延迟|经过|长达|不到|超过|再过|余音|尾音|底音)\s*$`)
	reWan3AudioBoundary      = regexp.MustCompile(`(?i)无背景音乐|无\s*BGM|无配乐|no background music|配乐|背景音乐|弦乐|钢琴|交响|吉他|BGM`)
	reQuotedDialogue         = regexp.MustCompile(`[“"]([^”"\n]{2,160})[”"]`)
	reVisualSignBeforeQ      = regexp.MustCompile(`(?i)(?:牌匾|匾额|横匾|招牌|封条|字样|大字|标语|字幕|写着|书写|刻着|印着|文字|\bsign\b|\bplaque\b|\bbanner\b|\btitle\b|\bcaption\b|\btext\b|\breads\b|\bwritten\b)[^，。；\n]{0,16}$`)
	reDialogueCueBeforeQ     = regexp.MustCompile(`(?i)(?:说|道|问|喊|低语|耳语|开口|回答|回应|独白|旁白|台词|对白|冷笑|轻声|沉声|平静|冷静|缓慢|果断|\bsays?\b|\bsaid\b|\basks?\b|\basked\b|\bshouts?\b|\bshouted\b|\bwhispers?\b|\bwhispered\b|\bspeaks?\b|\bspoke\b|\breplies?\b|\breplied\b|\bdialogue\b|\bvoiceover\b|\bmonologue\b)[^，。；\n]{0,12}$`)
	reImageMissingRefHint    = regexp.MustCompile(`(?i)参考(?:这张|该|原|上述|前面|上文|那张|此)(?:图片|图)|基于(?:这张|该|原|此)(?:图片|图)|保留(?:原图|当前)(?:构图|角色|人物|画风|外貌)|与原图(?:一致|相同)|原图(?:中的|里的|角色|人物|风格)|延展(?:一组)?不同(?:景别|角度)|同一(?:角色|人物|主角)[^，。；\n]{0,12}(?:多角度|不同角度|不同景别)|@\[node:[^\]]+\]|\brefer(?:ence)?\s+(?:to\s+)?(?:this|the\s+original|the\s+attached)\s+image\b|\bbased\s+on\s+(?:this|the\s+original)\s+image\b|\bsame\s+(?:character|subject)\b[^,.;\n]{0,16}\b(?:angles?|views?|shots?)\b`)
)

type timeRangeMatch struct {
	start int
	end   int
	raw   string
}

func tailRunes(s string, maxRunes int) string {
	if maxRunes <= 0 || s == "" {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[len(runes)-maxRunes:])
}

func hasDecimalTimelineMarker(text string) bool {
	if reDecimalTimeHeader.MatchString(text) {
		return true
	}
	for _, loc := range reDecimalTimeRange.FindAllStringIndex(text, -1) {
		start := loc[0]
		matched := text[loc[0]:loc[1]]
		for i, r := range matched {
			if r >= '0' && r <= '9' {
				start = loc[0] + i
				break
			}
		}
		if reDurationModifierBefore.MatchString(tailRunes(text[:start], 10)) {
			continue
		}
		return true
	}
	return false
}

func extractPromptTimeRanges(text string) []timeRangeMatch {
	indices := reIntegerTimeRange.FindAllStringSubmatchIndex(text, -1)
	if len(indices) == 0 {
		return nil
	}
	out := make([]timeRangeMatch, 0, len(indices))
	for _, loc := range indices {
		sIdx0, sIdx1, eIdx0, eIdx1 := loc[2], loc[3], loc[4], loc[5]
		if sIdx0 < 0 {
			sIdx0, sIdx1, eIdx0, eIdx1 = loc[6], loc[7], loc[8], loc[9]
		}
		if sIdx0 < 0 || eIdx0 < 0 {
			continue
		}
		// 跳过动作时长短语（如“停顿1-2秒”“保持2-3秒”），只提取分镜时间轴区间。
		if reDurationModifierBefore.MatchString(tailRunes(text[:sIdx0], 10)) {
			continue
		}
		start, err1 := strconv.Atoi(text[sIdx0:sIdx1])
		end, err2 := strconv.Atoi(text[eIdx0:eIdx1])
		if err1 != nil || err2 != nil {
			continue
		}
		out = append(out, timeRangeMatch{start: start, end: end, raw: strings.TrimSpace(text[sIdx0:loc[1]])})
	}
	return out
}

func hasSeedanceTimelineMarkers(text string) bool {
	ranges := extractPromptTimeRanges(text)
	if len(ranges) >= 2 {
		return true
	}
	return len(ranges) == 1 && ranges[0].start == 0
}

func creativeBibleForCanvas(ctx *Context, canvasID string) *creativebible.Bible {
	if ctx == nil || ctx.DB() == nil || strings.TrimSpace(canvasID) == "" {
		return nil
	}
	bible, err := creativebible.GetForCanvas(ctx.DB(), ctx.UserID, canvasID)
	if err != nil || bible.IsEmpty() {
		return nil
	}
	return &bible
}

func agentCatalogForPrecheck(domain Domain) *modelcatalog.CatalogResponse {
	reader, ok := domain.(ModelCatalogReader)
	if !ok || reader == nil {
		return nil
	}
	catalog, err := reader.AgentModelCatalog()
	if err != nil {
		return nil
	}
	return catalog
}

func precheckCapabilityConfig(catalog *modelcatalog.CatalogResponse, modelKey string) *modelcatalog.ModelCapabilityConfig {
	if catalog == nil || strings.TrimSpace(modelKey) == "" {
		return nil
	}
	if _, m, found := findEstimateModel(catalog, modelKey); found {
		return estimateCapability(m.CapabilityConfig)
	}
	channelID, shortKey := splitEstimateModelKey(modelKey)
	if channelID != "" || shortKey == "" {
		return nil
	}
	for _, ch := range catalog.Channels {
		for _, m := range ch.Models {
			if m.ModelKey == shortKey || m.ID == shortKey {
				return estimateCapability(m.CapabilityConfig)
			}
		}
	}
	return nil
}

func evaluateGenerationPromptWarnings(in promptPrecheckInput, owned map[string]map[string]any, bible *creativebible.Bible, catalog *modelcatalog.CatalogResponse) []PromptPrecheckWarning {
	prompt := strings.TrimSpace(in.Prompt)
	kind := strings.ToLower(strings.TrimSpace(in.Kind))
	family := modelcatalog.ModelFamily(kind, in.ModelKey, "")
	isEn := strings.EqualFold(strings.TrimSpace(in.Locale), "en")
	warnings := []PromptPrecheckWarning{}
	add := func(code, severity, msg, hint string) {
		if isEn && code != "dialogue_pace_too_fast" && code != "video_ref_images_exceeded" && code != "video_ref_videos_exceeded" && code != "video_ref_audios_exceeded" && code != "image_ref_limit_exceeded" && code != "prompt_unwired_node_mention" && code != "bible_video_model_drift" {
			msg, hint = localizePromptWarningEN(code, msg, hint)
		}
		warnings = append(warnings, PromptPrecheckWarning{
			NodeID:   in.NodeID,
			Code:     code,
			Severity: severity,
			Blocking: severity == "high",
			Message:  msg,
			FixHint:  hint,
		})
	}
	pick := func(zh, en string) string {
		if isEn {
			return en
		}
		return zh
	}

	seconds := parsePositiveFiniteFloat(in.Parameters["seconds"])
	capCfg := precheckCapabilityConfig(catalog, in.ModelKey)
	rawAudio := strings.ToLower(strings.TrimSpace(in.Parameters["generateAudio"]))
	audioToggleSupported := false
	audioEnabled := rawAudio != "false"
	if capCfg != nil && capCfg.Video != nil {
		audioToggleSupported = capCfg.Video.GenerateAudio.Supported
		if rawAudio == "" && audioToggleSupported {
			audioEnabled = capCfg.Video.GenerateAudio.Default
		}
	}
	refImages, refVideos, refAudios := countReferenceModalities(in.ReferenceNodeIDs, in.ExternalAssets, owned)

	// 1. 单源模型目录能力硬上限（不依赖 prompt 是否已填，绝不按模型名在下游硬编码规格表）。
	if capCfg != nil {
		switch kind {
		case "video":
			if vc := capCfg.Video; vc != nil {
				if seconds > 0 && (vc.DurationSupported == nil || *vc.DurationSupported) {
					checkCatalogVideoDuration(vc.Duration, seconds, add)
				}
				if vc.References.MaxImages > 0 && refImages > vc.References.MaxImages {
					add("video_ref_images_exceeded", "high",
						pick(
							"当前视频模型参考图上限为 "+strconv.Itoa(vc.References.MaxImages)+" 张（已连 "+strconv.Itoa(refImages)+" 张）",
							"Connected reference images ("+strconv.Itoa(refImages)+") exceed this video model's limit ("+strconv.Itoa(vc.References.MaxImages)+").",
						),
						pick(
							"精简参考图至 ≤"+strconv.Itoa(vc.References.MaxImages)+" 张",
							"Reduce connected reference images to <="+strconv.Itoa(vc.References.MaxImages)+".",
						))
				}
				if vc.References.MaxVideos > 0 && refVideos > vc.References.MaxVideos {
					add("video_ref_videos_exceeded", "high",
						pick(
							"当前视频模型参考视频上限为 "+strconv.Itoa(vc.References.MaxVideos)+" 段（已连 "+strconv.Itoa(refVideos)+" 段）",
							"Connected reference videos ("+strconv.Itoa(refVideos)+") exceed this video model's limit ("+strconv.Itoa(vc.References.MaxVideos)+").",
						),
						pick(
							"精简参考视频至 ≤"+strconv.Itoa(vc.References.MaxVideos)+" 段",
							"Reduce connected reference videos to <="+strconv.Itoa(vc.References.MaxVideos)+".",
						))
				}
				if vc.References.MaxAudios > 0 && refAudios > vc.References.MaxAudios {
					add("video_ref_audios_exceeded", "high",
						pick(
							"当前视频模型参考音频上限为 "+strconv.Itoa(vc.References.MaxAudios)+" 段（已连 "+strconv.Itoa(refAudios)+" 段）",
							"Connected reference audios ("+strconv.Itoa(refAudios)+") exceed this video model's limit ("+strconv.Itoa(vc.References.MaxAudios)+").",
						),
						pick(
							"精简参考音频至 ≤"+strconv.Itoa(vc.References.MaxAudios)+" 段",
							"Reduce connected reference audios to <="+strconv.Itoa(vc.References.MaxAudios)+".",
						))
				}
			}
		case "image":
			if ic := capCfg.Image; ic != nil && ic.References.MaxImages > 0 && refImages > ic.References.MaxImages {
				add("image_ref_limit_exceeded", "high",
					pick(
						"当前图片模型参考图上限为 "+strconv.Itoa(ic.References.MaxImages)+" 张（已连 "+strconv.Itoa(refImages)+" 张）",
						"Connected reference images ("+strconv.Itoa(refImages)+") exceed this image model's limit ("+strconv.Itoa(ic.References.MaxImages)+").",
					),
					pick(
						"精简参考图至 ≤"+strconv.Itoa(ic.References.MaxImages)+" 张",
						"Reduce connected reference images to <="+strconv.Itoa(ic.References.MaxImages)+".",
					))
			}
		}
	}

	// 2. 与提示词文本无关的模型参数与参考组合纪律（先配参数、后写正文时也能立刻提示）。
	switch family {
	case "seedream-5.0":
		if strings.EqualFold(in.Parameters["transparentBackground"], "true") && refImages == 0 {
			add("seedream50_transparent_requires_alpha", "high",
				"Seedream 5.0 仅在传入带透明通道源图时保留透明底，无法原生无源抠图",
				"改用 Seedream 5.5 生成原生透明底，或先传入透明源图")
		}
	case "seed-audio-1.5":
		if strings.TrimSpace(in.Parameters["audioVoice"]) != "" {
			add("seed_audio_forbidden_voice_field", "high",
				"Seed Audio 1.5 不应填写 audioVoice 参数，角色音色由提示词与参考音频控制",
				"清除 audioVoice 字段，改用提示词与 @音频N 控制声线")
		}
		if refImages > 0 && refAudios > 0 {
			add("seed_audio_mixed_image_audio_refs", "high",
				"Seed Audio 1.5 不支持同时混传参考图与参考音频",
				"只保留其中一类参考连线")
		}
	}

	// 3. 提示词结构与边界校验（覆盖可确定性判定的连线、开关与时间轴硬约束）。
	if prompt != "" {
		if unwired := findUnwiredNodeMentions(prompt, in.NodeID, in.ReferenceNodeIDs); len(unwired) > 0 {
			add("prompt_unwired_node_mention", "high",
				pick(
					"提示词引用了未连接的画布节点："+strings.Join(unwired, "、"),
					"Prompt references unconnected canvas node(s): "+strings.Join(unwired, ", "),
				),
				pick(
					"请先通过 canvas.edges.create（或建节点时传 referenceNodeIds）连接上述节点，再提交生成",
					"Connect the node(s) with canvas.edges.create (or referenceNodeIds) before submitting.",
				))
		}
		if kind == "image" && refImages == 0 && len(in.ReferenceNodeIDs) == 0 && len(in.ExternalAssets) == 0 && reImageMissingRefHint.MatchString(prompt) {
			add("image_missing_reference_connection", "high",
				"提示词明确要求参考原图或延展角色，但当前图片节点未连接任何参考图，提交后会退化为纯文生图",
				"请先通过 canvas.edges.create（或建节点时传 referenceNodeIds）连接原图节点，并在提示词中按需用 @[node:<id>] 指明用途后再提交")
		}
		switch family {
		case "seedance-2.0", "seedance-2.0-fast", "seedance-2.0-mini":
			if hasDecimalTimelineMarker(prompt) {
				add("seedance_decimal_timestamp", "high",
					"Seedance 提示词包含小数秒时间戳，容易导致切镜与动作节拍错乱",
					"删除小数秒时间轴；Seedance 2.0 统一改用镜头序号（如 镜头1、镜头2）")
			}
			if hasSeedanceTimelineMarkers(prompt) {
				add("seedance20_timestamp_unstable", "high",
					"Seedance 2.0 系列对整数秒时间戳（如 0-3s / 3-6s）不稳定，易出现切点漂移或道具凭空刷出",
					"改为按“镜头1 / 镜头2”描述，或升级到 Seedance 2.5 使用整数秒轴")
			}

		case "seedance-2.5":
			if hasDecimalTimelineMarker(prompt) {
				add("seedance_decimal_timestamp", "high",
					"Seedance 2.5 分镜时间轴仅支持整数秒，禁止小数秒",
					"将所有小数秒时间轴取整为整数秒区间（如 0s-3s、3s-7s）")
			}

		case "wan-3.0":
			ranges := extractPromptTimeRanges(prompt)
			for _, r := range ranges {
				if r.end <= r.start {
					add("wan3_invalid_time_range", "high",
						"Wan 3.0 分镜时间区间无效："+r.raw,
						"确保每段结束秒数严格大于开始秒数")
					break
				}
			}
			if len(ranges) >= 2 {
				for i := 1; i < len(ranges); i++ {
					if ranges[i].start == 0 {
						continue
					}
					if ranges[i].start != ranges[i-1].end {
						add("wan3_non_contiguous_timeline", "high",
							"Wan 3.0 分镜时间未首尾相接："+ranges[i-1].raw+" -> "+ranges[i].raw,
							"按整数秒首尾相接排列分镜（如 0-3s、3-6s）")
						break
					}
				}
			}
			if audioEnabled && !reWan3AudioBoundary.MatchString(prompt) {
				add("wan3_missing_no_bgm", "medium",
					"Wan 3.0 是原生音画模型，未写配乐或无 BGM 约束时容易自动加廉价背景音乐",
					"不需要配乐时在声音段与末尾双向写明“无背景音乐（无BGM），仅保留真实环境音与拟音”")
			}
		}

		if kind == "video" && !audioEnabled && (audioToggleSupported || rawAudio == "false") && hasSpokenDialogue(prompt) {
			add("video_dialogue_audio_disabled", "high",
				"提示词包含台词对白，但当前视频节点原生音频处于关闭状态，生成后将没有对白声",
				"将 generateAudio 设为 \"true\"（若模型支持），或删去对白改为后期配音")
		}

		// 所有有声视频模型通用台词字数预算校验（防吞字、赶词与口型崩坏）。
		if kind == "video" && audioEnabled && seconds > 0 {
			dialogueChars := countQuotedDialogueCJK(prompt)
			maxRecommended := int(math.Ceil(seconds*4.5)) + 4
			if dialogueChars > maxRecommended {
				add("dialogue_pace_too_fast", "medium",
					pick(
						"当前镜头台词约 "+strconv.Itoa(dialogueChars)+" 字，超出 "+strconv.FormatFloat(seconds, 'f', -1, 64)+" 秒舒适语速上限（建议 ≤"+strconv.Itoa(int(math.Floor(seconds*4.0)))+" 字）",
						"Dialogue is ~"+strconv.Itoa(dialogueChars)+" chars for a "+strconv.FormatFloat(seconds, 'f', -1, 64)+"s shot (comfortably ≤"+strconv.Itoa(int(math.Floor(seconds*4.0)))+" chars)",
					),
					pick(
						"精简台词或拉长镜头时长，并在开口前预留 0.5–0.8 秒视觉缓冲防吞字",
						"Trim dialogue or extend duration, leaving a 0.5–0.8s visual lead-in before speech",
					))
			} else if dialogueChars == 0 {
				words := countQuotedDialogueWords(prompt)
				maxWords := int(math.Ceil(seconds*2.8)) + 2
				if words > maxWords {
					add("dialogue_pace_too_fast", "medium",
						pick(
							"当前镜头英文台词约 "+strconv.Itoa(words)+" 词，超出 "+strconv.FormatFloat(seconds, 'f', -1, 64)+" 秒舒适语速上限（建议 ≤"+strconv.Itoa(int(math.Floor(seconds*2.5)))+" 词）",
							"Dialogue is ~"+strconv.Itoa(words)+" words for a "+strconv.FormatFloat(seconds, 'f', -1, 64)+"s shot (comfortably ≤"+strconv.Itoa(int(math.Floor(seconds*2.5)))+" words)",
						),
						pick(
							"精简台词或拉长镜头时长，并在开口前预留 0.5–0.8 秒视觉缓冲防吞字",
							"Trim dialogue or extend duration, leaving a 0.5–0.8s visual lead-in before speech",
						))
				}
			}
		}
	}

	// 4. CreativeBible 整剧模型锁定与一手母图纪律校验。
	if bible != nil && bible.ProductionPolicy != nil {
		policy := bible.ProductionPolicy
		if kind == "video" && strings.TrimSpace(policy.PrimaryVideoModel) != "" && strings.TrimSpace(in.ModelKey) != "" {
			if !sameModelChoice(in.ModelKey, policy.PrimaryVideoModel) &&
				(strings.TrimSpace(policy.DraftVideoModel) == "" || !sameModelChoice(in.ModelKey, policy.DraftVideoModel)) {
				msg := pick(
					"当前视频节点模型（"+in.ModelKey+"）与设定集锁定的主力视频模型（"+policy.PrimaryVideoModel+"）不一致",
					"Video node model ("+in.ModelKey+") differs from the creative bible's primary video model ("+policy.PrimaryVideoModel+").",
				)
				if strings.TrimSpace(policy.DraftVideoModel) != "" {
					msg += pick("（试片模型："+policy.DraftVideoModel+"）", " (draft model: "+policy.DraftVideoModel+")")
				}
				add("bible_video_model_drift", "medium", msg,
					pick(
						"同剧主表演镜建议保持同一主模型防串戏；若本镜属高光特写或转场特例，确认合理后再提交",
						"Keep one primary video model across main shots for consistency, or proceed if intentional.",
					))
			}
		}
		if policy.FirstHandAnchorsOnly != nil && *policy.FirstHandAnchorsOnly && kind == "image" && hasChainedVideoReference(in.ReferenceNodeIDs, in.ExternalAssets, owned) {
			add("bible_chained_video_ref", "medium",
				"设定集已启用「仅一手母图」，当前图片节点引用了视频或其抽帧（链式二次参考）易导致多镜脸部漂移",
				"改为连线设定集中的一手角色/场景母图节点，避免拿生成视频或抽帧回喂下游首帧")
		}
	}

	return warnings
}

func checkCatalogVideoDuration(dur modelcatalog.VideoDurationConfig, seconds float64, add func(code, severity, msg, hint string)) {
	if dur.Selection == "enum" && len(dur.Values) > 0 {
		allowed := make([]string, 0, len(dur.Values))
		matched := false
		for _, v := range dur.Values {
			if v <= 0 {
				continue
			}
			allowed = append(allowed, strconv.Itoa(v))
			if math.Abs(seconds-float64(v)) < 1e-6 {
				matched = true
			}
		}
		if len(allowed) > 0 && !matched {
			add("video_duration_out_of_range", "high",
				"当前视频模型不支持 "+strconv.FormatFloat(seconds, 'f', -1, 64)+" 秒（目录可选 "+strings.Join(allowed, "/")+" 秒）",
				"将 seconds 调整为模型目录支持的时长档位")
		}
		return
	}
	minSec := float64(dur.Min)
	if dur.FractionalMin > 0 {
		minSec = dur.FractionalMin
	}
	if dur.Max > 0 && seconds > float64(dur.Max) {
		add("video_duration_exceeded", "high",
			"当前视频模型单次时长上限为 "+strconv.Itoa(dur.Max)+" 秒",
			"将 seconds 调整到 "+strconv.Itoa(dur.Max)+" 秒以内或拆分为多镜")
	} else if minSec > 0 && seconds < minSec {
		add("video_duration_below_min", "high",
			"当前视频模型单次时长下限为 "+strconv.FormatFloat(minSec, 'f', -1, 64)+" 秒",
			"将 seconds 调整到 ≥"+strconv.FormatFloat(minSec, 'f', -1, 64)+" 秒")
	}
}

type configuredNodeRef struct {
	NodeID string
	Kind   string
}

func evaluateConfiguredNodesPromptWarnings(ctx *Context, doc map[string]any, canvasID string, items []configuredNodeRef) []PromptPrecheckWarning {
	if len(items) == 0 {
		return nil
	}
	owned := map[string]map[string]any{}
	for _, rawNode := range canvasNodes(doc) {
		if node, ok := rawNode.(map[string]any); ok {
			if id, _ := node["id"].(string); id != "" {
				owned[id] = node
			}
		}
	}
	graph := newGenerationDependencyGraph(doc, owned)
	bible := creativeBibleForCanvas(ctx, canvasID)
	var catalog *modelcatalog.CatalogResponse
	var extResolver ExternalAssetResolver
	if ctx != nil {
		catalog = agentCatalogForPrecheck(ctx.Domain)
		extResolver = externalAssetResolverFromContext(ctx)
	}
	var all []PromptPrecheckWarning
	for _, item := range items {
		node := owned[item.NodeID]
		if node == nil {
			continue
		}
		meta := dependencyMetadata(node)
		externalAssets, _ := resolveNodeExternalAssets(node, extResolver)
		connectedSet := map[string]bool{}
		for _, id := range graph.inputs(item.NodeID, "") {
			connectedSet[id] = true
		}
		if cfg := graph.config[item.NodeID]; cfg != "" {
			for _, id := range graph.inputs(cfg, item.NodeID) {
				connectedSet[id] = true
			}
		}
		refIDs := make([]string, 0)
		for _, id := range uniqueTargetIDs(graph.references(item.NodeID, item.Kind)) {
			if connectedSet[id] {
				refIDs = append(refIDs, id)
			}
		}
		warnings := evaluateGenerationPromptWarnings(promptPrecheckInput{
			NodeID:           item.NodeID,
			Kind:             item.Kind,
			ModelKey:         nodeSelectedModel(node),
			Prompt:           effectiveGenerationPrompt(meta),
			Parameters:       stringParameters(meta),
			ReferenceNodeIDs: refIDs,
			ExternalAssets:   externalAssets,
			Locale:           contextLocale(ctx),
		}, owned, bible, catalog)
		all = append(all, warnings...)
	}
	return all
}

func attachSingleNodePromptWarnings(ctx *Context, doc map[string]any, canvasID, nodeID string, res map[string]any) {
	node := findDocNode(doc, nodeID)
	kind := nodeGenerationKind(node)
	if kind != "image" && kind != "video" && kind != "audio" {
		return
	}
	if warnings := evaluateConfiguredNodesPromptWarnings(ctx, doc, canvasID, []configuredNodeRef{{NodeID: nodeID, Kind: kind}}); len(warnings) > 0 {
		res["promptWarnings"] = warnings
	}
}

func attachProposePromptWarnings(ctx *Context, canvasID string, owned map[string]map[string]any, targets []GenerationTarget, targetsSummary []map[string]any, result map[string]any) {
	bible := creativeBibleForCanvas(ctx, canvasID)
	var catalog *modelcatalog.CatalogResponse
	if ctx != nil {
		catalog = agentCatalogForPrecheck(ctx.Domain)
	}
	var all []PromptPrecheckWarning
	for i := range targets {
		target := targets[i]
		warnings := evaluateGenerationPromptWarnings(promptPrecheckInput{
			NodeID:           target.NodeID,
			Kind:             target.Kind,
			ModelKey:         target.ModelKey,
			Prompt:           target.Prompt,
			Parameters:       target.Parameters,
			ReferenceNodeIDs: target.ReferenceNodeIDs,
			ExternalAssets:   target.ExternalAssets,
			Locale:           contextLocale(ctx),
		}, owned, bible, catalog)
		if len(warnings) > 0 {
			targetsSummary[i]["promptWarnings"] = warnings
			all = append(all, warnings...)
		}
	}
	if len(all) > 0 {
		result["promptWarnings"] = all
	}
}

func countReferenceModalities(refIDs []string, extAssets []ExternalAssetTargetRef, owned map[string]map[string]any) (images, videos, audios int) {
	for _, id := range refIDs {
		node := owned[id]
		if node == nil {
			continue
		}
		meta := dependencyMetadata(node)
		if dependencyString(meta, "workflowKind") == "character" && dependencyString(meta, "characterAssetId") != "" {
			repCount := 1
			switch raw := meta["entityRepresentationCount"].(type) {
			case float64:
				if raw > 1 {
					repCount = int(math.Min(8, math.Round(raw)))
				}
			case int:
				if raw > 1 {
					repCount = min(8, raw)
				}
			case int64:
				if raw > 1 {
					repCount = int(min(int64(8), raw))
				}
			}
			images += repCount
			if strings.EqualFold(dependencyString(meta, "characterVoiceStatus"), "ready") {
				if profile, ok := meta["characterVoiceProfile"].(map[string]any); ok && strings.EqualFold(dependencyString(profile, "provider"), "custom_sample") {
					audios++
				}
			}
			continue
		}
		switch strings.ToLower(strings.TrimSpace(dependencyString(node, "type"))) {
		case "image", "drawing", "colorgrade":
			images++
		case "video":
			videos++
		case "audio":
			audios++
		case "media-conversion":
			state, _ := meta["mediaConversion"].(map[string]any)
			if strings.EqualFold(strings.TrimSpace(dependencyString(state, "outputKind")), "video") {
				videos++
			} else {
				images++
			}
		}
	}
	for _, ext := range extAssets {
		switch strings.ToLower(strings.TrimSpace(ext.Kind)) {
		case "video":
			videos++
		case "audio":
			audios++
		default:
			images++
		}
	}
	return images, videos, audios
}

func hasChainedVideoReference(refIDs []string, extAssets []ExternalAssetTargetRef, owned map[string]map[string]any) bool {
	for _, id := range refIDs {
		node := owned[id]
		if node == nil {
			continue
		}
		nodeType := strings.ToLower(strings.TrimSpace(dependencyString(node, "type")))
		meta := dependencyMetadata(node)
		if nodeType == "video" {
			return true
		}
		if nodeType == "media-conversion" {
			state, _ := meta["mediaConversion"].(map[string]any)
			if strings.EqualFold(strings.TrimSpace(dependencyString(state, "outputKind")), "video") {
				return true
			}
		}
		// canvas.video.extract_frames / split_shots 派生的截帧节点类型为 image，带有 derivedKind 与 derivedFromNodeId。
		if kind := strings.TrimSpace(dependencyString(meta, "derivedKind")); strings.EqualFold(kind, "video_frame") || strings.EqualFold(kind, "video_shot_keyframe") {
			return true
		}
		if srcID := strings.TrimSpace(dependencyString(meta, "derivedFromNodeId")); srcID != "" {
			if srcNode := owned[srcID]; srcNode != nil && strings.EqualFold(strings.TrimSpace(dependencyString(srcNode, "type")), "video") {
				return true
			}
		}
	}
	for _, ext := range extAssets {
		if strings.EqualFold(strings.TrimSpace(ext.Kind), "video") {
			return true
		}
	}
	return false
}

func findUnwiredNodeMentions(prompt, selfNodeID string, refIDs []string) []string {
	if !strings.Contains(prompt, "@[") {
		return nil
	}
	matches := productionBracketMentionPattern.FindAllStringSubmatch(prompt, -1)
	if len(matches) == 0 {
		return nil
	}
	connected := make(map[string]bool, len(refIDs)+1)
	if trimmedSelf := strings.TrimSpace(selfNodeID); trimmedSelf != "" {
		connected[trimmedSelf] = true
	}
	for _, id := range refIDs {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			connected[trimmed] = true
		}
	}
	seen := map[string]bool{}
	var missing []string
	for _, match := range matches {
		var id string
		if match[1] == "external" {
			continue
		} else if match[1] == "node" {
			id = strings.TrimSpace(match[2])
		} else if match[3] != "" {
			id = strings.TrimSpace(match[3])
		}
		if id == "" || connected[id] || seen[id] {
			continue
		}
		seen[id] = true
		missing = append(missing, id)
	}
	return missing
}

func hasSpokenDialogue(prompt string) bool {
	if countQuotedDialogueCJK(prompt) > 0 {
		return true
	}
	indices := reQuotedDialogue.FindAllStringSubmatchIndex(prompt, -1)
	for _, loc := range indices {
		start, innerStart, innerEnd := loc[0], loc[2], loc[3]
		prefix := tailRunes(prompt[:start], 28)
		if reVisualSignBeforeQ.MatchString(prefix) && !reDialogueCueBeforeQ.MatchString(prefix) {
			continue
		}
		if !reDialogueCueBeforeQ.MatchString(prefix) {
			continue
		}
		inner := strings.TrimSpace(prompt[innerStart:innerEnd])
		if len(strings.Fields(inner)) >= 2 || len([]rune(inner)) >= 6 {
			return true
		}
	}
	return false
}

func countQuotedDialogueCJK(prompt string) int {
	indices := reQuotedDialogue.FindAllStringSubmatchIndex(prompt, -1)
	if len(indices) == 0 {
		return 0
	}
	total := 0
	for _, loc := range indices {
		start := loc[0]
		innerStart, innerEnd := loc[2], loc[3]
		prefix := tailRunes(prompt[:start], 24)
		// 跳过招牌、牌匾、封条等画面静态文字引用，仅统计台词/对白。
		if reVisualSignBeforeQ.MatchString(prefix) && !reDialogueCueBeforeQ.MatchString(prefix) {
			continue
		}
		inner := prompt[innerStart:innerEnd]
		cjk := 0
		for _, r := range inner {
			if unicode.Is(unicode.Han, r) {
				cjk++
			}
		}
		trimmedPrefix := strings.TrimSpace(prefix)
		hasColon := strings.HasSuffix(trimmedPrefix, "：") || strings.HasSuffix(trimmedPrefix, ":")
		if cjk > 0 && (reDialogueCueBeforeQ.MatchString(prefix) || hasColon || cjk >= 6) {
			total += cjk
		}
	}
	return total
}

func countQuotedDialogueWords(prompt string) int {
	indices := reQuotedDialogue.FindAllStringSubmatchIndex(prompt, -1)
	if len(indices) == 0 {
		return 0
	}
	total := 0
	for _, loc := range indices {
		start := loc[0]
		innerStart, innerEnd := loc[2], loc[3]
		prefix := tailRunes(prompt[:start], 28)
		if reVisualSignBeforeQ.MatchString(prefix) && !reDialogueCueBeforeQ.MatchString(prefix) {
			continue
		}
		trimmedPrefix := strings.TrimSpace(prefix)
		hasColon := strings.HasSuffix(trimmedPrefix, "：") || strings.HasSuffix(trimmedPrefix, ":")
		if !reDialogueCueBeforeQ.MatchString(prefix) && !hasColon {
			continue
		}
		total += len(strings.Fields(prompt[innerStart:innerEnd]))
	}
	return total
}

func sameModelChoice(a, b string) bool {
	na := strings.ToLower(strings.TrimSpace(a))
	nb := strings.ToLower(strings.TrimSpace(b))
	if na == "" || nb == "" {
		return false
	}
	if na == nb {
		return true
	}
	stripChannel := func(s string) string {
		if idx := strings.Index(s, "::"); idx >= 0 {
			return strings.TrimSpace(s[idx+2:])
		}
		return s
	}
	return stripChannel(na) == stripChannel(nb)
}
