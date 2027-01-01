package mediaattempt

import (
	"context"
	"testing"
	"time"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/model"
)

func TestManagedMediaPortProjectAudioStageAndReconciling(t *testing.T) {
	svc, repo, _ := newAuthTestService(t, &stubManagedConnections{})
	port := managedMediaPort{service: svc}
	expires := time.Now().Add(time.Hour)
	task := model.Task{
		ID:             "task-audio-reconcile",
		UserID:         "user-1",
		Type:           "canvas_audio",
		Status:         model.TaskStatusRunning,
		Stage:          "调用生成模型",
		LeaseOwner:     "worker-1",
		LeaseExpiresAt: &expires,
		InputJSON:      `{"mode":"audio","config":{"credentialRef":"` + beeftv.CredentialRef + `","mediaProtocolVersion":"` + beeftv.MediaProtocolVersion + `","model":"seed-audio-1.5"}}`,
	}
	if err := repo.DB().Create(&task).Error; err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	ctx := context.WithValue(context.Background(), TaskContext{}, task)
	deadline := int64(1798103233)

	// queued replaces initial 调用生成模型
	port.Project(ctx, beeftv.MediaTask{MediaType: "audio", Status: "queued"})
	got, err := repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Stage != "云端正常排队中" {
		t.Fatalf("queued stage = %q, want 云端正常排队中", got.Stage)
	}

	// in_progress updates to 音频生成中
	port.Project(ctx, beeftv.MediaTask{MediaType: "audio", Status: "in_progress"})
	got, _ = repo.Task(task.ID)
	if got.Stage != "音频生成中" {
		t.Fatalf("in_progress stage = %q, want 音频生成中", got.Stage)
	}

	// zero deadline without reconcile_pending must NOT enter reconciling stage
	zero := int64(0)
	port.Project(ctx, beeftv.MediaTask{MediaType: "audio", Status: "unknown", ReconcileDeadline: &zero})
	got, _ = repo.Task(task.ID)
	if got.Stage != "音频生成中" {
		t.Fatalf("zero-deadline unknown stage = %q, want 音频生成中", got.Stage)
	}

	// unknown + reconcile_pending flips to 正在核对结果 and records deadline
	port.Project(ctx, beeftv.MediaTask{MediaType: "audio", Status: "unknown", ReconcilePending: true, ReconcileDeadline: &deadline})
	got, _ = repo.Task(task.ID)
	if got.Stage != model.TaskStageReconciling {
		t.Fatalf("reconciling stage = %q, want %q", got.Stage, model.TaskStageReconciling)
	}
	if got.BeefReconcileDeadline == nil || *got.BeefReconcileDeadline == "" {
		t.Fatalf("expected BeefReconcileDeadline persisted, got %+v", got.BeefReconcileDeadline)
	}

	// if server later resumes in_progress without reconcile_pending/deadline,
	// stage flips back to 音频生成中 AND stale BeefReconcileDeadline is cleared.
	port.Project(ctx, beeftv.MediaTask{MediaType: "audio", Status: "in_progress"})
	got, _ = repo.Task(task.ID)
	if got.Stage != "音频生成中" {
		t.Fatalf("resumed in_progress stage = %q, want 音频生成中", got.Stage)
	}
	if got.BeefReconcileDeadline != nil {
		t.Fatalf("expected stale BeefReconcileDeadline cleared on in_progress, got %q", *got.BeefReconcileDeadline)
	}
}

func TestManagedMediaPortProjectCancelledCompletedPreservesPendingSettlementGuard(t *testing.T) {
	svc, repo, _ := newAuthTestService(t, &stubManagedConnections{})
	port := managedMediaPort{service: svc}
	pending := "pending"
	staleDeadline := "2027-01-01T06:32:46Z"
	task := model.Task{
		ID:                    "task-video-cancelled-pending",
		UserID:                "user-1",
		Type:                  "canvas_video",
		Status:                model.TaskStatusCancelled,
		Stage:                 "任务已取消",
		BeefUsageState:        &pending,
		BeefReconcileDeadline: &staleDeadline,
		InputJSON:             `{"mode":"video","config":{"credentialRef":"` + beeftv.CredentialRef + `","mediaProtocolVersion":"` + beeftv.MediaProtocolVersion + `","model":"minimax-h3-beeftv"}}`,
	}
	if err := repo.DB().Create(&task).Error; err != nil {
		t.Fatalf("CreateTask: %v", err)
	}
	ctx := context.WithValue(context.Background(), TaskContext{}, task)
	completed := "completed"
	settled := "settled"
	port.Project(ctx, beeftv.MediaTask{
		MediaType:    "video",
		Status:       "completed",
		UsageState:   &completed,
		BillingState: &settled,
	})
	got, err := repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.BeefReconcileDeadline != nil {
		t.Fatalf("expected stale BeefReconcileDeadline cleared, got %q", *got.BeefReconcileDeadline)
	}
	if !got.MediaSettlementPending() {
		t.Fatalf("cancelled task lost pending settlement guard before media recovery saved completion: usage=%v billing=%v", got.BeefUsageState, got.BeefBillingState)
	}
}
