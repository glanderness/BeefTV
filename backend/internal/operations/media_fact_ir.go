package operations

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/transcription"
)

const (
	mediaFactIRVersion         = 1
	maxFactIRChunkMs     int64 = 15000
	minFactIRChunkMs     int64 = 4000
	minFactIRTailMs      int64 = 2000
	maxFactIRTotalMs     int64 = 180000
	maxFactIRChunks            = 12
	maxFactIRConcurrency       = 3
	maxMergedFactSFX           = 8
	defaultFactIRThresh        = 0.15
)

var factIRChunkRetryDelay = 1500 * time.Millisecond

var chunkLocalTimeNoteRe = regexp.MustCompile(`[（(][^（）()]*\d+(?:\.\d+)?\s*[-–—~～至到]\s*\d+(?:\.\d+)?\s*(?:s|秒)?[^（）()]*[)）]`)

// MediaFactIR is the unified, model-agnostic structured audio-visual fact sheet
// extracted from a video via local FFmpeg physical measurement + Omni review.
// It is cached once and compiled deterministically for any target model or workflow
// (video reverse-prompting, storyboard breakdown, Creative Bible style DNA, or shot QA).
type MediaFactIR struct {
	Version      int                  `json:"version"`
	MediaMeta    MediaFactMeta        `json:"mediaMeta"`
	StyleDNA     MediaFactStyleDNA    `json:"styleDNA"`
	Entities     []MediaFactEntity    `json:"entities"`
	Locations    []MediaFactLocation  `json:"locations"`
	AudioFacts   MediaFactAudio       `json:"audioFacts"`
	Shots        []MediaFactShot      `json:"shots"`
	TextOverlays MediaFactTextOverlay `json:"textOverlays"`
}

type MediaFactMeta struct {
	DurationSec        float64   `json:"durationSec"`
	AnalyzedSec        float64   `json:"analyzedSec"`
	HasAudio           bool      `json:"hasAudio"`
	FFmpegSceneCutsSec []float64 `json:"ffmpegSceneCutsSec,omitempty"`
	Truncated          bool      `json:"truncated,omitempty"`
}

type MediaFactStyleDNA struct {
	VisualStyle    string `json:"visualStyle"`
	ColorPalette   string `json:"colorPalette"`
	Lighting       string `json:"lighting"`
	CameraLanguage string `json:"cameraLanguage"`
	PacingProfile  string `json:"pacingProfile"`
}

type MediaFactEntity struct {
	ID              string `json:"id"`
	Role            string `json:"role"`
	ApparentGender  string `json:"apparentGender"`
	Appearance      string `json:"appearance"`
	CostumeAndProps string `json:"costumeAndProps"`
}

type MediaFactLocation struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Details string `json:"details"`
}

type MediaFactAudio struct {
	AudioObservable         bool     `json:"audioObservable"`
	HasSpeech               bool     `json:"hasSpeech"`
	SpeechLanguage          string   `json:"speechLanguage"`
	VerbatimOrSummarySpeech string   `json:"verbatimOrSummarySpeech"`
	VoiceProfile            string   `json:"voiceProfile"`
	SFX                     []string `json:"sfx"`
	BGM                     string   `json:"bgm"`
}

type MediaFactShot struct {
	Index          int     `json:"index"`
	StartSec       float64 `json:"startSec"`
	EndSec         float64 `json:"endSec"`
	LocationID     string  `json:"locationId,omitempty"`
	ShotSize       string  `json:"shotSize"`
	CameraAngle    string  `json:"cameraAngle,omitempty"`
	CameraMovement string  `json:"cameraMovement"`
	Blocking       string  `json:"blocking,omitempty"`
	StartPose      string  `json:"startPose,omitempty"`
	Action         string  `json:"action"`
	EndPose        string  `json:"endPose,omitempty"`
	VFX            string  `json:"vfx,omitempty"`
	AudioCue       string  `json:"audioCue,omitempty"`
	Dialogue       string  `json:"dialogue,omitempty"`
}

type MediaFactTextOverlay struct {
	HasHardSubtitles bool   `json:"hasHardSubtitles"`
	HasWatermark     bool   `json:"hasWatermark"`
	Notes            string `json:"notes,omitempty"`
}

type mediaAnalyzeFactsArgs struct {
	CanvasID           string   `json:"canvasId"`
	NodeID             string   `json:"nodeId,omitempty"`
	AssetID            string   `json:"assetId,omitempty"`
	ResourceID         string   `json:"resourceId,omitempty"`
	ExpectedVersion    string   `json:"expectedVersion,omitempty"`
	MaxDurationSec     int      `json:"maxDurationSec,omitempty"`
	SceneThreshold     *float64 `json:"sceneThreshold,omitempty"`
	OutputMode         string   `json:"outputMode,omitempty"`
	TargetModel        string   `json:"targetModel,omitempty"`
	IncludeNegative    *bool    `json:"includeNegative,omitempty"`
	IncludeAudio        *bool    `json:"includeAudio,omitempty"`
	SeparateLocks       *bool    `json:"separateLocks,omitempty"`
	PreserveComposition *bool    `json:"preserveComposition,omitempty"`
	ReplacementSubject  string   `json:"replacementSubject,omitempty"`
	ReplacementSetting  string   `json:"replacementSetting,omitempty"`
	RewriteMode         string   `json:"rewriteMode,omitempty"`
}

type mediaAnalyzeFactsResult struct {
	Source         MediaSource        `json:"source"`
	ReviewModel    string             `json:"reviewModel"`
	ChunksAnalyzed int                `json:"chunksAnalyzed"`
	FactIR         MediaFactIR        `json:"factIR"`
	Compiled       CompileFactsResult `json:"compiled"`
}

func registerMediaFactOps(r *Registry) {
	r.Register(Op{
		ID:              "media.analyze_facts",
		AssistantCanvas: true,
		ReadOnly:        true,
		ReplayUnsafe:    true,
		Scope:           ScopeCanvas,
		Summary:         "提取视频结构化媒体事实 IR（本地 FFmpeg 切点/时长测量 + 多模态 Omni ≤15s 并发视听解析，最长 180s；桌面端自动尝试本机免费 Whisper 对齐逐字台词），并按目标模型与输出形态即时编译",
		Params: json.RawMessage(`{
			"type":"object",
			"additionalProperties":false,
			"properties":{
				"canvasId":{"type":"string"},
				"nodeId":{"type":"string"},
				"assetId":{"type":"string"},
				"resourceId":{"type":"string"},
				"expectedVersion":{"type":"string"},
				"maxDurationSec":{"type":"integer","minimum":5,"maximum":180},
				"sceneThreshold":{"type":"number","minimum":0.05,"maximum":0.9},
				"outputMode":{"type":"string","enum":["video_prompt","storyboard_table","frame_and_video","style_dna","fact_json"]},
				"targetModel":{"type":"string"},
				"includeNegative":{"type":"boolean"},
				"includeAudio":{"type":"boolean"},
				"separateLocks":{"type":"boolean"},
				"preserveComposition":{"type":"boolean","description":"为 true 时按同机位重绘生成首帧图提示词，并自动返回首帧+视频双词"},
				"replacementSubject":{"type":"string"},
				"replacementSetting":{"type":"string","description":"可选：要替换的新场景或画风"},
				"rewriteMode":{"type":"string","enum":["auto","llm","template"],"description":"提示词编译模式：auto（默认）、llm（强制契约改写）、template（强制 0 元规则模板）"}
			},
			"required":["canvasId"]
		}`),
		Handler: runMediaAnalyzeFacts,
	})
	registerMediaCompileFacts(r)
}

func runMediaAnalyzeFacts(ctx *Context, raw json.RawMessage) (any, error) {
	var args mediaAnalyzeFactsArgs
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	if strings.TrimSpace(args.CanvasID) == "" {
		return nil, InvalidArg("invalid_media_target", "请指定 canvasId 和目标视频节点或资源")
	}
	reviewer, ok := ctx.Domain.(MediaReviewer)
	if !ok {
		return nil, Unsupported("media_review_unavailable", "当前工作区未配置支持视频理解的多模态模型")
	}

	// Step 1: Probe authoritative media version, duration, and audio presence via media.overview.
	overviewParams, _ := json.Marshal(mediaArgs{
		CanvasID:   args.CanvasID,
		NodeID:     args.NodeID,
		AssetID:    args.AssetID,
		ResourceID: args.ResourceID,
	})
	overviewVal, err := runMedia(ctx, "media.overview", overviewParams)
	if err != nil {
		return nil, err
	}
	overview := overviewVal.(MediaResult)
	if !overview.HasVideo || overview.DurationMs <= 0 {
		return nil, InvalidArg("media_analyze_requires_video", "结构化事实提取仅支持有效的视频素材")
	}
	version := strings.TrimSpace(args.ExpectedVersion)
	if version == "" {
		version = overview.Source.Version
	}

	maxMs := maxFactIRTotalMs
	if args.MaxDurationSec >= 5 && args.MaxDurationSec <= int(maxFactIRTotalMs/1000) {
		maxMs = int64(args.MaxDurationSec) * 1000
	}
	analyzeEndMs := overview.DurationMs
	truncated := false
	if analyzeEndMs > maxMs {
		analyzeEndMs = maxMs
		truncated = true
	}

	// Step 2: Run local FFmpeg scene-cut detection (free, exact timestamps).
	thresh := defaultFactIRThresh
	if args.SceneThreshold != nil {
		v := *args.SceneThreshold
		if math.IsNaN(v) || math.IsInf(v, 0) || v < minMediaSceneThreshold || v > maxMediaSceneThreshold {
			return nil, InvalidArg("invalid_media_check", fmt.Sprintf("sceneThreshold 必须在 %.2f 到 %.2f 之间", minMediaSceneThreshold, maxMediaSceneThreshold))
		}
		thresh = v
	}
	checkParams, _ := json.Marshal(mediaArgs{
		CanvasID:        args.CanvasID,
		NodeID:          args.NodeID,
		AssetID:         args.AssetID,
		ResourceID:      args.ResourceID,
		ExpectedVersion: version,
		StartMs:         0,
		EndMs:           analyzeEndMs,
		DetectScenes:    true,
		SceneThreshold:  &thresh,
	})
	var cutsMs []int64
	if checkVal, checkErr := runMedia(ctx, "media.check", checkParams); checkErr != nil {
		if AsError(checkErr) != nil && AsError(checkErr).Code == CodeInvalidArgument {
			return nil, checkErr
		}
	} else if checkRes, ok := checkVal.(MediaResult); ok {
		cutsMs = mergeNearbyCutsMs(checkRes.SceneCutsMs, mediatools.MinVideoMinShotMs)
	}

	// Step 3: Plan <=15s chunks aligned to scene cuts, extract MP4 parts sequentially (zero DB lock contention).
	chunks := planFactIRChunks(analyzeEndMs, cutsMs)
	type preparedChunk struct {
		index   int
		window  MediaInterval
		part    MediaPart
		prompt  string
		cutsSec []float64
	}
	ffmpegBin, _ := editing.ResolveFFmpegBinary()
	prepared := make([]preparedChunk, 0, len(chunks))
	for i, win := range chunks {
		inspectParams, _ := json.Marshal(mediaArgs{
			CanvasID:        args.CanvasID,
			NodeID:          args.NodeID,
			AssetID:         args.AssetID,
			ResourceID:      args.ResourceID,
			ExpectedVersion: version,
			StartMs:         win.StartMs,
			EndMs:           win.EndMs,
			Mode:            "video",
		})
		inspectVal, inspectErr := runMedia(ctx, "media.inspect", inspectParams)
		if inspectErr != nil {
			return nil, inspectErr
		}
		inspectRes := inspectVal.(MediaResult)
		if len(inspectRes.Content) != 1 || inspectRes.Content[0].MimeType != "video/mp4" {
			return nil, InvalidArg("media_analyze_requires_video", "无法读取视频切片内容")
		}
		chunkCuts := relativeCutsSec(cutsMs, win.StartMs, win.EndMs)
		motionSummary := ""
		if ffmpegBin != "" && inspectRes.Content[0].Data != "" {
			if rawMP4, decErr := base64.StdEncoding.DecodeString(inspectRes.Content[0].Data); decErr == nil && len(rawMP4) > 0 {
				if hint, mErr := mediatools.EstimateMP4CameraMotion(ctx.Context, ffmpegBin, rawMP4, chunkCuts); mErr == nil {
					motionSummary = hint.Summary
				}
			}
		}
		prompt := buildFactIRExtractionPrompt(
			float64(win.EndMs-win.StartMs)/1000.0,
			float64(win.StartMs)/1000.0,
			float64(overview.DurationMs)/1000.0,
			overview.HasAudio,
			chunkCuts,
			motionSummary,
		)
		prepared = append(prepared, preparedChunk{
			index:   i,
			window:  win,
			part:    inspectRes.Content[0],
			prompt:  prompt,
			cutsSec: chunkCuts,
		})
	}

	// Step 4: Call Omni reviewer with bounded concurrency (max 3 in flight) across <=15s chunks.
	// Allow at most 1 retry per chunk for transient JSON/review errors before canceling siblings.
	type chunkOutcome struct {
		obs MediaReviewObservation
		ir  *MediaFactIR
		err error
	}
	outcomes := make([]chunkOutcome, len(prepared))
	reviewCtx, cancelReview := context.WithCancel(ctx.Context)
	defer cancelReview()
	sem := make(chan struct{}, maxFactIRConcurrency)
	var wg sync.WaitGroup
	for i, item := range prepared {
		wg.Add(1)
		go func(idx int, pc preparedChunk) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-reviewCtx.Done():
				outcomes[idx] = chunkOutcome{err: reviewCtx.Err()}
				return
			}
			prompt := pc.prompt
			chunkDur := float64(pc.window.EndMs-pc.window.StartMs) / 1000.0
			var lastObs MediaReviewObservation
			var lastErr error
			for attempt := 0; attempt < 2; attempt++ {
				obs, reviewErr := reviewer.ReviewMedia(reviewCtx, []MediaReviewPart{{Part: pc.part}}, prompt)
				if reviewErr != nil {
					lastErr = reviewErr
				} else {
					parsed, parseErr := parseMediaFactIRJSON(obs.Text, chunkDur)
					if parseErr == nil {
						outcomes[idx] = chunkOutcome{obs: obs, ir: parsed}
						return
					}
					lastObs = obs
					lastErr = parseErr
				}
				if attempt == 0 && isRetryableFactChunkError(reviewCtx, lastErr) {
					if opErr := AsError(lastErr); opErr != nil && opErr.Reason == "media_fact_ir_invalid_json" {
						prompt = pc.prompt + "\n\n注意：上一次回复未能解析为合法 JSON。请仅输出单个严格合法的 JSON 对象，不要附加任何解释文字、注释或尾随逗号。"
					} else if factIRChunkRetryDelay > 0 {
						timer := time.NewTimer(factIRChunkRetryDelay)
						select {
						case <-timer.C:
						case <-reviewCtx.Done():
							timer.Stop()
							outcomes[idx] = chunkOutcome{obs: lastObs, err: reviewCtx.Err()}
							return
						}
					}
					continue
				}
				break
			}
			outcomes[idx] = chunkOutcome{obs: lastObs, err: lastErr}
			cancelReview()
		}(i, item)
	}
	wg.Wait()

	var reviewModel string
	var firstErr, firstNonCanceledErr error
	chunkIRs := make([]mergedChunkInput, 0, len(outcomes))
	for i, out := range outcomes {
		if out.err != nil {
			if firstErr == nil {
				firstErr = out.err
			}
			if firstNonCanceledErr == nil && !errors.Is(out.err, context.Canceled) {
				firstNonCanceledErr = out.err
			}
			continue
		}
		if reviewModel == "" && strings.TrimSpace(out.obs.Model) != "" {
			reviewModel = strings.TrimSpace(out.obs.Model)
		}
		chunkIRs = append(chunkIRs, mergedChunkInput{
			offsetSec: float64(prepared[i].window.StartMs) / 1000.0,
			lengthSec: float64(prepared[i].window.EndMs-prepared[i].window.StartMs) / 1000.0,
			ir:        out.ir,
		})
	}
	if firstNonCanceledErr != nil {
		return nil, firstNonCanceledErr
	}
	if firstErr != nil {
		return nil, firstErr
	}

	cutsSec := make([]float64, 0, len(cutsMs))
	for _, ms := range cutsMs {
		cutsSec = append(cutsSec, round2(float64(ms)/1000.0))
	}
	actualAnalyzedMs := prepared[len(prepared)-1].window.EndMs
	merged := mergeChunkFactIRs(chunkIRs, MediaFactMeta{
		DurationSec:        round2(float64(overview.DurationMs) / 1000.0),
		AnalyzedSec:        round2(float64(actualAnalyzedMs) / 1000.0),
		HasAudio:           overview.HasAudio,
		FFmpegSceneCutsSec: cutsSec,
		Truncated:          truncated || actualAnalyzedMs < overview.DurationMs,
	})

	// Step 5 (best-effort, strictly free local Whisper on desktop): align verbatim timestamped
	// dialogue into each shot within analyzeEndMs. Never invoke paid cloud ASR or fail analysis if unavailable.
	if overview.HasAudio && !IsWebMode() && args.OutputMode != string(FactOutputStyleDNA) {
		alignLocalWhisperDialogue(ctx, overview.Source.ResourceID, analyzeEndMs, &merged)
	}

	compileOpts := compileFactsOptions{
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
	compiled := applyFactPromptRewrite(ctx, merged, compileOpts, compileMediaFactIR(merged, compileOpts))

	return mediaAnalyzeFactsResult{
		Source:         overview.Source,
		ReviewModel:    reviewModel,
		ChunksAnalyzed: len(prepared),
		FactIR:         merged,
		Compiled:       compiled,
	}, nil
}

func mergeNearbyCutsMs(raw []int64, minGapMs int64) []int64 {
	if len(raw) == 0 {
		return nil
	}
	sorted := append([]int64(nil), raw...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
	out := make([]int64, 0, len(sorted))
	for _, ms := range sorted {
		if ms <= 0 {
			continue
		}
		if len(out) == 0 || ms-out[len(out)-1] >= minGapMs {
			out = append(out, ms)
		}
	}
	return out
}

// planFactIRChunks splits a video timeline into <=15s intervals, preferring real
// FFmpeg scene cuts near the end of each window so shots aren't sliced mid-action.
func planFactIRChunks(totalMs int64, cutsMs []int64) []MediaInterval {
	if totalMs <= 0 {
		return nil
	}
	if totalMs <= maxFactIRChunkMs {
		return []MediaInterval{{StartMs: 0, EndMs: totalMs}}
	}
	chunks := make([]MediaInterval, 0, maxFactIRChunks)
	start := int64(0)
	for start < totalMs && len(chunks) < maxFactIRChunks {
		remaining := totalMs - start
		if remaining <= maxFactIRChunkMs || len(chunks) == maxFactIRChunks-1 {
			end := start + min(remaining, maxFactIRChunkMs)
			chunks = append(chunks, MediaInterval{StartMs: start, EndMs: end})
			break
		}
		limit := start + maxFactIRChunkMs
		remainingSlotsAfter := int64(maxFactIRChunks - len(chunks) - 1)
		bestCut := int64(0)
		for _, cut := range cutsMs {
			// Only align to a scene cut if the remaining chunk budget still covers totalMs without truncating
			// and does not strand a sub-2s micro-tail chunk that upstream VLM endpoints reject.
			if cut >= start+minFactIRChunkMs && cut <= limit && totalMs-cut >= minFactIRTailMs && remainingSlotsAfter*maxFactIRChunkMs >= totalMs-cut {
				bestCut = cut
			}
		}
		end := limit
		if bestCut > 0 {
			end = bestCut
		} else if remaining <= 2*maxFactIRChunkMs && totalMs-limit < minFactIRTailMs {
			// Avoid stranding a tiny tail (e.g. 15.12s MP4 with 116ms AAC padding -> 15.0s + 0.12s)
			// by balancing the final two chunks evenly while keeping both <= 15s and >= 7.5s.
			end = start + remaining/2
		}
		chunks = append(chunks, MediaInterval{StartMs: start, EndMs: end})
		start = end
	}
	return chunks
}

func relativeCutsSec(cutsMs []int64, startMs, endMs int64) []float64 {
	var out []float64
	for _, ms := range cutsMs {
		if ms > startMs+250 && ms < endMs-250 {
			out = append(out, round2(float64(ms-startMs)/1000.0))
		}
	}
	return out
}

func isRetryableFactChunkError(ctx context.Context, err error) bool {
	if err == nil || ctx.Err() != nil {
		return false
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	opErr := AsError(err)
	if opErr == nil {
		return false
	}
	switch opErr.Reason {
	case "media_fact_ir_invalid_json", "media_review_upload_failed":
		return true
	default:
		return false
	}
}

func buildFactIRExtractionPrompt(chunkDurSec, offsetSec, totalDurSec float64, hasAudio bool, cutsSec []float64, motionSummary string) string {
	cutsStr := "无明显硬切（单镜头或连续长镜）"
	if len(cutsSec) > 0 {
		parts := make([]string, len(cutsSec))
		for i, s := range cutsSec {
			parts[i] = fmt.Sprintf("%.2fs", s)
		}
		cutsStr = strings.Join(parts, ", ")
	}
	motionLine := ""
	if strings.TrimSpace(motionSummary) != "" {
		motionLine = fmt.Sprintf("- 本地像素位移方向参考（仅防方向说反，须结合首尾帧地标核实）：%s\n", strings.TrimSpace(motionSummary))
	}
	audioLine := "- 音轨状态：含内嵌音轨（请务必仔细听辨实际语种、原话台词、说话人性别/音色、音效 SFX 与配乐 BGM）。"
	if !hasAudio {
		audioLine = "- 音轨状态：静音无音轨（audioFacts.audioObservable 必须填 false，严禁编造任何台词或音效）。"
	}
	segmentNote := ""
	if offsetSec > 0 || chunkDurSec+0.5 < totalDurSec {
		segmentNote = fmt.Sprintf("- 当前片段位置：原片（总长 %.2fs）中从 %.2fs 开始的 %.2fs 切片；shots 时间请以本切片起点 0.00s 到 %.2fs 标注。\n", totalDurSec, offsetSec, chunkDurSec, chunkDurSec)
	}
	return fmt.Sprintf(`你是一名专业影视拉片分析师。请严格基于客观视听事实解析输入视频，只输出**严格合法的 JSON**（不要输出 JSON 以外的解释文字）。

本地 FFmpeg 精确测量（绝对事实，以此为准）：
- 本段精确时长：%.2f 秒
%s- FFmpeg 检测到的视觉转场切点（相对本段起点）：%s
%s%s

严格防幻觉规则：
1. 只记录亲眼看到与亲耳听到的事实；不确定填 "unclear" 或 "none"，**严禁脑补未出现的台词、人物性别、道具或动作**。
2. 仔细辨认主角真实性别、发型、妆容、服饰细节与周围背景群像/怪物/配角数量，切勿凭题材刻板印象误判性别。
3. 听清实际台词语种与原句（如中文、韩语、英语等原样记录），同时记录具体音效（SFX）与配乐（BGM）。
4. shots 按时间顺序无缝覆盖 0.00s 到 %.2fs，写清景别、机位仰俯角与焦段（cameraAngle，如低机位仰拍/高机位俯拍/过肩/平视/广角/长焦）、运镜方式/速度（必须先对比本镜首帧与尾帧的远景地标位置再判定方向：背景整体向右移=镜头左摇/左移 pan-left/truck-left，背景向左移=镜头右摇/右移 pan-right/truck-right，背景向下移=镜头上摇 tilt-up，背景向上移=镜头下摇 tilt-down，四周向外扩散放大=推近/变焦推 dolly-in/zoom-in，四周向内收缩变小=拉远/变焦拉 dolly-out/zoom-out，前背景相对绕转视差明显=顺/逆时针环绕 arc-CW/arc-CCW 或侧移跟拍 truck/tracking；请在 cameraMovement 中写出中文描述并在括号里带上标准英文标签）、人物左右站位与朝向（blocking，防止越轴）、起幅姿态（startPose）、主体与群像动作、落幅姿态（endPose）、特效、该拍声音落点与原话台词（dialogue，无则写 none）；action 与 audioCue 中请直接写自然主体描述（如“主角”“魔兽群”），严禁出现 char_1 / loc_1 等内部编号；sfx 条目不要附带时间区间后缀。

严格按此 JSON Schema 输出：
{
  "styleDNA": {
    "visualStyle": "画面风格/渲染质感（如写实电影/3D玄幻/实拍口播/二次元）",
    "colorPalette": "主色调与强调色",
    "lighting": "主光方向、环境光与特效光",
    "cameraLanguage": "整体运镜风格与镜头语言",
    "pacingProfile": "剪辑节奏与单拍时长特征"
  },
  "entities": [
    {
      "id": "char_1",
      "role": "protagonist | supporting | antagonist_group",
      "apparentGender": "female | male | unclear | non-human",
      "appearance": "外貌、发型、妆容、体型",
      "costumeAndProps": "服饰配色细节与手持道具"
    }
  ],
  "locations": [
    {"id": "loc_1", "name": "场景简称", "details": "地貌、建筑、天气与远景元素"}
  ],
  "audioFacts": {
    "audioObservable": true,
    "hasSpeech": true,
    "speechLanguage": "实际听到的语种或 none",
    "verbatimOrSummarySpeech": "实际听到的原话/台词内容，无则写 none",
    "voiceProfile": "说话人性别、音色与情绪",
    "sfx": ["具体音效1", "具体音效2"],
    "bgm": "配乐乐器与情绪，无则写 none"
  },
  "shots": [
    {
      "index": 1,
      "startSec": 0.0,
      "endSec": 2.0,
      "locationId": "loc_1",
      "shotSize": "景别",
      "cameraAngle": "仰俯角与焦段（如低机位仰拍广角/过肩中景/平视长焦）",
      "cameraMovement": "对比首尾帧地标后的运镜方向与速度，并在括号内附标准英文标签（如左摇（pan-left）/ 推近并上摇（dolly-in + tilt-up）/ 固定机位（static））",
      "blocking": "主体在画面左/中/右位置与面朝方向（如主角在左面向右，对手在右面向左）",
      "startPose": "起幅瞬间主体姿态与位置",
      "action": "主体与背景/群像的具体动态动作",
      "endPose": "落幅瞬间主体姿态与位置",
      "vfx": "特效、粒子、烟雾、光效或 none",
      "audioCue": "该时间段的声音/音效落点",
      "dialogue": "该时间段原语言逐字台词，无则写 none"
    }
  ],
  "textOverlays": {
    "hasHardSubtitles": false,
    "hasWatermark": false,
    "notes": "画面中是否出现硬字幕、台标或文字"
  }
}`, chunkDurSec, segmentNote, cutsStr, motionLine, audioLine, chunkDurSec)
}

type mergedChunkInput struct {
	offsetSec float64
	lengthSec float64
	ir        *MediaFactIR
}

func isNoneToken(s string) bool {
	l := strings.ToLower(strings.TrimSpace(s))
	return l == "" || l == "none" || l == "null" || l == "n/a" || l == "unobservable" || l == "无"
}

func pickRicherPhrase(base, candidate string) string {
	b, c := strings.TrimSpace(base), strings.TrimSpace(candidate)
	if isNoneToken(c) {
		return b
	}
	if isNoneToken(b) {
		return c
	}
	if len([]rune(c)) > len([]rune(b)) {
		return c
	}
	return b
}

func cleanFactSFXLabel(raw string) string {
	cleaned := strings.TrimSpace(chunkLocalTimeNoteRe.ReplaceAllString(strings.TrimSpace(raw), ""))
	return strings.TrimRight(cleaned, "，,;；:： ")
}

func dedupeStrings(items []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(items))
	for _, it := range items {
		k := strings.TrimSpace(it)
		if k == "" || seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, k)
	}
	return out
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func boolOrDefault(ptr *bool, fallback bool) bool {
	if ptr == nil {
		return fallback
	}
	return *ptr
}

// alignLocalWhisperDialogue runs free local Whisper (when configured on desktop)
// and aligns verbatim timestamped segments onto merged.Shots within maxEndMs.
// Strictly never calls paid cloud ASR and silently returns on any unavailability or error.
func alignLocalWhisperDialogue(ctx *Context, resourceID string, maxEndMs int64, merged *MediaFactIR) {
	if ctx == nil || merged == nil || resourceID == "" || len(merged.Shots) == 0 {
		return
	}
	opener, ok := ctx.Domain.(MediaSourceOpener)
	if !ok {
		return
	}
	client, err := resolveTranscriptionClientForOp(ctx, "")
	if err != nil || client == nil || strings.TrimSpace(client.Model) != "" {
		return
	}
	resource, err := ctx.Domain.OwnedReadyResource(ctx.UserID, resourceID)
	if err != nil || resource == nil || resource.Size > maxMediaSourceBytes || !transcription.IsTranscribableMIME(resource.MimeType) {
		return
	}
	whisperCtx, cancel := context.WithTimeout(ctx.Context, 90*time.Second)
	defer cancel()
	executor := &transcription.Executor{
		Media:  mediaTranscribeOpener{opener: opener, userID: ctx.UserID, mimeType: resource.MimeType},
		Client: client,
	}
	res, runErr := executor.Run(whisperCtx, resourceID, "", nil)
	if runErr != nil || len(res.Segments) == 0 {
		return
	}
	applyTranscriptSegmentsToFactIR(res.Segments, res.Language, maxEndMs, merged)
}

// applyTranscriptSegmentsToFactIR maps timestamped Whisper segments (bounded by maxEndMs
// when > 0) into overlapping MediaFactShots and enriches AudioFacts.VerbatimOrSummarySpeech
// without leaking post-window dialogue on truncated videos.
func applyTranscriptSegmentsToFactIR(segments []transcription.Segment, language string, maxEndMs int64, ir *MediaFactIR) {
	if ir == nil || len(segments) == 0 || len(ir.Shots) == 0 {
		return
	}
	var bounded []transcription.Segment
	var allTexts []string
	for _, seg := range segments {
		if maxEndMs > 0 && seg.StartMs >= maxEndMs {
			continue
		}
		clamped := seg
		if maxEndMs > 0 && clamped.EndMs > maxEndMs {
			clamped.EndMs = maxEndMs
		}
		txt := strings.TrimSpace(clamped.Text)
		if txt == "" || isNoneToken(txt) {
			continue
		}
		bounded = append(bounded, clamped)
		allTexts = append(allTexts, txt)
	}
	if len(allTexts) == 0 {
		return
	}
	ir.AudioFacts.HasSpeech = true
	ir.AudioFacts.AudioObservable = true
	if isNoneToken(ir.AudioFacts.SpeechLanguage) && strings.TrimSpace(language) != "" {
		ir.AudioFacts.SpeechLanguage = strings.TrimSpace(language)
	}
	ir.AudioFacts.VerbatimOrSummarySpeech = strings.Join(dedupeStrings(allTexts), " / ")

	for i := range ir.Shots {
		s0 := ir.Shots[i].StartSec * 1000.0
		s1 := ir.Shots[i].EndSec * 1000.0
		if maxEndMs > 0 && s1 > float64(maxEndMs) {
			s1 = float64(maxEndMs)
		}
		if s1 <= s0 {
			continue
		}
		var matched []string
		for _, seg := range bounded {
			overlap := math.Min(s1, float64(seg.EndMs)) - math.Max(s0, float64(seg.StartMs))
			if overlap >= 120.0 {
				matched = append(matched, strings.TrimSpace(seg.Text))
			}
		}
		if len(matched) > 0 {
			ir.Shots[i].Dialogue = strings.Join(dedupeStrings(matched), " ")
		}
	}
}
