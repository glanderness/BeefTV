package operations_test

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"testing"

	"infinite-canvas/backend/internal/operations"
)

func TestCanvasEdgesCreateBatchValidationIdempotencyAndUndo(t *testing.T) {
	h := newHarness(t)
	// Seed a source image plus 25 target image nodes on the canvas.
	raw, err := h.service.UserCanvasProject(h.userID, h.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	nodes := []any{
		map[string]any{"id": "src-img", "type": "image", "title": "源图", "position": map[string]any{"x": 0, "y": 0}, "metadata": map[string]any{}},
		map[string]any{"id": "note-1", "type": "note", "title": "备注", "position": map[string]any{"x": 0, "y": 100}, "metadata": map[string]any{}},
	}
	edgesInput := make([]map[string]any, 0, 25)
	for i := 1; i <= 25; i++ {
		id := fmt.Sprintf("dst-img-%d", i)
		nodes = append(nodes, map[string]any{"id": id, "type": "image", "title": id, "position": map[string]any{"x": float64(i * 100), "y": 0}, "metadata": map[string]any{}})
		edgesInput = append(edgesInput, map[string]any{"fromNodeId": "src-img", "toNodeId": id})
	}
	doc["nodes"] = nodes
	doc["connections"] = []any{}
	encoded, _ := json.Marshal(doc)
	if _, err := h.service.UpsertUserCanvasProject(h.userID, encoded); err != nil {
		t.Fatal(err)
	}

	// Read-only caller must be rejected.
	rev0 := h.revisionNow(t)
	if _, err := h.execute(t, operations.ExternalCaller(true), "canvas.edges.create", "ro-edges", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": rev0, "edges": edgesInput[:2],
	}); err == nil {
		t.Fatal("read-only caller created batch edges")
	}

	// Create 25 edges in a single call -> revision increments by exactly 1 and all 25 edge IDs are unique.
	res1, err := h.execute(t, operations.ExternalCaller(false), "canvas.edges.create", "edges-batch-25", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": rev0, "edges": edgesInput,
	})
	if err != nil {
		t.Fatalf("canvas.edges.create(25) failed: %v", err)
	}
	if res1.Revision != rev0+1 {
		t.Fatalf("expected single revision increment %d -> %d, got %d", rev0, rev0+1, res1.Revision)
	}
	var payload1 struct {
		CreatedCount   int      `json:"createdCount"`
		DuplicateCount int      `json:"duplicateCount"`
		CreatedEdgeIDs []string `json:"createdEdgeIds"`
	}
	raw1, _ := json.Marshal(res1.Result)
	if err := json.Unmarshal(raw1, &payload1); err != nil {
		t.Fatal(err)
	}
	if len(payload1.CreatedEdgeIDs) != 25 || payload1.CreatedCount != 25 || payload1.DuplicateCount != 0 {
		t.Fatalf("unexpected batch create payload: %+v", payload1)
	}
	seenEdgeIDs := map[string]bool{}
	for _, id := range payload1.CreatedEdgeIDs {
		if id == "" || seenEdgeIDs[id] {
			t.Fatalf("duplicate or empty edge ID %q in batch", id)
		}
		seenEdgeIDs[id] = true
	}

	// Idempotent opId replay returns same result without bumping revision.
	replay, err := h.execute(t, operations.ExternalCaller(false), "canvas.edges.create", "edges-batch-25", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": rev0, "edges": edgesInput,
	})
	if err != nil || !replay.Replayed || replay.Revision != res1.Revision {
		t.Fatalf("replay=%+v err=%v", replay, err)
	}

	// Re-calling with all-existing edges at current revision is a no-op (revision does NOT increment).
	rev1 := h.revisionNow(t)
	dupRes, err := h.execute(t, operations.ExternalCaller(false), "canvas.edges.create", "edges-all-dup", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": rev1, "edges": edgesInput[:3],
	})
	if err != nil {
		t.Fatalf("all-duplicate batch failed: %v", err)
	}
	if dupRes.Revision != rev1 || h.revisionNow(t) != rev1 {
		t.Fatalf("all-duplicate batch must not increment revision: got %d want %d", dupRes.Revision, rev1)
	}
	var dupPayload struct {
		CreatedCount   int `json:"createdCount"`
		DuplicateCount int `json:"duplicateCount"`
	}
	rawDup, _ := json.Marshal(dupRes.Result)
	_ = json.Unmarshal(rawDup, &dupPayload)
	if dupPayload.CreatedCount != 0 || dupPayload.DuplicateCount != 3 {
		t.Fatalf("unexpected all-dup counts: %+v", dupPayload)
	}

	// Stale expectedRevision MUST still fail even when all requested edges already exist.
	if _, err := h.execute(t, operations.ExternalCaller(false), "canvas.edges.create", "edges-dup-stale", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": rev0, "edges": edgesInput[:2],
	}); err == nil || operations.AsError(err).Reason != "revision_conflict" {
		t.Fatalf("expected revision_conflict on stale duplicate batch, got %v", err)
	}

	// All-or-nothing: an invalid edge (self-loop / missing node / disallowed connection) rejects the whole batch.
	for name, badBatch := range map[string][]map[string]any{
		"self-loop":   {{"fromNodeId": "dst-img-1", "toNodeId": "dst-img-2"}, {"fromNodeId": "dst-img-1", "toNodeId": "dst-img-1"}},
		"missing":     {{"fromNodeId": "dst-img-1", "toNodeId": "dst-img-2"}, {"fromNodeId": "src-img", "toNodeId": "does-not-exist"}},
		"unsupported": {{"fromNodeId": "dst-img-1", "toNodeId": "dst-img-2"}, {"fromNodeId": "src-img", "toNodeId": "note-1"}},
	} {
		if _, err := h.execute(t, operations.ExternalCaller(false), "canvas.edges.create", "edges-bad-"+name, map[string]any{
			"canvasId": h.canvasID, "expectedRevision": rev1, "edges": badBatch,
		}); err == nil {
			t.Fatalf("expected %s batch to fail", name)
		}
		if h.revisionNow(t) != rev1 {
			t.Fatalf("failed %s batch mutated revision", name)
		}
	}

	// Intra-batch duplicate + new edge creates the new edge once and counts the repeat as duplicate.
	mixedRes, err := h.execute(t, operations.ExternalCaller(false), "canvas.edges.create", "edges-intra-dup", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": rev1,
		"edges": []map[string]any{
			{"fromNodeId": "dst-img-1", "toNodeId": "dst-img-2"},
			{"fromNodeId": "dst-img-1", "toNodeId": "dst-img-2"},
			{"fromNodeId": "src-img", "toNodeId": "dst-img-1"},
		},
	})
	if err != nil {
		t.Fatalf("mixed intra-dup batch failed: %v", err)
	}
	var mixedPayload struct {
		CreatedCount   int `json:"createdCount"`
		DuplicateCount int `json:"duplicateCount"`
	}
	rawMixed, _ := json.Marshal(mixedRes.Result)
	_ = json.Unmarshal(rawMixed, &mixedPayload)
	if mixedPayload.CreatedCount != 1 || mixedPayload.DuplicateCount != 2 {
		t.Fatalf("unexpected mixed counts: %+v", mixedPayload)
	}

	// External undo cleanly reverts the batch-created edge.
	store := operations.NewStore(h.service.Database())
	if _, err := store.UndoExternalCanvasWrite(context.Background(), h.service, h.userID, h.canvasID, "edges-intra-dup"); err != nil {
		t.Fatalf("UndoExternalCanvasWrite(canvas.edges.create) failed: %v", err)
	}
	afterUndo := editDocument(t, h)
	if conns := afterUndo["connections"].([]any); len(conns) != 25 {
		t.Fatalf("expected 25 connections after undoing 1-edge batch, got %d", len(conns))
	}
}

func TestCanvasEdgesDeleteAndNodesMoveBatchAllOrNothingAndUndo(t *testing.T) {
	h := newHarness(t)
	raw, _ := h.service.UserCanvasProject(h.userID, h.canvasID)
	var doc map[string]any
	_ = json.Unmarshal(raw, &doc)
	doc["nodes"] = []any{
		map[string]any{"id": "m1", "type": "image", "title": "1", "position": map[string]any{"x": 10, "y": 20}, "metadata": map[string]any{}},
		map[string]any{"id": "m2", "type": "image", "title": "2", "position": map[string]any{"x": 30, "y": 40}, "metadata": map[string]any{}},
		map[string]any{"id": "m3", "type": "image", "title": "3", "position": map[string]any{"x": 50, "y": 60}, "metadata": map[string]any{}},
	}
	doc["connections"] = []any{
		map[string]any{"id": "e1", "fromNodeId": "m1", "toNodeId": "m2"},
		map[string]any{"id": "e2", "fromNodeId": "m1", "toNodeId": "m3"},
		map[string]any{"id": "e3", "fromNodeId": "m2", "toNodeId": "m3"},
	}
	encoded, _ := json.Marshal(doc)
	if _, err := h.service.UpsertUserCanvasProject(h.userID, encoded); err != nil {
		t.Fatal(err)
	}

	// Batch move validation: duplicate nodeId, invalid coordinate, missing node -> all-or-nothing.
	rev := h.revisionNow(t)
	if _, err := h.execute(t, operations.ExternalCaller(false), "canvas.nodes.move", "move-dup", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": rev,
		"moves": []map[string]any{
			{"nodeId": "m1", "position": map[string]any{"x": 100, "y": 200}},
			{"nodeId": "m1", "position": map[string]any{"x": 300, "y": 400}},
		},
	}); err == nil || operations.AsError(err).Reason != "duplicate_node_id" {
		t.Fatalf("expected duplicate_node_id, got %v", err)
	}
	if _, err := h.execute(t, operations.ExternalCaller(false), "canvas.nodes.move", "move-missing", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": rev,
		"moves": []map[string]any{
			{"nodeId": "m1", "position": map[string]any{"x": 100, "y": 200}},
			{"nodeId": "missing", "position": map[string]any{"x": 300, "y": 400}},
		},
	}); err == nil || operations.AsError(err).Reason != "node_not_in_canvas" {
		t.Fatalf("expected node_not_in_canvas, got %v", err)
	}
	if h.revisionNow(t) != rev {
		t.Fatal("failed batch move mutated canvas revision")
	}

	// Valid batch move updates all 3 nodes in 1 revision increment.
	moveRes, err := h.execute(t, operations.ExternalCaller(false), "canvas.nodes.move", "move-all-3", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": rev,
		"moves": []map[string]any{
			{"nodeId": "m1", "position": map[string]any{"x": 100, "y": 200}},
			{"nodeId": "m2", "position": map[string]any{"x": 300, "y": 400}},
			{"nodeId": "m3", "position": map[string]any{"x": 500, "y": 600}},
		},
	})
	if err != nil {
		t.Fatalf("canvas.nodes.move failed: %v", err)
	}
	if moveRes.Revision != rev+1 {
		t.Fatalf("expected revision %d, got %d", rev+1, moveRes.Revision)
	}
	movedDoc := editDocument(t, h)
	m2Pos := movedDoc["nodes"].([]any)[1].(map[string]any)["position"]
	if !reflect.DeepEqual(m2Pos, map[string]any{"x": float64(300), "y": float64(400)}) {
		t.Fatalf("unexpected m2 position: %#v", m2Pos)
	}

	// Undo batch move restores original positions.
	store := operations.NewStore(h.service.Database())
	if _, err := store.UndoExternalCanvasWrite(context.Background(), h.service, h.userID, h.canvasID, "move-all-3"); err != nil {
		t.Fatalf("UndoExternalCanvasWrite(canvas.nodes.move) failed: %v", err)
	}
	restoredDoc := editDocument(t, h)
	m2RestoredPos := restoredDoc["nodes"].([]any)[1].(map[string]any)["position"]
	if !reflect.DeepEqual(m2RestoredPos, map[string]any{"x": float64(30), "y": float64(40)}) {
		t.Fatalf("undo did not restore m2 position: %#v", m2RestoredPos)
	}

	// Batch edge delete: missing edge or duplicate edgeId fails all-or-nothing.
	rev = h.revisionNow(t)
	if _, err := h.execute(t, operations.ExternalCaller(false), "canvas.edges.delete", "del-missing", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": rev, "edgeIds": []string{"e1", "e-missing"},
	}); err == nil || operations.AsError(err).Reason != "edge_not_found" {
		t.Fatalf("expected edge_not_found, got %v", err)
	}
	if _, err := h.execute(t, operations.ExternalCaller(false), "canvas.edges.delete", "del-dup", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": rev, "edgeIds": []string{"e1", "e1"},
	}); err == nil || operations.AsError(err).Reason != "duplicate_edge_id" {
		t.Fatalf("expected duplicate_edge_id, got %v", err)
	}

	// Valid batch edge delete removes e1 & e3 in 1 revision increment, keeping e2.
	delRes, err := h.execute(t, operations.ExternalCaller(false), "canvas.edges.delete", "del-two", map[string]any{
		"canvasId": h.canvasID, "expectedRevision": rev, "edgeIds": []string{"e1", "e3"},
	})
	if err != nil {
		t.Fatalf("canvas.edges.delete failed: %v", err)
	}
	if delRes.Revision != rev+1 {
		t.Fatalf("expected revision %d, got %d", rev+1, delRes.Revision)
	}
	afterDel := editDocument(t, h)
	if conns := afterDel["connections"].([]any); len(conns) != 1 || conns[0].(map[string]any)["id"] != "e2" {
		t.Fatalf("expected only e2 remaining, got %#v", conns)
	}

	// Undo batch edge delete restores e1 & e3.
	if _, err := store.UndoExternalCanvasWrite(context.Background(), h.service, h.userID, h.canvasID, "del-two"); err != nil {
		t.Fatalf("UndoExternalCanvasWrite(canvas.edges.delete) failed: %v", err)
	}
	afterUndoDel := editDocument(t, h)
	if conns := afterUndoDel["connections"].([]any); len(conns) != 3 {
		t.Fatalf("expected 3 connections after undoing batch delete, got %d", len(conns))
	}
}
