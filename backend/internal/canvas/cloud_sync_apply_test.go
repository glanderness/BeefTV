package canvas

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

func openSyncedCanvasTestService(t *testing.T) (*Service, *repository.Repository) {
	t.Helper()
	db, err := database.Open(database.Config{DataDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	repo := repository.New(db)
	return New(repo, nil), repo
}

func TestApplySyncedCanvasDocumentCASViewportSnapshotsAndDrawings(t *testing.T) {
	svc, repo := openSyncedCanvasTestService(t)
	userID := "u-sync-apply"

	// 1. Create canvas at revision 0 with a drawing.
	created, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:          "c-apply-1",
		ExpectedRevision:  0,
		Title:             "初始画布",
		PayloadJSON:       `{"id":"c-apply-1","viewport":{"x":120,"y":80,"k":1.5},"nodes":[{"id":"n1","title":"A"}],"connections":[]}`,
		Drawings:          []SyncedCanvasDrawing{{DrawingID: "d-1", Engine: "sketch", SnapshotJSON: `{"shapes":[1]}`, ShapeCount: 1, PageCount: 1}},
		ReconcileDrawings: true,
		SnapshotReason:    "automatic",
	})
	if err != nil {
		t.Fatalf("create synced canvas: %v", err)
	}
	if created.Project.Revision != 1 || len(created.Drawings) != 1 {
		t.Fatalf("unexpected created result: rev=%d drawings=%d", created.Project.Revision, len(created.Drawings))
	}

	// 2. Stale expected revision MUST fail CAS with 409 conflict.
	_, err = svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-apply-1",
		ExpectedRevision: 0,
		Title:            "过时写入",
		PayloadJSON:      `{"id":"c-apply-1","nodes":[],"connections":[]}`,
	})
	var appErr *kernel.AppError
	if err == nil || !errorsAsAppError(err, &appErr) || appErr.Status != http.StatusConflict {
		t.Fatalf("expected 409 conflict on stale expectedRevision, got %v", err)
	}

	// 3. Update with valid expectedRevision preserves existing viewport, captures before_merge snapshot, and tombstones removed drawings.
	updated, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:          "c-apply-1",
		ExpectedRevision:  1,
		Title:             "更新后画布",
		PayloadJSON:       `{"id":"c-apply-1","viewport":{"x":999,"y":999,"k":0.1},"nodes":[{"id":"n1","title":"B"}],"connections":[]}`,
		Drawings:          nil, // d-1 removed remotely!
		ReconcileDrawings: true,
		SnapshotReason:    "before_merge",
	})
	if err != nil {
		t.Fatalf("update synced canvas: %v", err)
	}
	if updated.Project.Revision != 2 || len(updated.Drawings) != 0 {
		t.Fatalf("expected rev=2 and 0 live drawings, got rev=%d drawings=%d", updated.Project.Revision, len(updated.Drawings))
	}
	var payload struct {
		Viewport map[string]float64 `json:"viewport"`
	}
	_ = json.Unmarshal([]byte(updated.Project.PayloadJSON), &payload)
	if payload.Viewport["x"] != 120 || payload.Viewport["y"] != 80 {
		t.Fatalf("expected local viewport (120,80) preserved, got %+v", payload.Viewport)
	}

	// Drawing d-1 must be tombstoned (not hard-deleted, deleted_at != nil).
	dRow, err := repo.CanvasDrawingIncludingDeleted(userID, "c-apply-1", "d-1")
	if err != nil || dRow.TombstonedAt == nil {
		t.Fatalf("expected d-1 tombstoned, got %+v err=%v", dRow, err)
	}
	// before_merge snapshot must be recorded.
	snaps, err := repo.CanvasSnapshots(userID, "c-apply-1", 20)
	if err != nil || len(snaps) != 1 || snaps[0].Reason != "before_merge" {
		t.Fatalf("expected 1 before_merge snapshot, got %+v err=%v", snaps, err)
	}

	// 4. Local deleted canvas tombstone blocks recreation unless AllowReviveDeleted is true.
	if err := repo.DeleteCanvasProject(userID, "c-apply-1"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-apply-1",
		ExpectedRevision: 0,
		Title:            "复活阻止",
		PayloadJSON:      `{"id":"c-apply-1","nodes":[],"connections":[]}`,
	}); err == nil {
		t.Fatal("expected deleted canvas tombstone to block creation without AllowReviveDeleted")
	}
	revived, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:           "c-apply-1",
		ExpectedRevision:   0,
		Title:              "显式强制拉取复活",
		PayloadJSON:        `{"id":"c-apply-1","nodes":[{"id":"n-revived","title":"R"}],"connections":[]}`,
		AllowReviveDeleted: true,
	})
	if err != nil || revived.Project.Revision != 1 {
		t.Fatalf("expected revive to succeed, got %+v err=%v", revived, err)
	}
	_ = time.Now()
	_ = model.CanvasProject{}
}

func errorsAsAppError(err error, target **kernel.AppError) bool {
	if ae, ok := err.(*kernel.AppError); ok {
		*target = ae
		return true
	}
	return false
}
