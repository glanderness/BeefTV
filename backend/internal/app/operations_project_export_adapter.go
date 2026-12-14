package app

import (
	"context"
	"encoding/json"
	"io"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func (s *operationSession) ExportCanvasProjectArchive(ctx context.Context, userID, operationID string, document json.RawMessage) (*model.Resource, error) {
	if s.tx == nil {
		return nil, operations.PreconditionFailed("export_transaction_required", "工程导出需要业务事务", nil)
	}
	if ctx == nil {
		ctx = context.Background()
	}
	policy, err := s.service.runtimePolicyWithRepo(s.repo)
	if err != nil {
		return nil, err
	}
	resSvc := s.service.resourceDomain().WithContext(ctx)
	return localasset.ExportArchiveWithService(ctx, resSvc, s.repo, s.service.dataDir, userID, operationID,
		policy.Resource.GeneratedFileMB, policy.Resource.StoredFileGB, policy.Resource.DailyUploadMB,
		func(w io.Writer) error {
			err := canvas.WriteProjectArchive(ctx, w, document, projectArchiveSources{s: s, userID: userID})
			if err != nil {
				return operations.PreconditionFailed("project_export_source_unavailable", err.Error(), nil)
			}
			return nil
		})
}

type projectArchiveSources struct {
	s      *operationSession
	userID string
}

func (o projectArchiveSources) OpenArchiveMedia(ctx context.Context, resourceID string) (canvas.ArchiveMedia, error) {
	if err := ctx.Err(); err != nil {
		return canvas.ArchiveMedia{}, err
	}
	resource, err := o.s.OwnedReadyResource(o.userID, resourceID)
	if err != nil {
		return canvas.ArchiveMedia{}, err
	}
	_, body, err := localasset.OpenOwnedResourceWithRepo(ctx, o.s.service.resourceDomain(), o.s.repo, o.s.service.dataDir, o.userID, resourceID)
	if err != nil {
		return canvas.ArchiveMedia{}, err
	}
	return canvas.ArchiveMedia{Body: body, MimeType: resource.MimeType, Bytes: resource.Size}, nil
}

func (s *operationSession) SaveAssistantDeliverableFile(ctx context.Context, userID, uploadKey, fileName, mimeType string, content []byte) (*model.Resource, error) {
	if s.tx == nil {
		return nil, operations.PreconditionFailed("export_transaction_required", "导出交付文件需要业务事务", nil)
	}
	policy, err := s.service.runtimePolicyWithRepo(s.repo)
	if err != nil {
		return nil, err
	}
	resSvc := s.service.resourceDomain().WithContext(ctx)
	return localasset.StoreDeliverableWithService(resSvc, s.repo, s.service.dataDir, userID, uploadKey, fileName, mimeType, content, int64(policy.Resource.GeneratedFileMB), int64(policy.Resource.StoredFileGB), int64(policy.Resource.DailyUploadMB))
}

var _ operations.CanvasProjectExporter = (*operationSession)(nil)
var _ operations.DeliverableFileSaver = (*operationSession)(nil)
