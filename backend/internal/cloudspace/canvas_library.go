package cloudspace

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	localtask "infinite-canvas/backend/internal/task"
	"infinite-canvas/backend/internal/taskbinding"
)

func (s *Service) ListCanvasFolders(ctx context.Context, userID string) ([]model.CanvasLibraryFolder, error) {
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	if remote, remErr := s.client.ListCanvasesWithOptions(ctx, cred, false); remErr == nil {
		for _, item := range remote {
			if !item.Deleted && strings.TrimSpace(item.FolderID) != "" {
				s.hydrateRemoteFolder(spaceKey, item.FolderID, item.FolderName)
			}
		}
	}
	if s.db == nil {
		return []model.CanvasLibraryFolder{}, nil
	}
	var rows []model.WebCloudCanvasFolder
	if err := s.db.Where("space_key = ?", spaceKey).Order("updated_at DESC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]model.CanvasLibraryFolder, 0, len(rows))
	for _, r := range rows {
		out = append(out, model.CanvasLibraryFolder{
			ID:              r.FolderID,
			UserID:          userID,
			Name:            r.Name,
			CoverResourceID: r.CoverResourceID,
			CreatedAt:       r.CreatedAt,
			UpdatedAt:       r.UpdatedAt,
		})
	}
	return out, nil
}

func (s *Service) UpsertCanvasFolder(ctx context.Context, userID, folderID string, raw json.RawMessage) (model.CanvasLibraryFolder, error) {
	_, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return model.CanvasLibraryFolder{}, err
	}
	var payload struct {
		ID              string `json:"id"`
		Name            string `json:"name"`
		CoverResourceID string `json:"coverResourceId"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return model.CanvasLibraryFolder{}, kernel.BadAuthRequest("文件夹数据格式错误")
	}
	cleanID := strings.TrimSpace(folderID)
	if cleanID == "" {
		cleanID = strings.TrimSpace(payload.ID)
	}
	if cleanID == "" {
		cleanID = kernel.NewID()
	}
	if utf8.RuneCountInString(cleanID) > canvasFolderNameMaxRunes {
		return model.CanvasLibraryFolder{}, kernel.BadAuthRequest("文件夹 ID 无效")
	}
	if payload.ID != "" && strings.TrimSpace(payload.ID) != cleanID {
		return model.CanvasLibraryFolder{}, kernel.BadAuthRequest("文件夹 ID 与请求路径不一致")
	}
	name := strings.TrimSpace(payload.Name)
	if name == "" {
		name = "未命名文件夹"
	}
	if utf8.RuneCountInString(name) > canvasFolderNameMaxRunes {
		return model.CanvasLibraryFolder{}, kernel.BadAuthRequest("文件夹名称过长")
	}
	coverID := strings.TrimSpace(payload.CoverResourceID)
	if coverID != "" {
		if _, err := s.OwnedReadyResource(ctx, userID, coverID); err != nil {
			return model.CanvasLibraryFolder{}, kernel.BadAuthRequest("封面资源不存在或尚未就绪")
		}
	}
	now := time.Now().UTC()
	row := model.WebCloudCanvasFolder{
		SpaceKey:        spaceKey,
		FolderID:        cleanID,
		Name:            name,
		CoverResourceID: coverID,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	if s.db != nil {
		var existing model.WebCloudCanvasFolder
		if findErr := s.db.Where("space_key = ? AND folder_id = ?", spaceKey, cleanID).First(&existing).Error; findErr == nil {
			row.CreatedAt = existing.CreatedAt
		}
		if err := s.db.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "space_key"}, {Name: "folder_id"}},
			DoUpdates: clause.AssignmentColumns([]string{"name", "cover_resource_id", "updated_at"}),
		}).Create(&row).Error; err != nil {
			return model.CanvasLibraryFolder{}, err
		}
	}
	return model.CanvasLibraryFolder{
		ID:              row.FolderID,
		UserID:          userID,
		Name:            row.Name,
		CoverResourceID: row.CoverResourceID,
		CreatedAt:       row.CreatedAt,
		UpdatedAt:       row.UpdatedAt,
	}, nil
}

func (s *Service) DeleteCanvasFolder(ctx context.Context, userID, folderID string) error {
	cleanID := strings.TrimSpace(folderID)
	if cleanID == "" {
		return kernel.BadAuthRequest("文件夹 ID 无效")
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return err
	}
	remote, err := s.client.ListCanvasesWithOptions(ctx, cred, false)
	if err != nil {
		return mapCloudSyncError(err)
	}
	for _, sum := range remote {
		if sum.Deleted || strings.TrimSpace(sum.FolderID) != cleanID {
			continue
		}
		if err := s.unbindCanvasFromFolder(ctx, cred, userID, spaceKey, sum.CanvasID, cleanID); err != nil {
			return err
		}
	}
	if s.db != nil {
		res := s.db.Where("space_key = ? AND folder_id = ?", spaceKey, cleanID).Delete(&model.WebCloudCanvasFolder{})
		if res.Error != nil {
			return res.Error
		}
	}
	return nil
}

func (s *Service) unbindCanvasFromFolder(
	ctx context.Context,
	cred cloudsync.Credential,
	userID string,
	spaceKey string,
	canvasID string,
	folderID string,
) error {
	empty := ""
	for attempt := 0; attempt < 2; attempt++ {
		detail, getErr := s.client.GetCanvas(ctx, cred, canvasID)
		if getErr != nil {
			if isCloudNotFoundError(getErr) {
				return nil
			}
			return mapCloudSyncError(getErr)
		}
		if detail.Deleted || strings.TrimSpace(detail.FolderID) != folderID {
			return nil
		}
		clearedPayload := cloudsync.BuildSyncPayload(detail.PayloadJSON, "", nil)
		putResp, putErr := s.client.PutCanvas(ctx, cred, detail.CanvasID, cloudsync.PutCanvasRequest{
			BaseRevision: detail.CloudRevision,
			Title:        detail.Title,
			FolderID:     &empty,
			FolderName:   &empty,
			PayloadJSON:  clearedPayload,
			Drawings:     detail.Drawings,
			Resources:    detail.Resources,
			DeviceName:   s.deviceName,
		})
		if putErr == nil {
			s.invalidateCanvasCache(spaceKey, detail.CanvasID)
			s.cacheDrawings(spaceKey, detail.CanvasID, putResp.CloudRevision, detail.Drawings)
			s.emitCanvasChanged(userID, detail.CanvasID, putResp.CloudRevision)
			return nil
		}
		s.invalidateCanvasCache(spaceKey, detail.CanvasID)
		var conflict *cloudsync.ConflictError
		if errors.As(putErr, &conflict) && attempt == 0 {
			continue
		}
		return mapCloudSyncError(putErr)
	}
	return nil
}

func drawingRefToDocument(ref cloudsync.SyncDrawingRef, includeSnapshot bool, now time.Time) canvas.CanvasDrawingDocument {
	doc := canvas.CanvasDrawingDocument{
		DrawingID:         ref.DrawingID,
		Engine:            ref.Engine,
		Revision:          ref.Revision,
		ShapeCount:        ref.ShapeCount,
		PageCount:         ref.PageCount,
		PreviewResourceID: ref.PreviewResourceID,
		CreatedAt:         now,
		UpdatedAt:         now,
	}
	if includeSnapshot {
		snap := strings.TrimSpace(ref.SnapshotJSON)
		if snap == "" {
			snap = "{}"
		}
		doc.Snapshot = json.RawMessage(snap)
	}
	if ref.RenderResourceID != "" || ref.RenderPageID != "" || ref.RenderStorageKey != "" {
		doc.Render = &canvas.CanvasDrawingRender{
			ResourceID: ref.RenderResourceID,
			PageID:     ref.RenderPageID,
			Width:      ref.RenderWidth,
			Height:     ref.RenderHeight,
			MimeType:   ref.RenderMimeType,
			Background: ref.RenderBackground,
			StorageKey: ref.RenderStorageKey,
		}
	}
	return doc
}

func (s *Service) ListCanvasDrawings(ctx context.Context, userID, canvasID string) ([]canvas.CanvasDrawingDocument, error) {
	cleanID := strings.TrimSpace(canvasID)
	if cleanID == "" {
		return nil, kernel.BadAuthRequest("画布 ID 无效")
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	detail, err := s.getCanvasCached(ctx, cred, spaceKey, cleanID)
	if err != nil {
		if isCloudNotFoundError(err) {
			return nil, kernel.NotFound("画布不存在或无权访问")
		}
		return nil, err
	}
	if detail.Deleted {
		return nil, kernel.NotFound("画布不存在或无权访问")
	}
	s.cacheDrawings(spaceKey, cleanID, detail.CloudRevision, detail.Drawings)
	out := make([]canvas.CanvasDrawingDocument, 0, len(detail.Drawings))
	for _, ref := range detail.Drawings {
		out = append(out, drawingRefToDocument(ref, false, detail.UpdatedAt.Time))
	}
	return out, nil
}

func (s *Service) GetCanvasDrawing(ctx context.Context, userID, canvasID, drawingID string) (canvas.CanvasDrawingDocument, error) {
	cleanCanvas := strings.TrimSpace(canvasID)
	cleanDrawing := strings.TrimSpace(drawingID)
	if cleanCanvas == "" || cleanDrawing == "" {
		return canvas.CanvasDrawingDocument{}, kernel.BadAuthRequest("画板 ID 无效")
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return canvas.CanvasDrawingDocument{}, err
	}
	detail, err := s.getCanvasCached(ctx, cred, spaceKey, cleanCanvas)
	if err != nil {
		if isCloudNotFoundError(err) {
			return canvas.CanvasDrawingDocument{}, kernel.NotFound("画布不存在或无权访问")
		}
		return canvas.CanvasDrawingDocument{}, err
	}
	if detail.Deleted {
		return canvas.CanvasDrawingDocument{}, kernel.NotFound("画布不存在或无权访问")
	}
	if !s.isCanvasHydrated(spaceKey, cleanCanvas, detail.CloudRevision) {
		hydrateErr := s.hydrateRemoteResources(spaceKey, cred.TeamID, userID, detail.Resources)
		s.cacheDrawings(spaceKey, cleanCanvas, detail.CloudRevision, detail.Drawings)
		if hydrateErr == nil {
			s.markCanvasHydrated(spaceKey, cleanCanvas, detail.CloudRevision)
		}
	}
	for _, ref := range detail.Drawings {
		if ref.DrawingID == cleanDrawing {
			return drawingRefToDocument(ref, true, detail.UpdatedAt.Time), nil
		}
	}
	return canvas.CanvasDrawingDocument{}, kernel.NotFound("画板不存在")
}

func (s *Service) UpsertCanvasDrawing(ctx context.Context, userID, canvasID, drawingID string, raw json.RawMessage) (canvas.CanvasDrawingDocument, error) {
	cleanCanvas := strings.TrimSpace(canvasID)
	cleanDrawing := strings.TrimSpace(drawingID)
	if cleanCanvas == "" || cleanDrawing == "" || utf8.RuneCountInString(cleanDrawing) > canvasDrawingIDMaxRunes {
		return canvas.CanvasDrawingDocument{}, kernel.BadAuthRequest("画板 ID 无效")
	}
	var payload struct {
		DrawingID         string                      `json:"drawingId"`
		Engine            string                      `json:"engine"`
		Revision          *int64                      `json:"revision"`
		Snapshot          json.RawMessage             `json:"snapshot"`
		ShapeCount        int                         `json:"shapeCount"`
		PageCount         int                         `json:"pageCount"`
		PreviewResourceID string                      `json:"previewResourceId"`
		Render            *canvas.CanvasDrawingRender `json:"render"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return canvas.CanvasDrawingDocument{}, kernel.BadAuthRequest("画板数据格式错误")
	}
	if payload.DrawingID != "" && strings.TrimSpace(payload.DrawingID) != cleanDrawing {
		return canvas.CanvasDrawingDocument{}, kernel.BadAuthRequest("画板 ID 与请求路径不一致")
	}
	if payload.Revision == nil {
		return canvas.CanvasDrawingDocument{}, kernel.NewAppError(http.StatusPreconditionRequired, "缺少画板版本，请保留本地草稿后重新加载")
	}
	engine := strings.TrimSpace(payload.Engine)
	if engine == "" {
		engine = "excalidraw"
	}
	if engine != "sketch" && engine != "excalidraw" {
		return canvas.CanvasDrawingDocument{}, kernel.BadAuthRequest("画板引擎无效，可用值：sketch、excalidraw")
	}
	snapshot := payload.Snapshot
	if len(snapshot) == 0 {
		snapshot = json.RawMessage(`{}`)
	}
	if !json.Valid(snapshot) {
		return canvas.CanvasDrawingDocument{}, kernel.BadAuthRequest("画板数据格式错误")
	}
	previewID := strings.TrimSpace(payload.PreviewResourceID)
	renderID := ""
	if payload.Render != nil {
		renderID = strings.TrimSpace(payload.Render.ResourceID)
		if payload.Render.Background != "" && payload.Render.Background != "white" {
			return canvas.CanvasDrawingDocument{}, kernel.BadAuthRequest("画板成品背景无效")
		}
	}
	if previewID != "" {
		if _, err := s.OwnedReadyResource(ctx, userID, previewID); err != nil {
			return canvas.CanvasDrawingDocument{}, kernel.BadAuthRequest("画板预览资源不存在或尚未就绪")
		}
	}
	if renderID != "" {
		if _, err := s.OwnedReadyResource(ctx, userID, renderID); err != nil {
			return canvas.CanvasDrawingDocument{}, kernel.BadAuthRequest("画板成品资源不存在或尚未就绪")
		}
	}

	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return canvas.CanvasDrawingDocument{}, err
	}
	detail, err := s.client.GetCanvas(ctx, cred, cleanCanvas)
	if err != nil {
		if isCloudNotFoundError(err) {
			return canvas.CanvasDrawingDocument{}, kernel.NotFound("画布不存在或无权访问")
		}
		return canvas.CanvasDrawingDocument{}, err
	}
	if detail.Deleted {
		return canvas.CanvasDrawingDocument{}, kernel.NotFound("画布不存在或无权访问")
	}
	_ = s.hydrateRemoteResources(spaceKey, cred.TeamID, userID, detail.Resources)

	pageCount := payload.PageCount
	if pageCount <= 0 {
		pageCount = 1
	} else if pageCount > 1 {
		pageCount = 1
	}

	updatedRef := cloudsync.SyncDrawingRef{
		DrawingID:         cleanDrawing,
		Engine:            engine,
		Revision:          *payload.Revision + 1,
		SnapshotJSON:      string(snapshot),
		ShapeCount:        payload.ShapeCount,
		PageCount:         pageCount,
		PreviewResourceID: previewID,
	}
	if payload.Render != nil {
		updatedRef.RenderResourceID = renderID
		updatedRef.RenderPageID = strings.TrimSpace(payload.Render.PageID)
		updatedRef.RenderWidth = payload.Render.Width
		updatedRef.RenderHeight = payload.Render.Height
		updatedRef.RenderMimeType = strings.TrimSpace(payload.Render.MimeType)
		updatedRef.RenderBackground = strings.TrimSpace(payload.Render.Background)
		updatedRef.RenderStorageKey = strings.TrimSpace(payload.Render.StorageKey)
	}

	foundIdx := -1
	nextDrawings := make([]cloudsync.SyncDrawingRef, len(detail.Drawings))
	copy(nextDrawings, detail.Drawings)
	for i, existing := range nextDrawings {
		if existing.DrawingID != cleanDrawing {
			continue
		}
		foundIdx = i
		if *payload.Revision != existing.Revision {
			return canvas.CanvasDrawingDocument{}, drawingRevisionConflictError()
		}
		if payload.Render == nil {
			updatedRef.RenderResourceID = existing.RenderResourceID
			updatedRef.RenderPageID = existing.RenderPageID
			updatedRef.RenderWidth = existing.RenderWidth
			updatedRef.RenderHeight = existing.RenderHeight
			updatedRef.RenderMimeType = existing.RenderMimeType
			updatedRef.RenderBackground = existing.RenderBackground
			updatedRef.RenderStorageKey = existing.RenderStorageKey
		}
		break
	}
	if foundIdx < 0 && *payload.Revision != 0 {
		return canvas.CanvasDrawingDocument{}, kernel.NewAppError(http.StatusConflict, "画板尚不存在，首次保存请传 revision: 0")
	}
	if foundIdx >= 0 {
		nextDrawings[foundIdx] = updatedRef
	} else {
		nextDrawings = append(nextDrawings, updatedRef)
	}

	folderID := strings.TrimSpace(detail.FolderID)
	folder := s.resolveSpaceFolder(spaceKey, folderID)
	refs, err := s.buildSyncResourceRefs(spaceKey, detail.PayloadJSON, nextDrawings, folder)
	if err != nil {
		return canvas.CanvasDrawingDocument{}, err
	}
	putResp, err := s.client.PutCanvas(ctx, cred, cleanCanvas, cloudsync.PutCanvasRequest{
		BaseRevision: detail.CloudRevision,
		Title:        detail.Title,
		FolderID:     &folderID,
		PayloadJSON:  detail.PayloadJSON,
		Drawings:     nextDrawings,
		Resources:    refs,
		DeviceName:   s.deviceName,
	})
	if err != nil {
		s.invalidateCanvasCache(spaceKey, cleanCanvas)
		var conflict *cloudsync.ConflictError
		if errors.As(err, &conflict) {
			return canvas.CanvasDrawingDocument{}, canvasRevisionConflictError()
		}
		return canvas.CanvasDrawingDocument{}, err
	}
	s.invalidateCanvasCache(spaceKey, cleanCanvas)
	s.cacheDrawings(spaceKey, cleanCanvas, putResp.CloudRevision, nextDrawings)
	s.emitCanvasChanged(userID, cleanCanvas, putResp.CloudRevision)
	return drawingRefToDocument(updatedRef, true, putResp.UpdatedAt.Time), nil
}

func (s *Service) DeleteCanvasDrawing(ctx context.Context, userID, canvasID, drawingID string) error {
	cleanCanvas := strings.TrimSpace(canvasID)
	cleanDrawing := strings.TrimSpace(drawingID)
	if cleanCanvas == "" || cleanDrawing == "" {
		return kernel.BadAuthRequest("画板 ID 无效")
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return err
	}
	detail, err := s.client.GetCanvas(ctx, cred, cleanCanvas)
	if err != nil {
		if isCloudNotFoundError(err) {
			return kernel.NotFound("画布不存在或无权访问")
		}
		return err
	}
	if detail.Deleted {
		return kernel.NotFound("画布不存在或无权访问")
	}
	_ = s.hydrateRemoteResources(spaceKey, cred.TeamID, userID, detail.Resources)

	nextDrawings := make([]cloudsync.SyncDrawingRef, 0, len(detail.Drawings))
	found := false
	for _, ref := range detail.Drawings {
		if ref.DrawingID == cleanDrawing {
			found = true
			continue
		}
		nextDrawings = append(nextDrawings, ref)
	}
	if !found {
		return kernel.NotFound("画板不存在")
	}
	folderID := strings.TrimSpace(detail.FolderID)
	folder := s.resolveSpaceFolder(spaceKey, folderID)
	refs, err := s.buildSyncResourceRefs(spaceKey, detail.PayloadJSON, nextDrawings, folder)
	if err != nil {
		return err
	}
	putResp, err := s.client.PutCanvas(ctx, cred, cleanCanvas, cloudsync.PutCanvasRequest{
		BaseRevision: detail.CloudRevision,
		Title:        detail.Title,
		FolderID:     &folderID,
		PayloadJSON:  detail.PayloadJSON,
		Drawings:     nextDrawings,
		Resources:    refs,
		DeviceName:   s.deviceName,
	})
	if err != nil {
		s.invalidateCanvasCache(spaceKey, cleanCanvas)
		var conflict *cloudsync.ConflictError
		if errors.As(err, &conflict) {
			return canvasRevisionConflictError()
		}
		return err
	}
	s.invalidateCanvasCache(spaceKey, cleanCanvas)
	s.cacheDrawings(spaceKey, cleanCanvas, putResp.CloudRevision, nextDrawings)
	s.emitCanvasChanged(userID, cleanCanvas, putResp.CloudRevision)
	return nil
}

func (s *Service) OwnedReadyResource(ctx context.Context, userID, resourceID string) (*model.Resource, error) {
	cleanID := strings.TrimSpace(resourceID)
	if s == nil || s.db == nil || cleanID == "" {
		return nil, &taskbinding.Error{Status: 412, Reason: localtask.MaterializeErrorResourceMissing, Message: "任务资源不存在"}
	}
	_, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, &taskbinding.Error{Status: 401, Reason: "auth_required", Message: err.Error()}
	}
	var row model.WebCloudResource
	findErr := s.db.Where("space_key = ? AND resource_id = ?", spaceKey, cleanID).First(&row).Error
	if findErr == nil {
		if row.Status != model.ResourceStatusReady {
			return nil, &taskbinding.Error{Status: 412, Reason: localtask.MaterializeErrorResourceNotReady, Message: "任务资源未就绪"}
		}
		res := row.ToModelResource(userID)
		return &res, nil
	}
	if !errors.Is(findErr, gorm.ErrRecordNotFound) {
		return nil, findErr
	}
	var foreign model.WebCloudResource
	if otherErr := s.db.Where("resource_id = ?", cleanID).First(&foreign).Error; otherErr == nil {
		return nil, &taskbinding.Error{Status: 403, Reason: localtask.MaterializeErrorResourceForeign, Message: "任务资源不属于当前用户"}
	}
	return nil, &taskbinding.Error{Status: 412, Reason: localtask.MaterializeErrorResourceMissing, Message: "任务资源不存在"}
}
