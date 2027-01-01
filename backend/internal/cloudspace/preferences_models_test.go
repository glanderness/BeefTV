package cloudspace

import (
	"testing"

	"infinite-canvas/backend/internal/cloudsync"
)

func prefsStrPtr(s string) *string { return &s }

func TestValidateSafePreferencesModelsAndLocale(t *testing.T) {
	okPayload := cloudsync.SafePreferencesPayload{
		SchemaVersion: cloudsync.SafePreferencesSchemaVersion,
		Workspace: cloudsync.SafeWorkspacePreferences{
			Locale: "en",
		},
		Models: &cloudsync.SafeModelPreferences{
			DefaultModels: &cloudsync.SafeDefaultModels{
				VideoModel:       prefsStrPtr("beeftv::happywan"),
				AssistantModel:   prefsStrPtr(""),
				MediaReviewModel: prefsStrPtr("beeftv::qwen3.8-omni-flash"),
			},
			PinnedModels: []string{"beeftv::happywan", "beeftv::happywan", "beeftv::seedance-2.5"},
		},
	}
	if err := validateSafePreferences(&okPayload); err != nil {
		t.Fatalf("expected valid payload, got %v", err)
	}
	if len(okPayload.Models.PinnedModels) != 2 {
		t.Fatalf("expected deduped pinned models, got %v", okPayload.Models.PinnedModels)
	}

	badLocale := cloudsync.SafePreferencesPayload{
		SchemaVersion: cloudsync.SafePreferencesSchemaVersion,
		Workspace:     cloudsync.SafeWorkspacePreferences{Locale: "fr-FR"},
	}
	if err := validateSafePreferences(&badLocale); err == nil {
		t.Fatal("expected unsupported locale error")
	}

	badBYOK := cloudsync.SafePreferencesPayload{
		SchemaVersion: cloudsync.SafePreferencesSchemaVersion,
		Models: &cloudsync.SafeModelPreferences{
			DefaultModels: &cloudsync.SafeDefaultModels{
				VideoModel: prefsStrPtr("openai-custom::gpt-secret"),
			},
		},
	}
	if err := validateSafePreferences(&badBYOK); err == nil {
		t.Fatal("expected BYOK model key to be rejected")
	}

	badPin := cloudsync.SafePreferencesPayload{
		SchemaVersion: cloudsync.SafePreferencesSchemaVersion,
		Models: &cloudsync.SafeModelPreferences{
			PinnedModels: []string{"byok::my-model"},
		},
	}
	if err := validateSafePreferences(&badPin); err == nil {
		t.Fatal("expected BYOK pinned model to be rejected")
	}

	emptyPins := cloudsync.SafePreferencesPayload{
		SchemaVersion: cloudsync.SafePreferencesSchemaVersion,
		Models: &cloudsync.SafeModelPreferences{
			PinnedModels: []string{},
			HiddenModels: []string{},
		},
	}
	if err := validateSafePreferences(&emptyPins); err != nil {
		t.Fatalf("expected empty pin lists to be valid, got %v", err)
	}
	if emptyPins.Models.PinnedModels == nil || len(emptyPins.Models.PinnedModels) != 0 {
		t.Fatalf("expected non-nil empty pinnedModels slice, got %#v", emptyPins.Models.PinnedModels)
	}
	if emptyPins.Models.HiddenModels == nil || len(emptyPins.Models.HiddenModels) != 0 {
		t.Fatalf("expected non-nil empty hiddenModels slice, got %#v", emptyPins.Models.HiddenModels)
	}
	if cloned := cloneStringSlice([]string{}); cloned == nil || len(cloned) != 0 {
		t.Fatalf("cloneStringSlice([]string{}) = %#v, want non-nil empty slice", cloned)
	}
	if clonedNil := cloneStringSlice(nil); clonedNil != nil {
		t.Fatalf("cloneStringSlice(nil) = %#v, want nil", clonedNil)
	}
}
