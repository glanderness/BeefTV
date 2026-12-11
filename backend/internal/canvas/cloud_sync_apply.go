package canvas

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"

	"gorm.io/gorm"
)

// SyncedCanvasDrawing is the canonical drawing record persisted alongside a
// cloud-synced canvas document inside a single transaction.
type SyncedCanvasDrawing struct {
	DrawingID         string
	Engine            string
	Revision          int64
	SnapshotJSON      string
	ShapeCount        int
	PageCount         int
	PreviewResourceID string
	RenderResourceID  string
	RenderPageID      string
	RenderWidth       int
	RenderHeight      int
	RenderMimeType    string
	RenderBackground  string
	RenderStorageKey  string
}

// SyncedCanvasFolder carries canonical project-folder metadata synced alongside
// a canvas document so pull/merge/restore can create, revive, or update the
// local CanvasLibraryFolder inside the same transaction.
type SyncedCanvasFolder struct {
	ID              string
	Name            string
	CoverResourceID string
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

// ApplySyncedCanvasInput writes a cloud-pulled, merged, or restored canvas
// document through the canonical canvas domain invariants: storage lock,
// payload validation, expected-revision CAS, viewport preservation, atomic
// snapshot history (with retention limit), tombstone checks, and drawing
// reconciliation (including tombstoning drawings removed remotely).
type ApplySyncedCanvasInput struct {
	CanvasID           string
	ExpectedRevision   int64 // 0 when creating locally for the first time
	Title              string
	PayloadJSON        string
	Drawings           []SyncedCanvasDrawing
	ReconcileDrawings  bool
	SnapshotReason     string // e.g. "before_merge", "before_restore", "automatic"
	AllowReviveDeleted bool
	HasFolder          bool
	FolderID           string
	FolderMeta         *SyncedCanvasFolder
}

type ApplySyncedCanvasResult struct {
	Project  model.CanvasProject
	Drawings []model.CanvasDrawing
}

func (s *Service) ApplySyncedCanvasDocument(userID string, input ApplySyncedCanvasInput) (ApplySyncedCanvasResult, error) {
	canvasID := strings.TrimSpace(input.CanvasID)
	if canvasID == "" {
		return ApplySyncedCanvasResult{}, kernel.BadAuthRequest("画布 ID 必填")
	}
	if input.ExpectedRevision < 0 || input.ExpectedRevision >= 9007199254740991 {
		return ApplySyncedCanvasResult{}, kernel.BadAuthRequest("画布版本无效")
	}
	rawPayload := json.RawMessage(strings.TrimSpace(input.PayloadJSON))
	if len(rawPayload) == 0 {
		rawPayload = json.RawMessage(`{"nodes":[],"connections":[]}`)
	}
	_ = s.CanvasDocumentLimitMB()
	if err := ValidateSyncedPayload(rawPayload, "画布"); err != nil {
		return ApplySyncedCanvasResult{}, err
	}

	var result ApplySyncedCanvasResult
	err := s.host.WithStorageLock(func() error {
		existing, existingErr := s.repo.CanvasProjectForUser(userID, canvasID)
		if existingErr != nil && !errors.Is(existingErr, gorm.ErrRecordNotFound) {
			return existingErr
		}
		if (existing == nil && input.ExpectedRevision != 0) || (existing != nil && input.ExpectedRevision != existing.Revision) {
			return canvasRevisionConflict()
		}

		var payload map[string]json.RawMessage
		if err := json.Unmarshal(rawPayload, &payload); err != nil || payload == nil {
			return kernel.BadAuthRequest("画布数据格式错误")
		}
		delete(payload, "revision")
		delete(payload, "remoteContentHash")
		delete(payload, "archivedAt")
		delete(payload, "libraryFolder")
		ensureCanvasGraphArrays(payload)

		now := time.Now().UTC()
		createdAt := now
		projectID := ""
		folderID := ""
		existingBytes := int64(0)
		var archivedAt *time.Time

		if existing != nil {
			existingBytes = int64(len([]byte(existing.PayloadJSON)))
			createdAt = existing.CreatedAt
			projectID = existing.ProjectID
			folderID = existing.LibraryFolderID
			archivedAt = existing.ArchivedAt

			// Preserve existing local viewport preference on pull/merge/restore.
			var previous map[string]json.RawMessage
			if json.Unmarshal([]byte(existing.PayloadJSON), &previous) == nil && previous["viewport"] != nil {
				payload["viewport"] = previous["viewport"]
			} else if payload["viewport"] == nil {
				payload["viewport"] = json.RawMessage(`{"x":0,"y":0,"k":1}`)
			}
		} else if payload["viewport"] == nil {
			payload["viewport"] = json.RawMessage(`{"x":0,"y":0,"k":1}`)
		}

		if input.HasFolder {
			folderID = strings.TrimSpace(input.FolderID)
		}

		title := strings.TrimSpace(input.Title)
		if title == "" {
			if rawTitle, ok := payload["title"]; ok {
				var parsedTitle string
				if json.Unmarshal(rawTitle, &parsedTitle) == nil {
					title = strings.TrimSpace(parsedTitle)
				}
			}
		}
		if title == "" && existing != nil {
			title = strings.TrimSpace(existing.Title)
		}
		if title == "" {
			title = "未命名项目"
		}

		payload["id"], _ = json.Marshal(canvasID)
		payload["title"], _ = json.Marshal(title)
		payload["projectId"], _ = json.Marshal(projectID)
		payload["folderId"], _ = json.Marshal(folderID)
		payload["createdAt"], _ = json.Marshal(createdAt)
		payload["updatedAt"], _ = json.Marshal(now)

		cleaned, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		if err := s.host.StructuredQuota(userID, "canvas", existing == nil, int64(len(cleaned))-existingBytes); err != nil {
			return err
		}

		project := model.CanvasProject{
			ID:              canvasID,
			UserID:          userID,
			ProjectID:       projectID,
			LibraryFolderID: folderID,
			Title:           title,
			PayloadJSON:     string(cleaned),
			Revision:        input.ExpectedRevision,
			ArchivedAt:      archivedAt,
			CreatedAt:       createdAt,
			UpdatedAt:       now,
		}
		reason := strings.TrimSpace(input.SnapshotReason)
		if reason == "" {
			reason = "automatic"
		}

		return s.repo.Transaction(func(tx *repository.Repository) error {
			if existing == nil && input.AllowReviveDeleted {
				if err := tx.ClearDeletedCanvasProjectTombstone(userID, canvasID); err != nil {
					return err
				}
			}
			if input.HasFolder && folderID != "" {
				folderRow := model.CanvasLibraryFolder{
					ID:     folderID,
					UserID: userID,
				}
				if input.FolderMeta != nil {
					folderRow.Name = strings.TrimSpace(input.FolderMeta.Name)
					folderRow.CoverResourceID = strings.TrimSpace(input.FolderMeta.CoverResourceID)
					if !input.FolderMeta.CreatedAt.IsZero() {
						folderRow.CreatedAt = input.FolderMeta.CreatedAt.UTC()
					}
					if !input.FolderMeta.UpdatedAt.IsZero() {
						folderRow.UpdatedAt = input.FolderMeta.UpdatedAt.UTC()
					}
				}
				if folderRow.CreatedAt.IsZero() {
					if !folderRow.UpdatedAt.IsZero() {
						folderRow.CreatedAt = folderRow.UpdatedAt
					} else {
						folderRow.CreatedAt = now
					}
				}
				if folderRow.CoverResourceID != "" {
					res, resErr := tx.ResourceForUser(userID, folderRow.CoverResourceID)
					if errors.Is(resErr, gorm.ErrRecordNotFound) {
						folderRow.CoverResourceID = ""
					} else if resErr != nil {
						return resErr
					} else if res.Status != model.ResourceStatusReady {
						folderRow.CoverResourceID = ""
					}
				}
				if err := tx.UpsertSyncedCanvasLibraryFolder(&folderRow); err != nil {
					return err
				}
			}
			if err := SaveDocumentWithHistory(tx, existing, &project, reason); err != nil {
				if errors.Is(err, repository.ErrCanvasRevisionConflict) {
					return canvasRevisionConflict()
				}
				if errors.Is(err, repository.ErrCanvasProjectDeleted) {
					return &kernel.AppError{
						Status:  http.StatusConflict,
						Code:    kernel.CodeConflict,
						Reason:  "canvas_deleted_locally",
						Message: "画布已在本地删除，如需从云端重新拉取请使用强制拉取",
					}
				}
				if errors.Is(err, repository.ErrCanvasHistoryResourceMissing) {
					return &kernel.AppError{
						Status:  http.StatusConflict,
						Code:    kernel.CodeConflict,
						Reason:  kernel.ReasonCanvasAssetChanged,
						Message: "画布引用的素材缺失或状态异常，当前内容未被覆盖",
					}
				}
				return err
			}

			var savedDrawings []model.CanvasDrawing
			if input.ReconcileDrawings {
				var err error
				savedDrawings, err = reconcileSyncedDrawingsTx(tx, userID, canvasID, input.Drawings, now)
				if err != nil {
					return err
				}
			} else {
				var err error
				savedDrawings, err = tx.CanvasDrawings(userID, canvasID)
				if err != nil {
					return err
				}
			}
			result = ApplySyncedCanvasResult{
				Project:  project,
				Drawings: savedDrawings,
			}
			return nil
		})
	})
	if err != nil {
		return ApplySyncedCanvasResult{}, err
	}
	return result, nil
}

func reconcileSyncedDrawingsTx(tx *repository.Repository, userID, canvasID string, desired []SyncedCanvasDrawing, now time.Time) ([]model.CanvasDrawing, error) {
	live, err := tx.CanvasDrawings(userID, canvasID)
	if err != nil {
		return nil, err
	}
	desiredIDs := make(map[string]struct{}, len(desired))
	for _, d := range desired {
		if id := strings.TrimSpace(d.DrawingID); id != "" {
			desiredIDs[id] = struct{}{}
		}
	}
	// Tombstone any local live drawings that are no longer present in the desired set.
	for _, existing := range live {
		if _, keep := desiredIDs[existing.DrawingID]; !keep {
			if err := tx.TombstoneCanvasDrawing(userID, canvasID, existing.DrawingID, now); err != nil {
				return nil, err
			}
		}
	}

	saved := make([]model.CanvasDrawing, 0, len(desired))
	for _, d := range desired {
		id := strings.TrimSpace(d.DrawingID)
		if id == "" {
			continue
		}
		engine := strings.TrimSpace(d.Engine)
		if engine == "" {
			engine = canvasDrawingEngineSketch
		}
		snapshot := strings.TrimSpace(d.SnapshotJSON)
		if snapshot == "" {
			snapshot = "{}"
		}
		pageCount := d.PageCount
		if pageCount <= 0 {
			pageCount = canvasDrawingDefaultPages
		}

		existing, err := tx.CanvasDrawingIncludingDeleted(userID, canvasID, id)
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}

		if existing == nil {
			row := model.CanvasDrawing{
				UserID:            userID,
				CanvasID:          canvasID,
				DrawingID:         id,
				Engine:            engine,
				Revision:          0,
				SnapshotJSON:      snapshot,
				ShapeCount:        d.ShapeCount,
				PageCount:         pageCount,
				PreviewResourceID: d.PreviewResourceID,
				RenderResourceID:  d.RenderResourceID,
				RenderPageID:      d.RenderPageID,
				RenderWidth:       d.RenderWidth,
				RenderHeight:      d.RenderHeight,
				RenderMimeType:    d.RenderMimeType,
				RenderBackground:  d.RenderBackground,
				RenderStorageKey:  d.RenderStorageKey,
				CreatedAt:         now,
				UpdatedAt:         now,
			}
			if err := tx.UpsertCanvasDrawing(&row); err != nil {
				return nil, err
			}
			saved = append(saved, row)
			continue
		}

		if existing.TombstonedAt != nil {
			// Explicitly revive a tombstoned drawing when cloud merge/restore reintroduces it.
			nextRev := existing.Revision + 1
			if err := tx.DB().Unscoped().Model(&model.CanvasDrawing{}).
				Where("user_id = ? AND canvas_id = ? AND drawing_id = ?", userID, canvasID, id).
				Updates(map[string]any{
					"engine":              engine,
					"snapshot_json":       snapshot,
					"shape_count":         d.ShapeCount,
					"page_count":          pageCount,
					"preview_resource_id": d.PreviewResourceID,
					"render_resource_id":  d.RenderResourceID,
					"render_page_id":      d.RenderPageID,
					"render_width":        d.RenderWidth,
					"render_height":       d.RenderHeight,
					"render_mime_type":    d.RenderMimeType,
					"render_background":   d.RenderBackground,
					"render_storage_key":  d.RenderStorageKey,
					"deleted_at":          nil,
					"revision":            nextRev,
					"updated_at":          now,
				}).Error; err != nil {
				return nil, err
			}
			revived, err := tx.CanvasDrawingForUser(userID, canvasID, id)
			if err != nil {
				return nil, err
			}
			saved = append(saved, *revived)
			continue
		}

		// Live drawing: CAS update on existing.Revision.
		row := model.CanvasDrawing{
			UserID:            userID,
			CanvasID:          canvasID,
			DrawingID:         id,
			Engine:            engine,
			Revision:          existing.Revision,
			SnapshotJSON:      snapshot,
			ShapeCount:        d.ShapeCount,
			PageCount:         pageCount,
			PreviewResourceID: d.PreviewResourceID,
			RenderResourceID:  d.RenderResourceID,
			RenderPageID:      d.RenderPageID,
			RenderWidth:       d.RenderWidth,
			RenderHeight:      d.RenderHeight,
			RenderMimeType:    d.RenderMimeType,
			RenderBackground:  d.RenderBackground,
			RenderStorageKey:  d.RenderStorageKey,
			CreatedAt:         existing.CreatedAt,
			UpdatedAt:         now,
		}
		if err := tx.UpsertCanvasDrawing(&row); err != nil {
			return nil, err
		}
		saved = append(saved, row)
	}
	return saved, nil
}
