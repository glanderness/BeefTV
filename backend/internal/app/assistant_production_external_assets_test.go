package app

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/operations"
)

func TestProductionTaskInputProviderAssetOnlyNodeAndInlineExternalAssets(t *testing.T) {
	svc, _, _ := newAssistantTurnService(t)
	if err := svc.SaveLocalModelConfig([]byte(`{"videoModel":"ark::doubao-seedance-2-0","channels":[{"id":"ark","enabled":true,"baseUrl":"https://ark.cn-beijing.volces.com/api/v3","apiKey":"test-only","models":["doubao-seedance-2-0"],"modelProfiles":[{"model":"doubao-seedance-2-0","capability":"video","protocol":"volcengine-ark-video"}]}]}`)); err != nil {
		t.Fatal(err)
	}
	thumbURL := "https://preview.example.invalid/do-not-leak-thumbnail.jpg"
	refNode := map[string]any{
		"id":    "ext-img-node",
		"type":  "image",
		"title": "外部人物参考",
		"metadata": map[string]any{
			"status":   "success",
			"content":  thumbURL,
			"mimeType": "image/jpeg",
			"width":    float64(1024),
			"height":   float64(1536),
			"providerAsset": map[string]any{
				"uri":        "asset://ark-portrait-1",
				"protocols":  []any{"volcengine-ark-video"},
				"sourceId":   "ark-lib",
				"sourceName": "火山素材库",
			},
		},
	}
	videoNode := map[string]any{
		"id":    "vid-node",
		"type":  "video",
		"title": "主镜头",
		"metadata": map[string]any{
			"model":  "ark::doubao-seedance-2-0",
			"prompt": "参考 @图片1 和 @[external:ark-lib:audio-9] 生成镜头",
			"externalAssetReferences": map[string]any{
				"ark-lib:audio-9": map[string]any{
					"id":         "external:ark-lib:audio-9",
					"title":      "雨夜配乐",
					"kind":       "audio",
					"previewUrl": "https://preview.example.invalid/audio-thumb.png",
					"mimeType":   "audio/mpeg",
					"durationMs": float64(5000),
					"providerAsset": map[string]any{
						"uri":        "asset://ark-audio-9",
						"protocols":  []any{"volcengine-ark-video"},
						"sourceId":   "ark-lib",
						"sourceName": "火山素材库",
					},
				},
			},
		},
	}
	doc := map[string]any{
		"nodes":       []any{refNode, videoNode},
		"connections": []any{map[string]any{"id": "e1", "fromNodeId": "ext-img-node", "toNodeId": "vid-node"}},
	}
	domain := svc.BindDomain(nil).(*operationSession)
	targets, err := operations.GenerationTargets(domain, doc, []string{"vid-node"})
	if err != nil {
		t.Fatalf("GenerationTargets failed: %v", err)
	}
	if len(targets) != 1 || len(targets[0].ExternalAssets) != 1 {
		t.Fatalf("expected 1 target with 1 inline external asset, got %+v", targets)
	}

	input, err := domain.productionTaskInput("local", "", targets[0], map[string]map[string]any{
		"ext-img-node": refNode,
		"vid-node":     videoNode,
	})
	if err != nil {
		t.Fatalf("productionTaskInput failed: %v", err)
	}
	encoded, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), thumbURL) || strings.Contains(string(encoded), "audio-thumb.png") {
		t.Fatalf("preview thumbnail leaked into productionTaskInput: %s", string(encoded))
	}

	var parsed generation.Input
	if err := json.Unmarshal(encoded, &parsed); err != nil {
		t.Fatal(err)
	}
	if len(parsed.ReferenceImages) != 1 || parsed.ReferenceImages[0].URL != "asset://ark-portrait-1" || parsed.ReferenceImages[0].StorageKey != "" {
		t.Fatalf("unexpected referenceImages: %+v", parsed.ReferenceImages)
	}
	if parsed.ReferenceImages[0].ProviderAsset == nil || parsed.ReferenceImages[0].ProviderAsset.URI != "asset://ark-portrait-1" {
		t.Fatalf("missing providerAsset on referenceImages[0]: %+v", parsed.ReferenceImages[0])
	}
	if len(parsed.ReferenceAudios) != 1 || parsed.ReferenceAudios[0].URL != "asset://ark-audio-9" || parsed.ReferenceAudios[0].ProviderAsset == nil {
		t.Fatalf("unexpected referenceAudios: %+v", parsed.ReferenceAudios)
	}
}

func TestPrepareAssistantProductionPropagatesTurnExternalAssets(t *testing.T) {
	svc, canvasID, _ := newAssistantTurnService(t)
	if err := svc.SaveLocalModelConfig([]byte(`{"imageModel":"custom::image","videoModel":"ark::doubao-seedance-2-0","channels":[{"id":"custom","enabled":true,"baseUrl":"https://example.invalid/v1","apiKey":"test-only","models":["image"],"modelProfiles":[{"model":"image","capability":"image","protocol":"openai-image"}]},{"id":"ark","enabled":true,"baseUrl":"https://ark.cn-beijing.volces.com/api/v3","apiKey":"test-only","interfaceType":"volcengine-ark-video","models":["doubao-seedance-2-0"],"modelProfiles":[{"model":"doubao-seedance-2-0","capability":"video"}]}]}`)); err != nil {
		t.Fatal(err)
	}
	raw, err := svc.UserCanvasProject("local", canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	doc["nodes"] = []any{
		map[string]any{
			"id":    "img-root",
			"type":  "image",
			"title": "首帧图",
			"metadata": map[string]any{
				"prompt": "雨夜街角",
				"size":   "9:16",
				"count":  1,
			},
		},
		map[string]any{
			"id":    "vid-ext-cont",
			"type":  "video",
			"title": "外部素材续跑镜头",
			"metadata": map[string]any{
				"model":         "ark::doubao-seedance-2-0",
				"prompt":        "参考 @[external:ark:actor/hero-1] 生成镜头",
				"seconds":       5,
				"generateAudio": false,
			},
		},
	}
	doc["connections"] = []any{
		map[string]any{"id": "edge-1", "fromNodeId": "img-root", "toNodeId": "vid-ext-cont"},
	}
	raw, _ = json.Marshal(doc)
	if _, err := svc.UpsertUserCanvasProject("local", raw); err != nil {
		t.Fatal(err)
	}

	const sourceTurn = "aabbccdd11223344"
	extRef := assistantturns.ExternalAssetRef{
		ID:    "external:ark:actor/hero-1",
		Title: "主角参考",
		Kind:  "image",
		ProviderAsset: generation.ProviderAssetRef{
			URI:       "asset://ark-hero-1",
			Protocols: []string{"volcengine-ark-video"},
		},
	}
	if _, err := svc.BeginAssistantTurn("local", canvasID, sourceTurn, AssistantTurnInput{
		ExternalAssets: []assistantturns.ExternalAssetRef{extRef},
	}); err != nil {
		t.Fatalf("BeginAssistantTurn: %v", err)
	}
	if err := svc.AssistantTurns().BindDurableSession("local", sourceTurn, backgroundContinuationSession, false); err != nil {
		t.Fatalf("BindDurableSession: %v", err)
	}
	if err := svc.FinalizeAssistantTurn(sourceTurn); err != nil {
		t.Fatalf("FinalizeAssistantTurn: %v", err)
	}

	targets, err := operations.GenerationTargetsForUser(
		svc.BindDomain(nil),
		"local",
		doc,
		[]string{"img-root", "vid-ext-cont"},
		operations.ExternalAssetResolverForTurn(svc.Database(), "local", sourceTurn),
	)
	if err != nil {
		t.Fatalf("GenerationTargetsForUser: %v", err)
	}
	res, err := svc.ConfirmAssistantProduction("local", sourceTurn, AssistantProductionConfirmation{
		CanvasID:   canvasID,
		ProposalID: "gp-ext-cont",
		Kind:       "image",
		NodeIDs:    []string{"img-root"},
		Targets:    targets,
	})
	if err != nil {
		t.Fatalf("ConfirmAssistantProduction: %v", err)
	}
	if taskIDs, _ := res.(map[string]any)["taskIds"].([]string); len(taskIDs) != 1 {
		t.Fatalf("expected 1 admitted img-root task, got %+v", res)
	}
	if _, hasCont := res.(map[string]any)["continuationId"]; hasCont {
		t.Fatalf("cross-turn continuationId must no longer be returned: %+v", res)
	}
}
