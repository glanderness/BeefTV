package operations

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"

	"infinite-canvas/backend/internal/canvas"
)

var storyboardOrigRangePattern = regexp.MustCompile(`\[原片\s*(\d{1,2}):(\d{2}(?:\.\d+)?)\s*[-–—~]\s*(\d{1,2}):(\d{2}(?:\.\d+)?)`)

func registerMediaFactStoryboard(r *Registry) {
	r.Register(Op{
		ReplaySafe:      true,
		AssistantCanvas: true,
		ID:              "canvas.script.apply_facts",
		Scope:           ScopeCanvas,
		Summary:         "把 media.analyze_facts 返回的 MediaFactIR 回填到现有分镜表（保留已有素材绑定与节点，自动写入景别/机位角度/站位/运镜/起落幅姿态/台词/光影/音效与按模型方言编译的首帧/视频提示词；支持 1 行合并多个快镜）",
		Params: json.RawMessage(`{
			"type":"object",
			"additionalProperties":false,
			"properties":{
				"canvasId":{"type":"string"},
				"nodeId":{"type":"string","description":"目标分镜表 script 节点 ID"},
				"expectedRevision":{"type":"integer","minimum":1},
				"factIR":{"type":"object","description":"media.analyze_facts 返回的结构化视频事实 IR"},
				"targetModel":{"type":"string","description":"目标视频模型（如 minimax-h3-beeftv 启用 H3 五段式单镜方言；其余模型使用通用分镜格式）"},
				"preserveComposition":{"type":"boolean","description":"为 true 时，首帧提示词按「同机位重绘」生成，锁死原片关键帧机位角度、构图与人物起幅姿态"},
				"replacementSubject":{"type":"string","description":"可选替换主体描述（借壳重拍/换角时替换原主角）"},
				"overwritePrompts":{"type":"boolean","description":"是否覆盖已有非占位提示词（默认 false，仅填充空字段或 [原片 ...] 占位）"}
			},
			"required":["canvasId","nodeId","expectedRevision","factIR"]
		}`),
		Handler: opCanvasScriptApplyFacts,
	})
}

func opCanvasScriptApplyFacts(ctx *Context, raw json.RawMessage) (any, error) {
	var args struct {
		CanvasID            string      `json:"canvasId"`
		NodeID              string      `json:"nodeId"`
		ExpectedRevision    int64       `json:"expectedRevision"`
		FactIR              MediaFactIR `json:"factIR"`
		TargetModel         string      `json:"targetModel,omitempty"`
		PreserveComposition bool        `json:"preserveComposition,omitempty"`
		ReplacementSubject  string      `json:"replacementSubject,omitempty"`
		OverwritePrompts    bool        `json:"overwritePrompts,omitempty"`
	}
	if err := decodeParams(raw, &args); err != nil {
		return nil, err
	}
	args.CanvasID = strings.TrimSpace(args.CanvasID)
	args.NodeID = strings.TrimSpace(args.NodeID)
	if args.CanvasID == "" || args.NodeID == "" || args.ExpectedRevision <= 0 {
		return nil, InvalidArg("invalid_params", "canvasId、nodeId 与 expectedRevision 必填")
	}
	if len(args.FactIR.Shots) == 0 {
		return nil, InvalidArg("invalid_fact_ir", "factIR.shots 不能为空")
	}

	rawDoc, err := ctx.Domain.UserCanvasProject(ctx.UserID, args.CanvasID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(rawDoc, &doc); err != nil {
		return nil, AsError(err)
	}
	rows := docStoryboardRows(doc, args.NodeID)
	if len(rows) == 0 {
		return nil, InvalidArg("storyboard_empty", "目标分镜表为空或节点不是分镜脚本")
	}
	nodeByID := map[string]map[string]any{}
	for _, rawNode := range canvasNodes(doc) {
		if n, ok := rawNode.(map[string]any); ok {
			if id, _ := n["id"].(string); id != "" {
				nodeByID[id] = n
			}
		}
	}

	humanized := humanizeFactIRShots(args.FactIR)
	opts := compileFactsOptions{
		OutputMode:          FactOutputStoryboardTable,
		TargetModel:         args.TargetModel,
		IncludeNegative:     true,
		IncludeAudio:        true,
		SeparateLocks:       true,
		PreserveComposition: args.PreserveComposition,
		ReplacementSubject:  args.ReplacementSubject,
	}
	locMap := make(map[string]MediaFactLocation, len(humanized.Locations))
	for _, loc := range humanized.Locations {
		if id := strings.ToLower(strings.TrimSpace(loc.ID)); id != "" {
			locMap[id] = loc
		}
	}
	lighting := strings.Join(compactNonEmpty(
		prefixIf("风格：", humanized.StyleDNA.VisualStyle),
		prefixIf("色彩：", humanized.StyleDNA.ColorPalette),
		prefixIf("光影：", humanized.StyleDNA.Lighting),
	), "；")
	negative := "禁止出现多余水印、硬字幕、畸形手部或无关文字。"
	if humanized.TextOverlays.HasHardSubtitles || humanized.TextOverlays.HasWatermark {
		negative = "去除原片硬字幕、台标与水印；保持画面干净无文字。"
	}

	patches := make([]canvas.StoryboardRowPatch, 0, len(rows))
	matchedCount := 0
	for i, rawRow := range rows {
		row, ok := rawRow.(map[string]any)
		if !ok {
			continue
		}
		rowID, _ := row["id"].(string)
		if strings.TrimSpace(rowID) == "" {
			continue
		}
		sh, ok := resolveFactShotForRow(row, i, nodeByID, humanized.Shots)
		if !ok {
			continue
		}
		matchedCount++
		imgPrompt, vidPrompt := compileShotPrompts(humanized, sh, locMap, opts)
		tr := formatFactRange(sh.StartSec, sh.EndSec)
		audioNote := cleanNone(sh.AudioCue)

		patch := canvas.StoryboardRowPatch{RowID: rowID}
		existingStr := func(key string) string { s, _ := row[key].(string); return strings.TrimSpace(s) }
		if v := strings.TrimSpace(sh.ShotSize); v != "" && (args.OverwritePrompts || existingStr("shotSize") == "") {
			patch.ShotSize = &v
		}
		if v := cleanNone(sh.CameraAngle); v != "" && (args.OverwritePrompts || existingStr("viewerPOV") == "") {
			patch.ViewerPOV = &v
		}
		if v := strings.TrimSpace(sh.CameraMovement); v != "" && (args.OverwritePrompts || existingStr("camera") == "") {
			patch.Camera = &v
		}
		if v := cleanNone(sh.Blocking); v != "" && (args.OverwritePrompts || existingStr("performanceBlocking") == "") {
			patch.PerformanceBlocking = &v
		}
		if v := cleanNone(sh.EndPose); v != "" && (args.OverwritePrompts || existingStr("continuityOut") == "") {
			patch.ContinuityOut = &v
		}
		if v := cleanNone(sh.Dialogue); v != "" && (args.OverwritePrompts || existingStr("dialogue") == "") {
			patch.Dialogue = &v
		}
		motionDesc := strings.Join(compactNonEmpty(
			prefixIf("起幅：", cleanNone(sh.StartPose)),
			strings.TrimSpace(sh.Action),
			prefixIf("落幅：", cleanNone(sh.EndPose)),
		), " → ")
		if motionDesc != "" && (args.OverwritePrompts || existingStr("motion") == "") {
			patch.Motion = &motionDesc
		}
		if lighting != "" && (args.OverwritePrompts || existingStr("lightingAndAtmosphere") == "") {
			l := lighting
			patch.LightingAndAtmosphere = &l
		}
		if audioNote != "" && (args.OverwritePrompts || existingStr("audioEffects") == "") {
			patch.AudioEffects = &audioNote
		}
		if tr != "" && (args.OverwritePrompts || existingStr("timeBeats") == "") {
			patch.TimeBeats = &tr
		}
		if args.OverwritePrompts || existingStr("negativePrompt") == "" {
			neg := negative
			patch.NegativePrompt = &neg
		}

		existingPlot, _ := row["plotDescription"].(string)
		if args.OverwritePrompts || isEmptyOrPlaceholderShotText(existingPlot) {
			plot := strings.Join(compactNonEmpty(sh.Action, prefixIf("特效：", cleanNone(sh.VFX))), "；")
			if plot != "" {
				patch.PlotDescription = &plot
			}
		}
		existingImg, _ := row["imageGenerationPrompt"].(string)
		if imgPrompt != "" && (args.OverwritePrompts || isEmptyOrPlaceholderShotText(existingImg)) {
			patch.ImageGenerationPrompt = &imgPrompt
		}
		existingVid, _ := row["videoMotionPrompt"].(string)
		if vidPrompt != "" && (args.OverwritePrompts || isEmptyOrPlaceholderShotText(existingVid)) {
			patch.VideoMotionPrompt = &vidPrompt
		}
		if !patch.IsZero() {
			patches = append(patches, patch)
		}
	}
	if matchedCount == 0 {
		return nil, InvalidArg("no_matching_shots", "未能匹配到可回填的分镜行")
	}
	if len(patches) == 0 {
		return map[string]any{
			"canvasId":    args.CanvasID,
			"nodeId":      args.NodeID,
			"revision":    args.ExpectedRevision,
			"matchedRows": matchedCount,
			"updated":     []canvas.StoryboardRowIdentity{},
			"rowCount":    len(rows),
		}, nil
	}

	_, update, err := ctx.Domain.UpdateUserCanvasStoryboardRows(ctx.UserID, args.CanvasID, args.NodeID, patches, args.ExpectedRevision)
	if err != nil {
		return nil, mapDomainError(err)
	}
	return canvasWriteResult(ctx, args.CanvasID, func(doc map[string]any) map[string]any {
		result := map[string]any{
			"canvasId":       args.CanvasID,
			"nodeId":         args.NodeID,
			"matchedRows":    matchedCount,
			"updated":        update.Updated,
			"rowCount":       len(docStoryboardRows(doc, args.NodeID)),
			"syncedNodeIds":  update.SyncedNodeIDs,
			"skippedNodeIds": update.SkippedNodeIDs,
		}
		if len(update.AlsoChanged) > 0 {
			result["alsoChanged"] = update.AlsoChanged
		}
		return result
	})
}

func isEmptyOrPlaceholderShotText(s string) bool {
	trimmed := strings.TrimSpace(s)
	return trimmed == "" || strings.HasPrefix(trimmed, "[原片 ")
}

func formatFactRange(startSec, endSec float64) string {
	return fmt.Sprintf("%.1f–%.1fs", startSec, endSec)
}

func resolveFactShotForRow(row map[string]any, rowIdx int, nodeByID map[string]map[string]any, shots []MediaFactShot) (MediaFactShot, bool) {
	if len(shots) == 0 {
		return MediaFactShot{}, false
	}
	startSec, endSec, hasRange := resolveStoryboardRowSourceRangeSec(row, nodeByID)
	if hasRange && endSec > startSec {
		return mergeFactShotsForWindow(shots, startSec, endSec)
	}
	if rowIdx >= 0 && rowIdx < len(shots) {
		return shots[rowIdx], true
	}
	return MediaFactShot{}, false
}

// mergeFactShotsForWindow matches one or more FactShots overlapping [startSec, endSec].
// Small FFmpeg-vs-Omni boundary jitter (e.g. 100–150ms) maps cleanly to the single
// dominant-overlap shot instead of unioning adjacent shots; only shots that genuinely
// sit inside the row window (>=35% of the shot or >=50% of the row) are merged together.
func mergeFactShotsForWindow(shots []MediaFactShot, startSec, endSec float64) (MediaFactShot, bool) {
	rowDur := endSec - startSec
	if len(shots) == 0 || rowDur <= 0 {
		return MediaFactShot{}, false
	}
	var matched []MediaFactShot
	bestIdx := -1
	bestOverlap := 0.05
	for i, sh := range shots {
		shotDur := sh.EndSec - sh.StartSec
		if shotDur <= 0 {
			continue
		}
		overlap := math.Min(endSec, sh.EndSec) - math.Max(startSec, sh.StartSec)
		if overlap <= 0.05 {
			continue
		}
		if overlap > bestOverlap {
			bestOverlap = overlap
			bestIdx = i
		}
		if overlap >= 0.35*shotDur || overlap >= 0.50*rowDur {
			matched = append(matched, sh)
		}
	}
	if len(matched) == 0 {
		if bestIdx >= 0 {
			return shots[bestIdx], true
		}
		return MediaFactShot{}, false
	}
	if len(matched) == 1 {
		return matched[0], true
	}
	first := matched[0]
	last := matched[len(matched)-1]
	merged := MediaFactShot{
		Index:      first.Index,
		StartSec:   first.StartSec,
		EndSec:     last.EndSec,
		LocationID: first.LocationID,
		StartPose:  cleanNone(first.StartPose),
		EndPose:    cleanNone(last.EndPose),
	}
	var sizes, angles, moves, blocks, actions, vfxs, cues, dialogues []string
	for _, sh := range matched {
		if v := strings.TrimSpace(sh.ShotSize); v != "" {
			sizes = append(sizes, v)
		}
		if v := cleanNone(sh.CameraAngle); v != "" {
			angles = append(angles, v)
		}
		if v := strings.TrimSpace(sh.CameraMovement); v != "" {
			moves = append(moves, v)
		}
		if v := cleanNone(sh.Blocking); v != "" {
			blocks = append(blocks, v)
		}
		if v := strings.TrimSpace(sh.Action); v != "" {
			actions = append(actions, fmt.Sprintf("[%.1f-%.1fs] %s", sh.StartSec, sh.EndSec, v))
		}
		if v := cleanNone(sh.VFX); v != "" {
			vfxs = append(vfxs, v)
		}
		if v := cleanNone(sh.AudioCue); v != "" {
			cues = append(cues, v)
		}
		if v := cleanNone(sh.Dialogue); v != "" {
			dialogues = append(dialogues, v)
		}
		if merged.LocationID == "" && sh.LocationID != "" {
			merged.LocationID = sh.LocationID
		}
	}
	merged.ShotSize = strings.Join(dedupeStrings(sizes), " → ")
	merged.CameraAngle = strings.Join(dedupeStrings(angles), " → ")
	merged.CameraMovement = strings.Join(dedupeStrings(moves), " → ")
	merged.Blocking = strings.Join(dedupeStrings(blocks), "；")
	merged.Action = strings.Join(actions, "；")
	merged.VFX = strings.Join(dedupeStrings(vfxs), "、")
	merged.AudioCue = strings.Join(dedupeStrings(cues), "；")
	merged.Dialogue = strings.Join(dedupeStrings(dialogues), " ")
	return merged, true
}

func resolveStoryboardRowSourceRangeSec(row map[string]any, nodeByID map[string]map[string]any) (float64, float64, bool) {
	if rawBindings, ok := row["assetBindings"].([]any); ok {
		for _, item := range rawBindings {
			b, ok := item.(map[string]any)
			if !ok {
				continue
			}
			role, _ := b["role"].(string)
			if role != "motion" && role != "keyframe" {
				continue
			}
			id, _ := b["nodeId"].(string)
			node := nodeByID[id]
			if node == nil {
				continue
			}
			meta, _ := node["metadata"].(map[string]any)
			if meta == nil {
				continue
			}
			sMs, okS := factNumberFloat64(meta["sourceStartMs"])
			eMs, okE := factNumberFloat64(meta["sourceEndMs"])
			if okS && okE && eMs > sMs {
				return sMs / 1000.0, eMs / 1000.0, true
			}
		}
	}
	if plot, _ := row["plotDescription"].(string); plot != "" {
		if m := storyboardOrigRangePattern.FindStringSubmatch(plot); len(m) == 5 {
			sm, _ := strconv.Atoi(m[1])
			ss, _ := strconv.ParseFloat(m[2], 64)
			em, _ := strconv.Atoi(m[3])
			es, _ := strconv.ParseFloat(m[4], 64)
			s := float64(sm)*60 + ss
			e := float64(em)*60 + es
			if e > s {
				return s, e, true
			}
		}
	}
	return 0, 0, false
}

func factNumberFloat64(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case json.Number:
		f, err := n.Float64()
		return f, err == nil
	default:
		return 0, false
	}
}
