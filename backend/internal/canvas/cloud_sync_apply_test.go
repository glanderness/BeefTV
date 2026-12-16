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

func TestApplySyncedCanvasDocumentProjectFoldersLWWReviveAndUngroup(t *testing.T) {
	svc, repo := openSyncedCanvasTestService(t)
	userID := "u-sync-folder"
	t1 := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	t2 := t1.Add(10 * time.Minute)
	t0 := t1.Add(-10 * time.Minute)

	// Seed a ready cover resource and a pending cover resource.
	if err := repo.DB().Create(&model.Resource{
		ID: "res-cover-ready", UserID: userID, Kind: "image", Status: model.ResourceStatusReady,
		Provider: "local", ObjectKey: "u/cover.png", MimeType: "image/png", Size: 128, CreatedAt: t1, UpdatedAt: t1,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.DB().Create(&model.Resource{
		ID: "res-cover-pending", UserID: userID, Kind: "image", Status: model.ResourceStatusPending,
		Provider: "local", ObjectKey: "u/pending.png", MimeType: "image/png", Size: 128, CreatedAt: t1, UpdatedAt: t1,
	}).Error; err != nil {
		t.Fatal(err)
	}

	// 1. Pull canvas with project folder + ready cover -> creates folder, sets LibraryFolderID, strips transient libraryFolder from payload_json.
	created, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-folder-1",
		ExpectedRevision: 0,
		Title:            "第 01 集",
		PayloadJSON:      `{"id":"c-folder-1","folderId":"folder-1","libraryFolder":{"id":"folder-1","name":"短剧A","coverResourceId":"res-cover-ready"},"nodes":[],"connections":[]}`,
		HasFolder:        true,
		FolderID:         "folder-1",
		FolderMeta: &SyncedCanvasFolder{
			ID:              "folder-1",
			Name:            "短剧A",
			CoverResourceID: "res-cover-ready",
			CreatedAt:       t1,
			UpdatedAt:       t1,
		},
	})
	if err != nil {
		t.Fatalf("create canvas with folder: %v", err)
	}
	if created.Project.LibraryFolderID != "folder-1" {
		t.Fatalf("expected LibraryFolderID=folder-1, got %q", created.Project.LibraryFolderID)
	}
	var storedPayload map[string]any
	if err := json.Unmarshal([]byte(created.Project.PayloadJSON), &storedPayload); err != nil {
		t.Fatal(err)
	}
	if _, leaked := storedPayload["libraryFolder"]; leaked {
		t.Fatalf("transient libraryFolder must never be persisted inside canvas_projects.payload_json: %s", created.Project.PayloadJSON)
	}
	if storedPayload["folderId"] != "folder-1" {
		t.Fatalf("expected payload folderId=folder-1, got %v", storedPayload["folderId"])
	}
	folderRow, err := repo.CanvasLibraryFolderForUser(userID, "folder-1")
	if err != nil || folderRow.Name != "短剧A" || folderRow.CoverResourceID != "res-cover-ready" {
		t.Fatalf("unexpected created folder row: %+v err=%v", folderRow, err)
	}

	// 2. Newer folder metadata updates name; non-ready cover clears CoverResourceID instead of failing pull.
	if _, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-folder-1",
		ExpectedRevision: 1,
		Title:            "第 01 集",
		PayloadJSON:      `{"id":"c-folder-1","nodes":[],"connections":[]}`,
		HasFolder:        true,
		FolderID:         "folder-1",
		FolderMeta: &SyncedCanvasFolder{
			ID:              "folder-1",
			Name:            "短剧A·终稿",
			CoverResourceID: "res-cover-pending",
			CreatedAt:       t1,
			UpdatedAt:       t2,
		},
	}); err != nil {
		t.Fatalf("update with newer folder meta: %v", err)
	}
	folderRow, err = repo.CanvasLibraryFolderForUser(userID, "folder-1")
	if err != nil || folderRow.Name != "短剧A·终稿" || folderRow.CoverResourceID != "" {
		t.Fatalf("expected renamed folder with cleared non-ready cover, got %+v err=%v", folderRow, err)
	}

	// 3. Strictly older sibling metadata MUST NOT clobber newer folder rename (LWW guard).
	if _, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-folder-2",
		ExpectedRevision: 0,
		Title:            "第 02 集",
		PayloadJSON:      `{"id":"c-folder-2","nodes":[],"connections":[]}`,
		HasFolder:        true,
		FolderID:         "folder-1",
		FolderMeta: &SyncedCanvasFolder{
			ID:              "folder-1",
			Name:            "过时旧名",
			CoverResourceID: "res-cover-ready",
			CreatedAt:       t0,
			UpdatedAt:       t0,
		},
	}); err != nil {
		t.Fatalf("pull older sibling canvas: %v", err)
	}
	folderRow, err = repo.CanvasLibraryFolderForUser(userID, "folder-1")
	if err != nil || folderRow.Name != "短剧A·终稿" || folderRow.CoverResourceID != "" {
		t.Fatalf("older sibling pull clobbered newer folder metadata: %+v err=%v", folderRow, err)
	}

	// 4. HasFolder=false preserves existing LibraryFolderID; HasFolder=true with FolderID="" ungroups cleanly.
	preserved, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-folder-1",
		ExpectedRevision: 2,
		Title:            "第 01 集",
		PayloadJSON:      `{"id":"c-folder-1","nodes":[],"connections":[]}`,
		HasFolder:        false,
	})
	if err != nil || preserved.Project.LibraryFolderID != "folder-1" {
		t.Fatalf("expected HasFolder=false to preserve folder-1, got %q err=%v", preserved.Project.LibraryFolderID, err)
	}
	ungrouped, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-folder-1",
		ExpectedRevision: 3,
		Title:            "第 01 集",
		PayloadJSON:      `{"id":"c-folder-1","nodes":[],"connections":[]}`,
		HasFolder:        true,
		FolderID:         "",
	})
	if err != nil || ungrouped.Project.LibraryFolderID != "" {
		t.Fatalf("expected HasFolder=true with empty FolderID to ungroup, got %q err=%v", ungrouped.Project.LibraryFolderID, err)
	}

	// 5. Tombstoned local folder is cleanly revived when a synced canvas pulls into it.
	if err := repo.TombstoneCanvasLibraryFolder(userID, "folder-1", t2.Add(time.Minute)); err != nil {
		t.Fatalf("tombstone folder: %v", err)
	}
	if _, err := repo.CanvasLibraryFolderForUser(userID, "folder-1"); err == nil {
		t.Fatal("expected tombstoned folder not to be returned as live")
	}
	revivedTime := t2.Add(2 * time.Minute)
	if _, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-folder-1",
		ExpectedRevision: 4,
		Title:            "第 01 集",
		PayloadJSON:      `{"id":"c-folder-1","nodes":[],"connections":[]}`,
		HasFolder:        true,
		FolderID:         "folder-1",
		FolderMeta: &SyncedCanvasFolder{
			ID:              "folder-1",
			Name:            "复活项目",
			CoverResourceID: "res-cover-ready",
			CreatedAt:       t1,
			UpdatedAt:       revivedTime,
		},
	}); err != nil {
		t.Fatalf("revive tombstoned folder via sync apply: %v", err)
	}
	folderRow, err = repo.CanvasLibraryFolderForUser(userID, "folder-1")
	if err != nil || folderRow.TombstonedAt != nil || folderRow.Name != "复活项目" || folderRow.CoverResourceID != "res-cover-ready" {
		t.Fatalf("expected revived live folder with cover, got %+v err=%v", folderRow, err)
	}
}

func TestApplySyncedCanvasDocumentLegacyZeroTimestampTombstoneWatermarkAndTrim(t *testing.T) {
	svc, repo := openSyncedCanvasTestService(t)
	userID := "u-sync-folder-edge"
	t1 := time.Date(2026, 5, 1, 10, 0, 0, 0, time.UTC)
	t2 := t1.Add(30 * time.Minute)
	t3 := t2.Add(30 * time.Minute)

	if err := repo.DB().Create(&model.Resource{
		ID: "res-cover-edge", UserID: userID, Kind: "image", Status: model.ResourceStatusReady,
		Provider: "local", ObjectKey: "u/cover-edge.png", MimeType: "image/png", Size: 64, CreatedAt: t1, UpdatedAt: t1,
	}).Error; err != nil {
		t.Fatal(err)
	}

	// 1. Legacy v2.9.4 canvas without libraryFolder.updatedAt (zero UpdatedAt) creates placeholder at epoch 0.
	if _, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-legacy-1",
		ExpectedRevision: 0,
		Title:            "旧版画布",
		PayloadJSON:      `{"id":"c-legacy-1","folderId":"folder-legacy","nodes":[],"connections":[]}`,
		HasFolder:        true,
		FolderID:         "folder-legacy",
		FolderMeta:       &SyncedCanvasFolder{ID: "folder-legacy"},
	}); err != nil {
		t.Fatalf("apply legacy canvas: %v", err)
	}
	legacyFolder, err := repo.CanvasLibraryFolderForUser(userID, "folder-legacy")
	if err != nil || legacyFolder.Name != "未命名项目" || !legacyFolder.UpdatedAt.Equal(time.Unix(0, 0).UTC()) {
		t.Fatalf("expected epoch-0 placeholder folder, got %+v err=%v", legacyFolder, err)
	}

	// 2. Subsequent sibling with real libraryFolder.updatedAt immediately wins LWW and trims whitespace.
	if _, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-legacy-2",
		ExpectedRevision: 0,
		Title:            "新版兄弟画布",
		PayloadJSON:      `{"id":"c-legacy-2","folderId":"folder-legacy","nodes":[],"connections":[]}`,
		HasFolder:        true,
		FolderID:         "folder-legacy",
		FolderMeta: &SyncedCanvasFolder{
			ID:              "folder-legacy",
			Name:            "  正式项目名  ",
			CoverResourceID: "  res-cover-edge  ",
			CreatedAt:       t1,
			UpdatedAt:       t2,
		},
	}); err != nil {
		t.Fatalf("apply newer sibling canvas: %v", err)
	}
	upgraded, err := repo.CanvasLibraryFolderForUser(userID, "folder-legacy")
	if err != nil || upgraded.Name != "正式项目名" || upgraded.CoverResourceID != "res-cover-edge" || !upgraded.UpdatedAt.Equal(t2) {
		t.Fatalf("expected legacy folder upgraded & trimmed, got %+v err=%v", upgraded, err)
	}

	// 3. Tombstone folder at t3, then revive with an older envelope (t1 < t3):
	// must NOT revert name to older value or move updated_at backwards below watermark t3.
	if err := repo.TombstoneCanvasLibraryFolder(userID, "folder-legacy", t3); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-legacy-1",
		ExpectedRevision: 1,
		Title:            "旧版画布",
		PayloadJSON:      `{"id":"c-legacy-1","folderId":"folder-legacy","nodes":[],"connections":[]}`,
		HasFolder:        true,
		FolderID:         "folder-legacy",
		FolderMeta: &SyncedCanvasFolder{
			ID:              "folder-legacy",
			Name:            "  过时旧名  ",
			CoverResourceID: "res-cover-edge",
			CreatedAt:       t1,
			UpdatedAt:       t1,
		},
	}); err != nil {
		t.Fatalf("revive tombstoned folder with older envelope: %v", err)
	}
	revivedOld, err := repo.CanvasLibraryFolderForUser(userID, "folder-legacy")
	if err != nil || revivedOld.TombstonedAt != nil {
		t.Fatalf("expected folder revived, got %+v err=%v", revivedOld, err)
	}
	if revivedOld.Name != "正式项目名" {
		t.Fatalf("older revive envelope reverted folder name: got %q want %q", revivedOld.Name, "正式项目名")
	}
	if revivedOld.UpdatedAt.Before(t3) {
		t.Fatalf("tombstone revive moved updated_at backwards: got %v watermark %v", revivedOld.UpdatedAt, t3)
	}

	// 4. Direct repository whitespace trim check on create, live update, and newer revive.
	trimmedFolder := model.CanvasLibraryFolder{
		ID:              "folder-trim",
		UserID:          userID,
		Name:            "  空格项目  ",
		CoverResourceID: "  res-cover-edge  ",
		CreatedAt:       t1,
		UpdatedAt:       t1,
	}
	if err := repo.UpsertSyncedCanvasLibraryFolder(&trimmedFolder); err != nil {
		t.Fatal(err)
	}
	if trimmedFolder.Name != "空格项目" || trimmedFolder.CoverResourceID != "res-cover-edge" {
		t.Fatalf("expected trimmed create fields, got %+v", trimmedFolder)
	}
	trimmedUpdate := model.CanvasLibraryFolder{
		ID:        "folder-trim",
		UserID:    userID,
		Name:      "  更新后空格  ",
		UpdatedAt: t2,
	}
	if err := repo.UpsertSyncedCanvasLibraryFolder(&trimmedUpdate); err != nil {
		t.Fatal(err)
	}
	if trimmedUpdate.Name != "更新后空格" {
		t.Fatalf("expected trimmed live update name, got %q", trimmedUpdate.Name)
	}
	if err := repo.TombstoneCanvasLibraryFolder(userID, "folder-trim", t2); err != nil {
		t.Fatal(err)
	}
	trimmedRevive := model.CanvasLibraryFolder{
		ID:              "folder-trim",
		UserID:          userID,
		Name:            "  复活后空格  ",
		CoverResourceID: " res-cover-edge ",
		UpdatedAt:       t3,
	}
	if err := repo.UpsertSyncedCanvasLibraryFolder(&trimmedRevive); err != nil {
		t.Fatal(err)
	}
	if trimmedRevive.Name != "复活后空格" || trimmedRevive.CoverResourceID != "res-cover-edge" || !trimmedRevive.UpdatedAt.Equal(t3) {
		t.Fatalf("expected trimmed newer revive fields, got %+v", trimmedRevive)
	}
}

func TestApplySyncedCanvasDocumentBeforeMergeAllowsMissingLegacyResources(t *testing.T) {
	svc, repo := openSyncedCanvasTestService(t)
	if err := repo.DB().Exec("PRAGMA foreign_keys = ON").Error; err != nil {
		t.Fatal(err)
	}
	userID := "u-sync-legacy"
	liveRes := model.Resource{
		ID: "res-sync-live", UserID: userID, Kind: "image", Status: model.ResourceStatusReady,
		Provider: "local", ObjectKey: "u/live.png", MimeType: "image/png", Size: 64,
	}
	if err := repo.DB().Create(&liveRes).Error; err != nil {
		t.Fatal(err)
	}
	created, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-sync-legacy",
		ExpectedRevision: 0,
		Title:            "云同步老画布",
		PayloadJSON:      `{"id":"c-sync-legacy","nodes":[{"id":"n1","metadata":{"storageKey":"resource:res-sync-live"}},{"id":"n2","metadata":{"storageKey":"resource:res-sync-missing"}}],"connections":[]}`,
		SnapshotReason:   "automatic",
	})
	if err != nil {
		t.Fatalf("create synced canvas: %v", err)
	}
	merged, err := svc.ApplySyncedCanvasDocument(userID, ApplySyncedCanvasInput{
		CanvasID:         "c-sync-legacy",
		ExpectedRevision: created.Project.Revision,
		Title:            "云同步合并后",
		PayloadJSON:      `{"id":"c-sync-legacy","nodes":[{"id":"n1","metadata":{"storageKey":"resource:res-sync-live"}},{"id":"n2","metadata":{"storageKey":"resource:res-sync-missing"}},{"id":"n3","title":"新节点"}],"connections":[]}`,
		SnapshotReason:   "before_merge",
	})
	if err != nil {
		t.Fatalf("before_merge synced apply must not fail on missing legacy resource: %v", err)
	}
	if merged.Project.Revision != created.Project.Revision+1 {
		t.Fatalf("expected revision=%d, got %d", created.Project.Revision+1, merged.Project.Revision)
	}
	snaps, err := repo.CanvasSnapshots(userID, "c-sync-legacy", 20)
	if err != nil || len(snaps) != 1 || snaps[0].Reason != "before_merge" {
		t.Fatalf("expected 1 before_merge snapshot, got %+v err=%v", snaps, err)
	}
	if err := repo.DB().Delete(&liveRes).Error; err == nil {
		t.Fatal("surviving ready resource must remain protected by before_merge snapshot FK")
	}
}
