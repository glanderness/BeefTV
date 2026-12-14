package storagecleanup

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/assets"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/playback"
	"infinite-canvas/backend/internal/repository"
)

const (
	defaultManualGraceWindow = 15 * time.Minute
	defaultUpdateGraceWindow = 24 * time.Hour
	autoGCWindowHours        = 24
	detachedScanBatchSize    = 500
)

// Options configures the unified storage cleanup domain service.
type Options struct {
	DataDir         string
	Repo            *repository.Repository
	Assets          *asset.Service
	Playback        *playback.Service
	CloudSyncActive func() bool
	MigrationActive func() bool
	ManualGrace     time.Duration
	UpdateGrace     time.Duration
	Now             func() time.Time
}

// Service owns dry-run storage inspection and safe categorized cleanup across
// local workspace directories and SQLite resource metadata.
type Service struct {
	dataDir         string
	repo            *repository.Repository
	assets          *asset.Service
	playback        *playback.Service
	cloudSyncActive func() bool
	migrationActive func() bool
	manualGrace     time.Duration
	updateGrace     time.Duration
	nowFn           func() time.Time
	runMu           sync.Mutex
}

func New(opts Options) *Service {
	manualGrace := opts.ManualGrace
	if manualGrace <= 0 {
		manualGrace = defaultManualGraceWindow
	}
	updateGrace := opts.UpdateGrace
	if updateGrace <= 0 {
		updateGrace = defaultUpdateGraceWindow
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	return &Service{
		dataDir:         strings.TrimSpace(opts.DataDir),
		repo:            opts.Repo,
		assets:          opts.Assets,
		playback:        opts.Playback,
		cloudSyncActive: opts.CloudSyncActive,
		migrationActive: opts.MigrationActive,
		manualGrace:     manualGrace,
		updateGrace:     updateGrace,
		nowFn:           nowFn,
	}
}

func (s *Service) activeBlockReason() (string, string) {
	if s.migrationActive != nil && s.migrationActive() {
		return ReasonStorageMigrationInProgress, "正在迁移存储目录，请等待迁移完成后再清理"
	}
	if s.cloudSyncActive != nil && s.cloudSyncActive() {
		return ReasonCloudSyncInProgress, "正在进行云同步传输，请等待同步完成后再清理"
	}
	return "", ""
}

func (s *Service) now() time.Time {
	if s != nil && s.nowFn != nil {
		return s.nowFn()
	}
	return time.Now()
}

type detachedBatch struct {
	resources []model.Resource
	watermark repository.SQLiteSnapshotWatermark
}

type detachedScan struct {
	unusedBatches []detachedBatch
	exportBatches []detachedBatch
	unusedCount   int
	unusedBytes   int64
	exportCount   int
	exportBytes   int64
}

func isProjectExportResource(resource model.Resource, exportReceiptIDs map[string]struct{}) bool {
	if resource.UploadKey != nil && strings.HasPrefix(strings.TrimSpace(*resource.UploadKey), "project-export:") {
		return true
	}
	_, inReceipt := exportReceiptIDs[resource.ID]
	return inReceipt
}

func (s *Service) scanDetachedResources(ctx context.Context, userID string, cutoff time.Time) (detachedScan, error) {
	var result detachedScan
	if s.repo == nil || strings.TrimSpace(userID) == "" {
		return result, nil
	}
	exportReceiptIDs, err := s.repo.ProjectExportReceiptResourceIDs(userID)
	if err != nil {
		return result, err
	}
	seenPhysical := map[string]struct{}{}
	afterID := ""
	for {
		if ctx != nil && ctx.Err() != nil {
			return result, ctx.Err()
		}
		candidates, err := s.repo.ManualResourceCleanupCandidatesAfter(userID, cutoff, afterID, detachedScanBatchSize)
		if err != nil {
			return result, err
		}
		if len(candidates) == 0 {
			break
		}
		afterID = candidates[len(candidates)-1].ID
		detached, watermark, err := s.filterDetachedCandidates(userID, candidates)
		if err != nil {
			return result, err
		}
		if len(detached) > 0 {
			detachedIDs := make([]string, 0, len(detached))
			for _, res := range detached {
				detachedIDs = append(detachedIDs, res.ID)
			}
			var unusedBatch []model.Resource
			var exportBatch []model.Resource
			for _, res := range detached {
				isExport := isProjectExportResource(res, exportReceiptIDs)
				if isExport {
					exportBatch = append(exportBatch, res)
				} else {
					unusedBatch = append(unusedBatch, res)
				}
				fileBytes := s.measureReclaimableResourceBytes(res, detachedIDs, seenPhysical)
				if isExport {
					result.exportCount++
					result.exportBytes += fileBytes
				} else {
					result.unusedCount++
					result.unusedBytes += fileBytes
				}
			}
			if len(unusedBatch) > 0 {
				result.unusedBatches = append(result.unusedBatches, detachedBatch{resources: unusedBatch, watermark: watermark})
			}
			if len(exportBatch) > 0 {
				result.exportBatches = append(result.exportBatches, detachedBatch{resources: exportBatch, watermark: watermark})
			}
		}
		if len(candidates) < detachedScanBatchSize {
			break
		}
	}
	return result, nil
}

func (s *Service) filterDetachedCandidates(userID string, candidates []model.Resource) ([]model.Resource, repository.SQLiteSnapshotWatermark, error) {
	resourceIDs := make([]string, 0, len(candidates))
	candidateSet := make(map[string]struct{}, len(candidates))
	for _, res := range candidates {
		resourceIDs = append(resourceIDs, res.ID)
		candidateSet[res.ID] = struct{}{}
	}
	snapshot, err := s.repo.ResourceReferenceSnapshot(userID, "", resourceIDs)
	if err != nil {
		return nil, repository.SQLiteSnapshotWatermark{}, err
	}
	referenced := map[string]struct{}{}
	if s.assets != nil {
		for id := range s.assets.AppearanceReferencedIDs(resourceIDs) {
			referenced[id] = struct{}{}
		}
	}
	for _, ref := range snapshot.Direct {
		if _, exists := candidateSet[ref.ResourceID]; exists {
			referenced[ref.ResourceID] = struct{}{}
		}
	}
	for _, doc := range snapshot.Documents {
		if doc.PrimaryMatchedIDs != nil || doc.SecondaryMatchedIDs != nil {
			for _, id := range doc.PrimaryMatchedIDs {
				if _, exists := candidateSet[id]; exists {
					referenced[id] = struct{}{}
				}
			}
			for _, id := range doc.SecondaryMatchedIDs {
				if _, exists := candidateSet[id]; exists {
					referenced[id] = struct{}{}
				}
			}
			continue
		}
		for id := range assets.DocumentReferencedIDs(doc.PrimaryJSON, candidateSet) {
			referenced[id] = struct{}{}
		}
		for id := range assets.DocumentReferencedIDs(doc.SecondaryJSON, candidateSet) {
			referenced[id] = struct{}{}
		}
	}
	detached := make([]model.Resource, 0, len(candidates))
	for _, res := range candidates {
		if _, pinned := referenced[res.ID]; !pinned {
			detached = append(detached, res)
		}
	}
	return detached, snapshot.Watermark, nil
}

func (s *Service) measureReclaimableResourceBytes(res model.Resource, detachedIDs []string, seenPhysical map[string]struct{}) int64 {
	if strings.TrimSpace(res.ObjectKey) == "" {
		return 0
	}
	provider := strings.ToLower(strings.TrimSpace(res.Provider))
	if provider != "" && provider != "local" {
		return 0
	}
	identity := asset.StorageIdentity(&res)
	if _, already := seenPhysical[identity]; already {
		return 0
	}
	shared, err := s.repo.ResourceStorageReferenceCount(&res, detachedIDs)
	if err != nil || shared > 0 {
		return 0
	}
	seenPhysical[identity] = struct{}{}
	if s.dataDir != "" {
		fullPath := filepath.Join(s.dataDir, "resources", filepath.FromSlash(res.ObjectKey))
		if info, statErr := os.Lstat(fullPath); statErr == nil && !info.IsDir() && info.Mode()&os.ModeSymlink == 0 {
			return info.Size()
		}
	}
	if res.Size > 0 {
		return res.Size
	}
	return 0
}

type activeChunkChecker struct {
	svc              *Service
	reservationKeys  map[string]struct{}
	reservationsLoad bool
}

func (c *activeChunkChecker) isActive(sessionID string) bool {
	if c.svc.assets != nil && c.svc.assets.HasActiveChunkSession(sessionID) {
		return true
	}
	if !c.reservationsLoad {
		c.reservationsLoad = true
		c.reservationKeys = map[string]struct{}{}
		if c.svc.repo != nil {
			if rows, err := c.svc.repo.ListUploadReservations(); err == nil {
				for _, row := range rows {
					c.reservationKeys[row.UserID+"\x00"+row.Identity] = struct{}{}
				}
			}
		}
	}
	if len(c.reservationKeys) == 0 {
		return false
	}
	metaPath := filepath.Join(c.svc.dataDir, "chunk-sessions", sessionID, "meta.json")
	payload, err := os.ReadFile(metaPath)
	if err != nil {
		return false
	}
	var meta struct {
		UserID   string `json:"userId"`
		Identity string `json:"identity"`
	}
	if json.Unmarshal(payload, &meta) != nil {
		return false
	}
	_, reserved := c.reservationKeys[strings.TrimSpace(meta.UserID)+"\x00"+strings.TrimSpace(meta.Identity)]
	return reserved
}

type tempFilesPlan struct {
	files        []diskFile
	chunkDirs    []staleChunkSessionDir
	exportTemps  []diskFile
	totalCount   int
	totalBytes   int64
	exportCount  int
	exportBytes  int64
}

func (s *Service) scanTempAndExportTemps(ctx context.Context, userID string, cutoff time.Time, crashTemps []diskFile) (tempFilesPlan, error) {
	var plan tempFilesPlan
	if s.dataDir == "" {
		return plan, nil
	}
	plan.files = append(plan.files, crashTemps...)

	cacheTmp, err := scanDirFiles(ctx, filepath.Join(s.dataDir, "cache", "tmp"), &cutoff, nil)
	if err != nil {
		return plan, err
	}
	plan.files = append(plan.files, cacheTmp...)

	rootTmp, err := scanDirFiles(ctx, filepath.Join(s.dataDir, "tmp"), &cutoff, nil)
	if err != nil {
		return plan, err
	}
	for _, f := range rootTmp {
		if isProjectExportTempName(filepath.Base(f.path)) {
			plan.exportTemps = append(plan.exportTemps, f)
		} else {
			plan.files = append(plan.files, f)
		}
	}

	if s.cloudSyncActive == nil || !s.cloudSyncActive() {
		syncTmp, err := scanDirFiles(ctx, filepath.Join(s.dataDir, "cache", "cloudsync-tmp"), &cutoff, nil)
		if err != nil {
			return plan, err
		}
		plan.files = append(plan.files, syncTmp...)
	}

	activeTasks := false
	if s.repo != nil && strings.TrimSpace(userID) != "" {
		var taskErr error
		activeTasks, taskErr = s.repo.HasActiveGenerationTasks(userID)
		if taskErr != nil {
			activeTasks = true // Fail closed on query failure.
		}
	}
	if !activeTasks {
		downloads, err := scanDirFiles(ctx, filepath.Join(s.dataDir, "cache", "artifact-downloads"), &cutoff, nil)
		if err != nil {
			return plan, err
		}
		plan.files = append(plan.files, downloads...)
	}

	updateCutoff := s.now().Add(-s.updateGrace)
	updates, err := scanDirFiles(ctx, filepath.Join(s.dataDir, "cache", "updates"), &updateCutoff, nil)
	if err != nil {
		return plan, err
	}
	plan.files = append(plan.files, updates...)

	checker := &activeChunkChecker{svc: s}
	chunkDirs, err := scanStaleChunkSessions(ctx, s.dataDir, cutoff, checker.isActive)
	if err != nil {
		return plan, err
	}
	plan.chunkDirs = chunkDirs

	plan.totalCount, plan.totalBytes = sumDiskFiles(plan.files)
	for _, dir := range plan.chunkDirs {
		plan.totalCount += dir.fileCount
		plan.totalBytes += dir.bytes
	}
	plan.exportCount, plan.exportBytes = sumDiskFiles(plan.exportTemps)
	return plan, nil
}

// Preview performs a read-only dry-run scan of all four cleanup categories.
func (s *Service) Preview(ctx context.Context, userID string) (Preview, error) {
	if s == nil {
		return Preview{}, kernel.NewAppError(http.StatusServiceUnavailable, "存储清理服务尚未就绪")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	now := s.now()
	cutoff := now.Add(-s.manualGrace)
	blockReason, _ := s.activeBlockReason()

	totalWorkspaceBytes, diskFreeBytes := workspaceDiskTotals(ctx, s.dataDir)
	if err := ctx.Err(); err != nil {
		return Preview{}, err
	}

	detached, err := s.scanDetachedResources(ctx, userID, cutoff)
	if err != nil {
		return Preview{}, err
	}
	trackedKeys := map[string]struct{}{}
	if s.repo != nil {
		trackedKeys, err = s.repo.LocalTrackedObjectKeys()
		if err != nil {
			return Preview{}, err
		}
	}
	orphanFiles, crashTemps, err := scanUntrackedResourceFiles(ctx, s.dataDir, trackedKeys, cutoff)
	if err != nil {
		return Preview{}, err
	}
	orphanCount, orphanBytes := sumDiskFiles(orphanFiles)

	previewFiles, err := scanDirFiles(ctx, filepath.Join(s.dataDir, "cache", "previews"), nil, nil)
	if err != nil {
		return Preview{}, err
	}
	mountPreviewFiles, err := scanDirFiles(ctx, filepath.Join(s.dataDir, "cache", "mount-previews"), nil, nil)
	if err != nil {
		return Preview{}, err
	}
	previewCount, previewBytes := sumDiskFiles(previewFiles)
	mountCount, mountBytes := sumDiskFiles(mountPreviewFiles)
	playbackCount, playbackBytes := 0, int64(0)
	if s.playback != nil {
		if c, b, pbErr := s.playback.InspectCache(userID); pbErr == nil {
			playbackCount, playbackBytes = c, b
		}
	}

	tempPlan, err := s.scanTempAndExportTemps(ctx, userID, cutoff, crashTemps)
	if err != nil {
		return Preview{}, err
	}

	stats := map[string]struct {
		count int
		bytes int64
	}{
		CategoryUnusedResources: {
			count: detached.unusedCount + orphanCount,
			bytes: detached.unusedBytes + orphanBytes,
		},
		CategoryStaleExports: {
			count: detached.exportCount + tempPlan.exportCount,
			bytes: detached.exportBytes + tempPlan.exportBytes,
		},
		CategoryRegenerableCaches: {
			count: previewCount + mountCount + playbackCount,
			bytes: previewBytes + mountBytes + playbackBytes,
		},
		CategoryTempFiles: {
			count: tempPlan.totalCount,
			bytes: tempPlan.totalBytes,
		},
	}

	categories := make([]CategorySummary, 0, len(orderedCategories))
	var reclaimable int64
	for _, meta := range orderedCategories {
		st := stats[meta.key]
		reclaimable += st.bytes
		categories = append(categories, CategorySummary{
			Key:             meta.key,
			Label:           meta.label,
			Description:     meta.description,
			FileCount:       st.count,
			Bytes:           st.bytes,
			DefaultSelected: meta.defaultSelected,
		})
	}
	graceMinutes := int(s.manualGrace / time.Minute)
	if graceMinutes < 1 {
		graceMinutes = 1
	}
	return Preview{
		TotalWorkspaceBytes:     totalWorkspaceBytes,
		DiskFreeBytes:           diskFreeBytes,
		ReclaimableBytes:        reclaimable,
		ActiveTransferBlocked:   blockReason != "",
		BlockReason:             blockReason,
		ProtectionWindowMinutes: graceMinutes,
		AutoGCWindowHours:       autoGCWindowHours,
		ScannedAt:               now.UTC().Format(time.RFC3339),
		Categories:              categories,
	}, nil
}

// Cleanup serially deletes files belonging to the requested categories while
// enforcing transfer/migration locks, grace windows, and transactional guards.
func (s *Service) Cleanup(ctx context.Context, userID string, rawCategories []string) (CleanupResult, error) {
	if s == nil {
		return CleanupResult{}, kernel.NewAppError(http.StatusServiceUnavailable, "存储清理服务尚未就绪")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	categories, err := NormalizeCategories(rawCategories)
	if err != nil {
		return CleanupResult{}, err
	}
	if reason, msg := s.activeBlockReason(); reason != "" {
		return CleanupResult{}, &kernel.AppError{
			Status:  http.StatusConflict,
			Code:    http.StatusConflict,
			Reason:  kernel.ErrorReason(reason),
			Message: msg,
		}
	}

	s.runMu.Lock()
	defer s.runMu.Unlock()

	if reason, msg := s.activeBlockReason(); reason != "" {
		return CleanupResult{}, &kernel.AppError{
			Status:  http.StatusConflict,
			Code:    http.StatusConflict,
			Reason:  kernel.ErrorReason(reason),
			Message: msg,
		}
	}

	selected := make(map[string]bool, len(categories))
	for _, c := range categories {
		selected[c] = true
	}

	now := s.now()
	cutoff := now.Add(-s.manualGrace)
	var result CleanupResult
	deletedDBRows := 0
	enqueuedJobs := 0

	if selected[CategoryUnusedResources] || selected[CategoryStaleExports] {
		detached, err := s.scanDetachedResources(ctx, userID, cutoff)
		if err != nil {
			return CleanupResult{}, err
		}
		var batches []detachedBatch
		if selected[CategoryUnusedResources] {
			batches = append(batches, detached.unusedBatches...)
		}
		if selected[CategoryStaleExports] {
			batches = append(batches, detached.exportBatches...)
		}
		for _, batch := range batches {
			if err := ctx.Err(); err != nil {
				return CleanupResult{}, err
			}
			removed, skipped, jobs, freed, err := s.deleteDetachedBatch(userID, batch)
			if err != nil {
				return CleanupResult{}, err
			}
			result.RemovedFiles += removed
			result.SkippedFiles += skipped
			result.FreedBytes += freed
			deletedDBRows += removed
			enqueuedJobs += jobs
		}
		if enqueuedJobs > 0 && s.assets != nil {
			_, _ = s.assets.DrainDeletionJobsSync(ctx, enqueuedJobs+32)
		}
	}

	if selected[CategoryUnusedResources] || selected[CategoryTempFiles] || selected[CategoryStaleExports] {
		trackedKeys := map[string]struct{}{}
		if s.repo != nil {
			var err error
			trackedKeys, err = s.repo.LocalTrackedObjectKeys()
			if err != nil {
				return CleanupResult{}, err
			}
		}
		orphanFiles, crashTemps, err := scanUntrackedResourceFiles(ctx, s.dataDir, trackedKeys, cutoff)
		if err != nil {
			return CleanupResult{}, err
		}
		if selected[CategoryUnusedResources] && len(orphanFiles) > 0 {
			removed, skipped, freed := s.removeUntrackedOrphans(orphanFiles, cutoff)
			result.RemovedFiles += removed
			result.SkippedFiles += skipped
			result.FreedBytes += freed
		}
		if selected[CategoryStaleExports] || selected[CategoryTempFiles] {
			tempPlan, err := s.scanTempAndExportTemps(ctx, userID, cutoff, crashTemps)
			if err != nil {
				return CleanupResult{}, err
			}
			if selected[CategoryStaleExports] {
				for _, f := range tempPlan.exportTemps {
					if removed, freed := safeRemoveFile(f, &cutoff); removed {
						result.RemovedFiles++
						result.FreedBytes += freed
					} else {
						result.SkippedFiles++
					}
				}
			}
			if selected[CategoryTempFiles] {
				for _, f := range tempPlan.files {
					if removed, freed := safeRemoveFile(f, &cutoff); removed {
						result.RemovedFiles++
						result.FreedBytes += freed
					} else {
						result.SkippedFiles++
					}
				}
				for _, dir := range tempPlan.chunkDirs {
					if safeRemoveDir(dir) {
						result.RemovedFiles += dir.fileCount
						result.FreedBytes += dir.bytes
					} else {
						result.SkippedFiles += dir.fileCount
					}
				}
			}
		}
	}

	if selected[CategoryRegenerableCaches] {
		for _, sub := range []string{filepath.Join("cache", "previews"), filepath.Join("cache", "mount-previews")} {
			files, err := scanDirFiles(ctx, filepath.Join(s.dataDir, sub), nil, nil)
			if err != nil {
				return CleanupResult{}, err
			}
			for _, f := range files {
				if removed, freed := safeRemoveFile(f, nil); removed {
					result.RemovedFiles++
					result.FreedBytes += freed
				} else {
					result.SkippedFiles++
				}
			}
		}
		if s.playback != nil {
			cleared, freed, err := s.playback.ClearCacheWithBytes(userID)
			if err != nil {
				return CleanupResult{}, err
			}
			result.RemovedFiles += cleared
			result.FreedBytes += freed
		}
	}

	if deletedDBRows > 0 && s.repo != nil {
		_ = s.repo.IncrementalVacuum(4000)
	}

	remaining, err := s.Preview(ctx, userID)
	if err != nil {
		return CleanupResult{}, err
	}
	result.Remaining = remaining
	return result, nil
}

func (s *Service) withStorageLock(fn func() error) error {
	if s.assets != nil {
		return s.assets.WithStorageLock(fn)
	}
	return fn()
}

func (s *Service) deleteDetachedBatch(userID string, batch detachedBatch) (removed int, skipped int, jobsCount int, freedBytes int64, err error) {
	if len(batch.resources) == 0 || s.repo == nil {
		return 0, 0, 0, 0, nil
	}
	attemptDelete := func(items []model.Resource, watermark repository.SQLiteSnapshotWatermark) (int, int, int64, error) {
		var committedJobs int
		var batchFreed int64
		var finalItems []model.Resource
		commitErr := s.withStorageLock(func() error {
			filtered := items
			if s.assets != nil {
				ids := make([]string, 0, len(filtered))
				for _, res := range filtered {
					ids = append(ids, res.ID)
				}
				if appRefs := s.assets.AppearanceReferencedIDs(ids); len(appRefs) > 0 {
					kept := make([]model.Resource, 0, len(filtered))
					for _, res := range filtered {
						if _, pinned := appRefs[res.ID]; !pinned {
							kept = append(kept, res)
						}
					}
					filtered = kept
				}
			}
			if len(filtered) == 0 {
				finalItems = nil
				return nil
			}
			filteredIDs := make([]string, 0, len(filtered))
			for _, res := range filtered {
				filteredIDs = append(filteredIDs, res.ID)
			}
			physicalObjects := map[string]*model.Resource{}
			seenPhysical := map[string]struct{}{}
			var plannedFreed int64
			for idx := range filtered {
				res := &filtered[idx]
				if strings.TrimSpace(res.ObjectKey) == "" {
					continue
				}
				shared, countErr := s.repo.ResourceStorageReferenceCount(res, filteredIDs)
				if countErr != nil {
					return countErr
				}
				if shared == 0 {
					idKey := asset.StorageIdentity(res)
					physicalObjects[idKey] = res
					if _, seen := seenPhysical[idKey]; !seen {
						seenPhysical[idKey] = struct{}{}
						plannedFreed += s.statLocalResourceSize(*res)
					}
				}
			}
			deletionJobs := asset.DeletionJobs(userID, physicalObjects)
			if err := s.repo.DeleteDetachedResources(filtered, deletionJobs, watermark); err != nil {
				return err
			}
			finalItems = filtered
			committedJobs = len(deletionJobs)
			batchFreed = plannedFreed
			return nil
		})
		return len(finalItems), committedJobs, batchFreed, commitErr
	}

	deleted, jobs, freed, err := attemptDelete(batch.resources, batch.watermark)
	if err == nil {
		return deleted, len(batch.resources) - deleted, jobs, freed, nil
	}
	if !errors.Is(err, repository.ErrResourceCleanupSnapshotStale) &&
		!errors.Is(err, repository.ErrResourceCleanupStillReferenced) &&
		!errors.Is(err, repository.ErrResourceCleanupSetChanged) {
		return 0, len(batch.resources), 0, 0, err
	}

	// Reload surviving rows and re-snapshot once so a concurrent delete or edit
	// never aborts cleanup of the remaining genuinely detached resources.
	batchIDs := make([]string, 0, len(batch.resources))
	for _, res := range batch.resources {
		batchIDs = append(batchIDs, res.ID)
	}
	surviving, reloadErr := s.repo.ResourcesForUserIDs(userID, batchIDs)
	if reloadErr != nil {
		return 0, len(batch.resources), 0, 0, reloadErr
	}
	if len(surviving) == 0 {
		return 0, len(batch.resources), 0, 0, nil
	}
	freshDetached, freshWatermark, snapErr := s.filterDetachedCandidates(userID, surviving)
	if snapErr != nil {
		return 0, len(batch.resources), 0, 0, snapErr
	}
	if len(freshDetached) == 0 {
		return 0, len(batch.resources), 0, 0, nil
	}
	deleted, jobs, freed, err = attemptDelete(freshDetached, freshWatermark)
	if err == nil {
		return deleted, len(batch.resources) - deleted, jobs, freed, nil
	}
	if errors.Is(err, repository.ErrResourceCleanupSnapshotStale) ||
		errors.Is(err, repository.ErrResourceCleanupStillReferenced) ||
		errors.Is(err, repository.ErrResourceCleanupSetChanged) {
		return 0, len(batch.resources), 0, 0, nil
	}
	return 0, len(batch.resources), 0, 0, err
}

func (s *Service) statLocalResourceSize(res model.Resource) int64 {
	provider := strings.ToLower(strings.TrimSpace(res.Provider))
	if provider != "" && provider != "local" {
		return 0
	}
	if s.dataDir != "" && strings.TrimSpace(res.ObjectKey) != "" {
		fullPath := filepath.Join(s.dataDir, "resources", filepath.FromSlash(res.ObjectKey))
		if info, err := os.Lstat(fullPath); err == nil && !info.IsDir() && info.Mode()&os.ModeSymlink == 0 {
			return info.Size()
		}
	}
	if res.Size > 0 {
		return res.Size
	}
	return 0
}

func (s *Service) removeUntrackedOrphans(orphans []diskFile, cutoff time.Time) (removed int, skipped int, freed int64) {
	if s.repo == nil {
		return 0, len(orphans), 0
	}
	_ = s.withStorageLock(func() error {
		tracked, err := s.repo.LocalTrackedObjectKeys()
		if err != nil {
			skipped += len(orphans)
			return nil
		}
		for _, f := range orphans {
			if _, nowTracked := tracked[f.relKey]; nowTracked {
				skipped++
				continue
			}
			if ok, size := safeRemoveFile(f, &cutoff); ok {
				removed++
				freed += size
			} else {
				skipped++
			}
		}
		return nil
	})
	return removed, skipped, freed
}
