package operations_test

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func TestAssetEntityUpsertAndBindAndHydrate(t *testing.T) {
	h := newHarness(t)

	// Seed owned ready image & audio resources for testing.
	imgRes := model.Resource{
		ID:       "res-char-img-1",
		UserID:   h.userID,
		Kind:     "image",
		MimeType: "image/png",
		Size:     2048,
		Width:    1024,
		Height:   1536,
		Status:   model.ResourceStatusReady,
	}
	audRes := model.Resource{
		ID:         "res-char-aud-1",
		UserID:     h.userID,
		Kind:       "audio",
		MimeType:   "audio/mpeg",
		Size:       4096,
		DurationMs: 6500,
		Status:     model.ResourceStatusReady,
	}
	if err := h.service.Database().Create(&imgRes).Error; err != nil {
		t.Fatal(err)
	}
	if err := h.service.Database().Create(&audRes).Error; err != nil {
		t.Fatal(err)
	}

	// 1. Create a unified Character Card + place on canvas in one call.
	rev0 := h.revision
	createdRes, err := h.execute(t, operations.ManualCaller(false), "asset.entity.upsert", "entity-create-1", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": rev0,
		"placeOnCanvas":    true,
		"category":         "character",
		"title":            "林晚",
		"definition": map[string]any{
			"role":       "深夜咖啡馆女主",
			"appearance": "26岁，齐肩黑发微卷",
			"clothing":   "米白色风衣",
		},
		"representations": []map[string]any{
			{"resourceId": imgRes.ID, "role": "primary", "label": "定妆主图"},
		},
		"voice": map[string]any{
			"voiceName":        "林晚低沉声线",
			"timbre":           "克制冷静",
			"sampleResourceId": audRes.ID,
			"instructions":     "语速偏慢",
		},
		"tags": []string{"女主", "雨夜"},
	})
	if err != nil {
		t.Fatalf("asset.entity.upsert create failed: %v", err)
	}
	payload := createdRes.Result.(map[string]any)
	assetID, _ := payload["assetId"].(string)
	nodeID, _ := payload["nodeId"].(string)
	if assetID == "" || nodeID == "" || payload["placedOnCanvas"] != true || payload["hasVoice"] != true {
		t.Fatalf("unexpected create payload: %#v", payload)
	}

	// Verify stored Asset is unified (primary_version_id == "").
	stored, err := h.service.BindDomain(nil).OwnedAsset(h.userID, assetID)
	if err != nil || stored == nil {
		t.Fatalf("stored asset missing: err=%v", err)
	}
	if stored.Kind != "entity" || stored.PrimaryVersionID != "" || stored.Title != "林晚" {
		t.Fatalf("unexpected stored asset: %#v", stored)
	}

	// Verify canvas node has canonical Subject Card metadata.
	node := h.node(t, nodeID)
	meta := nodeMeta(node)
	if node["type"] != "text" || meta["workflowKind"] != "character" || meta["characterAssetId"] != assetID {
		t.Fatalf("unexpected canvas entity node: %#v", node)
	}
	if meta["characterVisualStatus"] != "ready" || meta["characterVoiceStatus"] != "ready" {
		t.Fatalf("visual/voice status not ready: %#v", meta)
	}

	// 2. Updating the same entity with placeOnCanvas: true updates in place without duplicating the node.
	rev1 := createdRes.Revision
	updatedRes, err := h.execute(t, operations.ManualCaller(false), "asset.entity.upsert", "entity-update-1", map[string]any{
		"id":               assetID,
		"canvasId":         h.canvasID,
		"expectedRevision": rev1,
		"placeOnCanvas":    true,
		"definition":       map[string]any{"props": "旧黄铜怀表"},
	})
	if err != nil {
		t.Fatalf("asset.entity.upsert update failed: %v", err)
	}
	updatedPayload := updatedRes.Result.(map[string]any)
	if updatedPayload["nodeId"] != nodeID || updatedPayload["created"] != false {
		t.Fatalf("expected in-place update on node %s, got %#v", nodeID, updatedPayload)
	}
	updatedMeta := nodeMeta(h.node(t, nodeID))
	if promptStr, _ := updatedMeta["characterPrompt"].(string); !strings.Contains(promptStr, "旧黄铜怀表") || !strings.Contains(promptStr, "米白色风衣") {
		t.Fatalf("expected merged definition fields in prompt, got: %s", promptStr)
	}

	// 3. Reject voice on non-character category.
	if _, err := h.execute(t, operations.ManualCaller(false), "asset.entity.upsert", "entity-prop-voice", map[string]any{
		"category": "prop",
		"title":    "怀表",
		"voice":    map[string]any{"voiceName": "bad"},
	}); err == nil {
		t.Fatal("expected prop with voice to fail")
	}

	// 4. Reject non-image representation & non-audio voice sample.
	if _, err := h.execute(t, operations.ManualCaller(false), "asset.entity.upsert", "entity-bad-rep", map[string]any{
		"category":        "character",
		"title":           "错图角色",
		"representations": []map[string]any{{"resourceId": audRes.ID}},
	}); err == nil {
		t.Fatal("expected audio resource in representations to fail")
	}
	if _, err := h.execute(t, operations.ManualCaller(false), "asset.entity.upsert", "entity-bad-voice", map[string]any{
		"category": "character",
		"title":    "错音角色",
		"voice":    map[string]any{"sampleResourceId": imgRes.ID},
	}); err == nil {
		t.Fatal("expected image resource in voice sample to fail")
	}

	// 5. canvas.nodes.create with inline content (P0.6) + canvas.node.bind_asset with entity (P1-A).
	rev2 := updatedRes.Revision
	batchRes, err := h.execute(t, operations.ManualCaller(false), "canvas.nodes.create", "nodes-create-content", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": rev2,
		"nodes": []map[string]any{
			{"type": "text", "title": "分镜正文", "content": "雨夜咖啡馆推门特写"},
			{"type": "image", "title": "首帧图", "content": "9:16 竖屏特写，林晚回头"},
			{"type": "text", "title": "空角色槽"},
		},
	})
	if err != nil {
		t.Fatalf("canvas.nodes.create with content failed: %v", err)
	}
	createdNodes := batchRes.Result.(map[string]any)["created"].([]any)
	textNodeID := createdNodes[0].(map[string]any)["id"].(string)
	imgNodeID := createdNodes[1].(map[string]any)["id"].(string)
	slotNodeID := createdNodes[2].(map[string]any)["id"].(string)

	textMeta := nodeMeta(h.node(t, textNodeID))
	if textMeta["content"] != "雨夜咖啡馆推门特写" {
		t.Fatalf("expected text metadata.content populated, got %#v", textMeta)
	}
	if _, hasPrompt := textMeta["prompt"]; hasPrompt {
		t.Fatalf("expected text node without redundant metadata.prompt, got %#v", textMeta)
	}
	imgMeta := nodeMeta(h.node(t, imgNodeID))
	if imgMeta["prompt"] != "9:16 竖屏特写，林晚回头" {
		t.Fatalf("expected image metadata.prompt populated from content, got %#v", imgMeta)
	}

	// Reject conflicting prompt + content on canvas.nodes.create.
	if _, err := h.execute(t, operations.ManualCaller(false), "canvas.nodes.create", "nodes-create-conflict", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": batchRes.Revision,
		"nodes":            []map[string]any{{"type": "text", "title": "冲突", "prompt": "A", "content": "B"}},
	}); err == nil {
		t.Fatal("expected conflicting prompt and content to fail")
	}

	// Bind entity asset onto text node via canvas.node.bind_asset.
	bindRes, err := h.execute(t, operations.ManualCaller(false), "canvas.node.bind_asset", "bind-entity-1", map[string]any{
		"canvasId":         h.canvasID,
		"nodeId":           slotNodeID,
		"assetId":          assetID,
		"expectedRevision": batchRes.Revision,
	})
	if err != nil {
		t.Fatalf("canvas.node.bind_asset for entity failed: %v", err)
	}
	if bindRes.Result.(map[string]any)["category"] != "character" {
		t.Fatalf("unexpected bind entity result: %#v", bindRes.Result)
	}
	if nodeMeta(h.node(t, slotNodeID))["characterAssetId"] != assetID {
		t.Fatalf("expected bound slot node to reference %s", assetID)
	}

	// 6. AppendProductionReferenceMedia hydrates images for image/video, voice sample for video/audio, and skips portrait images for audio when voice sample exists.
	domain := h.service.BindDomain(nil)
	lookupRes := func(rid string) (*model.Resource, error) {
		return domain.OwnedReadyResource(h.userID, rid)
	}
	nodesMap := map[string]map[string]any{nodeID: h.node(t, nodeID)}

	// 6a. Audio target: gets referenceAudios, skips portrait referenceImages.
	audioInput := map[string]any{"prompt": "林晚说：你来晚了。"}
	if err := operations.AppendProductionReferenceMedia(
		audioInput,
		h.userID,
		operations.GenerationTarget{Kind: "audio", ReferenceNodeIDs: []string{nodeID}},
		nodesMap,
		lookupRes,
		domain.OwnedAsset,
	); err != nil {
		t.Fatalf("AppendProductionReferenceMedia audio failed: %v", err)
	}
	if auds, _ := audioInput["referenceAudios"].([]any); len(auds) != 1 {
		t.Fatalf("expected 1 hydrated referenceAudio, got %#v", audioInput["referenceAudios"])
	}
	if imgs, _ := audioInput["referenceImages"].([]any); len(imgs) != 0 {
		t.Fatalf("expected audio target to skip portrait referenceImages when voice sample exists, got %#v", imgs)
	}

	// 6b. Video target: gets BOTH referenceImages and referenceAudios.
	videoInput := map[string]any{"prompt": "林晚抬头看雨"}
	if err := operations.AppendProductionReferenceMedia(
		videoInput,
		h.userID,
		operations.GenerationTarget{Kind: "video", ReferenceNodeIDs: []string{nodeID}},
		nodesMap,
		lookupRes,
		domain.OwnedAsset,
	); err != nil {
		t.Fatalf("AppendProductionReferenceMedia video failed: %v", err)
	}
	if imgs, _ := videoInput["referenceImages"].([]any); len(imgs) != 1 {
		t.Fatalf("expected 1 hydrated referenceImage for video, got %#v", videoInput["referenceImages"])
	}
	if auds, _ := videoInput["referenceAudios"].([]any); len(auds) != 1 {
		t.Fatalf("expected 1 hydrated referenceAudio for video, got %#v", videoInput["referenceAudios"])
	}

	// 6c. Text-only entity card (no representations / voice) does NOT fail with generation_dependencies_not_ready.
	textOnlyRes, err := h.execute(t, operations.ManualCaller(false), "asset.entity.upsert", "entity-text-only", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": bindRes.Revision,
		"placeOnCanvas":    true,
		"category":         "environment",
		"title":            "深夜咖啡馆",
		"definition":       map[string]any{"description": "暖黄色吊灯与雨滴玻璃窗"},
	})
	if err != nil {
		t.Fatalf("text-only entity create failed: %v", err)
	}
	envNodeID := textOnlyRes.Result.(map[string]any)["nodeId"].(string)
	imgInput := map[string]any{"prompt": "空镜"}
	if err := operations.AppendProductionReferenceMedia(
		imgInput,
		h.userID,
		operations.GenerationTarget{Kind: "image", ReferenceNodeIDs: []string{envNodeID}},
		map[string]map[string]any{envNodeID: h.node(t, envNodeID)},
		lookupRes,
		domain.OwnedAsset,
	); err != nil {
		t.Fatalf("text-only entity should not fail reference media hydration: %v", err)
	}
	if !strings.Contains(imgInput["prompt"].(string), "暖黄色吊灯与雨滴玻璃窗") {
		t.Fatalf("expected text-only entity definition appended to prompt, got %#v", imgInput["prompt"])
	}
	_ = json.Marshal // keep json import clean if needed
}
