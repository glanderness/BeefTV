package cloudspace

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/playback"
	localtask "infinite-canvas/backend/internal/task"
	"infinite-canvas/backend/internal/taskdelivery"
)

var _ localasset.CloudResourceStore = (*Service)(nil)

const (
	maxInMemoryUploadBytes = 16 << 20
	maxRemoteArtifactBytes = 512 << 20
)

// BrowserPresignRequest describes a browser-side direct-to-COS upload request.
type BrowserPresignRequest struct {
	SHA256     string `json:"sha256"`
	SizeBytes  int64  `json:"sizeBytes"`
	MimeType   string `json:"mimeType"`
	Kind       string `json:"kind,omitempty"`
	FileName   string `json:"fileName,omitempty"`
	Width      int    `json:"width,omitempty"`
	Height     int    `json:"height,omitempty"`
	DurationMs int64  `json:"durationMs,omitempty"`
	UploadKey  string `json:"uploadKey,omitempty"`
}

// BrowserPresignResponse returns a pending/ready resource record and optional PUT URL.
type BrowserPresignResponse struct {
	Resource         model.Resource    `json:"resource"`
	Exists           bool              `json:"exists"`
	ObjectKey        string            `json:"objectKey,omitempty"`
	UploadURL        string            `json:"uploadUrl,omitempty"`
	Method           string            `json:"method,omitempty"`
	Headers          map[string]string `json:"headers,omitempty"`
	ExpiresInSeconds int               `json:"expiresInSeconds,omitempty"`
}

func isValidHexSHA256(v string) bool {
	if len(v) != 64 {
		return false
	}
	for _, r := range v {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f')) {
			return false
		}
	}
	return true
}

func (s *Service) ListResources(ctx context.Context, userID string, limit int) ([]model.Resource, error) {
	if s == nil || s.db == nil {
		return nil, localasset.ResourceMissing()
	}
	_, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	query := s.db.Where("space_key = ?", spaceKey).Order("created_at DESC")
	if limit > 0 {
		query = query.Limit(limit)
	}
	var rows []model.WebCloudResource
	if err := query.Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]model.Resource, 0, len(rows))
	for _, row := range rows {
		out = append(out, row.ToModelResource(userID))
	}
	return out, nil
}

func (s *Service) LookupResource(ctx context.Context, userID, resourceID string) (*model.Resource, error) {
	cleanID := strings.TrimSpace(resourceID)
	if s == nil || s.db == nil || cleanID == "" {
		return nil, localasset.ResourceMissing()
	}
	_, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	var row model.WebCloudResource
	findErr := s.db.Where("space_key = ? AND resource_id = ?", spaceKey, cleanID).First(&row).Error
	if findErr != nil {
		if errors.Is(findErr, gorm.ErrRecordNotFound) {
			return nil, localasset.ResourceMissing()
		}
		return nil, findErr
	}
	res := row.ToModelResource(userID)
	return &res, nil
}

func (s *Service) LookupReadyByUploadKey(ctx context.Context, userID, uploadKey string) (*model.Resource, error) {
	cleanKey := strings.TrimSpace(uploadKey)
	if s == nil || s.db == nil || cleanKey == "" {
		return nil, gorm.ErrRecordNotFound
	}
	_, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	var row model.WebCloudResource
	err = s.db.Where("space_key = ? AND upload_key = ? AND status = ?", spaceKey, cleanKey, model.ResourceStatusReady).First(&row).Error
	if err != nil {
		return nil, err
	}
	res := row.ToModelResource(userID)
	return &res, nil
}

// PresignBrowserUpload requests a COS direct upload presign URL from beeftv.cn
// and registers the WebCloudResource metadata row (already ready when blob exists).
func (s *Service) PresignBrowserUpload(ctx context.Context, userID string, req BrowserPresignRequest) (BrowserPresignResponse, error) {
	sha := strings.ToLower(strings.TrimSpace(req.SHA256))
	if !isValidHexSHA256(sha) {
		return BrowserPresignResponse{}, kernel.BadAuthRequest("sha256 校验值无效")
	}
	if req.SizeBytes <= 0 {
		return BrowserPresignResponse{}, kernel.BadAuthRequest("文件大小必须大于 0")
	}
	mimeType := strings.TrimSpace(strings.Split(req.MimeType, ";")[0])
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	kind := localasset.NormalizeKind(req.Kind, mimeType)

	var uploadKeyPtr *string
	if cleanKey := strings.TrimSpace(req.UploadKey); cleanKey != "" {
		if len(cleanKey) > 64 {
			return BrowserPresignResponse{}, kernel.BadAuthRequest("uploadKey 长度超出限制")
		}
		uploadKeyPtr = &cleanKey
		if existing, err := s.LookupReadyByUploadKey(ctx, userID, cleanKey); err == nil && existing != nil {
			return BrowserPresignResponse{
				Resource: *existing,
				Exists:   true,
			}, nil
		}
	}

	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return BrowserPresignResponse{}, err
	}
	presign, err := s.client.PresignUpload(ctx, cred, []cloudsync.PresignUploadItem{{
		SHA256:    sha,
		SizeBytes: req.SizeBytes,
		MimeType:  mimeType,
	}})
	if err != nil {
		return BrowserPresignResponse{}, err
	}
	if len(presign.Items) == 0 {
		return BrowserPresignResponse{}, kernel.NewAppError(http.StatusBadGateway, "云端未返回上传预签名信息")
	}
	item := presign.Items[0]
	now := time.Now().UTC()
	status := model.ResourceStatusPending
	if item.Exists {
		status = model.ResourceStatusReady
	}
	row := model.WebCloudResource{
		SpaceKey:       spaceKey,
		ResourceID:     kernel.NewID(),
		UploaderUserID: strings.TrimSpace(userID),
		TeamID:         cred.TeamID,
		Kind:           kind,
		Status:         status,
		SHA256:         sha,
		ObjectKey:      strings.TrimSpace(item.ObjectKey),
		MimeType:       mimeType,
		Size:           req.SizeBytes,
		Width:          req.Width,
		Height:         req.Height,
		DurationMs:     req.DurationMs,
		UploadKey:      uploadKeyPtr,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	var alreadyReady bool
	if s.db != nil {
		var err error
		row, alreadyReady, err = s.upsertPresignedCloudResource(userID, spaceKey, row, uploadKeyPtr)
		if err != nil {
			return BrowserPresignResponse{}, err
		}
	}
	exists := item.Exists || alreadyReady
	uploadURL := item.UploadURL
	if alreadyReady {
		uploadURL = ""
	}
	return BrowserPresignResponse{
		Resource:         row.ToModelResource(userID),
		Exists:           exists,
		ObjectKey:        strings.TrimSpace(row.ObjectKey),
		UploadURL:        uploadURL,
		Method:           item.Method,
		Headers:          item.Headers,
		ExpiresInSeconds: item.ExpiresInSeconds,
	}, nil
}

// ConfirmBrowserUpload confirms a browser-uploaded blob with beeftv.cn and marks
// WebCloudResource ready.
func (s *Service) ConfirmBrowserUpload(ctx context.Context, userID, resourceID string) (*model.Resource, error) {
	cleanID := strings.TrimSpace(resourceID)
	if s == nil || s.db == nil || cleanID == "" {
		return nil, localasset.ResourceMissing()
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	var row model.WebCloudResource
	if err := s.db.Where("space_key = ? AND resource_id = ?", spaceKey, cleanID).First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, localasset.ResourceMissing()
		}
		return nil, err
	}
	if row.Status == model.ResourceStatusReady {
		res := row.ToModelResource(userID)
		return &res, nil
	}
	confirm, err := s.client.ConfirmBlobs(ctx, cred, []string{row.SHA256})
	if err != nil {
		return nil, err
	}
	confirmed := false
	for _, h := range confirm.Confirmed {
		if strings.EqualFold(strings.TrimSpace(h), row.SHA256) {
			confirmed = true
			break
		}
	}
	if !confirmed {
		return nil, kernel.NewAppError(http.StatusConflict, "云端存储尚未收到该文件，请重试上传")
	}
	now := time.Now().UTC()
	if err := s.db.Model(&model.WebCloudResource{}).
		Where("space_key = ? AND resource_id = ?", spaceKey, cleanID).
		Updates(map[string]any{"status": model.ResourceStatusReady, "updated_at": now}).Error; err != nil {
		return nil, err
	}
	row.Status = model.ResourceStatusReady
	row.UpdatedAt = now
	res := row.ToModelResource(userID)
	return &res, nil
}

func (s *Service) StoreStream(ctx context.Context, userID, kind, fileName, mimeType string, size int64, width, height int, durationMs int64, body io.Reader, uploadKey *string) (*model.Resource, bool, error) {
	if s == nil || body == nil {
		return nil, false, kernel.BadAuthRequest("缺少上传文件内容")
	}
	var cleanUploadKey *string
	if uploadKey != nil && strings.TrimSpace(*uploadKey) != "" {
		trimmed := strings.TrimSpace(*uploadKey)
		if existing, err := s.LookupReadyByUploadKey(ctx, userID, trimmed); err == nil && existing != nil {
			return existing, false, nil
		}
		cleanUploadKey = &trimmed
	}

	// Read up to maxInMemoryUploadBytes+1 in RAM; spill to OS temp only if larger.
	head, err := io.ReadAll(io.LimitReader(body, maxInMemoryUploadBytes+1))
	if err != nil {
		return nil, false, err
	}
	var (
		tmpFile    *os.File
		actualSize int64
		shaHex     string
		sniffSeek  io.ReadSeeker
	)
	if int64(len(head)) <= maxInMemoryUploadBytes {
		actualSize = int64(len(head))
		sum := sha256.Sum256(head)
		shaHex = hex.EncodeToString(sum[:])
		sniffSeek = bytes.NewReader(head)
	} else {
		f, tempErr := os.CreateTemp("", "beeftv-cloud-upload-*")
		if tempErr != nil {
			return nil, false, tempErr
		}
		tmpFile = f
		defer func() {
			name := tmpFile.Name()
			_ = tmpFile.Close()
			_ = os.Remove(name)
		}()
		hasher := sha256.New()
		n1, wErr := io.MultiWriter(tmpFile, hasher).Write(head)
		if wErr != nil {
			return nil, false, wErr
		}
		n2, copyErr := io.Copy(io.MultiWriter(tmpFile, hasher), body)
		if copyErr != nil {
			return nil, false, copyErr
		}
		actualSize = int64(n1) + n2
		shaHex = hex.EncodeToString(hasher.Sum(nil))
		if _, seekErr := tmpFile.Seek(0, io.SeekStart); seekErr != nil {
			return nil, false, seekErr
		}
		sniffSeek = tmpFile
	}

	if size > 0 && actualSize != size {
		return nil, false, kernel.BadAuthRequest("上传文件大小与声明不一致")
	}
	detectedMime := localasset.DetectUploadedMimeType(sniffSeek, fileName, mimeType)
	if detectedMime == "" {
		detectedMime = "application/octet-stream"
	}
	normalizedKind := localasset.NormalizeKind(kind, detectedMime)
	if (width <= 0 || height <= 0) && normalizedKind == "image" && sniffSeek != nil {
		_, _ = sniffSeek.Seek(0, io.SeekStart)
		if cfg, _, decErr := image.DecodeConfig(io.LimitReader(sniffSeek, 64<<10)); decErr == nil {
			width, height = cfg.Width, cfg.Height
		}
	}

	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, false, err
	}
	presign, err := s.client.PresignUpload(ctx, cred, []cloudsync.PresignUploadItem{{
		SHA256:    shaHex,
		SizeBytes: actualSize,
		MimeType:  detectedMime,
	}})
	if err != nil {
		return nil, false, err
	}
	if len(presign.Items) == 0 {
		return nil, false, kernel.NewAppError(http.StatusBadGateway, "云端未返回上传预签名信息")
	}
	item := presign.Items[0]
	if !item.Exists {
		if tmpFile != nil {
			if _, seekErr := tmpFile.Seek(0, io.SeekStart); seekErr != nil {
				return nil, false, seekErr
			}
			if upErr := s.client.UploadBlob(ctx, item.UploadURL, item.Headers, tmpFile, actualSize, detectedMime); upErr != nil {
				return nil, false, upErr
			}
		} else {
			if upErr := s.client.UploadBlobReader(ctx, item.UploadURL, item.Headers, bytes.NewReader(head), actualSize, detectedMime); upErr != nil {
				return nil, false, upErr
			}
		}
		confirm, confErr := s.client.ConfirmBlobs(ctx, cred, []string{shaHex})
		if confErr != nil {
			return nil, false, confErr
		}
		okConfirmed := false
		for _, h := range confirm.Confirmed {
			if strings.EqualFold(strings.TrimSpace(h), shaHex) {
				okConfirmed = true
				break
			}
		}
		if !okConfirmed {
			return nil, false, kernel.NewAppError(http.StatusBadGateway, "云端对象存储确认失败")
		}
	}

	now := time.Now().UTC()
	row := model.WebCloudResource{
		SpaceKey:       spaceKey,
		ResourceID:     kernel.NewID(),
		UploaderUserID: strings.TrimSpace(userID),
		TeamID:         cred.TeamID,
		Kind:           normalizedKind,
		Status:         model.ResourceStatusReady,
		SHA256:         shaHex,
		ObjectKey:      strings.TrimSpace(item.ObjectKey),
		MimeType:       detectedMime,
		Size:           actualSize,
		Width:          width,
		Height:         height,
		DurationMs:     durationMs,
		UploadKey:      cleanUploadKey,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	if s.db != nil {
		persisted, created, persistErr := s.persistReadyCloudResource(spaceKey, row, cleanUploadKey)
		if persistErr != nil {
			return nil, false, persistErr
		}
		res := persisted.ToModelResource(userID)
		return &res, created, nil
	}
	res := row.ToModelResource(userID)
	return &res, true, nil
}

func (s *Service) StoreFile(ctx context.Context, userID, identity, kind, fileName, mimeType, filePath string, width, height int, durationMs int64) (*model.Resource, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	var uploadKey *string
	if strings.TrimSpace(identity) != "" {
		uploadKey = localasset.NormalizedUploadKey([]string{identity})
	}
	if uploadKey != nil {
		if existing, err := s.LookupReadyByUploadKey(ctx, userID, *uploadKey); err == nil && existing != nil {
			return existing, nil
		}
	}
	detectedMime := localasset.DetectUploadedMimeType(f, fileName, mimeType)
	if _, seekErr := f.Seek(0, io.SeekStart); seekErr != nil {
		return nil, seekErr
	}
	hasher := sha256.New()
	if _, copyErr := io.Copy(hasher, f); copyErr != nil {
		return nil, copyErr
	}
	shaHex := hex.EncodeToString(hasher.Sum(nil))
	if _, seekErr := f.Seek(0, io.SeekStart); seekErr != nil {
		return nil, seekErr
	}
	normalizedKind := localasset.NormalizeKind(kind, detectedMime)

	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	presign, err := s.client.PresignUpload(ctx, cred, []cloudsync.PresignUploadItem{{
		SHA256:    shaHex,
		SizeBytes: info.Size(),
		MimeType:  detectedMime,
	}})
	if err != nil {
		return nil, err
	}
	if len(presign.Items) == 0 {
		return nil, kernel.NewAppError(http.StatusBadGateway, "云端未返回上传预签名信息")
	}
	item := presign.Items[0]
	if !item.Exists {
		if upErr := s.client.UploadBlob(ctx, item.UploadURL, item.Headers, f, info.Size(), detectedMime); upErr != nil {
			return nil, upErr
		}
		confirm, confErr := s.client.ConfirmBlobs(ctx, cred, []string{shaHex})
		if confErr != nil {
			return nil, confErr
		}
		okConfirmed := false
		for _, h := range confirm.Confirmed {
			if strings.EqualFold(strings.TrimSpace(h), shaHex) {
				okConfirmed = true
				break
			}
		}
		if !okConfirmed {
			return nil, kernel.NewAppError(http.StatusBadGateway, "云端对象存储确认失败")
		}
	}
	now := time.Now().UTC()
	row := model.WebCloudResource{
		SpaceKey:       spaceKey,
		ResourceID:     kernel.NewID(),
		UploaderUserID: strings.TrimSpace(userID),
		TeamID:         cred.TeamID,
		Kind:           normalizedKind,
		Status:         model.ResourceStatusReady,
		SHA256:         shaHex,
		ObjectKey:      strings.TrimSpace(item.ObjectKey),
		MimeType:       detectedMime,
		Size:           info.Size(),
		Width:          width,
		Height:         height,
		DurationMs:     durationMs,
		UploadKey:      uploadKey,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	if s.db != nil {
		persisted, _, persistErr := s.persistReadyCloudResource(spaceKey, row, uploadKey)
		if persistErr != nil {
			return nil, persistErr
		}
		res := persisted.ToModelResource(userID)
		return &res, nil
	}
	res := row.ToModelResource(userID)
	return &res, nil
}

func (s *Service) upsertPresignedCloudResource(userID, spaceKey string, row model.WebCloudResource, uploadKeyPtr *string) (model.WebCloudResource, bool, error) {
	if uploadKeyPtr == nil {
		if err := s.db.Create(&row).Error; err != nil {
			return model.WebCloudResource{}, false, err
		}
		return row, row.Status == model.ResourceStatusReady, nil
	}
	var result model.WebCloudResource
	var alreadyReady bool
	err := s.db.Transaction(func(tx *gorm.DB) error {
		createdRes := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "space_key"}, {Name: "upload_key"}},
			DoNothing: true,
		}).Create(&row)
		if createdRes.Error != nil {
			return createdRes.Error
		}
		if createdRes.RowsAffected == 1 {
			result = row
			alreadyReady = row.Status == model.ResourceStatusReady
			return nil
		}
		var existing model.WebCloudResource
		if err := tx.Where("space_key = ? AND upload_key = ?", spaceKey, *uploadKeyPtr).First(&existing).Error; err != nil {
			return err
		}
		if existing.Status == model.ResourceStatusReady {
			result = existing
			alreadyReady = true
			return nil
		}
		upd := tx.Model(&model.WebCloudResource{}).
			Where("space_key = ? AND resource_id = ? AND status <> ?", spaceKey, existing.ResourceID, model.ResourceStatusReady).
			Updates(map[string]any{
				"status":      row.Status,
				"sha256":      row.SHA256,
				"object_key":  row.ObjectKey,
				"mime_type":   row.MimeType,
				"size":        row.Size,
				"width":       row.Width,
				"height":      row.Height,
				"duration_ms": row.DurationMs,
				"updated_at":  row.UpdatedAt,
			})
		if upd.Error != nil {
			return upd.Error
		}
		if err := tx.Where("space_key = ? AND resource_id = ?", spaceKey, existing.ResourceID).First(&result).Error; err != nil {
			return err
		}
		alreadyReady = result.Status == model.ResourceStatusReady
		return nil
	})
	return result, alreadyReady, err
}

func (s *Service) persistReadyCloudResource(spaceKey string, row model.WebCloudResource, uploadKey *string) (model.WebCloudResource, bool, error) {
	if uploadKey == nil {
		if err := s.db.Create(&row).Error; err != nil {
			return model.WebCloudResource{}, false, err
		}
		return row, true, nil
	}
	var result model.WebCloudResource
	var created bool
	err := s.db.Transaction(func(tx *gorm.DB) error {
		ins := tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "space_key"}, {Name: "upload_key"}},
			DoNothing: true,
		}).Create(&row)
		if ins.Error != nil {
			return ins.Error
		}
		if ins.RowsAffected == 1 {
			result = row
			created = true
			return nil
		}
		var existing model.WebCloudResource
		if err := tx.Where("space_key = ? AND upload_key = ?", spaceKey, *uploadKey).First(&existing).Error; err != nil {
			return err
		}
		if existing.Status == model.ResourceStatusReady {
			result = existing
			created = false
			return nil
		}
		upd := tx.Model(&model.WebCloudResource{}).
			Where("space_key = ? AND resource_id = ? AND status <> ?", spaceKey, existing.ResourceID, model.ResourceStatusReady).
			Updates(map[string]any{
				"status":      model.ResourceStatusReady,
				"sha256":      row.SHA256,
				"object_key":  row.ObjectKey,
				"mime_type":   row.MimeType,
				"size":        row.Size,
				"width":       row.Width,
				"height":      row.Height,
				"duration_ms": row.DurationMs,
				"updated_at":  row.UpdatedAt,
			})
		if upd.Error != nil {
			return upd.Error
		}
		if err := tx.Where("space_key = ? AND resource_id = ?", spaceKey, existing.ResourceID).First(&result).Error; err != nil {
			return err
		}
		created = upd.RowsAffected > 0
		return nil
	})
	return result, created, err
}

// DeleteResourcesInSpace removes unreferenced web_cloud_resources rows inside the
// caller's validated space. COS blobs remain content-addressed by SHA256 on beeftv.cn.
func (s *Service) DeleteResourcesInSpace(ctx context.Context, userID string, resourceIDs []string) error {
	if s == nil || s.db == nil || len(resourceIDs) == 0 {
		return nil
	}
	_, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return err
	}
	clean := make([]string, 0, len(resourceIDs))
	for _, id := range resourceIDs {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			clean = append(clean, trimmed)
		}
	}
	if len(clean) == 0 {
		return nil
	}
	return s.db.Where("space_key = ? AND resource_id IN ?", spaceKey, clean).Delete(&model.WebCloudResource{}).Error
}

func isPreviewUnsupportedErr(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	if strings.Contains(msg, "preview_not_supported") {
		return true
	}
	var appErr *kernel.AppError
	if errors.As(err, &appErr) {
		if strings.Contains(strings.ToLower(string(appErr.Reason)), "preview") || appErr.Status == http.StatusBadRequest || appErr.Status == http.StatusUnprocessableEntity {
			return true
		}
	}
	return false
}

func extractPresignedDownloadURL(resp cloudsync.PresignDownloadResponse, sha string) string {
	for k, u := range resp.URLs {
		if strings.EqualFold(strings.TrimSpace(k), sha) && strings.TrimSpace(u) != "" {
			return strings.TrimSpace(u)
		}
	}
	for _, item := range resp.Items {
		if strings.EqualFold(strings.TrimSpace(item.SHA256), sha) {
			if u := strings.TrimSpace(item.DownloadURL); u != "" {
				return u
			}
			if u := strings.TrimSpace(item.URL); u != "" {
				return u
			}
		}
	}
	return ""
}

func (s *Service) PresignDownloadURL(ctx context.Context, userID, resourceID, mode string) (*model.Resource, string, error) {
	res, err := s.LookupResource(ctx, userID, resourceID)
	if err != nil {
		return nil, "", err
	}
	if res.Status != model.ResourceStatusReady {
		return nil, "", localasset.ResourceNotReady()
	}
	sha := strings.ToLower(strings.TrimSpace(res.ETag))
	cleanMode := strings.TrimSpace(mode)
	if cleanMode == "" {
		cleanMode = "inline"
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, "", err
	}
	if cleanMode == "poster" || cleanMode == "playback" {
		var row model.WebCloudResource
		if s.db != nil {
			_ = s.db.Select("poster_object_key", "playback_object_key").
				Where("space_key = ? AND resource_id = ?", spaceKey, strings.TrimSpace(resourceID)).
				First(&row).Error
		}
		if cleanMode == "poster" {
			posterSHA := strings.ToLower(strings.TrimSpace(row.PosterObjectKey))
			if !isValidHexSHA256(posterSHA) {
				return nil, "", localasset.ResourceFileMissing()
			}
			sha = posterSHA
			cleanMode = "inline"
		} else if pbSHA := strings.ToLower(strings.TrimSpace(row.PlaybackObjectKey)); isValidHexSHA256(pbSHA) {
			sha = pbSHA
			cleanMode = "inline"
		}
	}
	if sha == "" {
		return nil, "", localasset.ResourceFileMissing()
	}
	resp, err := s.client.PresignDownloadWithMode(ctx, cred, []string{sha}, cleanMode)
	rawURL := ""
	if err == nil {
		rawURL = extractPresignedDownloadURL(resp, sha)
	}
	if cleanMode == "preview" && ((err != nil && isPreviewUnsupportedErr(err)) || (err == nil && rawURL == "")) {
		resp, err = s.client.PresignDownloadWithMode(ctx, cred, []string{sha}, "inline")
		if err == nil {
			rawURL = extractPresignedDownloadURL(resp, sha)
		}
	}
	if err != nil {
		return nil, "", err
	}
	if rawURL == "" {
		return nil, "", localasset.ResourceFileMissing()
	}
	validatedURL, err := s.client.ValidateDownloadRedirectURL(ctx, rawURL)
	if err != nil {
		return nil, "", err
	}
	return res, validatedURL, nil
}

func (s *Service) OpenStream(ctx context.Context, userID, resourceID string, maxBytes int64) (*model.Resource, io.ReadCloser, int64, error) {
	res, signedURL, err := s.PresignDownloadURL(ctx, userID, resourceID, "inline")
	if err != nil {
		return nil, nil, 0, err
	}
	body, contentLen, err := s.client.DownloadBlobStream(ctx, signedURL, maxBytes)
	if err != nil {
		return nil, nil, 0, err
	}
	return res, body, contentLen, nil
}

// NewDeliveryMedia returns a taskdelivery.Media implementation that streams
// generated artifacts directly to COS via beeftv.cn without touching data/resources/.
func (s *Service) NewDeliveryMedia(maxBytes func() (int64, error)) taskdelivery.Media {
	return &cloudDeliveryMedia{space: s, maxBytes: maxBytes}
}

type cloudDeliveryMedia struct {
	space    *Service
	maxBytes func() (int64, error)
}

func (m *cloudDeliveryMedia) resolveTaskCredentialContext(userID, identity string) (context.Context, error) {
	ctx := context.Background()
	if m.space == nil || m.space.beefTV == nil {
		return nil, localasset.ResourceMissing()
	}
	teamID := ""
	if taskID, _, _ := strings.Cut(strings.TrimSpace(identity), ":"); taskID != "" && m.space.db != nil {
		var row struct {
			TeamID    string `gorm:"column:team_id"`
			InputJSON string `gorm:"column:input_json"`
		}
		if err := m.space.db.Table("tasks").Select("team_id, input_json").Where("id = ?", taskID).Take(&row).Error; err == nil {
			teamID = localtask.TaskTeamID(model.Task{TeamID: row.TeamID, InputJSON: row.InputJSON})
		}
	}
	cred, err := m.space.beefTV.ResolveForUser(ctx, userID, teamID)
	if err != nil {
		return nil, err
	}
	return beeftv.WithRequestCredential(ctx, cred), nil
}

func (m *cloudDeliveryMedia) PersistRemoteArtifact(userID, mediaType, artifactURL, identity string) (*model.Resource, error) {
	if m == nil || m.space == nil {
		return nil, localasset.ResourceMissing()
	}
	cleanURL := strings.TrimSpace(artifactURL)
	cleanIdentity := strings.TrimSpace(identity)
	if cleanIdentity == "" {
		return nil, fmt.Errorf("generation artifact identity is incomplete")
	}
	ctx, credErr := m.resolveTaskCredentialContext(userID, cleanIdentity)
	if credErr != nil {
		return nil, credErr
	}
	uploadKey := localasset.NormalizedUploadKey([]string{cleanIdentity})
	if uploadKey != nil {
		if existing, err := m.space.LookupReadyByUploadKey(ctx, userID, *uploadKey); err == nil && existing != nil {
			return existing, nil
		}
	}

	if strings.HasPrefix(cleanURL, "data:") {
		limitFn := m.maxBytes
		if limitFn == nil {
			limitFn = func() (int64, error) { return maxRemoteArtifactBytes, nil }
		}
		mimeType, data, err := taskdelivery.DecodeDataURLWithLimit(cleanURL, limitFn)
		if err != nil {
			return nil, err
		}
		var w, h int
		if localasset.NormalizeKind(mediaType, mimeType) == "image" {
			if cfg, _, decErr := image.DecodeConfig(bytes.NewReader(data)); decErr == nil {
				w, h = cfg.Width, cfg.Height
			}
		}
		fileName := "generated." + localasset.ExtensionFromMimeType(mimeType)
		res, _, err := m.space.StoreStream(ctx, userID, mediaType, fileName, mimeType, int64(len(data)), w, h, 0, bytes.NewReader(data), uploadKey)
		return res, err
	}

	if _, err := m.space.client.ValidateDownloadRedirectURL(ctx, cleanURL); err != nil {
		return nil, err
	}
	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, cleanURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := m.space.blobHTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("下载生成结果失败（HTTP %d）", resp.StatusCode)
	}

	limit := int64(maxRemoteArtifactBytes)
	if m.maxBytes != nil {
		if l, lErr := m.maxBytes(); lErr == nil && l > 0 {
			limit = l
		}
	}
	tmp, err := os.CreateTemp("", "beeftv-delivery-*")
	if err != nil {
		return nil, err
	}
	tmpPath := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
	}()
	written, err := io.Copy(tmp, io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if written > limit {
		return nil, fmt.Errorf("生成产物大小超出允许上限")
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	mimeType := localasset.DetectUploadedMimeType(tmp, "", resp.Header.Get("Content-Type"))
	kind := localasset.NormalizeKind(mediaType, mimeType)
	var w, h int
	var durMs int64
	if kind == "video" {
		w, h, durMs = playback.ProbeVideoReader(tmp, written)
		_, _ = tmp.Seek(0, io.SeekStart)
	} else if kind == "image" {
		_, _ = tmp.Seek(0, io.SeekStart)
		if cfg, _, decErr := image.DecodeConfig(io.LimitReader(tmp, 64<<10)); decErr == nil {
			w, h = cfg.Width, cfg.Height
		}
	}
	fileName := "generated." + localasset.ExtensionFromMimeType(mimeType)
	return m.space.StoreFile(ctx, userID, cleanIdentity, kind, fileName, mimeType, tmpPath, w, h, durMs)
}
