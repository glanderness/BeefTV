package repository

import (
	"testing"
	"time"

	"infinite-canvas/backend/internal/model"
)

func TestClaimNextTaskByTypesFiltersAndPreventsDoubleClaim(t *testing.T) {
	repo, db := newTaskScopeRepo(t)
	now := time.Now()
	img := model.Task{
		ID:        "task-img-1",
		UserID:    "owner",
		Type:      "image",
		Status:    model.TaskStatusQueued,
		CreatedAt: now.Add(-2 * time.Second),
		UpdatedAt: now.Add(-2 * time.Second),
	}
	render := model.Task{
		ID:        "task-render-1",
		UserID:    "owner",
		Type:      model.TaskTypeTimelineRender,
		Status:    model.TaskStatusQueued,
		CreatedAt: now.Add(-1 * time.Second),
		UpdatedAt: now.Add(-1 * time.Second),
	}
	if err := db.Create(&img).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&render).Error; err != nil {
		t.Fatal(err)
	}

	types := model.LocalMediaTaskTypes()
	claimed, err := repo.ClaimNextTaskByTypes("local-worker-1", time.Minute, types)
	if err != nil {
		t.Fatalf("ClaimNextTaskByTypes failed: %v", err)
	}
	if claimed == nil || claimed.ID != "task-render-1" {
		t.Fatalf("expected task-render-1, got %#v", claimed)
	}

	// Second call must not double-claim task-render-1 or touch canvas_image
	second, err := repo.ClaimNextTaskByTypes("local-worker-2", time.Minute, types)
	if err != nil {
		t.Fatalf("second ClaimNextTaskByTypes failed: %v", err)
	}
	if second != nil {
		t.Fatalf("expected nil when no more local media tasks queued, got %#v", second)
	}

	// Main lane ClaimNextTaskExcludingTypes must claim image and skip local media types
	transform := model.Task{
		ID:        "task-transform-1",
		UserID:    "owner",
		Type:      model.TaskTypeCanvasMediaTransform,
		Status:    model.TaskStatusQueued,
		CreatedAt: now.Add(-5 * time.Second),
		UpdatedAt: now.Add(-5 * time.Second),
	}
	if err := db.Create(&transform).Error; err != nil {
		t.Fatal(err)
	}
	mainClaim, err := repo.ClaimNextTaskExcludingTypes("main-worker-1", time.Minute, types)
	if err != nil {
		t.Fatalf("ClaimNextTaskExcludingTypes failed: %v", err)
	}
	if mainClaim == nil || mainClaim.ID != "task-img-1" {
		t.Fatalf("expected main lane to skip canvas_media_transform and claim task-img-1, got %#v", mainClaim)
	}
}
