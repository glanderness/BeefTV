package mediaattempt

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestManagedMediaCloudQueueStageTransitions(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "test.db")),
		&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatalf("migrate schema: %v", err)
	}
	repo := repository.New(db)

	now := time.Now()
	leaseExp := now.Add(5 * time.Minute)
	task := model.Task{
		ID:             "task-upscale-queue",
		UserID:         "u1",
		Type:           "canvas_video",
		Operation:      "video.ai-upscale",
		Status:         model.TaskStatusRunning,
		Stage:          "正在连接上游",
		LeaseOwner:     "worker-1",
		LeaseExpiresAt: &leaseExp,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	if err := db.Create(&task).Error; err != nil {
		t.Fatalf("create task: %v", err)
	}

	port := managedMediaPort{service: &Service{repo: repo}}
	ctx := context.WithValue(context.Background(), TaskContext{}, task)

	port.Project(ctx, beeftv.MediaTask{
		TaskID:    "remote-q",
		MediaType: "upscale",
		Status:    "queued",
		Metadata:  map[string]any{"queue_position": float64(3)},
	})
	stored, err := repo.Task(task.ID)
	if err != nil || stored.Stage != "云端正常排队中（排队第 3 位）" {
		t.Fatalf("expected queued pos 3, got %q (err=%v)", stored.Stage, err)
	}

	port.Project(ctx, beeftv.MediaTask{
		TaskID:    "remote-q",
		MediaType: "upscale",
		Status:    "queued",
		Metadata:  map[string]any{"queue_position": float64(1)},
	})
	stored, err = repo.Task(task.ID)
	if err != nil || stored.Stage != "云端正常排队中（排队第 1 位）" {
		t.Fatalf("expected queued pos 1, got %q (err=%v)", stored.Stage, err)
	}

	port.Project(ctx, beeftv.MediaTask{
		TaskID:    "remote-q",
		MediaType: "upscale",
		Status:    "in_progress",
	})
	stored, err = repo.Task(task.ID)
	if err != nil || stored.Stage != "超分处理中" {
		t.Fatalf("expected active stage 超分处理中, got %q (err=%v)", stored.Stage, err)
	}
}
