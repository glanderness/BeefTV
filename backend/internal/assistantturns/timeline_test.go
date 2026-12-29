package assistantturns_test

import (
	"testing"

	"infinite-canvas/backend/internal/assistantturns"
)

func TestTimelineReceiptReconstruction(t *testing.T) {
	fx := openTurnFixture(t)
	doc := fx.readCanvas(t)
	doc["timeline"] = map[string]any{"version": 2, "durationMs": 1000, "custom": "original"}
	fx.writeCanvas(t, doc)
	turnID := "abcdef123456abcd"
	if _, err := fx.turns.Begin(fx.userID, fx.canvasID, turnID, assistantturns.Input{}); err != nil {
		t.Fatal(err)
	}
	doc = fx.readCanvas(t)
	doc["timeline"] = map[string]any{"version": 2, "durationMs": 2000}
	afterRevision := fx.writeCanvas(t, doc)
	fx.receipt(t, turnID, "timeline-edit", "canvas.timeline.update", map[string]any{"canvasId": fx.canvasID, "revision": afterRevision, "timelineUpdated": true})
	if err := fx.turns.Finalize(turnID); err != nil {
		t.Fatal(err)
	}
	history, err := fx.turns.History(fx.userID, fx.canvasID, turnID)
	if err != nil || history == nil || history.Change == nil {
		t.Fatalf("history missing: %+v %v", history, err)
	}
	if !history.Change.TimelineUpdated || history.Change.RevisionAfter != afterRevision {
		t.Fatalf("unexpected timeline change: %+v", history.Change)
	}
}
