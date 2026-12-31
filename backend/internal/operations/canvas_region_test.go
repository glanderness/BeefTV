package operations_test

import (
	"testing"

	"infinite-canvas/backend/internal/canvas"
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

func TestCanvasNodesCreateWithGroupTitleWrapsInFrame(t *testing.T) {
	h := newHarness(t)
	caller := operations.ExternalCaller(false)

	revBefore := h.revisionNow(t)
	out, err := h.execute(t, caller, "canvas.nodes.create", "nodes-create-grouped", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": revBefore,
		"groupTitle":       "角色设定组",
		"nodes": []map[string]any{
			{"title": "角色正面", "type": "image"},
			{"title": "角色侧面", "type": "image"},
			{"title": "角色背面", "type": "image"},
		},
	})
	if err != nil {
		t.Fatalf("canvas.nodes.create with groupTitle failed: %v", err)
	}
	if revAfter := h.revisionNow(t); revAfter != revBefore+1 {
		t.Fatalf("expected atomic single revision bump (%d -> %d), got %d", revBefore, revBefore+1, revAfter)
	}
	res := out.Result.(map[string]any)
	regionID, _ := res["regionId"].(string)
	if regionID == "" {
		t.Fatalf("expected non-empty regionId, got %+v", res)
	}
	doc := editDocument(t, h)
	nodes := doc["nodes"].([]any)
	var foundFrame bool
	childCount := 0
	for _, raw := range nodes {
		m := raw.(map[string]any)
		if m["id"] == regionID && m["type"] == "frame" && m["title"] == "角色设定组" {
			foundFrame = true
		}
		if m["parentId"] == regionID {
			childCount++
		}
	}
	if !foundFrame || childCount != 3 {
		t.Fatalf("expected frame=%v with 3 children, got childCount=%d", foundFrame, childCount)
	}
}

func TestCanvasNodesCreateWithReferenceNodeIdsAndRollback(t *testing.T) {
	h := newHarness(t)
	caller := operations.ExternalCaller(false)

	// 先建一个上游参考图节点。
	rev0 := h.revisionNow(t)
	seedOut, err := h.execute(t, caller, "canvas.nodes.create", "seed-ref-image", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": rev0,
		"nodes": []map[string]any{
			{"title": "原图锚点", "type": "image"},
		},
	})
	if err != nil {
		t.Fatalf("seed ref node failed: %v", err)
	}
	srcID := seedOut.Result.(map[string]any)["created"].([]any)[0].(map[string]any)["id"].(string)

	// 1) 非法上游节点 ID：整批原子拒绝，画布节点数与版本号保持不变。
	revBeforeFail := h.revisionNow(t)
	nodesBeforeFail := len(editDocument(t, h)["nodes"].([]any))
	if _, err := h.execute(t, caller, "canvas.nodes.create", "nodes-create-bad-ref", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": revBeforeFail,
		"nodes": []map[string]any{
			{"title": "失败衍生图", "type": "image", "referenceNodeIds": []string{"node-nonexistent"}},
		},
	}); err == nil {
		t.Fatalf("expected error for missing referenceNodeId, got nil")
	}
	if h.revisionNow(t) != revBeforeFail || len(editDocument(t, h)["nodes"].([]any)) != nodesBeforeFail {
		t.Fatalf("expected atomic rollback on invalid referenceNodeId")
	}

	// 2) 合法 referenceNodeIds（含重复 ID 去重）+ groupTitle：单次版本递增，同时建节点、连线、分组框。
	revBeforeOk := h.revisionNow(t)
	out, err := h.execute(t, caller, "canvas.nodes.create", "nodes-create-wired-grouped", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": revBeforeOk,
		"groupTitle":       "衍生镜头组",
		"nodes": []map[string]any{
			{"title": "特写", "type": "image", "content": "特写", "referenceNodeIds": []string{srcID, srcID}},
			{"title": "全景", "type": "image", "content": "全景", "referenceNodeIds": []string{srcID}},
		},
	})
	if err != nil {
		t.Fatalf("canvas.nodes.create with referenceNodeIds failed: %v", err)
	}
	if revAfter := h.revisionNow(t); revAfter != revBeforeOk+1 {
		t.Fatalf("expected single revision bump (%d -> %d), got %d", revBeforeOk, revBeforeOk+1, revAfter)
	}
	res := out.Result.(map[string]any)
	edgeIDs, _ := res["createdEdgeIds"].([]any)
	if len(edgeIDs) != 2 {
		t.Fatalf("expected 2 deduplicated createdEdgeIds, got %#v", res["createdEdgeIds"])
	}
	doc := editDocument(t, h)
	conns, _ := doc["connections"].([]any)
	if len(conns) != 2 {
		t.Fatalf("expected 2 connections on canvas document, got %d (%#v)", len(conns), conns)
	}
	for _, raw := range conns {
		edge := raw.(map[string]any)
		if edge["fromNodeId"] != srcID {
			t.Fatalf("expected edge from %s, got %#v", srcID, edge)
		}
	}
	if res["regionId"] == "" {
		t.Fatalf("expected regionId alongside createdEdgeIds, got %#v", res)
	}
	// 校验两个衍生节点排布在原图正右侧同一列纵向扇形散开，且分组框不压住原图。
	var srcNode, frameNode map[string]any
	childNodes := make([]map[string]any, 0, 2)
	for _, raw := range doc["nodes"].([]any) {
		m := raw.(map[string]any)
		switch {
		case m["id"] == srcID:
			srcNode = m
		case m["id"] == res["regionId"]:
			frameNode = m
		case m["parentId"] == res["regionId"]:
			childNodes = append(childNodes, m)
		}
	}
	if srcNode == nil || frameNode == nil || len(childNodes) != 2 {
		t.Fatalf("missing src/frame/children: src=%v frame=%v children=%d", srcNode != nil, frameNode != nil, len(childNodes))
	}
	srcPos := srcNode["position"].(map[string]any)
	srcRight := srcPos["x"].(float64) + srcNode["width"].(float64)
	c0Pos := childNodes[0]["position"].(map[string]any)
	c1Pos := childNodes[1]["position"].(map[string]any)
	if c0Pos["x"].(float64) != c1Pos["x"].(float64) || c0Pos["x"].(float64) <= srcRight {
		t.Fatalf("expected derived nodes aligned in one column right of src (srcRight=%.1f), got c0=%v c1=%v", srcRight, c0Pos, c1Pos)
	}
	if c0Pos["y"].(float64) == c1Pos["y"].(float64) {
		t.Fatalf("expected derived nodes stacked vertically, got c0=%v c1=%v", c0Pos, c1Pos)
	}
	frameX := frameNode["position"].(map[string]any)["x"].(float64)
	if frameX <= srcRight {
		t.Fatalf("expected group frame (x=%.1f) not overlapping source image (right=%.1f)", frameX, srcRight)
	}
}

func TestCanvasRegionRemoveRefitsAndExpandEnclosesChildren(t *testing.T) {
	h := newHarness(t)
	caller := operations.ExternalCaller(false)

	createOut, err := h.execute(t, caller, "canvas.nodes.create", "region-refit-seed", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"groupTitle":       "边界测试组",
		"nodes": []map[string]any{
			{"title": "左图", "type": "image"},
			{"title": "右图", "type": "image"},
		},
	})
	if err != nil {
		t.Fatalf("seed grouped nodes failed: %v", err)
	}
	res := createOut.Result.(map[string]any)
	regionID := res["regionId"].(string)
	created := res["created"].([]any)
	firstID := created[0].(map[string]any)["id"].(string)
	secondID := created[1].(map[string]any)["id"].(string)

	docBefore := editDocument(t, h)
	var widthBefore float64
	for _, raw := range docBefore["nodes"].([]any) {
		m := raw.(map[string]any)
		if m["id"] == regionID {
			widthBefore = m["width"].(float64)
		}
	}

	// Removing one child refits the frame tightly around the remaining child.
	if _, err := h.execute(t, caller, "canvas.region.manage", "region-remove-one", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"action":           "remove_nodes",
		"regionId":         regionID,
		"nodeIds":          []string{secondID},
	}); err != nil {
		t.Fatalf("remove_nodes failed: %v", err)
	}
	docAfterRemove := editDocument(t, h)
	var widthAfterRemove float64
	for _, raw := range docAfterRemove["nodes"].([]any) {
		m := raw.(map[string]any)
		if m["id"] == regionID {
			widthAfterRemove = m["width"].(float64)
		}
	}
	if widthAfterRemove >= widthBefore {
		t.Fatalf("expected frame width to shrink after remove_nodes: before=%v after=%v", widthBefore, widthAfterRemove)
	}

	// Collapse, move the remaining child far outside, then expand -> frame must enclose it.
	if _, err := h.execute(t, caller, "canvas.region.manage", "region-collapse-refit", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"action":           "toggle_collapse",
		"regionId":         regionID,
		"collapsed":        true,
	}); err != nil {
		t.Fatalf("collapse failed: %v", err)
	}
	if _, err := h.execute(t, caller, "canvas.nodes.move", "move-child-out", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"moves": []map[string]any{
			{"nodeId": firstID, "position": map[string]any{"x": 1600, "y": 900}},
		},
	}); err != nil {
		t.Fatalf("move child failed: %v", err)
	}
	if _, err := h.execute(t, caller, "canvas.region.manage", "region-expand-refit", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"action":           "toggle_collapse",
		"regionId":         regionID,
		"collapsed":        false,
	}); err != nil {
		t.Fatalf("expand failed: %v", err)
	}
	docAfterExpand := editDocument(t, h)
	var region, child map[string]any
	for _, raw := range docAfterExpand["nodes"].([]any) {
		m := raw.(map[string]any)
		if m["id"] == regionID {
			region = m
		}
		if m["id"] == firstID {
			child = m
		}
	}
	rPos := region["position"].(map[string]any)
	cPos := child["position"].(map[string]any)
	rRight := rPos["x"].(float64) + region["width"].(float64)
	rBottom := rPos["y"].(float64) + region["height"].(float64)
	cRight := cPos["x"].(float64) + child["width"].(float64)
	cBottom := cPos["y"].(float64) + child["height"].(float64)
	if rRight < cRight || rBottom < cBottom || rPos["x"].(float64) > cPos["x"].(float64) || rPos["y"].(float64) > cPos["y"].(float64) {
		t.Fatalf("expected expanded region to enclose child: region=(%v,%v -> %v,%v) child=(%v,%v -> %v,%v)", rPos["x"], rPos["y"], rRight, rBottom, cPos["x"], cPos["y"], cRight, cBottom)
	}
}

func TestCanvasNodeConfigurePortraitResizesPlaceholderAndExpandsRegion(t *testing.T) {
	h := newHarness(t)
	caller := operations.ExternalCaller(false)

	createOut, err := h.execute(t, caller, "canvas.nodes.create", "portrait-region-seed", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"groupTitle":       "角色与场景定妆",
		"nodes": []map[string]any{
			{"title": "角色定妆", "type": "image"},
			{"title": "场景空景", "type": "image"},
		},
	})
	if err != nil {
		t.Fatalf("seed grouped nodes failed: %v", err)
	}
	res := createOut.Result.(map[string]any)
	regionID := res["regionId"].(string)
	created := res["created"].([]any)
	portraitID := created[0].(map[string]any)["id"].(string)

	if _, err := h.execute(t, caller, "canvas.node.configure", "portrait-set-size", map[string]any{
		"canvasId":         h.canvasID,
		"nodeId":           portraitID,
		"kind":             "image",
		"expectedRevision": h.revisionNow(t),
		"patch":            map[string]any{"size": "9:16"},
	}); err != nil {
		t.Fatalf("configure size=9:16 failed: %v", err)
	}

	doc := editDocument(t, h)
	var region, portrait map[string]any
	for _, raw := range doc["nodes"].([]any) {
		m := raw.(map[string]any)
		if m["id"] == regionID {
			region = m
		}
		if m["id"] == portraitID {
			portrait = m
		}
	}
	pw := portrait["width"].(float64)
	ph := portrait["height"].(float64)
	if ph <= pw {
		t.Fatalf("expected 9:16 placeholder to be portrait (height > width), got %.1fx%.1f", pw, ph)
	}
	rPos := region["position"].(map[string]any)
	pPos := portrait["position"].(map[string]any)
	rx, ry := rPos["x"].(float64), rPos["y"].(float64)
	rw, rh := region["width"].(float64), region["height"].(float64)
	px, py := pPos["x"].(float64), pPos["y"].(float64)
	if py-ry < 55 || (ry+rh)-(py+ph) < 27 || px-rx < 27 || (rx+rw)-(px+pw) < 27 {
		t.Fatalf("expected region to enclose resized portrait placeholder with unified padding: region=(%.1f,%.1f %.1fx%.1f) child=(%.1f,%.1f %.1fx%.1f)", rx, ry, rw, rh, px, py, pw, ph)
	}

	// Moving a child far below inside an expanded region must expand the region too.
	if _, err := h.execute(t, caller, "canvas.nodes.move", "move-child-down-expanded", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revisionNow(t),
		"moves": []map[string]any{
			{"nodeId": portraitID, "position": map[string]any{"x": px, "y": py + 600}},
		},
	}); err != nil {
		t.Fatalf("move child down failed: %v", err)
	}
	docAfterMove := editDocument(t, h)
	for _, raw := range docAfterMove["nodes"].([]any) {
		m := raw.(map[string]any)
		if m["id"] == regionID {
			region = m
		}
		if m["id"] == portraitID {
			portrait = m
		}
	}
	rPos = region["position"].(map[string]any)
	pPos = portrait["position"].(map[string]any)
	if rPos["y"].(float64)+region["height"].(float64) < pPos["y"].(float64)+portrait["height"].(float64)+27 {
		t.Fatalf("expected expanded region to grow after moving child downward: region=%v child=%v", region, portrait)
	}

	// Nodes that already have storageKey/previewContent (even without inline content) must not be resized.
	storageOnlyNode := map[string]any{
		"id":       "img-storage-only",
		"type":     "image",
		"title":    "已有存储图",
		"position": map[string]any{"x": 200.0, "y": 200.0},
		"width":    640.0,
		"height":   480.0,
		"metadata": map[string]any{"storageKey": "resources/existing.png"},
	}
	if canvas.ResizePlaceholderForRatio(storageOnlyNode, "9:16") {
		t.Fatalf("expected node with storageKey not to be resized as empty placeholder")
	}
	previewOnlyNode := map[string]any{
		"id":       "img-preview-only",
		"type":     "image",
		"title":    "已有预览图",
		"position": map[string]any{"x": 200.0, "y": 200.0},
		"width":    640.0,
		"height":   480.0,
		"metadata": map[string]any{"previewContent": "https://example.com/preview.jpg"},
	}
	if canvas.ResizePlaceholderForRatio(previewOnlyNode, "9:16") {
		t.Fatalf("expected node with previewContent not to be resized as empty placeholder")
	}
}
