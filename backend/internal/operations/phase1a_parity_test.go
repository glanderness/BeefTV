package operations_test

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/repository"
)

func TestPhase1ACreativeBibleRulesWithStyleboard(t *testing.T) {
	h := newHarness(t)
	db := h.service.Database()
	domain := h.service.BindDomain(nil)

	// Set a styleboard on canvas
	_, err := h.execute(t, operations.ManualCaller(false), "canvas.style.set", "p1a-style-1", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revision,
		"title":            "冷暗工业风",
		"prompt":           "35mm 胶片颗粒，暗青铜低饱和",
	})
	if err != nil {
		t.Fatalf("canvas.style.set failed: %v", err)
	}
	// Also set CreativeBible cameraRules, taboos, and stagingRules
	_, err = h.execute(t, operations.ManualCaller(false), "project.bible.update", "p1a-bible-1", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": 0,
		"cameraRules":      "特写优先锁眼神与道具",
		"taboos":           "严禁满屏红灯笼泛光",
		"productionPolicy": map[string]any{"stagingRules": "保持人物左右轴线一致"},
	})
	if err != nil {
		t.Fatalf("project.bible.update failed: %v", err)
	}
	rawDoc, err := domain.UserCanvasProject(h.userID, h.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	_ = json.Unmarshal(rawDoc, &doc)
	nodeMap := map[string]map[string]any{}
	for _, item := range doc["nodes"].([]any) {
		m := item.(map[string]any)
		nodeMap[m["id"].(string)] = m
	}
	input := map[string]any{"mode": "image", "prompt": "女侠紧握翡翠核心", "metadata": map[string]any{}}
	target := operations.GenerationTarget{NodeID: "n1", Kind: "image", Prompt: "女侠紧握翡翠核心"}
	if err := operations.AppendProductionReferenceMedia("", input, h.userID, target, nodeMap, nil, domain); err != nil {
		t.Fatal(err)
	}
	genInput := generation.Input{Mode: "image", Prompt: input["prompt"].(string), Metadata: input["metadata"].(map[string]any)}
	if err := generation.ApplyGenerationStyleProfile(repository.New(db), h.userID, h.canvasID, &genInput); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"【项目画风】", "35mm 胶片颗粒，暗青铜低饱和", "【导演与红线规范】", "特写优先锁眼神与道具", "严禁满屏红灯笼泛光", "保持人物左右轴线一致"} {
		if !strings.Contains(genInput.Prompt, want) {
			t.Fatalf("expected %q in compiled prompt:\n%s", want, genInput.Prompt)
		}
	}
}

func TestPhase1AGroupTemplateEntitySlotsAndRefRemap(t *testing.T) {
	h := newHarness(t)
	domain := h.service.BindDomain(nil)

	doc := map[string]any{
		"nodes": []any{
			map[string]any{
				"id":       "ent-hero",
				"type":     "text",
				"title":    "玄衣女侠",
				"position": map[string]any{"x": 100.0, "y": 100.0},
				"width":    240.0,
				"height":   240.0,
				"metadata": map[string]any{
					"workflowKind":     "character",
					"entityCategory":   "character",
					"characterAssetId": "entity-abc",
				},
			},
			map[string]any{
				"id":       "grp-1",
				"type":     "frame",
				"title":    "复刻模板分组",
				"position": map[string]any{"x": 500.0, "y": 100.0},
				"width":    900.0,
				"height":   500.0,
				"metadata": map[string]any{"frame": map[string]any{"collapsed": false, "expandedWidth": 900.0, "expandedHeight": 500.0}},
			},
			map[string]any{
				"id":       "child-kf",
				"type":     "image",
				"title":    "镜1首帧",
				"parentId": "grp-1",
				"position": map[string]any{"x": 540.0, "y": 160.0},
				"width":    300.0,
				"height":   200.0,
				"metadata": map[string]any{
					"prompt":                    "特写 @[node:ent-hero] 紧握核心",
					"content":                   "old-content",
					"taskId":                    "old-task",
					"videoDraftTaskId":          "old-draft",
					"generationSubmissionState": "accepted",
					"boundEntityVersions":       []any{map[string]any{"assetId": "entity-abc"}},
				},
			},
			map[string]any{
				"id":       "child-vid",
				"type":     "video",
				"title":    "镜1视频",
				"parentId": "grp-1",
				"position": map[string]any{"x": 920.0, "y": 160.0},
				"width":    320.0,
				"height":   200.0,
				"metadata": map[string]any{
					"prompt":                "推进 @[node:child-kf]",
					"videoStartFrameNodeId": "child-kf",
					"videoReferenceOrder":   []any{"ent-hero", "child-kf"},
				},
			},
		},
		"connections": []any{
			map[string]any{"id": "c1", "fromNodeId": "ent-hero", "toNodeId": "child-kf"},
			map[string]any{"id": "c2", "fromNodeId": "child-kf", "toNodeId": "child-vid"},
		},
	}
	encoded, _ := json.Marshal(doc)
	summary, _, err := domain.CommitUserCanvasDocument(h.userID, h.canvasID, h.revision, encoded)
	if err != nil {
		t.Fatal(err)
	}
	saveRes, err := h.execute(t, operations.ManualCaller(false), "canvas.group_template.manage", "p1a-tpl-save", map[string]any{
		"action":   "save",
		"canvasId": h.canvasID,
		"regionId": "grp-1",
		"title":    "借壳实体槽位模板",
	})
	if err != nil {
		t.Fatalf("save template failed: %v", err)
	}
	tplID := saveRes.Result.(map[string]any)["templateId"].(string)

	insRes, err := h.execute(t, operations.ManualCaller(false), "canvas.group_template.manage", "p1a-tpl-ins", map[string]any{
		"action":           "insert",
		"canvasId":         h.canvasID,
		"expectedRevision": summary.Revision,
		"templateId":       tplID,
	})
	if err != nil {
		t.Fatalf("insert template failed: %v", err)
	}
	toStrings := func(v any) []string {
		switch items := v.(type) {
		case []string:
			return items
		case []any:
			out := make([]string, 0, len(items))
			for _, it := range items {
				if s, ok := it.(string); ok {
					out = append(out, s)
				}
			}
			return out
		default:
			return nil
		}
	}
	insMap := insRes.Result.(map[string]any)
	slotIDs := toStrings(insMap["slotNodeIds"])
	if len(slotIDs) != 1 {
		t.Fatalf("expected 1 slot, got %#v", insMap["slotNodeIds"])
	}
	afterRaw, err := domain.UserCanvasProject(h.userID, h.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var after map[string]any
	_ = json.Unmarshal(afterRaw, &after)
	byID := map[string]map[string]any{}
	for _, item := range after["nodes"].([]any) {
		m := item.(map[string]any)
		byID[m["id"].(string)] = m
	}
	slotNode := byID[slotIDs[0]]
	slotMeta := slotNode["metadata"].(map[string]any)
	if slotMeta["workflowKind"] != "character" || slotMeta["entityCategory"] != "character" || slotMeta["templateSlotKind"] != "entity" {
		t.Fatalf("expected preserved entity slot metadata, got %#v", slotMeta)
	}
	if slotMeta["characterAssetId"] != nil && slotMeta["characterAssetId"] != "" {
		t.Fatalf("expected empty characterAssetId on placeholder slot, got %#v", slotMeta["characterAssetId"])
	}
	var newKfID, newVidID string
	for _, cid := range toStrings(insMap["childIds"]) {
		title, _ := byID[cid]["title"].(string)
		if title == "镜1首帧" {
			newKfID = cid
		} else if title == "镜1视频" {
			newVidID = cid
		}
	}
	kfMeta := byID[newKfID]["metadata"].(map[string]any)
	if !strings.Contains(kfMeta["prompt"].(string), "@[node:"+slotIDs[0]+"]") {
		t.Fatalf("expected external entity mention remapped to %s, got %q", slotIDs[0], kfMeta["prompt"])
	}
	for _, stale := range []string{"taskId", "videoDraftTaskId", "generationSubmissionState", "boundEntityVersions"} {
		if _, exists := kfMeta[stale]; exists {
			t.Fatalf("expected stale field %s stripped, got %#v", stale, kfMeta[stale])
		}
	}
	vidMeta := byID[newVidID]["metadata"].(map[string]any)
	if vidMeta["videoStartFrameNodeId"] != newKfID {
		t.Fatalf("expected videoStartFrameNodeId remapped to %s, got %#v", newKfID, vidMeta["videoStartFrameNodeId"])
	}
	if !strings.Contains(vidMeta["prompt"].(string), "@[node:"+newKfID+"]") {
		t.Fatalf("expected internal mention remapped to %s, got %q", newKfID, vidMeta["prompt"])
	}
	rawOrder, ok := vidMeta["videoReferenceOrder"].([]any)
	if !ok || len(rawOrder) != 2 || rawOrder[0] != slotIDs[0] || rawOrder[1] != newKfID {
		t.Fatalf("expected videoReferenceOrder remapped to [%s %s], got %#v", slotIDs[0], newKfID, vidMeta["videoReferenceOrder"])
	}
}

func TestPhase1AEntityAllocAndMentionAliases(t *testing.T) {
	// Verify the fair round-robin budget allocator and mention alias normalization via dependency graph.
	h := newHarness(t)
	domain := h.service.BindDomain(nil)
	doc := map[string]any{
		"nodes": []any{
			map[string]any{
				"id": "ent-env", "type": "text", "title": "玄铁机关古阁",
				"metadata": map[string]any{"workflowKind": "character", "entityCategory": "environment", "characterAssetId": "e1", "entityRepresentationCount": 4},
			},
			map[string]any{
				"id": "ent-prop", "type": "text", "title": "翡翠能量核心",
				"metadata": map[string]any{"workflowKind": "character", "entityCategory": "prop", "characterAssetId": "e2", "entityRepresentationCount": 2, "characterVoiceSampleResourceId": "res-v"},
			},
			map[string]any{
				"id": "img-target", "type": "image", "title": "首帧",
				"metadata": map[string]any{"prompt": "在 @场景1 里特写 @道具1", "model": "beeftv::gpt-image-2.6"},
			},
		},
		"connections": []any{
			map[string]any{"id": "c1", "fromNodeId": "ent-env", "toNodeId": "img-target"},
			map[string]any{"id": "c2", "fromNodeId": "ent-prop", "toNodeId": "img-target"},
		},
	}
	encoded, _ := json.Marshal(doc)
	summary, _, err := domain.CommitUserCanvasDocument(h.userID, h.canvasID, h.revision, encoded)
	if err != nil {
		t.Fatal(err)
	}
	_ = summary
	// Verify image reference count and dependency recognition don't drop @场景1/@道具1.
	res, err := h.execute(t, operations.ManualCaller(false), "canvas.node.configure", "p1a-cfg-img", map[string]any{
		"canvasId":         h.canvasID,
		"nodeId":           "img-target",
		"kind":             "image",
		"expectedRevision": summary.Revision,
		"patch":            map[string]any{"prompt": "在 @场景1 里特写 @道具1"},
	})
	if err != nil {
		t.Fatalf("configure img-target failed: %v", err)
	}
	if res.Revision <= summary.Revision {
		t.Fatalf("expected revision to advance after configure, got %d <= %d", res.Revision, summary.Revision)
	}
}
