package handler

import (
	"strings"
	"testing"
)

func TestBuildDecisionCardSignalValueValidatesWidgetFields(t *testing.T) {
	longSummary := strings.Repeat("算", 300)
	longErr := strings.Repeat("错", 350)

	got := buildDecisionCardSignalValue("dc_1234", "submit", map[string]any{
		"widgetData":    map[string]any{"episodes": 12, "total": 230.4},
		"widgetSummary": "  " + longSummary + "  ",
		"widgetError":   "  " + longErr + "  ",
		"note":          "确认方案",
		"malicious":     "should-be-dropped",
	})

	if _, leaked := got["malicious"]; leaked {
		t.Fatalf("unexpected non-allowlisted field forwarded: %+v", got)
	}
	if got["widgetData"] == nil {
		t.Fatalf("expected widgetData to be forwarded")
	}
	if summary, ok := got["widgetSummary"].(string); !ok || len([]rune(summary)) != 240 {
		t.Fatalf("expected widgetSummary trimmed to 240 runes, got %q (%d)", summary, len([]rune(summary)))
	}
	if errText, ok := got["widgetError"].(string); !ok || len([]rune(errText)) != 300 {
		t.Fatalf("expected widgetError trimmed to 300 runes, got %q (%d)", errText, len([]rune(errText)))
	}

	// Non-string widgetSummary / widgetError are safely dropped.
	bad := buildDecisionCardSignalValue("dc_5678", "submit", map[string]any{
		"widgetSummary": 12345,
		"widgetError":   map[string]any{"nested": true},
	})
	if _, exists := bad["widgetSummary"]; exists {
		t.Fatalf("non-string widgetSummary should not be forwarded")
	}
	if _, exists := bad["widgetError"]; exists {
		t.Fatalf("non-string widgetError should not be forwarded")
	}
}
