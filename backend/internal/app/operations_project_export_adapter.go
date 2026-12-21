package app

import (
	"context"
	"encoding/json"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func (s *operationSession) ProjectArchiveEnv(ctx context.Context) (operations.ProjectArchiveEnv, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	policy, err := s.service.runtimePolicyWithRepo(s.repo)
	if err != nil {
		return operations.ProjectArchiveEnv{}, err
	}
	return operations.ProjectArchiveEnv{
		BeefTV: s.service.beefTV, Resources: s.service.resourceDomain().WithContext(ctx),
		Repo: s.repo, DataDir: s.service.dataDir,
		GeneratedLimitMB: policy.Resource.GeneratedFileMB, StoredLimitGB: policy.Resource.StoredFileGB, DailyUploadLimitMB: policy.Resource.DailyUploadMB,
	}, nil
}

func (s *operationSession) ExportCanvasProjectArchive(ctx context.Context, userID, operationID string, document json.RawMessage) (*model.Resource, error) {
	if s.tx == nil {
		return nil, operations.PreconditionFailed("export_transaction_required", "工程导出需要业务事务", nil)
	}
	env, err := s.ProjectArchiveEnv(ctx)
	if err != nil {
		return nil, err
	}
	return operations.ExportCanvasProjectWithEnv(ctx, s, env, userID, operationID, document)
}

func (s *operationSession) SaveAssistantDeliverableFile(ctx context.Context, userID, uploadKey, fileName, mimeType string, content []byte) (*model.Resource, error) {
	if s.tx == nil {
		return nil, operations.PreconditionFailed("export_transaction_required", "导出交付文件需要业务事务", nil)
	}
	env, err := s.ProjectArchiveEnv(ctx)
	if err != nil {
		return nil, err
	}
	return localasset.StoreDeliverableWithService(env.Resources, env.Repo, env.DataDir, userID, uploadKey, fileName, mimeType, content, env.GeneratedLimitMB, env.StoredLimitGB, env.DailyUploadLimitMB)
}

var _ operations.CanvasProjectExporter = (*operationSession)(nil)
var _ operations.ArchiveEnvProvider = (*operationSession)(nil)
var _ operations.DeliverableFileSaver = (*operationSession)(nil)
