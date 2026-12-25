package cloudspace

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

var _ canvas.CloudBackend = (*Service)(nil)

const (
	canvasFolderNameMaxRunes = 80
	canvasDrawingIDMaxRunes  = 80
	canvasHistoryLimit       = 30
)

func canvasRevisionConflictError() error {
	return &kernel.AppError{
		Status:  http.StatusConflict,
		Code:    kernel.CodeConflict,
		Reason:  kernel.ReasonStaleRevision,
		Message: "云端画布已有更新，已停止覆盖；请保留本地草稿并加载最新版本",
	}
}

func canvasAssetChangedError() error {
	return &kernel.AppError{
		Status:  http.StatusConflict,
		Code:    kernel.CodeConflict,
		Reason:  kernel.ReasonCanvasAssetChanged,
		Message: "画布引用的素材已变化或尚未上传完成，请保留草稿并重新加载",
	}
}

func drawingRevisionConflictError() error {
	return &kernel.AppError{
		Status:  http.StatusConflict,
		Code:    kernel.CodeConflict,
		Reason:  kernel.ReasonStaleRevision,
		Message: "画板内容已在别处更新，请重新加载画板后再试",
	}
}

func snapshotIDForRevision(rev int64) string {
	return "rev-" + strconv.FormatInt(rev, 10)
}

func parseSnapshotRevision(snapshotID string) (int64, bool) {
	trimmed := strings.TrimSpace(snapshotID)
	trimmed = strings.TrimPrefix(trimmed, "rev-")
	if trimmed == "" {
		return 0, false
	}
	rev, err := strconv.ParseInt(trimmed, 10, 64)
	if err != nil || rev <= 0 {
		return 0, false
	}
	return rev, true
}

func extractWorkspaceProjectID(payloadJSON string) string {
	if !strings.Contains(payloadJSON, "workspaceProjectId") {
		return ""
	}
	var doc struct {
		WorkspaceProjectID string `json:"workspaceProjectId"`
	}
	if json.Unmarshal([]byte(payloadJSON), &doc) == nil {
		return strings.TrimSpace(doc.WorkspaceProjectID)
	}
	return ""
}

func (s *Service) loadArchiveMap(spaceKey string) (map[string]time.Time, error) {
	out := map[string]time.Time{}
	if s == nil || s.db == nil {
		return out, nil
	}
	var rows []model.WebCloudCanvasArchive
	if err := s.db.Where("space_key = ?", spaceKey).Find(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.CanvasID] = row.ArchivedAt
	}
	return out, nil
}

func (s *Service) hydrateRemoteResources(spaceKey, teamID, uploaderFallback string, refs []cloudsync.SyncResourceRef) error {
	if s == nil || s.db == nil || len(refs) == 0 {
		return nil
	}
	now := time.Now().UTC()
	rows := make([]model.WebCloudResource, 0, len(refs))
	for _, ref := range refs {
		rid := strings.TrimSpace(ref.ResourceID)
		sha := strings.ToLower(strings.TrimSpace(ref.SHA256))
		if rid == "" || sha == "" {
			continue
		}
		rows = append(rows, model.WebCloudResource{
			SpaceKey:       spaceKey,
			ResourceID:     rid,
			UploaderUserID: uploaderFallback,
			TeamID:         teamID,
			Kind:           ref.Kind,
			Status:         model.ResourceStatusReady,
			SHA256:         sha,
			ObjectKey:      strings.TrimSpace(ref.ObjectKey),
			MimeType:       ref.MimeType,
			Size:           ref.SizeBytes,
			Width:          ref.Width,
			Height:         ref.Height,
			DurationMs:     ref.DurationMs,
			CreatedAt:      now,
			UpdatedAt:      now,
		})
	}
	if len(rows) == 0 {
		return nil
	}
	return s.db.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "space_key"}, {Name: "resource_id"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"team_id", "kind", "status", "sha256", "object_key",
			"mime_type", "size", "width", "height", "duration_ms", "updated_at",
		}),
	}).Create(&rows).Error
}

func (s *Service) hydrateRemoteFolder(spaceKey, folderID, folderName string) {
	if s == nil || s.db == nil || strings.TrimSpace(folderID) == "" {
		return
	}
	cleanName := strings.TrimSpace(folderName)
	if cleanName == "" {
		cleanName = "未命名文件夹"
	}
	now := time.Now().UTC()
	row := model.WebCloudCanvasFolder{
		SpaceKey:  spaceKey,
		FolderID:  strings.TrimSpace(folderID),
		Name:      cleanName,
		CreatedAt: now,
		UpdatedAt: now,
	}
	_ = s.db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "space_key"}, {Name: "folder_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"name", "updated_at"}),
	}).Create(&row).Error
}

func (s *Service) projectFromDetail(spaceKey, userID, teamID string, detail cloudsync.CloudCanvasDetail, archivedAt *time.Time) (*model.CanvasProject, error) {
	if !s.isCanvasHydrated(spaceKey, detail.CanvasID, detail.CloudRevision) {
		if err := s.hydrateRemoteResources(spaceKey, teamID, userID, detail.Resources); err != nil {
			return nil, err
		}
		s.hydrateRemoteFolder(spaceKey, detail.FolderID, detail.FolderName)
		s.cacheDrawings(spaceKey, detail.CanvasID, detail.CloudRevision, detail.Drawings)
		s.markCanvasHydrated(spaceKey, detail.CanvasID, detail.CloudRevision)
	}

	normalizedPayload := cloudsync.NormalizeRemotePayloadFolder(detail.PayloadJSON, detail.FolderID, detail.FolderName)
	folderID, _ := cloudsync.ExtractFolderMetaFromPayload(normalizedPayload, detail.FolderID, detail.FolderName)
	createdAt := detail.CreatedAt.Time
	updatedAt := detail.UpdatedAt.Time
	if updatedAt.IsZero() {
		updatedAt = time.Now().UTC()
	}
	if createdAt.IsZero() {
		createdAt = updatedAt
	}
	project := &model.CanvasProject{
		ID:              detail.CanvasID,
		UserID:          userID,
		ProjectID:       extractWorkspaceProjectID(normalizedPayload),
		LibraryFolderID: folderID,
		Title:           detail.Title,
		PayloadJSON:     normalizedPayload,
		Revision:        detail.CloudRevision,
		ArchivedAt:      archivedAt,
		CreatedAt:       createdAt,
		UpdatedAt:       updatedAt,
	}
	return project, nil
}

func (s *Service) ListCanvasSummaries(ctx context.Context, userID string) ([]canvas.UserDataSummary, error) {
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	remote, err := s.client.ListCanvasesWithOptions(ctx, cred, false)
	if err != nil {
		return nil, err
	}
	archives, err := s.loadArchiveMap(spaceKey)
	if err != nil {
		return nil, err
	}
	sort.Slice(remote, func(i, j int) bool {
		return remote[i].UpdatedAt.Time.After(remote[j].UpdatedAt.Time)
	})
	out := make([]canvas.UserDataSummary, 0, len(remote))
	for _, item := range remote {
		if item.Deleted {
			continue
		}
		var archPtr *time.Time
		if ts, ok := archives[item.CanvasID]; ok {
			copied := ts
			archPtr = &copied
		}
		out = append(out, canvas.UserDataSummary{
			ID:         item.CanvasID,
			FolderID:   strings.TrimSpace(item.FolderID),
			Title:      item.Title,
			Revision:   item.CloudRevision,
			ArchivedAt: archPtr,
			CreatedAt:  item.CreatedAt.Time,
			UpdatedAt:  item.UpdatedAt.Time,
		})
	}
	return out, nil
}

func (s *Service) ListCanvasesPage(ctx context.Context, userID string, page, pageSize int, projectID, search, sortMode, archived string) (canvas.CanvasLibraryPage, error) {
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return canvas.CanvasLibraryPage{}, err
	}
	remote, err := s.client.ListCanvasesWithOptions(ctx, cred, false)
	if err != nil {
		return canvas.CanvasLibraryPage{}, err
	}
	archives, err := s.loadArchiveMap(spaceKey)
	if err != nil {
		return canvas.CanvasLibraryPage{}, err
	}
	cleanQuery := strings.ToLower(strings.TrimSpace(search))
	cleanArchived := strings.ToLower(strings.TrimSpace(archived))
	if cleanArchived == "" {
		cleanArchived = "all"
	}

	filtered := make([]cloudsync.CloudCanvasSummary, 0, len(remote))
	for _, item := range remote {
		if item.Deleted {
			continue
		}
		_, isArchived := archives[item.CanvasID]
		if cleanArchived == "active" && isArchived {
			continue
		}
		if cleanArchived == "archived" && !isArchived {
			continue
		}
		if cleanQuery != "" {
			if !strings.Contains(strings.ToLower(item.Title), cleanQuery) &&
				!strings.Contains(strings.ToLower(item.FolderName), cleanQuery) &&
				!strings.Contains(strings.ToLower(item.CanvasID), cleanQuery) {
				continue
			}
		}
		filtered = append(filtered, item)
	}

	switch strings.ToLower(strings.TrimSpace(sortMode)) {
	case "updated_asc":
		sort.Slice(filtered, func(i, j int) bool {
			return filtered[i].UpdatedAt.Time.Before(filtered[j].UpdatedAt.Time)
		})
	case "created_desc":
		sort.Slice(filtered, func(i, j int) bool {
			return filtered[i].CreatedAt.Time.After(filtered[j].CreatedAt.Time)
		})
	case "title_asc":
		sort.Slice(filtered, func(i, j int) bool {
			return strings.ToLower(filtered[i].Title) < strings.ToLower(filtered[j].Title)
		})
	default:
		sort.Slice(filtered, func(i, j int) bool {
			return filtered[i].UpdatedAt.Time.After(filtered[j].UpdatedAt.Time)
		})
	}

	fetchSummary := func(sum cloudsync.CloudCanvasSummary) canvas.CanvasLibrarySummary {
		var archPtr *time.Time
		if ts, ok := archives[sum.CanvasID]; ok {
			copied := ts
			archPtr = &copied
		}
		detail, getErr := s.getCanvasCachedAtLeast(ctx, cred, spaceKey, sum.CanvasID, sum.CloudRevision)
		if getErr == nil && !detail.Deleted {
			if proj, projErr := s.projectFromDetail(spaceKey, userID, cred.TeamID, detail, archPtr); projErr == nil {
				return canvas.BuildCanvasLibrarySummary(*proj)
			}
		}
		return canvas.CanvasLibrarySummary{
			ID:           sum.CanvasID,
			FolderID:     strings.TrimSpace(sum.FolderID),
			Title:        sum.Title,
			Revision:     sum.CloudRevision,
			ArchivedAt:   archPtr,
			CreatedAt:    sum.CreatedAt.Time,
			UpdatedAt:    sum.UpdatedAt.Time,
			PreviewNodes: []map[string]any{},
		}
	}

	fetchSummaries := func(items []cloudsync.CloudCanvasSummary) []canvas.CanvasLibrarySummary {
		out := make([]canvas.CanvasLibrarySummary, len(items))
		var wg sync.WaitGroup
		sem := make(chan struct{}, 4)
		for i, item := range items {
			wg.Add(1)
			go func(idx int, sum cloudsync.CloudCanvasSummary) {
				defer wg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()
				out[idx] = fetchSummary(sum)
			}(i, item)
		}
		wg.Wait()
		return out
	}

	cleanProjectID := strings.TrimSpace(projectID)
	if cleanProjectID != "" {
		allSummaries := fetchSummaries(filtered)
		matched := make([]canvas.CanvasLibrarySummary, 0, len(allSummaries))
		for _, item := range allSummaries {
			if item.WorkspaceProjectID == cleanProjectID || item.ProjectID == cleanProjectID {
				matched = append(matched, item)
			}
		}
		total := int64(len(matched))
		start := (page - 1) * pageSize
		if start >= len(matched) {
			return canvas.CanvasLibraryPage{
				Projects: []canvas.CanvasLibrarySummary{},
				Page:     page,
				PageSize: pageSize,
				Total:    total,
				HasMore:  false,
			}, nil
		}
		end := min(start+pageSize, len(matched))
		return canvas.CanvasLibraryPage{
			Projects: matched[start:end],
			Page:     page,
			PageSize: pageSize,
			Total:    total,
			HasMore:  int64(page)*int64(pageSize) < total,
		}, nil
	}

	total := int64(len(filtered))
	start := (page - 1) * pageSize
	if start >= len(filtered) {
		return canvas.CanvasLibraryPage{
			Projects: []canvas.CanvasLibrarySummary{},
			Page:     page,
			PageSize: pageSize,
			Total:    total,
			HasMore:  false,
		}, nil
	}
	end := min(start+pageSize, len(filtered))
	summaries := fetchSummaries(filtered[start:end])

	return canvas.CanvasLibraryPage{
		Projects: summaries,
		Page:     page,
		PageSize: pageSize,
		Total:    total,
		HasMore:  int64(page)*int64(pageSize) < total,
	}, nil
}

func (s *Service) GetCanvasProject(ctx context.Context, userID, canvasID string) (*model.CanvasProject, error) {
	cleanID := strings.TrimSpace(canvasID)
	if cleanID == "" {
		return nil, gorm.ErrRecordNotFound
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	detail, err := s.getCanvasCached(ctx, cred, spaceKey, cleanID)
	if err != nil {
		if isCloudNotFoundError(err) {
			return nil, gorm.ErrRecordNotFound
		}
		return nil, err
	}
	if detail.Deleted {
		return nil, gorm.ErrRecordNotFound
	}
	archives, err := s.loadArchiveMap(spaceKey)
	if err != nil {
		return nil, err
	}
	var archPtr *time.Time
	if ts, ok := archives[cleanID]; ok {
		copied := ts
		archPtr = &copied
	}
	return s.projectFromDetail(spaceKey, userID, cred.TeamID, detail, archPtr)
}

func (s *Service) GetCanvasRevision(ctx context.Context, userID, canvasID string) (int64, error) {
	cleanID := strings.TrimSpace(canvasID)
	if cleanID == "" {
		return 0, gorm.ErrRecordNotFound
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return 0, err
	}
	detail, err := s.getCanvasCached(ctx, cred, spaceKey, cleanID)
	if err != nil {
		if isCloudNotFoundError(err) {
			return 0, gorm.ErrRecordNotFound
		}
		return 0, mapCloudSyncError(err)
	}
	if detail.Deleted {
		return 0, gorm.ErrRecordNotFound
	}
	s.cacheDrawings(spaceKey, cleanID, detail.CloudRevision, detail.Drawings)
	return detail.CloudRevision, nil
}

func (s *Service) resolveSpaceFolder(spaceKey, folderID string) *model.CanvasLibraryFolder {
	cleanID := strings.TrimSpace(folderID)
	if s == nil || s.db == nil || cleanID == "" {
		return nil
	}
	var row model.WebCloudCanvasFolder
	if err := s.db.Where("space_key = ? AND folder_id = ?", spaceKey, cleanID).First(&row).Error; err != nil {
		return nil
	}
	return &model.CanvasLibraryFolder{
		ID:              row.FolderID,
		Name:            row.Name,
		CoverResourceID: row.CoverResourceID,
		CreatedAt:       row.CreatedAt,
		UpdatedAt:       row.UpdatedAt,
	}
}

func (s *Service) buildSyncResourceRefs(spaceKey, payloadJSON string, drawings []cloudsync.SyncDrawingRef, folder *model.CanvasLibraryFolder) ([]cloudsync.SyncResourceRef, error) {
	refSet := map[string]struct{}{}
	if err := assets.CollectOwnedDocumentReferences(payloadJSON, refSet); err != nil {
		return nil, err
	}
	for _, d := range drawings {
		if id := strings.TrimSpace(d.PreviewResourceID); id != "" {
			refSet[id] = struct{}{}
		}
		if id := strings.TrimSpace(d.RenderResourceID); id != "" {
			refSet[id] = struct{}{}
		}
	}
	if folder != nil && strings.TrimSpace(folder.CoverResourceID) != "" {
		refSet[strings.TrimSpace(folder.CoverResourceID)] = struct{}{}
	}
	ids := assets.SortedIDs(refSet)
	if len(ids) == 0 {
		return []cloudsync.SyncResourceRef{}, nil
	}
	if s.db == nil {
		return nil, canvasAssetChangedError()
	}
	var rows []model.WebCloudResource
	if err := s.db.Where("space_key = ? AND resource_id IN ?", spaceKey, ids).Find(&rows).Error; err != nil {
		return nil, err
	}
	byID := make(map[string]model.WebCloudResource, len(rows))
	for _, row := range rows {
		byID[row.ResourceID] = row
	}
	refs := make([]cloudsync.SyncResourceRef, 0, len(ids))
	for _, id := range ids {
		row, ok := byID[id]
		if !ok || row.Status != model.ResourceStatusReady || strings.TrimSpace(row.SHA256) == "" {
			return nil, canvasAssetChangedError()
		}
		refs = append(refs, cloudsync.SyncResourceRef{
			ResourceID: row.ResourceID,
			SHA256:     row.SHA256,
			SizeBytes:  row.Size,
			MimeType:   row.MimeType,
			Kind:       row.Kind,
			Width:      row.Width,
			Height:     row.Height,
			DurationMs: row.DurationMs,
			ObjectKey:  row.ObjectKey,
		})
	}
	return refs, nil
}

func (s *Service) PutCanvasProject(ctx context.Context, userID string, project *model.CanvasProject, expectedRevision int64, allowReviveDeleted bool) (canvas.UserDataSummary, error) {
	if project == nil || strings.TrimSpace(project.ID) == "" {
		return canvas.UserDataSummary{}, kernel.BadAuthRequest("缺少画布 ID")
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return canvas.UserDataSummary{}, err
	}
	folderID := strings.TrimSpace(project.LibraryFolderID)
	folder := s.resolveSpaceFolder(spaceKey, folderID)
	wirePayload := cloudsync.BuildSyncPayload(project.PayloadJSON, folderID, folder)

	baseRev := expectedRevision
	drawings, cached := s.getCachedDrawings(spaceKey, project.ID, expectedRevision)
	if allowReviveDeleted {
		existing, getErr := s.client.GetCanvasWithOptions(ctx, cred, project.ID, true)
		if getErr != nil {
			if !(isCloudNotFoundError(getErr) && expectedRevision == 0) {
				return canvas.UserDataSummary{}, mapCloudSyncError(getErr)
			}
		} else {
			if existing.Deleted {
				baseRev = 0
			}
			if !cached {
				drawings = existing.Drawings
			}
			_ = s.hydrateRemoteResources(spaceKey, cred.TeamID, userID, existing.Resources)
		}
	} else if !cached && expectedRevision > 0 {
		existing, getErr := s.client.GetCanvas(ctx, cred, project.ID)
		if getErr != nil {
			return canvas.UserDataSummary{}, mapCloudSyncError(getErr)
		}
		if existing.Deleted {
			return canvas.UserDataSummary{}, gorm.ErrRecordNotFound
		}
		drawings = existing.Drawings
		_ = s.hydrateRemoteResources(spaceKey, cred.TeamID, userID, existing.Resources)
	}
	if drawings == nil {
		drawings = []cloudsync.SyncDrawingRef{}
	}

	refs, err := s.buildSyncResourceRefs(spaceKey, wirePayload, drawings, folder)
	if err != nil {
		return canvas.UserDataSummary{}, err
	}

	var folderIDPtr, folderNamePtr *string
	folderIDVal := folderID
	folderIDPtr = &folderIDVal
	if folder != nil {
		nameVal := folder.Name
		folderNamePtr = &nameVal
	} else if folderID == "" {
		empty := ""
		folderNamePtr = &empty
	}

	putResp, err := s.client.PutCanvas(ctx, cred, project.ID, cloudsync.PutCanvasRequest{
		BaseRevision: baseRev,
		Title:        project.Title,
		FolderID:     folderIDPtr,
		FolderName:   folderNamePtr,
		PayloadJSON:  wirePayload,
		Drawings:     drawings,
		Resources:    refs,
		DeviceName:   s.deviceName,
	})
	if err != nil {
		s.invalidateCanvasCache(spaceKey, project.ID)
		var conflict *cloudsync.ConflictError
		if errors.As(err, &conflict) {
			return canvas.UserDataSummary{}, canvasRevisionConflictError()
		}
		return canvas.UserDataSummary{}, err
	}

	s.cacheDrawings(spaceKey, project.ID, putResp.CloudRevision, drawings)
	updatedAt := putResp.UpdatedAt.Time
	if updatedAt.IsZero() {
		updatedAt = project.UpdatedAt
	}
	createdAt := project.CreatedAt
	if createdAt.IsZero() {
		createdAt = updatedAt
	}
	folderNameStr := ""
	if folderNamePtr != nil {
		folderNameStr = *folderNamePtr
	}
	s.putCanvasCache(spaceKey, cloudsync.CloudCanvasDetail{
		CanvasID:      project.ID,
		Title:         project.Title,
		FolderID:      folderID,
		FolderName:    folderNameStr,
		CloudRevision: putResp.CloudRevision,
		PayloadJSON:   wirePayload,
		Drawings:      drawings,
		Resources:     refs,
		CreatedAt:     cloudsync.FlexTime{Time: createdAt},
		UpdatedAt:     cloudsync.FlexTime{Time: updatedAt},
	}, true)
	archives, _ := s.loadArchiveMap(spaceKey)
	var archPtr *time.Time
	if ts, ok := archives[project.ID]; ok {
		copied := ts
		archPtr = &copied
	}
	s.emitCanvasChanged(userID, project.ID, putResp.CloudRevision)
	return canvas.UserDataSummary{
		ID:         project.ID,
		FolderID:   folderID,
		Title:      project.Title,
		Revision:   putResp.CloudRevision,
		ArchivedAt: archPtr,
		CreatedAt:  createdAt,
		UpdatedAt:  updatedAt,
	}, nil
}

func (s *Service) SetCanvasArchived(ctx context.Context, userID, canvasID string, archived bool) (canvas.UserDataSummary, []string, error) {
	cleanID := strings.TrimSpace(canvasID)
	if cleanID == "" {
		return canvas.UserDataSummary{}, nil, kernel.BadAuthRequest("缺少画布 ID")
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return canvas.UserDataSummary{}, nil, err
	}
	detail, err := s.getCanvasCached(ctx, cred, spaceKey, cleanID)
	if err != nil {
		if isCloudNotFoundError(err) {
			return canvas.UserDataSummary{}, nil, kernel.NotFound("画布不存在或无权访问")
		}
		return canvas.UserDataSummary{}, nil, err
	}
	if detail.Deleted {
		return canvas.UserDataSummary{}, nil, kernel.NotFound("画布不存在或无权访问")
	}
	var archPtr *time.Time
	if s.db != nil {
		if archived {
			now := time.Now().UTC()
			archPtr = &now
			row := model.WebCloudCanvasArchive{
				SpaceKey:   spaceKey,
				CanvasID:   cleanID,
				ArchivedAt: now,
			}
			if err := s.db.Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "space_key"}, {Name: "canvas_id"}},
				DoUpdates: clause.AssignmentColumns([]string{"archived_at"}),
			}).Create(&row).Error; err != nil {
				return canvas.UserDataSummary{}, nil, err
			}
		} else {
			if err := s.db.Where("space_key = ? AND canvas_id = ?", spaceKey, cleanID).Delete(&model.WebCloudCanvasArchive{}).Error; err != nil {
				return canvas.UserDataSummary{}, nil, err
			}
		}
	}
	return canvas.UserDataSummary{
		ID:         detail.CanvasID,
		FolderID:   strings.TrimSpace(detail.FolderID),
		Title:      detail.Title,
		Revision:   detail.CloudRevision,
		ArchivedAt: archPtr,
		CreatedAt:  detail.CreatedAt.Time,
		UpdatedAt:  detail.UpdatedAt.Time,
	}, nil, nil
}

func (s *Service) DeleteCanvasProject(ctx context.Context, userID, canvasID string) error {
	cleanID := strings.TrimSpace(canvasID)
	if cleanID == "" {
		return kernel.BadAuthRequest("缺少画布 ID")
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return err
	}
	detail, err := s.client.GetCanvas(ctx, cred, cleanID)
	if err != nil {
		if isCloudNotFoundError(err) {
			return gorm.ErrRecordNotFound
		}
		return err
	}
	if detail.Deleted {
		return gorm.ErrRecordNotFound
	}
	if err := s.client.DeleteCanvas(ctx, cred, cleanID, detail.CloudRevision); err != nil {
		s.invalidateCanvasCache(spaceKey, cleanID)
		var conflict *cloudsync.ConflictError
		if errors.As(err, &conflict) {
			return canvasRevisionConflictError()
		}
		return err
	}
	if s.db != nil {
		_ = s.db.Where("space_key = ? AND canvas_id = ?", spaceKey, cleanID).Delete(&model.WebCloudCanvasArchive{}).Error
	}
	s.invalidateCanvasDrawings(spaceKey, cleanID)
	s.invalidateCanvasCache(spaceKey, cleanID)
	return nil
}

func (s *Service) CanvasHistory(ctx context.Context, userID, canvasID string) (canvas.CanvasHistoryList, error) {
	cleanID := strings.TrimSpace(canvasID)
	if cleanID == "" {
		return canvas.CanvasHistoryList{}, kernel.BadAuthRequest("缺少画布 ID")
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return canvas.CanvasHistoryList{}, err
	}
	detail, err := s.getCanvasCached(ctx, cred, spaceKey, cleanID)
	if err != nil {
		if isCloudNotFoundError(err) {
			return canvas.CanvasHistoryList{}, kernel.NewAppError(http.StatusNotFound, "画布不存在或无权访问")
		}
		return canvas.CanvasHistoryList{}, err
	}
	if detail.Deleted {
		return canvas.CanvasHistoryList{}, kernel.NewAppError(http.StatusNotFound, "画布不存在或无权访问")
	}
	revs, err := s.client.ListRevisions(ctx, cred, cleanID, canvasHistoryLimit)
	if err != nil {
		return canvas.CanvasHistoryList{}, err
	}
	snapshots := make([]model.CanvasSnapshot, 0, len(revs))
	for _, r := range revs {
		reason := strings.TrimSpace(r.Summary)
		if reason == "" {
			reason = "cloud"
		}
		snapshots = append(snapshots, model.CanvasSnapshot{
			ID:               snapshotIDForRevision(r.CloudRevision),
			UserID:           userID,
			CanvasID:         cleanID,
			Revision:         r.CloudRevision,
			Title:            r.Title,
			Reason:           reason,
			ContentUpdatedAt: r.CreatedAt.Time,
			CreatedAt:        r.CreatedAt.Time,
		})
	}
	return canvas.CanvasHistoryList{
		Snapshots:       snapshots,
		CurrentRevision: detail.CloudRevision,
	}, nil
}

func (s *Service) CanvasHistorySnapshot(ctx context.Context, userID, canvasID, snapshotID string) (*model.CanvasSnapshot, error) {
	cleanID := strings.TrimSpace(canvasID)
	rev, ok := parseSnapshotRevision(snapshotID)
	if cleanID == "" || !ok {
		return nil, kernel.NewAppError(http.StatusNotFound, "历史版本不存在或已过期，请刷新历史列表")
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	detail, err := s.client.GetRevision(ctx, cred, cleanID, rev)
	if err != nil {
		if isCloudNotFoundError(err) {
			return nil, kernel.NewAppError(http.StatusNotFound, "历史版本不存在或已过期，请刷新历史列表")
		}
		return nil, err
	}
	if err := s.hydrateRemoteResources(spaceKey, cred.TeamID, userID, detail.Resources); err != nil {
		return nil, err
	}
	normalized := cloudsync.NormalizeRemotePayloadFolder(detail.PayloadJSON, detail.FolderID, detail.FolderName)
	reason := strings.TrimSpace(detail.Summary)
	if reason == "" {
		reason = "cloud"
	}
	return &model.CanvasSnapshot{
		ID:               snapshotIDForRevision(detail.CloudRevision),
		UserID:           userID,
		CanvasID:         cleanID,
		Revision:         detail.CloudRevision,
		Title:            detail.Title,
		PayloadBytes:     len(normalized),
		PayloadJSON:      normalized,
		Reason:           reason,
		ContentUpdatedAt: detail.CreatedAt.Time,
		CreatedAt:        detail.CreatedAt.Time,
	}, nil
}

func (s *Service) RestoreCanvasHistory(ctx context.Context, userID, canvasID, snapshotID string, expectedRevision int64) (canvas.UserDataSummary, error) {
	cleanID := strings.TrimSpace(canvasID)
	targetRev, ok := parseSnapshotRevision(snapshotID)
	if cleanID == "" || !ok {
		return canvas.UserDataSummary{}, kernel.NewAppError(http.StatusNotFound, "历史版本不存在或已过期，请刷新历史列表")
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return canvas.UserDataSummary{}, err
	}
	current, err := s.client.GetCanvas(ctx, cred, cleanID)
	if err != nil {
		return canvas.UserDataSummary{}, mapCloudSyncError(err)
	}
	if current.Deleted {
		return canvas.UserDataSummary{}, gorm.ErrRecordNotFound
	}
	revDetail, err := s.client.GetRevision(ctx, cred, cleanID, targetRev)
	if err != nil {
		if isCloudNotFoundError(err) {
			return canvas.UserDataSummary{}, kernel.NewAppError(http.StatusNotFound, "历史版本不存在或已过期，请刷新历史列表")
		}
		return canvas.UserDataSummary{}, mapCloudSyncError(err)
	}
	if err := s.hydrateRemoteResources(spaceKey, cred.TeamID, userID, revDetail.Resources); err != nil {
		return canvas.UserDataSummary{}, err
	}
	s.hydrateRemoteFolder(spaceKey, revDetail.FolderID, revDetail.FolderName)

	restoredPayload := normalizeRestoredPayload(cleanID, expectedRevision, current, revDetail.PayloadJSON)
	wirePayload := cloudsync.BuildSyncPayload(restoredPayload, revDetail.FolderID, s.resolveSpaceFolder(spaceKey, revDetail.FolderID))

	putResp, err := s.client.PutCanvas(ctx, cred, cleanID, cloudsync.PutCanvasRequest{
		BaseRevision:        expectedRevision,
		RestoreFromRevision: targetRev,
		Title:               revDetail.Title,
		FolderID:            &revDetail.FolderID,
		FolderName:          &revDetail.FolderName,
		PayloadJSON:         wirePayload,
		Drawings:            revDetail.Drawings,
		Resources:           revDetail.Resources,
		DeviceName:          s.deviceName,
		Summary:             "restore:" + strconv.FormatInt(targetRev, 10),
	})
	if err != nil {
		s.invalidateCanvasCache(spaceKey, cleanID)
		var conflict *cloudsync.ConflictError
		if errors.As(err, &conflict) {
			return canvas.UserDataSummary{}, canvasRevisionConflictError()
		}
		return canvas.UserDataSummary{}, mapCloudSyncError(err)
	}
	s.invalidateCanvasCache(spaceKey, cleanID)
	s.cacheDrawings(spaceKey, cleanID, putResp.CloudRevision, revDetail.Drawings)
	archives, _ := s.loadArchiveMap(spaceKey)
	var archPtr *time.Time
	if ts, ok := archives[cleanID]; ok {
		copied := ts
		archPtr = &copied
	}
	createdAt := current.CreatedAt.Time
	if createdAt.IsZero() {
		createdAt = putResp.UpdatedAt.Time
	}
	s.emitCanvasChanged(userID, cleanID, putResp.CloudRevision)
	return canvas.UserDataSummary{
		ID:         cleanID,
		FolderID:   strings.TrimSpace(revDetail.FolderID),
		Title:      revDetail.Title,
		Revision:   putResp.CloudRevision,
		ArchivedAt: archPtr,
		CreatedAt:  createdAt,
		UpdatedAt:  putResp.UpdatedAt.Time,
	}, nil
}

func normalizeRestoredPayload(canvasID string, expectedRevision int64, current cloudsync.CloudCanvasDetail, rawPayload string) string {
	var revDoc map[string]any
	if err := json.Unmarshal([]byte(rawPayload), &revDoc); err != nil || revDoc == nil {
		return rawPayload
	}
	revDoc["id"] = canvasID
	revDoc["revision"] = expectedRevision

	var currentDoc map[string]any
	if json.Unmarshal([]byte(current.PayloadJSON), &currentDoc) == nil && currentDoc != nil {
		if rawCreated, ok := currentDoc["createdAt"]; ok {
			if str, ok := rawCreated.(string); ok && strings.TrimSpace(str) != "" {
				revDoc["createdAt"] = strings.TrimSpace(str)
			} else if !current.CreatedAt.Time.IsZero() {
				revDoc["createdAt"] = current.CreatedAt.Time.UTC().Format(time.RFC3339Nano)
			}
		} else if !current.CreatedAt.Time.IsZero() {
			revDoc["createdAt"] = current.CreatedAt.Time.UTC().Format(time.RFC3339Nano)
		}
		if rawProject, ok := currentDoc["projectId"]; ok {
			if str, ok := rawProject.(string); ok && strings.TrimSpace(str) != "" {
				revDoc["projectId"] = strings.TrimSpace(str)
			} else {
				delete(revDoc, "projectId")
			}
		} else {
			delete(revDoc, "projectId")
		}
	} else if !current.CreatedAt.Time.IsZero() {
		revDoc["createdAt"] = current.CreatedAt.Time.UTC().Format(time.RFC3339Nano)
	}
	encoded, err := json.Marshal(revDoc)
	if err != nil {
		return rawPayload
	}
	return string(encoded)
}

// RequireTaskScopeActive validates non-empty canvas or active business project
// scope outside any local database transaction, preserving auth/transient errors.
func (s *Service) RequireTaskScopeActive(ctx context.Context, userID, canvasOrProjectID string) error {
	cleanID := strings.TrimSpace(canvasOrProjectID)
	if cleanID == "" {
		return nil
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return err
	}
	detail, err := s.getCanvasCached(ctx, cred, spaceKey, cleanID)
	if err == nil && !detail.Deleted {
		if s.db != nil {
			var archCount int64
			if archErr := s.db.Model(&model.WebCloudCanvasArchive{}).
				Where("space_key = ? AND canvas_id = ?", spaceKey, cleanID).
				Count(&archCount).Error; archErr != nil {
				return archErr
			}
			if archCount > 0 {
				return repository.ErrTaskScopeArchived
			}
		}
		return nil
	}
	if err != nil && !isCloudNotFoundError(err) {
		return mapCloudSyncError(err)
	}
	if s.db != nil {
		var proj model.Project
		pErr := s.db.Select("id", "status").Where("user_id = ? AND id = ?", strings.TrimSpace(userID), cleanID).First(&proj).Error
		if pErr == nil {
			if proj.Status == model.ProjectStatusArchived {
				return repository.ErrTaskScopeArchived
			}
			if proj.Status == model.ProjectStatusActive {
				return nil
			}
			return repository.ErrTaskScopeNotActive
		}
		if !errors.Is(pErr, gorm.ErrRecordNotFound) {
			return pErr
		}
	}
	return repository.ErrTaskScopeNotActive
}

// SpaceKeyForContext resolves the request's personal or Studio team space key, failing closed on auth error.
func (s *Service) SpaceKeyForContext(ctx context.Context, userID string) (string, error) {
	_, spaceKey, err := s.resolveCred(ctx, userID, "")
	return spaceKey, err
}
