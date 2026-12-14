package transcription

import (
	"math"
	"strings"
	"unicode"
)

const (
	wordMatchToleranceMs     = 200
	wordSplitPauseMs         = 700
	wordSentencePauseMs      = 350
	wordSynthesizePauseMs    = 600
	wordSynthesizeMaxRunes   = 28
	minWordCoverageRatio     = 0.5
)

func normalizeWhisperWords(raw []whisperWord, limit int) []TranscriptWord {
	if len(raw) == 0 || limit <= 0 {
		return nil
	}
	capLen := min(len(raw), limit)
	out := make([]TranscriptWord, 0, capLen)
	for _, item := range raw {
		if len(out) >= limit {
			break
		}
		token := strings.TrimSpace(item.Word)
		if token == "" || math.IsNaN(item.Start) || math.IsInf(item.Start, 0) || math.IsNaN(item.End) || math.IsInf(item.End, 0) {
			continue
		}
		startMs := max(int64(0), int64(math.Round(item.Start*1000)))
		endMs := max(startMs, int64(math.Round(item.End*1000)))
		out = append(out, TranscriptWord{
			Word:    token,
			StartMs: startMs,
			EndMs:   endMs,
		})
	}
	return out
}

func alignSegmentsWithWords(rawSegments []whisperSegment, topLevelWords []TranscriptWord) []Segment {
	if len(rawSegments) == 0 {
		return synthesizeSegmentsFromWords(topLevelWords)
	}
	out := make([]Segment, 0, len(rawSegments))
	wordCursor := 0
	for _, raw := range rawSegments {
		text := strings.TrimSpace(raw.Text)
		if text == "" {
			continue
		}
		seg := Segment{
			StartMs: max(int64(0), int64(math.Round(raw.Start*1000))),
			EndMs:   max(int64(0), int64(math.Round(raw.End*1000))),
			Text:    text,
		}
		var matched []TranscriptWord
		if len(raw.Words) > 0 {
			matched = normalizeWhisperWords(raw.Words, maxTranscriptWords)
		} else if len(topLevelWords) > 0 {
			matched, wordCursor = consumeSegmentWords(seg, topLevelWords, wordCursor)
		}
		if refined := refineSegmentFromWords(seg, matched); len(refined) > 0 {
			out = append(out, refined...)
			continue
		}
		out = append(out, seg)
	}
	return out
}

func consumeSegmentWords(seg Segment, words []TranscriptWord, cursor int) ([]TranscriptWord, int) {
	if cursor >= len(words) || seg.EndMs <= seg.StartMs {
		return nil, cursor
	}
	// Advance past words that finished well before this segment started.
	for cursor < len(words) && words[cursor].EndMs+wordMatchToleranceMs < seg.StartMs {
		cursor++
	}
	startIdx := cursor
	for cursor < len(words) {
		mid := (words[cursor].StartMs + words[cursor].EndMs) / 2
		if mid > seg.EndMs+wordMatchToleranceMs {
			break
		}
		if words[cursor].StartMs > seg.EndMs+wordMatchToleranceMs {
			break
		}
		cursor++
	}
	if cursor <= startIdx {
		return nil, startIdx
	}
	return words[startIdx:cursor], cursor
}

func refineSegmentFromWords(seg Segment, words []TranscriptWord) []Segment {
	if len(words) == 0 {
		return nil
	}
	firstStart := words[0].StartMs
	lastEnd := words[len(words)-1].EndMs
	if lastEnd <= firstStart {
		return nil
	}
	if !wordsCoverSegment(seg.Text, words) {
		return nil
	}
	groups := splitWordsBySpeechPauses(words)
	if len(groups) <= 1 {
		return []Segment{{
			StartMs: firstStart,
			EndMs:   lastEnd,
			Text:    seg.Text,
		}}
	}
	out := make([]Segment, 0, len(groups))
	for _, group := range groups {
		groupText := joinTranscriptWords(group)
		if groupText == "" {
			continue
		}
		gStart := group[0].StartMs
		gEnd := group[len(group)-1].EndMs
		if gEnd <= gStart {
			continue
		}
		out = append(out, Segment{
			StartMs: gStart,
			EndMs:   gEnd,
			Text:    groupText,
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func splitWordsBySpeechPauses(words []TranscriptWord) [][]TranscriptWord {
	if len(words) <= 1 {
		return [][]TranscriptWord{words}
	}
	groups := make([][]TranscriptWord, 0, 2)
	start := 0
	for i := 1; i < len(words); i++ {
		gap := words[i].StartMs - words[i-1].EndMs
		endsSentence := endsWithSentencePunctuation(words[i-1].Word)
		if gap >= wordSplitPauseMs || (endsSentence && gap >= wordSentencePauseMs) {
			groups = append(groups, words[start:i])
			start = i
		}
	}
	groups = append(groups, words[start:])
	return groups
}

func synthesizeSegmentsFromWords(words []TranscriptWord) []Segment {
	if len(words) == 0 {
		return nil
	}
	var out []Segment
	start := 0
	runes := 0
	flush := func(end int) {
		if end <= start {
			return
		}
		group := words[start:end]
		text := joinTranscriptWords(group)
		if text == "" {
			return
		}
		s := group[0].StartMs
		e := group[len(group)-1].EndMs
		if e <= s {
			e = s + 100
		}
		out = append(out, Segment{StartMs: s, EndMs: e, Text: text})
	}
	for i, w := range words {
		if i > start {
			gap := w.StartMs - words[i-1].EndMs
			prevEndedSentence := endsWithSentencePunctuation(words[i-1].Word)
			if gap >= wordSynthesizePauseMs || prevEndedSentence || runes >= wordSynthesizeMaxRunes {
				flush(i)
				start = i
				runes = 0
			}
		}
		runes += len([]rune(w.Word))
	}
	flush(len(words))
	return out
}

func wordsCoverSegment(segText string, words []TranscriptWord) bool {
	segNorm := normalizedAlphaNumRunes(segText)
	if len(segNorm) == 0 {
		return false
	}
	var b strings.Builder
	for _, w := range words {
		b.WriteString(w.Word)
	}
	wordsNorm := normalizedAlphaNumRunes(b.String())
	if len(wordsNorm) == 0 {
		return false
	}
	// Count ordered subsequence matches (tolerates punctuation/spacing differences).
	matched := 0
	wi := 0
	for _, r := range segNorm {
		for wi < len(wordsNorm) && wordsNorm[wi] != r {
			wi++
		}
		if wi < len(wordsNorm) {
			matched++
			wi++
		}
	}
	return float64(matched)/float64(len(segNorm)) >= minWordCoverageRatio
}

func normalizedAlphaNumRunes(s string) []rune {
	out := make([]rune, 0, len(s))
	for _, r := range strings.ToLower(s) {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			out = append(out, r)
		}
	}
	return out
}

func endsWithSentencePunctuation(word string) bool {
	trimmed := strings.TrimSpace(word)
	if trimmed == "" {
		return false
	}
	runes := []rune(trimmed)
	switch runes[len(runes)-1] {
	case '。', '！', '？', '!', '?', '.':
		return true
	default:
		return false
	}
}

func joinTranscriptWords(words []TranscriptWord) string {
	var b strings.Builder
	var prevLast rune
	for _, w := range words {
		token := strings.TrimSpace(w.Word)
		if token == "" {
			continue
		}
		tokenRunes := []rune(token)
		first := tokenRunes[0]
		if b.Len() > 0 && needsWordSpace(prevLast, first) {
			b.WriteByte(' ')
		}
		b.WriteString(token)
		prevLast = tokenRunes[len(tokenRunes)-1]
	}
	return strings.TrimSpace(b.String())
}

func needsWordSpace(prev, next rune) bool {
	if isCJK(prev) || isCJK(next) {
		return false
	}
	if unicode.IsPunct(next) {
		return false
	}
	return (unicode.IsLetter(prev) || unicode.IsNumber(prev) || unicode.IsPunct(prev)) &&
		(unicode.IsLetter(next) || unicode.IsNumber(next))
}

func isCJK(r rune) bool {
	return unicode.Is(unicode.Han, r) || unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r) || unicode.Is(unicode.Hangul, r)
}
