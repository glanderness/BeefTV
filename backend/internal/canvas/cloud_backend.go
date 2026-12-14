package canvas

import (
	"context"
	"encoding/json"

	"infinite-canvas/backend/internal/model"
)

// CloudBackend routes canvas, folder, drawing, history, and space-scoped
// resource ownership checks directly to remote Cloud Sync storage without
// writing canvas documents or media blobs to the local runtime database/disk.
type CloudBackend interface {
	ListCanvasSummaries(ctx context.Context, userID string) ([]UserDataSummary, error)
	ListCanvasesPage(ctx context.Context, userID string, page, pageSize int, projectID, search, sortMode, archived string) (CanvasLibraryPage, error)
	GetCanvasProject(ctx context.Context, userID, canvasID string) (*model.CanvasProject, error)
	GetCanvasRevision(ctx context.Context, userID, canvasID string) (int64, error)
	PutCanvasProject(ctx context.Context, userID string, project *model.CanvasProject, expectedRevision int64, allowReviveDeleted bool) (UserDataSummary, error)
	SetCanvasArchived(ctx context.Context, userID, canvasID string, archived bool) (UserDataSummary, []string, error)
	DeleteCanvasProject(ctx context.Context, userID, canvasID string) error
	CanvasHistory(ctx context.Context, userID, canvasID string) (CanvasHistoryList, error)
	CanvasHistorySnapshot(ctx context.Context, userID, canvasID, snapshotID string) (*model.CanvasSnapshot, error)
	RestoreCanvasHistory(ctx context.Context, userID, canvasID, snapshotID string, expectedRevision int64) (UserDataSummary, error)
	ListCanvasFolders(ctx context.Context, userID string) ([]model.CanvasLibraryFolder, error)
	UpsertCanvasFolder(ctx context.Context, userID, folderID string, raw json.RawMessage) (model.CanvasLibraryFolder, error)
	DeleteCanvasFolder(ctx context.Context, userID, folderID string) error
	ListCanvasDrawings(ctx context.Context, userID, canvasID string) ([]CanvasDrawingDocument, error)
	GetCanvasDrawing(ctx context.Context, userID, canvasID, drawingID string) (CanvasDrawingDocument, error)
	UpsertCanvasDrawing(ctx context.Context, userID, canvasID, drawingID string, raw json.RawMessage) (CanvasDrawingDocument, error)
	DeleteCanvasDrawing(ctx context.Context, userID, canvasID, drawingID string) error
	OwnedReadyResource(ctx context.Context, userID, resourceID string) (*model.Resource, error)
}
