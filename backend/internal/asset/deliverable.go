package asset

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"

	"gorm.io/gorm"
)

// StoreDeliverableWithService routes deliverables through CloudResourceStore when active
// so ProfileWeb never writes assistant deliverable files into `<dataDir>/resources/`.
func StoreDeliverableWithService(
	svc *Service,
	repo *repository.Repository,
	dataDir, userID, uploadKey, fileName, mimeType string,
	content []byte,
	generatedLimitMB, storedLimitGB, dailyUploadLimitMB int64,
) (*model.Resource, error) {
	if svc != nil && svc.CloudStore() != nil {
		size := int64(len(content))
		if size <= 0 {
			return nil, kernel.BadAuthRequest("导出内容不能为空")
		}
		if generatedLimitMB > 0 && size > generatedLimitMB*(1<<20) {
			return nil, kernel.BadAuthRequest(fmt.Sprintf("文件不能超过 %dMB", generatedLimitMB))
		}
		ctx := svc.effectiveContext()
		if key := strings.TrimSpace(uploadKey); key != "" {
			if existing, err := svc.CloudStore().LookupReadyByUploadKey(ctx, userID, key); err == nil && existing != nil {
				return existing, nil
			} else if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, err
			}
		}
		key := strings.TrimSpace(uploadKey)
		var keyPtr *string
		if key != "" {
			keyPtr = &key
		}
		res, _, err := svc.CloudStore().StoreStream(ctx, userID, "file", fileName, mimeType, size, 0, 0, 0, bytes.NewReader(content), keyPtr)
		return res, err
	}
	return StoreDeliverable(repo, dataDir, userID, uploadKey, fileName, mimeType, content, generatedLimitMB, storedLimitGB, dailyUploadLimitMB)
}

// ExportArchiveWithService streams a temporary canvas export ZIP through CloudResourceStore
// in ProfileWeb (writing zero bytes under `<dataDir>/resources/`) or local FileStore on desktop.
func ExportArchiveWithService(
	ctx context.Context,
	svc *Service,
	repo *repository.Repository,
	dataDir, userID, operationID string,
	generatedLimitMB, storedLimitGB, dailyUploadLimitMB int64,
	writeArchive func(io.Writer) error,
) (*model.Resource, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	key := "project-export:" + operationID
	isCloud := svc != nil && svc.CloudStore() != nil
	if isCloud {
		if existing, err := svc.CloudStore().LookupReadyByUploadKey(ctx, userID, key); err == nil && existing != nil {
			return existing, nil
		} else if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
	} else {
		if repo == nil || strings.TrimSpace(dataDir) == "" {
			return nil, kernel.NewAppError(500, "本地文件存储暂不可用")
		}
		if existing, err := repo.ResourceByUploadKey(userID, key); err == nil {
			if existing.Status == model.ResourceStatusReady {
				return existing, nil
			}
			return nil, kernel.NewAppError(409, "工程包正在保存，请稍候重试")
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
	}

	tmpDir := ""
	if !isCloud {
		tmpDir = filepath.Join(dataDir, "tmp")
		if err := os.MkdirAll(tmpDir, 0700); err != nil {
			return nil, err
		}
	}
	file, err := os.CreateTemp(tmpDir, "project-export-*.zip")
	if err != nil {
		return nil, err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if err := writeArchive(file); err != nil {
		return nil, kernel.NewAppError(409, err.Error())
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if generatedLimitMB > 0 && (info.Size() <= 0 || info.Size() > generatedLimitMB*(1<<20)) {
		return nil, kernel.BadAuthRequest(fmt.Sprintf("工程包不能超过 %dMB", generatedLimitMB))
	}
	if _, err := file.Seek(0, 0); err != nil {
		return nil, err
	}
	if isCloud {
		res, _, err := svc.CloudStore().StoreStream(ctx, userID, "file", "BeefTV-project.zip", "application/zip", info.Size(), 0, 0, 0, file, &key)
		return res, err
	}
	if storedLimitGB > 0 {
		stored, err := repo.UserStoredFileBytes(userID)
		if err != nil {
			return nil, err
		}
		if stored+info.Size() >= storedLimitGB*(1<<30) {
			return nil, kernel.NewAppError(429, "工程包超过工作区存储额度")
		}
	}
	if dailyUploadLimitMB > 0 {
		day := time.Now().UTC().Format("2006-01-02")
		if err := repo.ReserveIdentifiedDailyUpload(userID, day, key, info.Size(), dailyUploadLimitMB*(1<<20)); err != nil {
			if errors.Is(err, repository.ErrDailyUploadLimitExceeded) {
				return nil, kernel.NewAppError(429, "工程包超过今日保存额度")
			}
			return nil, err
		}
	}
	localSvc := NewService(Dependencies{Repository: NewRepository(repo), Blobs: NewFileStore(dataDir), LocalStorage: true})
	resource, _, err := localSvc.Store(userID, "file", "BeefTV-project.zip", "application/zip", info.Size(), 0, 0, 0, file, &key)
	return resource, err
}

// StoreDeliverable persists an assistant-generated or script-generated file as
// an owned local Resource using the existing FileStore and quota checks.
func StoreDeliverable(
	repo *repository.Repository,
	dataDir, userID, uploadKey, fileName, mimeType string,
	content []byte,
	generatedLimitMB, storedLimitGB, dailyUploadLimitMB int64,
) (*model.Resource, error) {
	if repo == nil || dataDir == "" {
		return nil, kernel.NewAppError(500, "本地文件存储暂不可用")
	}
	if existing, err := repo.ResourceByUploadKey(userID, uploadKey); err == nil {
		if existing.Status == model.ResourceStatusReady {
			return existing, nil
		}
		return nil, kernel.NewAppError(409, "文件正在保存，请稍候重试")
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}

	size := int64(len(content))
	if generatedLimitMB > 0 && size > generatedLimitMB*(1<<20) {
		return nil, kernel.BadAuthRequest(fmt.Sprintf("文件不能超过 %dMB", generatedLimitMB))
	}
	if storedLimitGB > 0 {
		stored, err := repo.UserStoredFileBytes(userID)
		if err != nil {
			return nil, err
		}
		if stored+size >= storedLimitGB*(1<<30) {
			return nil, kernel.NewAppError(429, "文件超过工作区存储额度")
		}
	}
	if dailyUploadLimitMB > 0 && size > 0 {
		day := time.Now().UTC().Format("2006-01-02")
		if err := repo.ReserveIdentifiedDailyUpload(userID, day, uploadKey, size, dailyUploadLimitMB*(1<<20)); err != nil {
			if errors.Is(err, repository.ErrDailyUploadLimitExceeded) {
				return nil, kernel.NewAppError(429, "文件超过今日保存额度")
			}
			return nil, err
		}
	}
	svc := NewService(Dependencies{
		Repository:   NewRepository(repo),
		Blobs:        NewFileStore(dataDir),
		LocalStorage: true,
	})
	resource, _, err := svc.Store(userID, "file", fileName, mimeType, size, 0, 0, 0, bytes.NewReader(content), &uploadKey)
	return resource, err
}

// OpenOwnedResourceWithRepo opens a ready resource through CloudResourceStore when active,
// or through repo + FileStore on desktop SQLite so transaction-bound callers never open a second DB connection.
func OpenOwnedResourceWithRepo(ctx context.Context, svc *Service, repo *repository.Repository, dataDir, userID, resourceID string) (*model.Resource, io.ReadCloser, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	if svc != nil && svc.CloudStore() != nil {
		return svc.WithContext(ctx).Open(userID, resourceID)
	}
	localSvc := NewService(Dependencies{
		Repository: NewRepository(repo),
		Blobs:      NewFileStore(dataDir),
		DataDir:    dataDir,
	})
	return localSvc.WithContext(ctx).Open(userID, resourceID)
}
