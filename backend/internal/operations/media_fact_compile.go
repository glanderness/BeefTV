package operations

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strings"

	"infinite-canvas/backend/internal/modelcatalog"
)

const (
	FactOutputVideoPrompt     = "video_prompt"
	FactOutputStoryboardTable = "storyboard_table"
	FactOutputFrameAndVideo   = "frame_and_video"
	FactOutputStyleDNA        = "style_dna"
	FactOutputFactJSON        = "fact_json"
)

type compileFactsOptions struct {
	OutputMode          string
	TargetModel         string
	IncludeNegative     bool
	IncludeAudio        bool
	SeparateLocks       bool
	PreserveComposition bool
	ReplacementSubject  string
	ReplacementSetting  string
	RewriteMode         string
}

type mediaCompileFactsArgs struct {
	CanvasID            string      `json:"canvasId,omitempty"`
	FactIR              MediaFactIR `json:"factIR"`
	OutputMode          string      `json:"outputMode,omitempty"`
	TargetModel         string      `json:"targetModel,omitempty"`
	IncludeNegative     *bool       `json:"includeNegative,omitempty"`
	IncludeAudio        *bool       `json:"includeAudio,omitempty"`
	SeparateLocks       *bool       `json:"separateLocks,omitempty"`
	PreserveComposition *bool       `json:"preserveComposition,omitempty"`
	ReplacementSubject  string      `json:"replacementSubject,omitempty"`
	ReplacementSetting  string      `json:"replacementSetting,omitempty"`
	RewriteMode         string      `json:"rewriteMode,omitempty"`
}

type CompiledPromptPart struct {
	PartIndex int     `json:"partIndex"`
	StartSec  float64 `json:"startSec"`
	EndSec    float64 `json:"endSec"`
	Prompt    string  `json:"prompt"`
}

type CompiledStoryboardRow struct {
	ShotNumber        int     `json:"shotNumber"`
	StartSec          float64 `json:"startSec"`
	EndSec            float64 `json:"endSec"`
	TimeRange         string  `json:"timeRange"`
	DurationSec       float64 `json:"durationSec"`
	ShotSize          string  `json:"shotSize"`
	CameraMovement    string  `json:"cameraMovement"`
	VisualDescription string  `json:"visualDescription"`
	AudioNote         string  `json:"audioNote"`
	ImagePrompt       string  `json:"imagePrompt,omitempty"`
	VideoPrompt       string  `json:"videoPrompt,omitempty"`
}

type CompileFactsResult struct {
	OutputMode     string                  `json:"outputMode"`
	TargetFamily   string                  `json:"targetFamily"`
	MaxClipSec     int                     `json:"maxClipSec"`
	PartCount      int                     `json:"partCount"`
	Parts          []CompiledPromptPart    `json:"parts,omitempty"`
	Text           string                  `json:"text"`
	FramePrompt    string                  `json:"framePrompt,omitempty"`
	VideoPrompt    string                  `json:"videoPrompt,omitempty"`
	StoryboardRows []CompiledStoryboardRow `json:"storyboardRows,omitempty"`
	RewriteMode    string                  `json:"rewriteMode,omitempty"`
	RewriteModel   string                  `json:"rewriteModel,omitempty"`
}

func registerMediaCompileFacts(r *Registry) {
	r.Register(Op{
		ID:              "media.compile_facts",
		AssistantCanvas: true,
		ReadOnly:        true,
		ReplayUnsafe:    true,
		NoTurnCanvas:    true,
		Scope:           ScopeCanvas,
		Summary:         "零复看视频编译：将已缓存的 MediaFactIR 转换为目标视频模型方言（带参考视频换角走 0 元规则模板；纯文生/重拍默认按目标模型契约轻量改写并缓存复用，如 MiniMax H3 纯英文 base-en.txt、Kling 4.5 流畅中文散文、Seedance 2.5 导演节拍）或分镜表 / 首帧+视频双词 / 风格 DNA",
		Params: json.RawMessage(`{
			"type":"object",
			"additionalProperties":false,
			"properties":{
				"canvasId":{"type":"string"},
				"factIR":{"type":"object"},
				"outputMode":{"type":"string","enum":["video_prompt","storyboard_table","frame_and_video","style_dna","fact_json"]},
				"targetModel":{"type":"string"},
				"includeNegative":{"type":"boolean"},
				"includeAudio":{"type":"boolean"},
				"separateLocks":{"type":"boolean"},
				"preserveComposition":{"type":"boolean","description":"为 true 时按同机位重绘生成首帧图提示词；若 outputMode 为空或 video_prompt，会自动升级返回 frame_and_video"},
				"replacementSubject":{"type":"string"},
				"replacementSetting":{"type":"string","description":"可选：要替换的新场景或画风；留空时保持原场景或由 replacementSubject 智能识别"},
				"rewriteMode":{"type":"string","enum":["auto","llm","template"],"description":"提示词编译模式：auto（默认，带参考视频换角走 0 元规则模板，纯文生重拍走轻量模型契约改写并缓存）、llm（强制契约改写）、template（强制 0 元规则模板）"}
			},
			"required":["factIR"]
		}`),
		Handler: runMediaCompileFacts,
	})
}

func runMediaCompileFacts(ctx *Context, raw json.RawMessage) (any, error) {
	var args mediaCompileFactsArgs
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if len(args.FactIR.Shots) == 0 && strings.TrimSpace(args.FactIR.StyleDNA.VisualStyle) == "" {
		return nil, InvalidArg("invalid_fact_ir", "请提供有效的结构化视频事实 IR")
	}
	opts := compileFactsOptions{
		OutputMode:          args.OutputMode,
		TargetModel:         args.TargetModel,
		IncludeNegative:     boolOrDefault(args.IncludeNegative, true),
		IncludeAudio:        boolOrDefault(args.IncludeAudio, true),
		SeparateLocks:       boolOrDefault(args.SeparateLocks, true),
		PreserveComposition: boolOrDefault(args.PreserveComposition, false),
		ReplacementSubject:  args.ReplacementSubject,
		ReplacementSetting:  args.ReplacementSetting,
		RewriteMode:         args.RewriteMode,
	}
	compiled := compileMediaFactIR(args.FactIR, opts)
	return applyFactPromptRewrite(ctx, args.FactIR, opts, compiled), nil
}

func normalizeFactOutputMode(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case FactOutputStoryboardTable, "storyboard":
		return FactOutputStoryboardTable
	case FactOutputFrameAndVideo:
		return FactOutputFrameAndVideo
	case FactOutputStyleDNA:
		return FactOutputStyleDNA
	case FactOutputFactJSON, "json":
		return FactOutputFactJSON
	default:
		return FactOutputVideoPrompt
	}
}

func resolveFactTargetFamily(targetModel string) string {
	trimmed := strings.TrimSpace(targetModel)
	if trimmed == "" || strings.EqualFold(trimmed, "auto") {
		return "seedance-2.5"
	}
	// Strip channel prefix ("beeftv::seedance-2.5") before canonical family detection.
	if idx := strings.Index(trimmed, "::"); idx >= 0 {
		trimmed = trimmed[idx+2:]
	}
	if fam := modelcatalog.ModelFamily("video", trimmed, ""); fam != "" {
		return fam
	}
	return strings.ToLower(trimmed)
}

func maxSingleClipSecondsForFamily(family string) int {
	switch family {
	case "happywan", "kling-4.5":
		return 45
	case "seedance-2.5", "kling-4.0":
		return 30
	case "kling-3.0", "minimax-h3":
		return 15
	case "kling":
		return 10
	default:
		return 15
	}
}

func compileMediaFactIR(ir MediaFactIR, opts compileFactsOptions) CompileFactsResult {
	mode := normalizeFactOutputMode(opts.OutputMode)
	family := resolveFactTargetFamily(opts.TargetModel)
	maxClipSec := maxSingleClipSecondsForFamily(family)
	if opts.PreserveComposition && mode == FactOutputVideoPrompt {
		mode = FactOutputFrameAndVideo
	}

	if mode == FactOutputFactJSON {
		b, _ := json.MarshalIndent(ir, "", "  ")
		return CompileFactsResult{
			OutputMode:   mode,
			TargetFamily: family,
			MaxClipSec:   maxClipSec,
			PartCount:    1,
			Text:         string(b),
		}
	}

	repSpec := splitReplacementSubjectAndSetting(opts.ReplacementSubject, opts.ReplacementSetting)
	isWorldSwap := repSpec.WorldSwap
	ir = sanitizeCompiledFactIR(humanizeFactIRShots(ir))

	switch mode {
	case FactOutputStyleDNA:
		return CompileFactsResult{
			OutputMode:   mode,
			TargetFamily: family,
			MaxClipSec:   maxClipSec,
			PartCount:    1,
			Text:         compileStyleDNA(ir, opts.IncludeAudio, opts.IncludeNegative),
		}
	case FactOutputStoryboardTable:
		rows, md := compileStoryboardTable(ir, opts)
		return CompileFactsResult{
			OutputMode:     mode,
			TargetFamily:   family,
			MaxClipSec:     maxClipSec,
			PartCount:      len(rows),
			Text:           md,
			StoryboardRows: rows,
		}
	case FactOutputFrameAndVideo:
		framePrompt := compileFirstFramePrompt(ir, opts.IncludeNegative)
		if opts.PreserveComposition && len(ir.Shots) > 0 {
			framePrompt = compileCompositionLockedFramePrompt(ir, ir.Shots[0], buildFactLocationMap(ir.Locations), opts)
		}
		videoParts := compileVideoPromptParts(ir, family, maxClipSec, opts)
		videoPrompt := joinCompiledParts(videoParts)
		combined := "【首帧静态图提示词（先锁定画面与角色）】\n" + framePrompt + "\n\n【动态视频提示词（图生视频动画指令）】\n" + videoPrompt
		return CompileFactsResult{
			OutputMode:   mode,
			TargetFamily: family,
			MaxClipSec:   maxClipSec,
			PartCount:    len(videoParts),
			Parts:        videoParts,
			FramePrompt:  framePrompt,
			VideoPrompt:  videoPrompt,
			Text:         combined,
		}
	default:
		if family == "happywan" && strings.TrimSpace(repSpec.Combined) != "" {
			text := compileHappyWanReplacePrompt(ir, opts, isWorldSwap)
			return CompileFactsResult{
				OutputMode:   mode,
				TargetFamily: family,
				MaxClipSec:   maxClipSec,
				PartCount:    1,
				Parts: []CompiledPromptPart{{
					PartIndex: 1,
					StartSec:  0,
					EndSec:    effectiveIRDuration(ir),
					Prompt:    text,
				}},
				Text: text,
			}
		}
		parts := compileVideoPromptParts(ir, family, maxClipSec, opts)
		return CompileFactsResult{
			OutputMode:   mode,
			TargetFamily: family,
			MaxClipSec:   maxClipSec,
			PartCount:    len(parts),
			Parts:        parts,
			Text:         joinCompiledParts(parts),
		}
	}
}

func effectiveIRDuration(ir MediaFactIR) float64 {
	if ir.MediaMeta.AnalyzedSec > 0 {
		return ir.MediaMeta.AnalyzedSec
	}
	if ir.MediaMeta.DurationSec > 0 {
		return ir.MediaMeta.DurationSec
	}
	if len(ir.Shots) > 0 {
		return ir.Shots[len(ir.Shots)-1].EndSec
	}
	return 15
}

func compileVideoPromptParts(ir MediaFactIR, family string, maxClipSec int, opts compileFactsOptions) []CompiledPromptPart {
	if family == "minimax-h3" {
		return compileH3VideoPromptParts(ir, maxClipSec, opts)
	}
	totalDur := effectiveIRDuration(ir)
	// Allow a small 0.35s frame-rounding tolerance so a 30.06s clip cleanly splits into
	// 2 × 15s parts instead of creating a tiny trailing 3rd part.
	partCount := max(1, int(math.Ceil(math.Max(0.1, totalDur-0.35)/float64(maxClipSec))))
	maxParts := max(1, int(math.Ceil(float64(maxFactIRTotalMs/1000)/float64(maxClipSec))))
	if partCount > maxParts {
		partCount = maxParts
	}
	lockBlock := buildGlobalLockBlock(ir, opts.SeparateLocks)
	repSpec := splitReplacementSubjectAndSetting(opts.ReplacementSubject, opts.ReplacementSetting)
	replacementSubj := strings.TrimSpace(repSpec.Combined)
	isSeedance25Replace := family == "seedance-2.5" && replacementSubj != "" && !opts.PreserveComposition && partCount == 1
	if isSeedance25Replace {
		lockBlock = buildSeedance25ReplacementHeader(ir, replacementSubj, opts.SeparateLocks)
	}
	audioBlock := ""
	if opts.IncludeAudio {
		audioBlock = buildAudioSummaryBlock(ir)
	}
	negBlock := ""
	if opts.IncludeNegative {
		negBlock = "负向与合规约束：无文字、无字幕、无水印、无台标、无画中画 UI；保持主体外貌与服装跨镜头稳定不漂移。"
	}
	omitTimestamps := family == "seedance-2.0" || family == "seedance-2.0-fast" || family == "seedance-2.0-mini"
	useMultiPrompt := family == "kling-3.0" || family == "kling"

	parts := make([]CompiledPromptPart, 0, partCount)
	for p := 0; p < partCount; p++ {
		winStart := float64(p * maxClipSec)
		winEnd := min(totalDur, float64((p+1)*maxClipSec))
		if p == partCount-1 {
			winEnd = totalDur
		}
		if winEnd <= winStart {
			break
		}
		shots := selectShotsInWindow(ir.Shots, winStart, winEnd)
		var b strings.Builder
		if partCount > 1 {
			fmt.Fprintf(&b, "PART %d（原片 %.0f–%.0fs，单段时长 %.0fs）\n", p+1, winStart, winEnd, winEnd-winStart)
		}
		if lockBlock != "" {
			b.WriteString(lockBlock)
			b.WriteString("\n")
		}
		if len(shots) > 0 {
			if useMultiPrompt {
				b.WriteString("【多镜分拍（Kling multi_prompt 物理运镜结构）】\n")
			} else if omitTimestamps {
				b.WriteString("【分镜动作序列（按镜头顺序衔接，不含时间戳）】\n")
			} else {
				b.WriteString("【逐拍时序镜头】\n")
			}
			for i, sh := range shots {
				if isSeedance25Replace {
					sh.Action, _ = applyShotReplacement(sh.Action, repSpec, ir.Locations)
				}
				relStart := max(0.0, sh.StartSec-winStart)
				relEnd := min(winEnd-winStart, max(relStart+1.0, sh.EndSec-winStart))
				line := formatShotLine(i+1, relStart, relEnd, sh, omitTimestamps, useMultiPrompt, opts.IncludeAudio)
				b.WriteString(line)
				b.WriteString("\n")
			}
		}
		if audioBlock != "" {
			b.WriteString(audioBlock)
			b.WriteString("\n")
		}
		if negBlock != "" {
			b.WriteString(negBlock)
		}
		parts = append(parts, CompiledPromptPart{
			PartIndex: p + 1,
			StartSec:  round2(winStart),
			EndSec:    round2(winEnd),
			Prompt:    strings.TrimSpace(b.String()),
		})
	}
	return parts
}

func selectShotsInWindow(shots []MediaFactShot, startSec, endSec float64) []MediaFactShot {
	var out []MediaFactShot
	for _, sh := range shots {
		if sh.EndSec <= startSec+0.05 || sh.StartSec >= endSec-0.05 {
			continue
		}
		out = append(out, sh)
	}
	return out
}

func formatShotLine(idx int, relStart, relEnd float64, sh MediaFactShot, omitTimestamps, multiPrompt, includeAudio bool) string {
	var parts []string
	if shotSize := strings.TrimSpace(sh.ShotSize); shotSize != "" {
		parts = append(parts, shotSize)
	}
	if cam := strings.TrimSpace(sh.CameraMovement); cam != "" {
		parts = append(parts, "运镜："+cam)
	}
	if act := strings.TrimSpace(sh.Action); act != "" {
		parts = append(parts, act)
	}
	if vfx := strings.TrimSpace(sh.VFX); !isNoneToken(vfx) {
		parts = append(parts, "特效："+vfx)
	}
	if includeAudio {
		if cue := strings.TrimSpace(sh.AudioCue); !isNoneToken(cue) {
			parts = append(parts, "声音："+cue)
		}
	}
	body := strings.Join(parts, "；")
	switch {
	case omitTimestamps:
		return fmt.Sprintf("镜头 %d：%s", idx, body)
	case multiPrompt:
		dur := max(1, int(math.Round(relEnd-relStart)))
		return fmt.Sprintf("Shot %d (%ds): %s", idx, dur, body)
	default:
		s0 := int(math.Floor(relStart))
		s1 := max(s0+1, int(math.Round(relEnd)))
		return fmt.Sprintf("%d-%ds：%s", s0, s1, body)
	}
}

func buildGlobalLockBlock(ir MediaFactIR, separateLocks bool) string {
	var lines []string
	styleParts := compactNonEmpty(
		prefixIf("画面风格：", ir.StyleDNA.VisualStyle),
		prefixIf("色彩：", ir.StyleDNA.ColorPalette),
		prefixIf("光影：", ir.StyleDNA.Lighting),
		prefixIf("镜头语言：", ir.StyleDNA.CameraLanguage),
	)
	if separateLocks {
		if len(styleParts) > 0 {
			lines = append(lines, "【风格锁定】"+strings.Join(styleParts, "；"))
		}
		for _, e := range ir.Entities {
			roleLabel := entityRoleLabel(e.Role)
			genderNote := entityGenderLabel(e.ApparentGender)
			desc := strings.Join(compactNonEmpty(genderNote, cleanFactField(e.Appearance), cleanFactField(e.CostumeAndProps)), "，")
			if desc != "" {
				lines = append(lines, fmt.Sprintf("【%s锁定】%s", roleLabel, desc))
			}
		}
		if len(ir.Locations) > 0 {
			var locs []string
			for _, loc := range ir.Locations {
				d := strings.Join(compactNonEmpty(loc.Name, loc.Details), "：")
				if d != "" {
					locs = append(locs, d)
				}
			}
			if len(locs) > 0 {
				lines = append(lines, "【场景锁定】"+strings.Join(locs, "；"))
			}
		}
		return strings.Join(lines, "\n")
	}
	// Compact single-paragraph lock when separateLocks is unchecked.
	var compact []string
	if len(styleParts) > 0 {
		compact = append(compact, strings.Join(styleParts, "；"))
	}
	for _, e := range ir.Entities {
		if desc := strings.Join(compactNonEmpty(entityGenderLabel(e.ApparentGender), cleanFactField(e.Appearance), cleanFactField(e.CostumeAndProps)), "，"); desc != "" {
			compact = append(compact, desc)
		}
	}
	for _, loc := range ir.Locations {
		if d := strings.Join(compactNonEmpty(loc.Name, loc.Details), "："); d != "" {
			compact = append(compact, d)
		}
	}
	return strings.Join(compact, "。")
}

func buildAudioSummaryBlock(ir MediaFactIR) string {
	if !ir.AudioFacts.AudioObservable && len(ir.AudioFacts.SFX) == 0 && isNoneToken(ir.AudioFacts.BGM) && isNoneToken(ir.AudioFacts.VerbatimOrSummarySpeech) {
		return ""
	}
	var parts []string
	if ir.AudioFacts.HasSpeech && !isNoneToken(ir.AudioFacts.VerbatimOrSummarySpeech) {
		lang := strings.TrimSpace(ir.AudioFacts.SpeechLanguage)
		voice := strings.TrimSpace(ir.AudioFacts.VoiceProfile)
		header := strings.Join(compactNonEmpty(lang, voice), "，")
		if header != "" {
			parts = append(parts, fmt.Sprintf("人声对白（%s）：%s", header, ir.AudioFacts.VerbatimOrSummarySpeech))
		} else {
			parts = append(parts, "人声对白："+ir.AudioFacts.VerbatimOrSummarySpeech)
		}
	}
	if len(ir.AudioFacts.SFX) > 0 {
		parts = append(parts, "音效："+strings.Join(ir.AudioFacts.SFX, "、"))
	}
	if !isNoneToken(ir.AudioFacts.BGM) {
		parts = append(parts, "配乐："+ir.AudioFacts.BGM)
	}
	if len(parts) == 0 {
		return ""
	}
	return "【声音设计】" + strings.Join(parts, "；")
}

func compileHappyWanReplacePrompt(ir MediaFactIR, opts compileFactsOptions, isWorldSwap bool) string {
	repSpec := splitReplacementSubjectAndSetting(opts.ReplacementSubject, opts.ReplacementSetting)
	targetSubj := strings.TrimSpace(repSpec.Combined)
	if targetSubj == "" {
		targetSubj = "@图片1 中的目标主角"
	}
	protagonistIdx := -1
	for i := range ir.Entities {
		if strings.EqualFold(strings.TrimSpace(ir.Entities[i].Role), "protagonist") {
			protagonistIdx = i
			break
		}
	}
	if protagonistIdx < 0 && len(ir.Entities) > 0 {
		protagonistIdx = 0
	}
	var protagonist *MediaFactEntity
	var others []string
	for i := range ir.Entities {
		if i == protagonistIdx {
			e := ir.Entities[i]
			protagonist = &e
			continue
		}
		if d := strings.Join(compactNonEmpty(cleanFactField(ir.Entities[i].Appearance), cleanFactField(ir.Entities[i].CostumeAndProps)), "，"); d != "" {
			others = append(others, d)
		}
	}

	purgeFeatures := "原主角的脸部五官、发型、身形与妆容"
	costumeNote := ""
	origDesc := "原视频主角"
	if protagonist != nil {
		origDesc = strings.Join(compactNonEmpty(entityGenderLabel(protagonist.ApparentGender), "原主角"), "")
		if p := cleanFactField(protagonist.Appearance); p != "" {
			purgeFeatures = p
		}
		if c := cleanFactField(protagonist.CostumeAndProps); c != "" {
			costumeNote = fmt.Sprintf("；服饰与道具按目标图处理（原造型：%s；若目标图换装则同步替换，若保留同款穿搭则沿用原服装）", c)
		}
	}

	var locs []string
	for _, loc := range ir.Locations {
		if d := strings.Join(compactNonEmpty(loc.Name, loc.Details), "（") + func() string {
			if loc.Name != "" && loc.Details != "" {
				return "）"
			}
			return ""
		}(); strings.TrimSpace(d) != "" {
			locs = append(locs, d)
		}
	}
	var vfxList []string
	for _, sh := range ir.Shots {
		if v := strings.TrimSpace(sh.VFX); !isNoneToken(v) {
			vfxList = append(vfxList, v)
		}
	}
	vfxList = dedupeStrings(vfxList)

	if isWorldSwap {
		return compileHappyWanWorldSwapPrompt(ir, opts, targetSubj, locs, vfxList, origDesc, purgeFeatures)
	}
	var lines []string
	lines = append(lines, fmt.Sprintf("1. 替换主体与清除原特征：将 @视频1 中的%s替换为 %s；只换角色不换动作，严格保留原视频全部走位、肢体动作、表情节奏与镜头轨迹；彻底清除原主角身份与外貌特征（%s）%s。", origDesc, targetSubj, purgeFeatures, costumeNote))

	envBits := compactNonEmpty(
		prefixIf("场景：", strings.Join(locs, "；")),
		prefixIf("背景群像与配角：", strings.Join(others, "；")),
		prefixIf("特效与粒子：", strings.Join(vfxList, "、")),
		prefixIf("运镜与光影：", strings.Join(compactNonEmpty(ir.StyleDNA.CameraLanguage, ir.StyleDNA.Lighting), "；")),
	)
	lines = append(lines, "2. 锁定环境、背景群像与特效：严格保留原画面不变——"+strings.Join(envBits, "；")+"。")

	if opts.IncludeAudio {
		aud := buildAudioSummaryBlock(ir)
		if aud != "" {
			lines = append(lines, "3. 声音与节奏落点：保留原片声音节奏与动作同步（"+strings.TrimPrefix(aud, "【声音设计】")+"）。")
		} else {
			lines = append(lines, "3. 声音与节奏落点：保留原视频动作剪辑节奏与音画同步，不随意改写语速与节拍。")
		}
	}
	if opts.IncludeNegative {
		lines = append(lines, fmt.Sprintf("4. 负向兜底：不出现原主角残留（%s）；不丢失背景环境、群像配角与特效元素；不新增字幕、水印或现代穿帮。", purgeFeatures))
	}
	return strings.Join(lines, "\n\n")
}

var studioTrademarkReplacements = []struct {
	re          *regexp.Regexp
	replacement string
}{
	{regexp.MustCompile(`(?i)\b(?:disney\s*/\s*pixar|pixar\s*/\s*disney)\b`), "stylized 3D animated cinema"},
	{regexp.MustCompile(`(?i)\bpixar(?:-style|\s+style)?\b`), "stylized 3D animated feature"},
	{regexp.MustCompile(`(?i)\bdisney(?:-style|\s+style)?\b`), "classic expressive 3D animated"},
	{regexp.MustCompile(`(?i)\bdreamworks(?:-style|\s+style)?\b`), "dynamic stylized 3D animated"},
	{regexp.MustCompile(`(?i)\bstudio\s+ghibli(?:-style|\s+style)?\b|\bghibli(?:-style|\s+style)?\b`), "hand-painted whimsical cel animation"},
	{regexp.MustCompile(`皮克斯(?:风格|风)?`), "细腻质感 3D 动画电影风"},
	{regexp.MustCompile(`迪士尼(?:风格|风)?`), "精致戏剧感 3D 动画风"},
	{regexp.MustCompile(`梦工厂(?:风格|风)?`), "高动态 3D 卡通动画风"},
	{regexp.MustCompile(`吉卜力(?:风格|风)?`), "手绘水彩治愈系二维动画风"},
}

func sanitizeStudioTrademarkTerms(text string) string {
	if strings.TrimSpace(text) == "" {
		return text
	}
	out := text
	for _, rule := range studioTrademarkReplacements {
		out = rule.re.ReplaceAllString(out, rule.replacement)
	}
	return out
}

func sanitizeCompiledFactIR(ir MediaFactIR) MediaFactIR {
	out := ir
	out.StyleDNA.VisualStyle = sanitizeStudioTrademarkTerms(out.StyleDNA.VisualStyle)
	out.StyleDNA.ColorPalette = sanitizeStudioTrademarkTerms(out.StyleDNA.ColorPalette)
	out.StyleDNA.Lighting = sanitizeStudioTrademarkTerms(out.StyleDNA.Lighting)
	out.StyleDNA.CameraLanguage = sanitizeStudioTrademarkTerms(out.StyleDNA.CameraLanguage)
	out.StyleDNA.PacingProfile = sanitizeStudioTrademarkTerms(out.StyleDNA.PacingProfile)
	if len(ir.Entities) > 0 {
		out.Entities = make([]MediaFactEntity, len(ir.Entities))
		for i, e := range ir.Entities {
			e.Appearance = sanitizeStudioTrademarkTerms(e.Appearance)
			e.CostumeAndProps = sanitizeStudioTrademarkTerms(e.CostumeAndProps)
			out.Entities[i] = e
		}
	}
	if len(ir.Locations) > 0 {
		out.Locations = make([]MediaFactLocation, len(ir.Locations))
		for i, loc := range ir.Locations {
			loc.Name = sanitizeStudioTrademarkTerms(loc.Name)
			loc.Details = sanitizeStudioTrademarkTerms(loc.Details)
			out.Locations[i] = loc
		}
	}
	out.AudioFacts.VoiceProfile = sanitizeStudioTrademarkTerms(out.AudioFacts.VoiceProfile)
	out.AudioFacts.BGM = sanitizeStudioTrademarkTerms(out.AudioFacts.BGM)
	if len(ir.AudioFacts.SFX) > 0 {
		out.AudioFacts.SFX = make([]string, len(ir.AudioFacts.SFX))
		for i, sfx := range ir.AudioFacts.SFX {
			out.AudioFacts.SFX[i] = sanitizeStudioTrademarkTerms(sfx)
		}
	}
	if len(ir.Shots) > 0 {
		out.Shots = make([]MediaFactShot, len(ir.Shots))
		for i, sh := range ir.Shots {
			sh.ShotSize = sanitizeStudioTrademarkTerms(sh.ShotSize)
			sh.CameraAngle = sanitizeStudioTrademarkTerms(sh.CameraAngle)
			sh.CameraMovement = sanitizeStudioTrademarkTerms(sh.CameraMovement)
			sh.Blocking = sanitizeStudioTrademarkTerms(sh.Blocking)
			sh.StartPose = sanitizeStudioTrademarkTerms(sh.StartPose)
			sh.EndPose = sanitizeStudioTrademarkTerms(sh.EndPose)
			sh.Action = sanitizeStudioTrademarkTerms(sh.Action)
			sh.VFX = sanitizeStudioTrademarkTerms(sh.VFX)
			sh.AudioCue = sanitizeStudioTrademarkTerms(sh.AudioCue)
			sh.Dialogue = sanitizeStudioTrademarkTerms(sh.Dialogue)
			out.Shots[i] = sh
		}
	}
	return out
}

var (
	worldSwapRetentionPattern = regexp.MustCompile(`(?i)(?:保留原?(?:场景|背景|环境)|(?:原?(?:场景|背景|环境))不变|只换(?:角色|主角|人物)|仅换(?:角色|主角|人物)|keep(?:ing)?\s+(?:the\s+)?(?:original\s+)?(?:background|scene|environment)|(?:background|scene|environment)\s+(?:unchanged|intact)|character\s+only)`)
	worldSwapExplicitPattern  = regexp.MustCompile(`(?i)(?:世界观|整个世界|全场景|整片画风|画风迁移|风格迁移|整体(?:换|替换|重塑|改)|world[\s-]*swap|scene[\s-]*swap|background[\s-]*swap|style[\s-]*transfer|entire\s+(?:world|scene|setting|environment)|new\s+(?:world|setting|environment|universe))`)
	worldSwapVerbNounPattern  = regexp.MustCompile(`(?i)(?:换|替换|更换|改|重塑|切换|变成|转为|replace|swap|change|transform\s+into|turn\s+into).{0,12}(?:场景|背景|环境|画风|世界|scene|background|environment|universe|setting)|(?:场景|背景|环境|画风|世界|scene|background|environment|universe|setting).{0,10}(?:换成|替换为|更换为|改为|改成|重塑为|切换为|变成|转为|replaced|swapped|changed|transformed)`)
	worldSwapStyleNounPattern = regexp.MustCompile(`(?i)(?:换成|替换为|改为|改成|切换为|重塑为|变成).{0,16}(?:风格|画风|style)`)
)

func isWorldSwapReplacement(replacement string) bool {
	trimmed := strings.TrimSpace(replacement)
	if trimmed == "" {
		return false
	}
	if worldSwapRetentionPattern.MatchString(trimmed) {
		return false
	}
	return worldSwapExplicitPattern.MatchString(trimmed) ||
		worldSwapVerbNounPattern.MatchString(trimmed) ||
		worldSwapStyleNounPattern.MatchString(trimmed)
}

func buildSeedance25ReplacementHeader(ir MediaFactIR, replacement string, separateLocks bool) string {
	var lines []string
	styleParts := compactNonEmpty(
		prefixIf("光影基线：", ir.StyleDNA.Lighting),
		prefixIf("镜头语言：", ir.StyleDNA.CameraLanguage),
	)
	if separateLocks {
		lines = append(lines, fmt.Sprintf("【全能参考替换指令】参考 @视频1 的全部运镜、景别切换、剪辑节拍与肢体走位，将原主体/场景完整替换为：%s；彻底清除原片角色五官、服装与旧地标残留。", replacement))
		if len(styleParts) > 0 {
			lines = append(lines, "【保留摄影与节奏】"+strings.Join(styleParts, "；"))
		}
		return strings.Join(lines, "\n")
	}
	compact := fmt.Sprintf("参考 @视频1 的运镜、切镜拍点与动作走位，替换为：%s，清除原主体与旧场景残留。", replacement)
	if len(styleParts) > 0 {
		compact += strings.Join(styleParts, "；") + "。"
	}
	return compact
}

func compileHappyWanWorldSwapPrompt(
	ir MediaFactIR,
	opts compileFactsOptions,
	targetSubj string,
	locs []string,
	vfxList []string,
	origDesc string,
	purgeFeatures string,
) string {
	origEnv := "原视频背景与环境地标"
	if len(locs) > 0 {
		origEnv = strings.Join(locs, "；")
	}
	keepBits := compactNonEmpty(
		prefixIf("运镜与光影节奏：", strings.Join(compactNonEmpty(ir.StyleDNA.CameraLanguage, ir.StyleDNA.Lighting), "；")),
		prefixIf("特效动态节拍：", strings.Join(vfxList, "、")),
	)
	keepSummary := "严格保留 @视频1 的机位景别、运镜轨迹、切镜拍点与角色肢体动作节奏"
	if len(keepBits) > 0 {
		keepSummary += "；" + strings.Join(keepBits, "；")
	}
	lines := []string{
		fmt.Sprintf("1. 世界观与主体全替换（reference_to_video）：以 @视频1 为动作与运镜参考，将%s与原环境整体重塑为：%s。", origDesc, targetSubj),
		fmt.Sprintf("2. 保留运镜与动作节拍：%s。", keepSummary),
		fmt.Sprintf("3. 彻底清除原片视觉残留：不得残留原主角特征（%s），也不得残留原背景地标（%s）。", purgeFeatures, origEnv),
	}
	step := 4
	if opts.IncludeAudio {
		aud := buildAudioSummaryBlock(ir)
		if aud != "" {
			lines = append(lines, fmt.Sprintf("%d. 声音与节奏落点：保留原片声音节奏与动作同步（%s）。", step, strings.TrimPrefix(aud, "【声音设计】")))
		} else {
			lines = append(lines, fmt.Sprintf("%d. 声音与节奏落点：保留原视频动作剪辑节奏与音画同步，不随意改写语速与节拍。", step))
		}
		step++
	}
	if opts.IncludeNegative {
		lines = append(lines, fmt.Sprintf("%d. 负向兜底：不出现原片人物或旧场景穿帮，不新增字幕、水印或台标。", step))
	}
	return strings.Join(lines, "\n\n")
}

func compileFirstFramePrompt(ir MediaFactIR, includeNegative bool) string {
	var parts []string
	if len(ir.Shots) > 0 {
		sh := ir.Shots[0]
		parts = append(parts, compactNonEmpty(sh.ShotSize, sh.Action, prefixIf("特效元素：", cleanNone(sh.VFX)))...)
	}
	for _, e := range ir.Entities {
		if d := strings.Join(compactNonEmpty(entityGenderLabel(e.ApparentGender), cleanFactField(e.Appearance), cleanFactField(e.CostumeAndProps)), "，"); d != "" {
			parts = append(parts, d)
		}
	}
	for _, loc := range ir.Locations {
		if d := strings.Join(compactNonEmpty(loc.Name, loc.Details), "："); d != "" {
			parts = append(parts, d)
		}
	}
	parts = append(parts, compactNonEmpty(ir.StyleDNA.VisualStyle, ir.StyleDNA.ColorPalette, ir.StyleDNA.Lighting)...)
	if includeNegative {
		parts = append(parts, "静态定格构图，高清细节，无文字，无字幕，无水印")
	}
	return strings.Join(parts, "；")
}

func compileStyleDNA(ir MediaFactIR, includeAudio, includeNegative bool) string {
	var b strings.Builder
	b.WriteString("《视觉与视听风格 DNA 规范（已剥离原片人物与剧情，可直接写入设定集）》\n\n")
	step := 1
	writeItem := func(title, body string) {
		if strings.TrimSpace(body) == "" {
			return
		}
		fmt.Fprintf(&b, "%d. %s：%s\n", step, title, body)
		step++
	}
	writeItem("画面风格与质感", strings.TrimSpace(ir.StyleDNA.VisualStyle))
	writeItem("色彩与打光规范", strings.Join(compactNonEmpty(prefixIf("色彩：", ir.StyleDNA.ColorPalette), prefixIf("打光：", ir.StyleDNA.Lighting)), "；"))
	writeItem("运镜与剪辑节奏", strings.Join(compactNonEmpty(prefixIf("运镜语法：", ir.StyleDNA.CameraLanguage), prefixIf("节奏节拍：", ir.StyleDNA.PacingProfile)), "；"))
	if includeAudio {
		audParts := compactNonEmpty(
			prefixIf("常见音效层次：", strings.Join(ir.AudioFacts.SFX, "、")),
			prefixIf("配乐风格：", cleanNone(ir.AudioFacts.BGM)),
		)
		writeItem("声音设计规范", strings.Join(audParts, "；"))
	}
	if includeNegative {
		writeItem("统一负向红线", "禁用与主色调冲突的硬光或廉价塑料感，禁止出现无动机跳切、意外硬字幕、水印或台标。")
	}
	return strings.TrimSpace(b.String())
}

var factTokenSplitRe = regexp.MustCompile(`(?i)\b(?:char_\d+|loc_\d+|antagonist_group)\b`)

func humanizeFactIRShots(ir MediaFactIR) MediaFactIR {
	replacements := map[string]string{
		"antagonist_group": entityRoleLabel("antagonist_group"),
	}
	for _, e := range ir.Entities {
		id := strings.ToLower(strings.TrimSpace(e.ID))
		if id == "" {
			continue
		}
		replacements[id] = entityRoleLabel(e.Role)
	}
	for _, loc := range ir.Locations {
		id := strings.ToLower(strings.TrimSpace(loc.ID))
		name := strings.TrimSpace(loc.Name)
		if id != "" && name != "" {
			replacements[id] = name
		}
	}

	humanize := func(s string) string {
		if strings.TrimSpace(s) == "" {
			return s
		}
		return factTokenSplitRe.ReplaceAllStringFunc(s, func(tok string) string {
			lower := strings.ToLower(tok)
			if label, ok := replacements[lower]; ok && label != "" {
				return label
			}
			if lower == "char_1" {
				return "主角"
			}
			if strings.HasPrefix(lower, "char_") {
				return "其他角色"
			}
			if strings.HasPrefix(lower, "loc_") {
				return "主场景"
			}
			return tok
		})
	}

	out := ir
	out.Entities = make([]MediaFactEntity, len(ir.Entities))
	for i, e := range ir.Entities {
		e.Appearance = cleanFactField(humanize(e.Appearance))
		e.CostumeAndProps = cleanFactField(humanize(e.CostumeAndProps))
		out.Entities[i] = e
	}
	if len(ir.Shots) == 0 {
		return out
	}
	out.Shots = make([]MediaFactShot, len(ir.Shots))
	for i, sh := range ir.Shots {
		sh.CameraMovement = humanize(sh.CameraMovement)
		sh.CameraAngle = humanize(sh.CameraAngle)
		sh.Blocking = humanize(sh.Blocking)
		sh.StartPose = humanize(sh.StartPose)
		sh.EndPose = humanize(sh.EndPose)
		sh.Action = humanize(sh.Action)
		sh.VFX = humanize(sh.VFX)
		sh.AudioCue = humanize(sh.AudioCue)
		sh.Dialogue = humanize(sh.Dialogue)
		out.Shots[i] = sh
	}
	return out
}

func compileStoryboardTable(ir MediaFactIR, opts compileFactsOptions) ([]CompiledStoryboardRow, string) {
	rows := make([]CompiledStoryboardRow, 0, len(ir.Shots))
	locMap := make(map[string]MediaFactLocation, len(ir.Locations))
	for _, loc := range ir.Locations {
		if id := strings.ToLower(strings.TrimSpace(loc.ID)); id != "" {
			locMap[id] = loc
		}
	}
	var b strings.Builder
	b.WriteString("| 镜号 | 时间段 | 时长 | 景别 | 运镜 | 画面与动作描述 | 声音与音效 |\n")
	b.WriteString("| --- | --- | --- | --- | --- | --- | --- |\n")
	for i, sh := range ir.Shots {
		dur := round2(max(0.5, sh.EndSec-sh.StartSec))
		tr := fmt.Sprintf("%.1f–%.1fs", sh.StartSec, sh.EndSec)
		visual := strings.Join(compactNonEmpty(sh.Action, prefixIf("特效：", cleanNone(sh.VFX))), "；")
		audio := cleanNone(sh.AudioCue)
		imgPrompt, vidPrompt := compileShotPrompts(ir, sh, locMap, opts)
		row := CompiledStoryboardRow{
			ShotNumber:        i + 1,
			StartSec:          round2(sh.StartSec),
			EndSec:            round2(sh.EndSec),
			TimeRange:         tr,
			DurationSec:       dur,
			ShotSize:          strings.TrimSpace(sh.ShotSize),
			CameraMovement:    strings.TrimSpace(sh.CameraMovement),
			VisualDescription: visual,
			AudioNote:         audio,
			ImagePrompt:       imgPrompt,
			VideoPrompt:       vidPrompt,
		}
		rows = append(rows, row)
		fmt.Fprintf(&b, "| %d | %s | %.1fs | %s | %s | %s | %s |\n",
			row.ShotNumber, row.TimeRange, row.DurationSec,
			escapeMarkdownCell(row.ShotSize),
			escapeMarkdownCell(row.CameraMovement),
			escapeMarkdownCell(row.VisualDescription),
			escapeMarkdownCell(row.AudioNote),
		)
	}
	return rows, strings.TrimSpace(b.String())
}

func joinCompiledParts(parts []CompiledPromptPart) string {
	out := make([]string, len(parts))
	for i, p := range parts {
		out[i] = p.Prompt
	}
	return strings.Join(out, "\n\n---\n\n")
}

func entityRoleLabel(role string) string {
	switch strings.ToLower(strings.TrimSpace(role)) {
	case "protagonist":
		return "主角"
	case "antagonist_group":
		return "群像/对手"
	case "supporting":
		return "配角"
	default:
		return "主体"
	}
}

func entityGenderLabel(gender string) string {
	switch strings.ToLower(strings.TrimSpace(gender)) {
	case "female":
		return "女性"
	case "male":
		return "男性"
	case "non-human":
		return "非人类/怪物"
	default:
		return ""
	}
}

func cleanNone(s string) string {
	if isNoneToken(s) {
		return ""
	}
	return strings.TrimSpace(s)
}

func prefixIf(prefix, value string) string {
	v := strings.TrimSpace(value)
	if v == "" {
		return ""
	}
	return prefix + v
}

func compactNonEmpty(items ...string) []string {
	out := make([]string, 0, len(items))
	for _, item := range items {
		if t := strings.TrimSpace(item); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func escapeMarkdownCell(s string) string {
	r := strings.ReplaceAll(strings.TrimSpace(s), "|", "\\|")
	return strings.ReplaceAll(r, "\n", " ")
}
