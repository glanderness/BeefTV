package assistantturns

import (
	"slices"
	"testing"

	"infinite-canvas/backend/internal/model"
)

func TestChangeFromReceiptsTracksBatchEdgeAndMoveOps(t *testing.T) {
	rec := Record{TurnID: "turn-batch-1", CanvasID: "c1", RevisionBefore: 10}
	receipts := []model.AgentOpRecord{
		{
			OpID:       "op-edges-noop",
			Op:         "canvas.edges.create",
			ResultJSON: `{"canvasId":"c1","revision":10,"createdCount":0,"createdEdgeIds":[]}`,
		},
		{
			OpID:       "op-edges-create",
			Op:         "canvas.edges.create",
			ResultJSON: `{"canvasId":"c1","revision":11,"createdCount":2,"createdEdgeIds":["e1","e2"]}`,
		},
		{
			OpID:       "op-nodes-move",
			Op:         "canvas.nodes.move",
			ResultJSON: `{"canvasId":"c1","revision":12,"movedNodeIds":["n1","n2"]}`,
		},
		{
			OpID:       "op-edges-delete",
			Op:         "canvas.edges.delete",
			ResultJSON: `{"canvasId":"c1","revision":13,"deletedEdgeIds":["e0"]}`,
		},
	}
	change, err := changeFromReceipts(rec, receipts)
	if err != nil {
		t.Fatalf("changeFromReceipts: %v", err)
	}
	if change == nil {
		t.Fatal("expected non-nil change")
	}
	if change.RevisionBefore != 10 || change.RevisionAfter != 13 {
		t.Fatalf("revisions = %d..%d, want 10..13", change.RevisionBefore, change.RevisionAfter)
	}
	if !slices.Equal(change.CreatedEdgeIDs, []string{"e1", "e2"}) {
		t.Fatalf("CreatedEdgeIDs = %v, want [e1 e2]", change.CreatedEdgeIDs)
	}
	if !slices.Equal(change.UpdatedNodeIDs, []string{"n1", "n2"}) {
		t.Fatalf("UpdatedNodeIDs = %v, want [n1 n2]", change.UpdatedNodeIDs)
	}
	if !slices.Equal(change.DeletedEdgeIDs, []string{"e0"}) {
		t.Fatalf("DeletedEdgeIDs = %v, want [e0]", change.DeletedEdgeIDs)
	}
	if slices.Contains(change.OperationIDs, "op-edges-noop") {
		t.Fatalf("no-op canvas.edges.create must not appear in OperationIDs: %v", change.OperationIDs)
	}
}

func TestChangeFromReceiptsTracksExtendedCanvasOpsAndSplitShotsFallback(t *testing.T) {
	rec := Record{TurnID: "turn-ext-1", CanvasID: "c1", RevisionBefore: 20}
	receipts := []model.AgentOpRecord{
		{
			OpID:       "op-nodes-cfg",
			Op:         "canvas.nodes.configure",
			ResultJSON: `{"canvasId":"c1","revision":21,"nodes":[{"nodeId":"n1"},{"nodeId":"n2"},{"nodeId":"n1"}],"alsoChanged":[{"nodeId":"n3"}]}`,
		},
		{
			OpID:       "op-extract",
			Op:         "canvas.video.extract_frames",
			ResultJSON: `{"canvasId":"c1","revision":22,"frames":[{"nodeId":"f1"},{"nodeId":"f2"}]}`,
		},
		{
			OpID:       "op-grid",
			Op:         "canvas.image.split_grid",
			ResultJSON: `{"canvasId":"c1","revision":23,"cells":[{"nodeId":"g1"},{"nodeId":"g2"}]}`,
		},
		{
			OpID:       "op-sep-audio",
			Op:         "canvas.video.separate_audio",
			ResultJSON: `{"canvasId":"c1","revision":24,"audioNodeId":"a1","mutedVideoNodeId":"v-muted"}`,
		},
		{
			OpID:       "op-upscale",
			Op:         "canvas.media.upscale",
			ResultJSON: `{"canvasId":"c1","revision":25,"nodeId":"up1","edgeId":"e-up"}`,
		},
		{
			OpID:       "op-erase",
			Op:         "canvas.video.smart_erase",
			ResultJSON: `{"canvasId":"c1","revision":26,"nodeId":"er1","edgeId":"e-er"}`,
		},
		{
			OpID:       "op-split-fallback",
			Op:         "canvas.video.split_shots",
			ResultJSON: `{"canvasId":"c1","revision":27,"storyboardNodeId":"sb1","shots":[{"videoNodeId":"sv1","keyframeNodeId":"sk1"}]}`,
		},
		{
			OpID:       "op-script-append",
			Op:         "canvas.script.rows.append",
			ResultJSON: `{"canvasId":"c1","revision":28,"nodeId":"sb1","createdEdgeIds":["e-row"],"deletedEdgeIds":["e-old"]}`,
		},
	}
	change, err := changeFromReceipts(rec, receipts)
	if err != nil {
		t.Fatalf("changeFromReceipts: %v", err)
	}
	if change == nil {
		t.Fatal("expected non-nil change")
	}
	if change.RevisionBefore != 20 || change.RevisionAfter != 28 {
		t.Fatalf("revisions = %d..%d, want 20..28", change.RevisionBefore, change.RevisionAfter)
	}
	wantCreated := []string{"f1", "f2", "g1", "g2", "a1", "v-muted", "up1", "er1", "sv1", "sk1", "sb1"}
	if !slices.Equal(change.CreatedNodeIDs, wantCreated) {
		t.Fatalf("CreatedNodeIDs = %v, want %v", change.CreatedNodeIDs, wantCreated)
	}
	wantUpdated := []string{"n1", "n2", "n3", "sb1"}
	if !slices.Equal(change.UpdatedNodeIDs, wantUpdated) {
		t.Fatalf("UpdatedNodeIDs = %v, want %v", change.UpdatedNodeIDs, wantUpdated)
	}
	wantEdges := []string{"e-up", "e-er", "e-row"}
	if !slices.Equal(change.CreatedEdgeIDs, wantEdges) {
		t.Fatalf("CreatedEdgeIDs = %v, want %v", change.CreatedEdgeIDs, wantEdges)
	}
	if !slices.Equal(change.DeletedEdgeIDs, []string{"e-old"}) {
		t.Fatalf("DeletedEdgeIDs = %v, want [e-old]", change.DeletedEdgeIDs)
	}
	if len(change.OperationIDs) != 8 {
		t.Fatalf("OperationIDs len = %d, want 8 (%v)", len(change.OperationIDs), change.OperationIDs)
	}
}

func TestChangeFromReceiptsTracksNodesCreateEdges(t *testing.T) {
	rec := Record{TurnID: "turn-create-edges", CanvasID: "c1", RevisionBefore: 3}
	receipts := []model.AgentOpRecord{
		{
			OpID:       "op-create-with-refs",
			Op:         "canvas.nodes.create",
			ResultJSON: `{"canvasId":"c1","revision":4,"created":[{"id":"n2"}],"createdEdgeIds":["e-ref-1","e-ref-2"]}`,
		},
	}
	change, err := changeFromReceipts(rec, receipts)
	if err != nil {
		t.Fatalf("changeFromReceipts: %v", err)
	}
	if change == nil || !slices.Equal(change.CreatedNodeIDs, []string{"n2"}) || !slices.Equal(change.CreatedEdgeIDs, []string{"e-ref-1", "e-ref-2"}) {
		t.Fatalf("unexpected change: %+v", change)
	}
}
