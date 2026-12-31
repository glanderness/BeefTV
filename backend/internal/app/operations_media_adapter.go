package app

import (
	"context"
	"io"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/operations"
)

func (s *operationSession) InspectRemoteMedia(ctx context.Context, u string, r operations.RemoteMediaInspectRequest) (operations.MediaResult, bool, error) {
	if _, err := s.OwnedReadyResource(u, r.ResourceID); err != nil { return operations.MediaResult{}, false, err }
	if i, ok := s.service.resourceDomain().CloudMedia().(operations.RemoteMediaInspector); ok { return i.InspectRemoteMedia(ctx, u, r) }
	return operations.MediaResult{}, false, nil
}

func (s *operationSession) OpenMediaResource(ctx context.Context, u, id string) (io.ReadCloser, error) {
	if err := ctx.Err(); err != nil { return nil, err }
	if _, err := s.OwnedReadyResource(u, id); err != nil { return nil, err }
	_, r, err := localasset.OpenOwnedResourceWithRepo(ctx, s.service.resourceDomain(), s.repo, s.service.dataDir, u, id)
	if err != nil { return nil, operations.PreconditionFailed("media_read_failed", "素材暂时无法读取", nil) }
	return r, err
}

var _ interface { operations.MediaSourceOpener; operations.RemoteMediaInspector } = (*operationSession)(nil)
