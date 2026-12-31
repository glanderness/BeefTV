package operations

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/pricing"
	localtask "infinite-canvas/backend/internal/task"
)

func mcpParityCatalog() *modelcatalog.CatalogResponse {
	managed := true
	mjPrice := 0.405
	v480 := 0.15
	v1080 := 0.45
	cat := modelcatalog.NewCatalogResponse(modelcatalog.CatalogSourceSystem, nil, []modelcatalog.PublicChannelCatalog{{
		ID: "beeftv",
		Models: []modelcatalog.PublicChannelModel{
			{
				ID: "midjourney-v8.2", ModelKey: "midjourney-v8.2", Capability: "image", Available: true, ManagedBeefTV: &managed,
				CapabilityConfig: map[string]any{
					"image": map[string]any{
						"fixedOutputs":      4,
						"generationOutputs": []int{4, 8, 12},
						"maxOutputs":        4,
						"outputFormat":      map[string]any{"supported": false},
						"quality":           map[string]any{"supported": false},
						"size":              map[string]any{"parameter": "size", "values": []string{"1:1", "16:9", "1024x1024", "1456x816"}, "default": "1:1", "allowCustom": false},
					},
				},
				Pricing: &pricing.Table{PerRequest: &mjPrice},
			},
			{
				ID: "gpt-image-2.6", ModelKey: "gpt-image-2.6", Capability: "image", Available: true, ManagedBeefTV: &managed,
				CapabilityConfig: map[string]any{
					"image": map[string]any{
						"maxOutputs":   8,
						"outputFormat": map[string]any{"supported": true, "values": []string{"png", "jpeg", "gif", "svg"}, "default": "png"},
						"quality":      map[string]any{"supported": true, "values": []string{"low", "medium", "high"}, "default": "medium"},
						"size":         map[string]any{"parameter": "size", "values": []string{"1024x1024"}, "default": "1024x1024", "allowCustom": true},
					},
				},
			},
			{
				ID: "seedance-2.5", ModelKey: "seedance-2.5", Capability: "video", Available: true, ManagedBeefTV: &managed,
				CapabilityConfig: map[string]any{
					"video": map[string]any{
						"operations":        []string{"text_to_video", "image_to_video", "draft_to_final"},
						"resolutions":       []string{"480p", "720p", "1080p"},
						"defaultResolution": "1080p",
						"draft":             map[string]any{"supported": true, "default": false},
						"duration":          map[string]any{"selection": "range", "min": 4, "max": 30, "step": 1, "default": 5},
					},
				},
				Pricing: &pricing.Table{PerSecond: map[string]float64{"480p": v480, "1080p": v1080}},
			},
			{
				ID: "minimax-music-v3.0", ModelKey: "minimax-music-v3.0", Capability: "audio", Available: true, ManagedBeefTV: &managed,
				MediaCapabilities: json.RawMessage(`{"audio":{"operations":["generate"],"options":["lyrics","is_instrumental","lyrics_optimizer"],"output_formats":["mp3"]}}`),
			},
			{
				ID: "minimax-music-v2.6", ModelKey: "minimax-music-v2.6", Capability: "audio", Available: true, ManagedBeefTV: &managed,
				MediaCapabilities: json.RawMessage(`{"audio":{"operations":["generate"],"options":["lyrics","is_instrumental","sample_rate"],"output_formats":["mp3"]}}`),
			},
		},
	}})
	return &cat
}

func mcpParityProbe(t *testing.T, nodes []map[string]any) *configuredVideoQuoteProbe {
	t.Helper()
	return &configuredVideoQuoteProbe{
		catalog: mcpParityCatalog(),
		configureProbe: &configureProbe{
			proposeProbe: proposeProbe{
				doc: proposeCanvas(t, nodes),
				resolve: func(kind, selected string) (AssistantGenerationModel, error) {
					key := strings.TrimSpace(selected)
					if key == "" {
						return AssistantGenerationModel{}, nil
					}
					if !strings.Contains(key, "::") {
						key = "beeftv::" + key
					}
					return AssistantGenerationModel{ModelKey: key, Display: key, Revision: 1}, nil
				},
			},
		},
	}
}

func TestMidjourneyFixedOutputsAndStyleParamsEndToEnd(t *testing.T) {
	probe := mcpParityProbe(t, []map[string]any{{
		"id": "mj-1", "type": "image", "title": "Concept",
		"metadata": map[string]any{"composerContent": "neon alley in rain", "count": 1},
	}})
	ctx := &Context{UserID: "owner", Domain: probe}

	// Switching to Midjourney auto-fills count=4 and accepts structured mj* flags.
	rawCfg, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "mj-1", "kind": "image", "expectedRevision": 4,
		"patch": map[string]any{
			"model":       "beeftv::midjourney-v8.2",
			"size":        "16:9",
			"mjRaw":       "true",
			"mjQuality":   "2",
			"mjStylize":   "250",
			"mjChaos":     "30",
			"mjStyleCode": "123456",
			"mjNo":        "blur, text",
		},
	})
	if _, err := opCanvasNodeConfigure(ctx, rawCfg); err != nil {
		t.Fatalf("configure Midjourney failed: %v", err)
	}

	// Reject count=1 and out-of-range mjStylize.
	badCount, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "mj-1", "kind": "image", "expectedRevision": 5,
		"patch": map[string]any{"count": 1},
	})
	if _, err := opCanvasNodeConfigure(ctx, badCount); err == nil {
		t.Fatal("expected count=1 to be rejected on Midjourney")
	}
	badStylize, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "mj-1", "kind": "image", "expectedRevision": 5,
		"patch": map[string]any{"mjStylize": "2000"},
	})
	if _, err := opCanvasNodeConfigure(ctx, badStylize); err == nil {
		t.Fatal("expected mjStylize=2000 to be rejected")
	}

	// Propose shows composed prompt, count=4, and 4-image quote (¥1.62).
	res, err := opCanvasGenerationPropose(ctx, json.RawMessage(`{"canvasId":"c1","nodeIds":["mj-1"],"kind":"image"}`))
	if err != nil {
		t.Fatalf("propose Midjourney failed: %v", err)
	}
	targets := res.(map[string]any)["targets"].([]map[string]any)
	wantPrompt := "neon alley in rain --raw --q 2 --s 250 --c 30 --sref 123456 --no blur, text"
	if gotPrompt := targets[0]["prompt"].(string); gotPrompt != wantPrompt {
		t.Fatalf("proposal prompt = %q, want %q", gotPrompt, wantPrompt)
	}
	est := targets[0]["estimate"].(pricing.Estimate)
	if !est.Unavailable || est.Amount != nil {
		t.Fatalf("expected honest Unavailable estimate without server pricing stub, got %+v", est)
	}

	// BuildGenerationTargetConfig sets count="4" and omits mj* keys from config.
	var doc map[string]any
	_ = json.Unmarshal(probe.doc, &doc)
	genTargets, err := GenerationTargetsForUser(probe, "owner", doc, []string{"mj-1"}, nil)
	if err != nil {
		t.Fatalf("GenerationTargetsForUser failed: %v", err)
	}
	if genTargets[0].Prompt != wantPrompt || genTargets[0].Parameters["count"] != "4" {
		t.Fatalf("unexpected target: prompt=%q params=%v", genTargets[0].Prompt, genTargets[0].Parameters)
	}
	body := []byte(`{"channels":[{"id":"beeftv","name":"BeefTV","baseUrl":"https://beeftv.cn/v1","apiKey":"k","enabled":true,"models":[{"id":"midjourney-v8.2","model":"midjourney-v8.2","protocol":"openai-image","enabled":true}]}]}`)
	cfg, err := BuildGenerationTargetConfig(body, genTargets[0])
	if err != nil {
		t.Fatalf("BuildGenerationTargetConfig failed: %v", err)
	}
	if cfg["count"] != "4" {
		t.Fatalf("expected config count=4, got %#v", cfg["count"])
	}
	for _, mjKey := range midjourneySettingKeys {
		if _, exists := cfg[mjKey]; exists {
			t.Fatalf("unexpected %s leaked into generation config", mjKey)
		}
	}

	// Confirm omitted count on Midjourney target still defaults to 4.
	omittedDoc := proposeCanvas(t, []map[string]any{{
		"id": "mj-omit", "type": "image", "title": "Omit",
		"metadata": map[string]any{"model": "beeftv::midjourney-v8.2", "composerContent": "mountain lake"},
	}})
	var parsedOmitted map[string]any
	_ = json.Unmarshal(omittedDoc, &parsedOmitted)
	omittedTargets, err := GenerationTargetsForUser(probe, "owner", parsedOmitted, []string{"mj-omit"}, nil)
	if err != nil || omittedTargets[0].Parameters["count"] != "4" {
		t.Fatalf("expected omitted count to default to 4, got targets=%+v err=%v", omittedTargets, err)
	}
	// Confirm explicit count=1 is rejected cleanly before hitting upstream.
	staleDoc := proposeCanvas(t, []map[string]any{{
		"id": "mj-one", "type": "image", "title": "One",
		"metadata": map[string]any{"model": "beeftv::midjourney-v8.2", "composerContent": "mountain lake", "count": 1},
	}})
	var parsedStale map[string]any
	_ = json.Unmarshal(staleDoc, &parsedStale)
	if _, err := GenerationTargetsForUser(probe, "owner", parsedStale, []string{"mj-one"}, nil); err == nil {
		t.Fatal("expected explicit count=1 on Midjourney to fail at GenerationTargetsForUser")
	}

	// Single-root VariableOutputRoot supports expanding 4 outputs to canvas nodes.
	sampleTask := model.Task{
		ID:        "task-mj-1",
		Type:      "canvas_image",
		InputJSON: `{"metadata":{"nodeId":"mj-1","outputNodeIds":["mj-1"]}}`,
	}
	if root := localtask.VariableOutputRoot(sampleTask); root != "mj-1" {
		t.Fatalf("expected VariableOutputRoot=mj-1, got %q", root)
	}

	// Switching off Midjourney resets count=4->1 and clears mj* fields; mj* rejected on non-MJ.
	switchRaw, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "mj-1", "kind": "image", "expectedRevision": 5,
		"patch": map[string]any{"model": "beeftv::gpt-image-2.6", "outputFormat": "GIF"},
	})
	switchRes, err := opCanvasNodeConfigure(ctx, switchRaw)
	if err != nil {
		t.Fatalf("switch to gpt-image-2.6 failed: %v", err)
	}
	meta := switchRes.(map[string]any)["node"].(map[string]any)["metadata"].(map[string]any)
	if meta["count"] != float64(1) {
		t.Fatalf("expected count reset to 1, got %#v", meta["count"])
	}
	if meta["outputFormat"] != "gif" {
		t.Fatalf("expected normalized outputFormat=gif, got %#v", meta["outputFormat"])
	}
	for _, mjKey := range midjourneySettingKeys {
		if meta[mjKey] != nil && meta[mjKey] != "" {
			t.Fatalf("expected stale %s cleared, got %#v", mjKey, meta[mjKey])
		}
	}
	badMJ, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "mj-1", "kind": "image", "expectedRevision": 6,
		"patch": map[string]any{"mjStylize": "200"},
	})
	if _, err := opCanvasNodeConfigure(ctx, badMJ); err == nil {
		t.Fatal("expected mjStylize to be rejected on gpt-image-2.6")
	}
	badFmt, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "mj-1", "kind": "image", "expectedRevision": 6,
		"patch": map[string]any{"outputFormat": "webp"},
	})
	if _, err := opCanvasNodeConfigure(ctx, badFmt); err == nil {
		t.Fatal("expected unsupported outputFormat=webp to be rejected on gpt-image-2.6")
	}
}

func TestVideoDraftAndAudioLyricsOptimizerParity(t *testing.T) {
	probe := mcpParityProbe(t, []map[string]any{
		{
			"id": "v-draft", "type": "video", "title": "Draft",
			"metadata": map[string]any{"model": "beeftv::seedance-2.5", "composerContent": "slow dolly in", "vquality": "480p", "seconds": "5", "draft": "true"},
		},
		{
			"id": "v-final", "type": "video", "title": "Final",
			"metadata": map[string]any{"model": "beeftv::seedance-2.5", "videoDraftTaskId": "task-draft-99"},
		},
		{
			"id": "a-v3", "type": "audio", "title": "Music V3",
			"metadata": map[string]any{"model": "beeftv::minimax-music-v3.0", "composerContent": "synthwave", "audioLyricsOptimizer": "true"},
		},
		{
			"id": "a-v26", "type": "audio", "title": "Music V2.6",
			"metadata": map[string]any{"model": "beeftv::minimax-music-v2.6", "composerContent": "synthwave", "audioLyricsOptimizer": "true"},
		},
	})
	var doc map[string]any
	_ = json.Unmarshal(probe.doc, &doc)
	targets, err := GenerationTargetsForUser(probe, "owner", doc, []string{"v-draft", "v-final", "a-v3", "a-v26"}, nil)
	if err != nil {
		t.Fatalf("GenerationTargetsForUser failed: %v", err)
	}
	byID := map[string]GenerationTarget{}
	for _, tgt := range targets {
		byID[tgt.NodeID] = tgt
	}
	if byID["v-draft"].Parameters["draft"] != "true" {
		t.Fatalf("draft parameter dropped: %+v", byID["v-draft"].Parameters)
	}
	if byID["v-final"].Metadata["videoDraftTaskId"] != "task-draft-99" {
		t.Fatalf("videoDraftTaskId metadata dropped: %+v", byID["v-final"].Metadata)
	}
	if op := estimateVideoOperation(byID["v-final"]); op != "draft_to_final" {
		t.Fatalf("expected draft_to_final operation for videoDraftTaskId, got %q", op)
	}
	prepDraft := prepareEstimateTarget(probe.catalog, EstimateTarget{
		ModelKey: "beeftv::seedance-2.5", Kind: "video",
		Parameters: map[string]string{"vquality": "1080p", "seconds": "5", "draft": "true"},
	})
	if prepDraft.request.Resolution != "480p" {
		t.Fatalf("expected draft=true to forward resolution=480p to server, got %+v", prepDraft.request)
	}
	est := EstimateGenerationCost(probe, []EstimateTarget{{
		ModelKey: "beeftv::seedance-2.5", Kind: "video",
		Parameters: map[string]string{"vquality": "1080p", "seconds": "5", "draft": "true"},
	}})
	if !est.Items[0].Unavailable || est.Items[0].Amount != nil {
		t.Fatalf("expected offline draft=true estimate to return Unavailable, got %+v", est.Items[0])
	}
	body := []byte(`{"channels":[{"id":"beeftv","name":"BeefTV","baseUrl":"https://beeftv.cn/v1","apiKey":"k","enabled":true,"models":[{"id":"seedance-2.5","model":"seedance-2.5","protocol":"newapi","enabled":true}]}]}`)
	vCfg, err := BuildGenerationTargetConfig(body, byID["v-draft"])
	if err != nil || vCfg["videoDraft"] != "true" {
		t.Fatalf("expected videoDraft=true in config, got %#v err=%v", vCfg, err)
	}
	if byID["a-v3"].Parameters["audioLyricsOptimizer"] != "true" || byID["a-v3"].Metadata["audioLyricsOptimizer"] != "true" {
		t.Fatalf("expected audioLyricsOptimizer kept for minimax-music-v3.0, got params=%+v meta=%+v", byID["a-v3"].Parameters, byID["a-v3"].Metadata)
	}
	if _, exists := byID["a-v26"].Parameters["audioLyricsOptimizer"]; exists {
		t.Fatalf("expected audioLyricsOptimizer stripped for minimax-music-v2.6, got %+v", byID["a-v26"].Parameters)
	}
	if _, exists := byID["a-v26"].Metadata["audioLyricsOptimizer"]; exists {
		t.Fatalf("expected audioLyricsOptimizer metadata stripped for minimax-music-v2.6, got %+v", byID["a-v26"].Metadata)
	}
	// buildProposalTargetParams includes draft, videoDraftTaskId, audioLyricsOptimizer.
	vFinalMeta := map[string]any{"videoDraftTaskId": "task-draft-99", "draft": "false"}
	vp := buildProposalTargetParams(probe, "beeftv::seedance-2.5", vFinalMeta, false)
	if vp["videoDraftTaskId"] != "task-draft-99" || vp["draft"] != "false" {
		t.Fatalf("proposal params missing draft/videoDraftTaskId: %+v", vp)
	}
	ap := buildProposalTargetParams(probe, "beeftv::minimax-music-v3.0", map[string]any{"audioLyricsOptimizer": "true"}, false)
	if ap["audioLyricsOptimizer"] != "true" {
		t.Fatalf("proposal params missing audioLyricsOptimizer: %+v", ap)
	}
	// Unsupported model strips audioLyricsOptimizer in proposal view too.
	apOld := buildProposalTargetParams(probe, "beeftv::minimax-music-v2.6", map[string]any{"audioLyricsOptimizer": "true"}, false)
	if _, exists := apOld["audioLyricsOptimizer"]; exists {
		t.Fatalf("proposal params leaked audioLyricsOptimizer on minimax-music-v2.6: %+v", apOld)
	}
}

func TestSwitchAwayFromOutputFormatAndStaleMidjourneyEstimate(t *testing.T) {
	// Blocker #1 regression: switching gpt-image-2.6 (outputFormat="gif") -> midjourney-v8.2
	// must succeed with omitted outputFormat, explicit null, and explicit "".
	for _, tc := range []struct {
		name  string
		patch map[string]any
	}{
		{"omitted outputFormat", map[string]any{"model": "beeftv::midjourney-v8.2"}},
		{"explicit null outputFormat", map[string]any{"model": "beeftv::midjourney-v8.2", "outputFormat": nil}},
		{"explicit empty outputFormat", map[string]any{"model": "beeftv::midjourney-v8.2", "outputFormat": ""}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			probe := mcpParityProbe(t, []map[string]any{{
				"id": "img-switch", "type": "image", "title": "Switch",
				"metadata": map[string]any{"model": "beeftv::gpt-image-2.6", "composerContent": "cat", "outputFormat": "gif", "count": 1},
			}})
			raw, _ := json.Marshal(map[string]any{
				"canvasId": "c1", "nodeId": "img-switch", "kind": "image", "expectedRevision": 4, "patch": tc.patch,
			})
			res, err := opCanvasNodeConfigure(&Context{UserID: "owner", Domain: probe}, raw)
			if err != nil {
				t.Fatalf("%s failed: %v", tc.name, err)
			}
			meta := res.(map[string]any)["node"].(map[string]any)["metadata"].(map[string]any)
			if meta["outputFormat"] != nil && meta["outputFormat"] != "" {
				t.Fatalf("expected outputFormat cleared, got %#v", meta["outputFormat"])
			}
			if meta["count"] != float64(4) {
				t.Fatalf("expected count=4 on midjourney-v8.2, got %#v", meta["count"])
			}
		})
	}

	// Important #4 regression: direct generation.estimate normalizes Midjourney count="1" -> 4 when calling server (offline returns Unavailable).
	probe := mcpParityProbe(t, []map[string]any{{
		"id": "mj-stale-ro", "type": "image", "title": "Stale",
		"metadata": map[string]any{"model": "beeftv::midjourney-v8.2", "composerContent": "city", "count": 1},
	}})
	prepMJ := prepareEstimateTarget(probe.catalog, EstimateTarget{
		ModelKey: "beeftv::midjourney-v8.2", Kind: "image", Parameters: map[string]string{"count": "1"},
	})
	if prepMJ.request.Count != 4 {
		t.Fatalf("expected stale count=1 on Midjourney to normalize to 4, got %+v", prepMJ.request)
	}
	est := EstimateGenerationCost(probe, []EstimateTarget{{
		ModelKey: "beeftv::midjourney-v8.2", Kind: "image", Parameters: map[string]string{"count": "1"},
	}})
	if !est.Items[0].Unavailable || est.Items[0].Amount != nil {
		t.Fatalf("expected offline Midjourney estimate to return Unavailable, got %+v", est.Items[0])
	}
	// ReadOnly propose must also reject stale count=1 cleanly before estimating.
	roCtx := &Context{UserID: "owner", Domain: probe, Caller: ExternalCaller(true)}
	if _, err := opCanvasGenerationPropose(roCtx, json.RawMessage(`{"canvasId":"c1","nodeIds":["mj-stale-ro"],"kind":"image"}`)); err == nil {
		t.Fatal("expected read-only propose to reject stale count=1 on Midjourney")
	}
}

func TestAudioLyricsNodeBindingAndOptionalPrompt(t *testing.T) {
	probe := mcpParityProbe(t, []map[string]any{
		{"id": "txt-bound", "type": "text", "title": "Bound", "metadata": map[string]any{"content": "[Verse]\n已连线新词"}},
		{"id": "txt-unrelated", "type": "text", "title": "Unrelated", "metadata": map[string]any{"content": "未连线文本"}},
		{"id": "img-ref", "type": "image", "title": "RefImg", "metadata": map[string]any{"content": "https://example.com/a.png"}},
		{
			"id": "a-override", "type": "audio", "title": "Override",
			"metadata": map[string]any{
				"model":             "beeftv::minimax-music-v3.0",
				"composerContent":   "mandarin pop",
				"audioMusicMode":    "remix",
				"audioLyrics":       "stale inline lyrics",
				"audioLyricsNodeId": "txt-bound",
			},
		},
		{
			"id": "a-disconnected", "type": "audio", "title": "Disconnected",
			"metadata": map[string]any{
				"model":             "beeftv::minimax-music-v3.0",
				"composerContent":   "mandarin pop",
				"audioLyrics":       "visible inline",
				"audioLyricsNodeId": "txt-unrelated",
			},
		},
		{
			"id": "a-lyrics-no-prompt", "type": "audio", "title": "LyricsOnly",
			"metadata": map[string]any{
				"model":             "beeftv::minimax-music-v3.0",
				"audioMusicMode":    "lyrics",
				"audioLyricsNodeId": "txt-bound",
			},
		},
		{
			"id": "a-soundtrack-no-prompt", "type": "audio", "title": "SoundtrackOnly",
			"metadata": map[string]any{
				"model":          "beeftv::minimax-music-v3.0",
				"audioMusicMode": "soundtrack",
			},
		},
	})
	var doc map[string]any
	_ = json.Unmarshal(probe.doc, &doc)
	doc["connections"] = []any{
		map[string]any{"id": "c1", "fromNodeId": "txt-bound", "toNodeId": "a-override"},
		map[string]any{"id": "c2", "fromNodeId": "txt-bound", "toNodeId": "a-lyrics-no-prompt"},
		map[string]any{"id": "c3", "fromNodeId": "img-ref", "toNodeId": "a-soundtrack-no-prompt"},
	}
	targets, err := GenerationTargetsForUser(probe, "owner", doc, []string{"a-override", "a-disconnected", "a-lyrics-no-prompt", "a-soundtrack-no-prompt"}, nil)
	if err != nil {
		t.Fatalf("GenerationTargetsForUser failed: %v", err)
	}
	byID := map[string]GenerationTarget{}
	for _, tgt := range targets {
		byID[tgt.NodeID] = tgt
	}
	if got := byID["a-override"].Parameters["audioLyrics"]; got != "[Verse]\n已连线新词" {
		t.Fatalf("expected connected bound lyrics node to override stale inline lyrics, got %q", got)
	}
	if got := byID["a-disconnected"].Parameters["audioLyrics"]; got != "visible inline" {
		t.Fatalf("expected disconnected audioLyricsNodeId to be ignored, got %q", got)
	}
	if got := byID["a-lyrics-no-prompt"].Parameters["audioLyrics"]; got != "[Verse]\n已连线新词" {
		t.Fatalf("expected lyrics-only mode without prompt to resolve bound lyrics, got %q", got)
	}
	if byID["a-soundtrack-no-prompt"].Parameters["audioMusicMode"] != "soundtrack" {
		t.Fatalf("expected soundtrack mode without prompt to succeed, got %+v", byID["a-soundtrack-no-prompt"])
	}
}
