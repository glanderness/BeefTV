package operations

import (
	"encoding/json"
	"testing"

	"infinite-canvas/backend/internal/modelcatalog"
)

func TestResolveGenerationDraftVideoDraftValidationAndClear(t *testing.T) {
	catalog := modelcatalog.NewCatalogResponse(modelcatalog.CatalogSourceSystem, nil, []modelcatalog.PublicChannelCatalog{
		{
			ID: "beeftv",
			Models: []modelcatalog.PublicChannelModel{
				{
					ID:         "draft-supported",
					ModelKey:   "beeftv::draft-supported",
					Capability: "video",
					CapabilityConfig: map[string]any{
						"video": map[string]any{
							"draft": map[string]any{"supported": true, "default": false},
						},
					},
				},
				{
					ID:         "draft-unsupported",
					ModelKey:   "beeftv::draft-unsupported",
					Capability: "video",
					CapabilityConfig: map[string]any{
						"video": map[string]any{
							"draft": map[string]any{"supported": false, "default": false},
						},
					},
				},
			},
		},
	})
	makeCtx := func(modelKey string) *Context {
		base := configureFixture(t, "video")
		base.resolve = func(kind, selected string) (AssistantGenerationModel, error) {
			return AssistantGenerationModel{Display: modelKey, ModelKey: modelKey}, nil
		}
		return &Context{UserID: "owner", Domain: &configureCatalogProbe{configureProbe: base, catalog: &catalog}}
	}

	// Reject draft=true when model declares draft.supported=false.
	if _, err := resolveGenerationDraft(makeCtx("beeftv::draft-unsupported"), "video", map[string]json.RawMessage{
		"model": json.RawMessage(`"beeftv::draft-unsupported"`),
		"draft": json.RawMessage(`"true"`),
	}, nil); err == nil || AsError(err).Reason != "invalid_parameter" {
		t.Fatalf("expected invalid_parameter for unsupported draft model, got %v", err)
	}

	// Accept draft=true and videoDraftTaskId when supported.
	patch, err := resolveGenerationDraft(makeCtx("beeftv::draft-supported"), "video", map[string]json.RawMessage{
		"model":            json.RawMessage(`"beeftv::draft-supported"`),
		"draft":            json.RawMessage(`"true"`),
		"videoDraftTaskId": json.RawMessage(`"cgt-123"`),
	}, nil)
	if err != nil {
		t.Fatalf("expected draft=true to succeed for supported model: %v", err)
	}
	if patch["draft"] != "true" || patch["videoDraftTaskId"] != "cgt-123" {
		t.Fatalf("unexpected patch: %+v", patch)
	}

	// Clear videoDraftTaskId on empty string.
	cleared, err := resolveGenerationDraft(makeCtx("beeftv::draft-supported"), "video", map[string]json.RawMessage{
		"videoDraftTaskId": json.RawMessage(`""`),
	}, nil)
	if err != nil {
		t.Fatalf("clearing videoDraftTaskId failed: %v", err)
	}
	if val, exists := cleared["videoDraftTaskId"]; !exists || val != nil {
		t.Fatalf("expected videoDraftTaskId=nil on empty string, got exists=%v val=%v", exists, val)
	}

	// Reject draft=true with vquality=1080p; accept with vquality=480p.
	if _, err := resolveGenerationDraft(makeCtx("beeftv::draft-supported"), "video", map[string]json.RawMessage{
		"model":    json.RawMessage(`"beeftv::draft-supported"`),
		"draft":    json.RawMessage(`"true"`),
		"vquality": json.RawMessage(`"1080p"`),
	}, nil); err == nil || AsError(err).Reason != "invalid_parameter" {
		t.Fatalf("expected invalid_parameter for draft=true + vquality=1080p, got %v", err)
	}
	ok480, err := resolveGenerationDraft(makeCtx("beeftv::draft-supported"), "video", map[string]json.RawMessage{
		"model":    json.RawMessage(`"beeftv::draft-supported"`),
		"draft":    json.RawMessage(`"true"`),
		"vquality": json.RawMessage(`"480p"`),
	}, nil)
	if err != nil || ok480["draft"] != "true" || ok480["vquality"] != "480p" {
		t.Fatalf("expected draft=true + vquality=480p to pass, got patch=%+v err=%v", ok480, err)
	}

	// Existing base draft=true switching to unsupported model must fail validation in resolveGenerationDraft.
	if _, err := resolveGenerationDraft(makeCtx("beeftv::draft-unsupported"), "video", map[string]json.RawMessage{
		"model": json.RawMessage(`"beeftv::draft-unsupported"`),
	}, map[string]string{"draft": "true"}); err == nil || AsError(err).Reason != "invalid_parameter" {
		t.Fatalf("expected invalid_parameter when base has draft=true and model does not support draft, got %v", err)
	}
}
