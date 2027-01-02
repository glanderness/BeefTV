package operations

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"
)

const (
	FactRewriteModeAuto     = "auto"
	FactRewriteModeLLM      = "llm"
	FactRewriteModeTemplate = "template"

	maxFactRewriteCacheEntries = 256
	maxFactRewriteParts        = 4
	factRewriteTotalTimeout    = 45 * time.Second
)

// FactPromptRewriter is an optional domain capability that adapts a structured
// MediaFactIR into target-video-model native prompt prose (e.g. pure-English
// MiniMax H3 base-en.txt, flowing Kling 4.5 prose, or Seedance 2.5 director beats).
// Implementations fail open: compile_facts always falls back to the deterministic
// template if no rewriter or text model is available.
type FactPromptRewriter interface {
	RewriteFactPrompt(ctx context.Context, systemPrompt, userPrompt string) (model string, text string, err error)
}

type factRewriteCacheEntry struct {
	text  string
	model string
}

type factRewriteCache struct {
	mu      sync.Mutex
	entries map[string]factRewriteCacheEntry
	order   []string
}

var sharedFactRewriteCache = &factRewriteCache{
	entries: make(map[string]factRewriteCacheEntry),
}

func (c *factRewriteCache) get(key string) (factRewriteCacheEntry, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[key]
	return entry, ok
}

func (c *factRewriteCache) put(key string, entry factRewriteCacheEntry) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, exists := c.entries[key]; !exists {
		if len(c.order) >= maxFactRewriteCacheEntries {
			evict := c.order[0]
			c.order = c.order[1:]
			delete(c.entries, evict)
		}
		c.order = append(c.order, key)
	}
	c.entries[key] = entry
}

func normalizeFactRewriteMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case FactRewriteModeLLM:
		return FactRewriteModeLLM
	case FactRewriteModeTemplate:
		return FactRewriteModeTemplate
	default:
		return FactRewriteModeAuto
	}
}

func shouldApplyFactLLMRewrite(ir MediaFactIR, family, mode string, opts compileFactsOptions) bool {
	rw := normalizeFactRewriteMode(opts.RewriteMode)
	if rw == FactRewriteModeTemplate {
		return false
	}
	if mode != FactOutputVideoPrompt && mode != FactOutputFrameAndVideo {
		return false
	}
	repSpec := splitReplacementSubjectAndSetting(opts.ReplacementSubject, opts.ReplacementSetting)
	hasReplacement := strings.TrimSpace(repSpec.Combined) != ""
	isDirectRefSwap := hasReplacement && !opts.PreserveComposition &&
		(family == "seedance-2.5" || family == "happywan" || (family == "minimax-h3" && mode == FactOutputVideoPrompt))
	if rw == FactRewriteModeLLM {
		return !isDirectRefSwap
	}
	// Auto mode: keep 0-yuan deterministic templates for direct ref-video swaps
	// (Seedance 2.5 @视频1, HappyWan replace_element, and MiniMax H3 6-section Ref2VA),
	// and run lightweight contract rewrite for pure T2V / re-shoot prompts where
	// native prose/language contracts dominate quality.
	if isDirectRefSwap {
		return false
	}
	return len(ir.Shots) > 0 || strings.TrimSpace(ir.StyleDNA.VisualStyle) != ""
}

func applyFactPromptRewrite(ctx *Context, ir MediaFactIR, opts compileFactsOptions, result CompileFactsResult) CompileFactsResult {
	result.RewriteMode = FactRewriteModeTemplate
	if ctx == nil || !shouldApplyFactLLMRewrite(ir, result.TargetFamily, result.OutputMode, opts) {
		return result
	}
	rewriter, ok := ctx.Domain.(FactPromptRewriter)
	if !ok || rewriter == nil {
		return result
	}
	// Sanitize trademarked studio names and humanize internal entity/location IDs
	// before feeding FactIR JSON to the lightweight contract rewriter.
	ir = sanitizeCompiledFactIR(humanizeFactIRShots(ir))

	family := result.TargetFamily
	maxClipSec := result.MaxClipSec
	if maxClipSec <= 0 {
		maxClipSec = 15
	}
	windows := buildFactRewriteWindows(ir, maxClipSec)
	if len(windows) == 0 || len(windows) > maxFactRewriteParts {
		return result
	}

	reqCtx, cancel := context.WithTimeout(ctx.Context, factRewriteTotalTimeout)
	defer cancel()

	type partOutcome struct {
		part  CompiledPromptPart
		model string
		ok    bool
	}
	outcomes := make([]partOutcome, len(windows))
	var wg sync.WaitGroup
	for idx, win := range windows {
		wg.Add(1)
		go func(i int, w factRewriteWindow) {
			defer wg.Done()
			systemPrompt, userPrompt := buildFactRewritePrompts(ir, family, w.startSec, w.endSec, w.shots, opts)
			cacheKey := factRewriteCacheKey(family, systemPrompt, userPrompt)
			if cached, hit := sharedFactRewriteCache.get(cacheKey); hit {
				outcomes[i] = partOutcome{
					part: CompiledPromptPart{
						PartIndex: i + 1,
						StartSec:  round2(w.startSec),
						EndSec:    round2(w.endSec),
						Prompt:    cached.text,
					},
					model: cached.model,
					ok:    true,
				}
				return
			}
			model, text, err := rewriter.RewriteFactPrompt(reqCtx, systemPrompt, userPrompt)
			cleaned := cleanRewrittenPromptText(text)
			if err != nil || cleaned == "" || !validateRewrittenContract(family, cleaned) {
				cancel()
				return
			}
			sharedFactRewriteCache.put(cacheKey, factRewriteCacheEntry{text: cleaned, model: model})
			outcomes[i] = partOutcome{
				part: CompiledPromptPart{
					PartIndex: i + 1,
					StartSec:  round2(w.startSec),
					EndSec:    round2(w.endSec),
					Prompt:    cleaned,
				},
				model: model,
				ok:    true,
			}
		}(idx, win)
	}
	wg.Wait()

	rewrittenParts := make([]CompiledPromptPart, 0, len(windows))
	var usedModel string
	for _, out := range outcomes {
		if !out.ok {
			return result
		}
		rewrittenParts = append(rewrittenParts, out.part)
		if usedModel == "" {
			usedModel = out.model
		}
	}

	videoPrompt := joinCompiledParts(rewrittenParts)
	result.Parts = rewrittenParts
	result.PartCount = len(rewrittenParts)
	result.RewriteMode = FactRewriteModeLLM
	result.RewriteModel = usedModel
	if result.OutputMode == FactOutputFrameAndVideo {
		result.VideoPrompt = videoPrompt
		result.Text = "【首帧静态图提示词（先锁定画面与角色）】\n" + result.FramePrompt + "\n\n【动态视频提示词（图生视频动画指令）】\n" + videoPrompt
	} else {
		result.Text = videoPrompt
	}
	return result
}

type factRewriteWindow struct {
	startSec float64
	endSec   float64
	shots    []MediaFactShot
}

func buildFactRewriteWindows(ir MediaFactIR, maxClipSec int) []factRewriteWindow {
	totalDur := effectiveIRDuration(ir)
	if totalDur <= 0 {
		totalDur = 10
	}
	capSec := float64(maxClipSec)
	partCount := max(1, int(math.Ceil(math.Max(0.1, totalDur-0.35)/capSec)))
	if partCount > maxFactRewriteParts {
		return nil
	}
	segDur := totalDur / float64(partCount)
	windows := make([]factRewriteWindow, 0, partCount)
	for p := 0; p < partCount; p++ {
		s0 := segDur * float64(p)
		s1 := segDur * float64(p+1)
		if p == partCount-1 {
			s1 = totalDur
		}
		var shots []MediaFactShot
		for _, sh := range ir.Shots {
			if sh.EndSec > s0+0.05 && sh.StartSec < s1-0.05 {
				shots = append(shots, sh)
			}
		}
		windows = append(windows, factRewriteWindow{startSec: s0, endSec: s1, shots: shots})
	}
	return windows
}

func factRewriteCacheKey(family, systemPrompt, userPrompt string) string {
	h := sha256.New()
	h.Write([]byte("fact-rewrite-v1\x00"))
	h.Write([]byte(family))
	h.Write([]byte("\x00"))
	h.Write([]byte(systemPrompt))
	h.Write([]byte("\x00"))
	h.Write([]byte(userPrompt))
	return hex.EncodeToString(h.Sum(nil))
}

func cleanRewrittenPromptText(raw string) string {
	text := strings.TrimSpace(raw)
	if strings.HasPrefix(text, "```") {
		if idx := strings.Index(text, "\n"); idx >= 0 {
			text = strings.TrimSpace(text[idx+1:])
		}
		text = strings.TrimSuffix(text, "```")
		text = strings.TrimSpace(text)
	}
	return text
}

func validateRewrittenContract(family, text string) bool {
	if len([]rune(text)) < 24 {
		return false
	}
	if family == "minimax-h3" {
		lower := strings.ToLower(text)
		return strings.Contains(lower, "integrated_multimodal_description:") &&
			strings.Contains(lower, "overall_soundscape:") &&
			strings.Contains(lower, "non_diegetic_music:")
	}
	return true
}

func buildFactRewritePrompts(ir MediaFactIR, family string, startSec, endSec float64, shots []MediaFactShot, opts compileFactsOptions) (string, string) {
	durSec := math.Max(1, math.Round(endSec-startSec))
	repSpec := splitReplacementSubjectAndSetting(opts.ReplacementSubject, opts.ReplacementSetting)
	cleanEntities := make([]map[string]string, 0, len(ir.Entities))
	for _, e := range ir.Entities {
		cleanEntities = append(cleanEntities, map[string]string{
			"role":            entityRoleLabel(e.Role),
			"apparentGender":  e.ApparentGender,
			"appearance":      e.Appearance,
			"costumeAndProps": e.CostumeAndProps,
		})
	}
	cleanLocations := make([]map[string]string, 0, len(ir.Locations))
	for _, l := range ir.Locations {
		cleanLocations = append(cleanLocations, map[string]string{
			"name":    l.Name,
			"details": l.Details,
		})
	}
	payload := map[string]any{
		"clipDurationSec":     durSec,
		"windowStartSec":      round2(startSec),
		"windowEndSec":        round2(endSec),
		"styleDNA":            ir.StyleDNA,
		"entities":            cleanEntities,
		"locations":           cleanLocations,
		"shots":               shots,
		"includeAudio":        opts.IncludeAudio,
		"includeNegative":     opts.IncludeNegative,
		"preserveComposition": opts.PreserveComposition,
	}
	if opts.IncludeAudio {
		payload["audioFacts"] = ir.AudioFacts
	}
	if strings.TrimSpace(repSpec.Hero) != "" {
		payload["replacementSubject"] = repSpec.Hero
	}
	if strings.TrimSpace(repSpec.Setting) != "" {
		payload["replacementSetting"] = repSpec.Setting
	}
	rawJSON, _ := json.Marshal(payload)

	switch family {
	case "minimax-h3":
		i2vaNote := ""
		if opts.PreserveComposition || normalizeFactOutputMode(opts.OutputMode) == FactOutputFrameAndVideo {
			i2vaNote = "Start the output with this exact alignment header line before integrated_multimodal_description:\nFor the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n\n"
		}
		sys := "You are an expert MiniMax H3 video prompt director. Rewrite the provided structured video facts into ONE fluent, 100% pure-English MiniMax H3 native prompt following the exact three-section base-en.txt contract:\n" +
			i2vaNote +
			"integrated_multimodal_description: [Shot 1] ...\n\noverall_soundscape: ...\n\nnon_diegetic_music: ...\n\n" +
			"Hard rules:\n" +
			"1. Write strictly in natural cinematic English (except exact non-English spoken dialogue quoted inside <d>[Language] ...</d> if includeAudio is true). Never mix Chinese commentary into English headers.\n" +
			"2. Compress the entire clip window cleanly into one chronological continuous action progression without spoiling late visual transformations in the opening sentence.\n" +
			"3. If replacementSubject or replacementSetting is present, cleanly substitute them while keeping all action timing and camera blocking.\n" +
			"4. If includeAudio is false, state lips remain closed and no dialogue, and set overall_soundscape and non_diegetic_music to N/A. If includeAudio is true and there is no speech, explicitly write 'Lips remain closed; no human speech.'\n" +
			"5. If includeNegative is true, end integrated_multimodal_description with 'No subtitles, no captions, no watermark.'\n" +
			"6. Output ONLY the prompt text, with no markdown fences or explanations."
		return sys, fmt.Sprintf("Target duration: %.0fs. Structured facts JSON:\n%s", durSec, string(rawJSON))

	case "kling-4.5":
		sys := "你是可灵 Kling 4.5 Preview 导演级提示词编剧。请将输入的结构化视频事实 JSON 改写为一段流畅自然、可直接生片的中文电影化提示词（450–650 字以内）。\n" +
			"硬性要求：\n" +
			"1. 严禁使用【风格锁定】【主角锁定】【逐拍时序镜头】等模板标签或项目符号列表，改用连贯有画面感的自然段落。\n" +
			"2. 开篇定下画风、色彩、光影与主体外观，然后按时间推进写清运镜、动作起止、表情与互动变化，不提前剧透后半段变形。\n" +
			"3. 若提供 replacementSubject / replacementSetting，自然融入替换，不残留原主角冲突特征。\n" +
			"4. 若 includeAudio 为 true，自然融入原片台词原话（保留原语种）、关键拟音和配乐氛围；若为 false，仅写画面并注明静音/无对白。\n" +
			"5. 若 includeNegative 为 true，末尾自然收束「画面干净无字幕、无水印」。只输出提示词正文，不加解释或代码块。"
		return sys, fmt.Sprintf("目标片段时长：%.0f 秒。结构化事实 JSON：\n%s", durSec, string(rawJSON))

	case "seedance-2.5":
		useEnglish := strings.Contains(strings.ToLower(ir.AudioFacts.SpeechLanguage), "english") ||
			strings.Contains(ir.AudioFacts.SpeechLanguage, "英")
		langRule := "使用自然生动的中文导演分镜口吻编写"
		if useEnglish {
			langRule = "Write in vivid, natural English director beat style matching the English dialogue"
		}
		sys := "You are a Seedance 2.5 director prompt writer. Rewrite the structured video facts JSON into one ready-to-generate Seedance 2.5 prompt.\n" +
			"Hard rules:\n" +
			"1. " + langRule + ". Do NOT use rigid bracket headers like 【风格锁定】/【主角锁定】/【主体锁定】.\n" +
			"2. Open with a tight 2-sentence visual style, lighting, setting, and consistent character look.\n" +
			"3. Follow with crisp chronological timestamp beats (e.g. 0-3s, 3-6s...) covering exact camera moves, physical actions, facial reactions, and props within the clip duration; do not spoil late state changes in the intro.\n" +
			"4. If replacementSubject or replacementSetting is given, seamlessly replace them while preserving action rhythm and camera moves.\n" +
			"5. If includeAudio is true, include verbatim dialogue in its original language, concrete foley/SFX, and BGM mood. If includeAudio is false, omit sound and state silent/no audio.\n" +
			"6. If includeNegative is true, end with a concise no-subtitles / no-watermark constraint. Output ONLY the final prompt text, no markdown fences."
		return sys, fmt.Sprintf("Target clip duration: %.0fs. Structured facts JSON:\n%s", durSec, string(rawJSON))

	case "happywan":
		sys := "你是 HappyWan（2–45 秒长镜头电影视频模型）导演级提示词编剧。请将输入的结构化视频事实 JSON 改写为一段流畅自然、可直接文生视频的中文长镜提示词（380–650 字以内）。\n" +
			"硬性要求：\n" +
			"1. 严禁使用【风格锁定】【主角锁定】【主体锁定】等模板标题，也严禁出现 @视频1 或元素替换句式；写成完整连贯的中文导演叙述。\n" +
			"2. 开篇 1–2 句定下画风质感、光影氛围、主场景与角色稳定外貌，不提前剧透后半段的表情反转或变形结果；若提供 replacementSubject / replacementSetting，自然融入替换，不残留原主体冲突特征。\n" +
			"3. 按时间推进（如 0-4s、4-9s、9-15s）自然串起机位运动、人物连续动作、手部交互细节与情绪转折，维持全段同一套光影与美术风格。\n" +
			"4. 若 includeAudio 为 true，自然写明原语种逐字台词（标注说话人与语气）、关键拟音与配乐氛围；若无台词/无配乐或 includeAudio 为 false，显式写明「无台词、无背景音乐（无 BGM）」。\n" +
			"5. 若 includeNegative 为 true，末尾自然收束「画面干净无字幕、无水印」。只输出提示词正文，不加解释或代码块。"
		return sys, fmt.Sprintf("目标片段时长：%.0f 秒。结构化事实 JSON：\n%s", durSec, string(rawJSON))

	case "wan-3.0":
		sys := "你是阿里云万相 Wan 3.0 音视频分镜提示词编剧，请严格遵循百炼官方 Wan 3.0 契约将结构化视频事实 JSON 改写为可直接生成的中文多镜音视频提示词（380–620 字以内）。\n" +
			"硬性要求：\n" +
			"1. 按「画面总述（画风/场景/光影/角色外貌）→ 首尾相接整数秒分镜时间轴（每拍 2–5 秒，如 0-3s、3-7s、7-10s，严禁出现时间空白或重叠，且总时长严格等于目标时长）→ 声音设计 → 负向清单」组织，严禁使用【风格锁定】【主体锁定】等旧模板外壳。\n" +
			"2. 人物台词统一使用「角色说：“逐字原话”」格式（保留原语种），并在开口前留出动作起势缓冲，不提前剧透后半段造型或表情反转；若提供 replacementSubject / replacementSetting，自然融入替换，不残留原主体冲突特征。\n" +
			"3. 声音设计段明确写出关键环境音、拟音与配乐；若无台词或无配乐（或 includeAudio 为 false），必须在正文与末尾双向显式写明「无台词，无背景音乐（无 BGM）」。\n" +
			"4. 若 includeNegative 为 true，负向约束写在正文最末尾（格式：「负向：无画面烧录字幕，无水印，无多指畸变，无中途变脸」；无 BGM 时补上「无背景音乐」）。只输出提示词正文，不加解释或代码块。"
		return sys, fmt.Sprintf("目标片段时长：%.0f 秒。结构化事实 JSON：\n%s", durSec, string(rawJSON))

	default:
		sys := "你是 AI 视频提示词导演。请根据输入的结构化视频事实 JSON，改写为一段结构清晰、语言自然的中文视频生成提示词（350–600 字），去掉【风格锁定】【主体锁定】等生硬模板外壳，按时间顺序写清画风、主体外观、镜头运动、动作变化与声音氛围（includeAudio 为 false 时不写声音）。只输出提示词正文，不加解释或代码块。"
		return sys, fmt.Sprintf("目标模型：%s，时长：%.0f 秒。结构化事实 JSON：\n%s", family, durSec, string(rawJSON))
	}
}
