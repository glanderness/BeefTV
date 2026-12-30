package providerpreset

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
)

const (
	midjourneyDefaultStylize = 100
	midjourneyDefaultChaos   = 0
)

// MidjourneyPromptOptions mirrors the structured Midjourney controls stored on
// canvas image nodes (mjRaw/mjQuality/mjStylize/mjChaos/mjNo/mjStyleCode).
type MidjourneyPromptOptions struct {
	Raw       string
	Quality   string
	Stylize   string
	Chaos     string
	No        string
	StyleCode string
}

const (
	mjDashClass  = "[-\u2010-\u2015\u2212\uff0d]"
	mjFlagPref   = "(?:" + mjDashClass + "{2}|\u2014)"
	mjSpaceClass = "[\t\n\f\r \u000B\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\u0085]"
	mjSpaceEnd   = "(?:" + mjSpaceClass + "|$)"
	mjLeadBound  = "(?:^|" + mjSpaceClass + ")"
)

var (
	mjRatioFlag       = regexp.MustCompile(`(?i)` + mjLeadBound + mjFlagPref + `(?:ar|aspect)(?:` + mjSpaceClass + `+([^\s]+)|=([^\s]+))?`)
	mjHDFlag          = regexp.MustCompile(`(?i)` + mjLeadBound + mjFlagPref + `hd` + mjSpaceEnd)
	mjHDAssignFlag    = regexp.MustCompile(`(?i)` + mjLeadBound + mjFlagPref + `hd=`)
	mjUnsupportedFlag = regexp.MustCompile(`(?i)` + mjLeadBound + mjFlagPref + `(?:turbo|fast|relax|repeat|r|v|version|niji)(?:` + mjSpaceClass + `|=|$)`)

	mjRawFlagRe         = regexp.MustCompile(`(?i)` + mjLeadBound + mjFlagPref + `(?:raw|style(?:` + mjSpaceClass + `+|=)raw)` + mjSpaceEnd)
	mjQualityFlagRe     = regexp.MustCompile(`(?i)` + mjLeadBound + mjFlagPref + `(?:q|quality)(?:=[^\s]+|` + mjSpaceClass + `+[^\s]+)`)
	mjStylizeFlagRe     = regexp.MustCompile(`(?i)` + mjLeadBound + mjFlagPref + `(?:s|stylize)(?:` + mjSpaceClass + `+|=)(\d+)` + mjSpaceEnd)
	mjChaosFlagRe       = regexp.MustCompile(`(?i)` + mjLeadBound + mjFlagPref + `(?:c|chaos)(?:` + mjSpaceClass + `+|=)(\d+)` + mjSpaceEnd)
	mjNoFlagRe          = regexp.MustCompile(`(?i)` + mjLeadBound + mjFlagPref + `no(?:` + mjSpaceClass + `+|=)`)
	mjSrefFlagRe        = regexp.MustCompile(`(?i)` + mjLeadBound + mjFlagPref + `sref(?:` + mjSpaceClass + `+|=)`)
	mjPersonalizeFlagRe = regexp.MustCompile(`(?i)` + mjLeadBound + mjFlagPref + `p(?:` + mjSpaceClass + `|=|$)`)
	mjNormalizeDashRe   = regexp.MustCompile(`(^|` + mjSpaceClass + `)` + mjFlagPref)
	mjChunkSplitRe      = regexp.MustCompile(`(?i)` + mjLeadBound + `--(?:sref|p)(?:` + mjSpaceClass + `|=|$)`)
	mjSrefPrefixRe      = regexp.MustCompile(`(?i)^--sref(?:` + mjSpaceClass + `|=|$)`)
	mjPPrefixRe         = regexp.MustCompile(`(?i)^--p(?:` + mjSpaceClass + `|=|$)`)
	mjStyleOrPPrefixRe  = regexp.MustCompile(`(?i)^--(?:sref|p)(?:` + mjSpaceClass + `|=|$)`)
	mjPersonalizeCodeRe = regexp.MustCompile(`(?i)^m[a-z0-9_-]{3,}$`)
	mjNoPrefixRe        = regexp.MustCompile(`(?i)^` + mjFlagPref + `no` + mjSpaceClass + `+`)
)

// IsMidjourneyImageModel reports whether model (with optional channel:: prefix)
// refers to a Midjourney image model.
func IsMidjourneyImageModel(model string) bool {
	bare := strings.TrimSpace(model)
	if idx := strings.LastIndex(bare, "::"); idx >= 0 {
		bare = strings.TrimSpace(bare[idx+2:])
	}
	bare = strings.ToLower(bare)
	return bare == "midjourney-v8.2" || strings.HasPrefix(bare, "midjourney-") || bare == "midjourney"
}

func clampMidjourneyInt(raw string, minVal, maxVal, fallback int) int {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback
	}
	n, err := strconv.ParseFloat(trimmed, 64)
	if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
		return fallback
	}
	rounded := int(math.Round(n))
	if rounded < minVal {
		return minVal
	}
	if rounded > maxVal {
		return maxVal
	}
	return rounded
}

func splitMidjourneyStyleChunks(normalized string) []string {
	indices := mjChunkSplitRe.FindAllStringIndex(normalized, -1)
	if len(indices) == 0 {
		return nil
	}
	chunks := make([]string, 0, len(indices))
	for i, loc := range indices {
		start := loc[0]
		end := len(normalized)
		if i+1 < len(indices) {
			end = indices[i+1][0]
		}
		if chunk := strings.TrimSpace(normalized[start:end]); chunk != "" {
			chunks = append(chunks, chunk)
		}
	}
	return chunks
}

func hasMidjourneyQualityFlag(text string) bool {
	for _, m := range mjQualityFlagRe.FindAllString(text, -1) {
		trimmed := strings.TrimSpace(m)
		fields := strings.Fields(trimmed)
		if len(fields) == 0 {
			continue
		}
		if strings.Contains(fields[0], "=") {
			return true
		}
		if len(fields) >= 2 && !mjLeadingDashToken(fields[1]) {
			return true
		}
	}
	return false
}

func mjLeadingDashToken(token string) bool {
	return mjNormalizeDashRe.MatchString(token)
}

// ComposeMidjourneyPrompt appends structured Midjourney options to prompt while
// matching web/src/lib/midjourney-image.ts semantics: inline prompt flags take
// precedence without duplication, unicode dashes are normalized in styleCode,
// and --no is always appended last so it never absorbs later flags.
func ComposeMidjourneyPrompt(prompt string, opts MidjourneyPromptOptions) string {
	base := strings.TrimSpace(prompt)
	if base == "" {
		return ""
	}
	hasRaw := mjRawFlagRe.MatchString(base)
	hasQuality := hasMidjourneyQualityFlag(base)
	hasStylize := mjStylizeFlagRe.MatchString(base)
	hasChaos := mjChaosFlagRe.MatchString(base)
	hasSref := mjSrefFlagRe.MatchString(base)
	hasPersonalize := mjPersonalizeFlagRe.MatchString(base)
	hasNo := mjNoFlagRe.MatchString(base)

	var additions []string
	if strings.EqualFold(strings.TrimSpace(opts.Raw), "true") && !hasRaw {
		additions = append(additions, "--raw")
	}
	quality := strings.TrimSpace(opts.Quality)
	if (quality == "2" || quality == "4") && !hasQuality {
		additions = append(additions, "--q "+quality)
	}
	stylize := clampMidjourneyInt(opts.Stylize, 0, 1000, midjourneyDefaultStylize)
	if stylize != midjourneyDefaultStylize && !hasStylize {
		additions = append(additions, fmt.Sprintf("--s %d", stylize))
	}
	chaos := clampMidjourneyInt(opts.Chaos, 0, 100, midjourneyDefaultChaos)
	if chaos != midjourneyDefaultChaos && !hasChaos {
		additions = append(additions, fmt.Sprintf("--c %d", chaos))
	}
	if styleCode := strings.TrimSpace(opts.StyleCode); styleCode != "" {
		normalized := mjNormalizeDashRe.ReplaceAllString(styleCode, "${1}--")
		switch {
		case mjStyleOrPPrefixRe.MatchString(normalized):
			for _, chunk := range splitMidjourneyStyleChunks(normalized) {
				switch {
				case mjSrefPrefixRe.MatchString(chunk):
					if !hasSref {
						additions = append(additions, chunk)
					}
				case mjPPrefixRe.MatchString(chunk):
					if !hasPersonalize {
						additions = append(additions, chunk)
					}
				default:
					additions = append(additions, chunk)
				}
			}
		case mjPersonalizeCodeRe.MatchString(normalized):
			if !hasPersonalize {
				additions = append(additions, "--p "+normalized)
			}
		default:
			if !hasSref {
				additions = append(additions, "--sref "+normalized)
			}
		}
	}
	// Always append --no last so it never absorbs subsequent flags.
	noText := strings.TrimSpace(mjNoPrefixRe.ReplaceAllString(strings.TrimSpace(opts.No), ""))
	if noText != "" && !hasNo {
		additions = append(additions, "--no "+noText)
	}
	if len(additions) == 0 {
		return base
	}
	return base + " " + strings.Join(additions, " ")
}

// The priced gateway model supports 1K/2K (--hd), verified aspect-ratio presets,
// and safe native prompt suffixes (--q/--quality/--draft/--raw/--s/--c/--sref/--p/--no).
// Explicit --ar / --hd in the prompt take precedence over UI defaults.
func (c ImageContract) GenerationPrompt(prompt, size string) (string, error) {
	if c.Model != "midjourney-v8.2" || len(c.Presets) == 0 {
		return prompt, nil
	}
	pixels, err := c.PixelSize(size)
	if err != nil {
		return "", err
	}
	var selected ImagePreset
	for _, preset := range c.Presets {
		if preset.Size == pixels {
			selected = preset
			break
		}
	}
	if selected.Size == "" {
		return "", fmt.Errorf("当前 Midjourney 不支持所选尺寸")
	}
	if mjUnsupportedFlag.MatchString(prompt) {
		return "", fmt.Errorf("当前官方 Midjourney 渠道不支持速度、版本或重复参数，请清理后重试")
	}
	if mjHDAssignFlag.MatchString(prompt) {
		return "", fmt.Errorf("Midjourney --hd 不接受参数值，请直接写 --hd")
	}
	arMatches := mjRatioFlag.FindAllStringSubmatch(prompt, -1)
	hasPromptAR := len(arMatches) > 0
	hasPromptHD := mjHDFlag.MatchString(prompt)
	subjectOnly := strings.TrimSpace(mjHDFlag.ReplaceAllString(mjRatioFlag.ReplaceAllString(prompt, " "), " "))
	if subjectOnly == "" {
		return "", fmt.Errorf("请输入图片内容描述")
	}
	out := strings.TrimSpace(prompt)
	if !hasPromptAR && selected.Ratio != "1:1" {
		out += " --ar " + selected.Ratio
	}
	if strings.EqualFold(selected.Tier, "2k") && !hasPromptHD {
		out += " --hd"
	}
	return out, nil
}
