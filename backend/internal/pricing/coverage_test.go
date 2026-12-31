package pricing

import "testing"

func TestFromVideoQuoteCombinedSeconds(t *testing.T) {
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
	if combined.PerSecond["720p"] != 0.48 || combined.VideoInputPerSecond["720p"] != 0.48 {
		t.Fatalf("combined_seconds rates mismatch: %+v", combined)
	}
}
