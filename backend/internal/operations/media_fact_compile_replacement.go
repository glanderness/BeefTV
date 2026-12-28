package operations

import (
	"regexp"
	"strings"
)

var (
	replacementPrefixStripRe  = regexp.MustCompile(`^(?:请?(?:把|将)?(?:原(?:视频|片)?(?:中的?|里的?)?)?(?:主角|人物|角色|主体)(?:[与和及、,，\s]*(?:背景|场景|环境|世界观|画风))?(?:整体)?(?:替换|换|改|重塑)(?:成|为)[：:\s]*)`)
	replacementTrailingRoleRe = regexp.MustCompile(`(?:场景|背景|环境|世界观)$`)
	replacementSettingHintRe  = regexp.MustCompile(`(?i)(?:场景|背景|环境|世界观|世界|画风|风格|古阁|古巷|古风|废墟|都市|街道|街景|天台|大厅|宫殿|机关阁|森林|海边|海滩|沙漠|雪山|室内|室外|赛博朋克|霓虹|雨夜|scene|background|setting|environment|world|style|alley|street|city|forest|room|hall|temple|desert|mountain|interior|exterior)`)
	replacementClauseSplitRe  = regexp.MustCompile(`[，,；;、]\s*(?:同时|并|再)?(?:把|将)?(?:原?(?:场景|背景|环境|世界观|世界|画风|风格))\s*(?:整体)?(?:换成|替换为|更换为|改为|改成|重塑为|切换为|设为|为|to|with)?[：:\s]*`)
	replacementConjSplitRe    = regexp.MustCompile(`(?i)\s*(?:以及|及|与|和|\band\b)\s*`)
)

// replacementSpec holds the normalized hero/subject, optional new setting/style,
// the combined instruction string for global headers, and whether world-swap mode applies.
type replacementSpec struct {
	Hero      string
	Setting   string
	Combined  string
	WorldSwap bool
}

func cleanSettingDisplayPhrase(raw string) string {
	trimmed := strings.TrimSpace(raw)
	trimmed = strings.TrimRight(trimmed, "。；;，, ")
	trimmed = replacementTrailingRoleRe.ReplaceAllString(trimmed, "")
	return strings.TrimSpace(trimmed)
}

func splitReplacementSubjectAndSetting(rawSubject, rawSetting string) replacementSpec {
	subj := strings.TrimSpace(rawSubject)
	set := strings.TrimSpace(rawSetting)

	if set != "" {
		cleanSubj := sanitizeStudioTrademarkTerms(subj)
		cleanSet := sanitizeStudioTrademarkTerms(set)
		cleanHero := strings.TrimSpace(replacementPrefixStripRe.ReplaceAllString(cleanSubj, ""))
		if cleanHero == "" {
			cleanHero = cleanSubj
		}
		cleanSetting := strings.TrimSpace(cleanSet)
		worldSwap := !worldSwapRetentionPattern.MatchString(cleanSubj + " " + cleanSet)
		var combined string
		switch {
		case cleanHero != "" && cleanSetting != "":
			combined = cleanHero + "（场景/画风：" + cleanSettingDisplayPhrase(cleanSetting) + "）"
		case cleanSetting != "":
			combined = "场景/画风替换为 " + cleanSettingDisplayPhrase(cleanSetting)
		default:
			combined = cleanHero
		}
		return replacementSpec{
			Hero:      cleanHero,
			Setting:   cleanSetting,
			Combined:  combined,
			WorldSwap: worldSwap,
		}
	}

	if subj == "" {
		return replacementSpec{}
	}

	sanitized := sanitizeStudioTrademarkTerms(subj)
	worldSwap := isWorldSwapReplacement(sanitized)
	stripped := strings.TrimSpace(replacementPrefixStripRe.ReplaceAllString(sanitized, ""))
	if stripped == "" {
		stripped = sanitized
	}

	// Retention directives explicitly keep the original scene intact; never strip landmarks or split out a setting.
	if worldSwapRetentionPattern.MatchString(sanitized) {
		return replacementSpec{
			Hero:      stripped,
			Setting:   "",
			Combined:  sanitized,
			WorldSwap: false,
		}
	}

	// 1. Explicit clause split: "把主角换成橘猫武士，场景换成雨夜古阁"
	if loc := replacementClauseSplitRe.FindStringIndex(stripped); loc != nil {
		hero := strings.TrimSpace(strings.TrimRight(stripped[:loc[0]], "，,；;、。 "))
		setting := strings.TrimSpace(stripped[loc[1]:])
		if hero != "" && setting != "" {
			return replacementSpec{
				Hero:      hero,
				Setting:   setting,
				Combined:  sanitized,
				WorldSwap: true,
			}
		}
	}

	// 2. Connector split: "穿玄铁甲的赛博侠客与雨夜古阁场景" / "cyber samurai and rainy neon alley scene"
	if parts := replacementConjSplitRe.Split(stripped, 2); len(parts) == 2 {
		left := strings.TrimSpace(parts[0])
		right := strings.TrimSpace(parts[1])
		if left != "" && right != "" && replacementSettingHintRe.MatchString(right) && !strings.HasPrefix(right, "年轻") && !strings.HasPrefix(right, "配角") {
			return replacementSpec{
				Hero:      left,
				Setting:   right,
				Combined:  sanitized,
				WorldSwap: true,
			}
		}
	}

	return replacementSpec{
		Hero:      stripped,
		Setting:   "",
		Combined:  sanitized,
		WorldSwap: worldSwap,
	}
}

// applyShotReplacement replaces literal "主角" with only the hero phrase (never the combined
// hero+setting string), and when world-swapping to a new setting, replaces known old location
// names in the shot action so old landmarks (e.g. "天台铁桥") do not leak into the new scene.
func applyShotReplacement(action string, spec replacementSpec, locations []MediaFactLocation) (string, bool) {
	out := strings.TrimSpace(action)
	if out == "" {
		return out, false
	}
	changed := false
	if spec.Hero != "" {
		replaced, ok := replaceHeroSubject(out, spec.Hero)
		if ok {
			out = replaced
			changed = true
		}
	}
	if spec.WorldSwap && spec.Setting != "" {
		cleanSet := cleanSettingDisplayPhrase(spec.Setting)
		if cleanSet == "" {
			cleanSet = strings.TrimSpace(spec.Setting)
		}
		for _, loc := range locations {
			name := strings.TrimSpace(loc.Name)
			if name == "" || name == cleanSet {
				continue
			}
			// Remove trailing positional particle ("天台铁桥上" -> "雨夜古阁") to keep Chinese phrasing natural.
			if strings.Contains(out, name+"上") {
				out = strings.ReplaceAll(out, name+"上", cleanSet)
				changed = true
			}
			if strings.Contains(out, name) {
				out = strings.ReplaceAll(out, name, cleanSet)
				changed = true
			}
		}
	}
	return out, changed
}
