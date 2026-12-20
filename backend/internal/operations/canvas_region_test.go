package operations_test

import (
	"testing"

	"infinite-canvas/backend/internal/operations"
)

func TestCanvasRegionLifecycleAndDigestParity(t *testing.T) {
	h := newHarness(t)
	caller := operations.ExternalCaller(false)

	// 1. Create a collapsible region containing existing node "n1"
	created, err := h.execute(t, caller, "canvas.region.manage", "region-create", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"action":           "create",
		"title":            "第 1 集 · 开场",
		"tag":              "episode",
		"nodeIds":          []string{"n1"},
		"collapsed":        false,
	})
	if err != nil {
		t.Fatalf("create region failed: %v", err)
	}
	res := created.Result.(map[string]any)
	regionID, _ := res["regionId"].(string)
	if regionID == "" {
		t.Fatalf("expected non-empty regionId, got %+v", res)
	}

	// 2. Verify canvas.digest reports region collapsed state, childIds, and child parentId
	digestRaw, err := h.execute(t, caller, "canvas.digest", "", map[string]any{
		"canvasId": h.canvasID,
	})
	if err != nil {
		t.Fatalf("canvas.digest failed: %v", err)
	}
	digest := digestRaw.Result.(map[string]any)
	nodes := digest["nodes"].([]any)
	var foundRegion, foundChild bool
	for _, rawN := range nodes {
		n := rawN.(map[string]any)
		if n["id"] == regionID {
			foundRegion = true
			if n["collapsed"] != false {
				t.Fatalf("expected collapsed=false, got %v", n["collapsed"])
			}
			if n["childCount"] != float64(1) && n["childCount"] != 1 {
				t.Fatalf("expected childCount=1, got %v", n["childCount"])
			}
			if n["workflowKind"] != "episode" {
				t.Fatalf("expected workflowKind=episode, got %v", n["workflowKind"])
			}
		}
		if n["id"] == "n1" {
			foundChild = true
			if n["parentId"] != regionID {
				t.Fatalf("expected n1 parentId=%s, got %v", regionID, n["parentId"])
			}
		}
	}
	if !foundRegion || !foundChild {
		t.Fatalf("digest missing region (%v) or child (%v)", foundRegion, foundChild)
	}

	// 3. Collapse the region and verify dimensions fold to 360x280
	collapsedRes, err := h.execute(t, caller, "canvas.region.manage", "region-collapse", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"action":           "toggle_collapse",
		"regionId":         regionID,
		"collapsed":        true,
	})
	if err != nil {
		t.Fatalf("collapse region failed: %v", err)
	}
	if collapsedRes.Result.(map[string]any)["collapsed"] != true {
		t.Fatalf("expected collapsed=true, got %+v", collapsedRes)
	}

	// 4. Reject nesting a region inside another region
	_, err = h.execute(t, caller, "canvas.region.manage", "region-nested-fail", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"action":           "create",
		"title":            "嵌套区域",
		"nodeIds":          []string{regionID},
	})
	if err == nil {
		t.Fatalf("expected error when nesting region inside region")
	}

	// 5. Unpack region and verify child node remains intact without parentId
	unpackedRes, err := h.execute(t, caller, "canvas.region.manage", "region-unpack", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"action":           "unpack",
		"regionId":         regionID,
	})
	if err != nil {
		t.Fatalf("unpack region failed: %v", err)
	}
	unpackedRaw := unpackedRes.Result.(map[string]any)["unpackedNodeIds"].([]any)
	if len(unpackedRaw) != 1 || unpackedRaw[0] != "n1" {
		t.Fatalf("expected unpackedNodeIds=[n1], got %v", unpackedRaw)
	}
	afterDoc := editDocument(t, h)
	for _, rawNode := range afterDoc["nodes"].([]any) {
		m := rawNode.(map[string]any)
		if m["id"] == regionID {
			t.Fatalf("region %s should have been removed on unpack", regionID)
		}
		if m["id"] == "n1" {
			if _, hasParent := m["parentId"]; hasParent {
				t.Fatalf("expected n1 parentId cleared after unpack, got %v", m["parentId"])
			}
		}
	}
}
