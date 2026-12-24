package operations

import (
	"encoding/json"
	"testing"

	"infinite-canvas/backend/internal/modelcatalog"
)

func TestConfigureImageControlsValidationClearAndMutex(t *testing.T) {
	minSeed := 0.0
	maxSeed := 2147483647.0
	stepSeed := 1.0
	catalog := modelcatalog.NewCatalogResponse(modelcatalog.CatalogSourceSystem, nil, []modelcatalog.PublicChannelCatalog{
		{
			ID: "ali",
			Models: []modelcatalog.PublicChannelModel{
				{
					ID:         "dashscope-image-sample",
					ModelKey:   "ali::dashscope-image-sample",
					Capability: "image",
					CapabilityConfig: map[string]any{
						"image": map[string]any{
							"size":                  map[string]any{"parameter": "size", "values": []string{"1024x1024", "2048x2048"}, "default": "1024x1024"},
							"transparentBackground": map[string]any{"supported": true, "default": false},
							"maxOutputs":            6,
							"controls": map[string]any{
								"consistent_edit":    map[string]any{"type": "boolean", "default": false},
								"prompt_extend":      map[string]any{"type": "boolean", "default": false},
								"prompt_extend_mode": map[string]any{"type": "string", "enum": []any{"direct", "agent"}, "default": "direct"},
								"enable_thinking":    map[string]any{"type": "boolean", "default": false},
								"negative_prompt":    map[string]any{"type": "string", "max_chars": 10},
								"seed":               map[string]any{"type": "integer", "min": minSeed, "max": maxSeed, "step": stepSeed},
							},
						},
					},
				},
			},
		},
	})
	baseProbe := configureFixture(t, "image")
	baseProbe.resolve = func(kind, selected string) (AssistantGenerationModel, error) {
		return AssistantGenerationModel{Display: "Ali Sample", ModelKey: "ali::dashscope-image-sample"}, nil
	}
	probe := &configureCatalogProbe{configureProbe: baseProbe, catalog: &catalog}
	ctx := &Context{UserID: "owner", Domain: probe}

	// Valid imageControls persist onto node metadata.
	raw, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "image", "expectedRevision": 4,
		"patch": map[string]any{
			"model": "ali::dashscope-image-sample",
			"imageControls": map[string]any{
				"prompt_extend":      true,
				"prompt_extend_mode": "agent",
				"consistent_edit":    true,
				"seed":               42,
			},
		},
	})
	res, err := opCanvasNodeConfigure(ctx, raw)
	if err != nil {
		t.Fatalf("expected valid imageControls to succeed, got %v", err)
	}
	meta := res.(map[string]any)["node"].(map[string]any)["metadata"].(map[string]any)
	controls := meta["imageControls"].(map[string]any)
	if controls["prompt_extend_mode"] != "agent" || controls["consistent_edit"] != true {
		t.Fatalf("unexpected imageControls persisted: %#v", controls)
	}

	// Enabling transparentBackground while node already has consistent_edit=true is rejected.
	rawConflictT, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "image", "expectedRevision": 5,
		"patch": map[string]any{"transparentBackground": "true"},
	})
	if _, err := opCanvasNodeConfigure(ctx, rawConflictT); err == nil {
		t.Fatal("expected transparentBackground=true to fail when consistent_edit=true")
	}

	// Single-key null deletes only seed while keeping other existing keys.
	rawClearSeed, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "image", "expectedRevision": 5,
		"patch": map[string]any{
			"imageControls": map[string]any{"seed": nil},
		},
	})
	resSeed, err := opCanvasNodeConfigure(ctx, rawClearSeed)
	if err != nil {
		t.Fatalf("expected single-key null clear to succeed, got %v", err)
	}
	metaSeed := resSeed.(map[string]any)["node"].(map[string]any)["metadata"].(map[string]any)
	afterSeed, ok := metaSeed["imageControls"].(map[string]any)
	if !ok || afterSeed["prompt_extend_mode"] != "agent" || afterSeed["consistent_edit"] != true {
		t.Fatalf("expected existing keys preserved after clearing seed, got %#v", metaSeed["imageControls"])
	}
	if _, hasSeed := afterSeed["seed"]; hasSeed {
		t.Fatalf("expected seed removed after single-key null clear, got %#v", afterSeed)
	}

	// Full null clears imageControls.
	rawClearAll, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "image", "expectedRevision": 6,
		"patch": map[string]any{"imageControls": nil},
	})
	resCleared, err := opCanvasNodeConfigure(ctx, rawClearAll)
	if err != nil {
		t.Fatalf("expected null clear to succeed, got %v", err)
	}
	metaCleared := resCleared.(map[string]any)["node"].(map[string]any)["metadata"].(map[string]any)
	if _, still := metaCleared["imageControls"]; still {
		t.Fatalf("expected imageControls cleared, got %#v", metaCleared["imageControls"])
	}

	// Invalid enum / whitespace-only string / unsupported key are rejected.
	for name, bad := range map[string]map[string]any{
		"bad_enum":   {"prompt_extend_mode": "unknown"},
		"empty_str":  {"negative_prompt": "   "},
		"bad_key":    {"not_supported": true},
		"long_str":   {"negative_prompt": "12345678901"},
		"bad_seed":   {"seed": -1},
		"bool_as_str": {"consistent_edit": "true"},
	} {
		rawBad, _ := json.Marshal(map[string]any{
			"canvasId": "c1", "nodeId": "n", "kind": "image", "expectedRevision": 7,
			"patch": map[string]any{"imageControls": bad},
		})
		if _, err := opCanvasNodeConfigure(ctx, rawBad); err == nil {
			t.Fatalf("expected %s to be rejected", name)
		}
	}

	// Shared resolveGenerationDraft (used by canvas.script.prepare) also enforces the mutex.
	rawDraft := map[string]json.RawMessage{
		"transparentBackground": json.RawMessage(`"true"`),
		"imageControls":         json.RawMessage(`{"consistent_edit":true}`),
	}
	if _, err := resolveGenerationDraft(ctx, "image", rawDraft, map[string]string{}); err == nil {
		t.Fatal("expected resolveGenerationDraft to reject transparentBackground + consistent_edit conflict")
	}

	// BuildGenerationTargetConfig forwards target.Metadata["imageControls"] into config["imageControls"].
	modelCfg := []byte(`{"channels":[{"id":"ali","name":"Ali","enabled":true,"models":["dashscope-image-sample"],"interfaceType":"openai-image","baseUrl":"https://dashscope.aliyuncs.com"}]}`)
	target := GenerationTarget{
		Kind:     "image",
		ModelKey: "ali::dashscope-image-sample",
		Parameters: map[string]string{
			"size": "1024x1024",
		},
		Metadata: map[string]any{
			"imageControls": map[string]any{
				"prompt_extend":      true,
				"prompt_extend_mode": "agent",
				"consistent_edit":    true,
			},
		},
	}
	cfg, err := BuildGenerationTargetConfig(modelCfg, target)
	if err != nil {
		t.Fatalf("BuildGenerationTargetConfig failed: %v", err)
	}
	forwarded, ok := cfg["imageControls"].(map[string]any)
	if !ok || forwarded["prompt_extend_mode"] != "agent" || forwarded["consistent_edit"] != true {
		t.Fatalf("expected imageControls forwarded into task config, got %#v", cfg["imageControls"])
	}
}
