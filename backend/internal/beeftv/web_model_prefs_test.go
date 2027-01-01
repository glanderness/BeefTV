package beeftv

import (
	"testing"
)

func TestApplyWebModelPreferencesOverlaysDefaultsAndPins(t *testing.T) {
	models := []CatalogModel{
		{ID: "deepseek-v4.1-flash", SupportedEndpointTypes: []string{"openai"}},
		{ID: "claude-sonnet-4-6", SupportedEndpointTypes: []string{"anthropic"}},
		{ID: "qwen3.8-omni-flash", SupportedEndpointTypes: []string{"openai"}, InputModalities: []string{"text", "image", "video", "audio"}},
		{ID: "happywan", ModelType: "video"},
		{ID: "seedream-5.5", ModelType: "image"},
	}
	cfg := map[string]any{
		"assistantModel":   "beeftv::deepseek-v4.1-flash",
		"mediaReviewModel": "beeftv::qwen3.8-omni-flash",
	}
	prefs := &WebModelPreferences{
		DefaultModels: &WebDefaultModels{
			AssistantModel:   strPtr("beeftv::claude-sonnet-4-6"),
			MediaReviewModel: strPtr(""),
			VideoModel:       strPtr("beeftv::happywan"),
			ImageModel:       strPtr("beeftv::removed-model"),
		},
		PinnedModels: []string{"beeftv::happywan", "custom::secret", "beeftv::removed-model", "beeftv::happywan"},
		HiddenModels: []string{"beeftv::seedream-5.5"},
	}

	applyWebModelPreferences(cfg, models, prefs)

	if got := cfg["assistantModel"]; got != "beeftv::claude-sonnet-4-6" {
		t.Fatalf("assistantModel = %v, want beeftv::claude-sonnet-4-6", got)
	}
	if got := cfg["mediaReviewModel"]; got != "" {
		t.Fatalf("mediaReviewModel = %v, want empty string (explicit disable)", got)
	}
	if got := cfg["videoModel"]; got != "beeftv::happywan" {
		t.Fatalf("videoModel = %v, want beeftv::happywan", got)
	}
	if _, exists := cfg["imageModel"]; exists {
		t.Fatalf("stale imageModel should not be applied: %v", cfg["imageModel"])
	}
	userPrefs, ok := cfg["userModelPreferences"].(map[string]any)
	if !ok {
		t.Fatalf("userModelPreferences missing: %+v", cfg)
	}
	pinned, _ := userPrefs["pinnedModels"].([]string)
	if len(pinned) != 1 || pinned[0] != "beeftv::happywan" {
		t.Fatalf("pinnedModels = %v, want [beeftv::happywan]", pinned)
	}
	hidden, _ := userPrefs["hiddenModels"].([]string)
	if len(hidden) != 1 || hidden[0] != "beeftv::seedream-5.5" {
		t.Fatalf("hiddenModels = %v, want [beeftv::seedream-5.5]", hidden)
	}

	// Unpinning the last model must emit an explicit empty pinnedModels slice
	// so reloads/other devices clear their cached pin state.
	emptyCfg := map[string]any{}
	applyWebModelPreferences(emptyCfg, models, &WebModelPreferences{
		PinnedModels: []string{},
		HiddenModels: []string{},
	})
	emptyPrefs, ok := emptyCfg["userModelPreferences"].(map[string]any)
	if !ok {
		t.Fatalf("expected userModelPreferences for explicit empty lists, got %+v", emptyCfg)
	}
	if emptyPinned, ok := emptyPrefs["pinnedModels"].([]string); !ok || emptyPinned == nil || len(emptyPinned) != 0 {
		t.Fatalf("expected non-nil empty pinnedModels slice, got %#v", emptyPrefs["pinnedModels"])
	}
}
