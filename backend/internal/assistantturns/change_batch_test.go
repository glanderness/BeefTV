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
