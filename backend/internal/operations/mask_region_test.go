package operations

import (
	"encoding/json"
	"testing"

	"infinite-canvas/backend/internal/modelcatalog"
)

func TestMaskRegionConfigureValidationAndMutualExclusion(t *testing.T) {
	// 1. Valid maskRegion normalizes to 4 decimal places.
	got, err := normalizeImageMaskRegionPatch(json.RawMessage(`{"x":0.123456,"y":0.05,"width":0.4,"height":0.3,"featherPx":12}`))
	if err != nil {
		t.Fatalf("expected valid maskRegion, got %v", err)
	}
	if got["x"] != 0.1235 || got["width"] != 0.4 || got["featherPx"] != 12.0 {
		t.Fatalf("unexpected normalized maskRegion: %#v", got)
	}

	// 2. Tiny rounding overhang <= 1.001 clamps cleanly to 1.0.
	clamped, err := normalizeImageMaskRegionPatch(json.RawMessage(`{"x":0.6,"y":0.5,"width":0.4005,"height":0.5005}`))
	if err != nil {
		t.Fatalf("expected slight float overhang to clamp, got %v", err)
	}
	if clamped["width"] != 0.4 || clamped["height"] != 0.5 {
		t.Fatalf("expected clamped dimensions 0.4x0.5, got %#v", clamped)
	}

	// 3. Out-of-bounds or too-small boxes fail fast.
	for _, bad := range []string{
		`{"x":-0.1,"y":0,"width":0.5,"height":0.5}`,
		`{"x":0.8,"y":0,"width":0.5,"height":0.5}`,
		`{"x":0.1,"y":0.1,"width":0.001,"height":0.2}`,
		`{"x":0.9905,"y":0.1,"width":0.01,"height":0.2}`,
		`{"x":0.1,"y":0.1,"width":0.2,"height":0.2,"feather":8}`,
		`{"x":0.1,"y":0.1,"width":0.2,"height":0.2,"featherPx":80}`,
		`{"x":0.1,"y":0.1}`,
	} {
		if _, err := normalizeImageMaskRegionPatch(json.RawMessage(bad)); err == nil {
			t.Fatalf("expected invalid maskRegion %s to fail", bad)
		}
	}

	// 4. Mutual exclusion with seedreamMode=layers.
	node := map[string]any{"type": "image", "metadata": map[string]any{"seedreamMode": "layers"}}
	if err := validateImageMaskRegionMutualExclusion(node, map[string]any{"maskRegion": got}); err == nil {
		t.Fatalf("expected maskRegion + seedreamMode=layers to be rejected")
	}
	if err := validateImageMaskRegionMutualExclusion(node, map[string]any{"maskRegion": nil}); err != nil {
		t.Fatalf("expected clearing maskRegion with null to be allowed, got %v", err)
	}
}

func TestApplyProductionMaskRegionMetadataRouting(t *testing.T) {
	target := GenerationTarget{
		NodeID:   "n1",
		Kind:     "image",
		ModelKey: "beeftv::nano-banana-3",
		Metadata: map[string]any{"maskRegion": map[string]any{"x": 0.1, "y": 0.1, "width": 0.4, "height": 0.3}},
	}

	// Non-native-mask model (nano-banana-3) -> stamps local-composite.
	inputLocal := map[string]any{"metadata": map[string]any{"maskRegion": target.Metadata["maskRegion"]}}
	cfgLocal := map[string]any{
		"model": "nano-banana-3",
		"capabilityConfig": &modelcatalog.ModelCapabilityConfig{
			Image: &modelcatalog.ImageCapabilityConfig{
				References: modelcatalog.ImageReferenceConfig{MaxImages: 14, MaskSupported: false},
			},
		},
	}
	ApplyProductionMaskRegionMetadata(inputLocal, cfgLocal, target)
	if inputLocal["metadata"].(map[string]any)["maskEditMode"] != "local-composite" {
		t.Fatalf("expected local-composite for nano-banana-3, got %#v", inputLocal["metadata"])
	}

	// Native-mask model (gpt-image-2.6) -> stays on provider-mask (no local-composite stamp).
	inputNative := map[string]any{"metadata": map[string]any{"maskRegion": target.Metadata["maskRegion"]}}
	cfgNative := map[string]any{
		"model": "gpt-image-2.6",
		"capabilityConfig": &modelcatalog.ModelCapabilityConfig{
			Image: &modelcatalog.ImageCapabilityConfig{
				References: modelcatalog.ImageReferenceConfig{MaxImages: 16, MaskSupported: true},
			},
		},
	}
	ApplyProductionMaskRegionMetadata(inputNative, cfgNative, target)
	if inputNative["metadata"].(map[string]any)["maskEditMode"] != nil {
		t.Fatalf("expected native provider-mask without maskEditMode for gpt-image-2.6, got %#v", inputNative["metadata"])
	}

	// Raw map capabilityConfig.image omitting maskSupported must NOT fall through to openai-image default (true).
	inputMapOmitted := map[string]any{"metadata": map[string]any{"maskRegion": target.Metadata["maskRegion"]}}
	cfgMapOmitted := map[string]any{
		"model":         "nano-banana-3",
		"interfaceType": "openai-image",
		"capabilityConfig": map[string]any{
			"image": map[string]any{
				"references": map[string]any{"maxImages": 14},
			},
		},
	}
	ApplyProductionMaskRegionMetadata(inputMapOmitted, cfgMapOmitted, target)
	if inputMapOmitted["metadata"].(map[string]any)["maskEditMode"] != "local-composite" {
		t.Fatalf("expected omitted maskSupported in map capabilityConfig to stamp local-composite, got %#v", inputMapOmitted["metadata"])
	}
}
