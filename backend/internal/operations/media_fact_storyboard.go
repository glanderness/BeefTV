package operations

import (
	"encoding/json"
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
		Summary:         "把 media.analyze_facts 返回的 MediaFactIR 回填到现有分镜表（保留已有素材绑定与节点，自动写入景别/运镜/光影/音效/时间节拍与首帧/视频提示词）",
		Params: json.RawMessage(`{
			"type":"object",
			"additionalProperties":false,
			"properties":{
				"canvasId":{"type":"string"},
				"nodeId":{"type":"string","description":"目标分镜表 script 节点 ID"},
				"expectedRevision":{"type":"integer","minimum":1},
				"factIR":{"type":"object","description":"media.analyze_facts 返回的结构化视频事实 IR"},
				"targetModel":{"type":"string","description":"保留字段（当前按通用首帧/视频结构编译提示词）"},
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
		CanvasID           string      `json:"canvasId"`
		NodeID             string      `json:"nodeId"`
		ExpectedRevision   int64       `json:"expectedRevision"`
		FactIR             MediaFactIR `json:"factIR"`
		TargetModel        string      `json:"targetModel,omitempty"`
		ReplacementSubject string      `json:"replacementSubject,omitempty"`
		OverwritePrompts   bool        `json:"overwritePrompts,omitempty"`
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
	compiledRows, _ := compileStoryboardTable(humanized, compileFactsOptions{
		OutputMode:         FactOutputStoryboardTable,
		TargetModel:        args.TargetModel,
		IncludeNegative:    true,
		IncludeAudio:       true,
		SeparateLocks:      true,
		ReplacementSubject: args.ReplacementSubject,
	})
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
		shotIdx := matchFactShotIndexForRow(row, i, nodeByID, humanized.Shots)
		if shotIdx < 0 || shotIdx >= len(compiledRows) {
			continue
		}
		matchedCount++
		cr := compiledRows[shotIdx]
		sh := humanized.Shots[shotIdx]

		patch := canvas.StoryboardRowPatch{RowID: rowID}
		existingStr := func(key string) string { s, _ := row[key].(string); return strings.TrimSpace(s) }
		if v := cr.ShotSize; v != "" && (args.OverwritePrompts || existingStr("shotSize") == "") {
			patch.ShotSize = &v
		}
		if v := cr.CameraMovement; v != "" && (args.OverwritePrompts || existingStr("camera") == "") {
			patch.Camera = &v
		}
		if lighting != "" && (args.OverwritePrompts || existingStr("lightingAndAtmosphere") == "") {
			l := lighting
			patch.LightingAndAtmosphere = &l
		}
		if v := cr.AudioNote; v != "" && (args.OverwritePrompts || existingStr("audioEffects") == "") {
			patch.AudioEffects = &v
		}
		if cr.TimeRange != "" && (args.OverwritePrompts || existingStr("timeBeats") == "") {
			tr := cr.TimeRange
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
		if cr.ImagePrompt != "" && (args.OverwritePrompts || isEmptyOrPlaceholderShotText(existingImg)) {
			v := cr.ImagePrompt
			patch.ImageGenerationPrompt = &v
		}
		existingVid, _ := row["videoMotionPrompt"].(string)
		if cr.VideoPrompt != "" && (args.OverwritePrompts || isEmptyOrPlaceholderShotText(existingVid)) {
			v := cr.VideoPrompt
			patch.VideoMotionPrompt = &v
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

func matchFactShotIndexForRow(row map[string]any, rowIdx int, nodeByID map[string]map[string]any, shots []MediaFactShot) int {
	if len(shots) == 0 {
		return -1
	}
	startSec, endSec, hasRange := resolveStoryboardRowSourceRangeSec(row, nodeByID)
	if hasRange && endSec > startSec {
		bestIdx := -1
		bestOverlap := 0.0
		for i, sh := range shots {
			overlap := math.Min(endSec, sh.EndSec) - math.Max(startSec, sh.StartSec)
			if overlap > bestOverlap {
				bestOverlap = overlap
				bestIdx = i
			}
		}
		if bestIdx >= 0 {
			return bestIdx
		}
		return -1
	}
	if rowIdx >= 0 && rowIdx < len(shots) {
		return rowIdx
	}
	return -1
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
