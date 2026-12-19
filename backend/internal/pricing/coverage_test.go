package pricing

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestFromVideoQuoteSupportsCombinedSecondsAndSourceDuration(t *testing.T) {
	combined := FromVideoQuote(map[string]any{
		"currency":              "CNY",
		"mode":                  "combined_seconds",
		"min_reference_seconds": 4,
		"rates": map[string]any{
			"720p": map[string]any{"output": 0.48, "reference_video": 0.48},
		},
	})
	if combined == nil || combined.VideoMode != "combined_seconds" || combined.MinReferenceSeconds != 4 {
		t.Fatalf("combined_seconds quote not parsed: %+v", combined)
	}
	ref := Quote(combined, Target{Kind: "video", Resolution: "720p", Seconds: 5, ReferenceVideos: 1, ReferenceVideoSeconds: 2})
	if ref.Amount == nil || *ref.Amount != 4.32 || !ref.Approx || ref.Basis != "720p ¥0.48/秒 × 9 秒（生成 5 秒 + 参考视频 4 秒）" {
		t.Fatalf("combined quote = %+v", ref)
	}
	edit := Quote(combined, Target{Kind: "video", Resolution: "720p", SourceDurationSeconds: 8, ReferenceVideos: 1, ReferenceVideoSeconds: 8, Operation: "replace_element"})
	if edit.Amount == nil || *edit.Amount != 7.68 || !edit.Approx || edit.Basis != "720p ¥0.48/秒 × 16 秒（生成 8 秒 + 参考视频 8 秒）（生成时长随原视频估算）" {
		t.Fatalf("edit source quote = %+v", edit)
	}

	combinedOmittedInput := FromVideoQuote(map[string]any{
		"currency":              "CNY",
		"mode":                  "combined_seconds",
		"min_reference_seconds": 4,
		"rates": map[string]any{
			"720p": map[string]any{"output": 0.48},
		},
	})
	omittedRef := Quote(combinedOmittedInput, Target{Kind: "video", Resolution: "720p", Seconds: 5, ReferenceVideos: 1, ReferenceVideoSeconds: 2})
	if omittedRef.Amount == nil || *omittedRef.Amount != 4.32 || !omittedRef.Approx || omittedRef.Basis != "720p ¥0.48/秒 × 9 秒（生成 5 秒 + 参考视频 4 秒）" {
		t.Fatalf("combined omitted input quote = %+v", omittedRef)
	}

	combinedSplit := FromVideoQuote(map[string]any{
		"currency":              "CNY",
		"mode":                  "combined_seconds",
		"min_reference_seconds": 4,
		"rates": map[string]any{
			"720p": map[string]any{"output": 2, "reference_video": 0.5},
		},
	})
	splitRef := Quote(combinedSplit, Target{Kind: "video", Resolution: "720p", Seconds: 5, ReferenceVideos: 1, ReferenceVideoSeconds: 2})
	if splitRef.Amount == nil || *splitRef.Amount != 4.5 || !splitRef.Approx || splitRef.Basis != "720p ¥0.5/秒 × 9 秒（生成 5 秒 + 参考视频 4 秒）" {
		t.Fatalf("combined split input quote = %+v", splitRef)
	}

	prime := FromVideoQuote(map[string]any{
		"currency": "CNY",
		"mode":     "seconds",
		"rates": map[string]any{
			"720p": map[string]any{"output": 0.8, "reference_video": 0.48},
		},
	})
	primeRef := Quote(prime, Target{Kind: "video", Resolution: "720p", Seconds: 5, ReferenceVideos: 1, ReferenceVideoSeconds: 8})
	if primeRef.Amount == nil || *primeRef.Amount != 7.84 || !primeRef.Approx || primeRef.Basis != "720p 生成 ¥0.8/秒 × 5 秒 + 参考视频 8 秒 × ¥0.48/秒" {
		t.Fatalf("prime ref quote = %+v", primeRef)
	}

	freeInput := FromVideoQuote(map[string]any{
		"currency": "CNY",
		"mode":     "seconds",
		"rates": map[string]any{
			"720p": map[string]any{"output": 0.6, "reference_video": 0},
		},
	})
	freeQuote := Quote(freeInput, Target{Kind: "video", Resolution: "720p", Seconds: 5, ReferenceVideos: 1, ReferenceVideoSeconds: 4})
	if freeQuote.Amount == nil || *freeQuote.Amount != 3.0 || freeQuote.Approx || freeQuote.Basis != "720p ¥0.6/秒 × 5 秒" {
		t.Fatalf("zero-input reference video quote = %+v", freeQuote)
	}
	sourceOnly := Quote(freeInput, Target{Kind: "video", Resolution: "720p", SourceDurationSeconds: 7})
	if sourceOnly.Amount == nil || *sourceOnly.Amount != 4.2 || !sourceOnly.Approx || sourceOnly.Label != "约 ¥4.2" || sourceOnly.Basis != "720p ¥0.6/秒 × 7 秒（生成时长随原视频估算）" {
		t.Fatalf("source duration quote = %+v", sourceOnly)
	}
}

func TestMergeVideoQuoteFillsCombinedInputWithoutMutatingBase(t *testing.T) {
	base, ok := Normalize(json.RawMessage(`{"mode":"per_request","display_kind":"video","per_second_cny":{"720p":0.48}}`))
	if !ok {
		t.Fatal("base row did not normalize")
	}
	quote := FromVideoQuote(map[string]any{
		"currency": "CNY",
		"mode":     "combined_seconds",
		"rates":    map[string]any{"720p": map[string]any{"output": 0.48, "reference_video": 0.48}},
	})
	merged := MergeVideoQuote(base, quote)
	got := Quote(merged, Target{Kind: "video", Resolution: "720p", Seconds: 5, ReferenceVideos: 1, ReferenceVideoSeconds: 4})
	if got.Amount == nil || *got.Amount != 4.32 || !got.Approx {
		t.Fatalf("merged quote = %+v", got)
	}
	if base.VideoMode != "" || len(base.VideoInputPerSecond) != 0 {
		t.Fatalf("MergeVideoQuote mutated base table: %+v", base)
	}
}

func TestQuoteImageQualityLabels(t *testing.T) {
	table, ok := Normalize(json.RawMessage(`{
		"mode": "per_request",
		"display_kind": "image",
		"image_price_table": {
			"tier_mode": "resolution",
			"default_quality": "standard",
			"default_size": "1K",
			"output": {
				"standard": {"1K": 1.0, "2K": 2.0, "4K": 4.0, "8K": 8.0},
				"webpage": {"1K": 3.5, "2K": 3.8},
				"ecommerce_medium": {"1K": 3.0, "2K": 3.5}
			}
		}
	}`))
	if !ok {
		t.Fatal("image table did not normalize")
	}
	webpage := Quote(table, Target{Kind: "image", Size: "1K", Quality: "webpage"})
	if webpage.Amount == nil || *webpage.Amount != 3.5 || !strings.Contains(webpage.Basis, "网页设计") {
		t.Fatalf("webpage label/tier = %+v", webpage)
	}
	ecommerce := Quote(table, Target{Kind: "image", Size: "2K", Quality: "ecommerce_medium"})
	if ecommerce.Amount == nil || *ecommerce.Amount != 3.5 || !strings.Contains(ecommerce.Basis, "电商·中") {
		t.Fatalf("ecommerce label/tier = %+v", ecommerce)
	}
}
