package operations

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/pricing"
)

func dynamicRangeCatalog() *modelcatalog.CatalogResponse {
	declared := true
	response := modelcatalog.NewCatalogResponse(modelcatalog.CatalogSourceSystem, nil, []modelcatalog.PublicChannelCatalog{
		{
			ID: "beeftv",
			Models: []modelcatalog.PublicChannelModel{
				{
					ID:                 "happywan-prime",
					ModelKey:           "happywan-prime",
					Capability:         "video",
					CapabilityDeclared: &declared,
					CapabilityConfig: map[string]any{
						"video": map[string]any{
							"resolutions":       []any{"480p", "720p", "1080p", "4k"},
							"defaultResolution": "720p",
							"ratios":            []any{"adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"},
							"defaultRatio":      "16:9",
							"operations":        []any{"text_to_video", "image_to_video", "reference_to_video", "extend", "inpaint"},
							"defaultOperation":  "text_to_video",
							"controls": map[string]any{
								"dynamicRange":            []any{"sdr", "hdr"},
								"dynamicRangeResolutions": []any{"4k"},
								"fourKRatios":             []any{"UHD", "DCI"},
							},
						},
					},
				},
				{
					ID:                 "kling-4.0",
					ModelKey:           "kling-4.0",
					Capability:         "video",
					CapabilityDeclared: &declared,
					Pricing: &pricing.Table{
						Mode:         "per_request",
						Kind:         "video",
						PerSecond:    map[string]float64{"1080p": 1.2, "4k": 2.4},
						HDRPerSecond: map[string]float64{"1080p": 0.3, "4k": 0.6},
					},
					CapabilityConfig: map[string]any{
						"video": map[string]any{
							"resolutions":       []any{"1080p", "4k"},
							"defaultResolution": "1080p",
							"ratios":            []any{"16:9", "9:16", "1:1"},
							"defaultRatio":      "16:9",
							"operations":        []any{"text_to_video", "image_to_video", "reference_to_video"},
							"defaultOperation":  "text_to_video",
							"controls": map[string]any{
								"dynamicRange":            []any{"sdr", "hdr"},
								"dynamicRangeResolutions": []any{"1080p", "4k"},
							},
						},
					},
				},
				{
					ID:                 "happywan",
					ModelKey:           "happywan",
					Capability:         "video",
					CapabilityDeclared: &declared,
					CapabilityConfig: map[string]any{
						"video": map[string]any{
							"resolutions":       []any{"480p", "720p", "1080p"},
							"defaultResolution": "720p",
							"ratios":            []any{"adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"},
							"defaultRatio":      "16:9",
							"operations":        []any{"text_to_video", "image_to_video", "reference_to_video"},
							"defaultOperation":  "text_to_video",
						},
					},
				},
			},
		},
	})
	return &response
}

func TestDynamicRangeAndFourKRatioConfigureValidationAndProposalSanitization(t *testing.T) {
	newProbe := func(modelKey string, extraMeta map[string]any) *configureCatalogProbe {
		meta := map[string]any{"model": modelKey, "prompt": "雪山湖面落日航拍", "vquality": "720p"}
		for k, v := range extraMeta {
			meta[k] = v
		}
		probe := &configureCatalogProbe{
			configureProbe: &configureProbe{
				proposeProbe: proposeProbe{
					doc: proposeCanvas(t, []map[string]any{{"id": "n", "type": "video", "title": "镜头 1", "metadata": meta}}),
				},
			},
			catalog: dynamicRangeCatalog(),
		}
		probe.resolve = func(kind, selected string) (AssistantGenerationModel, error) {
			switch selected {
			case "happywan-prime", "beeftv::happywan-prime":
				return AssistantGenerationModel{Display: "HappyWan Prime", ModelKey: "beeftv::happywan-prime", Revision: 1}, nil
			case "happywan", "beeftv::happywan":
				return AssistantGenerationModel{Display: "HappyWan", ModelKey: "beeftv::happywan", Revision: 1}, nil
			case "kling-4.0", "beeftv::kling-4.0":
				return AssistantGenerationModel{Display: "Kling 4.0", ModelKey: "beeftv::kling-4.0", Revision: 1}, nil
			default:
				t.Fatalf("unexpected model lookup kind=%s selected=%s", kind, selected)
				return AssistantGenerationModel{}, nil
			}
		}
		return probe
	}

	// 1) Setting 4k + HDR + UHD succeeds, normalizes to lowercase "hdr", and appears in proposal parameters.
	p := newProbe("beeftv::happywan-prime", nil)
	raw, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "video", "expectedRevision": 4,
		"patch": map[string]any{"vquality": "4k", "videoDynamicRange": " HDR ", "size": "UHD"},
	})
	res, err := opCanvasNodeConfigure(&Context{UserID: "owner", Domain: p}, raw)
	if err != nil {
		t.Fatalf("configure 4k hdr uhd: %v", err)
	}
	meta := res.(map[string]any)["node"].(map[string]any)["metadata"].(map[string]any)
	if meta["videoDynamicRange"] != "hdr" || meta["vquality"] != "4k" || meta["size"] != "UHD" {
		t.Fatalf("unexpected configured metadata: %#v", meta)
	}
	proposal, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: p}, json.RawMessage(`{"canvasId":"c1","nodeIds":["n"],"kind":"video"}`))
	if err != nil {
		t.Fatalf("propose 4k hdr: %v", err)
	}
	params := proposal.(map[string]any)["targets"].([]map[string]any)[0]["parameters"].(map[string]string)
	if params["videoDynamicRange"] != "hdr" {
		t.Fatalf("expected proposal parameters.videoDynamicRange=hdr, got %#v", params)
	}

	// 2) Downgrading resolution from 4k to 1080p WITHOUT explicit size resets BOTH videoDynamicRange AND UHD ratio.
	raw, _ = json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "video", "expectedRevision": 5,
		"patch": map[string]any{"vquality": "1080p"},
	})
	downRes, err := opCanvasNodeConfigure(&Context{UserID: "owner", Domain: p}, raw)
	if err != nil {
		t.Fatalf("downgrade resolution: %v", err)
	}
	downMeta := downRes.(map[string]any)["node"].(map[string]any)["metadata"].(map[string]any)
	if downMeta["videoDynamicRange"] != "sdr" {
		t.Fatalf("expected videoDynamicRange reset to sdr on 1080p, got %#v", downMeta["videoDynamicRange"])
	}
	if downMeta["size"] != "16:9" {
		t.Fatalf("expected UHD reset to 16:9 on 1080p downgrade, got %#v", downMeta["size"])
	}

	// 3) Requesting HDR on 720p is rejected with invalid_parameter.
	badRes := newProbe("beeftv::happywan-prime", map[string]any{"vquality": "720p"})
	raw, _ = json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "video", "expectedRevision": 4,
		"patch": map[string]any{"videoDynamicRange": "hdr"},
	})
	if _, err := opCanvasNodeConfigure(&Context{UserID: "owner", Domain: badRes}, raw); err == nil {
		t.Fatal("expected HDR at 720p rejected")
	} else if !strings.Contains(err.Error(), "HDR") {
		t.Fatalf("expected HDR error message, got %v", err)
	}

	// 4) Requesting UHD ratio at 1080p is rejected.
	badRatio := newProbe("beeftv::happywan-prime", map[string]any{"vquality": "1080p"})
	raw, _ = json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "video", "expectedRevision": 4,
		"patch": map[string]any{"size": "UHD"},
	})
	if _, err := opCanvasNodeConfigure(&Context{UserID: "owner", Domain: badRatio}, raw); err == nil {
		t.Fatal("expected UHD ratio at 1080p rejected")
	}

	// 5) Requesting HDR on standard happywan is rejected.
	stdModel := newProbe("beeftv::happywan", map[string]any{"vquality": "1080p"})
	raw, _ = json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "video", "expectedRevision": 4,
		"patch": map[string]any{"videoDynamicRange": "hdr"},
	})
	if _, err := opCanvasNodeConfigure(&Context{UserID: "owner", Domain: stdModel}, raw); err == nil {
		t.Fatal("expected HDR on standard happywan rejected")
	}

	// 6) Switching model from happywan-prime (4k HDR UHD) to happywan (1080p) resets videoDynamicRange AND UHD ratio.
	modelSwitch := newProbe("beeftv::happywan-prime", map[string]any{"vquality": "4k", "size": "UHD", "videoDynamicRange": "hdr"})
	raw, _ = json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "video", "expectedRevision": 4,
		"patch": map[string]any{"model": "happywan", "vquality": "1080p"},
	})
	switchRes, err := opCanvasNodeConfigure(&Context{UserID: "owner", Domain: modelSwitch}, raw)
	if err != nil {
		t.Fatalf("switch model: %v", err)
	}
	switchMeta := switchRes.(map[string]any)["node"].(map[string]any)["metadata"].(map[string]any)
	if switchMeta["videoDynamicRange"] != "sdr" || switchMeta["size"] != "16:9" {
		t.Fatalf("expected model switch to reset videoDynamicRange=sdr and size=16:9, got %#v", switchMeta)
	}

	// 6b) Switching to kling-4.0 (4k, no fourKRatios) also resets UHD to 16:9.
	klingSwitch := newProbe("beeftv::happywan-prime", map[string]any{"vquality": "4k", "size": "DCI", "videoDynamicRange": "hdr"})
	raw, _ = json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "video", "expectedRevision": 4,
		"patch": map[string]any{"model": "kling-4.0", "vquality": "4k"},
	})
	klingSwitchRes, err := opCanvasNodeConfigure(&Context{UserID: "owner", Domain: klingSwitch}, raw)
	if err != nil {
		t.Fatalf("switch to kling-4.0: %v", err)
	}
	klingSwitchMeta := klingSwitchRes.(map[string]any)["node"].(map[string]any)["metadata"].(map[string]any)
	if klingSwitchMeta["size"] != "16:9" || klingSwitchMeta["videoDynamicRange"] != "sdr" {
		t.Fatalf("expected kling-4.0 switch to reset size=16:9 and hdr=sdr, got %#v", klingSwitchMeta)
	}

	// 6c) Changing videoEditOperation to image_to_video resets stale UHD, and explicit UHD+image_to_video is rejected.
	opSwitch := newProbe("beeftv::happywan-prime", map[string]any{"vquality": "4k", "size": "UHD"})
	raw, _ = json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "video", "expectedRevision": 4,
		"patch": map[string]any{"videoEditOperation": "image_to_video"},
	})
	opSwitchRes, err := opCanvasNodeConfigure(&Context{UserID: "owner", Domain: opSwitch}, raw)
	if err != nil {
		t.Fatalf("switch operation: %v", err)
	}
	if opSwitchRes.(map[string]any)["node"].(map[string]any)["metadata"].(map[string]any)["size"] != "16:9" {
		t.Fatalf("expected image_to_video switch to reset UHD to 16:9")
	}
	raw, _ = json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "video", "expectedRevision": 5,
		"patch": map[string]any{"size": "UHD"},
	})
	if _, err := opCanvasNodeConfigure(&Context{UserID: "owner", Domain: opSwitch}, raw); err == nil {
		t.Fatal("expected explicit UHD under image_to_video rejected")
	}

	// 6d) Numeric resolution aliases: kling-4.0 with vquality="1080" (as saved by UI) preserves HDR in configure, estimate, proposal & reconcile;
	// happywan-prime with vquality="2160" accepts UHD.
	kling1080 := newProbe("beeftv::kling-4.0", map[string]any{"vquality": "1080", "seconds": "5"})
	raw, _ = json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "video", "expectedRevision": 4,
		"patch": map[string]any{"videoDynamicRange": "hdr"},
	})
	if _, err := opCanvasNodeConfigure(&Context{UserID: "owner", Domain: kling1080}, raw); err != nil {
		t.Fatalf("kling-4.0 vquality=1080 hdr configure failed: %v", err)
	}
	klingProp, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: kling1080}, json.RawMessage(`{"canvasId":"c1","nodeIds":["n"],"kind":"video"}`))
	if err != nil {
		t.Fatalf("kling-4.0 vquality=1080 hdr propose failed: %v", err)
	}
	klingParams := klingProp.(map[string]any)["targets"].([]map[string]any)[0]["parameters"].(map[string]string)
	if klingParams["videoDynamicRange"] != "hdr" {
		t.Fatalf("expected kling-4.0 vquality=1080 proposal to keep hdr, got %#v", klingParams)
	}
	prepared := prepareEstimateTarget(dynamicRangeCatalog(), EstimateTarget{
		ModelKey:   "beeftv::kling-4.0",
		Kind:       "video",
		Parameters: map[string]string{"vquality": "1080", "seconds": "5", "videoDynamicRange": "hdr"},
	})
	if prepared.request.DynamicRange != "hdr" {
		t.Fatalf("expected prepareEstimateTarget to keep hdr for kling-4.0 vquality=1080, got %+v", prepared.request)
	}
	if prepared.request.Seconds != 5 || prepared.request.Resolution != "1080" {
		t.Fatalf("expected prepared request 1080/5s, got %+v", prepared.request)
	}
	est := estimatePreparedTarget(prepared)
	if est.Amount != nil || est.Label != "" {
		t.Fatalf("expected complex HDR pricing to stay server-only (not under-priced locally), got %+v", est)
	}
	klingRecParams := map[string]string{"vquality": "1080", "videoDynamicRange": "hdr"}
	klingRecMeta := map[string]any{"videoDynamicRange": "hdr"}
	if _, err := reconcileCanvasVideoTarget(kling1080, "beeftv::kling-4.0", nil, nil, generationDependencyGraph{}, map[string]any{}, klingRecParams, klingRecMeta); err != nil {
		t.Fatalf("reconcile kling 1080 hdr: %v", err)
	}
	if klingRecParams["videoDynamicRange"] != "hdr" {
		t.Fatalf("expected reconcileCanvasVideoTarget to preserve kling-4.0 1080 HDR, got %#v", klingRecParams)
	}
	prime2160 := newProbe("beeftv::happywan-prime", map[string]any{"vquality": "2160"})
	raw, _ = json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "n", "kind": "video", "expectedRevision": 4,
		"patch": map[string]any{"size": "UHD", "videoDynamicRange": "hdr"},
	})
	if _, err := opCanvasNodeConfigure(&Context{UserID: "owner", Domain: prime2160}, raw); err != nil {
		t.Fatalf("happywan-prime vquality=2160 UHD+HDR configure failed: %v", err)
	}

	// 7) Stale HDR & 4K ratios on unsupported resolution / edit op / missing catalog are sanitized fail-closed by reconcileCanvasVideoTarget.
	reconcileParams := map[string]string{"vquality": "720p", "size": "UHD", "videoDynamicRange": "hdr"}
	reconcileMeta := map[string]any{"size": "UHD", "videoDynamicRange": "hdr"}
	gotMeta, err := reconcileCanvasVideoTarget(p, "beeftv::happywan-prime", nil, nil, generationDependencyGraph{}, map[string]any{}, reconcileParams, reconcileMeta)
	if err != nil {
		t.Fatalf("reconcileCanvasVideoTarget: %v", err)
	}
	if _, exists := reconcileParams["videoDynamicRange"]; exists {
		t.Fatalf("expected reconcileCanvasVideoTarget to strip unsupported HDR from parameters: %#v", reconcileParams)
	}
	if _, exists := gotMeta["videoDynamicRange"]; exists {
		t.Fatalf("expected reconcileCanvasVideoTarget to strip unsupported HDR from metadata: %#v", gotMeta)
	}
	if reconcileParams["size"] != "16:9" || gotMeta["size"] != "16:9" {
		t.Fatalf("expected reconcileCanvasVideoTarget to reset 720p UHD to 16:9, got params=%#v meta=%#v", reconcileParams, gotMeta)
	}

	extendParams := map[string]string{"vquality": "4k", "size": "DCI"}
	extendMeta := map[string]any{"size": "DCI"}
	gotExtend, err := reconcileCanvasVideoTarget(p, "beeftv::happywan-prime", nil, nil, generationDependencyGraph{}, map[string]any{"videoEditOperation": "extend"}, extendParams, extendMeta)
	if err != nil {
		t.Fatalf("reconcile extend: %v", err)
	}
	if extendParams["size"] != "16:9" || gotExtend["size"] != "16:9" {
		t.Fatalf("expected extend op to reset DCI to 16:9, got params=%#v meta=%#v", extendParams, gotExtend)
	}

	nilCatParams := map[string]string{"vquality": "4k", "size": "UHD", "videoDynamicRange": "hdr"}
	nilCatMeta := map[string]any{"size": "UHD", "videoDynamicRange": "hdr"}
	if _, err := reconcileCanvasVideoTarget(&configureProbe{}, "beeftv::happywan-prime", nil, nil, generationDependencyGraph{}, map[string]any{}, nilCatParams, nilCatMeta); err != nil {
		t.Fatalf("reconcile nil catalog: %v", err)
	}
	if _, exists := nilCatParams["videoDynamicRange"]; exists || nilCatParams["size"] != "16:9" {
		t.Fatalf("expected nil catalog fail-closed for HDR and UHD, got %#v", nilCatParams)
	}
}
