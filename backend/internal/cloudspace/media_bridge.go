package cloudspace

import (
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
	"path/filepath"
	"strings"
	"time"

	"gorm.io/gorm"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/playback"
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

func (s *Service) downloadRemoteArtifactTemp(ctx context.Context, artifactURL string, maxBytes int64) (tmpPath string, written int64, contentType string, cleanup func(), err error) {
	cleanURL := strings.TrimSpace(artifactURL)
	validatedURL, err := s.client.ValidateDownloadRedirectURL(ctx, cleanURL)
	if err != nil {
		return "", 0, "", nil, err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, validatedURL, nil)
	if err != nil {
		return "", 0, "", nil, err
	}
	resp, err := s.blobHTTPClient.Do(req)
	if err != nil {
		return "", 0, "", nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", 0, "", nil, fmt.Errorf("下载生成结果失败（HTTP %d）", resp.StatusCode)
	}
	limit := maxBytes
	if limit <= 0 {
		limit = maxRemoteArtifactBytes
	}
	tmp, err := os.CreateTemp("", "beeftv-mps-adopt-*")
	if err != nil {
		return "", 0, "", nil, err
	}
	tmpPath = tmp.Name()
	cleanup = func() {
		_ = os.Remove(tmpPath)
	}
	written, copyErr := io.Copy(tmp, io.LimitReader(resp.Body, limit+1))
	closeErr := tmp.Close()
	if copyErr != nil {
		cleanup()
		return "", 0, "", nil, copyErr
	}
	if closeErr != nil {
		cleanup()
		return "", 0, "", nil, closeErr
	}
	if written > limit {
		cleanup()
		return "", 0, "", nil, fmt.Errorf("生成产物大小超出允许上限")
	}
	return tmpPath, written, resp.Header.Get("Content-Type"), cleanup, nil
}

// AdoptRemoteBlob downloads a validated presigned HTTP(S) media artifact into
// an OS temp file, uploads/confirms it into COS cloud_sync_blobs without inserting
// any web_cloud_resources row, and returns its lowercase hex SHA-256.
func (s *Service) AdoptRemoteBlob(ctx context.Context, userID, artifactURL, fileName string, maxBytes int64) (string, error) {
	if s == nil {
		return "", localasset.ResourceMissing()
	}
	tmpPath, size, contentType, cleanup, err := s.downloadRemoteArtifactTemp(ctx, artifactURL, maxBytes)
	if err != nil {
		return "", err
	}
	defer cleanup()

	f, err := os.Open(tmpPath)
	if err != nil {
		return "", err
	}
	defer f.Close()

	detectedMime := localasset.DetectUploadedMimeType(f, fileName, contentType)
	if _, seekErr := f.Seek(0, io.SeekStart); seekErr != nil {
		return "", seekErr
	}
	hasher := sha256.New()
	if _, copyErr := io.Copy(hasher, f); copyErr != nil {
		return "", copyErr
	}
	shaHex := hex.EncodeToString(hasher.Sum(nil))
	if _, seekErr := f.Seek(0, io.SeekStart); seekErr != nil {
		return "", seekErr
	}

	cred, _, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return "", err
	}
	presign, err := s.client.PresignUpload(ctx, cred, []cloudsync.PresignUploadItem{{
		SHA256:    shaHex,
		SizeBytes: size,
		MimeType:  detectedMime,
	}})
	if err != nil {
		return "", err
	}
	if len(presign.Items) == 0 {
		return "", kernel.NewAppError(http.StatusBadGateway, "云端未返回上传预签名信息")
	}
	item := presign.Items[0]
	if !item.Exists {
		if upErr := s.client.UploadBlob(ctx, item.UploadURL, item.Headers, f, size, detectedMime); upErr != nil {
			return "", upErr
		}
		confirm, confErr := s.client.ConfirmBlobs(ctx, cred, []string{shaHex})
		if confErr != nil {
			return "", confErr
		}
		okConfirmed := false
		for _, h := range confirm.Confirmed {
			if strings.EqualFold(strings.TrimSpace(h), shaHex) {
				okConfirmed = true
				break
			}
		}
		if !okConfirmed {
			return "", kernel.NewAppError(http.StatusBadGateway, "云端对象存储确认失败")
		}
	}
	return shaHex, nil
}

// AdoptRemoteArtifact downloads a validated presigned HTTP(S) media artifact into
// an OS temp file, probes basic MP4/image dimensions with pure Go, uploads it to
// COS Cloud-Space, and registers web_cloud_resources without touching <dataDir>/resources/.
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
	tmpPath, written, contentType, cleanup, err := s.downloadRemoteArtifactTemp(ctx, artifactURL, maxBytes)
	if err != nil {
		return nil, err
	}
	defer cleanup()

	tmp, err := os.Open(tmpPath)
	if err != nil {
		return nil, err
	}
	defer tmp.Close()

	mimeType := localasset.DetectUploadedMimeType(tmp, fileName, contentType)
	kind := localasset.NormalizeKind(mediaType, mimeType)
	var w, h int
	var durMs int64
	if kind == "video" {
		if _, sErr := tmp.Seek(0, io.SeekStart); sErr == nil {
			w, h, durMs = playback.ProbeVideoReader(tmp, written)
		}
	} else if kind == "image" {
		if _, sErr := tmp.Seek(0, io.SeekStart); sErr == nil {
			if cfg, _, decErr := image.DecodeConfig(io.LimitReader(tmp, 64<<10)); decErr == nil {
				w, h = cfg.Width, cfg.Height
			}
		}
	}
	if w <= 0 && fallbackW > 0 {
		w = fallbackW
	}
	if h <= 0 && fallbackH > 0 {
		h = fallbackH
	}
	if durMs <= 0 && fallbackDurMs > 0 {
		durMs = fallbackDurMs
	}
	name := strings.TrimSpace(filepath.Base(fileName))
	if name == "" || name == "." || name == "/" {
		name = "generated." + localasset.ExtensionFromMimeType(mimeType)
	}
	return s.StoreFile(ctx, userID, cleanIdentity, kind, name, mimeType, tmpPath, w, h, durMs)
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
