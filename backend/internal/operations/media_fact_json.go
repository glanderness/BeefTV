package operations

import (
	"encoding/json"
	"strings"
)

// extractBalancedJSONObjects returns code-fence JSON candidates first, followed by
// string-aware balanced top-level {...} objects found anywhere in raw text.
func extractBalancedJSONObjects(raw string) []string {
	var candidates []string
	seen := map[string]bool{}
	add := func(s string) {
		trimmed := strings.TrimSpace(s)
		if trimmed == "" || seen[trimmed] {
			return
		}
		seen[trimmed] = true
		candidates = append(candidates, trimmed)
	}

	// 1. Inspect every fenced block (```json ... ``` or ``` ... ```).
	rest := raw
	for {
		start := strings.Index(rest, "```")
		if start < 0 {
			break
		}
		after := rest[start+3:]
		if nl := strings.IndexByte(after, '\n'); nl >= 0 {
			after = after[nl+1:]
		}
		end := strings.Index(after, "```")
		if end < 0 {
			break
		}
		block := strings.TrimSpace(after[:end])
		for _, obj := range scanBalancedJSONObjects(block) {
			add(obj)
		}
		add(block)
		rest = after[end+3:]
	}

	// 2. Scan full raw output for balanced top-level {...} objects.
	for _, obj := range scanBalancedJSONObjects(raw) {
		add(obj)
	}
	if len(candidates) == 0 {
		add(raw)
	}
	return candidates
}

func scanBalancedJSONObjects(text string) []string {
	var out []string
	depth := 0
	start := -1
	inString := false
	escaped := false
	for i := 0; i < len(text); i++ {
		ch := text[i]
		if inString {
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' {
				escaped = true
				continue
			}
			if ch == '"' {
				inString = false
			}
			continue
		}
		switch ch {
		case '"':
			inString = true
		case '{':
			if depth == 0 {
				start = i
			}
			depth++
		case '}':
			if depth > 0 {
				depth--
				if depth == 0 && start >= 0 {
					out = append(out, text[start:i+1])
					start = -1
				}
			}
		}
	}
	return out
}

// repairLikelyJSON applies lossless deterministic repairs for common LLM JSON slips:
// 1) escaping raw control characters (\n, \r, \t) inside double-quoted strings;
// 2) stripping trailing commas immediately before '}' or ']' outside strings.
func repairLikelyJSON(raw string) string {
	var b strings.Builder
	b.Grow(len(raw) + 16)
	inString := false
	escaped := false
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if inString {
			if escaped {
				b.WriteByte(ch)
				escaped = false
				continue
			}
			switch ch {
			case '\\':
				b.WriteByte(ch)
				escaped = true
			case '"':
				b.WriteByte(ch)
				inString = false
			case '\n':
				b.WriteString(`\n`)
			case '\r':
				b.WriteString(`\r`)
			case '\t':
				b.WriteString(`\t`)
			default:
				b.WriteByte(ch)
			}
			continue
		}
		if ch == '"' {
			inString = true
			b.WriteByte(ch)
			continue
		}
		if ch == ',' {
			j := i + 1
			for j < len(raw) && (raw[j] == ' ' || raw[j] == '\t' || raw[j] == '\n' || raw[j] == '\r') {
				j++
			}
			if j < len(raw) && (raw[j] == '}' || raw[j] == ']') {
				continue
			}
		}
		b.WriteByte(ch)
	}
	return b.String()
}

func isMeaningfulFactIR(ir *MediaFactIR) bool {
	if ir == nil {
		return false
	}
	if len(ir.Shots) > 0 {
		return true
	}
	if strings.TrimSpace(ir.StyleDNA.VisualStyle) != "" {
		return true
	}
	if strings.TrimSpace(ir.AudioFacts.VerbatimOrSummarySpeech) != "" && !isNoneToken(ir.AudioFacts.VerbatimOrSummarySpeech) {
		return true
	}
	return len(ir.AudioFacts.SFX) > 0
}

func parseMediaFactIRJSON(raw string, chunkDurSec float64) (*MediaFactIR, error) {
	candidates := extractBalancedJSONObjects(raw)
	for _, cand := range candidates {
		var ir MediaFactIR
		if err := json.Unmarshal([]byte(cand), &ir); err == nil && isMeaningfulFactIR(&ir) {
			clampFactIRShotBounds(&ir, chunkDurSec)
			return &ir, nil
		}
		repaired := repairLikelyJSON(cand)
		if repaired != cand {
			var ir2 MediaFactIR
			if err := json.Unmarshal([]byte(repaired), &ir2); err == nil && isMeaningfulFactIR(&ir2) {
				clampFactIRShotBounds(&ir2, chunkDurSec)
				return &ir2, nil
			}
		}
	}
	return nil, PreconditionFailed("media_fact_ir_invalid_json", "多模态模型未返回有效的结构化事实 JSON，请重试", nil)
}

func clampFactIRShotBounds(ir *MediaFactIR, chunkDurSec float64) {
	for i := range ir.Shots {
		if ir.Shots[i].StartSec < 0 {
			ir.Shots[i].StartSec = 0
		}
		if ir.Shots[i].StartSec > chunkDurSec {
			ir.Shots[i].StartSec = round2(chunkDurSec)
		}
		if ir.Shots[i].EndSec <= ir.Shots[i].StartSec {
			ir.Shots[i].EndSec = round2(min(chunkDurSec, ir.Shots[i].StartSec+2.0))
		}
		if ir.Shots[i].EndSec > chunkDurSec+0.5 {
			ir.Shots[i].EndSec = round2(chunkDurSec)
		}
	}
}
