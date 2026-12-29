package canvas

import (
	"math"
	"testing"
)

func TestApplyBoundMediaNodeGeometry(t *testing.T) {
	t.Run("resizes portrait 480x864 video from 720x405 placeholder", func(t *testing.T) {
		node := map[string]any{"id": "n1", "width": 720.0, "height": 405.0, "position": map[string]any{"x": 100.0, "y": 200.0}}
		doc := map[string]any{"nodes": []any{node}}
		if !applyBoundMediaNodeGeometry(doc, node, TaskOutputBind{MediaType: "video", Width: 480, Height: 864}) {
			t.Fatal("expected geometry update")
		}
		if math.Abs(node["width"].(float64)-288.89) > 0.5 || math.Abs(node["height"].(float64)-520.0) > 0.5 {
			t.Fatalf("expected ~288.89x520, got %vx%v", node["width"], node["height"])
		}
		pos := node["position"].(map[string]any)
		if pos["x"] != 100.0 || pos["y"] != 200.0 {
			t.Fatalf("expected top-left position preserved, got %v", pos)
		}
	})

	t.Run("resizes landscape 864x480 and square 1024x1024", func(t *testing.T) {
		land := map[string]any{"id": "l1", "width": 400.0, "height": 400.0, "position": map[string]any{"x": 0.0, "y": 0.0}}
		if !applyBoundMediaNodeGeometry(map[string]any{"nodes": []any{land}}, land, TaskOutputBind{MediaType: "video", Width: 864, Height: 480}) {
			t.Fatal("expected landscape geometry update")
		}
		if math.Abs(land["width"].(float64)-720.0) > 0.5 || math.Abs(land["height"].(float64)-400.0) > 0.5 {
			t.Fatalf("expected ~720x400, got %vx%v", land["width"], land["height"])
		}
		sq := map[string]any{"id": "s1", "width": 720.0, "height": 405.0, "position": map[string]any{"x": 0.0, "y": 0.0}}
		if !applyBoundMediaNodeGeometry(map[string]any{"nodes": []any{sq}}, sq, TaskOutputBind{MediaType: "video", Width: 1024, Height: 1024}) {
			t.Fatal("expected square geometry update")
		}
		if math.Abs(sq["width"].(float64)-520.0) > 0.5 || math.Abs(sq["height"].(float64)-520.0) > 0.5 {
			t.Fatalf("expected ~520x520, got %vx%v", sq["width"], sq["height"])
		}
	})

	t.Run("persists concrete size when raw width/height are missing on 16:9 video", func(t *testing.T) {
		node := map[string]any{"id": "missing-size", "type": "video", "position": map[string]any{"x": 0.0, "y": 0.0}}
		doc := map[string]any{"nodes": []any{node}}
		if !applyBoundMediaNodeGeometry(doc, node, TaskOutputBind{MediaType: "video", Width: 1280, Height: 720}) {
			t.Fatal("expected missing raw dimensions to be persisted")
		}
		if _, ok := node["width"].(float64); !ok {
			t.Fatalf("expected numeric width written, got %v", node["width"])
		}
		if _, ok := node["height"].(float64); !ok {
			t.Fatalf("expected numeric height written, got %v", node["height"])
		}
	})

	t.Run("expands parent region when portrait resize exceeds region height", func(t *testing.T) {
		region := map[string]any{
			"id":       "r1",
			"type":     "frame",
			"position": map[string]any{"x": 0.0, "y": 0.0},
			"width":    800.0,
			"height":   500.0,
			"metadata": map[string]any{"frame": map[string]any{"expanded": true}},
		}
		child := map[string]any{
			"id":       "c1",
			"type":     "video",
			"parentId": "r1",
			"position": map[string]any{"x": 40.0, "y": 40.0},
			"width":    720.0,
			"height":   405.0,
		}
		doc := map[string]any{"nodes": []any{region, child}}
		if !applyBoundMediaNodeGeometry(doc, child, TaskOutputBind{NodeID: "c1", MediaType: "video", Width: 480, Height: 864}) {
			t.Fatal("expected child geometry update")
		}
		if !ExpandParentRegionForNode(doc, "c1") {
			t.Fatal("expected parent region to expand")
		}
		if region["height"].(float64) <= 500.0 {
			t.Fatalf("expected parent region height > 500, got %v", region["height"])
		}
	})

	t.Run("skips locked, manualSize, freeResize, workflowSlot (bool/string), seedream layers, and batch nodes", func(t *testing.T) {
		cases := []map[string]any{
			{"locked": true},
			{"manualSize": true},
			{"freeResize": true},
			{"workflowSlot": true},
			{"workflowSlot": "hero-slot"},
			{"isBatchRoot": true},
			{"batchRootId": "root-1"},
			{"seedreamMode": "layers"},
		}
		for _, meta := range cases {
			node := map[string]any{"id": "fixed", "width": 720.0, "height": 405.0, "metadata": meta}
			if applyBoundMediaNodeGeometry(map[string]any{"nodes": []any{node}}, node, TaskOutputBind{MediaType: "video", Width: 480, Height: 864}) {
				t.Fatalf("expected %v node not updated", meta)
			}
			if node["width"] != 720.0 || node["height"] != 405.0 {
				t.Fatalf("expected %v node unchanged, got %vx%v", meta, node["width"], node["height"])
			}
		}
	})

	t.Run("skips when existing size already matches ratio within 1 percent and bounds", func(t *testing.T) {
		node := map[string]any{"id": "m1", "width": 270.0, "height": 486.0}
		if applyBoundMediaNodeGeometry(map[string]any{"nodes": []any{node}}, node, TaskOutputBind{MediaType: "video", Width: 480, Height: 864}) {
			t.Fatal("expected matching-ratio node not updated")
		}
		if node["width"] != 270.0 || node["height"] != 486.0 {
			t.Fatalf("expected matching-ratio node unchanged, got %vx%v", node["width"], node["height"])
		}
	})
}
