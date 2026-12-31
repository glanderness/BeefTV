package operations

import (
	"encoding/json"
	"errors"
	"testing"

	"infinite-canvas/backend/internal/modelcatalog"
)

func TestGenerationEstimateForwardsDownloadAndEditCoverageFields(t *testing.T) {
	managed := true
	combined := map[string]any{
		"currency":              "CNY",
		"mode":                  "combined_seconds",
		"min_reference_seconds": 0,
		"rates": map[string]any{
			"720p": map[string]any{"output": 0.48, "reference_video": 0.48},
		},
	}
	catalog := modelcatalog.NewCatalogResponse(modelcatalog.CatalogSourceSystem, nil, []modelcatalog.PublicChannelCatalog{{
		ID: "beeftv",
		Models: []modelcatalog.PublicChannelModel{{
			ID: "happywan", ModelKey: "happywan", Capability: "video", Available: true, ManagedBeefTV: &managed,
			Pricing:      priceRow(t, `{"mode":"per_request","display_kind":"video","per_second_cny":{"720p":0.48}}`),
			VideoPricing: combined,
		}},
	}})
	probe := &serverEstimateProbe{estimateProbe: estimateProbe{catalog: &catalog}, err: errors.New("offline fallback")}
	got := EstimateGenerationCost(probe, []EstimateTarget{
		{
			ModelKey:              "beeftv::happywan",
			Kind:                  "video",
			Parameters:            map[string]string{"vquality": "720p", "seconds": "5"},
			ReferenceVideos:       1,
			ReferenceVideoSeconds: 4,
			Operation:             "replace_element",
		},
		{
			ModelKey:              "beeftv::happywan",
			Kind:                  "video",
			Parameters:            map[string]string{"vquality": "720p", "seconds": "-1"},
			ReferenceVideos:       1,
			ReferenceVideoSeconds: 8,
			SourceDurationSeconds: 8,
			Operation:             "replace_element",
		},
	})
	if probe.calls != 1 || len(probe.got.Targets) != 2 {
		t.Fatalf("server estimate call = %d targets=%+v", probe.calls, probe.got.Targets)
	}
	if probe.got.Targets[0].ReferenceVideoSeconds != 4 || probe.got.Targets[0].Operation != "replace_element" || probe.got.Targets[0].SourceDurationSeconds != 0 {
		t.Fatalf("first target not forwarded: %+v", probe.got.Targets[0])
	}
	if probe.got.Targets[1].SourceDurationSeconds != 8 || probe.got.Targets[1].Seconds != 0 || probe.got.Targets[1].Operation != "replace_element" {
		t.Fatalf("second target not forwarded: %+v", probe.got.Targets[1])
	}
	if !got.Items[0].Unavailable || got.Items[0].Amount != nil {
		t.Fatalf("offline official combined estimate must return Unavailable = %+v", got.Items[0])
	}
	if !got.Items[1].Unavailable || got.Items[1].Amount != nil {
		t.Fatalf("offline official source-duration estimate must return Unavailable = %+v", got.Items[1])
	}
}

func TestEstimateGenerationTargetsCarriesDurationsAndOperation(t *testing.T) {
	nodes := map[string]map[string]any{
		"source-video": {
			"id": "source-video", "type": "video",
			"metadata": map[string]any{"durationMs": float64(8000), "model": "beeftv::happywan"},
		},
		"edit-video": {
			"id": "edit-video", "type": "video",
			"metadata": map[string]any{"videoEditOperation": "replace_element", "seconds": "-1", "generatedFromNodeId": "source-video"},
		},
		"auto-video": {
			"id": "auto-video", "type": "video",
			"metadata": map[string]any{"videoOperation": "text_to_video", "seconds": "-1"},
		},
	}
	got := estimateGenerationTargets(nodes, []GenerationTarget{
		{
			NodeID:           "edit-video",
			Kind:             "video",
			ModelKey:         "beeftv::happywan",
			Parameters:       map[string]string{"seconds": "-1", "vquality": "720p"},
			Metadata:         map[string]any{"videoEditOperation": "replace_element"},
			ReferenceNodeIDs: []string{"source-video"},
			ExternalAssets:   []ExternalAssetTargetRef{{ID: "external:video", Kind: "video", DurationMs: 4000}},
		},
		{
			NodeID:     "auto-video",
			Kind:       "video",
			ModelKey:   "beeftv::happywan",
			Parameters: map[string]string{"seconds": "-1", "vquality": "720p"},
			Metadata:   map[string]any{"videoOperation": "text_to_video"},
		},
	})
	if len(got) != 2 {
		t.Fatalf("targets = %+v", got)
	}
	if got[0].Operation != "replace_element" || got[0].ReferenceVideos != 2 || got[0].ReferenceVideoSeconds != 12 || got[0].SourceDurationSeconds != 8 {
		t.Fatalf("edit target coverage fields wrong: %+v", got[0])
	}
	if got[1].Operation != "text_to_video" || got[1].SourceDurationSeconds != 0 {
		t.Fatalf("auto duration target must not inherit source duration: %+v", got[1])
	}
}

func TestGenerationEstimateOpValidatesCoverageFields(t *testing.T) {
	registry := &Registry{}
	registerGenerationEstimateOp(registry)
	op := registry.ops["generation.estimate"]
	probe := &estimateProbe{catalog: estimateCatalog(t)}
	for _, raw := range []string{
		`{"targets":[{"modelKey":"beeftv::minimax-h3","kind":"video","sourceDurationSeconds":-1}]}`,
		`{"targets":[{"modelKey":"beeftv::minimax-h3","kind":"video","referenceVideoSeconds":-1}]}`,
	} {
		if _, err := op.Handler(&Context{Domain: probe}, json.RawMessage(raw)); err == nil {
			t.Fatalf("invalid coverage target accepted: %s", raw)
		}
	}
	res, err := op.Handler(&Context{Domain: probe}, json.RawMessage(`{"targets":[{"modelKey":"beeftv::minimax-h3","kind":"video","parameters":{"vquality":"768p","seconds":"6"},"sourceDurationSeconds":6,"referenceVideoSeconds":3,"operation":"replace_element"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	_ = res.(GenerationEstimate)
}
