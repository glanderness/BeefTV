package cloudspace

import (
	"container/list"
	"context"
	"time"

	"infinite-canvas/backend/internal/cloudsync"
)

const (
	defaultCanvasCacheEntries = 256
	defaultCanvasCacheMaxBytes = 32 << 20 // 32 MiB bounded memory cap
	defaultCanvasCacheTTL     = 10 * time.Second
	defaultCanvasFetchTimeout = 45 * time.Second
)

type canvasCacheKey struct {
	spaceKey string
	canvasID string
}

type canvasCacheEntry struct {
	key              canvasCacheKey
	detail           cloudsync.CloudCanvasDetail
	expiresAt        time.Time
	approxBytes      int
	hydratedRevision int64
}

type canvasFetchCall struct {
	done   chan struct{}
	detail cloudsync.CloudCanvasDetail
	err    error
}

func approxCanvasDetailBytes(d cloudsync.CloudCanvasDetail) int {
	n := len(d.PayloadJSON) + len(d.Title) + len(d.CanvasID) + len(d.FolderID) + len(d.FolderName) + 256
	for _, dr := range d.Drawings {
		n += len(dr.SnapshotJSON) + len(dr.DrawingID) + len(dr.PreviewResourceID) + len(dr.RenderResourceID) + 128
	}
	for _, r := range d.Resources {
		n += len(r.ResourceID) + len(r.SHA256) + len(r.ObjectKey) + len(r.MimeType) + 128
	}
	return n
}

func cloneCloudCanvasDetail(d cloudsync.CloudCanvasDetail) cloudsync.CloudCanvasDetail {
	if len(d.Drawings) > 0 {
		dr := make([]cloudsync.SyncDrawingRef, len(d.Drawings))
		copy(dr, d.Drawings)
		d.Drawings = dr
	} else if d.Drawings != nil {
		d.Drawings = []cloudsync.SyncDrawingRef{}
	}
	if len(d.Resources) > 0 {
		rs := make([]cloudsync.SyncResourceRef, len(d.Resources))
		copy(rs, d.Resources)
		d.Resources = rs
	} else if d.Resources != nil {
		d.Resources = []cloudsync.SyncResourceRef{}
	}
	return d
}

func (s *Service) effectiveCanvasCacheTTL() time.Duration {
	if s == nil {
		return 0
	}
	return s.canvasCacheTTL
}

func (s *Service) lookupCanvasCacheLocked(key canvasCacheKey, now time.Time) (*canvasCacheEntry, bool) {
	if s.canvasCacheTTL <= 0 || s.canvasCacheLRU == nil {
		return nil, false
	}
	elem, ok := s.canvasCacheItems[key]
	if !ok {
		return nil, false
	}
	entry := elem.Value.(*canvasCacheEntry)
	if now.After(entry.expiresAt) || entry.detail.Deleted {
		s.canvasCacheBytes -= entry.approxBytes
		delete(s.canvasCacheItems, key)
		s.canvasCacheLRU.Remove(elem)
		return nil, false
	}
	s.canvasCacheLRU.MoveToFront(elem)
	return entry, true
}

func (s *Service) evictCanvasCacheLocked() {
	if s.canvasCacheLRU == nil {
		return
	}
	for s.canvasCacheLRU.Len() > defaultCanvasCacheEntries || s.canvasCacheBytes > defaultCanvasCacheMaxBytes {
		tail := s.canvasCacheLRU.Back()
		if tail == nil {
			break
		}
		entry := tail.Value.(*canvasCacheEntry)
		s.canvasCacheBytes -= entry.approxBytes
		if s.canvasCacheBytes < 0 {
			s.canvasCacheBytes = 0
		}
		delete(s.canvasCacheItems, entry.key)
		s.canvasCacheLRU.Remove(tail)
	}
}

func (s *Service) getCanvasCachedAtRevision(spaceKey, canvasID string, revision int64) (cloudsync.CloudCanvasDetail, bool) {
	if s == nil || s.canvasCacheTTL <= 0 || revision < 0 || spaceKey == "" || canvasID == "" {
		return cloudsync.CloudCanvasDetail{}, false
	}
	key := canvasCacheKey{spaceKey: spaceKey, canvasID: canvasID}
	now := time.Now()
	s.canvasCacheMu.Lock()
	defer s.canvasCacheMu.Unlock()
	entry, ok := s.lookupCanvasCacheLocked(key, now)
	if !ok || entry.detail.CloudRevision != revision {
		return cloudsync.CloudCanvasDetail{}, false
	}
	return cloneCloudCanvasDetail(entry.detail), true
}

func (s *Service) bumpCanvasGenLocked(key canvasCacheKey) {
	if s.canvasCacheGen == nil {
		s.canvasCacheGen = make(map[canvasCacheKey]uint64)
	}
	if len(s.canvasCacheGen) > 1024 {
		for k := range s.canvasCacheGen {
			if _, active := s.canvasInflight[k]; !active && k != key {
				delete(s.canvasCacheGen, k)
			}
		}
	}
	s.canvasCacheGen[key]++
}

func (s *Service) deleteCanvasCacheLocked(key canvasCacheKey) {
	if s.canvasCacheItems == nil {
		return
	}
	if elem, ok := s.canvasCacheItems[key]; ok {
		entry := elem.Value.(*canvasCacheEntry)
		s.canvasCacheBytes -= entry.approxBytes
		if s.canvasCacheBytes < 0 {
			s.canvasCacheBytes = 0
		}
		delete(s.canvasCacheItems, key)
		s.canvasCacheLRU.Remove(elem)
	}
}

func (s *Service) putCanvasCacheLocked(spaceKey string, detail cloudsync.CloudCanvasDetail, hydrated, bumpGen bool, now time.Time) bool {
	if s.canvasCacheTTL <= 0 || spaceKey == "" || detail.CanvasID == "" {
		return false
	}
	key := canvasCacheKey{spaceKey: spaceKey, canvasID: detail.CanvasID}
	if detail.Deleted {
		if bumpGen {
			s.bumpCanvasGenLocked(key)
		}
		s.deleteCanvasCacheLocked(key)
		return false
	}
	if bumpGen {
		s.bumpCanvasGenLocked(key)
	}
	if s.canvasCacheLRU == nil {
		s.canvasCacheLRU = list.New()
		s.canvasCacheItems = make(map[canvasCacheKey]*list.Element, defaultCanvasCacheEntries)
	}
	hydratedRev := int64(-1)
	if hydrated {
		hydratedRev = detail.CloudRevision
	}
	if elem, ok := s.canvasCacheItems[key]; ok {
		old := elem.Value.(*canvasCacheEntry)
		// Never let a slower, older revision regress an unexpired newer revision.
		if !now.After(old.expiresAt) && !old.detail.Deleted && old.detail.CloudRevision > detail.CloudRevision {
			return false
		}
		if old.detail.CloudRevision == detail.CloudRevision && old.hydratedRevision == detail.CloudRevision {
			hydratedRev = detail.CloudRevision
		}
		cloned := cloneCloudCanvasDetail(detail)
		bytes := approxCanvasDetailBytes(cloned)
		s.canvasCacheBytes -= old.approxBytes
		old.detail = cloned
		old.approxBytes = bytes
		old.expiresAt = now.Add(s.canvasCacheTTL)
		old.hydratedRevision = hydratedRev
		s.canvasCacheBytes += bytes
		s.canvasCacheLRU.MoveToFront(elem)
	} else {
		cloned := cloneCloudCanvasDetail(detail)
		bytes := approxCanvasDetailBytes(cloned)
		entry := &canvasCacheEntry{
			key:              key,
			detail:           cloned,
			expiresAt:        now.Add(s.canvasCacheTTL),
			approxBytes:      bytes,
			hydratedRevision: hydratedRev,
		}
		elem := s.canvasCacheLRU.PushFront(entry)
		s.canvasCacheItems[key] = elem
		s.canvasCacheBytes += bytes
	}
	s.evictCanvasCacheLocked()
	return true
}

func (s *Service) putCanvasCache(spaceKey string, detail cloudsync.CloudCanvasDetail, hydrated bool) {
	if s == nil || s.canvasCacheTTL <= 0 || spaceKey == "" || detail.CanvasID == "" {
		return
	}
	s.canvasCacheMu.Lock()
	defer s.canvasCacheMu.Unlock()
	s.putCanvasCacheLocked(spaceKey, detail, hydrated, true, time.Now())
}

func (s *Service) invalidateCanvasCache(spaceKey, canvasID string) {
	if s == nil || spaceKey == "" || canvasID == "" {
		return
	}
	key := canvasCacheKey{spaceKey: spaceKey, canvasID: canvasID}
	s.canvasCacheMu.Lock()
	defer s.canvasCacheMu.Unlock()
	s.bumpCanvasGenLocked(key)
	s.deleteCanvasCacheLocked(key)
}

func (s *Service) isCanvasHydrated(spaceKey, canvasID string, revision int64) bool {
	if s == nil || s.canvasCacheTTL <= 0 || spaceKey == "" || canvasID == "" || revision < 0 {
		return false
	}
	key := canvasCacheKey{spaceKey: spaceKey, canvasID: canvasID}
	now := time.Now()
	s.canvasCacheMu.Lock()
	defer s.canvasCacheMu.Unlock()
	if s.canvasCacheItems == nil {
		return false
	}
	elem, ok := s.canvasCacheItems[key]
	if !ok {
		return false
	}
	entry := elem.Value.(*canvasCacheEntry)
	if now.After(entry.expiresAt) || entry.detail.Deleted {
		return false
	}
	return entry.detail.CloudRevision == revision && entry.hydratedRevision == revision
}

func (s *Service) markCanvasHydrated(spaceKey, canvasID string, revision int64) {
	if s == nil || s.canvasCacheTTL <= 0 || spaceKey == "" || canvasID == "" || revision < 0 {
		return
	}
	key := canvasCacheKey{spaceKey: spaceKey, canvasID: canvasID}
	s.canvasCacheMu.Lock()
	defer s.canvasCacheMu.Unlock()
	if s.canvasCacheItems == nil {
		return
	}
	if elem, ok := s.canvasCacheItems[key]; ok {
		entry := elem.Value.(*canvasCacheEntry)
		if entry.detail.CloudRevision == revision {
			entry.hydratedRevision = revision
		}
	}
}

func (s *Service) getCanvasCached(ctx context.Context, cred cloudsync.Credential, spaceKey, canvasID string) (cloudsync.CloudCanvasDetail, error) {
	return s.getCanvasCachedAtLeast(ctx, cred, spaceKey, canvasID, -1)
}

// getCanvasCachedAtLeast returns a cached CloudCanvasDetail whose revision is
// at least minRevision (when minRevision >= 0), evicting older cached entries
// and coalescing concurrent upstream GETs for the same (spaceKey, canvasID).
func (s *Service) getCanvasCachedAtLeast(ctx context.Context, cred cloudsync.Credential, spaceKey, canvasID string, minRevision int64) (cloudsync.CloudCanvasDetail, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if s.effectiveCanvasCacheTTL() <= 0 {
		return s.client.GetCanvas(ctx, cred, canvasID)
	}
	key := canvasCacheKey{spaceKey: spaceKey, canvasID: canvasID}
	now := time.Now()

	s.canvasCacheMu.Lock()
	if entry, ok := s.lookupCanvasCacheLocked(key, now); ok {
		if minRevision < 0 || entry.detail.CloudRevision >= minRevision {
			detail := cloneCloudCanvasDetail(entry.detail)
			s.canvasCacheMu.Unlock()
			return detail, nil
		}
		// Cached revision is older than the caller's known minimum revision; evict before fetching.
		s.bumpCanvasGenLocked(key)
		s.deleteCanvasCacheLocked(key)
	}
	if s.canvasInflight == nil {
		s.canvasInflight = make(map[canvasCacheKey]*canvasFetchCall)
	}
	if inflight, ok := s.canvasInflight[key]; ok {
		s.canvasCacheMu.Unlock()
		select {
		case <-inflight.done:
			if inflight.err != nil || inflight.detail.Deleted || minRevision < 0 || inflight.detail.CloudRevision >= minRevision {
				return cloneCloudCanvasDetail(inflight.detail), inflight.err
			}
			// Joined an older in-flight GET; bypass cache once to fetch the newer revision.
			return s.client.GetCanvas(ctx, cred, canvasID)
		case <-ctx.Done():
			return cloudsync.CloudCanvasDetail{}, ctx.Err()
		}
	}
	call := &canvasFetchCall{done: make(chan struct{})}
	s.canvasInflight[key] = call
	genBefore := s.canvasCacheGen[key]
	s.canvasCacheMu.Unlock()

	fetchCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), defaultCanvasFetchTimeout)
	defer cancel()
	detail, err := s.client.GetCanvas(fetchCtx, cred, canvasID)

	shouldCacheDrawings := false
	s.canvasCacheMu.Lock()
	delete(s.canvasInflight, key)
	if err == nil && !detail.Deleted {
		// Check generation and insert under the same lock so concurrent invalidations/writes cannot be overwritten.
		if s.canvasCacheGen[key] == genBefore {
			shouldCacheDrawings = s.putCanvasCacheLocked(spaceKey, detail, false, false, time.Now())
		}
	} else if err == nil && detail.Deleted {
		s.bumpCanvasGenLocked(key)
		s.deleteCanvasCacheLocked(key)
	}
	s.canvasCacheMu.Unlock()
	if shouldCacheDrawings {
		s.cacheDrawings(spaceKey, canvasID, detail.CloudRevision, detail.Drawings)
	}
	call.detail = cloneCloudCanvasDetail(detail)
	call.err = err
	close(call.done)
	return cloneCloudCanvasDetail(detail), err
}
