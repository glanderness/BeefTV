package modelcatalog

import "testing"

func TestSanitizeVideoRatioCoercesAdaptiveOnlyForFrameAdaptiveT2V(t *testing.T) {
	yes := true
	no := false
	frameAdaptive := &VideoCapabilityConfig{
		Ratios:             []string{"16:9", "9:16", "adaptive"},
		DefaultRatio:       "16:9",
		FrameRatioAdaptive: &yes,
	}
	freeAdaptive := &VideoCapabilityConfig{
		Ratios:             []string{"16:9", "9:16", "adaptive"},
		DefaultRatio:       "16:9",
		FrameRatioAdaptive: &no,
	}

	if got := frameAdaptive.SanitizeVideoRatio("adaptive", "768p", "text_to_video"); got != "16:9" {
		t.Fatalf("expected 16:9 for frame-adaptive T2V, got %q", got)
	}
	if got := frameAdaptive.SanitizeVideoRatio("adaptive", "768p", "image_to_video"); got != "adaptive" {
		t.Fatalf("expected adaptive preserved for I2V, got %q", got)
	}
	if got := frameAdaptive.SanitizeVideoRatio("adaptive", "768p", "reference_to_video"); got != "adaptive" {
		t.Fatalf("expected adaptive preserved for reference_to_video, got %q", got)
	}
	if got := freeAdaptive.SanitizeVideoRatio("adaptive", "768p", "text_to_video"); got != "adaptive" {
		t.Fatalf("expected adaptive preserved when frameRatioAdaptive=false, got %q", got)
	}

	defaultAdaptive := &VideoCapabilityConfig{
		Ratios:             []string{"adaptive", "9:16", "16:9"},
		DefaultRatio:       "adaptive",
		FrameRatioAdaptive: &yes,
	}
	if got := defaultAdaptive.SanitizeVideoRatio("adaptive", "768p", "text_to_video"); got != "9:16" {
		t.Fatalf("expected first non-adaptive ratio 9:16, got %q", got)
	}

	legacyLocked := &VideoCapabilityConfig{
		Ratios:              []string{"adaptive", "9:16", "16:9"},
		DefaultRatio:        "16:9",
		TaskTypeConstraints: true,
	}
	if got := legacyLocked.SanitizeVideoRatio("adaptive", "768p", "text_to_video"); got != "16:9" {
		t.Fatalf("expected legacy taskTypeConstraints lock to coerce adaptive to 16:9, got %q", got)
	}
	if got := legacyLocked.SanitizeVideoRatio("adaptive", "768p", "image_to_video"); got != "adaptive" {
		t.Fatalf("expected legacy taskTypeConstraints lock to preserve adaptive on I2V, got %q", got)
	}
}
