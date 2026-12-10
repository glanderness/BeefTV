package cloudsync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

func (s *Service) DeleteCloudCanvas(ctx context.Context, localUserID, canvasID string) error {
	canvasID = strings.TrimSpace(canvasID)
	if canvasID == "" {
		return kernel.BadAuthRequest("画布 ID 必填")
	}
	cred, err := s.resolveCred()
	if err != nil {
		return err
	}
	state := s.loadSyncState(localUserID, canvasID)
	if err := s.client.DeleteCanvas(ctx, cred, canvasID, state.LastSyncedCloudRev); err != nil {
		return err
	}
	now := time.Now().UTC()
	return s.saveSyncState(model.CloudSyncCanvasState{
		CanvasID:              canvasID,
		UserID:                localUserID,
		SyncEnabled:           false,
		LastSyncedCloudRev:    0,
		LastSyncedLocalRev:    0,
		LastSyncedContentHash: "",
		LastSyncedPayloadJSON: "",
		LastSyncedAt:          nil,
		LastError:             "",
		UpdatedAt:             now,
	})
}

func (s *Service) ListRevisions(ctx context.Context, canvasID string, limit int) ([]SyncRevisionSummary, error) {
	canvasID = strings.TrimSpace(canvasID)
	if canvasID == "" {
		return nil, kernel.BadAuthRequest("画布 ID 必填")
	}
	cred, err := s.resolveCred()
	if err != nil {
		return nil, err
	}
	return s.client.ListRevisions(ctx, cred, canvasID, limit)
}

func (s *Service) RestoreRevision(ctx context.Context, localUserID, canvasID string, rev int64) (RestoreResult, error) {
	canvasID = strings.TrimSpace(canvasID)
	if canvasID == "" || rev <= 0 {
		return RestoreResult{}, kernel.BadAuthRequest("画布 ID 或目标版本号无效")
	}
	cred, err := s.resolveCred()
	if err != nil {
		return RestoreResult{}, err
	}
	revDetail, err := s.client.GetRevision(ctx, cred, canvasID, rev)
	if err != nil {
		return RestoreResult{}, err
	}
	downloaded, reused, err := s.ensureRemoteResourcesLocal(ctx, cred, localUserID, revDetail.Resources)
	if err != nil {
		return RestoreResult{}, err
	}

	var existingPtr *model.CanvasProject
	if localProj, loadErr := s.loadLocalCanvas(localUserID, canvasID); loadErr == nil {
		existingPtr = localProj
		if snapErr := s.saveLocalCanvasSnapshot(localProj, "before_restore"); snapErr != nil {
			return RestoreResult{}, snapErr
		}
	}

	savedProj, _, err := s.applyCanvasLocally(localUserID, existingPtr, canvasID, revDetail.Title, revDetail.PayloadJSON, revDetail.Drawings)
	if err != nil {
		return RestoreResult{}, err
	}
	s.notifyCanvasChanged(localUserID, canvasID, savedProj.Revision)

	return RestoreResult{
		CanvasID:         canvasID,
		Title:            savedProj.Title,
		RestoredCloudRev: revDetail.CloudRevision,
		LocalRevision:    savedProj.Revision,
		DownloadedBlobs:  downloaded,
		ReusedBlobs:      reused,
		UpdatedAt:        savedProj.UpdatedAt,
	}, nil
}

func (s *Service) loadLocalCanvas(localUserID, canvasID string) (*model.CanvasProject, error) {
	var project model.CanvasProject
	err := s.db.Where("user_id = ? AND id = ?", localUserID, canvasID).First(&project).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, kernel.NewAppError(http.StatusNotFound, "本地画布不存在")
	}
	if err != nil {
		return nil, err
	}
	return &project, nil
}

func (s *Service) loadLocalDrawings(localUserID, canvasID string) ([]model.CanvasDrawing, error) {
	var drawings []model.CanvasDrawing
	err := s.db.Where("user_id = ? AND canvas_id = ? AND deleted_at IS NULL", localUserID, canvasID).
		Order("drawing_id ASC").
		Find(&drawings).Error
	return drawings, err
}

func (s *Service) loadSyncState(localUserID, canvasID string) model.CloudSyncCanvasState {
	var state model.CloudSyncCanvasState
	if err := s.db.Where("canvas_id = ? AND user_id = ?", canvasID, localUserID).First(&state).Error; err == nil {
		return state
	}
	return model.CloudSyncCanvasState{CanvasID: canvasID, UserID: localUserID}
}

func (s *Service) saveSyncState(state model.CloudSyncCanvasState) error {
	return s.db.Clauses(clause.OnConflict{UpdateAll: true}).Create(&state).Error
}

func (s *Service) recordSyncError(localUserID, canvasID string, syncErr error) {
	if syncErr == nil {
		return
	}
	state := s.loadSyncState(localUserID, canvasID)
	state.LastError = strings.TrimSpace(syncErr.Error())
	state.UpdatedAt = time.Now().UTC()
	_ = s.saveSyncState(state)
}

func (s *Service) saveLocalCanvasSnapshot(before *model.CanvasProject, reason string) error {
	if before == nil {
		return nil
	}
	var count int64
	if err := s.db.Model(&model.CanvasSnapshot{}).
		Where("canvas_id = ? AND revision = ?", before.ID, before.Revision).
		Count(&count).Error; err != nil {
		return err
	}
	if count > 0 {
		return nil
	}
	var counts struct {
		Nodes       []json.RawMessage `json:"nodes"`
		Connections []json.RawMessage `json:"connections"`
	}
	_ = json.Unmarshal([]byte(before.PayloadJSON), &counts)
	refs := map[string]struct{}{}
	_ = assets.CollectOwnedDocumentReferences(before.PayloadJSON, refs)
	resIDs := assets.SortedIDs(refs)

	now := time.Now().UTC()
	snap := model.CanvasSnapshot{
		ID:               kernel.NewID(),
		CanvasID:         before.ID,
		UserID:           before.UserID,
		Revision:         before.Revision,
		Title:            before.Title,
		NodeCount:        len(counts.Nodes),
		ConnectionCount:  len(counts.Connections),
		PayloadBytes:     len(before.PayloadJSON),
		PayloadJSON:      before.PayloadJSON,
		Reason:           reason,
		ContentUpdatedAt: before.UpdatedAt,
		CreatedAt:        now,
	}
	return s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&snap).Error; err != nil {
			return err
		}
		if len(resIDs) == 0 {
			return nil
		}
		var readyIDs []string
		if err := tx.Model(&model.Resource{}).
			Where("id IN ? AND status = ?", resIDs, model.ResourceStatusReady).
			Pluck("id", &readyIDs).Error; err != nil {
			return err
		}
		for _, rid := range readyIDs {
			link := model.CanvasSnapshotResource{SnapshotID: snap.ID, ResourceID: rid}
			if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&link).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Service) applyCanvasLocally(
	localUserID string,
	existing *model.CanvasProject,
	canvasID string,
	title string,
	payloadJSON string,
	drawingRefs []SyncDrawingRef,
) (*model.CanvasProject, []model.CanvasDrawing, error) {
	now := time.Now().UTC()
	nextRev := int64(1)
	createdAt := now
	projectID := ""
	folderID := ""
	if existing != nil {
		nextRev = existing.Revision + 1
		createdAt = existing.CreatedAt
		projectID = existing.ProjectID
		folderID = existing.LibraryFolderID
	}
	cleanTitle := strings.TrimSpace(title)
	if cleanTitle == "" {
		cleanTitle = "未命名项目"
	}
	normalizedPayload, err := normalizeLocalPayload(payloadJSON, canvasID, cleanTitle, nextRev, createdAt, now)
	if err != nil {
		return nil, nil, err
	}

	proj := model.CanvasProject{
		ID:              canvasID,
		UserID:          localUserID,
		ProjectID:       projectID,
		LibraryFolderID: folderID,
		Title:           cleanTitle,
		PayloadJSON:     normalizedPayload,
		Revision:        nextRev,
		CreatedAt:       createdAt,
		UpdatedAt:       now,
	}

	var savedDrawings []model.CanvasDrawing
	err = s.db.Transaction(func(tx *gorm.DB) error {
		if existing != nil {
			if err := tx.Model(&model.CanvasProject{}).
				Where("id = ? AND user_id = ?", canvasID, localUserID).
				Updates(map[string]any{
					"title":        proj.Title,
					"payload_json": proj.PayloadJSON,
					"revision":     proj.Revision,
					"updated_at":   proj.UpdatedAt,
				}).Error; err != nil {
				return err
			}
		} else {
			if err := tx.Create(&proj).Error; err != nil {
				return err
			}
		}
		for _, dRef := range drawingRefs {
			if strings.TrimSpace(dRef.DrawingID) == "" {
				continue
			}
			d := model.CanvasDrawing{
				UserID:            localUserID,
				CanvasID:          canvasID,
				DrawingID:         dRef.DrawingID,
				Engine:            dRef.Engine,
				Revision:          max(1, dRef.Revision),
				SnapshotJSON:      dRef.SnapshotJSON,
				ShapeCount:        dRef.ShapeCount,
				PageCount:         max(1, dRef.PageCount),
				PreviewResourceID: dRef.PreviewResourceID,
				RenderResourceID:  dRef.RenderResourceID,
				RenderPageID:      dRef.RenderPageID,
				RenderWidth:       dRef.RenderWidth,
				RenderHeight:      dRef.RenderHeight,
				RenderMimeType:    dRef.RenderMimeType,
				RenderBackground:  dRef.RenderBackground,
				RenderStorageKey:  dRef.RenderStorageKey,
				TombstonedAt:      nil,
				CreatedAt:         now,
				UpdatedAt:         now,
			}
			if d.Engine == "" {
				d.Engine = "sketch"
			}
			if err := tx.Clauses(clause.OnConflict{UpdateAll: true}).Create(&d).Error; err != nil {
				return err
			}
			savedDrawings = append(savedDrawings, d)
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	return &proj, savedDrawings, nil
}

func normalizeLocalPayload(raw, canvasID, title string, rev int64, createdAt, updatedAt time.Time) (string, error) {
	doc := map[string]json.RawMessage{}
	if strings.TrimSpace(raw) != "" {
		if err := json.Unmarshal([]byte(raw), &doc); err != nil {
			return "", fmt.Errorf("画布正文 JSON 无效: %w", err)
		}
	}
	if doc == nil {
		doc = map[string]json.RawMessage{}
	}
	if _, ok := doc["nodes"]; !ok || string(doc["nodes"]) == "null" {
		doc["nodes"] = json.RawMessage("[]")
	}
	if _, ok := doc["connections"]; !ok || string(doc["connections"]) == "null" {
		doc["connections"] = json.RawMessage("[]")
	}
	for k, v := range map[string]any{
		"id":        canvasID,
		"title":     title,
		"revision":  rev,
		"createdAt": createdAt.UTC(),
		"updatedAt": updatedAt.UTC(),
	} {
		encoded, err := json.Marshal(v)
		if err != nil {
			return "", err
		}
		doc[k] = encoded
	}
	out, err := json.Marshal(doc)
	if err != nil {
		return "", err
	}
	return string(out), nil
}

func drawingsToRefs(drawings []model.CanvasDrawing) []SyncDrawingRef {
	refs := make([]SyncDrawingRef, 0, len(drawings))
	for _, d := range drawings {
		refs = append(refs, SyncDrawingRef{
			DrawingID:         d.DrawingID,
			Engine:            d.Engine,
			Revision:          d.Revision,
			SnapshotJSON:      d.SnapshotJSON,
			ShapeCount:        d.ShapeCount,
			PageCount:         d.PageCount,
			PreviewResourceID: d.PreviewResourceID,
			RenderResourceID:  d.RenderResourceID,
			RenderPageID:      d.RenderPageID,
			RenderWidth:       d.RenderWidth,
			RenderHeight:      d.RenderHeight,
			RenderMimeType:    d.RenderMimeType,
			RenderBackground:  d.RenderBackground,
			RenderStorageKey:  d.RenderStorageKey,
		})
	}
	return refs
}

// DefaultTempDir returns the standard cache temp directory under dataDir.
func DefaultTempDir(dataDir string) string {
	trimmed := strings.TrimSpace(dataDir)
	if trimmed == "" {
		return ""
	}
	return filepath.Join(trimmed, "cache", "cloudsync-tmp")
}
