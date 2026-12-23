package generation

import (
	"testing"

	"infinite-canvas/backend/internal/modelcatalog"
)

func TestManagedLegacyVideoInputSanitizesAdaptiveForEmptyOpT2V(t *testing.T) {
	yes := true
	profile := &modelcatalog.VideoCapabilityConfig{
		Ratios:             []string{"16:9", "9:16", "adaptive"},
		DefaultRatio:       "16:9",
		DefaultOperation:   "text_to_video",
		FrameRatioAdaptive: &yes,
		Operations:         []string{"text_to_video", "image_to_video"},
	}

	standalone := managedLegacyVideoInput(Input{
		Mode:   "video",
		Prompt: "sunset over the ocean",
		Config: Config{
			Model:    "adaptive-video",
			Size:     "adaptive",
			VQuality: "768p",
		},
		VideoCapability: profile,
		Metadata:        map[string]any{},
	})
	if standalone.AspectRatio != "16:9" {
		t.Fatalf("expected standalone T2V with empty op to coerce adaptive -> 16:9, got %q", standalone.AspectRatio)
	}

	withRef := managedLegacyVideoInput(Input{
		Mode:   "video",
		Prompt: "animate this frame",
		Config: Config{
			Model:    "adaptive-video",
			Size:     "adaptive",
			VQuality: "768p",
		},
		VideoCapability: profile,
		ReferenceImages: []Media{{ID: "img-1", URL: "https://example.com/frame.png"}},
		Metadata:        map[string]any{},
	})
	if withRef.AspectRatio != "adaptive" {
		t.Fatalf("expected I2V with image ref to preserve adaptive, got %q", withRef.AspectRatio)
	}
}
