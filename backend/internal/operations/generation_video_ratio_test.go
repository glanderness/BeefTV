package operations

import (
	"testing"

	"infinite-canvas/backend/internal/modelcatalog"
)

type adaptiveRatioTestDomain struct {
	unusedDomain
	catalog *modelcatalog.CatalogResponse
}

func (d adaptiveRatioTestDomain) AgentModelCatalog() (*modelcatalog.CatalogResponse, error) {
	return d.catalog, nil
}

func TestStandaloneT2VEmptyOpCoercesAdaptiveRatio(t *testing.T) {
	declared := true
	catalog := modelcatalog.NewCatalogResponse(modelcatalog.CatalogSourceSystem, nil, []modelcatalog.PublicChannelCatalog{
		{
			ID: "beeftv",
			Models: []modelcatalog.PublicChannelModel{
				{
					ID:                 "adaptive-video",
					ModelKey:           "beeftv::adaptive-video",
					Capability:         "video",
					CapabilityDeclared: &declared,
					CapabilityConfig: map[string]any{
						"video": map[string]any{
							"ratios":             []string{"16:9", "9:16", "adaptive"},
							"defaultRatio":       "16:9",
							"defaultOperation":   "text_to_video",
							"frameRatioAdaptive": true,
							"operations":         []string{"text_to_video", "image_to_video"},
						},
					},
				},
			},
		},
	})
	domain := adaptiveRatioTestDomain{catalog: &catalog}

	// Proposal target params with empty videoEditOperation and no refs -> 16:9
	t2vParams := buildProposalTargetParams(domain, "beeftv::adaptive-video", map[string]any{
		"size":     "adaptive",
		"vquality": "768p",
	}, false)
	if t2vParams["size"] != "16:9" {
		t.Fatalf("expected buildProposalTargetParams to coerce standalone adaptive -> 16:9, got %q", t2vParams["size"])
	}

	// Proposal target params with media refs -> preserve adaptive
	i2vParams := buildProposalTargetParams(domain, "beeftv::adaptive-video", map[string]any{
		"size":     "adaptive",
		"vquality": "768p",
	}, true)
	if i2vParams["size"] != "adaptive" {
		t.Fatalf("expected buildProposalTargetParams to preserve adaptive with media refs, got %q", i2vParams["size"])
	}

	// reconcileCanvasVideoTarget with empty storedOp and zero refs -> 16:9
	params := map[string]string{"size": "adaptive", "vquality": "768p"}
	meta := map[string]any{"size": "adaptive", "vquality": "768p"}
	graph := newGenerationDependencyGraph(map[string]any{}, map[string]map[string]any{})
	updatedMeta, err := reconcileCanvasVideoTarget(domain, "beeftv::adaptive-video", nil, nil, graph, meta, params, meta)
	if err != nil {
		t.Fatalf("reconcileCanvasVideoTarget: %v", err)
	}
	if params["size"] != "16:9" || updatedMeta["size"] != "16:9" {
		t.Fatalf("expected reconcileCanvasVideoTarget to coerce standalone adaptive -> 16:9, got params=%q meta=%v", params["size"], updatedMeta["size"])
	}
}
