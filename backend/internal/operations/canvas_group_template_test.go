package operations_test

import (
	"testing"

	"infinite-canvas/backend/internal/operations"
)

func TestCanvasGroupTemplateManageRoundTrip(t *testing.T) {
	h := newHarness(t)
	caller := operations.ExternalCaller(false)

	// 1. Create a group containing existing node "n1"
	created, err := h.execute(t, caller, "canvas.region.manage", "tpl-region-create", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"action":           "create",
		"title":            "漫剧分镜起手",
		"nodeIds":          []string{"n1"},
		"collapsed":        false,
	})
	if err != nil {
		t.Fatalf("create group failed: %v", err)
	}
	regionID := created.Result.(map[string]any)["regionId"].(string)

	// 2. Save that group as a reusable template
	saved, err := h.execute(t, caller, "canvas.group_template.manage", "tpl-save", map[string]any{
		"action":      "save",
		"canvasId":    h.canvasID,
		"regionId":    regionID,
		"description": "雨夜短片标准模板",
		"tags":        []string{"漫剧", "视频"},
	})
	if err != nil {
		t.Fatalf("save group template failed: %v", err)
	}
	saveMap := saved.Result.(map[string]any)
	tplID, _ := saveMap["templateId"].(string)
	if tplID == "" || (saveMap["nodeCount"] != 1 && saveMap["nodeCount"] != float64(1)) {
		t.Fatalf("unexpected save result: %#v", saveMap)
	}

	// 3. List templates and verify it appears
	listed, err := h.execute(t, caller, "canvas.group_template.manage", "tpl-list", map[string]any{
		"action": "list",
	})
	if err != nil {
		t.Fatalf("list templates failed: %v", err)
	}
	listMap := listed.Result.(map[string]any)
	if listMap["count"] != 1 && listMap["count"] != float64(1) {
		t.Fatalf("expected 1 template, got %#v", listMap)
	}

	// 4. Insert the template into the canvas as a brand-new group with fresh IDs
	inserted, err := h.execute(t, caller, "canvas.group_template.manage", "tpl-insert", map[string]any{
		"action":           "insert",
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"templateId":       tplID,
	})
	if err != nil {
		t.Fatalf("insert template failed: %v", err)
	}
	insertMap := inserted.Result.(map[string]any)
	newRegionID, _ := insertMap["regionId"].(string)
	if newRegionID == "" || newRegionID == regionID {
		t.Fatalf("expected fresh region id != %q, got %q", regionID, newRegionID)
	}
	rawChildIDs, _ := insertMap["childIds"].([]any)
	if len(rawChildIDs) != 1 || rawChildIDs[0] == "n1" {
		if strIDs, ok := insertMap["childIds"].([]string); !ok || len(strIDs) != 1 || strIDs[0] == "n1" {
			t.Fatalf("expected 1 fresh child id != n1, got %#v", insertMap["childIds"])
		}
	}

	// 5. Delete the template and verify list is empty
	if _, err := h.execute(t, caller, "canvas.group_template.manage", "tpl-delete", map[string]any{
		"action":     "delete",
		"templateId": tplID,
	}); err != nil {
		t.Fatalf("delete template failed: %v", err)
	}
	afterList, err := h.execute(t, caller, "canvas.group_template.manage", "tpl-list-after", map[string]any{
		"action": "list",
	})
	if err != nil {
		t.Fatalf("list after delete failed: %v", err)
	}
	if afterList.Result.(map[string]any)["count"] != 0 && afterList.Result.(map[string]any)["count"] != float64(0) {
		t.Fatalf("expected 0 templates after delete, got %#v", afterList.Result)
	}
}

func TestCanvasGroupTemplateExternalInputSlotsRoundTrip(t *testing.T) {
	h := newHarness(t)
	caller := operations.ExternalCaller(false)

	// Add 2 external anchor nodes + 3 video nodes + wire both anchors to all 3 videos (6 boundary connections)
	nodesRes, err := h.execute(t, caller, "canvas.nodes.create", "slot-anchors", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"nodes": []map[string]any{
			{"type": "image", "title": "主角定妆图"},
			{"type": "image", "title": "巨龙参考图"},
			{"type": "video", "title": "镜头 1", "prompt": "shot 1"},
			{"type": "video", "title": "镜头 2", "prompt": "shot 2"},
			{"type": "video", "title": "镜头 3", "prompt": "shot 3"},
		},
	})
	if err != nil {
		t.Fatalf("create nodes failed: %v", err)
	}
	var createdIDs []string
	switch list := nodesRes.Result.(map[string]any)["created"].(type) {
	case []map[string]any:
		for _, item := range list {
			createdIDs = append(createdIDs, item["id"].(string))
		}
	case []any:
		for _, item := range list {
			createdIDs = append(createdIDs, item.(map[string]any)["id"].(string))
		}
	default:
		t.Fatalf("unexpected created list type: %T (%#v)", list, list)
	}
	if len(createdIDs) != 5 {
		t.Fatalf("expected 5 created nodes, got %#v", createdIDs)
	}
	anchorHeroID, anchorMonsterID, shot1ID, shot2ID, shot3ID := createdIDs[0], createdIDs[1], createdIDs[2], createdIDs[3], createdIDs[4]

	for i, shotID := range []string{shot1ID, shot2ID, shot3ID} {
		for j, anchorID := range []string{anchorHeroID, anchorMonsterID} {
			if _, err := h.execute(t, caller, "canvas.edge.create", "slot-edge-"+string(rune('a'+i))+string(rune('0'+j)), map[string]any{
				"canvasId":         h.canvasID,
				"expectedRevision": h.revisionNow(t),
				"fromNodeId":       anchorID,
				"toNodeId":         shotID,
			}); err != nil {
				t.Fatalf("create edge %s->%s failed: %v", anchorID, shotID, err)
			}
		}
	}

	created, err := h.execute(t, caller, "canvas.region.manage", "slot-region", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"action":           "create",
		"title":            "爆款三镜模板",
		"nodeIds":          []string{shot1ID, shot2ID, shot3ID},
		"collapsed":        false,
	})
	if err != nil {
		t.Fatalf("create group failed: %v", err)
	}
	regionID := created.Result.(map[string]any)["regionId"].(string)

	saved, err := h.execute(t, caller, "canvas.group_template.manage", "slot-save", map[string]any{
		"action":   "save",
		"canvasId": h.canvasID,
		"regionId": regionID,
	})
	if err != nil {
		t.Fatalf("save fillable template failed: %v", err)
	}
	saveMap := saved.Result.(map[string]any)
	tplID := saveMap["templateId"].(string)
	if saveMap["inputSlotCount"] != 2 && saveMap["inputSlotCount"] != float64(2) {
		t.Fatalf("expected inputSlotCount=2, got %#v", saveMap)
	}
	if saveMap["connectionCount"] != 6 && saveMap["connectionCount"] != float64(6) {
		t.Fatalf("expected connectionCount=6, got %#v", saveMap)
	}

	inserted, err := h.execute(t, caller, "canvas.group_template.manage", "slot-insert", map[string]any{
		"action":           "insert",
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"templateId":       tplID,
	})
	if err != nil {
		t.Fatalf("insert fillable template failed: %v", err)
	}
	insertMap := inserted.Result.(map[string]any)
	toStrings := func(v any) []string {
		switch items := v.(type) {
		case []string:
			return items
		case []any:
			out := make([]string, 0, len(items))
			for _, item := range items {
				if s, ok := item.(string); ok {
					out = append(out, s)
				}
			}
			return out
		default:
			return nil
		}
	}
	slotIDs := toStrings(insertMap["slotNodeIds"])
	childIDs := toStrings(insertMap["childIds"])
	if len(slotIDs) != 2 || len(childIDs) != 3 {
		t.Fatalf("expected 2 slot nodes and 3 child nodes, got %#v", insertMap)
	}
	if insertMap["connectionCount"] != 6 && insertMap["connectionCount"] != float64(6) {
		t.Fatalf("expected 6 inserted boundary connections, got %#v", insertMap)
	}

	// Verify inserted slot nodes do not land at negative X coordinates
	doc := h.document(t)
	slotSet := map[string]bool{}
	for _, id := range slotIDs {
		slotSet[id] = true
	}
	for _, raw := range doc["nodes"].([]any) {
		m, _ := raw.(map[string]any)
		if !slotSet[m["id"].(string)] {
			continue
		}
		pos, _ := m["position"].(map[string]any)
		x, _ := pos["x"].(float64)
		if x < 0 {
			t.Fatalf("inserted slot node %s landed at negative x=%.1f", m["id"], x)
		}
	}
}

func TestCanvasGroupTemplateDrawingAndColorGradeSlotsRoundTrip(t *testing.T) {
	h := newHarness(t)
	caller := operations.ExternalCaller(false)

	nodesRes, err := h.execute(t, caller, "canvas.nodes.create", "slot-dc-nodes", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"nodes": []map[string]any{
			{"type": "drawing", "title": "手绘草图"},
			{"type": "colorgrade", "title": "调色参考"},
			{"type": "video", "title": "目标镜头", "prompt": "animate"},
		},
	})
	if err != nil {
		t.Fatalf("create nodes failed: %v", err)
	}
	var ids []string
	for _, item := range nodesRes.Result.(map[string]any)["created"].([]any) {
		ids = append(ids, item.(map[string]any)["id"].(string))
	}
	if len(ids) != 3 {
		t.Fatalf("expected 3 nodes, got %v", ids)
	}
	for i, src := range ids[:2] {
		if _, err := h.execute(t, caller, "canvas.edge.create", "slot-dc-edge-"+string(rune('0'+i)), map[string]any{
			"canvasId":         h.canvasID,
			"expectedRevision": h.revisionNow(t),
			"fromNodeId":       src,
			"toNodeId":         ids[2],
		}); err != nil {
			t.Fatalf("create edge failed: %v", err)
		}
	}
	regRes, err := h.execute(t, caller, "canvas.region.manage", "slot-dc-reg", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"action":           "create",
		"title":            "草图调色槽位组",
		"nodeIds":          []string{ids[2]},
		"collapsed":        false,
	})
	if err != nil {
		t.Fatalf("create region failed: %v", err)
	}
	saveRes, err := h.execute(t, caller, "canvas.group_template.manage", "slot-dc-save", map[string]any{
		"action":   "save",
		"canvasId": h.canvasID,
		"regionId": regRes.Result.(map[string]any)["regionId"].(string),
	})
	if err != nil {
		t.Fatalf("save template failed: %v", err)
	}
	saveMap := saveRes.Result.(map[string]any)
	if saveMap["inputSlotCount"] != 2 && saveMap["inputSlotCount"] != float64(2) {
		t.Fatalf("expected drawing+colorgrade preserved as 2 input slots, got %#v", saveMap)
	}
}

func TestCanvasGroupTemplateBuiltinViralCloneTemplates(t *testing.T) {
	h := newHarness(t)
	caller := operations.ExternalCaller(false)

	// 1. list keeps user templates count == 0 while exposing 3 official built-in templates.
	listed, err := h.execute(t, caller, "canvas.group_template.manage", "builtin-list", map[string]any{
		"action": "list",
	})
	if err != nil {
		t.Fatalf("list failed: %v", err)
	}
	listMap := listed.Result.(map[string]any)
	if listMap["count"] != 0 && listMap["count"] != float64(0) {
		t.Fatalf("expected user template count 0, got %#v", listMap["count"])
	}
	var builtinCount int
	switch list := listMap["builtinTemplates"].(type) {
	case []map[string]any:
		builtinCount = len(list)
	case []any:
		builtinCount = len(list)
	}
	if builtinCount != 3 {
		t.Fatalf("expected 3 builtinTemplates, got %#v", listMap["builtinTemplates"])
	}

	// 2. insert built-in HappyWan swap template creates group + 2 external [待替换] slots + 1 video child + 2 connections.
	inserted, err := h.execute(t, caller, "canvas.group_template.manage", "builtin-insert", map[string]any{
		"action":           "insert",
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"templateId":       "builtin-clone-happywan-swap",
	})
	if err != nil {
		t.Fatalf("insert builtin template failed: %v", err)
	}
	insMap := inserted.Result.(map[string]any)
	if insMap["regionId"] == "" || (insMap["connectionCount"] != 2 && insMap["connectionCount"] != float64(2)) {
		t.Fatalf("unexpected builtin insert result: %#v", insMap)
	}
	var slotCount int
	switch list := insMap["slotNodeIds"].(type) {
	case []string:
		slotCount = len(list)
	case []any:
		slotCount = len(list)
	}
	if slotCount != 2 {
		t.Fatalf("expected 2 external slot nodes, got %#v", insMap["slotNodeIds"])
	}
	var childCount int
	switch list := insMap["childIds"].(type) {
	case []string:
		childCount = len(list)
	case []any:
		childCount = len(list)
	}
	if childCount != 1 {
		t.Fatalf("expected 1 child video node, got %#v", insMap["childIds"])
	}

	// 3. Verify remapped @[node:...] prompt mentions and videoReferenceOrder point to fresh slot IDs.
	var slotStrIDs []string
	for _, raw := range insMap["slotNodeIds"].([]any) {
		slotStrIDs = append(slotStrIDs, raw.(string))
	}
	if s, ok := insMap["slotNodeIds"].([]string); ok {
		slotStrIDs = s
	}
	var childVideoID string
	if s, ok := insMap["childIds"].([]string); ok && len(s) == 1 {
		childVideoID = s[0]
	} else if a, ok := insMap["childIds"].([]any); ok && len(a) == 1 {
		childVideoID = a[0].(string)
	}
	docBytes, err := h.service.UserCanvasProject(h.userID, h.canvasID)
	if err != nil {
		t.Fatalf("read canvas failed: %v", err)
	}
	docText := string(docBytes)
	if childVideoID == "" || !containsAll(docText, slotStrIDs) {
		t.Fatalf("expected inserted canvas doc to contain fresh slot IDs %v", slotStrIDs)
	}
	if containsAny(docText, []string{"@[node:slot_ref_video]", "@[node:slot_hero_image]"}) {
		t.Fatalf("template placeholder slot IDs leaked into inserted canvas doc")
	}

	// 4. Direct service delete and reserved ID shadowing are both rejected.
	if err := operations.DeleteCanvasGroupTemplate(h.service.Database(), h.userID, "builtin-clone-happywan-swap"); err == nil {
		t.Fatalf("expected DeleteCanvasGroupTemplate on built-in template to fail")
	}
	if _, err := operations.UpsertCanvasGroupTemplate(h.service.Database(), h.userID, operations.CanvasGroupTemplate{
		ID:    "builtin-clone-happywan-swap",
		Title: "shadow",
		Group: map[string]any{"id": "g", "type": "frame"},
		Nodes: []map[string]any{{"id": "n", "type": "video"}},
	}); err == nil {
		t.Fatalf("expected UpsertCanvasGroupTemplate with reserved built-in ID to fail")
	}
	if _, err := h.execute(t, caller, "canvas.group_template.manage", "builtin-delete", map[string]any{
		"action":     "delete",
		"templateId": "builtin-clone-happywan-swap",
	}); err == nil {
		t.Fatalf("expected deleting built-in template to fail")
	}
}

func containsAll(haystack string, needles []string) bool {
	for _, n := range needles {
		if !containsStr(haystack, n) {
			return false
		}
	}
	return true
}

func containsAny(haystack string, needles []string) bool {
	for _, n := range needles {
		if containsStr(haystack, n) {
			return true
		}
	}
	return false
}

func containsStr(s, sub string) bool {
	return len(sub) > 0 && len(s) >= len(sub) && indexStr(s, sub) >= 0
}

func indexStr(s, sub string) int {
	for i := 0; i <= len(s)-len(sub); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
