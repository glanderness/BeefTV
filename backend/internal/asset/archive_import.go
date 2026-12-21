package asset

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"gorm.io/gorm"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

// StoreArchiveMediaWithService stores one media file extracted from an imported
// canvas ZIP archive, routing through CloudResourceStore when active or local
// FileStore on desktop SQLite with SHA-256 uploadKey deduplication.
func StoreArchiveMediaWithService(
	ctx context.Context,
	svc *Service,
	repo *repository.Repository,
	dataDir, userID, kind, fileName, mimeType, uploadKey string,
	body io.Reader,
	size, generatedLimitMB, storedLimitGB, dailyUploadLimitMB int64,
) (*model.Resource, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if size <= 0 {
		return nil, kernel.BadAuthRequest("导入媒体内容不能为空")
	}
	if generatedLimitMB > 0 && size > generatedLimitMB*(1<<20) {
		return nil, kernel.BadAuthRequest(fmt.Sprintf("导入媒体文件不能超过 %dMB", generatedLimitMB))
	}
	key := strings.TrimSpace(uploadKey)
	if svc != nil && svc.CloudStore() != nil {
		if key != "" {
			if existing, err := svc.CloudStore().LookupReadyByUploadKey(ctx, userID, key); err == nil && existing != nil {
				return existing, nil
			} else if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, err
			}
		}
		var keyPtr *string
		if key != "" {
			keyPtr = &key
		}
		res, _, err := svc.CloudStore().StoreStream(ctx, userID, kind, fileName, mimeType, size, 0, 0, 0, body, keyPtr)
		return res, err
	}
	if repo == nil || strings.TrimSpace(dataDir) == "" {
		return nil, kernel.NewAppError(500, "本地文件存储暂不可用")
	}
	if key != "" {
		if existing, err := repo.ResourceByUploadKey(userID, key); err == nil {
			if existing.Status == model.ResourceStatusReady {
				return existing, nil
			}
			return nil, kernel.NewAppError(409, "导入媒体正在保存，请稍候重试")
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
	}
	if storedLimitGB > 0 {
		stored, err := repo.UserStoredFileBytes(userID)
		if err != nil {
			return nil, err
		}
		if stored+size >= storedLimitGB*(1<<30) {
			return nil, kernel.NewAppError(429, "导入媒体超过工作区存储额度")
		}
	}
	if dailyUploadLimitMB > 0 && key != "" {
		day := time.Now().UTC().Format("2006-01-02")
		if err := repo.ReserveIdentifiedDailyUpload(userID, day, key, size, dailyUploadLimitMB*(1<<20)); err != nil {
			if errors.Is(err, repository.ErrDailyUploadLimitExceeded) {
				return nil, kernel.NewAppError(429, "导入媒体超过今日保存额度")
			}
			return nil, err
		}
	}
	var keyPtr *string
	if key != "" {
		keyPtr = &key
	}
	localSvc := NewService(Dependencies{Repository: NewRepository(repo), Blobs: NewFileStore(dataDir), LocalStorage: true})
	resource, _, err := localSvc.Store(userID, kind, fileName, mimeType, size, 0, 0, 0, body, keyPtr)
	return resource, err
}

// CopyToTempFile copies r (up to maxBytes) to a temporary file and returns its path and size.
// Callers must remove tmpPath.
func CopyToTempFile(r io.Reader, pattern string, maxBytes int64) (string, int64, error) {
	f, err := os.CreateTemp("", pattern)
	if err != nil {
		return "", 0, err
	}
	tmpPath := f.Name()
	keep := false
	defer func() {
		_ = f.Close()
		if !keep {
			_ = os.Remove(tmpPath)
		}
	}()
	n, err := io.Copy(f, io.LimitReader(r, maxBytes+1))
	if err != nil {
		return "", 0, err
	}
	if n <= 0 || (maxBytes > 0 && n > maxBytes) {
		return "", 0, kernel.BadAuthRequest("工程包体积无效或超出上限")
	}
	keep = true
	return tmpPath, n, nil
}

// ArchiveMediaSink adapts StoreArchiveMediaWithService for canvas.ImportProjectArchive.
type ArchiveMediaSink struct {
	Svc                *Service
	Repo               *repository.Repository
	DataDir            string
	UserID             string
	GeneratedLimitMB   int64
	StoredLimitGB      int64
	DailyUploadLimitMB int64
}

func (s ArchiveMediaSink) StoreArchiveMedia(ctx context.Context, kind, fileName, mimeType, uploadKey string, body io.Reader, size int64) (string, error) {
	res, err := StoreArchiveMediaWithService(ctx, s.Svc, s.Repo, s.DataDir, s.UserID, kind, fileName, mimeType, uploadKey, body, size, s.GeneratedLimitMB, s.StoredLimitGB, s.DailyUploadLimitMB)
	if err != nil {
		return "", err
	}
	return res.ID, nil
}
