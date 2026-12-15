package asset

import (
	"context"
	"io"

	"infinite-canvas/backend/internal/model"
)

// CloudResourceStore routes ProfileWeb resource metadata and media bytes
// directly through PostgreSQL WebCloudResource metadata + COS presigned URLs
// without writing any bytes to the local FileStore directory.
type CloudResourceStore interface {
	ListResources(ctx context.Context, userID string, limit int) ([]model.Resource, error)
	LookupResource(ctx context.Context, userID, resourceID string) (*model.Resource, error)
	LookupReadyByUploadKey(ctx context.Context, userID, uploadKey string) (*model.Resource, error)
	StoreStream(ctx context.Context, userID, kind, fileName, mimeType string, size int64, width, height int, durationMs int64, body io.Reader, uploadKey *string) (*model.Resource, bool, error)
	StoreFile(ctx context.Context, userID, identity, kind, fileName, mimeType, filePath string, width, height int, durationMs int64) (*model.Resource, error)
	PresignDownloadURL(ctx context.Context, userID, resourceID, mode string) (*model.Resource, string, error)
	OpenStream(ctx context.Context, userID, resourceID string, maxBytes int64) (*model.Resource, io.ReadCloser, int64, error)
	DeleteResourcesInSpace(ctx context.Context, userID string, resourceIDs []string) error
}
