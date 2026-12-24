package canvas

import (
	"encoding/json"
	"math"
	"testing"
)

func assertNodesNoOverlap(t *testing.T, nodes []any) {
	t.Helper()
	rects := make([]struct {
		title string
		rect  layoutRect
	}, 0, len(nodes))
	for _, raw := range nodes {
		m, ok := raw.(map[string]any)
		if !ok || (canvasNodeType(m) == "frame" && !isCollapsedFrame(m)) {
			continue
		}
		title, _ := m["title"].(string)
		rects = append(rects, struct {
			title string
			rect  layoutRect
		}{title: title, rect: layoutNodeRect(m)})
	}
	for i := 0; i < len(rects); i++ {
		for j := i + 1; j < len(rects); j++ {
			if rects[i].rect.overlaps(rects[j].rect, 0) {
				t.Fatalf("nodes %q (%+v) and %q (%+v) overlap", rects[i].title, rects[i].rect, rects[j].title, rects[j].rect)
			}
		}
	}
}

func TestCreateCanvasNodesFanOutSingleRefCentered(t *testing.T) {
	doc := map[string]any{
		"nodes": []any{
			map[string]any{
				"id":       "ref-1",
				"type":     "image",
				"title":    "参考原图",
				"position": map[string]any{"x": 100.0, "y": 500.0},
				"width":    360.0,
				"height":   360.0,
			},
		},
	}
	created, err := CreateCanvasNodesInDoc(doc, []NodeDraft{
		{Title: "特写", Type: "image", ReferenceNodeIDs: []string{"ref-1"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	dst := layoutNodeRect(findCanvasNode(doc, created[0].ID))
	wantX := 100.0 + 360.0 + referenceAnchorGapX
	if dst.x != wantX {
		t.Fatalf("dst.x = %.1f, want %.1f", dst.x, wantX)
	}
	refCenterY := 500.0 + 180.0
	dstCenterY := dst.y + dst.h/2
	if math.Abs(dstCenterY-refCenterY) > 0.5 {
		t.Fatalf("dstCenterY = %.1f, want refCenterY %.1f", dstCenterY, refCenterY)
	}
}

func TestCreateCanvasNodesFanOutBatchSameRefStacksVertically(t *testing.T) {
	doc := map[string]any{
		"nodes": []any{
			map[string]any{
				"id":       "ref-1",
				"type":     "image",
				"title":    "参考原图",
				"position": map[string]any{"x": 120.0, "y": 600.0},
				"width":    360.0,
				"height":   360.0,
			},
		},
	}
	created, err := CreateCanvasNodesInDoc(doc, []NodeDraft{
		{Title: "特写镜头", Type: "image", ReferenceNodeIDs: []string{"ref-1"}},
		{Title: "中景镜头", Type: "image", ReferenceNodeIDs: []string{"ref-1"}},
		{Title: "全景镜头", Type: "image", ReferenceNodeIDs: []string{"ref-1"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	wantX := 120.0 + 360.0 + referenceAnchorGapX
	rects := make([]layoutRect, 3)
	for i, cn := range created {
		rects[i] = layoutNodeRect(findCanvasNode(doc, cn.ID))
		if rects[i].x != wantX {
			t.Fatalf("node %d x = %.1f, want %.1f", i, rects[i].x, wantX)
		}
		if i > 0 && rects[i].y < rects[i-1].y+rects[i-1].h+batchRowGap-0.5 {
			t.Fatalf("node %d y = %.1f should be below node %d bottom+gap %.1f", i, rects[i].y, i-1, rects[i-1].y+rects[i-1].h+batchRowGap)
		}
	}
	groupCenterY := (rects[0].y + rects[2].y + rects[2].h) / 2
	if math.Abs(groupCenterY-780.0) > 0.5 {
		t.Fatalf("groupCenterY = %.1f, want 780.0", groupCenterY)
	}
	assertNodesNoOverlap(t, canvasDocNodes(doc))
}

func TestCreateCanvasNodesFanOutSequentialCallsAvoidOverlap(t *testing.T) {
	doc := map[string]any{
		"nodes": []any{
			map[string]any{
				"id":       "ref-1",
				"type":     "image",
				"title":    "参考原图",
				"position": map[string]any{"x": 120.0, "y": 200.0},
				"width":    360.0,
				"height":   360.0,
			},
			map[string]any{
				"id":       "far-right",
				"type":     "image",
				"title":    "无关远端节点",
				"position": map[string]any{"x": 2600.0, "y": 160.0},
				"width":    400.0,
				"height":   300.0,
			},
		},
	}
	wantX := 120.0 + 360.0 + referenceAnchorGapX
	for _, title := range []string{"衍生1", "衍生2", "衍生3"} {
		created, err := CreateCanvasNodesInDoc(doc, []NodeDraft{
			{Title: title, Type: "image", ReferenceNodeIDs: []string{"ref-1"}},
		})
		if err != nil {
			t.Fatal(err)
		}
		rect := layoutNodeRect(findCanvasNode(doc, created[0].ID))
		if rect.x != wantX {
			t.Fatalf("%s x = %.1f, want anchored column %.1f (not far right)", title, rect.x, wantX)
		}
	}
	assertNodesNoOverlap(t, canvasDocNodes(doc))
}

func TestCreateCanvasNodesFanOutAvoidsBlockerAndCollapsedFrameOnly(t *testing.T) {
	// 1. 右侧有无关节点阻挡：自动上下避让且不重叠。
	doc := map[string]any{
		"nodes": []any{
			map[string]any{"id": "ref", "type": "image", "title": "原图", "position": map[string]any{"x": 100.0, "y": 400.0}, "width": 360.0, "height": 360.0},
			map[string]any{"id": "blocker", "type": "image", "title": "挡路节点", "position": map[string]any{"x": 580.0, "y": 380.0}, "width": 400.0, "height": 360.0},
		},
	}
	created, err := CreateCanvasNodesInDoc(doc, []NodeDraft{
		{Title: "衍生A", Type: "image", ReferenceNodeIDs: []string{"ref"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if rect := layoutNodeRect(findCanvasNode(doc, created[0].ID)); rect.x != 580.0 {
		t.Fatalf("expected x=580 column, got %.1f", rect.x)
	}
	assertNodesNoOverlap(t, canvasDocNodes(doc))

	// 2. 展开态 frame 不当作障碍物；折叠态 frame 正常避让。
	docExpanded := map[string]any{
		"nodes": []any{
			map[string]any{"id": "ref", "type": "image", "title": "原图", "position": map[string]any{"x": 100.0, "y": 400.0}, "width": 360.0, "height": 360.0},
			map[string]any{"id": "open-frame", "type": "frame", "title": "展开组", "position": map[string]any{"x": 560.0, "y": 300.0}, "width": 900.0, "height": 700.0, "metadata": map[string]any{"frame": map[string]any{"collapsed": false}}},
		},
	}
	cOpen, err := CreateCanvasNodesInDoc(docExpanded, []NodeDraft{
		{Title: "入组衍生", Type: "image", ReferenceNodeIDs: []string{"ref"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	openRect := layoutNodeRect(findCanvasNode(docExpanded, cOpen[0].ID))
	if math.Abs((openRect.y+openRect.h/2)-580.0) > 0.5 {
		t.Fatalf("expanded frame should not push child away, got centerY=%.1f want 580.0", openRect.y+openRect.h/2)
	}

	docCollapsed := map[string]any{
		"nodes": []any{
			map[string]any{"id": "ref", "type": "image", "title": "原图", "position": map[string]any{"x": 100.0, "y": 400.0}, "width": 360.0, "height": 360.0},
			map[string]any{"id": "shut-frame", "type": "frame", "title": "折叠组", "position": map[string]any{"x": 580.0, "y": 400.0}, "width": 360.0, "height": 280.0, "metadata": map[string]any{"frame": map[string]any{"collapsed": true}}},
		},
	}
	cShut, err := CreateCanvasNodesInDoc(docCollapsed, []NodeDraft{
		{Title: "避让折叠组", Type: "image", ReferenceNodeIDs: []string{"ref"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	shutRect := layoutNodeRect(findCanvasNode(docCollapsed, cShut[0].ID))
	frameRect := layoutNodeRect(findCanvasNode(docCollapsed, "shut-frame"))
	if shutRect.overlaps(frameRect, 0) {
		t.Fatalf("collapsed frame should be avoided, got node=%+v frame=%+v", shutRect, frameRect)
	}
}

func TestCreateCanvasNodesMixedAndMultiRefBatch(t *testing.T) {
	raw := `{
		"nodes": [
			{"id":"r1","type":"image","title":"参考1","position":{"x":100,"y":100},"width":300,"height":300},
			{"id":"r2","type":"image","title":"参考2","position":{"x":220,"y":700},"width":400,"height":300}
		]
	}`
	var doc map[string]any
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		t.Fatal(err)
	}
	created, err := CreateCanvasNodesInDoc(doc, []NodeDraft{
		{Title: "汇聚合成", Type: "image", ReferenceNodeIDs: []string{"r1", "r2"}},
		{Title: "独立节点", Type: "text"},
	})
	if err != nil {
		t.Fatal(err)
	}
	merged := layoutNodeRect(findCanvasNode(doc, created[0].ID))
	// maxRight = max(400, 620) = 620 -> anchorX = 740
	if merged.x != 740.0 {
		t.Fatalf("multi-ref x = %.1f, want 740.0", merged.x)
	}
	// avg centerY = (250 + 850) / 2 = 550
	if math.Abs((merged.y+merged.h/2)-550.0) > 0.5 {
		t.Fatalf("multi-ref centerY = %.1f, want 550.0", merged.y+merged.h/2)
	}
	solo := layoutNodeRect(findCanvasNode(doc, created[1].ID))
	if solo.x < merged.x+merged.w+nodePlacementGap-0.5 {
		t.Fatalf("solo node x=%.1f should sit right of merged right+gap=%.1f", solo.x, merged.x+merged.w+nodePlacementGap)
	}
	assertNodesNoOverlap(t, canvasDocNodes(doc))
}

func TestCreateCanvasNodesFanOutCollapsedChildIgnoredAndDedupedRefs(t *testing.T) {
	// 1. 折叠分组的隐藏子节点（旧坐标位于右侧）不应阻塞新节点落位。
	doc := map[string]any{
		"nodes": []any{
			map[string]any{"id": "ref", "type": "image", "title": "原图", "position": map[string]any{"x": 100.0, "y": 400.0}, "width": 360.0, "height": 360.0},
			map[string]any{"id": "shut-frame", "type": "frame", "title": "折叠组", "position": map[string]any{"x": 100.0, "y": 1000.0}, "width": 360.0, "height": 280.0, "metadata": map[string]any{"frame": map[string]any{"collapsed": true}}},
			map[string]any{"id": "hidden-child", "type": "image", "title": "折叠内节点", "parentId": "shut-frame", "position": map[string]any{"x": 580.0, "y": 400.0}, "width": 720.0, "height": 405.0},
		},
	}
	created, err := CreateCanvasNodesInDoc(doc, []NodeDraft{
		{Title: "忽略隐藏子项", Type: "image", ReferenceNodeIDs: []string{"ref"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	got := layoutNodeRect(findCanvasNode(doc, created[0].ID))
	if math.Abs((got.y+got.h/2)-580.0) > 0.5 {
		t.Fatalf("hidden child inside collapsed frame should not block placement, got centerY=%.1f want 580.0", got.y+got.h/2)
	}

	// 2. 重复与乱序 referenceNodeIds 应归为同一扇形组，不存在的 ID 回落到无参考排布。
	doc2 := map[string]any{
		"nodes": []any{
			map[string]any{"id": "r1", "type": "image", "title": "R1", "position": map[string]any{"x": 100.0, "y": 100.0}, "width": 300.0, "height": 300.0},
			map[string]any{"id": "r2", "type": "image", "title": "R2", "position": map[string]any{"x": 100.0, "y": 600.0}, "width": 300.0, "height": 300.0},
		},
	}
	c2, err := CreateCanvasNodesInDoc(doc2, []NodeDraft{
		{Title: "合图A", Type: "image", ReferenceNodeIDs: []string{"r1", "r2", "r1"}},
		{Title: "合图B", Type: "image", ReferenceNodeIDs: []string{"r2", "r1"}},
		{Title: "未知引用回落", Type: "text", ReferenceNodeIDs: []string{"missing-id"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	aRect := layoutNodeRect(findCanvasNode(doc2, c2[0].ID))
	bRect := layoutNodeRect(findCanvasNode(doc2, c2[1].ID))
	fRect := layoutNodeRect(findCanvasNode(doc2, c2[2].ID))
	if aRect.x != bRect.x || bRect.y <= aRect.y {
		t.Fatalf("expected duplicate/reordered refs stacked in same column, got A=%+v B=%+v", aRect, bRect)
	}
	if fRect.x < aRect.x+aRect.w+nodePlacementGap-0.5 {
		t.Fatalf("expected unresolved ref fallback right of placed nodes, got fallback=%+v A=%+v", fRect, aRect)
	}
}
