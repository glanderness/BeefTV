package operations

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"unicode"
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
	repSpec := splitReplacementSubjectAndSetting(opts.ReplacementSubject, opts.ReplacementSetting)
	subject := strings.TrimSpace(repSpec.Hero)
	setting := resolveFactShotLocationSetting(ir, sh, locMap)
	if repSpec.WorldSwap && !repSpec.StyleOnly && strings.TrimSpace(repSpec.Setting) != "" {
		setting = cleanSettingDisplayPhrase(repSpec.Setting)
	}
	actionText, injected := applyShotReplacement(sh.Action, repSpec, ir.Locations)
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
		return imgPrompt, compileH3ShotVideoPrompt(ir, sh, locMap, opts, len(ir.Shots) > 1)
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

// compileH3ShotVideoPrompt formats one single shot following the official MiniMax-H3
// `base-en.txt` native contract (Part One alignment line for I2VA + integrated_multimodal_description
// + overall_soundscape + non_diegetic_music) with strict audio-hygiene guardrails.
func compileH3ShotVideoPrompt(ir MediaFactIR, sh MediaFactShot, locMap map[string]MediaFactLocation, opts compileFactsOptions, multiPart bool) string {
	repSpec := splitReplacementSubjectAndSetting(opts.ReplacementSubject, opts.ReplacementSetting)
	subject := strings.TrimSpace(repSpec.Hero)
	action, _ := applyShotReplacement(sh.Action, repSpec, ir.Locations)
	blocking, _ := applyShotReplacement(cleanNone(sh.Blocking), repSpec, ir.Locations)
	startPose, _ := applyShotReplacement(cleanNone(sh.StartPose), repSpec, ir.Locations)
	endPose, _ := applyShotReplacement(cleanNone(sh.EndPose), repSpec, ir.Locations)

	mode := normalizeFactOutputMode(opts.OutputMode)
	isI2VA := opts.PreserveComposition || mode == FactOutputFrameAndVideo || mode == FactOutputStoryboardTable

	styleParts := compactNonEmpty(
		strings.TrimSpace(ir.StyleDNA.VisualStyle),
		strings.TrimSpace(ir.StyleDNA.ColorPalette),
		strings.TrimSpace(ir.StyleDNA.Lighting),
	)
	camParts := compactNonEmpty(
		strings.TrimSpace(sh.ShotSize),
		cleanNone(sh.CameraAngle),
		strings.TrimSpace(sh.CameraMovement),
	)
	entityContext := subject
	if entityContext == "" {
		entityContext = summarizeFactEntities(ir.Entities)
	}
	setting := resolveFactShotLocationSetting(ir, sh, locMap)
	if repSpec.WorldSwap && !repSpec.StyleOnly && strings.TrimSpace(repSpec.Setting) != "" {
		setting = cleanSettingDisplayPhrase(repSpec.Setting)
	}

	var descParts []string
	if len(styleParts) > 0 {
		descParts = append(descParts, strings.Join(styleParts, ", ")+", 24fps cinematic look.")
	} else {
		descParts = append(descParts, "Cinematic live-action look, consistent motivated lighting, 24fps.")
	}
	if len(camParts) > 0 {
		descParts = append(descParts, "Camera: "+strings.Join(camParts, ", ")+".")
	} else {
		descParts = append(descParts, "Camera: Static Shot matching the opening framing.")
	}
	if stageParts := compactNonEmpty(entityContext, prefixIf("Fixed landmarks & setting: ", setting), blocking); len(stageParts) > 0 {
		descParts = append(descParts, strings.Join(stageParts, "; ")+".")
	}
	if isI2VA {
		descParts = append(descParts, "Continuity handoff: begin directly from <Picture 1> and preserve start-frame character identity, costume, props, fixed landmarks, and lighting baseline without flipping day/night or setting.")
	}
	if beatParts := compactNonEmpty(
		prefixIf("From ", startPose),
		action,
		prefixIf("ending at ", endPose),
		prefixIf("VFX: ", cleanNone(sh.VFX)),
	); len(beatParts) > 0 {
		descParts = append(descParts, strings.Join(beatParts, "; ")+".")
	} else {
		descParts = append(descParts, "Execute one continuous physical motion beat cleanly within the shot.")
	}

	dlg := cleanNone(sh.Dialogue)
	if opts.IncludeAudio {
		if dlg != "" {
			speakerIDs := map[string]string{}
			descParts = append(descParts, formatH3DialogueLine(dlg, ir.AudioFacts.SpeechLanguage, "Speaker", speakerIDs))
		} else {
			descParts = append(descParts, "Lips remain closed; no words are spoken.")
		}
	}
	if opts.IncludeNegative {
		descParts = append(descParts, "No subtitles, no captions, no on-screen text, no watermark, no extra limbs or duplicate props.")
	}

	foley := compactNonEmpty(cleanNone(sh.AudioCue))
	soundLine, musicLine := buildH3AudioSections(foley, dlg != "", ir.AudioFacts.BGM, opts.IncludeAudio, multiPart)

	var b strings.Builder
	if isI2VA {
		b.WriteString("For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.\n\n")
	}
	b.WriteString("integrated_multimodal_description: [Shot 1] ")
	b.WriteString(strings.Join(descParts, " "))
	b.WriteString("\n\noverall_soundscape: ")
	b.WriteString(soundLine)
	b.WriteString("\n\nnon_diegetic_music: ")
	b.WriteString(musicLine)
	return b.String()
}

// compileH3VideoPromptParts selects between official MiniMax-H3 Ref2VA 6-section chunked
// reference-video cloning (<=14.8s windows when outputMode=video_prompt, preserveComposition=false,
// and an explicit replacementSubject is provided) and per-shot base-en.txt prompts (I2VA/T2VA).
func compileH3VideoPromptParts(ir MediaFactIR, maxClipSec int, opts compileFactsOptions) []CompiledPromptPart {
	if maxClipSec <= 0 {
		maxClipSec = 15
	}
	if !opts.PreserveComposition && normalizeFactOutputMode(opts.OutputMode) == FactOutputVideoPrompt &&
		(strings.TrimSpace(opts.ReplacementSubject) != "" || strings.TrimSpace(opts.ReplacementSetting) != "") {
		return compileH3Ref2VAPromptParts(ir, maxClipSec, opts)
	}
	locMap := buildFactLocationMap(ir.Locations)
	if len(ir.Shots) == 0 {
		dur := effectiveIRDuration(ir)
		subCount := max(1, int(math.Ceil(math.Max(0.1, dur-0.35)/float64(maxClipSec))))
		multiPart := subCount > 1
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
			}, locMap, opts, multiPart)
			parts = append(parts, CompiledPromptPart{
				PartIndex: p + 1,
				StartSec:  round2(s0),
				EndSec:    round2(s1),
				Prompt:    prompt,
			})
		}
		return parts
	}
	multiPart := len(ir.Shots) > 1
	parts := make([]CompiledPromptPart, 0, len(ir.Shots))
	for _, sh := range ir.Shots {
		shotDur := sh.EndSec - sh.StartSec
		subCount := 1
		if shotDur > float64(maxClipSec)+0.35 {
			subCount = int(math.Ceil(shotDur / float64(maxClipSec)))
		}
		shotMultiPart := multiPart || subCount > 1
		baseText := compileH3ShotVideoPrompt(ir, sh, locMap, opts, shotMultiPart)
		for p := 0; p < subCount; p++ {
			s0 := sh.StartSec + (shotDur * float64(p) / float64(subCount))
			s1 := sh.StartSec + (shotDur * float64(p+1) / float64(subCount))
			parts = append(parts, CompiledPromptPart{
				PartIndex: len(parts) + 1,
				StartSec:  round2(s0),
				EndSec:    round2(s1),
				Prompt:    baseText,
			})
		}
	}
	return parts
}

const h3Ref2VAMaxWindowSec = 14.8

type h3WindowShot struct {
	shot      MediaFactShot
	continued bool
	ownsAudio bool
}

// planH3Ref2VAWindows divides totalDur (clamped to maxFactIRTotalMs/1000) into evenly balanced
// windows strictly <= min(maxClipSec, 14.8s), preventing upstream rejection and tiny orphan tails.
func planH3Ref2VAWindows(totalDur float64, maxClipSec int) [][2]float64 {
	windowCap := h3Ref2VAMaxWindowSec
	if maxClipSec > 0 && float64(maxClipSec) < windowCap {
		windowCap = float64(maxClipSec)
	}
	maxTotal := float64(maxFactIRTotalMs) / 1000.0
	effectiveDur := totalDur
	if effectiveDur <= 0 {
		effectiveDur = 5.0
	}
	if effectiveDur > maxTotal {
		effectiveDur = maxTotal
	}
	partCount := max(1, int(math.Ceil(effectiveDur/windowCap)))
	segDur := effectiveDur / float64(partCount)
	windows := make([][2]float64, 0, partCount)
	for p := 0; p < partCount; p++ {
		s0 := segDur * float64(p)
		s1 := segDur * float64(p+1)
		if p == partCount-1 {
			s1 = effectiveDur
		}
		if s1 <= s0 {
			continue
		}
		windows = append(windows, [2]float64{s0, s1})
	}
	return windows
}

func selectShotsForH3Ref2VAWindow(shots []MediaFactShot, winStart, winEnd float64, isLast bool, totalDur float64) []h3WindowShot {
	var out []h3WindowShot
	for _, sh := range shots {
		overlap := min(sh.EndSec, winEnd) - max(sh.StartSec, winStart)
		if overlap <= 0.05 {
			continue
		}
		mid := max(0.0, min(totalDur, (sh.StartSec+sh.EndSec)/2.0))
		ownsAudio := (mid >= winStart && mid < winEnd) || (isLast && mid >= winStart) || (winStart == 0 && mid < 0)
		out = append(out, h3WindowShot{
			shot:      sh,
			continued: sh.StartSec < winStart-0.05,
			ownsAudio: ownsAudio,
		})
	}
	return out
}

func resolveH3WindowLocation(ir MediaFactIR, winShots []h3WindowShot, locMap map[string]MediaFactLocation) (single string, mixed bool) {
	seen := map[string]string{}
	for _, ws := range winShots {
		locID := strings.ToLower(strings.TrimSpace(ws.shot.LocationID))
		if locID == "" {
			continue
		}
		if loc, ok := locMap[locID]; ok {
			desc := strings.Join(compactNonEmpty(loc.Name, loc.Details), ": ")
			if desc != "" {
				seen[locID] = desc
			}
		}
	}
	if len(seen) == 1 {
		for _, desc := range seen {
			return desc, false
		}
	}
	if len(seen) > 1 {
		return "", true
	}
	if len(ir.Locations) == 1 && len(winShots) == 0 {
		return strings.Join(compactNonEmpty(ir.Locations[0].Name, ir.Locations[0].Details), ": "), false
	}
	return "", false
}

type h3BoundaryCandidate struct {
	timeSec       float64
	isActBoundary bool
}

// planH3Ref2VAWindowsForIR partitions multi-act (>30s) videos strictly at act/location
// transitions first so no Ref2VA window straddles a scene change, then subdivides each
// act interval into balanced <=14.8s windows aligned to shot cuts where possible.
func planH3Ref2VAWindowsForIR(ir MediaFactIR, totalDur float64, maxClipSec int) [][2]float64 {
	windowCap := h3Ref2VAMaxWindowSec
	if maxClipSec > 0 && float64(maxClipSec) < windowCap {
		windowCap = float64(maxClipSec)
	}
	maxTotal := float64(maxFactIRTotalMs) / 1000.0
	effectiveDur := totalDur
	if effectiveDur <= 0 {
		effectiveDur = 5.0
	}
	if effectiveDur > maxTotal {
		effectiveDur = maxTotal
	}
	if len(ir.Shots) <= 1 || effectiveDur <= windowCap+1e-6 {
		return planH3Ref2VAWindows(effectiveDur, maxClipSec)
	}

	shots := make([]MediaFactShot, len(ir.Shots))
	copy(shots, ir.Shots)
	sort.SliceStable(shots, func(i, j int) bool {
		if shots[i].StartSec != shots[j].StartSec {
			return shots[i].StartSec < shots[j].StartSec
		}
		return shots[i].EndSec < shots[j].EndSec
	})

	candMap := make(map[int64]h3BoundaryCandidate, len(shots))
	for i := 0; i < len(shots); i++ {
		t := shots[i].EndSec
		if t <= 0.05 || t >= effectiveDur-0.05 {
			continue
		}
		isAct := false
		if i+1 < len(shots) && math.Abs(shots[i+1].StartSec-t) <= 0.2 {
			locA := strings.ToLower(strings.TrimSpace(shots[i].LocationID))
			locB := strings.ToLower(strings.TrimSpace(shots[i+1].LocationID))
			if locA != "" && locB != "" && locA != locB {
				isAct = true
			}
		}
		key := int64(math.Round(t * 1000))
		prev, exists := candMap[key]
		if !exists || (isAct && !prev.isActBoundary) {
			candMap[key] = h3BoundaryCandidate{timeSec: t, isActBoundary: isAct}
		}
	}
	candidates := make([]h3BoundaryCandidate, 0, len(candMap))
	for _, c := range candMap {
		candidates = append(candidates, c)
	}
	sort.Slice(candidates, func(i, j int) bool {
		return candidates[i].timeSec < candidates[j].timeSec
	})
	if len(candidates) == 0 {
		return planH3Ref2VAWindows(effectiveDur, maxClipSec)
	}

	// Step 1: On >30s videos, extract stable act/location transitions (ignoring brief <5s
	// cutaways like A->B->A and falling back to balanced windows if ping-pong cross-cutting
	// would inflate segment count beyond balancedCount+3).
	balancedCount := int(math.Ceil((effectiveDur - 1e-6) / windowCap))
	actBounds := stableActBoundaries(shots, effectiveDur, windowCap, balancedCount)

	// Step 2: Subdivide each act interval into balanced <=windowCap windows aligned to shot cuts.
	var windows [][2]float64
	for i := 0; i < len(actBounds)-1; i++ {
		actStart, actEnd := actBounds[i], actBounds[i+1]
		var cuts []float64
		for _, c := range candidates {
			if c.timeSec > actStart+0.05 && c.timeSec < actEnd-0.05 {
				cuts = append(cuts, c.timeSec)
			}
		}
		windows = append(windows, planH3WindowsInInterval(actStart, actEnd, windowCap, cuts)...)
	}
	return windows
}

func stableActBoundaries(shots []MediaFactShot, effectiveDur, windowCap float64, balancedCount int) []float64 {
	bounds := []float64{0.0}
	if effectiveDur <= 30.0 {
		return append(bounds, effectiveDur)
	}
	type locRun struct {
		locID    string
		startSec float64
		endSec   float64
	}
	var runs []locRun
	for _, sh := range shots {
		loc := strings.ToLower(strings.TrimSpace(sh.LocationID))
		if loc == "" {
			continue
		}
		s0 := max(0.0, sh.StartSec)
		s1 := min(effectiveDur, sh.EndSec)
		if s1 <= s0 {
			continue
		}
		if len(runs) > 0 && runs[len(runs)-1].locID == loc && math.Abs(s0-runs[len(runs)-1].endSec) <= 0.2 {
			runs[len(runs)-1].endSec = max(runs[len(runs)-1].endSec, s1)
			continue
		}
		runs = append(runs, locRun{locID: loc, startSec: s0, endSec: s1})
	}
	lastActStart := 0.0
	for i := 0; i+1 < len(runs); i++ {
		if runs[i].locID == runs[i+1].locID {
			continue
		}
		t := runs[i].endSec
		if math.Abs(runs[i+1].startSec-t) > 0.2 {
			continue
		}
		prevDur := runs[i].endSec - runs[i].startSec
		nextDur := runs[i+1].endSec - runs[i+1].startSec
		// Ignore brief single-shot cutaways (A->B->A) and tiny boundary slivers.
		if prevDur < 5.0-1e-6 || (i+1 < len(runs)-1 && nextDur < 5.0-1e-6) || nextDur < 2.0-1e-6 {
			continue
		}
		if t-lastActStart >= 5.0-1e-6 && effectiveDur-t >= 2.0-1e-6 {
			bounds = append(bounds, t)
			lastActStart = t
		}
	}
	bounds = append(bounds, effectiveDur)
	if len(bounds) <= 2 {
		return bounds
	}
	// Guard against high-frequency cross-cutting (e.g., 6s alternating A/B scenes).
	totalParts := 0
	for i := 0; i < len(bounds)-1; i++ {
		totalParts += max(1, int(math.Ceil((bounds[i+1]-bounds[i]-1e-6)/windowCap)))
	}
	if totalParts > balancedCount+3 {
		return []float64{0.0, effectiveDur}
	}
	return bounds
}

func planH3WindowsInInterval(actStart, actEnd, windowCap float64, shotCuts []float64) [][2]float64 {
	if actEnd-actStart <= windowCap+1e-6 {
		return [][2]float64{{actStart, actEnd}}
	}
	var windows [][2]float64
	start := actStart
	for actEnd-start > windowCap+1e-6 {
		remaining := actEnd - start
		remParts := int(math.Ceil((remaining - 1e-6) / windowCap))
		idealEnd := start + remaining/float64(remParts)
		chosen := 0.0
		bestDist := 2.5 + 1e-6
		for _, cut := range shotCuts {
			if cut < start+4.0-1e-6 || cut > start+windowCap+1e-6 {
				continue
			}
			tail := actEnd - cut
			if tail < 2.0-1e-6 {
				continue
			}
			if int(math.Ceil((tail-1e-6)/windowCap)) > remParts-1 {
				continue
			}
			dist := math.Abs(cut - idealEnd)
			if dist < bestDist {
				bestDist = dist
				chosen = cut
			}
		}
		if chosen == 0.0 {
			chosen = idealEnd
		}
		windows = append(windows, [2]float64{start, chosen})
		start = chosen
	}
	if actEnd-start > 1e-6 {
		windows = append(windows, [2]float64{start, actEnd})
	}
	return windows
}

// compileH3Ref2VAPromptParts emits official MiniMax-H3 `ref-en.txt` 6-section prompts
// chunked into strictly <=14.8s windows to safely match H3 reference-video duration limits.
func compileH3Ref2VAPromptParts(ir MediaFactIR, maxClipSec int, opts compileFactsOptions) []CompiledPromptPart {
	repSpec := splitReplacementSubjectAndSetting(opts.ReplacementSubject, opts.ReplacementSetting)
	subject := strings.TrimSpace(repSpec.Combined)
	if subject == "" {
		subject = strings.TrimSpace(opts.ReplacementSubject)
	}
	totalDur := min(effectiveIRDuration(ir), float64(maxFactIRTotalMs)/1000.0)
	windows := planH3Ref2VAWindowsForIR(ir, totalDur, maxClipSec)
	multiPart := len(windows) > 1
	locMap := buildFactLocationMap(ir.Locations)
	defaultSpeaker := "The speaking character"
	if len(ir.Entities) <= 1 {
		defaultSpeaker = "<Subject 1>"
	}

	styleLine := strings.Join(compactNonEmpty(
		strings.TrimSpace(ir.StyleDNA.VisualStyle),
		strings.TrimSpace(ir.StyleDNA.ColorPalette),
		strings.TrimSpace(ir.StyleDNA.Lighting),
	), ", ")
	if styleLine == "" {
		styleLine = "Cinematic live-action look, consistent motivated lighting, 24fps"
	}

	parts := make([]CompiledPromptPart, 0, len(windows))
	for p, w := range windows {
		winStart, winEnd := w[0], w[1]
		isLast := p == len(windows)-1
		winShots := selectShotsForH3Ref2VAWindow(ir.Shots, winStart, winEnd, isLast, totalDur)
		windowLoc, mixedLoc := resolveH3WindowLocation(ir, winShots, locMap)

		// Do not fabricate <Picture 2> from ir.Locations — reference image order is caller-defined
		// (e.g., protagonist + opponent + prop + scene card).
		subDefs := []string{
			fmt.Sprintf("<Subject 1> is %s in <Picture 1>, maintaining locked identity, costume, and props.", subject),
			"<Video 1> is the source reference video providing camera motion, framing, cut rhythm, and blocking.",
		}
		retLines := []string{
			"<Subject 1>: fully_preserved (identity, costume, and props locked from <Picture 1>).",
			"<Video 1>: partially_preserved (camera motion, shot cuts, and blocking preserved; original protagonist identity purged).",
		}

		var detailLines []string
		opening := styleLine + "."
		if windowLoc != "" {
			opening += " Keep all shots in this segment within this setting and lighting baseline: " + windowLoc + "."
		}
		detailLines = append(detailLines, opening)

		hasWindowDlg := false
		var foleyItems []string
		speakerIDs := map[string]string{}
		if len(winShots) == 0 {
			line := "[Shot 1] Follow the camera pacing, blocking, and action beats of <Video 1> with <Subject 1> replacing the original protagonist."
			if opts.IncludeAudio {
				line += " Lips remain closed; no words are spoken."
			}
			detailLines = append(detailLines, line)
		} else {
			for i, ws := range winShots {
				sh := ws.shot
				relStart := max(0.0, sh.StartSec-winStart)
				action, _ := replaceHeroSubject(sh.Action, "<Subject 1>")
				blocking, _ := replaceHeroSubject(cleanNone(sh.Blocking), "<Subject 1>")
				camBits := compactNonEmpty(strings.TrimSpace(sh.ShotSize), cleanNone(sh.CameraAngle), strings.TrimSpace(sh.CameraMovement))
				var seg []string
				if len(camBits) > 0 {
					seg = append(seg, strings.Join(camBits, ", ")+".")
				}
				locNote := ""
				if mixedLoc {
					locNote = prefixIf("Setting: ", resolveFactShotLocationSetting(ir, sh, locMap))
				}
				stagePrefix := ""
				if ws.continued {
					stagePrefix = "Continue mid-action from the preceding segment"
				}
				if stage := strings.Join(compactNonEmpty(stagePrefix, locNote, blocking, action, prefixIf("VFX: ", cleanNone(sh.VFX))), "; "); stage != "" {
					seg = append(seg, stage+".")
				}
				if opts.IncludeAudio && ws.ownsAudio {
					if dlg := cleanNone(sh.Dialogue); dlg != "" {
						hasWindowDlg = true
						seg = append(seg, formatH3DialogueLine(dlg, ir.AudioFacts.SpeechLanguage, defaultSpeaker, speakerIDs))
					} else {
						seg = append(seg, "Lips remain closed; no words are spoken.")
					}
					if cue := cleanNone(sh.AudioCue); cue != "" {
						foleyItems = append(foleyItems, cue)
					}
				}
				if i == 0 {
					detailLines = append(detailLines, "[Shot 1] "+strings.Join(seg, " "))
				} else {
					detailLines = append(detailLines, fmt.Sprintf("[Shot %d] At %s, the camera cuts to %s", i+1, formatH3Timestamp(relStart), strings.Join(seg, " ")))
				}
			}
		}
		if opts.IncludeNegative {
			detailLines = append(detailLines, "No subtitles, no captions, no on-screen text, no watermark, no original protagonist residue.")
		}

		soundLine, musicLine := buildH3AudioSections(foleyItems, hasWindowDlg, ir.AudioFacts.BGM, opts.IncludeAudio, multiPart)

		var b strings.Builder
		b.WriteString("subject_definitions:\n" + strings.Join(subDefs, "\n"))
		b.WriteString("\n\nsummary:\n[video editing + reference generation] Replace the original protagonist in <Video 1> with <Subject 1> from <Picture 1> while preserving camera angles, cut rhythm, blocking, and action trajectory.")
		b.WriteString("\n\nretention_analysis:\n" + strings.Join(retLines, "\n"))
		b.WriteString("\n\ndetailed_description:\n" + strings.Join(detailLines, " "))
		b.WriteString("\n\noverall_soundscape:\n" + soundLine)
		b.WriteString("\n\nnon_diegetic_music:\n" + musicLine)

		parts = append(parts, CompiledPromptPart{
			PartIndex: p + 1,
			StartSec:  round2(winStart),
			EndSec:    round2(winEnd),
			Prompt:    b.String(),
		})
	}
	return parts
}

func normalizeH3NonDiegeticMusic(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || isNoneToken(trimmed) {
		return "N/A"
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "n/a") || strings.HasPrefix(lower, "none") {
		return "N/A"
	}
	for _, neg := range []string{
		"no background music", "no music", "no bgm", "without music", "without bgm",
		"no score", "no soundtrack", "无背景音乐", "无配乐", "无音乐", "不要配乐", "不要音乐", "不要背景音乐",
	} {
		if strings.Contains(lower, neg) {
			return "N/A"
		}
	}
	return trimmed
}

func buildH3AudioSections(foleyItems []string, hasDialogue bool, bgm string, includeAudio bool, multiPart bool) (soundLine, musicLine string) {
	if !includeAudio {
		return "Silent (generateAudio disabled; audio handled externally).", "N/A"
	}
	soundLine = "Subtle grounded environmental ambience and physical foley matching the visible action."
	if clean := dedupeStrings(foleyItems); len(clean) > 0 {
		soundLine = "Foley and ambience: " + strings.Join(clean, "; ") + "."
	}
	if !hasDialogue {
		soundLine += " No human voices, no speech, no whispering, no dialogue."
	}
	if multiPart {
		return soundLine, "N/A"
	}
	return soundLine, normalizeH3NonDiegeticMusic(bgm)
}

func splitH3DialogueSpeaker(raw string) (speaker, line string, ok bool) {
	trimmed := strings.TrimSpace(raw)
	idx := strings.IndexAny(trimmed, ":：")
	if idx <= 0 {
		return "", trimmed, false
	}
	sepSize := 1
	if strings.HasPrefix(trimmed[idx:], "：") {
		sepSize = len("：")
	}
	sp := strings.TrimSpace(trimmed[:idx])
	body := strings.TrimSpace(trimmed[idx+sepSize:])
	if sp == "" || body == "" || len([]rune(sp)) > 24 || strings.ContainsAny(sp, "。！？.!?,，;；\n") {
		return "", trimmed, false
	}
	return sp, body, true
}

func formatH3DialogueLine(rawDlg, speechHint, defaultSpeaker string, speakerIDs map[string]string) string {
	speaker, line := defaultSpeaker, strings.TrimSpace(rawDlg)
	if sp, text, ok := splitH3DialogueSpeaker(rawDlg); ok {
		speaker = sp
		line = text
	}
	if speaker == "" {
		speaker = "Speaker"
	}
	key := strings.ToLower(strings.TrimSpace(speaker))
	sid, exists := speakerIDs[key]
	if !exists {
		sid = fmt.Sprintf("S%d", len(speakerIDs)+1)
		speakerIDs[key] = sid
	}
	langTag := detectH3DialogueLanguage(line, speechHint)
	return fmt.Sprintf("%s (%s) says: <d>[%s] %s</d>", speaker, sid, langTag, line)
}

func detectH3DialogueLanguage(text, hint string) string {
	hasKana := false
	hasHangul := false
	hasHan := false
	hasLatin := false
	for _, r := range text {
		switch {
		case unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r):
			hasKana = true
		case unicode.Is(unicode.Hangul, r):
			hasHangul = true
		case unicode.Is(unicode.Han, r):
			hasHan = true
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z'):
			hasLatin = true
		}
	}
	h := strings.ToLower(strings.TrimSpace(hint))
	if hasKana {
		return "Japanese"
	}
	if hasHangul {
		return "Korean"
	}
	if hasHan {
		return "Chinese"
	}
	if hasLatin {
		switch {
		case strings.HasPrefix(h, "fr"), strings.Contains(h, "french"), strings.Contains(h, "法语"):
			return "French"
		case strings.HasPrefix(h, "es"), strings.Contains(h, "spanish"), strings.Contains(h, "西语"), strings.Contains(h, "西班牙语"):
			return "Spanish"
		case strings.HasPrefix(h, "de"), strings.Contains(h, "german"), strings.Contains(h, "德语"):
			return "German"
		}
		return "English"
	}
	switch {
	case strings.HasPrefix(h, "ja"), strings.Contains(h, "japanese"), strings.Contains(h, "日文"), strings.Contains(h, "日语"):
		return "Japanese"
	case strings.HasPrefix(h, "ko"), strings.Contains(h, "korean"), strings.Contains(h, "韩文"), strings.Contains(h, "韩语"):
		return "Korean"
	case strings.HasPrefix(h, "zh"), strings.Contains(h, "chinese"), strings.Contains(h, "mandarin"), strings.Contains(h, "中文"), strings.Contains(h, "普通话"), strings.Contains(h, "粤语"), strings.Contains(h, "汉语"):
		return "Chinese"
	case strings.HasPrefix(h, "en"), strings.Contains(h, "english"), strings.Contains(h, "英文"), strings.Contains(h, "英语"):
		return "English"
	case strings.HasPrefix(h, "fr"), strings.Contains(h, "french"), strings.Contains(h, "法语"):
		return "French"
	case strings.HasPrefix(h, "es"), strings.Contains(h, "spanish"), strings.Contains(h, "西语"), strings.Contains(h, "西班牙语"):
		return "Spanish"
	}
	return "Original"
}

func formatH3Timestamp(sec float64) string {
	if sec < 0 {
		sec = 0
	}
	totalMs := int(math.Round(sec * 1000))
	mins := totalMs / 60000
	remMs := totalMs % 60000
	s := remMs / 1000
	ms := remMs % 1000
	return fmt.Sprintf("%02d:%02d.%03d", mins, s, ms)
}

// compileCompositionLockedFramePrompt generates a Master Anchor-Chained keyframe-redraw image prompt
// where reference image 1 locks source camera angle/framing/horizon/start pose and optional additional
// anchors lock identity, landmarks, and lighting baseline.
func compileCompositionLockedFramePrompt(ir MediaFactIR, sh MediaFactShot, locMap map[string]MediaFactLocation, opts compileFactsOptions) string {
	repSpec := splitReplacementSubjectAndSetting(opts.ReplacementSubject, opts.ReplacementSetting)
	subject := strings.TrimSpace(repSpec.Combined)
	setting := resolveFactShotLocationSetting(ir, sh, locMap)
	if repSpec.WorldSwap && !repSpec.StyleOnly && strings.TrimSpace(repSpec.Setting) != "" {
		setting = cleanSettingDisplayPhrase(repSpec.Setting)
	}
	action, _ := applyShotReplacement(sh.Action, repSpec, ir.Locations)
	blocking, _ := applyShotReplacement(cleanNone(sh.Blocking), repSpec, ir.Locations)
	startPose, _ := applyShotReplacement(cleanNone(sh.StartPose), repSpec, ir.Locations)

	var subjectLine string
	if subject != "" {
		subjectLine = "将主体替换为：" + subject
	} else if summary := summarizeFactEntities(ir.Entities); summary != "" {
		subjectLine = "主体特征保持：" + summary
	}

	parts := compactNonEmpty(
		"图1严格复刻参考原片关键帧的机位角度、景别构图、地平线高度、透视关系与人物站位/起幅姿态（同机位重绘，不改镜头角度）",
		"若接入更多参考图（如母图首帧、角色卡或纯空景场景卡），统一锁定主体外貌服饰、场景固定地标与光影基线，严禁中途切换昼夜、室内外或道具材质",
		prefixIf("景别：", sh.ShotSize),
		prefixIf("机位仰俯角/焦段：", cleanNone(sh.CameraAngle)),
		prefixIf("左右站位与朝向：", blocking),
		prefixIf("起幅姿态：", startPose),
		subjectLine,
		prefixIf("画面瞬间：", action),
		prefixIf("目标场景固定地标：", setting),
		prefixIf("特效元素：", cleanNone(sh.VFX)),
		prefixIf("统一光影基线与质感：", strings.Join(compactNonEmpty(ir.StyleDNA.VisualStyle, ir.StyleDNA.ColorPalette, ir.StyleDNA.Lighting), "，")),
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
