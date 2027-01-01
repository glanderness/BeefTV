package cloudspace

import (
	"container/list"
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"gorm.io/gorm"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/outbound"
)

const (
	defaultDrawingCacheEntries = 256
	sessionHydrateTTL          = 60 * time.Second
)

// Options configures the ProfileWeb direct Cloud-Space service.
type Options struct {
	DB                  *gorm.DB
	BeefTV              *beeftv.Service
	Client              *cloudsync.Client
	BlobHTTPClient      *http.Client
	SessionBridge       cloudsync.AssistantSessionBridge
	OnCanvasChanged     func(userID, canvasID string, revision int64)
	DeviceName          string
	CanvasCacheTTL      time.Duration
	AllowUnsafeTestURLs bool
}

// Service implements direct Cloud-Space persistence for ProfileWeb:
// canvases/drawings/history/preferences/assistant-sessions live on beeftv.cn
// `/v1/beeftv/sync/*`, media bytes live exclusively on COS, and PostgreSQL holds
// only lightweight space-scoped metadata indices (web_cloud_* tables).
type Service struct {
	db                  *gorm.DB
	beefTV              *beeftv.Service
	client              *cloudsync.Client
	blobHTTPClient      *http.Client
	deviceName          string
	allowUnsafeTestURLs bool

	cbMu            sync.RWMutex
	sessionBridge   cloudsync.AssistantSessionBridge
	onCanvasChanged func(userID, canvasID string, revision int64)

	drawingMu    sync.Mutex
	drawingLRU   *list.List
	drawingItems map[drawingCacheKey]*list.Element

	canvasCacheMu    sync.Mutex
	canvasCacheTTL   time.Duration
	canvasCacheLRU   *list.List
	canvasCacheItems map[canvasCacheKey]*list.Element
	canvasCacheBytes int
	canvasCacheGen   map[canvasCacheKey]uint64
	canvasInflight   map[canvasCacheKey]*canvasFetchCall

	sessionHydrateMu       sync.Mutex
	sessionHydratedAt      map[sessionHydrateKey]time.Time
	sessionHydrateInflight map[sessionHydrateKey]*sessionHydrateCall
	sessionPushHashes      map[sessionPushKey]string

	prefsCacheMu sync.RWMutex
	prefsCache   map[string]cachedPreferencesEntry

	bgMu   sync.RWMutex
	bgWG   sync.WaitGroup
	closed atomic.Bool
}

type cachedPreferencesEntry struct {
	fetchedAt time.Time
	view      PreferencesView
}

type drawingCacheKey struct {
	spaceKey string
	canvasID string
	revision int64
}

type drawingCacheEntry struct {
	key      drawingCacheKey
	drawings []cloudsync.SyncDrawingRef
}

type sessionHydrateKey struct {
	tenantKey string
	canvasID  string
}

type sessionHydrateCall struct {
	done chan struct{}
	err  error
}

type sessionPushKey struct {
	tenantKey string
	canvasID  string
	sessionID string
}

// New constructs a Cloud-Space direct sync service.
func New(opts Options) *Service {
	client := opts.Client
	if client == nil {
		client = cloudsync.NewClientWithOptions(nil, opts.BlobHTTPClient, opts.AllowUnsafeTestURLs)
	}
	blobHTTP := opts.BlobHTTPClient
	if blobHTTP == nil {
		if opts.AllowUnsafeTestURLs {
			blobHTTP = outbound.OutboundHTTPClient(10 * time.Minute)
		} else {
			blobHTTP = outbound.StrictPublicHTTPSClient(10 * time.Minute)
		}
	}
	deviceName := strings.TrimSpace(opts.DeviceName)
	if deviceName == "" {
		deviceName = "BeefTV Web"
	}
	cacheTTL := opts.CanvasCacheTTL
	if cacheTTL == 0 {
		cacheTTL = defaultCanvasCacheTTL
	}
	return &Service{
		db:                     opts.DB,
		beefTV:                 opts.BeefTV,
		client:                 client,
		blobHTTPClient:         blobHTTP,
		deviceName:             deviceName,
		allowUnsafeTestURLs:    opts.AllowUnsafeTestURLs,
		sessionBridge:          opts.SessionBridge,
		onCanvasChanged:        opts.OnCanvasChanged,
		drawingLRU:             list.New(),
		drawingItems:           make(map[drawingCacheKey]*list.Element, defaultDrawingCacheEntries),
		canvasCacheTTL:         cacheTTL,
		canvasCacheLRU:         list.New(),
		canvasCacheItems:       make(map[canvasCacheKey]*list.Element, defaultCanvasCacheEntries),
		canvasCacheGen:         make(map[canvasCacheKey]uint64),
		canvasInflight:         make(map[canvasCacheKey]*canvasFetchCall),
		sessionHydratedAt:      make(map[sessionHydrateKey]time.Time),
		sessionHydrateInflight: make(map[sessionHydrateKey]*sessionHydrateCall),
		sessionPushHashes:      make(map[sessionPushKey]string),
	}
}

// Close stops accepting new background sync jobs and waits for in-flight jobs to drain.
func (s *Service) Close(ctx context.Context) error {
	if s == nil {
		return nil
	}
	s.bgMu.Lock()
	s.closed.Store(true)
	s.bgMu.Unlock()
	done := make(chan struct{})
	go func() {
		s.bgWG.Wait()
		close(done)
	}()
	if ctx == nil {
		<-done
		return nil
	}
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Service) SetOnCanvasChanged(fn func(userID, canvasID string, revision int64)) {
	if s == nil {
		return
	}
	s.cbMu.Lock()
	s.onCanvasChanged = fn
	s.cbMu.Unlock()
}

func (s *Service) SetSessionBridge(bridge cloudsync.AssistantSessionBridge) {
	if s == nil {
		return
	}
	s.cbMu.Lock()
	s.sessionBridge = bridge
	s.cbMu.Unlock()
}

func (s *Service) emitCanvasChanged(userID, canvasID string, revision int64) {
	if s == nil {
		return
	}
	s.cbMu.RLock()
	fn := s.onCanvasChanged
	s.cbMu.RUnlock()
	if fn != nil {
		fn(userID, canvasID, revision)
	}
}

func (s *Service) getSessionBridge() cloudsync.AssistantSessionBridge {
	if s == nil {
		return nil
	}
	s.cbMu.RLock()
	bridge := s.sessionBridge
	s.cbMu.RUnlock()
	return bridge
}

// SpaceKey returns the canonical isolation key for ProfileWeb metadata:
// personal ("u:<userID>") or Studio team ("t:<teamID>").
func SpaceKey(userID, teamID string) string {
	cleanTeam := strings.TrimSpace(teamID)
	if cleanTeam != "" {
		return "t:" + cleanTeam
	}
	return "u:" + strings.TrimSpace(userID)
}

func (s *Service) resolveCred(ctx context.Context, userID, teamIDOverride string) (cloudsync.Credential, string, error) {
	if s == nil || s.beefTV == nil {
		return cloudsync.Credential{}, "", cloudsync.ErrNotConnected()
	}
	if ctx == nil {
		ctx = context.Background()
	}
	cleanUser := strings.TrimSpace(userID)
	overrideTeam := strings.TrimSpace(teamIDOverride)

	var (
		resolved beeftv.Credential
		err      error
	)
	if overrideTeam == "" && s.beefTV.HasManagedCredentialContext(ctx) {
		cand, resolveErr := s.beefTV.ResolveContext(ctx)
		if resolveErr == nil && strings.TrimSpace(cand.APIKey) != "" &&
			(cleanUser == "" || strings.TrimSpace(cand.AccountID) == "" || strings.TrimSpace(cand.AccountID) == cleanUser) {
			resolved = cand
			err = nil
		} else {
			resolved, err = s.beefTV.ResolveForUser(ctx, cleanUser, "")
		}
	} else {
		resolved, err = s.beefTV.ResolveForUser(ctx, cleanUser, overrideTeam)
	}
	if err != nil {
		return cloudsync.Credential{}, "", err
	}
	if strings.TrimSpace(resolved.APIKey) == "" {
		return cloudsync.Credential{}, "", cloudsync.ErrNotConnected()
	}
	origin := strings.TrimSpace(resolved.BaseURL)
	if origin == "" {
		origin = strings.TrimSpace(s.beefTV.Origin())
	}
	if origin == "" {
		return cloudsync.Credential{}, "", cloudsync.ErrNotConnected()
	}
	teamID := strings.TrimSpace(resolved.ActiveTeamID)
	if overrideTeam != "" {
		teamID = overrideTeam
	}
	cred := cloudsync.Credential{
		Origin:      origin,
		APIKey:      strings.TrimSpace(resolved.APIKey),
		AccountName: strings.TrimSpace(resolved.AccountEmail),
		TeamID:      teamID,
	}
	ownerID := cleanUser
	if ownerID == "" {
		ownerID = strings.TrimSpace(resolved.AccountID)
	}
	return cred, SpaceKey(ownerID, teamID), nil
}

// Status returns remote Cloud-Space sync status & quota for the caller's active space.
func (s *Service) Status(ctx context.Context, userID string) (cloudsync.SyncStatus, error) {
	cred, _, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return cloudsync.SyncStatus{}, err
	}
	status, err := s.client.GetStatus(ctx, cred)
	if err != nil {
		return cloudsync.SyncStatus{}, err
	}
	status.Connected = true
	status.DeviceName = s.deviceName
	return status, nil
}

// PurgeTrash permanently empties trashed canvases in the caller's active Cloud Space.
func (s *Service) PurgeTrash(ctx context.Context, userID string) (cloudsync.TrashPurgeResult, error) {
	cred, _, err := s.resolveCred(ctx, userID, "")
	if err != nil {
		return cloudsync.TrashPurgeResult{}, err
	}
	return s.client.PurgeTrash(ctx, cred)
}

func (s *Service) cacheDrawings(spaceKey, canvasID string, revision int64, drawings []cloudsync.SyncDrawingRef) {
	if s == nil || revision < 0 || strings.TrimSpace(spaceKey) == "" || strings.TrimSpace(canvasID) == "" {
		return
	}
	cloned := append([]cloudsync.SyncDrawingRef(nil), drawings...)
	key := drawingCacheKey{spaceKey: spaceKey, canvasID: canvasID, revision: revision}

	s.drawingMu.Lock()
	defer s.drawingMu.Unlock()
	if elem, ok := s.drawingItems[key]; ok {
		elem.Value.(*drawingCacheEntry).drawings = cloned
		s.drawingLRU.MoveToFront(elem)
		return
	}
	elem := s.drawingLRU.PushFront(&drawingCacheEntry{key: key, drawings: cloned})
	s.drawingItems[key] = elem
	for s.drawingLRU.Len() > defaultDrawingCacheEntries {
		tail := s.drawingLRU.Back()
		if tail == nil {
			break
		}
		entry := tail.Value.(*drawingCacheEntry)
		delete(s.drawingItems, entry.key)
		s.drawingLRU.Remove(tail)
	}
}

func (s *Service) getCachedDrawings(spaceKey, canvasID string, revision int64) ([]cloudsync.SyncDrawingRef, bool) {
	if s == nil || revision < 0 {
		return nil, false
	}
	key := drawingCacheKey{spaceKey: spaceKey, canvasID: canvasID, revision: revision}
	s.drawingMu.Lock()
	defer s.drawingMu.Unlock()
	elem, ok := s.drawingItems[key]
	if !ok {
		return nil, false
	}
	s.drawingLRU.MoveToFront(elem)
	src := elem.Value.(*drawingCacheEntry).drawings
	return append([]cloudsync.SyncDrawingRef(nil), src...), true
}

func (s *Service) invalidateCanvasDrawings(spaceKey, canvasID string) {
	if s == nil {
		return
	}
	s.drawingMu.Lock()
	defer s.drawingMu.Unlock()
	for k, elem := range s.drawingItems {
		if k.spaceKey == spaceKey && k.canvasID == canvasID {
			delete(s.drawingItems, k)
			s.drawingLRU.Remove(elem)
		}
	}
}

func isCloudNotFoundError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return true
	}
	var appErr *kernel.AppError
	if errors.As(err, &appErr) {
		return appErr.Status == http.StatusNotFound || appErr.Code == http.StatusNotFound
	}
	return false
}

func mapCloudSyncError(err error) error {
	if err == nil {
		return nil
	}
	var conflict *cloudsync.ConflictError
	if errors.As(err, &conflict) {
		return canvasRevisionConflictError()
	}
	return err
}
