package generation

import (
	"testing"

	"infinite-canvas/backend/internal/modelcatalog"
)

func TestApplyDeclaredImageControlsSkipsAspectRatioWhenSizePresetsOwnRatio(t *testing.T) {
	profile := &ImageCapabilityConfig{
		Size: modelcatalog.ImageSizeConfig{
			Parameter: "size",
			Presets: []modelcatalog.ImageSizePreset{
				{Tier: "4k", Ratio: "16:9", Size: "5440x3060", Width: 5440, Height: 3060},
			},
		},
		Controls: map[string]modelcatalog.ImageControlSpec{
			"aspect_ratio":   {Type: "string", Enum: []any{"auto", "1:1", "16:9"}},
			"thinking_level": {Type: "string", Enum: []any{"minimal", "medium", "high"}},
		},
	}
	options := map[string]any{"size": "5440x3060"}
	applyDeclaredImageControls(profile, Config{
		ImageControls: map[string]any{
			"aspect_ratio":   "1:1",
			"thinking_level": "high",
		},
	}, options)

	if _, exists := options["aspect_ratio"]; exists {
		t.Fatalf("expected aspect_ratio to be suppressed when size presets own ratio, got %#v", options)
	}
	if got := options["thinking_level"]; got != "high" {
		t.Fatalf("expected thinking_level=high, got %#v", got)
	}
}

func TestApplyDeclaredImageControlsKeepsAspectRatioWhenNoSizePresets(t *testing.T) {
	profile := &ImageCapabilityConfig{
		Size: modelcatalog.ImageSizeConfig{
			Parameter: "none",
		},
		Controls: map[string]modelcatalog.ImageControlSpec{
			"aspect_ratio": {Type: "string", Enum: []any{"1:1", "16:9"}},
		},
	}
	options := map[string]any{}
	applyDeclaredImageControls(profile, Config{
		ImageControls: map[string]any{
			"aspect_ratio": "16:9",
		},
	}, options)

	if got := options["aspect_ratio"]; got != "16:9" {
		t.Fatalf("expected aspect_ratio=16:9 when size does not own ratio, got %#v", got)
	}
}

func TestApplyDeclaredImageControlsFillsDefaultsWhenEmpty(t *testing.T) {
	profile := &ImageCapabilityConfig{
		Size: modelcatalog.ImageSizeConfig{
			Parameter: "size",
			Values:    []string{"1K", "2K"},
			Default:   "1K",
		},
		Controls: map[string]modelcatalog.ImageControlSpec{
			"skill":     {Type: "string", Enum: []any{"ecommerce", "webpage"}, Default: "ecommerce"},
			"length":    {Type: "string", Enum: []any{"short", "medium", "long"}, Default: "medium", VisibleWhen: map[string]any{"skill": "ecommerce"}},
			"watermark": {Type: "boolean", Default: false},
		},
	}
	options := managedImageOptions(Input{
		Config: Config{
			Model:                 "kling-long-image-4.0",
			Size:                  "1K",
			TransparentBackground: "true",
			SeedreamMode:          "layers",
		},
		ImageCapability: profile,
	})
	if options["skill"] != "ecommerce" || options["length"] != "medium" || options["watermark"] != false {
		t.Fatalf("expected declared defaults skill=ecommerce, length=medium, watermark=false; got %#v", options)
	}
	if _, leaked := options["background"]; leaked {
		t.Fatalf("expected unsupported transparentBackground to be stripped, got %#v", options)
	}
	if _, leaked := options["layer_decomposition"]; leaked {
		t.Fatalf("expected non-seedream layer_decomposition to be stripped, got %#v", options)
	}

	// Explicit webpage skill must suppress ecommerce-only length default.
	webpageOpts := managedImageOptions(Input{
		Config: Config{
			Model:         "kling-long-image-4.0",
			Size:          "1K",
			ImageControls: map[string]any{"skill": "webpage"},
		},
		ImageCapability: profile,
	})
	if webpageOpts["skill"] != "webpage" {
		t.Fatalf("expected skill=webpage, got %#v", webpageOpts)
	}
	if _, leaked := webpageOpts["length"]; leaked {
		t.Fatalf("expected length to be omitted for webpage skill, got %#v", webpageOpts)
	}
}

func TestApplyDeclaredImageControlsDashScopeRewriteAndMutex(t *testing.T) {
	profile := &ImageCapabilityConfig{
		TransparentBackground: modelcatalog.VideoBooleanConfig{Supported: true, Default: false},
		Size:                  modelcatalog.ImageSizeConfig{Parameter: "size", Values: []string{"1024x1024", "2048x2048"}, Default: "1024x1024"},
		Controls: map[string]modelcatalog.ImageControlSpec{
			"consistent_edit":    {Type: "boolean", Default: false},
			"prompt_extend":      {Type: "boolean", Default: false},
			"prompt_extend_mode": {Type: "string", Enum: []any{"direct", "agent"}, Default: "direct", VisibleWhen: map[string]any{"prompt_extend": true}},
			"enable_thinking":    {Type: "boolean", Default: false, VisibleWhen: map[string]any{"prompt_extend": true}},
			"negative_prompt":    {Type: "string", MaxChars: 500},
		},
	}

	// prompt_extend=false hides prompt_extend_mode and enable_thinking.
	optsOff := managedImageOptions(Input{
		Config: Config{
			Model: "dashscope-image-sample",
			Size:  "1024x1024",
			ImageControls: map[string]any{
				"prompt_extend":      false,
				"prompt_extend_mode": "agent",
				"enable_thinking":    true,
				"negative_prompt":    "blurry",
			},
		},
		ImageCapability: profile,
	})
	if optsOff["prompt_extend"] != false {
		t.Fatalf("expected prompt_extend=false, got %#v", optsOff)
	}
	if _, leaked := optsOff["prompt_extend_mode"]; leaked {
		t.Fatalf("expected prompt_extend_mode suppressed when prompt_extend=false, got %#v", optsOff)
	}
	if _, leaked := optsOff["enable_thinking"]; leaked {
		t.Fatalf("expected enable_thinking suppressed when prompt_extend=false, got %#v", optsOff)
	}
	if optsOff["negative_prompt"] != "blurry" {
		t.Fatalf("expected negative_prompt=blurry, got %#v", optsOff)
	}

	// prompt_extend=true forwards mode and thinking; transparent background suppresses consistent_edit=true.
	optsOn := managedImageOptions(Input{
		Config: Config{
			Model:                 "dashscope-image-sample",
			Size:                  "2048x2048",
			TransparentBackground: "true",
			ImageControls: map[string]any{
				"prompt_extend":      true,
				"prompt_extend_mode": "agent",
				"enable_thinking":    false,
				"consistent_edit":    true,
			},
		},
		ImageCapability: profile,
	})
	if optsOn["prompt_extend"] != true || optsOn["prompt_extend_mode"] != "agent" || optsOn["enable_thinking"] != false {
		t.Fatalf("expected agent rewrite controls forwarded, got %#v", optsOn)
	}
	if _, leaked := optsOn["consistent_edit"]; leaked {
		t.Fatalf("expected consistent_edit=true suppressed when transparent background is enabled, got %#v", optsOn)
	}
}
