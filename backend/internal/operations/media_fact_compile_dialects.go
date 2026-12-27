package operations

import (
	"fmt"
	"math"
	"strings"
)

func buildFactLocationMap(locations []MediaFactLocation) map[string]MediaFactLocation {
	locMap := make(map[string]MediaFactLocation, len(locations))
	for _, loc := range locations {
		if id := strings.ToLower(strings.TrimSpace(loc.ID)); id != "" {
			locMap[id] = loc
		}
	}
	return locMap
}

func resolveFactShotLocationSetting(ir MediaFactIR, sh MediaFactShot, locMap map[string]MediaFactLocation) string {
	if locID := strings.ToLower(strings.TrimSpace(sh.LocationID)); locID != "" {
		if loc, ok := locMap[locID]; ok {
			return strings.Join(compactNonEmpty(loc.Name, loc.Details), "：")
		}
	}
	if len(ir.Locations) > 0 {
		loc := ir.Locations[0]
		return strings.Join(compactNonEmpty(loc.Name, loc.Details), "：")
	}
	return ""
}

func replaceHeroSubject(text, subject string) (string, bool) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" || subject == "" {
		return trimmed, false
	}
	replaced := strings.ReplaceAll(trimmed, "主角", subject)
	return replaced, replaced != trimmed
}

func summarizeFactEntities(entities []MediaFactEntity) string {
	var items []string
	for _, ent := range entities {
		desc := strings.Join(compactNonEmpty(ent.Appearance, ent.CostumeAndProps), ", ")
		if desc != "" {
			items = append(items, entityRoleLabel(ent.Role)+": "+desc)
		}
	}
	return strings.Join(items, "; ")
}

// compileShotPrompts produces the per-row image prompt and video prompt for storyboard backfill.
func compileShotPrompts(ir MediaFactIR, sh MediaFactShot, locMap map[string]MediaFactLocation, opts compileFactsOptions) (string, string) {
	subject := strings.TrimSpace(opts.ReplacementSubject)
	setting := resolveFactShotLocationSetting(ir, sh, locMap)
	actionText, injected := replaceHeroSubject(sh.Action, subject)
	imgSubject := subject
	vidSubject := subject
	if injected {
		imgSubject = ""
		vidSubject = ""
	}
	var imgPrompt string
	if opts.PreserveComposition {
		imgPrompt = compileCompositionLockedFramePrompt(ir, sh, locMap, opts)
	} else {
		imgParts := compactNonEmpty(
			strings.TrimSpace(sh.ShotSize),
			imgSubject,
			actionText,
			prefixIf("场景：", setting),
			prefixIf("特效元素：", cleanNone(sh.VFX)),
			ir.StyleDNA.VisualStyle,
			ir.StyleDNA.ColorPalette,
			ir.StyleDNA.Lighting,
		)
		if opts.IncludeNegative {
			imgParts = append(imgParts, "静态定格构图，无文字，无字幕，无水印")
		}
		imgPrompt = strings.Join(imgParts, "；")
	}
	if resolveFactTargetFamily(opts.TargetModel) == "minimax-h3" {
		return imgPrompt, compileH3ShotVideoPrompt(ir, sh, locMap, opts)
	}
	vidParts := compactNonEmpty(
		strings.TrimSpace(sh.ShotSize),
		strings.TrimSpace(sh.CameraMovement),
		vidSubject,
		actionText,
		prefixIf("特效：", cleanNone(sh.VFX)),
	)
	if opts.IncludeAudio {
		vidParts = append(vidParts, prefixIf("音效：", cleanNone(sh.AudioCue)))
	}
	vidParts = append(vidParts, compactNonEmpty(ir.StyleDNA.VisualStyle, ir.StyleDNA.Lighting)...)
	if opts.IncludeNegative {
		vidParts = append(vidParts, "无文字，无字幕，无水印")
	}
	return imgPrompt, strings.Join(vidParts, "；")
}

// compileH3ShotVideoPrompt formats one single shot following the MiniMax H3 5-part native
// contract (Shot & Camera, Subject & Staging, Action Beats, Lighting & Texture, Audio).
func compileH3ShotVideoPrompt(ir MediaFactIR, sh MediaFactShot, locMap map[string]MediaFactLocation, opts compileFactsOptions) string {
	subject := strings.TrimSpace(opts.ReplacementSubject)
	action, _ := replaceHeroSubject(sh.Action, subject)
	blocking, _ := replaceHeroSubject(cleanNone(sh.Blocking), subject)
	startPose, _ := replaceHeroSubject(cleanNone(sh.StartPose), subject)
	endPose, _ := replaceHeroSubject(cleanNone(sh.EndPose), subject)

	camParts := compactNonEmpty(
		strings.TrimSpace(sh.ShotSize),
		cleanNone(sh.CameraAngle),
		strings.TrimSpace(sh.CameraMovement),
	)
	camLine := "Shot & Camera: "
	if len(camParts) > 0 {
		camLine += strings.Join(camParts, ", ") + "."
	} else {
		camLine += "Single continuous locked-off framing matching the start frame."
	}

	entityContext := subject
	if entityContext == "" {
		entityContext = summarizeFactEntities(ir.Entities)
	}
	setting := resolveFactShotLocationSetting(ir, sh, locMap)
	stageParts := compactNonEmpty(
		entityContext,
		prefixIf("Setting: ", setting),
		blocking,
	)
	stageLine := "Subject & Staging: "
	if len(stageParts) > 0 {
		stageLine += strings.Join(stageParts, "; ") + ". Preserve start-frame character identity, costume, props, and spatial axis."
	} else {
		stageLine += "Begin directly from the exact posture, framing, and spatial layout of the start frame."
	}

	beatParts := compactNonEmpty(
		prefixIf("From ", startPose),
		action,
		prefixIf("ending at ", endPose),
		prefixIf("VFX: ", cleanNone(sh.VFX)),
	)
	beatLine := "Action Beats: "
	if len(beatParts) > 0 {
		beatLine += strings.Join(beatParts, "; ") + "."
	} else {
		beatLine += "Execute one continuous physical motion beat cleanly within the shot."
	}

	lightParts := compactNonEmpty(
		strings.TrimSpace(ir.StyleDNA.VisualStyle),
		strings.TrimSpace(ir.StyleDNA.ColorPalette),
		strings.TrimSpace(ir.StyleDNA.Lighting),
	)
	lightLine := "Lighting & Texture: "
	if len(lightParts) > 0 {
		lightLine += strings.Join(lightParts, ", ") + ", 24fps cinematic film look."
	} else {
		lightLine += "Consistent motivated practical lighting, natural texture, 24fps cinematic film look."
	}

	lines := []string{camLine, stageLine, beatLine, lightLine}
	if opts.IncludeAudio {
		var audParts []string
		if dlg := cleanNone(sh.Dialogue); dlg != "" {
			audParts = append(audParts, fmt.Sprintf("Dialogue (keep verbatim): %q", dlg))
		}
		if cue := cleanNone(sh.AudioCue); cue != "" {
			audParts = append(audParts, "Foley & ambience: "+cue)
		}
		if bgm := cleanNone(ir.AudioFacts.BGM); bgm != "" {
			audParts = append(audParts, "Score: "+bgm)
		} else {
			audParts = append(audParts, "no background music, natural room tone only")
		}
		lines = append(lines, "Audio: "+strings.Join(audParts, "; ")+".")
	}
	if opts.IncludeNegative {
		lines = append(lines, "No subtitles, no captions, no on-screen text, no watermark, no extra limbs or duplicate props.")
	}
	return strings.Join(lines, "\n")
}

// compileH3VideoPromptParts emits one CompiledPromptPart per MediaFactShot (never
// merging distinct shots). If a single shot exceeds maxClipSec (e.g. a 20s take),
// it splits that shot into <=maxClipSec sequential sub-parts so prompts stay within
// the H3 clip duration limit.
func compileH3VideoPromptParts(ir MediaFactIR, maxClipSec int, opts compileFactsOptions) []CompiledPromptPart {
	if maxClipSec <= 0 {
		maxClipSec = 15
	}
	locMap := buildFactLocationMap(ir.Locations)
	if len(ir.Shots) == 0 {
		dur := effectiveIRDuration(ir)
		subCount := max(1, int(math.Ceil(math.Max(0.1, dur-0.35)/float64(maxClipSec))))
		parts := make([]CompiledPromptPart, 0, subCount)
		for p := 0; p < subCount; p++ {
			s0 := float64(p * maxClipSec)
			s1 := min(dur, float64((p+1)*maxClipSec))
			if s1 <= s0 {
				break
			}
			prompt := compileH3ShotVideoPrompt(ir, MediaFactShot{
				StartSec: s0,
				EndSec:   s1,
				Action:   "Maintain continuity with the reference frame",
			}, locMap, opts)
			parts = append(parts, CompiledPromptPart{
				PartIndex: p + 1,
				StartSec:  round2(s0),
				EndSec:    round2(s1),
				Prompt:    prompt,
			})
		}
		return parts
	}
	parts := make([]CompiledPromptPart, 0, len(ir.Shots))
	for i, sh := range ir.Shots {
		shotDur := sh.EndSec - sh.StartSec
		subCount := 1
		if shotDur > float64(maxClipSec)+0.35 {
			subCount = int(math.Ceil(shotDur / float64(maxClipSec)))
		}
		baseText := compileH3ShotVideoPrompt(ir, sh, locMap, opts)
		for p := 0; p < subCount; p++ {
			s0 := sh.StartSec + (shotDur * float64(p) / float64(subCount))
			s1 := sh.StartSec + (shotDur * float64(p+1) / float64(subCount))
			text := baseText
			if len(ir.Shots) > 1 || subCount > 1 {
				if subCount > 1 {
					text = fmt.Sprintf("[H3 Shot %d.%d: %.1f-%.1fs]\n%s", i+1, p+1, s0, s1, baseText)
				} else {
					text = fmt.Sprintf("[H3 Shot %d: %.1f-%.1fs]\n%s", i+1, s0, s1, baseText)
				}
			}
			parts = append(parts, CompiledPromptPart{
				PartIndex: len(parts) + 1,
				StartSec:  round2(s0),
				EndSec:    round2(s1),
				Prompt:    text,
			})
		}
	}
	return parts
}

// compileCompositionLockedFramePrompt generates a keyframe-redraw image prompt that
// strictly locks the source frame's camera angle, framing, horizon, blocking, and start pose.
// Original identity deletion is only emitted when an explicit replacementSubject is provided.
func compileCompositionLockedFramePrompt(ir MediaFactIR, sh MediaFactShot, locMap map[string]MediaFactLocation, opts compileFactsOptions) string {
	subject := strings.TrimSpace(opts.ReplacementSubject)
	setting := resolveFactShotLocationSetting(ir, sh, locMap)
	action, _ := replaceHeroSubject(sh.Action, subject)
	blocking, _ := replaceHeroSubject(cleanNone(sh.Blocking), subject)
	startPose, _ := replaceHeroSubject(cleanNone(sh.StartPose), subject)

	var subjectLine string
	if subject != "" {
		subjectLine = "将主体替换为：" + subject
	} else if summary := summarizeFactEntities(ir.Entities); summary != "" {
		subjectLine = "主体特征保持：" + summary
	}

	parts := compactNonEmpty(
		"严格复刻参考原片关键帧的机位角度、景别构图、地平线高度、透视关系与人物站位/动作起势（同机位重绘，不改镜头角度）",
		prefixIf("景别：", sh.ShotSize),
		prefixIf("机位仰俯角/焦段：", cleanNone(sh.CameraAngle)),
		prefixIf("左右站位与朝向：", blocking),
		prefixIf("起幅姿态：", startPose),
		subjectLine,
		prefixIf("画面瞬间：", action),
		prefixIf("目标场景世界观：", setting),
		prefixIf("特效元素：", cleanNone(sh.VFX)),
		prefixIf("质感与光影：", strings.Join(compactNonEmpty(ir.StyleDNA.VisualStyle, ir.StyleDNA.ColorPalette, ir.StyleDNA.Lighting), "，")),
	)
	if opts.IncludeNegative {
		if subject != "" {
			parts = append(parts, "彻底清除原片旧人物外貌、旧服饰与原背景穿帮元素；静态高清定格首帧，无文字、无字幕、无水印")
		} else {
			parts = append(parts, "静态高清定格首帧，无文字、无字幕、无水印")
		}
	}
	return strings.Join(parts, "；")
}
