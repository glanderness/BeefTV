package operations

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/modelcatalog"
	"infinite-canvas/backend/internal/pricing"
)

type proposeProbe struct {
	unusedDomain
	doc     json.RawMessage
	calls   [][2]string
	resolve func(kind, selected string) (AssistantGenerationModel, error)
}

func (p *proposeProbe) UserCanvasProject(string, string) (json.RawMessage, error) {
	return p.doc, nil
}

func (p *proposeProbe) OwnedReadyResource(userID, resourceID string) (*model.Resource, error) {
	return &model.Resource{ID: resourceID, UserID: userID, Kind: "image", MimeType: "image/png", Status: model.ResourceStatusReady, Size: 64}, nil
}

func (p *proposeProbe) OwnedAsset(userID, assetID string) (*model.Asset, error) {
	return &model.Asset{ID: assetID, UserID: userID, Kind: "entity", Category: "character", Title: assetID, PayloadJSON: `{"id":"` + assetID + `","kind":"entity","category":"character","data":{"representations":[{"role":"primary","resourceId":"res-` + assetID + `"}]}}`}, nil
}

func (p *proposeProbe) ResolveAssistantGenerationModel(kind, selected string) (AssistantGenerationModel, error) {
	p.calls = append(p.calls, [2]string{kind, selected})
	if p.resolve != nil {
		return p.resolve(kind, selected)
	}
	return AssistantGenerationModel{Display: "gpt-image-2", ModelKey: "beeftv::gpt-image-2", Revision: 1}, nil
}

func proposeCanvas(t *testing.T, nodes []map[string]any) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(map[string]any{"id": "c1", "revision": 4, "nodes": nodes, "connections": []any{}})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func imageNode(id, model string) map[string]any {
	metadata := map[string]any{"prompt": id}
	if model != "" {
		metadata["model"] = model
	}
	return map[string]any{"id": id, "type": "image", "title": id, "metadata": metadata}
}

func TestOpGenerationProposeUsesNodeOverrideBeforeDefault(t *testing.T) {
	probe := &proposeProbe{doc: proposeCanvas(t, []map[string]any{
		imageNode("n1", "beeftv::gpt-image-2.5-flare"),
	})}
	probe.resolve = func(kind, selected string) (AssistantGenerationModel, error) {
		if kind != "image" || selected != "beeftv::gpt-image-2.5-flare" {
			t.Fatalf("expected node selection, got kind=%s selected=%s", kind, selected)
		}
		return AssistantGenerationModel{Display: "gpt-image-2.5-flare", ModelKey: selected, Revision: 9}, nil
	}
	result, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","nodeIds":["n1"],"kind":"image"}`))
	if err != nil {
		t.Fatal(err)
	}
	payload := result.(map[string]any)
	if payload["model"] != "gpt-image-2.5-flare" || payload["modelKey"] != "beeftv::gpt-image-2.5-flare" {
		t.Fatalf("proposal should use node override: %#v", payload)
	}
	source := payload["source"].(map[string]any)
	if source["modelConfigRevision"] != int64(9) || source["canvasRevision"] != float64(4) {
		t.Fatalf("source binding: %#v", source)
	}
	targets, ok := payload["targets"].([]map[string]any)
	if !ok || len(targets) != 1 || targets[0]["nodeId"] != "n1" || targets[0]["modelKey"] != "beeftv::gpt-image-2.5-flare" || targets[0]["prompt"] != "n1" {
		t.Fatalf("propose should echo targets with effective prompt and model: %#v", payload["targets"])
	}
}

func TestOpGenerationProposeFallsBackToDefaultWithoutNodeModel(t *testing.T) {
	probe := &proposeProbe{doc: proposeCanvas(t, []map[string]any{imageNode("n1", ""), imageNode("n2", "")})}
	result, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","nodeIds":["n1","n2"],"kind":"image"}`))
	if err != nil {
		t.Fatal(err)
	}
	payload := result.(map[string]any)
	if payload["modelKey"] != "beeftv::gpt-image-2" {
		t.Fatalf("empty node model should use default: %#v", payload)
	}
	if len(probe.calls) != 2 || probe.calls[0][1] != "" || probe.calls[1][1] != "" {
		t.Fatalf("should resolve empty selections: %#v", probe.calls)
	}
}

func TestOpGenerationProposeRejectsUnavailableExplicitModel(t *testing.T) {
	probe := &proposeProbe{doc: proposeCanvas(t, []map[string]any{imageNode("n1", "removed::image")})}
	probe.resolve = func(string, string) (AssistantGenerationModel, error) {
		return AssistantGenerationModel{Revision: 1}, nil
	}
	result, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","nodeIds":["n1"],"kind":"image"}`))
	if err == nil || result != nil || AsError(err).Reason != "generation_model_unavailable" {
		t.Fatalf("unavailable explicit model must not produce a paid proposal: result=%v err=%v", result, err)
	}
}

func TestOpGenerationProposeCombinesMixedNodeModelsAndKinds(t *testing.T) {
	audioNode := map[string]any{"id": "n3", "type": "audio", "title": "旁白配音", "metadata": map[string]any{"prompt": "雨夜独白", "model": "beeftv::speech-2.8-hd"}}
	probe := &proposeProbe{doc: proposeCanvas(t, []map[string]any{
		imageNode("n1", "beeftv::gpt-image-2.5-flare"),
		imageNode("n2", ""),
		audioNode,
	})}
	probe.resolve = func(kind, selected string) (AssistantGenerationModel, error) {
		switch {
		case kind == "audio":
			return AssistantGenerationModel{Display: "speech-2.8-hd", ModelKey: "beeftv::speech-2.8-hd", Revision: 1}, nil
		case selected == "beeftv::gpt-image-2.5-flare":
			return AssistantGenerationModel{Display: "gpt-image-2.5-flare", ModelKey: selected, Revision: 1}, nil
		default:
			return AssistantGenerationModel{Display: "gpt-image-2", ModelKey: "beeftv::gpt-image-2", Revision: 1}, nil
		}
	}
	// Multi-model same-kind proposal: combines both image nodes into one card.
	sameKindRaw, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","nodeIds":["n1","n2"],"kind":"image"}`))
	if err != nil {
		t.Fatalf("multi-model image proposal should succeed: %v", err)
	}
	sameKind := sameKindRaw.(map[string]any)
	if sameKind["kind"] != "image" || sameKind["model"] != "多个模型" || sameKind["modelKey"] != "" {
		t.Fatalf("unexpected multi-model image proposal header: %#v", sameKind)
	}
	sameTargets := sameKind["targets"].([]map[string]any)
	if len(sameTargets) != 2 || sameTargets[0]["modelKey"] != "beeftv::gpt-image-2.5-flare" || sameTargets[1]["modelKey"] != "beeftv::gpt-image-2" {
		t.Fatalf("expected per-target models preserved: %#v", sameTargets)
	}

	// Mixed-kind & multi-model proposal (kind omitted or "mixed"): combines image + audio in one card.
	mixedRaw, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","nodeIds":["n1","n3"]}`))
	if err != nil {
		t.Fatalf("mixed-kind proposal should succeed: %v", err)
	}
	mixed := mixedRaw.(map[string]any)
	if mixed["kind"] != "mixed" || mixed["model"] != "多个模型" || mixed["modelKey"] != "" {
		t.Fatalf("unexpected mixed-kind proposal header: %#v", mixed)
	}
	mixedTargets := mixed["targets"].([]map[string]any)
	if len(mixedTargets) != 2 || mixedTargets[0]["kind"] != "image" || mixedTargets[1]["kind"] != "audio" || mixedTargets[1]["modelKey"] != "beeftv::speech-2.8-hd" {
		t.Fatalf("expected mixed targets with per-node kind/model: %#v", mixedTargets)
	}
}

func TestOpGenerationProposeRejectsConfigRevisionDrift(t *testing.T) {
	probe := &proposeProbe{doc: proposeCanvas(t, []map[string]any{
		imageNode("n1", "beeftv::gpt-image-2"),
		imageNode("n2", "beeftv::gpt-image-2"),
	})}
	probe.resolve = func(string, string) (AssistantGenerationModel, error) {
		return AssistantGenerationModel{
			Display:  "gpt-image-2",
			ModelKey: "beeftv::gpt-image-2",
			Revision: int64(len(probe.calls)),
		}, nil
	}
	_, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","nodeIds":["n1","n2"],"kind":"image"}`))
	if err == nil {
		t.Fatal("same model keys with drifted config revision must be rejected")
	}
	opErr := AsError(err)
	if opErr.Reason != "generation_config_changed" || opErr.Code != CodePreconditionFailed {
		t.Fatalf("config revision drift: %v", err)
	}
	if len(probe.calls) != 2 {
		t.Fatalf("both nodes must be resolved before reject: %#v", probe.calls)
	}
}

func TestOpGenerationProposeRejectsKindMismatch(t *testing.T) {
	videoNode := imageNode("n1", "beeftv::wan3.0-video")
	videoNode["type"] = "video"
	probe := &proposeProbe{doc: proposeCanvas(t, []map[string]any{videoNode})}
	_, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","nodeIds":["n1"],"kind":"image"}`))
	if err == nil {
		t.Fatal("video node must not accept image propose")
	}
	if AsError(err).Reason != "generation_kind_mismatch" {
		t.Fatalf("node kind reason: %v", err)
	}

	probe = &proposeProbe{doc: proposeCanvas(t, []map[string]any{imageNode("n1", "beeftv::wan3.0-video")})}
	probe.resolve = func(string, string) (AssistantGenerationModel, error) {
		return AssistantGenerationModel{KindMismatch: true}, nil
	}
	_, err = opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","nodeIds":["n1"],"kind":"image"}`))
	if err == nil {
		t.Fatal("wrong-kind model must be rejected")
	}
	if AsError(err).Reason != "generation_model_kind_mismatch" {
		t.Fatalf("model kind reason: %v", err)
	}
}

func TestOpGenerationProposeAcceptsLargeBatch(t *testing.T) {
	nodes := make([]map[string]any, 0, 40)
	nodeIDs := make([]string, 0, 40)
	for i := 1; i <= 40; i++ {
		id := fmt.Sprintf("img-%d", i)
		nodes = append(nodes, imageNode(id, "beeftv::gpt-image-2"))
		nodeIDs = append(nodeIDs, id)
	}
	probe := &proposeProbe{doc: proposeCanvas(t, nodes)}
	params, err := json.Marshal(map[string]any{"canvasId": "c1", "nodeIds": nodeIDs, "kind": "image"})
	if err != nil {
		t.Fatal(err)
	}
	result, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, params)
	if err != nil {
		t.Fatalf("一次提议 40 个节点应成功: %v", err)
	}
	payload := result.(map[string]any)
	targets, ok := payload["targets"].([]map[string]any)
	if !ok || len(targets) != 40 {
		t.Fatalf("应返回 40 项提议明细，得到 %d", len(targets))
	}
}

type proposePricingProbe struct {
	proposeProbe
	catalog       *modelcatalog.CatalogResponse
	pricingReqs   []beeftv.PricingEstimateRequest
	customSummary *pricing.Summary
}

func (p *proposePricingProbe) AgentModelCatalog() (*modelcatalog.CatalogResponse, error) {
	return p.catalog, nil
}

func (p *proposePricingProbe) EstimateServerPricing(_ context.Context, req beeftv.PricingEstimateRequest) (beeftv.PricingEstimateResponse, error) {
	p.pricingReqs = append(p.pricingReqs, req)
	items := make([]pricing.Estimate, len(req.Targets))
	for i := range req.Targets {
		items[i] = pricing.Unknown("test")
	}
	summary := pricing.Summarize(items)
	if p.customSummary != nil {
		summary = *p.customSummary
	}
	return beeftv.PricingEstimateResponse{Items: items, Summary: summary}, nil
}

func TestOpGenerationProposeForwardsSeedreamLayersAndSeedAudioParams(t *testing.T) {
	layerNode := imageNode("img-layers", "beeftv::dola-seedream-5-5-261028")
	layerNode["metadata"].(map[string]any)["seedreamMode"] = "layers"
	layerNode["metadata"].(map[string]any)["size"] = "2K"

	transNode := map[string]any{"id": "vid-trans", "type": "video", "title": "英文译配", "metadata": map[string]any{
		"model":                               "beeftv::seed-audio-1.5-video-translation",
		"videoEditOperation":                  "video_translation",
		"videoTranslationTargetLanguage":      "en",
		"videoTranslationDialogueEnhancement": "medium",
	}}
	dubNode := map[string]any{"id": "aud-dub", "type": "audio", "title": "视频配音", "metadata": map[string]any{
		"model":           "beeftv::seed-audio-1.5-video-dubbing",
		"audioOperation":  "video_dubbing",
		"audioSampleRate": "48000",
		"prompt":          "0s-2s 女主说：“三年前这只表来过这里。”",
	}}

	managed := true
	probe := &proposePricingProbe{
		proposeProbe: proposeProbe{
			doc: proposeCanvas(t, []map[string]any{layerNode, transNode, dubNode}),
			resolve: func(_, selected string) (AssistantGenerationModel, error) {
				return AssistantGenerationModel{Display: selected, ModelKey: selected, Revision: 1}, nil
			},
		},
		catalog: &modelcatalog.CatalogResponse{
			Channels: []modelcatalog.PublicChannelCatalog{{
				ID: "beeftv",
				Models: []modelcatalog.PublicChannelModel{
					{ID: "dola-seedream-5-5-261028", ModelKey: "dola-seedream-5-5-261028", Capability: "image", ManagedBeefTV: &managed},
					{ID: "seed-audio-1.5-video-translation", ModelKey: "seed-audio-1.5-video-translation", Capability: "video", ManagedBeefTV: &managed},
					{ID: "seed-audio-1.5-video-dubbing", ModelKey: "seed-audio-1.5-video-dubbing", Capability: "audio", ManagedBeefTV: &managed},
				},
			}},
		},
	}

	raw, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","nodeIds":["img-layers","vid-trans","aud-dub"]}`))
	if err != nil {
		t.Fatalf("opCanvasGenerationPropose failed: %v", err)
	}
	targets := raw.(map[string]any)["targets"].([]map[string]any)
	imgParams := targets[0]["parameters"].(map[string]string)
	if imgParams["seedreamMode"] != "layers" {
		t.Fatalf("expected seedreamMode=layers in proposal target, got %#v", imgParams)
	}
	vidParams := targets[1]["parameters"].(map[string]string)
	if vidParams["videoEditOperation"] != "video_translation" || vidParams["videoTranslationTargetLanguage"] != "en" || vidParams["videoTranslationDialogueEnhancement"] != "medium" {
		t.Fatalf("expected video_translation params in proposal target, got %#v", vidParams)
	}
	audParams := targets[2]["parameters"].(map[string]string)
	if audParams["audioOperation"] != "video_dubbing" || audParams["audioSampleRate"] != "48000" {
		t.Fatalf("expected audioOperation/audioSampleRate in proposal target, got %#v", audParams)
	}
	if len(probe.pricingReqs) != 1 || len(probe.pricingReqs[0].Targets) < 1 || !probe.pricingReqs[0].Targets[0].Layers {
		t.Fatalf("expected EstimateServerPricing to receive Layers=true for seedreamMode=layers, got %#v", probe.pricingReqs)
	}
}

func TestOpGenerationProposeDeduplicatesIdenticalProductionPricingEstimate(t *testing.T) {
	nodes := make([]map[string]any, 0, 20)
	nodeIDs := make([]string, 0, 20)
	for i := 1; i <= 20; i++ {
		id := fmt.Sprintf("img-%d", i)
		nodes = append(nodes, imageNode(id, "beeftv::gpt-image-2"))
		nodeIDs = append(nodeIDs, id)
	}
	managed := true
	newProbe := func() *proposePricingProbe {
		return &proposePricingProbe{
			proposeProbe: proposeProbe{
				doc: proposeCanvas(t, nodes),
				resolve: func(_, selected string) (AssistantGenerationModel, error) {
					return AssistantGenerationModel{Display: selected, ModelKey: selected, Revision: 1}, nil
				},
			},
			catalog: &modelcatalog.CatalogResponse{
				Channels: []modelcatalog.PublicChannelCatalog{{
					ID: "beeftv",
					Models: []modelcatalog.PublicChannelModel{
						{ID: "gpt-image-2", ModelKey: "gpt-image-2", Capability: "image", ManagedBeefTV: &managed},
					},
				}},
			},
		}
	}

	// Identical nodeIds and productionNodeIds must reuse orderEstimate and only hit server pricing once.
	sameProbe := newProbe()
	sameParams, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeIds": nodeIDs, "productionNodeIds": nodeIDs, "kind": "image",
	})
	if _, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: sameProbe}, sameParams); err != nil {
		t.Fatalf("same-set propose failed: %v", err)
	}
	if len(sameProbe.pricingReqs) != 1 {
		t.Fatalf("expected 1 server pricing estimate call for identical nodeIds/productionNodeIds, got %d", len(sameProbe.pricingReqs))
	}

	// Reordered productionNodeIds over the exact same node set must also reuse orderEstimate
	// AND preserve the authoritative server Summary (e.g. reserve-only pre-charge text & amount).
	reversedIDs := make([]string, len(nodeIDs))
	for i := range nodeIDs {
		reversedIDs[i] = nodeIDs[len(nodeIDs)-1-i]
	}
	reorderedProbe := newProbe()
	reorderedProbe.customSummary = &pricing.Summary{
		Amount:  12.5,
		Priced:  len(nodeIDs),
		Unknown: 0,
		Text:    "预计先扣 ¥12.50（按实际时长结算）",
	}
	reorderedParams, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeIds": nodeIDs, "productionNodeIds": reversedIDs, "kind": "image",
	})
	reorderedRaw, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: reorderedProbe}, reorderedParams)
	if err != nil {
		t.Fatalf("reordered propose failed: %v", err)
	}
	if len(reorderedProbe.pricingReqs) != 1 {
		t.Fatalf("expected 1 server pricing estimate call for reordered productionNodeIds, got %d", len(reorderedProbe.pricingReqs))
	}
	prodSummary := reorderedRaw.(map[string]any)["production"].(map[string]any)["estimate"].(pricing.Summary)
	if prodSummary != *reorderedProbe.customSummary {
		t.Fatalf("reused production estimate must preserve authoritative server Summary: got %+v want %+v", prodSummary, *reorderedProbe.customSummary)
	}

	// Superset productionNodeIds must run a full second server estimate so server Summary
	// and provenance stay consistent across all 20 targets.
	supersetProbe := newProbe()
	supersetParams, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeIds": nodeIDs[:5], "productionNodeIds": nodeIDs, "kind": "image",
	})
	if _, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: supersetProbe}, supersetParams); err != nil {
		t.Fatalf("superset propose failed: %v", err)
	}
	if len(supersetProbe.pricingReqs) != 2 || len(supersetProbe.pricingReqs[0].Targets) != 5 || len(supersetProbe.pricingReqs[1].Targets) != 20 {
		t.Fatalf("expected 2 calls (5 stage-1 + 20 full production), got %#v", supersetProbe.pricingReqs)
	}

	// Mixed video H3 (with videoH3Options/returnLastFrame/videoMiddleFrameTime),
	// video_translation, and audioOperation nodes must still deduplicate when
	// productionNodeIds matches nodeIds despite non-pricing metadata layout differences.
	h3Node := map[string]any{"id": "vid-h3", "type": "video", "title": "H3", "metadata": map[string]any{
		"model":                "beeftv::minimax-h3-beeftv",
		"prompt":               "雨夜奔跑",
		"seconds":              "6",
		"vquality":             "720p",
		"returnLastFrame":      true,
		"videoMiddleFrameTime": 3.0,
		"videoH3Options":       map[string]any{"prompt_expansion_mode": "quality", "damage_level": "light", "seed": 42},
	}}
	transNode := map[string]any{"id": "vid-trans", "type": "video", "title": "英文译配", "metadata": map[string]any{
		"model":                               "beeftv::seed-audio-1.5-video-translation",
		"videoEditOperation":                  "video_translation",
		"videoTranslationTargetLanguage":      "en",
		"videoTranslationDialogueEnhancement": "medium",
	}}
	dubNode := map[string]any{"id": "aud-dub", "type": "audio", "title": "视频配音", "metadata": map[string]any{
		"model":           "beeftv::seed-audio-1.5-video-dubbing",
		"audioOperation":  "video_dubbing",
		"audioSampleRate": "48000",
		"prompt":          "0s-2s 女主独白",
	}}
	richProbe := &proposePricingProbe{
		proposeProbe: proposeProbe{
			doc: proposeCanvas(t, []map[string]any{h3Node, transNode, dubNode}),
			resolve: func(_, selected string) (AssistantGenerationModel, error) {
				return AssistantGenerationModel{Display: selected, ModelKey: selected, Revision: 1}, nil
			},
		},
		catalog: &modelcatalog.CatalogResponse{
			Channels: []modelcatalog.PublicChannelCatalog{{
				ID: "beeftv",
				Models: []modelcatalog.PublicChannelModel{
					{ID: "minimax-h3-beeftv", ModelKey: "minimax-h3-beeftv", Capability: "video", ManagedBeefTV: &managed},
					{ID: "seed-audio-1.5-video-translation", ModelKey: "seed-audio-1.5-video-translation", Capability: "video", ManagedBeefTV: &managed},
					{ID: "seed-audio-1.5-video-dubbing", ModelKey: "seed-audio-1.5-video-dubbing", Capability: "audio", ManagedBeefTV: &managed},
				},
			}},
		},
	}
	richParams, _ := json.Marshal(map[string]any{
		"canvasId":          "c1",
		"nodeIds":           []string{"vid-h3", "vid-trans", "aud-dub"},
		"productionNodeIds": []string{"aud-dub", "vid-h3", "vid-trans"},
	})
	if _, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: richProbe}, richParams); err != nil {
		t.Fatalf("rich mixed propose failed: %v", err)
	}
	if len(richProbe.pricingReqs) != 1 {
		t.Fatalf("expected 1 server pricing estimate call for rich H3/translation/dubbing batch, got %d", len(richProbe.pricingReqs))
	}
}

func TestProposalResolvesBoundAudioLyricsAndRejectsEmptyRemix(t *testing.T) {
	managed := true
	catalog := &modelcatalog.CatalogResponse{
		Channels: []modelcatalog.PublicChannelCatalog{{
			ID: "beeftv",
			Models: []modelcatalog.PublicChannelModel{{
				ID: "music-v9", ModelKey: "music-v9", Capability: "audio", ManagedBeefTV: &managed,
				MediaCapabilities: []byte(`{"audio":{"operations":["generate"],"reference_kinds":["audio","image","video"],"options":["lyrics","is_instrumental"],"controls":{"lyrics":{"type":"string","max_chars":5000,"required_when":{"reference_kind":"audio"}}}}}`),
			}},
		}},
	}
	makeDoc := func(lyricsText string) json.RawMessage {
		nodes := []map[string]any{
			{"id": "ref-a", "type": "audio", "title": "Ref", "metadata": map[string]any{"status": "success", "storageKey": "resource:r1", "content": "/r1.mp3"}},
			{"id": "lyr", "type": "text", "title": "New Lyrics", "metadata": map[string]any{"content": lyricsText}},
			{"id": "song", "type": "audio", "title": "Remix", "metadata": map[string]any{
				"model":             "beeftv::music-v9",
				"prompt":            "warm pop ballad",
				"audioMusicMode":    "remix",
				"audioLyrics":       "STALE_INLINE_LYRICS",
				"audioLyricsNodeId": "lyr",
			}},
		}
		raw, _ := json.Marshal(map[string]any{
			"id": "c1", "revision": 3, "nodes": nodes,
			"connections": []map[string]any{
				{"id": "e1", "fromNodeId": "ref-a", "toNodeId": "song"},
				{"id": "e2", "fromNodeId": "lyr", "toNodeId": "song"},
			},
		})
		return raw
	}
	newProbe := func(doc json.RawMessage) *proposePricingProbe {
		return &proposePricingProbe{
			proposeProbe: proposeProbe{
				doc: doc,
				resolve: func(_, selected string) (AssistantGenerationModel, error) {
					return AssistantGenerationModel{Display: selected, ModelKey: selected, Revision: 1}, nil
				},
			},
			catalog: catalog,
		}
	}
	rawParams, _ := json.Marshal(map[string]any{"canvasId": "c1", "nodeIds": []string{"song"}})

	// 1. Bound text node overrides stale inline lyrics in top-level targets[0].parameters.
	res, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: newProbe(makeDoc("[Verse]\nFresh bound lyrics"))}, rawParams)
	if err != nil {
		t.Fatalf("expected valid remix proposal to succeed, got %v", err)
	}
	targets := res.(map[string]any)["targets"].([]map[string]any)
	params := targets[0]["parameters"].(map[string]string)
	if params["audioLyrics"] != "[Verse]\nFresh bound lyrics" {
		t.Fatalf("expected targets[0].parameters.audioLyrics to match bound node, got %q", params["audioLyrics"])
	}

	// 2. Empty bound text node overrides stale inline lyrics and fails fast at propose time.
	_, err = opCanvasGenerationPropose(&Context{UserID: "owner", Domain: newProbe(makeDoc("   "))}, rawParams)
	if err == nil || !strings.Contains(err.Error(), "missing_audio_lyrics") {
		t.Fatalf("expected missing_audio_lyrics at propose time for empty bound text node, got %v", err)
	}

	// 3. Submit path (GenerationTargetsForUser) enforces the exact same empty-lyrics & missing-prompt contract.
	var emptyLyricsDoc map[string]any
	_ = json.Unmarshal(makeDoc("   "), &emptyLyricsDoc)
	if _, err := GenerationTargetsForUser(newProbe(makeDoc("   ")), "owner", emptyLyricsDoc, []string{"song"}, nil); err == nil || !strings.Contains(err.Error(), "missing_audio_lyrics") {
		t.Fatalf("expected missing_audio_lyrics at submit path for empty bound text node, got %v", err)
	}

	noPromptRaw, _ := json.Marshal(map[string]any{
		"id": "c1", "revision": 3,
		"nodes": []map[string]any{
			{"id": "ref-a", "type": "audio", "title": "Ref", "metadata": map[string]any{"status": "success", "storageKey": "resource:r1", "content": "/r1.mp3"}},
			{"id": "lyr", "type": "text", "title": "New Lyrics", "metadata": map[string]any{"content": "[Verse]\nFresh lyrics"}},
			{"id": "song", "type": "audio", "title": "Auto Remix", "metadata": map[string]any{
				"model":             "beeftv::music-v9",
				"audioLyricsNodeId": "lyr",
			}},
		},
		"connections": []map[string]any{
			{"id": "e1", "fromNodeId": "ref-a", "toNodeId": "song"},
			{"id": "e2", "fromNodeId": "lyr", "toNodeId": "song"},
		},
	})
	var noPromptDoc map[string]any
	_ = json.Unmarshal(noPromptRaw, &noPromptDoc)
	if _, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: newProbe(noPromptRaw)}, rawParams); err == nil || !strings.Contains(err.Error(), "missing_prompt") {
		t.Fatalf("expected missing_prompt at propose for auto-derived remix without prompt, got %v", err)
	}
	if _, err := GenerationTargetsForUser(newProbe(noPromptRaw), "owner", noPromptDoc, []string{"song"}, nil); err == nil || !strings.Contains(err.Error(), "missing_prompt") {
		t.Fatalf("expected missing_prompt at submit for auto-derived remix without prompt, got %v", err)
	}
}
