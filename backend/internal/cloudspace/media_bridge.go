package cloudspace

import (
	"context"
	"errors"
	"net/http"
	"path"
	"strings"
	"time"

	"gorm.io/gorm"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
)

const (
	maxCloudDurationMs         = int64(12 * 60 * 60 * 1000)
	staleCloudPlaybackClaimTTL = 16 * time.Minute
)

// ResolveMediaCredential resolves the caller's per-request BeefTV credential
// (including active Studio team ID) and canonical ProfileWeb spaceKey.
func (s *Service) ResolveMediaCredential(ctx context.Context, userID, teamID string) (beeftv.Credential, string, error) {
	cred, spaceKey, err := s.resolveCred(ctx, userID, teamID)
	if err != nil {
		return beeftv.Credential{}, "", err
	}
	return beeftv.Credential{
		APIKey:       cred.APIKey,
		BaseURL:      cred.Origin,
		AccountID:    strings.TrimSpace(userID),
		AccountEmail: cred.AccountName,
		ActiveTeamID: cred.TeamID,
	}, spaceKey, nil
}

// ValidateMediaDownloadURL validates a presigned COS/CDN download URL against
// ProfileWeb's SSRF/HTTPS policy before fetching remote media bytes.
func (s *Service) ValidateMediaDownloadURL(ctx context.Context, rawURL string) (string, error) {
	if s == nil || s.client == nil {
		return "", localasset.ResourceMissing()
	}
	return s.client.ValidateDownloadRedirectURL(ctx, rawURL)
}

// BlobHTTPClient returns the configured HTTP client for presigned blob transfers.
func (s *Service) BlobHTTPClient() *http.Client {
	if s == nil {
		return nil
	}
	return s.blobHTTPClient
}

func (s *Service) registerImportedBlob(
	userID string,
	cred cloudsync.Credential,
	spaceKey, mediaType, identity string,
	imported cloudsync.ImportBlobResponse,
	maxBytes int64,
	fallbackW, fallbackH int,
	fallbackDurMs int64,
) (*model.Resource, error) {
	shaHex := strings.ToLower(strings.TrimSpace(imported.SHA256))
	objectKey := strings.TrimSpace(imported.ObjectKey)
	if !isValidHexSHA256(shaHex) || objectKey == "" || imported.SizeBytes <= 0 {
		return nil, kernel.NewAppError(http.StatusBadGateway, "云端直导入返回了无效的素材摘要")
	}
	if maxBytes > 0 && imported.SizeBytes > maxBytes {
		return nil, kernel.BadAuthRequest("生成产物大小超出允许上限")
	}
	mimeType := strings.TrimSpace(strings.Split(imported.MimeType, ";")[0])
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	kind := localasset.NormalizeKind(mediaType, mimeType)
	w, h, durMs := imported.Width, imported.Height, imported.DurationMs
	if w <= 0 && fallbackW > 0 {
		w = fallbackW
	}
	if h <= 0 && fallbackH > 0 {
		h = fallbackH
	}
	if durMs <= 0 && fallbackDurMs > 0 {
		durMs = fallbackDurMs
	}
	var uploadKey *string
	if cleanIdentity := strings.TrimSpace(identity); cleanIdentity != "" {
		uploadKey = localasset.NormalizedUploadKey([]string{cleanIdentity})
	}
	now := time.Now().UTC()
	row := model.WebCloudResource{
		SpaceKey:       spaceKey,
		ResourceID:     kernel.NewID(),
		UploaderUserID: strings.TrimSpace(userID),
		TeamID:         cred.TeamID,
		Kind:           kind,
		Status:         model.ResourceStatusReady,
		SHA256:         shaHex,
		ObjectKey:      objectKey,
		MimeType:       mimeType,
		Size:           imported.SizeBytes,
		Width:          w,
		Height:         h,
		DurationMs:     durMs,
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

func isValidUploadedObjectKey(raw string) (string, bool) {
	key := strings.TrimSpace(raw)
	if key == "" || len(key) > 255 || strings.HasPrefix(key, "/") || strings.Contains(key, "\\") {
		return "", false
	}
	for i := 0; i < len(key); i++ {
		if key[i] < 0x20 || key[i] == 0x7f {
			return "", false
		}
	}
	cleaned := path.Clean(key)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") || strings.Contains(cleaned, "/../") || cleaned != key {
		return "", false
	}
	return cleaned, true
}

// RegisterUploadedBlob registers an object already persisted to the caller's
// COS Cloud-Space (e.g., by the remote skill-script sandbox) into
// web_cloud_resources with zero bytes transferred through this server.
func (s *Service) RegisterUploadedBlob(
	ctx context.Context,
	userID, teamID, shaHex, objectKey, mimeType string,
	sizeBytes, maxBytes int64,
	identity string,
) (*model.Resource, error) {
	if s == nil {
		return nil, localasset.ResourceMissing()
	}
	cleanKey, ok := isValidUploadedObjectKey(objectKey)
	if !ok {
		return nil, kernel.BadAuthRequest("云端对象路径无效")
	}
	if maxBytes <= 0 {
		maxBytes = 10 << 20
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, teamID)
	if err != nil {
		return nil, err
	}
	return s.registerImportedBlob(userID, cred, spaceKey, "", identity, cloudsync.ImportBlobResponse{
		SHA256:    strings.ToLower(strings.TrimSpace(shaHex)),
		ObjectKey: cleanKey,
		SizeBytes: sizeBytes,
		MimeType:  strings.TrimSpace(mimeType),
	}, maxBytes, 0, 0, 0)
}

// AdoptMPSOutputBlob promotes an owned MPS output object into COS
// cloud_sync_blobs strictly via server-side internal import
// (POST /v1/beeftv/sync/blobs/import), with zero media bytes transferred
// through this server.
func (s *Service) AdoptMPSOutputBlob(ctx context.Context, userID, jobID, objectKey, fileName string, maxBytes int64) (string, error) {
	if s == nil {
		return "", localasset.ResourceMissing()
	}
	cleanJobID := strings.TrimSpace(jobID)
	cleanKey := strings.TrimSpace(objectKey)
	if cleanJobID == "" || cleanKey == "" {
		return "", kernel.NewAppError(http.StatusBadGateway, "云端任务未返回有效的对象路径")
	}
	cred, _, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return "", err
	}
	imported, importErr := s.client.ImportBlob(ctx, cred, cloudsync.ImportBlobRequest{
		SourceType: "mps_output",
		JobID:      cleanJobID,
		ObjectKey:  cleanKey,
		FileName:   strings.TrimSpace(fileName),
	})
	if importErr != nil {
		return "", importErr
	}
	shaHex := strings.ToLower(strings.TrimSpace(imported.SHA256))
	if !isValidHexSHA256(shaHex) || imported.SizeBytes <= 0 {
		return "", kernel.NewAppError(http.StatusBadGateway, "云端直导入返回了无效的素材摘要")
	}
	if maxBytes > 0 && imported.SizeBytes > maxBytes {
		return "", kernel.BadAuthRequest("生成产物大小超出允许上限")
	}
	return shaHex, nil
}

// AdoptMPSOutputArtifact promotes an owned MPS output object into COS
// Cloud-Space and registers web_cloud_resources strictly via server-side
// internal import (POST /v1/beeftv/sync/blobs/import).
func (s *Service) AdoptMPSOutputArtifact(
	ctx context.Context,
	userID, mediaType, jobID, objectKey, fileName, identity string,
	maxBytes int64,
	fallbackW, fallbackH int,
	fallbackDurMs int64,
) (*model.Resource, error) {
	if s == nil {
		return nil, localasset.ResourceMissing()
	}
	cleanIdentity := strings.TrimSpace(identity)
	if cleanIdentity != "" {
		if uploadKey := localasset.NormalizedUploadKey([]string{cleanIdentity}); uploadKey != nil {
			if existing, err := s.LookupReadyByUploadKey(ctx, userID, *uploadKey); err == nil && existing != nil {
				return existing, nil
			}
		}
	}
	cleanJobID := strings.TrimSpace(jobID)
	cleanKey := strings.TrimSpace(objectKey)
	if cleanJobID == "" || cleanKey == "" {
		return nil, kernel.NewAppError(http.StatusBadGateway, "云端任务未返回有效的对象路径")
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	imported, importErr := s.client.ImportBlob(ctx, cred, cloudsync.ImportBlobRequest{
		SourceType: "mps_output",
		JobID:      cleanJobID,
		ObjectKey:  cleanKey,
		MediaType:  strings.TrimSpace(mediaType),
		FileName:   strings.TrimSpace(fileName),
	})
	if importErr != nil {
		return nil, importErr
	}
	return s.registerImportedBlob(userID, cred, spaceKey, mediaType, cleanIdentity, imported, maxBytes, fallbackW, fallbackH, fallbackDurMs)
}

// AdoptRemoteArtifact imports a validated remote media artifact strictly via
// server-side internal import (POST /v1/beeftv/sync/blobs/import), with zero
// fallback download or re-upload through this server.
func (s *Service) AdoptRemoteArtifact(
	ctx context.Context,
	userID, mediaType, artifactURL, fileName, identity string,
	maxBytes int64,
	fallbackW, fallbackH int,
	fallbackDurMs int64,
) (*model.Resource, error) {
	if s == nil {
		return nil, localasset.ResourceMissing()
	}
	cleanIdentity := strings.TrimSpace(identity)
	if cleanIdentity != "" {
		if uploadKey := localasset.NormalizedUploadKey([]string{cleanIdentity}); uploadKey != nil {
			if existing, err := s.LookupReadyByUploadKey(ctx, userID, *uploadKey); err == nil && existing != nil {
				return existing, nil
			}
		}
	}
	cleanURL := strings.TrimSpace(artifactURL)
	if cleanURL == "" {
		return nil, kernel.BadAuthRequest("生成产物地址无效")
	}
	validatedURL, valErr := s.client.ValidateDownloadRedirectURL(ctx, cleanURL)
	if valErr != nil {
		return nil, valErr
	}
	cred, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	imported, importErr := s.client.ImportBlob(ctx, cred, cloudsync.ImportBlobRequest{
		SourceType: "remote_url",
		SourceURL:  validatedURL,
		MediaType:  strings.TrimSpace(mediaType),
		FileName:   strings.TrimSpace(fileName),
	})
	if importErr != nil {
		return nil, importErr
	}
	return s.registerImportedBlob(userID, cred, spaceKey, mediaType, cleanIdentity, imported, maxBytes, fallbackW, fallbackH, fallbackDurMs)
}

// ClaimCloudPlaybackTranscode atomically claims a cloud resource for H.264 playback
// transcode (none/empty/failed -> processing), preventing duplicate concurrent MPS jobs.
func (s *Service) ClaimCloudPlaybackTranscode(ctx context.Context, userID, resourceID string) (*model.Resource, bool, error) {
	cleanID := strings.TrimSpace(resourceID)
	if s == nil || s.db == nil || cleanID == "" {
		return nil, false, localasset.ResourceMissing()
	}
	_, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, false, err
	}
	now := time.Now().UTC()
	res := s.db.WithContext(ctx).Model(&model.WebCloudResource{}).
		Where("space_key = ? AND resource_id = ? AND status = ? AND (playback_status = '' OR playback_status IN ? OR (playback_status = ? AND updated_at < ?))",
			spaceKey, cleanID, model.ResourceStatusReady, []string{model.PlaybackStatusNone, model.PlaybackStatusFailed}, model.PlaybackStatusProcessing, now.Add(-staleCloudPlaybackClaimTTL)).
		Updates(map[string]any{
			"playback_status": model.PlaybackStatusProcessing,
			"playback_error":  "",
			"updated_at":      now,
		})
	if res.Error != nil {
		return nil, false, res.Error
	}
	var row model.WebCloudResource
	if findErr := s.db.WithContext(ctx).Where("space_key = ? AND resource_id = ?", spaceKey, cleanID).First(&row).Error; findErr != nil {
		if errors.Is(findErr, gorm.ErrRecordNotFound) {
			return nil, false, localasset.ResourceMissing()
		}
		return nil, false, findErr
	}
	out := row.ToModelResource(userID)
	return &out, res.RowsAffected == 1, nil
}

// UpdatePlaybackState updates space-scoped playback status/SHA256/error on web_cloud_resources.
func (s *Service) UpdatePlaybackState(ctx context.Context, userID, resourceID, status, playbackSHA256, errText string) (*model.Resource, error) {
	cleanID := strings.TrimSpace(resourceID)
	if s == nil || s.db == nil || cleanID == "" {
		return nil, localasset.ResourceMissing()
	}
	_, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	cleanSHA := strings.ToLower(strings.TrimSpace(playbackSHA256))
	if cleanSHA != "" && !isValidHexSHA256(cleanSHA) {
		return nil, kernel.BadAuthRequest("播放副本摘要无效")
	}
	now := time.Now().UTC()
	updates := map[string]any{
		"playback_status":     strings.TrimSpace(status),
		"playback_object_key": cleanSHA,
		"playback_error":      strings.TrimSpace(errText),
		"updated_at":          now,
	}
	upd := s.db.WithContext(ctx).Model(&model.WebCloudResource{}).
		Where("space_key = ? AND resource_id = ?", spaceKey, cleanID).
		Updates(updates)
	if upd.Error != nil {
		return nil, upd.Error
	}
	if upd.RowsAffected == 0 {
		return nil, localasset.ResourceMissing()
	}
	var row model.WebCloudResource
	if findErr := s.db.WithContext(ctx).Where("space_key = ? AND resource_id = ?", spaceKey, cleanID).First(&row).Error; findErr != nil {
		return nil, findErr
	}
	out := row.ToModelResource(userID)
	return &out, nil
}

// UpdateMediaMetadata persists probed dimensions/duration onto a space-scoped web_cloud_resources row.
func (s *Service) UpdateMediaMetadata(ctx context.Context, userID, resourceID string, width, height int, durationMs int64) (*model.Resource, error) {
	cleanID := strings.TrimSpace(resourceID)
	if s == nil || s.db == nil || cleanID == "" {
		return nil, localasset.ResourceMissing()
	}
	_, spaceKey, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return nil, err
	}
	var row model.WebCloudResource
	if findErr := s.db.WithContext(ctx).Where("space_key = ? AND resource_id = ?", spaceKey, cleanID).First(&row).Error; findErr != nil {
		if errors.Is(findErr, gorm.ErrRecordNotFound) {
			return nil, localasset.ResourceMissing()
		}
		return nil, findErr
	}
	updates := map[string]any{}
	if row.Width <= 0 && width > 0 && width <= 16384 {
		updates["width"] = width
		row.Width = width
	}
	if row.Height <= 0 && height > 0 && height <= 16384 {
		updates["height"] = height
		row.Height = height
	}
	if row.DurationMs <= 0 && durationMs > 0 && durationMs <= maxCloudDurationMs {
		updates["duration_ms"] = durationMs
		row.DurationMs = durationMs
	}
	if len(updates) > 0 {
		updates["updated_at"] = time.Now().UTC()
		if err := s.db.WithContext(ctx).Model(&model.WebCloudResource{}).
			Where("space_key = ? AND resource_id = ?", spaceKey, cleanID).
			Updates(updates).Error; err != nil {
			return nil, err
		}
	}
	out := row.ToModelResource(userID)
	return &out, nil
}
