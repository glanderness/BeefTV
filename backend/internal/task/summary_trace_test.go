package task

import (
	"testing"

	"infinite-canvas/backend/internal/model"
)

func TestSummaryForOutputIncludesTraceID(t *testing.T) {
	summary := SummaryForOutput(model.Task{
		ID:      "task-trace-1",
		TraceID: "abcdef0123456789abcdef0123456789",
		Type:    "canvas_video",
		Status:  model.TaskStatusRunning,
	})
	if summary.TraceID != "abcdef0123456789abcdef0123456789" {
		t.Fatalf("summary traceId = %q", summary.TraceID)
	}
}
