package localmount

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"

	"golang.org/x/sync/semaphore"
	"golang.org/x/sync/singleflight"
	"gorm.io/gorm"
)

const (
	onlineCheckTimeout  = 2500 * time.Millisecond
	onlineCacheTTL      = 5 * time.Second
	staleRescanInterval = 30 * time.Second
	initialScanWait     = 2 * time.Second
	maxMountNameRunes   = 80
	maxPreviewWorkers   = 2
)

// DirTokenResolver redeems a single-use opaque desktop folder picker token.
type DirTokenResolver func(token string) (string, error)

// ResourceMaterializer persists a read-only local file stream into the canonical
// resource store with deterministic UploadKey deduplication.
type ResourceMaterializer interface {
	StoreLocalFileWithUploadKey(userID, kind, fileName, mimeType string, size int64, width, height int, durationMs int64, file io.ReadSeeker, uploadIdentity string) (*model.Resource, bool, error)
}

// LibraryAssetUpserter writes an optional personal asset library entry pointing
// to a canonical materialized Resource.
type LibraryAssetUpserter interface {
	UpsertUserAsset(userID string, raw json.RawMessage) (asset.Summary, error)
}

type Options struct {
	DB               *gorm.DB
	DataDir          string
	IsDesktop        bool
	AllowedRoots     []string
	DirTokenResolver DirTokenResolver
	Resources        ResourceMaterializer
	Library          LibraryAssetUpserter
}

type onlineCacheEntry struct {
	online    bool
	expiresAt time.Time
}

type Service struct {
	db           *gorm.DB
	index        *indexStore
	dataDir      string
	isDesktop    bool
	allowedRoots []string
	resources    ResourceMaterializer
	library      LibraryAssetUpserter

	resolverMu       sync.RWMutex
	dirTokenResolver DirTokenResolver

	onlineMu     sync.RWMutex
	onlineCache  map[string]onlineCacheEntry
	onlineFlight singleflight.Group

	scanMu   sync.Mutex
	scanning map[string]bool
	scanDone map[string]chan struct{}

	previewSem    *semaphore.Weighted
	previewFlight singleflight.Group

	baseCtx context.Context
	cancel  context.CancelFunc
	wg      sync.WaitGroup
}

func NewService(opts Options) (*Service, error) {
	if opts.DB == nil {
		return nil, errors.New("localmount: database is nil")
	}
	dataDir := strings.TrimSpace(opts.DataDir)
	if dataDir == "" {
		return nil, errors.New("localmount: dataDir is empty")
	}
	idx, err := openIndexStore(dataDir)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Service{
		db:               opts.DB,
		index:            idx,
		dataDir:          dataDir,
		isDesktop:        opts.IsDesktop,
		allowedRoots:     append([]string{}, opts.AllowedRoots...),
		dirTokenResolver: opts.DirTokenResolver,
		resources:        opts.Resources,
		library:          opts.Library,
		onlineCache:      map[string]onlineCacheEntry{},
		scanning:         map[string]bool{},
		scanDone:         map[string]chan struct{}{},
		previewSem:       semaphore.NewWeighted(maxPreviewWorkers),
		baseCtx:          ctx,
		cancel:           cancel,
	}, nil
}

// SetDirTokenResolver attaches or updates the desktop Wails folder picker resolver.
func (s *Service) SetDirTokenResolver(resolver DirTokenResolver) {
	if s == nil {
		return
	}
	s.resolverMu.Lock()
	s.dirTokenResolver = resolver
	s.resolverMu.Unlock()
}

func (s *Service) dirResolver() DirTokenResolver {
	if s == nil {
		return nil
	}
	s.resolverMu.RLock()
	defer s.resolverMu.RUnlock()
	return s.dirTokenResolver
}

func (s *Service) DesktopPickerAvailable() bool {
	return s != nil && s.isDesktop && s.dirResolver() != nil
}

func (s *Service) ServerAllowlistEnabled() bool {
	return s != nil && !s.isDesktop && len(s.allowedRoots) > 0
}

func (s *Service) Close() error {
	if s == nil {
		return nil
	}
	s.cancel()
	s.wg.Wait()
	return s.index.Close()
}

// CreateMountRequest accepts dirToken (desktop mode) or path (server mode with allowlist).
type CreateMountRequest struct {
	DirToken string `json:"dirToken,omitempty"`
	Path     string `json:"path,omitempty"`
	Name     string `json:"name,omitempty"`
}

func (s *Service) ListMounts(ctx context.Context, userID string) ([]MountView, error) {
	var rows []model.LocalMount
	if err := s.db.Where("user_id = ?", userID).Order("created_at ASC").Find(&rows).Error; err != nil {
		return nil, err
	}
	out := make([]MountView, 0, len(rows))
	for _, row := range rows {
		online := s.CheckOnline(ctx, row.RootPath)
		out = append(out, s.toMountView(row, online))
	}
	return out, nil
}

func (s *Service) GetMount(ctx context.Context, userID, mountID string) (*MountView, error) {
	row, err := s.loadOwnedMount(userID, mountID)
	if err != nil {
		return nil, err
	}
	online := s.CheckOnline(ctx, row.RootPath)
	view := s.toMountView(*row, online)
	return &view, nil
}

func (s *Service) CreateMount(ctx context.Context, userID string, req CreateMountRequest) (*MountView, error) {
	var rawPath string
	if s.isDesktop {
		if strings.TrimSpace(req.DirToken) == "" {
			return nil, errInvalidDirToken()
		}
		resolver := s.dirResolver()
		if resolver == nil {
			return nil, errLocalMountDisabled("桌面目录选择器暂不可用")
		}
		resolvedPath, err := resolver(strings.TrimSpace(req.DirToken))
		if err != nil {
			return nil, errInvalidDirToken()
		}
		rawPath = resolvedPath
	} else {
		if len(s.allowedRoots) == 0 {
			return nil, errLocalMountDisabled("当前服务模式未配置本地目录挂载白名单（CANVAS_LOCAL_MOUNT_ROOTS）")
		}
		rawPath = strings.TrimSpace(req.Path)
		if rawPath == "" {
			return nil, errInvalidMountRoot("请填写要挂载的目录路径")
		}
	}

	canonicalRoot, err := CanonicalizeMountRoot(rawPath, []string{s.dataDir})
	if err != nil {
		return nil, err
	}
	if !s.isDesktop && !IsWithinAllowedRoots(canonicalRoot, s.allowedRoots) {
		return nil, errLocalMountDisabled("该目录不在 CANVAS_LOCAL_MOUNT_ROOTS 允许范围内")
	}

	// Duplicate detection respects OS case-sensitivity rules as well as the unique index.
	var existing []model.LocalMount
	if err := s.db.Where("user_id = ?", userID).Find(&existing).Error; err != nil {
		return nil, err
	}
	for _, row := range existing {
		if SameMountRoot(row.RootPath, canonicalRoot) {
			return nil, errMountDuplicate()
		}
	}

	name := normalizeMountName(req.Name, canonicalRoot)
	now := time.Now().UTC()
	record := model.LocalMount{
		ID:        kernel.NewID(),
		UserID:    userID,
		Name:      name,
		RootPath:  canonicalRoot,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := s.db.Create(&record).Error; err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			return nil, errMountDuplicate()
		}
		return nil, err
	}
	s.setOnlineCache(canonicalRoot, true)

	// Start initial scan in background and wait briefly (up to 2s) so small/local
	// directories return ready immediately while huge NAS mounts never stall HTTP.
	done := s.startAsyncScan(userID, record.ID)
	if done != nil {
		select {
		case <-done:
		case <-time.After(initialScanWait):
		case <-ctx.Done():
		}
	}
	fresh, err := s.loadOwnedMount(userID, record.ID)
	if err != nil {
		view := s.toMountView(record, true)
		return &view, nil
	}
	view := s.toMountView(*fresh, s.CheckOnline(ctx, fresh.RootPath))
	return &view, nil
}

func (s *Service) RenameMount(ctx context.Context, userID, mountID, name string) (*MountView, error) {
	row, err := s.loadOwnedMount(userID, mountID)
	if err != nil {
		return nil, err
	}
	trimmed := strings.TrimSpace(name)
	if trimmed == "" || utf8.RuneCountInString(trimmed) > maxMountNameRunes {
		return nil, kernel.BadAuthRequest("挂载名称不能为空且不能超过 80 个字符")
	}
	row.Name = trimmed
	row.UpdatedAt = time.Now().UTC()
	if err := s.db.Model(row).Updates(map[string]any{
		"name":       row.Name,
		"updated_at": row.UpdatedAt,
	}).Error; err != nil {
		return nil, err
	}
	view := s.toMountView(*row, s.CheckOnline(ctx, row.RootPath))
	return &view, nil
}

// DeleteMount unmounts the directory and deletes only BeefTV's metadata, index
// rows, and preview cache. Source files in RootPath are never touched.
func (s *Service) DeleteMount(ctx context.Context, userID, mountID string) error {
	row, err := s.loadOwnedMount(userID, mountID)
	if err != nil {
		return err
	}
	if err := s.db.Where("id = ? AND user_id = ?", row.ID, userID).Delete(&model.LocalMount{}).Error; err != nil {
		return err
	}
	_ = s.index.DeleteMountItems(ctx, row.ID)
	s.removeMountPreviewCache(row.ID)
	return nil
}

func (s *Service) TriggerRescan(ctx context.Context, userID, mountID string) (*MountView, error) {
	row, err := s.loadOwnedMount(userID, mountID)
	if err != nil {
		return nil, err
	}
	s.invalidateOnlineCache(row.RootPath)
	online := s.CheckOnline(ctx, row.RootPath)
	if !online {
		return nil, errMountOffline()
	}
	done := s.startAsyncScan(userID, row.ID)
	if done != nil {
		select {
		case <-done:
		case <-time.After(initialScanWait):
		case <-ctx.Done():
		}
	}
	fresh, err := s.loadOwnedMount(userID, row.ID)
	if err != nil {
		return nil, err
	}
	view := s.toMountView(*fresh, s.CheckOnline(ctx, fresh.RootPath))
	return &view, nil
}

func (s *Service) ListFolders(ctx context.Context, userID, mountID string) ([]FolderNode, bool, bool, error) {
	row, err := s.loadOwnedMount(userID, mountID)
	if err != nil {
		return nil, false, false, err
	}
	online := s.CheckOnline(ctx, row.RootPath)
	if online {
		s.MaybeTriggerStaleRescan(userID, row)
	}
	folders, err := s.index.ListFolders(ctx, row.ID)
	if err != nil {
		return nil, online, s.isScanning(row.ID), err
	}
	return folders, online, s.isScanning(row.ID), nil
}

func (s *Service) ListItems(ctx context.Context, userID, mountID string, req ListItemsRequest) (ListItemsResult, error) {
	row, err := s.loadOwnedMount(userID, mountID)
	if err != nil {
		return ListItemsResult{}, err
	}
	online := s.CheckOnline(ctx, row.RootPath)
	if online {
		s.MaybeTriggerStaleRescan(userID, row)
	}
	result, err := s.index.ListItems(ctx, row.ID, req)
	if err != nil {
		return ListItemsResult{}, err
	}
	result.Online = online
	result.Scanning = s.isScanning(row.ID)
	return result, nil
}

func (s *Service) GetItem(ctx context.Context, userID, mountID, itemID string) (*model.LocalMount, *IndexedItem, error) {
	row, err := s.loadOwnedMount(userID, mountID)
	if err != nil {
		return nil, nil, err
	}
	item, err := s.index.GetItem(ctx, row.ID, itemID)
	if err != nil {
		return nil, nil, err
	}
	item.PreviewURL = buildItemPreviewURL(*item)
	return row, item, nil
}

// CheckOnline verifies rootPath accessibility within a bounded 2.5s timeout
// using a short TTL cache and singleflight so hung NAS mounts never block UI.
func (s *Service) CheckOnline(ctx context.Context, rootPath string) bool {
	key := strings.TrimSpace(rootPath)
	if key == "" {
		return false
	}
	now := time.Now()
	s.onlineMu.RLock()
	cached, ok := s.onlineCache[key]
	s.onlineMu.RUnlock()
	if ok && now.Before(cached.expiresAt) {
		return cached.online
	}
	val, _, _ := s.onlineFlight.Do(key, func() (any, error) {
		online := statDirBounded(ctx, key, onlineCheckTimeout)
		s.setOnlineCache(key, online)
		return online, nil
	})
	online, _ := val.(bool)
	return online
}

func (s *Service) setOnlineCache(rootPath string, online bool) {
	s.onlineMu.Lock()
	s.onlineCache[rootPath] = onlineCacheEntry{
		online:    online,
		expiresAt: time.Now().Add(onlineCacheTTL),
	}
	s.onlineMu.Unlock()
}

func (s *Service) invalidateOnlineCache(rootPath string) {
	s.onlineMu.Lock()
	delete(s.onlineCache, rootPath)
	s.onlineMu.Unlock()
}

func statDirBounded(ctx context.Context, rootPath string, timeout time.Duration) bool {
	resultCh := make(chan bool, 1)
	go func() {
		info, err := os.Stat(rootPath)
		resultCh <- err == nil && info.IsDir()
	}()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case ok := <-resultCh:
		return ok
	case <-timer.C:
		return false
	case <-ctx.Done():
		return false
	}
}

// MaybeTriggerStaleRescan triggers a deduplicated non-blocking background scan
// when the mount is online and last_scanned_at is missing or older than 30s.
func (s *Service) MaybeTriggerStaleRescan(userID string, mount *model.LocalMount) {
	if s == nil || mount == nil {
		return
	}
	if mount.LastScannedAt != nil && time.Since(*mount.LastScannedAt) <= staleRescanInterval {
		return
	}
	s.startAsyncScan(userID, mount.ID)
}

func (s *Service) startAsyncScan(userID, mountID string) <-chan struct{} {
	s.scanMu.Lock()
	if s.scanning[mountID] {
		done := s.scanDone[mountID]
		s.scanMu.Unlock()
		return done
	}
	done := make(chan struct{})
	s.scanning[mountID] = true
	s.scanDone[mountID] = done
	s.wg.Add(1)
	s.scanMu.Unlock()

	go func() {
		defer s.wg.Done()
		defer func() {
			s.scanMu.Lock()
			delete(s.scanning, mountID)
			delete(s.scanDone, mountID)
			close(done)
			s.scanMu.Unlock()
		}()
		_ = s.scanMountNow(s.baseCtx, userID, mountID)
	}()
	return done
}

func (s *Service) isScanning(mountID string) bool {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	return s.scanning[mountID]
}

// scanMountNow walks the mounted directory completely outside SQLite transactions,
// then updates the separate index DB in 200-item chunks and updates local_mounts metadata.
func (s *Service) scanMountNow(ctx context.Context, userID, mountID string) error {
	row, err := s.loadOwnedMount(userID, mountID)
	if err != nil {
		return err
	}
	if !statDirBounded(ctx, row.RootPath, onlineCheckTimeout) {
		s.setOnlineCache(row.RootPath, false)
		return errMountOffline()
	}
	s.setOnlineCache(row.RootPath, true)

	items, scanErr := crawlMediaDirectory(ctx, row.ID, row.RootPath)
	if scanErr != nil {
		// Offline or canceled during crawl: preserve existing index rows untouched.
		if !errors.Is(scanErr, context.Canceled) {
			_ = s.db.Model(&model.LocalMount{}).
				Where("id = ? AND user_id = ?", row.ID, userID).
				Updates(map[string]any{
					"last_scan_error": scanErr.Error(),
					"updated_at":      time.Now().UTC(),
				}).Error
		}
		return scanErr
	}

	// Ensure mount still exists before writing index rows (guards against concurrent DeleteMount).
	if _, checkErr := s.loadOwnedMount(userID, mountID); checkErr != nil {
		return nil
	}

	scanGen := time.Now().UTC().UnixNano()
	if err := s.index.ReplaceMountItems(ctx, row.ID, scanGen, items); err != nil {
		return err
	}

	// Guard again after index write in case unmount happened mid-write.
	if _, checkErr := s.loadOwnedMount(userID, mountID); checkErr != nil {
		_ = s.index.DeleteMountItems(context.Background(), row.ID)
		return nil
	}

	now := time.Now().UTC()
	return s.db.Model(&model.LocalMount{}).
		Where("id = ? AND user_id = ?", row.ID, userID).
		Updates(map[string]any{
			"item_count":      int64(len(items)),
			"last_scanned_at": now,
			"last_scan_error": "",
			"updated_at":      now,
		}).Error
}

func (s *Service) loadOwnedMount(userID, mountID string) (*model.LocalMount, error) {
	mountID = strings.TrimSpace(mountID)
	if mountID == "" {
		return nil, errMountNotFound()
	}
	var row model.LocalMount
	if err := s.db.Where("id = ? AND user_id = ?", mountID, userID).First(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, errMountNotFound()
		}
		return nil, err
	}
	return &row, nil
}

func (s *Service) toMountView(row model.LocalMount, online bool) MountView {
	return MountView{
		ID:            row.ID,
		Name:          row.Name,
		RootPath:      row.RootPath,
		Online:        online,
		Scanning:      s.isScanning(row.ID),
		ItemCount:     row.ItemCount,
		LastScannedAt: row.LastScannedAt,
		LastScanError: row.LastScanError,
		CreatedAt:     row.CreatedAt,
		UpdatedAt:     row.UpdatedAt,
	}
}

func normalizeMountName(requested, rootPath string) string {
	trimmed := strings.TrimSpace(requested)
	if trimmed != "" {
		if utf8.RuneCountInString(trimmed) > maxMountNameRunes {
			trimmed = string([]rune(trimmed)[:maxMountNameRunes])
		}
		return trimmed
	}
	base := filepath.Base(rootPath)
	if base == "" || base == "." || base == "/" || base == `\` {
		base = "本地目录"
	}
	return base
}

type mediaKindSpec struct {
	kind     string
	mimeType string
}

var supportedMediaExtensions = map[string]mediaKindSpec{
	// Images
	".jpg":  {kind: "image", mimeType: "image/jpeg"},
	".jpeg": {kind: "image", mimeType: "image/jpeg"},
	".png":  {kind: "image", mimeType: "image/png"},
	".webp": {kind: "image", mimeType: "image/webp"},
	".gif":  {kind: "image", mimeType: "image/gif"},
	".bmp":  {kind: "image", mimeType: "image/bmp"},
	".tif":  {kind: "image", mimeType: "image/tiff"},
	".tiff": {kind: "image", mimeType: "image/tiff"},
	".avif": {kind: "image", mimeType: "image/avif"},
	".heic": {kind: "image", mimeType: "image/heic"},
	".heif": {kind: "image", mimeType: "image/heif"},
	// Videos
	".mp4":  {kind: "video", mimeType: "video/mp4"},
	".mov":  {kind: "video", mimeType: "video/quicktime"},
	".m4v":  {kind: "video", mimeType: "video/x-m4v"},
	".mkv":  {kind: "video", mimeType: "video/x-matroska"},
	".webm": {kind: "video", mimeType: "video/webm"},
	".avi":  {kind: "video", mimeType: "video/x-msvideo"},
	".ts":   {kind: "video", mimeType: "video/mp2t"},
	".mts":  {kind: "video", mimeType: "video/mp2t"},
	".mxf":  {kind: "video", mimeType: "application/mxf"},
	// Audio
	".mp3":  {kind: "audio", mimeType: "audio/mpeg"},
	".wav":  {kind: "audio", mimeType: "audio/wav"},
	".m4a":  {kind: "audio", mimeType: "audio/mp4"},
	".aac":  {kind: "audio", mimeType: "audio/aac"},
	".flac": {kind: "audio", mimeType: "audio/flac"},
	".ogg":  {kind: "audio", mimeType: "audio/ogg"},
	".opus": {kind: "audio", mimeType: "audio/opus"},
}

func isIgnoredEntryName(name string) bool {
	if name == "" || strings.HasPrefix(name, ".") {
		return true
	}
	switch strings.ToLower(name) {
	case "@eadir", "#recycle", "$recycle.bin", "system volume information", "node_modules":
		return true
	default:
		return false
	}
}

// crawlMediaDirectory performs a fast read-only ReadDir walk without following
// symlinks and without running ffprobe.
func crawlMediaDirectory(ctx context.Context, mountID, rootPath string) ([]IndexedItem, error) {
	type dirTask struct {
		absPath string
		relDir  string
	}
	queue := []dirTask{{absPath: rootPath, relDir: ""}}
	items := make([]IndexedItem, 0, 128)

	for len(queue) > 0 {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		cur := queue[0]
		queue = queue[1:]

		entries, err := os.ReadDir(cur.absPath)
		if err != nil {
			// If the mount root itself cannot be read, abort so existing index stays intact.
			if cur.relDir == "" {
				return nil, fmt.Errorf("无法读取挂载目录: %w", err)
			}
			// Skip unreadable subdirectories without failing the whole mount.
			continue
		}

		for _, entry := range entries {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			name := entry.Name()
			if isIgnoredEntryName(name) {
				continue
			}
			// Default followSymlinks = false: skip symlinks to avoid loops & root escapes.
			if entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			if entry.IsDir() {
				nextRel := name
				if cur.relDir != "" {
					nextRel = cur.relDir + "/" + name
				}
				queue = append(queue, dirTask{
					absPath: filepath.Join(cur.absPath, name),
					relDir:  nextRel,
				})
				continue
			}
			ext := strings.ToLower(path.Ext(name))
			spec, supported := supportedMediaExtensions[ext]
			if !supported {
				continue
			}
			info, infoErr := entry.Info()
			if infoErr != nil || !info.Mode().IsRegular() {
				continue
			}
			relPath := name
			if cur.relDir != "" {
				relPath = cur.relDir + "/" + name
			}
			items = append(items, IndexedItem{
				MountID:   mountID,
				ItemID:    DeterministicItemID(relPath),
				RelPath:   relPath,
				RelDir:    cur.relDir,
				Name:      name,
				Ext:       ext,
				Kind:      spec.kind,
				MimeType:  spec.mimeType,
				SizeBytes: info.Size(),
				MtimeNs:   info.ModTime().UTC().UnixNano(),
			})
		}
	}
	return items, nil
}
