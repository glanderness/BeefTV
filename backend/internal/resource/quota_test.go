package resource

import (
	"path/filepath"
	"sync"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/platform"
	"infinite-canvas/backend/internal/repository"
)

func TestSaveTaskCompletionWithinStorageQuotaAllowsNilCaptureWorkflowSource(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "quota.db")),
		&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatalf("gorm.Open: %v", err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatalf("MigrateLocalSchema: %v", err)
	}
	repo := repository.New(db)
	repo.SetSingleProcess(true)

	now := time.Now().UTC()
	task := &model.Task{
		ID:        "task-nil-workflow-capture",
		UserID:    "owner",
		ProjectID: "p1",
		Type:      "canvas_video",
		Status:    model.TaskStatusRunning,
		InputJSON: `{"prompt":"hello"}`,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := db.Create(task).Error; err != nil {
		t.Fatalf("create task: %v", err)
	}

	var mu sync.Mutex
	var policy platform.RuntimePolicySetting
	policy.Resource.Unlimited = true

	err = SaveTaskCompletionWithinStorageQuota(
		repo,
		&mu,
		policy,
		task,
		[]byte(`{"videoUrl":"https://example.com/out.mp4"}`),
		nil,
		false,
		func(tk model.Task, _ []byte) (string, error) { return tk.InputJSON, nil },
		nil,
	)
	if err != nil {
		t.Fatalf("SaveTaskCompletionWithinStorageQuota with nil captureWorkflowSource failed: %v", err)
	}
	if task.Status != model.TaskStatusSucceeded {
		t.Fatalf("expected task status succeeded, got %s", task.Status)
	}
	if task.WorkflowSourceCipher != "" {
		t.Fatalf("expected empty WorkflowSourceCipher, got %q", task.WorkflowSourceCipher)
	}
}
