package cloudsync

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
)

const maxConflictMergeRetries = 2

func ErrNotConnected() error {
	return &kernel.AppError{
		Status:  http.StatusUnauthorized,
		Code:    http.StatusUnauthorized,
		Reason:  ReasonNotConnected,
		Message: "尚未连接 BeefTV 账号，请先在设置中登录连接后再使用云同步",
	}
}

// Service orchestrates local SQLite + FileStore cloud sync against the remote
// BeefTV sync API and COS presigned blob storage.
type Service struct {
	db         *gorm.DB
	fileStore  *asset.FileStore
	creds      CredentialProvider
	client     *Client
	deviceName string
	tempDir    string

	mu              sync.RWMutex
	onCanvasChanged func(userID, canvasID string, revision int64)
}

func NewService(db *gorm.DB, fileStore *asset.FileStore, creds CredentialProvider, deviceName string) *Service {
	name := strings.TrimSpace(deviceName)
	if name == "" {
		if host, err := os.Hostname(); err == nil && strings.TrimSpace(host) != "" {
			name = strings.TrimSpace(host)
		} else {
			name = "BeefTV Desktop"
		}
	}
	return &Service{
		db:         db,
		fileStore:  fileStore,
		creds:      creds,
		client:     NewClient(nil, nil),
		deviceName: name,
	}
}

func (s *Service) SetTempDir(dir string) {
	if s == nil {
		return
	}
	s.tempDir = strings.TrimSpace(dir)
}

func (s *Service) SetOnCanvasChanged(fn func(userID, canvasID string, revision int64)) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.onCanvasChanged = fn
	s.mu.Unlock()
}

func (s *Service) notifyCanvasChanged(userID, canvasID string, revision int64) {
	s.mu.RLock()
	fn := s.onCanvasChanged
	s.mu.RUnlock()
	if fn != nil {
		fn(userID, canvasID, revision)
	}
}

func (s *Service) resolveCred() (Credential, error) {
	if s == nil || s.creds == nil {
		return Credential{}, ErrNotConnected()
	}
	return s.creds.ResolveCloudSyncCredential()
}

func (s *Service) countLocalSynced(localUserID string) int {
	var count int64
	_ = s.db.Model(&model.CloudSyncCanvasState{}).
		Where("user_id = ? AND last_synced_cloud_rev > 0", localUserID).
		Count(&count).Error
	return int(count)
}

func (s *Service) Status(ctx context.Context, localUserID string) (SyncStatus, error) {
	localCount := s.countLocalSynced(localUserID)
	cred, err := s.resolveCred()
	if err != nil {
		var appErr *kernel.AppError
		if errors.As(err, &appErr) && appErr.Reason == ReasonNotConnected {
			return SyncStatus{
				Connected:        false,
				Enabled:          false,
				DeviceName:       s.deviceName,
				LocalSyncedCount: localCount,
			}, nil
		}
		return SyncStatus{}, err
	}
	status, err := s.client.GetStatus(ctx, cred)
	if err != nil {
		return SyncStatus{}, err
	}
	status.Connected = true
	status.DeviceName = s.deviceName
	status.LocalSyncedCount = localCount
	return status, nil
}

func (s *Service) ListCanvases(ctx context.Context, localUserID string) ([]MergedCanvasItem, error) {
	var localProjects []model.CanvasProject
	if err := s.db.Where("user_id = ?", localUserID).Order("updated_at DESC").Find(&localProjects).Error; err != nil {
		return nil, fmt.Errorf("读取本地画布列表失败: %w", err)
	}
	var states []model.CloudSyncCanvasState
	if err := s.db.Where("user_id = ?", localUserID).Find(&states).Error; err != nil {
		return nil, fmt.Errorf("读取云同步状态失败: %w", err)
	}
	stateByID := make(map[string]model.CloudSyncCanvasState, len(states))
	for _, st := range states {
		stateByID[st.CanvasID] = st
	}
	localByID := make(map[string]model.CanvasProject, len(localProjects))
	for _, p := range localProjects {
		localByID[p.ID] = p
	}

	remoteByID := map[string]CloudCanvasSummary{}
	if cred, credErr := s.resolveCred(); credErr == nil {
		remoteItems, err := s.client.ListCanvases(ctx, cred)
		if err != nil {
			return nil, err
		}
		for _, item := range remoteItems {
			if item.Deleted {
				continue
			}
			remoteByID[item.CanvasID] = item
		}
	}

	allIDs := make(map[string]struct{}, len(localByID)+len(remoteByID))
	for id := range localByID {
		allIDs[id] = struct{}{}
	}
	for id := range remoteByID {
		allIDs[id] = struct{}{}
	}

	items := make([]MergedCanvasItem, 0, len(allIDs))
	for id := range allIDs {
		localProj, hasLocal := localByID[id]
		remoteProj, hasRemote := remoteByID[id]
		state, hasState := stateByID[id]

		item := MergedCanvasItem{
			CanvasID:    id,
			LocalExists: hasLocal,
			CloudExists: hasRemote,
		}
		if hasLocal {
			item.Title = localProj.Title
			item.LocalRevision = localProj.Revision
			ts := localProj.UpdatedAt.UTC()
			item.LocalUpdatedAt = &ts
		}
		if hasRemote {
			if item.Title == "" {
				item.Title = remoteProj.Title
			}
			item.CloudRevision = remoteProj.CloudRevision
			item.LastEditorName = remoteProj.LastEditorName
			item.LastDeviceName = remoteProj.LastDeviceName
			item.ResourceCount = remoteProj.ResourceCount
			if !remoteProj.UpdatedAt.IsZero() {
				ts := remoteProj.UpdatedAt.Time.UTC()
				item.CloudUpdatedAt = &ts
			}
		}
		if hasState {
			item.LastSyncedCloudRev = state.LastSyncedCloudRev
			item.LastSyncedLocalRev = state.LastSyncedLocalRev
			item.LastSyncedAt = state.LastSyncedAt
			item.LastError = state.LastError
		}
		item.SyncState = s.classifyCanvasSyncState(localUserID, localProj, hasLocal, remoteProj, hasRemote, state, hasState)
		items = append(items, item)
	}

	sort.Slice(items, func(i, j int) bool {
		ti := latestCanvasTimestamp(items[i])
		tj := latestCanvasTimestamp(items[j])
		if !ti.Equal(tj) {
			return ti.After(tj)
		}
		return items[i].CanvasID < items[j].CanvasID
	})
	return items, nil
}

func latestCanvasTimestamp(item MergedCanvasItem) time.Time {
	var best time.Time
	if item.LocalUpdatedAt != nil && item.LocalUpdatedAt.After(best) {
		best = *item.LocalUpdatedAt
	}
	if item.CloudUpdatedAt != nil && item.CloudUpdatedAt.After(best) {
		best = *item.CloudUpdatedAt
	}
	return best
}

func (s *Service) classifyCanvasSyncState(
	localUserID string,
	local model.CanvasProject,
	hasLocal bool,
	remote CloudCanvasSummary,
	hasRemote bool,
	state model.CloudSyncCanvasState,
	hasState bool,
) string {
	switch {
	case hasLocal && !hasRemote:
		return SyncStateLocalOnly
	case !hasLocal && hasRemote:
		return SyncStateCloudOnly
	case !hasLocal && !hasRemote:
		return SyncStateSynced
	}

	drawings, _ := s.loadLocalDrawings(localUserID, local.ID)
	localHash := ComputeContentHash(local.Title, local.PayloadJSON, drawingsToRefs(drawings))

	if !hasState || state.LastSyncedCloudRev <= 0 {
		if remote.ContentHash != "" && remote.ContentHash == localHash {
			return SyncStateSynced
		}
		return SyncStateDiverged
	}

	localChanged := local.Revision > state.LastSyncedLocalRev && (state.LastSyncedContentHash == "" || localHash != state.LastSyncedContentHash)
	cloudChanged := remote.CloudRevision > state.LastSyncedCloudRev

	switch {
	case localChanged && cloudChanged:
		return SyncStateDiverged
	case localChanged:
		return SyncStateAhead
	case cloudChanged:
		return SyncStateBehind
	default:
		return SyncStateSynced
	}
}

func (s *Service) PushCanvas(ctx context.Context, localUserID, canvasID string, opts PushOptions) (PushResult, error) {
	canvasID = strings.TrimSpace(canvasID)
	if canvasID == "" {
		return PushResult{}, kernel.BadAuthRequest("画布 ID 必填")
	}
	cred, err := s.resolveCred()
	if err != nil {
		return PushResult{}, err
	}

	project, err := s.loadLocalCanvas(localUserID, canvasID)
	if err != nil {
		return PushResult{}, err
	}
	drawings, err := s.loadLocalDrawings(localUserID, canvasID)
	if err != nil {
		return PushResult{}, err
	}
	state := s.loadSyncState(localUserID, canvasID)
	baseRev := state.LastSyncedCloudRev
	basePayload := state.LastSyncedPayloadJSON

	totalUploaded := 0
	totalReused := 0
	merged := false
	var allConflicts []ConflictNodeInfo

	for attempt := 0; attempt <= maxConflictMergeRetries; attempt++ {
		resourceIDs, err := collectCanvasResourceIDs(project.PayloadJSON, drawings)
		if err != nil {
			return PushResult{}, err
		}
		prepared, err := s.prepareLocalResources(localUserID, resourceIDs)
		if err != nil {
			return PushResult{}, err
		}
		up, re, err := s.uploadMissingBlobs(ctx, cred, prepared)
		if err != nil {
			s.recordSyncError(localUserID, canvasID, err)
			return PushResult{}, err
		}
		totalUploaded += up
		totalReused += re

		resourceRefs := make([]SyncResourceRef, 0, len(prepared))
		for _, p := range prepared {
			resourceRefs = append(resourceRefs, p.Ref)
		}
		drawingRefs := drawingsToRefs(drawings)
		summary := strings.TrimSpace(opts.Summary)
		if summary == "" {
			if merged {
				summary = "自动合并冲突后同步"
			} else {
				summary = "同步本地修改"
			}
		}

		putResp, putErr := s.client.PutCanvas(ctx, cred, canvasID, PutCanvasRequest{
			BaseRevision: baseRev,
			Title:        project.Title,
			PayloadJSON:  project.PayloadJSON,
			Drawings:     drawingRefs,
			Resources:    resourceRefs,
			DeviceName:   s.deviceName,
			Summary:      summary,
		})
		if putErr == nil {
			now := time.Now().UTC()
			if !putResp.UpdatedAt.IsZero() {
				now = putResp.UpdatedAt.Time.UTC()
			}
			contentHash := ComputeContentHash(project.Title, project.PayloadJSON, drawingRefs)
			if saveErr := s.saveSyncState(model.CloudSyncCanvasState{
				CanvasID:              canvasID,
				UserID:                localUserID,
				SyncEnabled:           true,
				LastSyncedCloudRev:    putResp.CloudRevision,
				LastSyncedLocalRev:    project.Revision,
				LastSyncedContentHash: contentHash,
				LastSyncedPayloadJSON: project.PayloadJSON,
				LastSyncedAt:          &now,
				LastError:             "",
				UpdatedAt:             time.Now().UTC(),
			}); saveErr != nil {
				return PushResult{}, saveErr
			}
			if merged {
				s.notifyCanvasChanged(localUserID, canvasID, project.Revision)
			}
			return PushResult{
				CanvasID:      canvasID,
				Title:         project.Title,
				CloudRevision: putResp.CloudRevision,
				LocalRevision: project.Revision,
				ContentHash:   putResp.ContentHash,
				UploadedBlobs: totalUploaded,
				ReusedBlobs:   totalReused,
				Merged:        merged,
				ConflictCount: len(allConflicts),
				ConflictNodes: allConflicts,
				UpdatedAt:     now,
			}, nil
		}

		var conflictErr *ConflictError
		if !errors.As(putErr, &conflictErr) || !opts.AutoResolve || attempt >= maxConflictMergeRetries {
			s.recordSyncError(localUserID, canvasID, putErr)
			return PushResult{}, putErr
		}

		// Auto-resolve 409 conflict: pull latest remote, download its blobs, save
		// local before_merge snapshot, run 3-way merge, persist locally, and retry.
		remoteDetail, err := s.client.GetCanvas(ctx, cred, canvasID)
		if err != nil {
			s.recordSyncError(localUserID, canvasID, err)
			return PushResult{}, err
		}
		if _, _, dlErr := s.ensureRemoteResourcesLocal(ctx, cred, localUserID, remoteDetail.Resources); dlErr != nil {
			s.recordSyncError(localUserID, canvasID, dlErr)
			return PushResult{}, dlErr
		}
		if snapErr := s.saveLocalCanvasSnapshot(project, "before_merge"); snapErr != nil {
			return PushResult{}, snapErr
		}

		actorLabel := s.resolveActorLabel(opts.ActorLabel, cred)
		mergeRes, mergeErr := MergeCanvasPayloads(basePayload, remoteDetail.PayloadJSON, project.PayloadJSON, actorLabel)
		if mergeErr != nil {
			return PushResult{}, mergeErr
		}
		mergedTitle := mergeRes.Title
		if mergedTitle == "" {
			mergedTitle = remoteDetail.Title
		}
		if mergedTitle == "" {
			mergedTitle = project.Title
		}
		mergedDrawingRefs := MergeDrawings(remoteDetail.Drawings, drawingRefs)
		updatedProject, updatedDrawings, applyErr := s.applyCanvasLocally(localUserID, project, canvasID, mergedTitle, mergeRes.PayloadJSON, mergedDrawingRefs)
		if applyErr != nil {
			return PushResult{}, applyErr
		}

		project = updatedProject
		drawings = updatedDrawings
		baseRev = remoteDetail.CloudRevision
		basePayload = remoteDetail.PayloadJSON
		merged = true
		allConflicts = append(allConflicts, mergeRes.ConflictNodes...)
	}

	return PushResult{}, kernel.NewAppError(http.StatusConflict, "云端并发修改过于频繁，自动合并重试次数已用尽，请稍后重试")
}

func (s *Service) PullCanvas(ctx context.Context, localUserID, canvasID string, opts PullOptions) (PullResult, error) {
	canvasID = strings.TrimSpace(canvasID)
	if canvasID == "" {
		return PullResult{}, kernel.BadAuthRequest("画布 ID 必填")
	}
	cred, err := s.resolveCred()
	if err != nil {
		return PullResult{}, err
	}

	remoteDetail, err := s.client.GetCanvas(ctx, cred, canvasID)
	if err != nil {
		s.recordSyncError(localUserID, canvasID, err)
		return PullResult{}, err
	}
	downloaded, reused, err := s.ensureRemoteResourcesLocal(ctx, cred, localUserID, remoteDetail.Resources)
	if err != nil {
		s.recordSyncError(localUserID, canvasID, err)
		return PullResult{}, err
	}

	state := s.loadSyncState(localUserID, canvasID)
	localProj, localErr := s.loadLocalCanvas(localUserID, canvasID)
	hasLocal := localErr == nil
	if localErr != nil && !errors.Is(localErr, gorm.ErrRecordNotFound) {
		var appErr *kernel.AppError
		if !(errors.As(localErr, &appErr) && appErr.Status == http.StatusNotFound) {
			return PullResult{}, localErr
		}
	}

	targetTitle := remoteDetail.Title
	targetPayload := remoteDetail.PayloadJSON
	targetDrawings := remoteDetail.Drawings
	merged := false
	var conflictNodes []ConflictNodeInfo

	if hasLocal {
		localDrawings, err := s.loadLocalDrawings(localUserID, canvasID)
		if err != nil {
			return PullResult{}, err
		}
		localHash := ComputeContentHash(localProj.Title, localProj.PayloadJSON, drawingsToRefs(localDrawings))
		remoteHash := ComputeContentHash(remoteDetail.Title, remoteDetail.PayloadJSON, remoteDetail.Drawings)

		hasLocalUnsynced := false
		if !opts.ForceOverwrite && localHash != remoteHash {
			if state.LastSyncedCloudRev > 0 {
				hasLocalUnsynced = localProj.Revision > state.LastSyncedLocalRev && (state.LastSyncedContentHash == "" || localHash != state.LastSyncedContentHash)
			} else if strings.TrimSpace(localProj.PayloadJSON) != "" {
				hasLocalUnsynced = true
			}
		}

		if hasLocalUnsynced {
			if snapErr := s.saveLocalCanvasSnapshot(localProj, "before_merge"); snapErr != nil {
				return PullResult{}, snapErr
			}
			actorLabel := s.resolveActorLabel(opts.ActorLabel, cred)
			mergeRes, mergeErr := MergeCanvasPayloads(state.LastSyncedPayloadJSON, remoteDetail.PayloadJSON, localProj.PayloadJSON, actorLabel)
			if mergeErr != nil {
				return PullResult{}, mergeErr
			}
			if mergeRes.Title != "" {
				targetTitle = mergeRes.Title
			}
			targetPayload = mergeRes.PayloadJSON
			targetDrawings = MergeDrawings(remoteDetail.Drawings, drawingsToRefs(localDrawings))
			merged = true
			conflictNodes = mergeRes.ConflictNodes
		} else if opts.ForceOverwrite && localHash != remoteHash {
			_ = s.saveLocalCanvasSnapshot(localProj, "before_merge")
		}
	}

	var existingPtr *model.CanvasProject
	if hasLocal {
		existingPtr = localProj
	}
	savedProj, _, err := s.applyCanvasLocally(localUserID, existingPtr, canvasID, targetTitle, targetPayload, targetDrawings)
	if err != nil {
		return PullResult{}, err
	}

	now := time.Now().UTC()
	remoteHash := ComputeContentHash(remoteDetail.Title, remoteDetail.PayloadJSON, remoteDetail.Drawings)
	syncedLocalRev := savedProj.Revision
	if merged {
		// Leave LastSyncedLocalRev behind savedProj.Revision so status classifies as "ahead"
		// (the merged local result is ready to push back up).
		syncedLocalRev = savedProj.Revision - 1
	}
	if err := s.saveSyncState(model.CloudSyncCanvasState{
		CanvasID:              canvasID,
		UserID:                localUserID,
		SyncEnabled:           true,
		LastSyncedCloudRev:    remoteDetail.CloudRevision,
		LastSyncedLocalRev:    syncedLocalRev,
		LastSyncedContentHash: remoteHash,
		LastSyncedPayloadJSON: remoteDetail.PayloadJSON,
		LastSyncedAt:          &now,
		LastError:             "",
		UpdatedAt:             now,
	}); err != nil {
		return PullResult{}, err
	}

	s.notifyCanvasChanged(localUserID, canvasID, savedProj.Revision)
	return PullResult{
		CanvasID:        canvasID,
		Title:           savedProj.Title,
		CloudRevision:   remoteDetail.CloudRevision,
		LocalRevision:   savedProj.Revision,
		ContentHash:     remoteDetail.ContentHash,
		DownloadedBlobs: downloaded,
		ReusedBlobs:     reused,
		Merged:          merged,
		ConflictCount:   len(conflictNodes),
		ConflictNodes:   conflictNodes,
		UpdatedAt:       now,
	}, nil
}

func (s *Service) resolveActorLabel(override string, cred Credential) string {
	if s := strings.TrimSpace(override); s != "" {
		return s
	}
	if s := strings.TrimSpace(s.deviceName); s != "" {
		return s
	}
	if s := strings.TrimSpace(cred.AccountName); s != "" {
		return s
	}
	return "本地"
}
