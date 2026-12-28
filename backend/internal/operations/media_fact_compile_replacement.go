package operations

import (
	"regexp"
	"strings"
)

var (
	replacementPrefixStripRe  = regexp.MustCompile(`^(?:请?(?:把|将)?(?:原(?:视频|片)?(?:中的?|里的?)?)?(?:主角|人物|角色|主体)(?:[与和及、,，\s]*(?:背景|场景|环境|世界观|画风))?(?:整体)?(?:替换|换|改|重塑)(?:成|为)[：:\s]*)`)
	replacementTrailingRoleRe = regexp.MustCompile(`(?:场景|背景|环境|世界观)$`)
	replacementPlaceHintRe    = regexp.MustCompile(`(?i)(?:场景|背景|环境|世界观|世界|古阁|古巷|古风|废墟|都市|街道|街景|天台|大厅|宫殿|机关阁|森林|海边|海滩|沙漠|雪山|室内|室外|赛博朋克|霓虹|雨夜|scene|background|setting|environment|world|alley|street|city|forest|room|hall|temple|desert|mountain|interior|exterior)`)
	replacementStyleOnlyRe    = regexp.MustCompile(`(?i)(?:画风|风格|水彩|油画|素描|手绘|漫画|像素|厚涂|电影感|质感|style|watercolor|oil\s*painting|cel|anime|sketch|comic|pixel|stylized)`)
	replacementHeroSuffixRe   = regexp.MustCompile(`(?i)(?:机器人|少女|少年|男子|女子|男人|女人|小孩|老人|骑士|侠客|武士|猫|狗|狐狸|怪物|巨兽|人物|角色|robot|girl|boy|man|woman|hero|warrior|samurai|cat|dog|monster|character)$`)
	replacementClauseSplitRe  = regexp.MustCompile(`[，,；;、]\s*(?:同时|并|再)?(?:把|将)?(?:原?(?:场景|背景|环境|世界观|世界|画风|风格))\s*(?:整体)?(?:换成|替换为|更换为|改为|改成|重塑为|切换为|设为|为|to|with)?[：:\s]*`)
	replacementConjSplitRe    = regexp.MustCompile(`(?i)\s*(?:以及|及|与|和|\band\b)\s*`)
)

const replacementLocationTailPattern = `(?:上|中|里|内|前|旁|下|边)`

// replacementSpec holds the normalized hero/subject, optional new setting/style,
// the combined instruction string for global headers, whether world-swap mode applies,
// and whether the setting is a style-only modifier (should not scrub physical landmarks).
type replacementSpec struct {
	Hero      string
	Setting   string
	Combined  string
	WorldSwap bool
	StyleOnly bool
}

func isStyleOnlySettingPhrase(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	return replacementStyleOnlyRe.MatchString(trimmed) && !replacementPlaceHintRe.MatchString(trimmed)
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
		worldSwap := !worldSwapRetentionPattern.MatchString(cleanSet)
		styleOnly := isStyleOnlySettingPhrase(cleanSetting)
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
			StyleOnly: styleOnly,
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
				StyleOnly: isStyleOnlySettingPhrase(setting),
			}
		}
	}

	// 2. Connector split: "穿玄铁甲的赛博侠客与雨夜古阁场景" / "cyber samurai and rainy neon alley scene"
	if parts := replacementConjSplitRe.Split(stripped, 2); len(parts) == 2 {
		left := strings.TrimSpace(parts[0])
		right := strings.TrimSpace(parts[1])
		rightIsSetting := (replacementPlaceHintRe.MatchString(right) || replacementStyleOnlyRe.MatchString(right)) &&
			!replacementHeroSuffixRe.MatchString(right) &&
			!strings.HasPrefix(right, "年轻") && !strings.HasPrefix(right, "配角")
		if left != "" && right != "" && rightIsSetting {
			return replacementSpec{
				Hero:      left,
				Setting:   right,
				Combined:  sanitized,
				WorldSwap: true,
				StyleOnly: isStyleOnlySettingPhrase(right),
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
	if spec.WorldSwap && !spec.StyleOnly && spec.Setting != "" {
		cleanSet := cleanSettingDisplayPhrase(spec.Setting)
		if cleanSet == "" {
			cleanSet = strings.TrimSpace(spec.Setting)
		}
		for _, loc := range locations {
			name := strings.TrimSpace(loc.Name)
			if name == "" || name == cleanSet {
				continue
			}
			// Remove trailing positional particles ("天台铁桥上" -> "雨夜古阁") to keep Chinese phrasing natural.
			locRe := regexp.MustCompile(regexp.QuoteMeta(name) + replacementLocationTailPattern)
			if locRe.MatchString(out) {
				out = locRe.ReplaceAllString(out, cleanSet)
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
