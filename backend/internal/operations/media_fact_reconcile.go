package operations

import (
	"fmt"
	"regexp"
	"strings"
)

var (
	chunkCharIDRefRe = regexp.MustCompile(`(?i)\bchar_(\d+)\b`)
	locNoiseSuffixRe = regexp.MustCompile(`(?i)[（(][^（）()]*[)）]|外景拍摄地|拍摄现场|拍摄地|取景地|外景|片场|现场`)
)

// mergeChunkFactIRs reconciles entities, locations, audio facts, and shot timelines
// across <=15s chunks. It tracks per-chunk char_N -> canonical global char_M remaps
// and rewrites chunk-local char_N references inside every shot before merging so
// distinct characters never collide across chunk boundaries.
func mergeChunkFactIRs(chunks []mergedChunkInput, meta MediaFactMeta) MediaFactIR {
	out := MediaFactIR{
		Version:    mediaFactIRVersion,
		MediaMeta:  meta,
		Entities:   []MediaFactEntity{},
		Locations:  []MediaFactLocation{},
		AudioFacts: MediaFactAudio{SFX: []string{}},
		Shots:      []MediaFactShot{},
	}
	seenSFX := map[string]bool{}
	var speeches []string
	var overlayNotes []string
	shotIndex := 1

	for _, ch := range chunks {
		if ch.ir == nil {
			continue
		}
		ir := ch.ir
		out.StyleDNA.VisualStyle = pickRicherPhrase(out.StyleDNA.VisualStyle, ir.StyleDNA.VisualStyle)
		out.StyleDNA.ColorPalette = pickRicherPhrase(out.StyleDNA.ColorPalette, ir.StyleDNA.ColorPalette)
		out.StyleDNA.Lighting = pickRicherPhrase(out.StyleDNA.Lighting, ir.StyleDNA.Lighting)
		out.StyleDNA.CameraLanguage = pickRicherPhrase(out.StyleDNA.CameraLanguage, ir.StyleDNA.CameraLanguage)
		out.StyleDNA.PacingProfile = pickRicherPhrase(out.StyleDNA.PacingProfile, ir.StyleDNA.PacingProfile)

		// Track entities already belonging to this chunk so distinct characters in the same frame are not collapsed.
		usedEntityIdx := map[int]bool{}
		entityRemap := map[string]string{}
		for _, rawEntity := range ir.Entities {
			e := rawEntity
			origID := strings.ToLower(strings.TrimSpace(e.ID))
			e.Appearance = cleanFactField(e.Appearance)
			e.CostumeAndProps = cleanFactField(e.CostumeAndProps)
			if e.Appearance == "" && e.CostumeAndProps == "" {
				if origID != "" {
					// Mark filtered local ID explicitly so it never aliases to a different global char_N.
					entityRemap[origID] = ""
				}
				continue
			}
			e.Role = normalizeFactEntityRole(e.Role)
			e.ApparentGender = normalizeFactEntityGender(e.ApparentGender)
			var slotIdx int
			if matchIdx := findMatchingMergedEntity(out.Entities, e, usedEntityIdx); matchIdx >= 0 {
				mergeFactEntityInto(&out.Entities[matchIdx], e)
				usedEntityIdx[matchIdx] = true
				slotIdx = matchIdx
			} else {
				slotIdx = len(out.Entities)
				out.Entities = append(out.Entities, e)
				usedEntityIdx[slotIdx] = true
			}
			if origID != "" {
				entityRemap[origID] = fmt.Sprintf("char_%d", slotIdx+1)
			}
		}

		locRemap := map[string]string{}
		for _, rawLoc := range ir.Locations {
			loc := rawLoc
			origID := strings.ToLower(strings.TrimSpace(loc.ID))
			loc.Name = cleanFactField(loc.Name)
			loc.Details = cleanFactField(loc.Details)
			if loc.Name == "" && loc.Details == "" {
				continue
			}
			if matchIdx := findMatchingMergedLocation(out.Locations, loc); matchIdx >= 0 {
				out.Locations[matchIdx].Name = pickShorterCleanName(out.Locations[matchIdx].Name, loc.Name)
				out.Locations[matchIdx].Details = pickRicherPhrase(out.Locations[matchIdx].Details, loc.Details)
				if origID != "" {
					locRemap[origID] = out.Locations[matchIdx].ID
				}
				continue
			}
			loc.ID = fmt.Sprintf("loc_%d", len(out.Locations)+1)
			if origID != "" {
				locRemap[origID] = loc.ID
			}
			out.Locations = append(out.Locations, loc)
		}

		if ir.AudioFacts.AudioObservable {
			out.AudioFacts.AudioObservable = true
		}
		if ir.AudioFacts.HasSpeech {
			out.AudioFacts.HasSpeech = true
		}
		if out.AudioFacts.SpeechLanguage == "" || isNoneToken(out.AudioFacts.SpeechLanguage) {
			if !isNoneToken(ir.AudioFacts.SpeechLanguage) {
				out.AudioFacts.SpeechLanguage = strings.TrimSpace(ir.AudioFacts.SpeechLanguage)
			}
		}
		if out.AudioFacts.VoiceProfile == "" || isNoneToken(out.AudioFacts.VoiceProfile) {
			if !isNoneToken(ir.AudioFacts.VoiceProfile) {
				out.AudioFacts.VoiceProfile = strings.TrimSpace(ir.AudioFacts.VoiceProfile)
			}
		}
		if sp := strings.TrimSpace(ir.AudioFacts.VerbatimOrSummarySpeech); !isNoneToken(sp) {
			speeches = append(speeches, sp)
		}
		for _, sfx := range ir.AudioFacts.SFX {
			s := cleanFactSFXLabel(sfx)
			if isNoneToken(s) {
				continue
			}
			lk := strings.ToLower(s)
			if !seenSFX[lk] && len(out.AudioFacts.SFX) < maxMergedFactSFX {
				seenSFX[lk] = true
				out.AudioFacts.SFX = append(out.AudioFacts.SFX, s)
			}
		}
		if bgm := strings.TrimSpace(ir.AudioFacts.BGM); !isNoneToken(bgm) {
			out.AudioFacts.BGM = pickRicherPhrase(out.AudioFacts.BGM, bgm)
		}
		for _, sh := range ir.Shots {
			sh.Index = shotIndex
			shotIndex++
			sh.StartSec = round2(ch.offsetSec + sh.StartSec)
			sh.EndSec = round2(min(meta.AnalyzedSec, ch.offsetSec+sh.EndSec))
			if sh.EndSec <= sh.StartSec {
				sh.EndSec = round2(min(meta.AnalyzedSec, sh.StartSec+1.0))
			}
			if lid := strings.ToLower(strings.TrimSpace(sh.LocationID)); lid != "" {
				if mapped, ok := locRemap[lid]; ok {
					sh.LocationID = mapped
				} else {
					sh.LocationID = ""
				}
			}
			if len(entityRemap) > 0 {
				sh.Action = remapChunkCharIDs(sh.Action, entityRemap)
				sh.AudioCue = remapChunkCharIDs(sh.AudioCue, entityRemap)
				sh.VFX = remapChunkCharIDs(sh.VFX, entityRemap)
				sh.CameraMovement = remapChunkCharIDs(sh.CameraMovement, entityRemap)
				sh.CameraAngle = remapChunkCharIDs(sh.CameraAngle, entityRemap)
				sh.Blocking = remapChunkCharIDs(sh.Blocking, entityRemap)
				sh.StartPose = remapChunkCharIDs(sh.StartPose, entityRemap)
				sh.EndPose = remapChunkCharIDs(sh.EndPose, entityRemap)
				sh.Dialogue = remapChunkCharIDs(sh.Dialogue, entityRemap)
			}
			sh.VFX = cleanFactField(sh.VFX)
			sh.CameraAngle = cleanFactField(sh.CameraAngle)
			sh.Blocking = cleanFactField(sh.Blocking)
			sh.StartPose = cleanFactField(sh.StartPose)
			sh.EndPose = cleanFactField(sh.EndPose)
			sh.Dialogue = cleanFactField(sh.Dialogue)
			out.Shots = append(out.Shots, sh)
		}
		if ir.TextOverlays.HasHardSubtitles {
			out.TextOverlays.HasHardSubtitles = true
		}
		if ir.TextOverlays.HasWatermark {
			out.TextOverlays.HasWatermark = true
		}
		if note := strings.TrimSpace(ir.TextOverlays.Notes); !isNoneToken(note) {
			overlayNotes = append(overlayNotes, note)
		}
	}

	// Canonical sequential numbering so no duplicate char_*/loc_* IDs survive.
	for i := range out.Entities {
		out.Entities[i].ID = fmt.Sprintf("char_%d", i+1)
	}
	for i := range out.Locations {
		out.Locations[i].ID = fmt.Sprintf("loc_%d", i+1)
	}

	if len(speeches) > 0 {
		out.AudioFacts.VerbatimOrSummarySpeech = strings.Join(dedupeStrings(speeches), " / ")
	} else if out.AudioFacts.VerbatimOrSummarySpeech == "" {
		out.AudioFacts.VerbatimOrSummarySpeech = "none"
	}
	if out.AudioFacts.BGM == "" {
		out.AudioFacts.BGM = "none"
	}
	if len(overlayNotes) > 0 {
		out.TextOverlays.Notes = strings.Join(dedupeStrings(overlayNotes), "；")
	}
	if !meta.HasAudio {
		out.AudioFacts.AudioObservable = false
		out.AudioFacts.HasSpeech = false
	}
	return out
}

func remapChunkCharIDs(text string, entityRemap map[string]string) string {
	if strings.TrimSpace(text) == "" || len(entityRemap) == 0 {
		return text
	}
	return chunkCharIDRefRe.ReplaceAllStringFunc(text, func(tok string) string {
		if mapped, ok := entityRemap[strings.ToLower(tok)]; ok {
			if mapped == "" {
				return "未命名角色"
			}
			return mapped
		}
		return tok
	})
}

func cleanFactField(raw string) string {
	t := strings.TrimSpace(raw)
	if isNoneToken(t) || strings.EqualFold(t, "unclear") {
		return ""
	}
	return t
}

func normalizeFactEntityRole(role string) string {
	switch strings.ToLower(strings.TrimSpace(role)) {
	case "protagonist":
		return "protagonist"
	case "antagonist_group":
		return "antagonist_group"
	default:
		return "supporting"
	}
}

func normalizeFactEntityGender(gender string) string {
	g := strings.ToLower(strings.TrimSpace(gender))
	if isNoneToken(g) || g == "unclear" {
		return "unclear"
	}
	return g
}

func entityRolePriority(role string) int {
	switch role {
	case "protagonist":
		return 3
	case "antagonist_group":
		return 2
	default:
		return 1
	}
}

func factFeatureTokens(parts ...string) map[string]struct{} {
	joined := strings.ToLower(strings.Join(parts, " "))
	var cleaned strings.Builder
	for _, r := range joined {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || (r >= 0x4e00 && r <= 0x9fff) {
			cleaned.WriteRune(r)
		} else {
			cleaned.WriteByte(' ')
		}
	}
	tokens := map[string]struct{}{}
	for _, word := range strings.Fields(cleaned.String()) {
		runes := []rune(word)
		isCJK := false
		for _, r := range runes {
			if r >= 0x4e00 && r <= 0x9fff {
				isCJK = true
				break
			}
		}
		if !isCJK {
			if len(runes) >= 2 && word != "none" && word != "unclear" {
				tokens[word] = struct{}{}
			}
			continue
		}
		if len(runes) <= 2 {
			tokens[word] = struct{}{}
			continue
		}
		for i := 0; i+1 < len(runes); i++ {
			tokens[string(runes[i:i+2])] = struct{}{}
		}
	}
	return tokens
}

func tokenOverlapRatio(a, b map[string]struct{}) (int, float64) {
	if len(a) == 0 || len(b) == 0 {
		return 0, 0
	}
	shared := 0
	for k := range a {
		if _, ok := b[k]; ok {
			shared++
		}
	}
	minLen := len(a)
	if len(b) < minLen {
		minLen = len(b)
	}
	return shared, float64(shared) / float64(minLen)
}

func gendersCompatible(a, b string) bool {
	if a == "" || b == "" || a == "unclear" || b == "unclear" {
		return true
	}
	return a == b
}

func findMatchingMergedEntity(existing []MediaFactEntity, cand MediaFactEntity, used map[int]bool) int {
	// 1. Singular protagonist is role-owned: merge deterministically across chunks.
	if cand.Role == "protagonist" {
		for i, cur := range existing {
			if !used[i] && cur.Role == "protagonist" {
				return i
			}
		}
	}
	if cand.Role == "antagonist_group" {
		for i, cur := range existing {
			if !used[i] && cur.Role == "antagonist_group" {
				return i
			}
		}
	}
	// 2. Match supporting / non-human entities strictly by shared appearance/costume overlap & compatible gender.
	candToks := factFeatureTokens(cand.Appearance, cand.CostumeAndProps)
	bestIdx := -1
	bestScore := 0.0
	for i, cur := range existing {
		if used[i] || !gendersCompatible(cur.ApparentGender, cand.ApparentGender) {
			continue
		}
		curToks := factFeatureTokens(cur.Appearance, cur.CostumeAndProps)
		shared, ratio := tokenOverlapRatio(curToks, candToks)
		if shared >= 3 && ratio >= 0.45 {
			score := ratio + float64(entityRolePriority(cur.Role))*0.05
			if score > bestScore {
				bestScore = score
				bestIdx = i
			}
		}
	}
	return bestIdx
}

func mergeFactEntityInto(dst *MediaFactEntity, src MediaFactEntity) {
	if entityRolePriority(src.Role) > entityRolePriority(dst.Role) {
		dst.Role = src.Role
	}
	if (dst.ApparentGender == "" || dst.ApparentGender == "unclear") && src.ApparentGender != "" && src.ApparentGender != "unclear" {
		dst.ApparentGender = src.ApparentGender
	}
	dst.Appearance = pickRicherPhrase(dst.Appearance, src.Appearance)
	dst.CostumeAndProps = pickRicherPhrase(dst.CostumeAndProps, src.CostumeAndProps)
}

func normalizeLocationKey(name string) string {
	s := strings.ToLower(strings.TrimSpace(name))
	s = locNoiseSuffixRe.ReplaceAllString(s, "")
	return strings.TrimSpace(s)
}

func findMatchingMergedLocation(existing []MediaFactLocation, cand MediaFactLocation) int {
	candKey := normalizeLocationKey(cand.Name)
	candToks := factFeatureTokens(cand.Name, cand.Details)
	for i, cur := range existing {
		curKey := normalizeLocationKey(cur.Name)
		if candKey != "" && curKey != "" && candKey == curKey {
			return i
		}
		shared, ratio := tokenOverlapRatio(factFeatureTokens(cur.Name, cur.Details), candToks)
		if shared >= 2 && ratio >= 0.7 {
			return i
		}
	}
	return -1
}

func pickShorterCleanName(base, candidate string) string {
	b, c := strings.TrimSpace(base), strings.TrimSpace(candidate)
	if b == "" {
		return c
	}
	if c == "" {
		return b
	}
	if len([]rune(c)) < len([]rune(b)) {
		return c
	}
	return b
}
