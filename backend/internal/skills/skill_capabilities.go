package skills

import (
	"slices"
	"strings"
)

// ParseSkillFrontmatterCapabilities extracts `requirements` and `locales` lists
// from YAML frontmatter (supporting both top-level keys and keys nested under `metadata:`).
func ParseSkillFrontmatterCapabilities(instruction string) (requirements []string, locales []string) {
	fm := extractYAMLFrontmatter(instruction)
	if fm == "" {
		return nil, nil
	}
	inMetadata := false
	activeListKey := ""
	activeListIndent := 0
	for _, rawLine := range strings.Split(fm, "\n") {
		trimmed := strings.TrimSpace(rawLine)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		indent := countLeadingIndent(rawLine)
		indented := indent > 0
		if activeListKey != "" {
			if indent > activeListIndent && strings.HasPrefix(trimmed, "- ") {
				item := strings.Trim(strings.TrimSpace(strings.TrimPrefix(trimmed, "- ")), `"'`)
				if item != "" {
					if activeListKey == "requirements" {
						requirements = append(requirements, item)
					} else if activeListKey == "locales" {
						locales = append(locales, item)
					}
				}
				continue
			}
			activeListKey = ""
		}
		if !indented {
			inMetadata = false
			if trimmed == "metadata:" {
				inMetadata = true
				continue
			}
		} else if !inMetadata {
			continue
		}
		idx := strings.IndexByte(trimmed, ':')
		if idx <= 0 {
			continue
		}
		key := strings.TrimSpace(trimmed[:idx])
		val := strings.TrimSpace(trimmed[idx+1:])
		switch key {
		case "requirements":
			if val == "" {
				activeListKey = "requirements"
				activeListIndent = indent
			} else {
				requirements = parseSkillStringList(val)
			}
		case "locales":
			if val == "" {
				activeListKey = "locales"
				activeListIndent = indent
			} else {
				locales = parseSkillStringList(val)
			}
		}
	}
	return normalizeSkillStringSlice(requirements), normalizeSkillStringSlice(locales)
}

// UpsertSkillFrontmatterRequirements writes or updates `metadata.requirements` in SKILL.md
// frontmatter while preserving the instruction body and any unrelated frontmatter keys.
func UpsertSkillFrontmatterRequirements(instruction string, requirements []string) string {
	clean := normalizeSkillStringSlice(requirements)
	fm, body, hasFM := splitYAMLFrontmatter(instruction)
	if !hasFM {
		if len(clean) == 0 {
			return instruction
		}
		return "---\nmetadata:\n  requirements: [" + strings.Join(clean, ", ") + "]\n---\n\n" + strings.TrimLeft(instruction, "\r\n")
	}

	lines := strings.Split(fm, "\n")
	filtered := make([]string, 0, len(lines)+2)
	inMetadata := false
	metadataIdx := -1
	skippingReqList := false
	reqListIndent := 0
	for _, rawLine := range lines {
		trimmed := strings.TrimSpace(rawLine)
		indent := countLeadingIndent(rawLine)
		indented := indent > 0
		if skippingReqList {
			if trimmed == "" || (indent > reqListIndent && strings.HasPrefix(trimmed, "-")) {
				continue
			}
			skippingReqList = false
		}
		if !indented && trimmed != "" {
			inMetadata = trimmed == "metadata:"
			if inMetadata {
				metadataIdx = len(filtered)
			}
		}
		if (indented && inMetadata || !indented) && strings.HasPrefix(trimmed, "requirements:") {
			if strings.TrimSpace(strings.TrimPrefix(trimmed, "requirements:")) == "" {
				skippingReqList = true
				reqListIndent = indent
			}
			continue
		}
		filtered = append(filtered, rawLine)
	}
	if len(clean) > 0 {
		reqLine := "  requirements: [" + strings.Join(clean, ", ") + "]"
		if metadataIdx >= 0 {
			insertAt := metadataIdx + 1
			for insertAt < len(filtered) {
				next := filtered[insertAt]
				if strings.TrimSpace(next) == "" || strings.HasPrefix(next, " ") || strings.HasPrefix(next, "\t") {
					insertAt++
					continue
				}
				break
			}
			filtered = slices.Insert(filtered, insertAt, reqLine)
		} else {
			filtered = append(filtered, "metadata:", reqLine)
		}
	}
	return "---\n" + strings.Join(filtered, "\n") + "\n---\n" + body
}

// KnownSkillCapabilities is the single canonical catalog of capability tokens
// accepted by skill publishing, compatibility checks, and assistant schemas.
var KnownSkillCapabilities = []string{
	"beeftv.canvas",
	"model.image",
	"model.video",
	"model.audio",
	"desktop.byok",
	"desktop.mcp",
	"desktop.local_control",
}

// IsKnownSkillCapability returns true when value is in KnownSkillCapabilities.
func IsKnownSkillCapability(value string) bool {
	return slices.Contains(KnownSkillCapabilities, strings.TrimSpace(value))
}

// IsDesktopSkillCapability returns true when value requires desktop host features.
func IsDesktopSkillCapability(value string) bool {
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(value)), "desktop.")
}

// UnsupportedCapabilityMessage returns "" when capability is allowed in the active
// runtime profile, or a user-facing reason when blocked or unrecognized.
func UnsupportedCapabilityMessage(capability string, webMode bool) string {
	trimmed := strings.TrimSpace(capability)
	if trimmed == "beeftv.canvas" {
		return ""
	}
	if IsDesktopSkillCapability(trimmed) && IsKnownSkillCapability(trimmed) {
		if !webMode {
			return ""
		}
		return "此技能需要桌面端专属能力，暂不支持网页版。"
	}
	return "这个技能要求尚未确认的能力：" + trimmed
}

// SkillRequiresDesktop returns true if any required capability is restricted to the desktop host.
func SkillRequiresDesktop(requirements []string) bool {
	for _, req := range requirements {
		if IsDesktopSkillCapability(req) {
			return true
		}
	}
	return false
}

// SkillMatchesLocale returns true when a skill declares no locale restriction or matches the active locale.
func SkillMatchesLocale(locales []string, locale string) bool {
	if len(locales) == 0 {
		return true
	}
	active := strings.ToLower(strings.TrimSpace(locale))
	if active == "" {
		return true
	}
	activeLang := strings.SplitN(active, "-", 2)[0]
	for _, item := range locales {
		candidate := strings.ToLower(strings.TrimSpace(item))
		if candidate == "" {
			continue
		}
		if candidate == active || strings.SplitN(candidate, "-", 2)[0] == activeLang {
			return true
		}
	}
	return false
}

func mergeSkillStringSlices(a, b []string) []string {
	if len(a) == 0 && len(b) == 0 {
		return nil
	}
	out := make([]string, 0, len(a)+len(b))
	seen := make(map[string]struct{}, len(a)+len(b))
	for _, slice := range [][]string{a, b} {
		for _, item := range slice {
			trimmed := strings.TrimSpace(item)
			if trimmed == "" {
				continue
			}
			if _, ok := seen[trimmed]; ok {
				continue
			}
			seen[trimmed] = struct{}{}
			out = append(out, trimmed)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func normalizeSkillStringSlice(values []string) []string {
	return mergeSkillStringSlices(values, nil)
}

func parseSkillStringList(raw string) []string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil
	}
	if strings.HasPrefix(trimmed, "[") && strings.HasSuffix(trimmed, "]") {
		trimmed = strings.TrimSpace(trimmed[1 : len(trimmed)-1])
	}
	if trimmed == "" {
		return nil
	}
	parts := strings.Split(trimmed, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		item := strings.Trim(strings.TrimSpace(p), `"'`)
		if item != "" {
			out = append(out, item)
		}
	}
	return out
}

func countLeadingIndent(s string) int {
	n := 0
	for _, r := range s {
		if r == ' ' {
			n++
		} else if r == '\t' {
			n += 2
		} else {
			break
		}
	}
	return n
}

func splitYAMLFrontmatter(markdown string) (fm string, body string, ok bool) {
	normalized := strings.ReplaceAll(markdown, "\r\n", "\n")
	if !strings.HasPrefix(normalized, "---\n") {
		return "", markdown, false
	}
	rest := normalized[len("---\n"):]
	offset := 0
	for {
		end := strings.Index(rest[offset:], "\n---")
		if end < 0 {
			return "", markdown, false
		}
		pos := offset + end
		after := rest[pos+len("\n---"):]
		if after == "" || strings.HasPrefix(after, "\n") {
			after = strings.TrimPrefix(after, "\n")
			return rest[:pos], after, true
		}
		offset = pos + len("\n---")
	}
}

func extractYAMLFrontmatter(markdown string) string {
	fm, _, ok := splitYAMLFrontmatter(markdown)
	if !ok {
		return ""
	}
	return fm
}
