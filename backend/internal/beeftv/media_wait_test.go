package beeftv

import (
	"encoding/json"
	"errors"
	"testing"
	"time"
)

func TestMediaTaskUnmarshalsReconcilePendingAndBackoff(t *testing.T) {
	deadline := int64(1798103233)
	raw := []byte(`{"task_ref":"ref-1","media_type":"audio","status":"unknown","reconcile_pending":true,"reconcile_deadline":1798103233}`)
	var task MediaTask
	if err := json.Unmarshal(raw, &task); err != nil {
		t.Fatalf("unmarshal MediaTask failed: %v", err)
	}
	if !task.ReconcilePending {
		t.Fatalf("expected ReconcilePending=true, got %+v", task)
	}
	if task.ReconcileDeadline == nil || *task.ReconcileDeadline != deadline {
		t.Fatalf("expected ReconcileDeadline=%d, got %+v", deadline, task.ReconcileDeadline)
	}

	prevPoll := mediaPollInterval
	prevReconcile := mediaReconcilePollInterval
	t.Cleanup(func() {
		mediaPollInterval = prevPoll
		mediaReconcilePollInterval = prevReconcile
	})

	mediaPollInterval = 2500 * time.Millisecond
	mediaReconcilePollInterval = 10 * time.Second
	if got := mediaWaitDelayForTask(task, nil, 0, 0); got != 10*time.Second {
		t.Fatalf("reconciling unknown task delay = %v, want 10s", got)
	}
	if got := mediaWaitDelayForTask(MediaTask{Status: "in_progress"}, nil, 0, 0); got != 2500*time.Millisecond {
		t.Fatalf("in_progress task delay = %v, want 2.5s", got)
	}
	if got := mediaWaitDelayForTask(task, errors.New("boom"), 0, 1); got != 2500*time.Millisecond {
		t.Fatalf("errored query delay = %v, want 2.5s", got)
	}

	mediaPollInterval = 20 * time.Millisecond
	if got := mediaWaitDelayForTask(task, nil, 0, 0); got != 20*time.Millisecond {
		t.Fatalf("sub-second test poll interval must be preserved, got %v", got)
	}
}
