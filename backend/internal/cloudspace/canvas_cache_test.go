package cloudspace

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/gorm"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/cloudsync"
)

func TestCanvasCacheCoalescesConcurrentReadsAndInvalidatesOnWrite(t *testing.T) {
	var getCalls atomic.Int32
	var mu sync.Mutex
	currentTitle := "v1"
	currentRev := int64(1)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/canvases/c1"):
			getCalls.Add(1)
			time.Sleep(40 * time.Millisecond)
			mu.Lock()
			title, rev := currentTitle, currentRev
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": map[string]any{
					"canvas_id":      "c1",
					"title":          title,
					"cloud_revision": rev,
					"payload_json":   `{"id":"c1","revision":` + strings.TrimSpace(jsonNumber(rev)) + `,"nodes":[],"connections":[]}`,
					"drawings":       []any{},
					"resources":      []any{},
					"deleted":        false,
				},
			})
		case r.Method == http.MethodPut && strings.HasSuffix(r.URL.Path, "/canvases/c1"):
			mu.Lock()
			currentTitle = "v2"
			currentRev = 2
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": map[string]any{
					"canvas_id":      "c1",
					"cloud_revision": 2,
					"updated_at":     time.Now().UTC().Format(time.RFC3339Nano),
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := cloudsync.NewClientWithOptions(srv.Client(), srv.Client(), true)
	svc := New(Options{
		Client:              client,
		CanvasCacheTTL:      5 * time.Second,
		AllowUnsafeTestURLs: true,
	})
	cred := cloudsync.Credential{Origin: srv.URL, APIKey: "sk-test"}

	// 1. 12 concurrent reads for the same canvas should coalesce into exactly 1 upstream GET.
	var wg sync.WaitGroup
	errs := make(chan error, 12)
	titles := make(chan string, 12)
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			d, err := svc.getCanvasCached(context.Background(), cred, "u:1", "c1")
			if err != nil {
				errs <- err
				return
			}
			titles <- d.Title
		}()
	}
	wg.Wait()
	close(errs)
	close(titles)
	for err := range errs {
		t.Fatalf("unexpected concurrent read error: %v", err)
	}
	for title := range titles {
		if title != "v1" {
			t.Fatalf("expected title v1, got %q", title)
		}
	}
	if got := getCalls.Load(); got != 1 {
		t.Fatalf("expected 1 coalesced upstream GET, got %d", got)
	}

	// 2. Subsequent read hits cache without touching upstream.
	d, err := svc.getCanvasCached(context.Background(), cred, "u:1", "c1")
	if err != nil || d.CloudRevision != 1 {
		t.Fatalf("cached read failed: rev=%d err=%v", d.CloudRevision, err)
	}
	if got := getCalls.Load(); got != 1 {
		t.Fatalf("expected cache hit (1 GET total), got %d", got)
	}

	// 3. Invalidating cache forces a fresh upstream GET.
	svc.invalidateCanvasCache("u:1", "c1")
	d2, err := svc.getCanvasCached(context.Background(), cred, "u:1", "c1")
	if err != nil || d2.CloudRevision != 1 {
		t.Fatalf("post-invalidate read failed: %v", err)
	}
	if got := getCalls.Load(); got != 2 {
		t.Fatalf("expected 2nd GET after invalidate, got %d", got)
	}

	// 4. Write-through populates revision 2 cleanly and serves it with 0 extra GETs.
	svc.putCanvasCache("u:1", cloudsync.CloudCanvasDetail{
		CanvasID:      "c1",
		Title:         "v2",
		CloudRevision: 2,
		PayloadJSON:   `{"id":"c1","revision":2,"nodes":[],"connections":[]}`,
		Drawings:      []cloudsync.SyncDrawingRef{},
	}, true)
	d3, hit := svc.getCanvasCachedAtRevision("u:1", "c1", 2)
	if !hit || d3.Title != "v2" || d3.CloudRevision != 2 {
		t.Fatalf("expected write-through rev 2 hit, got hit=%v title=%q rev=%d", hit, d3.Title, d3.CloudRevision)
	}
	if !svc.isCanvasHydrated("u:1", "c1", 2) {
		t.Fatalf("expected rev 2 marked hydrated")
	}

	// 5. Mutating returned slice must not corrupt cached entry.
	d3.Drawings = append(d3.Drawings, cloudsync.SyncDrawingRef{DrawingID: "mutated"})
	d4, hit := svc.getCanvasCachedAtRevision("u:1", "c1", 2)
	if !hit || len(d4.Drawings) != 0 {
		t.Fatalf("cache slice mutation leaked: len=%d", len(d4.Drawings))
	}
}

func TestCanvasCacheStaleInflightDoesNotOverwriteInvalidation(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		select {
		case <-started:
		default:
			close(started)
		}
		<-release
		_ = json.NewEncoder(w).Encode(map[string]any{
			"success": true,
			"data": map[string]any{
				"canvas_id":      "c1",
				"title":          "stale-v1",
				"cloud_revision": 1,
				"payload_json":   `{"id":"c1","revision":1}`,
				"deleted":        false,
			},
		})
	}))
	defer srv.Close()

	client := cloudsync.NewClientWithOptions(srv.Client(), srv.Client(), true)
	svc := New(Options{Client: client, CanvasCacheTTL: 5 * time.Second, AllowUnsafeTestURLs: true})
	cred := cloudsync.Credential{Origin: srv.URL, APIKey: "sk-test"}

	done := make(chan error, 1)
	go func() {
		_, err := svc.getCanvasCached(context.Background(), cred, "u:1", "c1")
		done <- err
	}()
	<-started
	svc.invalidateCanvasCache("u:1", "c1")
	close(release)
	if err := <-done; err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if _, hit := svc.getCanvasCachedAtRevision("u:1", "c1", 1); hit {
		t.Fatalf("stale in-flight GET must not populate cache after invalidation")
	}
}

func TestCanvasCacheAtLeastBypassesStaleRevisionAndPreventsRegression(t *testing.T) {
	var rev atomic.Int64
	rev.Store(1)
	var getCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		getCalls.Add(1)
		rVal := rev.Load()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"success": true,
			"data": map[string]any{
				"canvas_id":      "c1",
				"title":          "v" + jsonNumber(rVal),
				"cloud_revision": rVal,
				"payload_json":   `{"id":"c1","revision":` + jsonNumber(rVal) + `}`,
				"deleted":        false,
			},
		})
	}))
	defer srv.Close()

	client := cloudsync.NewClientWithOptions(srv.Client(), srv.Client(), true)
	svc := New(Options{Client: client, CanvasCacheTTL: 5 * time.Second, AllowUnsafeTestURLs: true})
	cred := cloudsync.Credential{Origin: srv.URL, APIKey: "sk-test"}

	// Seed cache with rev 1.
	d1, err := svc.getCanvasCachedAtLeast(context.Background(), cred, "u:1", "c1", 1)
	if err != nil || d1.CloudRevision != 1 || getCalls.Load() != 1 {
		t.Fatalf("expected rev 1 seed (1 GET), got rev=%d calls=%d err=%v", d1.CloudRevision, getCalls.Load(), err)
	}

	// Upstream advances to rev 2; minRevision=2 must evict stale rev 1 and refetch.
	rev.Store(2)
	d2, err := svc.getCanvasCachedAtLeast(context.Background(), cred, "u:1", "c1", 2)
	if err != nil || d2.CloudRevision != 2 || getCalls.Load() != 2 {
		t.Fatalf("expected rev 2 refresh (2 GETs), got rev=%d calls=%d err=%v", d2.CloudRevision, getCalls.Load(), err)
	}

	// Out-of-order write attempting to store rev 1 must not regress unexpired rev 2.
	svc.putCanvasCache("u:1", cloudsync.CloudCanvasDetail{
		CanvasID:      "c1",
		Title:         "stale-write",
		CloudRevision: 1,
		PayloadJSON:   `{"id":"c1","revision":1}`,
	}, true)
	got, hit := svc.getCanvasCachedAtRevision("u:1", "c1", 2)
	if !hit || got.CloudRevision != 2 {
		t.Fatalf("expected rev 2 preserved, got hit=%v rev=%d", hit, got.CloudRevision)
	}
}

func TestGetCanvasRevisionMaps404ToErrRecordNotFound(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"success": false,
			"message": "not found",
		})
	}))
	defer srv.Close()

	btSvc, err := beeftv.NewWebService(beeftv.WebOptions{Origin: srv.URL, ClientVersion: "test"})
	if err != nil {
		t.Fatalf("beeftv.NewWebService: %v", err)
	}
	defer btSvc.Close()
	btSvc.SetWebCredentialResolver(func(_ context.Context, userID, teamID string) (beeftv.Credential, error) {
		return beeftv.Credential{
			BaseURL:   srv.URL,
			APIKey:    "sk-test",
			AccountID: userID,
		}, nil
	})

	client := cloudsync.NewClientWithOptions(srv.Client(), srv.Client(), true)
	svc := New(Options{
		BeefTV:              btSvc,
		Client:              client,
		AllowUnsafeTestURLs: true,
	})

	_, err = svc.GetCanvasRevision(context.Background(), "u1", "deleted-canvas")
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("GetCanvasRevision 404 err = %v, want gorm.ErrRecordNotFound", err)
	}
}

func jsonNumber(v int64) string {
	b, _ := json.Marshal(v)
	return string(b)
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
