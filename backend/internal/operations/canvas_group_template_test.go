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
