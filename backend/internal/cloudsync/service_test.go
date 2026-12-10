package cloudsync

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"

	"gorm.io/gorm"
)

type mockCloudSyncServer struct {
	mu                 sync.Mutex
	apiKey             string
	blobs              map[string][]byte
	uploaded           map[string][]byte
	canvases           map[string]*mockCloudCanvas
	corruptBlob        map[string]bool
	omitPresignUpload  bool
	omitConfirmSHA     bool
	pageSizeOverride   int
	injectUploadHeader map[string]string
	seenCOSAuthHeader  bool
	server             *httptest.Server
}

type mockCloudCanvas struct {
	detail    CloudCanvasDetail
	revisions []SyncRevisionDetail
}

func newMockCloudSyncServer(t *testing.T, apiKey string) *mockCloudSyncServer {
	t.Helper()
	m := &mockCloudSyncServer{
		apiKey:      apiKey,
		blobs:       map[string][]byte{},
		uploaded:    map[string][]byte{},
		canvases:    map[string]*mockCloudCanvas{},
		corruptBlob: map[string]bool{},
	}
	m.server = httptest.NewServer(http.HandlerFunc(m.serveHTTP))
	t.Cleanup(m.server.Close)
	return m
}

func (m *mockCloudSyncServer) serveHTTP(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/cos/") {
		m.serveCOS(w, r)
		return
	}
	if r.Header.Get("Authorization") != "Bearer "+m.apiKey {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"success": false, "code": "unauthorized", "message": "invalid api key"})
		return
	}

	path := strings.TrimPrefix(r.URL.Path, "/v1/beeftv/sync")
	switch {
	case r.Method == http.MethodGet && path == "/status":
		m.mu.Lock()
		var used int64
		for _, b := range m.blobs {
			used += int64(len(b))
		}
		canvasCount := 0
		for _, c := range m.canvases {
			if !c.detail.Deleted {
				canvasCount++
			}
		}
		blobCount := len(m.blobs)
		m.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{
			"success": true,
			"data": map[string]any{
				"enabled":         true,
				"user_id":         42,
				"username":        "tester",
				"used_bytes":      used,
				"pending_bytes":   0,
				"remaining_bytes": 1073741824 - used,
				"quota_bytes":     1073741824,
				"canvas_count":    canvasCount,
				"blob_count":      blobCount,
				"max_blob_bytes":  524288000,
				"server_time":     time.Now().UTC().Format(time.RFC3339),
			},
		})

	case r.Method == http.MethodPost && path == "/blobs/presign-upload":
		var req PresignUploadRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		m.mu.Lock()
		items := make([]map[string]any, 0, len(req.Items))
		for idx, item := range req.Items {
			if item.SizeBytes <= 0 {
				m.mu.Unlock()
				writeJSON(w, http.StatusBadRequest, map[string]any{"success": false, "message": "size_bytes must be positive"})
				return
			}
			if m.omitPresignUpload && idx == 0 {
				continue
			}
			_, exists := m.blobs[item.SHA256]
			headers := map[string]string{"Content-Type": item.MimeType}
			for hk, hv := range m.injectUploadHeader {
				headers[hk] = hv
			}
			entry := map[string]any{
				"sha256":             item.SHA256,
				"exists":             exists,
				"size_bytes":         item.SizeBytes,
				"mime_type":          item.MimeType,
				"expires_in_seconds": 900,
			}
			if !exists {
				entry["upload_url"] = m.server.URL + "/cos/upload/" + item.SHA256
				entry["method"] = http.MethodPut
				entry["headers"] = headers
			}
			items = append(items, entry)
		}
		m.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"success": true, "data": map[string]any{"items": items}})

	case r.Method == http.MethodPost && path == "/blobs/confirm":
		var req ConfirmBlobsRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		m.mu.Lock()
		confirmed := []string{}
		missing := []string{}
		for idx, sha := range req.SHA256s {
			if m.omitConfirmSHA && idx == 0 {
				continue
			}
			if data, ok := m.uploaded[sha]; ok {
				m.blobs[sha] = data
				delete(m.uploaded, sha)
				confirmed = append(confirmed, sha)
			} else if _, ok := m.blobs[sha]; ok {
				confirmed = append(confirmed, sha)
			} else {
				missing = append(missing, sha)
			}
		}
		var used int64
		for _, b := range m.blobs {
			used += int64(len(b))
		}
		m.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{
			"success": true,
			"data": map[string]any{
				"confirmed":   confirmed,
				"missing":     missing,
				"used_bytes":  used,
				"quota_bytes": 1073741824,
			},
		})

	case r.Method == http.MethodPost && path == "/blobs/presign-download":
		var req PresignDownloadRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		m.mu.Lock()
		urls := map[string]string{}
		missing := []string{}
		for _, sha := range req.SHA256s {
			if _, ok := m.blobs[sha]; ok {
				urls[sha] = m.server.URL + "/cos/download/" + sha
			} else {
				missing = append(missing, sha)
			}
		}
		m.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{
			"success": true,
			"data": map[string]any{
				"urls":               urls,
				"missing":            missing,
				"expires_in_seconds": 900,
			},
		})

	case r.Method == http.MethodGet && path == "/canvases":
		m.mu.Lock()
		includeDeleted := r.URL.Query().Get("include_deleted") == "1"
		all := make([]CloudCanvasSummary, 0, len(m.canvases))
		for _, c := range m.canvases {
			if c.detail.Deleted && !includeDeleted {
				continue
			}
			all = append(all, CloudCanvasSummary{
				CanvasID:         c.detail.CanvasID,
				Title:            c.detail.Title,
				CloudRevision:    c.detail.CloudRevision,
				ContentHash:      c.detail.ContentHash,
				LastEditorUserID: c.detail.LastEditorUserID,
				LastEditorName:   c.detail.LastEditorName,
				LastDeviceName:   c.detail.LastDeviceName,
				ResourceCount:    len(c.detail.Resources),
				Deleted:          c.detail.Deleted,
				UpdatedAt:        c.detail.UpdatedAt,
				CreatedAt:        c.detail.CreatedAt,
			})
		}
		sort.Slice(all, func(i, j int) bool { return all[i].CanvasID < all[j].CanvasID })
		pageSize := m.pageSizeOverride
		if pageSize <= 0 {
			pageSize = 100
		}
		start := 0
		if cur := strings.TrimSpace(r.URL.Query().Get("cursor")); cur != "" {
			start, _ = strconv.Atoi(cur)
		}
		if start > len(all) {
			start = len(all)
		}
		end := min(start+pageSize, len(all))
		hasMore := end < len(all)
		nextCursor := ""
		if hasMore {
			nextCursor = strconv.Itoa(end)
		}
		pageItems := all[start:end]
		m.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{
			"success": true,
			"data": map[string]any{
				"items":       pageItems,
				"has_more":    hasMore,
				"next_cursor": nextCursor,
				"server_time": time.Now().UTC().Format(time.RFC3339),
			},
		})

	case strings.HasPrefix(path, "/canvases/"):
		m.serveCanvasPath(w, r, strings.TrimPrefix(path, "/canvases/"))

	default:
		writeJSON(w, http.StatusNotFound, map[string]any{"success": false, "message": "not found"})
	}
}

func (m *mockCloudSyncServer) serveCOS(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "" {
		m.mu.Lock()
		m.seenCOSAuthHeader = true
		m.mu.Unlock()
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte("unexpected Authorization header sent to COS"))
		return
	}
	if r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/cos/upload/") {
		sha := strings.TrimPrefix(r.URL.Path, "/cos/upload/")
		body, _ := io.ReadAll(r.Body)
		m.mu.Lock()
		m.uploaded[sha] = body
		m.mu.Unlock()
		w.WriteHeader(http.StatusOK)
		return
	}
	if r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/cos/download/") {
		sha := strings.TrimPrefix(r.URL.Path, "/cos/download/")
		m.mu.Lock()
		body, ok := m.blobs[sha]
		corrupt := m.corruptBlob[sha]
		m.mu.Unlock()
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if corrupt {
			body = append([]byte("CORRUPTED-"), body...)
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(body)
		return
	}
	w.WriteHeader(http.StatusMethodNotAllowed)
}

func (m *mockCloudSyncServer) serveCanvasPath(w http.ResponseWriter, r *http.Request, rest string) {
	parts := strings.Split(rest, "/")
	canvasID := parts[0]

	m.mu.Lock()
	defer m.mu.Unlock()

	if len(parts) == 2 && parts[1] == "revisions" && r.Method == http.MethodGet {
		c, ok := m.canvases[canvasID]
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]any{"success": false, "message": "canvas not found"})
			return
		}
		items := make([]SyncRevisionSummary, 0, len(c.revisions))
		for i := len(c.revisions) - 1; i >= 0; i-- {
			rev := c.revisions[i]
			items = append(items, SyncRevisionSummary{
				CloudRevision: rev.CloudRevision,
				Title:         rev.Title,
				Summary:       rev.Summary,
				ContentHash:   rev.ContentHash,
				ActorUserID:   "42",
				ActorName:     rev.ActorName,
				DeviceName:    rev.DeviceName,
				ResourceCount: len(rev.Resources),
				CreatedAt:     rev.CreatedAt,
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"success": true, "data": map[string]any{"canvas_id": canvasID, "items": items}})
		return
	}

	if len(parts) == 3 && parts[1] == "revisions" && r.Method == http.MethodGet {
		c, ok := m.canvases[canvasID]
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]any{"success": false, "message": "canvas not found"})
			return
		}
		wantRev, _ := strconv.ParseInt(parts[2], 10, 64)
		for _, rev := range c.revisions {
			if rev.CloudRevision == wantRev {
				writeJSON(w, http.StatusOK, map[string]any{"success": true, "data": rev})
				return
			}
		}
		writeJSON(w, http.StatusNotFound, map[string]any{"success": false, "message": "revision not found"})
		return
	}

	switch r.Method {
	case http.MethodGet:
		c, ok := m.canvases[canvasID]
		if !ok || (c.detail.Deleted && r.URL.Query().Get("include_deleted") != "1") {
			writeJSON(w, http.StatusNotFound, map[string]any{"success": false, "message": "canvas not found"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"success": true, "data": c.detail})

	case http.MethodPut:
		var req PutCanvasRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		now := FlexTime{Time: time.Now().UTC()}
		existing, ok := m.canvases[canvasID]
		if ok && !existing.detail.Deleted && req.BaseRevision != existing.detail.CloudRevision {
			writeJSON(w, http.StatusConflict, map[string]any{
				"success": false,
				"code":    "revision_conflict_any_code",
				"message": "revision conflict",
				"data": ConflictInfo{
					CanvasID:          canvasID,
					ServerRevision:    existing.detail.CloudRevision,
					ServerContentHash: existing.detail.ContentHash,
					ServerEditorName:  existing.detail.LastEditorName,
					ServerDeviceName:  existing.detail.LastDeviceName,
					ServerUpdatedAt:   existing.detail.UpdatedAt,
				},
			})
			return
		}
		if ok && existing.detail.Deleted && req.BaseRevision != 0 {
			writeJSON(w, http.StatusConflict, map[string]any{
				"success": false,
				"message": "canvas deleted remotely; pass base_revision=0 to revive",
			})
			return
		}
		nextRev := int64(1)
		createdAt := now
		if ok {
			nextRev = existing.detail.CloudRevision + 1
			createdAt = existing.detail.CreatedAt
		}
		hash := ComputeContentHash(req.Title, req.PayloadJSON, req.Drawings)
		detail := CloudCanvasDetail{
			CanvasID:         canvasID,
			Title:            req.Title,
			CloudRevision:    nextRev,
			ContentHash:      hash,
			PayloadJSON:      req.PayloadJSON,
			Drawings:         req.Drawings,
			Resources:        req.Resources,
			LastEditorUserID: "42",
			LastEditorName:   "tester",
			LastDeviceName:   req.DeviceName,
			Deleted:          false,
			UpdatedAt:        now,
			CreatedAt:        createdAt,
		}
		revEntry := SyncRevisionDetail{
			CloudRevision: nextRev,
			Title:         req.Title,
			PayloadJSON:   req.PayloadJSON,
			Drawings:      req.Drawings,
			Resources:     req.Resources,
			ContentHash:   hash,
			Summary:       req.Summary,
			ActorName:     "tester",
			DeviceName:    req.DeviceName,
			CreatedAt:     now,
		}
		if !ok {
			m.canvases[canvasID] = &mockCloudCanvas{detail: detail, revisions: []SyncRevisionDetail{revEntry}}
		} else {
			existing.detail = detail
			existing.revisions = append(existing.revisions, revEntry)
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"success": true,
			"data": PutCanvasResponse{
				CanvasID:       canvasID,
				CloudRevision:  nextRev,
				ContentHash:    hash,
				LastEditorName: "tester",
				LastDeviceName: req.DeviceName,
				UpdatedAt:      now,
			},
		})

	case http.MethodDelete:
		c, ok := m.canvases[canvasID]
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]any{"success": false, "message": "not found"})
			return
		}
		c.detail.Deleted = true
		writeJSON(w, http.StatusOK, map[string]any{"success": true, "data": map[string]any{"deleted": true}})
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func setupTestDevice(t *testing.T, serverURL, apiKey, deviceName string) (*Service, *gorm.DB, *asset.FileStore, string) {
	t.Helper()
	dir := t.TempDir()
	db, err := database.Open(database.Config{DataDir: dir})
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	sqlDB, _ := db.DB()
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatalf("migrate db: %v", err)
	}
	fs := asset.NewFileStore(dir)
	repo := repository.New(db)
	svc := NewService(db, fs, canvas.New(repo, nil), StaticCredentialProvider{Origin: serverURL, APIKey: apiKey, AccountName: "tester"}, deviceName)
	svc.SetTempDir(DefaultTempDir(dir))
	// Enable loopback mock COS URLs strictly inside unit tests.
	svc.client = NewClient(nil, &http.Client{Timeout: 10 * time.Second})
	svc.client.allowUnsafeTestURLs = true
	return svc, db, fs, dir
}

func TestSafeSyncObjectKeyCrossOSPathSafety(t *testing.T) {
	sha := strings.Repeat("a", 64)
	cases := []struct {
		name string
		mime string
		hint string
		want string
	}{
		{"normal unix key", "image/png", "user/image/2026/hero.png", "sync/aa/" + sha + ".png"},
		{"windows drive path", "image/png", `C:\Users\alice\..\..\evil.jpg`, "sync/aa/" + sha + ".jpg"},
		{"unc share path", "video/mp4", `\\server\share\clip.mp4`, "sync/aa/" + sha + ".mp4"},
		{"traversal without ext", "image/webp", "../../etc/passwd", "sync/aa/" + sha + ".webp"},
		{"weird ext rejected", "audio/mpeg", "foo.bar baz", "sync/aa/" + sha + ".mp3"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := SafeSyncObjectKey(sha, tc.mime, tc.hint)
			if err != nil {
				t.Fatalf("SafeSyncObjectKey: %v", err)
			}
			if got != tc.want {
				t.Fatalf("got %q want %q", got, tc.want)
			}
			if strings.Contains(got, "..") || strings.Contains(got, `\`) || filepath.IsAbs(got) {
				t.Fatalf("unsafe object key produced: %q", got)
			}
		})
	}
	if _, err := SafeSyncObjectKey("not-a-sha", "image/png", "a.png"); err == nil {
		t.Fatal("expected invalid sha to fail")
	}
}

func TestCOSPresignedURLSSRFAndAllowlistValidation(t *testing.T) {
	c := NewClient(nil, nil) // production strict defaults: allowUnsafeTestURLs == false
	ctx := context.Background()

	rejected := []string{
		"http://bucket-123.cos.ap-guangzhou.myqcloud.com/obj",
		"https://169.254.169.254/latest/meta-data/",
		"https://127.0.0.1/secret",
		"https://localhost/secret",
		"https://evil.example.com/blob",
		"https://myqcloud.com/no-subdomain",
		"https://user:pass@bucket.cos.ap-guangzhou.myqcloud.com/obj",
		"https://bucket.cos.ap-guangzhou.myqcloud.com/obj#frag",
	}
	for _, raw := range rejected {
		if _, err := c.validateCOSPresignedURL(ctx, raw); err == nil {
			t.Fatalf("expected COS URL %q to be rejected", raw)
		}
	}

	// Verify cross-host redirect rejection.
	origReq, _ := http.NewRequest(http.MethodGet, "https://bucket-1.cos.ap-guangzhou.myqcloud.com/a", nil)
	crossReq, _ := http.NewRequest(http.MethodGet, "https://bucket-2.cos.ap-guangzhou.myqcloud.com/a", nil)
	if err := c.checkBlobRedirect(crossReq, []*http.Request{origReq}); err == nil {
		t.Fatal("expected cross-host COS redirect to be rejected")
	}
	// Verify API client never follows redirects (protects Bearer token).
	if err := c.apiClient.CheckRedirect(crossReq, []*http.Request{origReq}); !errors.Is(err, http.ErrUseLastResponse) {
		t.Fatalf("expected apiClient CheckRedirect to return ErrUseLastResponse, got %v", err)
	}
}

func TestUploadMissingBlobsRejectsIncompletePresignAndConfirmAndStripsAuthHeader(t *testing.T) {
	ctx := context.Background()
	srv := newMockCloudSyncServer(t, "sk-strict")
	dev, db, fs, _ := setupTestDevice(t, srv.server.URL, "sk-strict", "Mac")
	userID := "u-strict"
	now := time.Now().UTC()

	// Seed a real file + a 0-byte placeholder file (which must be skipped cleanly).
	data := []byte("strict-upload-bytes")
	if err := fs.Write("u/img.png", bytes.NewReader(data)); err != nil {
		t.Fatal(err)
	}
	if err := fs.Write("u/empty.png", bytes.NewReader(nil)); err != nil {
		t.Fatal(err)
	}
	_ = db.Create(&model.Resource{
		ID: "r-real", UserID: userID, Kind: "image", Status: model.ResourceStatusReady,
		Provider: "local", ObjectKey: "u/img.png", MimeType: "image/png", Size: int64(len(data)), CreatedAt: now, UpdatedAt: now,
	}).Error
	_ = db.Create(&model.Resource{
		ID: "r-zero", UserID: userID, Kind: "image", Status: model.ResourceStatusReady,
		Provider: "local", ObjectKey: "u/empty.png", MimeType: "image/png", Size: 0, CreatedAt: now, UpdatedAt: now,
	}).Error
	_ = db.Create(&model.CanvasProject{
		ID: "c-strict", UserID: userID, Title: "完整校验", Revision: 1, CreatedAt: now, UpdatedAt: now,
		PayloadJSON: `{"id":"c-strict","nodes":[{"id":"n1","type":"image","title":"图1","metadata":{"storageKey":"resource:r-real"}},{"id":"n2","type":"image","title":"空图","metadata":{"storageKey":"resource:r-zero"}}],"connections":[]}`,
	}).Error

	// 1. Omitted presign-upload item MUST fail push before PutCanvas.
	srv.omitPresignUpload = true
	if _, err := dev.PushCanvas(ctx, userID, "c-strict", PushOptions{AutoResolve: true}); err == nil {
		t.Fatal("expected partial presign-upload response to fail push")
	}
	if len(srv.canvases) != 0 {
		t.Fatal("PutCanvas must not run when presign-upload is incomplete")
	}
	srv.omitPresignUpload = false

	// 2. Omitted confirm item MUST fail push before PutCanvas.
	srv.omitConfirmSHA = true
	if _, err := dev.PushCanvas(ctx, userID, "c-strict", PushOptions{AutoResolve: true}); err == nil {
		t.Fatal("expected partial confirm response to fail push")
	}
	if len(srv.canvases) != 0 {
		t.Fatal("PutCanvas must not run when confirm omits uploaded SHA")
	}
	srv.omitConfirmSHA = false

	// 3. Injected Authorization header in presign response MUST be stripped before sending to COS, and 0-byte resource skipped cleanly.
	srv.injectUploadHeader = map[string]string{"Authorization": "Bearer leaked"}
	res, err := dev.PushCanvas(ctx, userID, "c-strict", PushOptions{AutoResolve: true})
	if err != nil {
		t.Fatalf("expected valid push to succeed, got %v", err)
	}
	if srv.seenCOSAuthHeader {
		t.Fatal("Authorization header from presign headers leaked to COS PUT")
	}
	if res.UploadedBlobs != 1 {
		t.Fatalf("expected 1 uploaded blob (0-byte skipped), got %d", res.UploadedBlobs)
	}
}

func TestEndToEndPushPullConflictMergeDrawingDeleteAndCloudRestore(t *testing.T) {
	ctx := context.Background()
	srv := newMockCloudSyncServer(t, "sk-sync-test")
	srv.pageSizeOverride = 1 // Exercise cursor pagination in ListCanvases!

	devA, dbA, fsA, _ := setupTestDevice(t, srv.server.URL, "sk-sync-test", "Mac-Mini")
	devB, dbB, fsB, _ := setupTestDevice(t, srv.server.URL, "sk-sync-test", "Win-Desk")
	userID := "local-owner"

	// 1. Seed Device A with image resource + playback transcode (skipped) + drawing d-1.
	imgBytes := []byte("fake-png-binary-payload-for-sync-test-12345")
	imgSum := sha256.Sum256(imgBytes)
	imgSHA := hex.EncodeToString(imgSum[:])
	if err := fsA.Write("u1/image/shot1.png", bytes.NewReader(imgBytes)); err != nil {
		t.Fatalf("write resource: %v", err)
	}
	if err := fsA.Write("playback/derived-h264.mp4", bytes.NewReader([]byte("derived-playback-never-sync"))); err != nil {
		t.Fatalf("write playback: %v", err)
	}
	now := time.Now().UTC()
	_ = dbA.Create(&model.Resource{
		ID: "res-img-1", UserID: userID, Kind: "image", Status: model.ResourceStatusReady,
		Provider: "local", ObjectKey: "u1/image/shot1.png", PublicURL: "/api/resources/res-img-1/file",
		MimeType: "image/png", Size: int64(len(imgBytes)), Width: 1024, Height: 768,
		PlaybackStatus: model.PlaybackStatusReady, PlaybackObjectKey: "playback/derived-h264.mp4",
		CreatedAt: now, UpdatedAt: now,
	}).Error
	_ = dbA.Create(&model.CanvasDrawing{
		UserID: userID, CanvasID: "canvas-e2e", DrawingID: "draw-1", Engine: "sketch",
		Revision: 1, SnapshotJSON: `{"shapes":["s1"]}`, ShapeCount: 1, PageCount: 1,
		CreatedAt: now, UpdatedAt: now,
	}).Error

	v1Payload := `{"id":"canvas-e2e","title":"短剧分镜","nodes":[{"id":"n-img","type":"image","title":"角色定妆","position":{"x":0,"y":0},"width":300,"height":200,"metadata":{"storageKey":"resource:res-img-1","prompt":"初始设定"}},{"id":"n-text","type":"text","title":"对白","position":{"x":400,"y":0},"width":300,"height":160,"metadata":{"content":"你好世界"}}],"connections":[{"id":"c-1","fromNodeId":"n-img","toNodeId":"n-text"}]}`
	_ = dbA.Create(&model.CanvasProject{
		ID: "canvas-e2e", UserID: userID, Title: "短剧分镜", PayloadJSON: v1Payload, Revision: 1, CreatedAt: now, UpdatedAt: now,
	}).Error

	// Also create a second canvas to verify paginated ListCanvases.
	_ = dbA.Create(&model.CanvasProject{
		ID: "canvas-page-2", UserID: userID, Title: "第二页画布", PayloadJSON: `{"id":"canvas-page-2","nodes":[],"connections":[]}`, Revision: 1, CreatedAt: now, UpdatedAt: now,
	}).Error
	if _, err := devA.PushCanvas(ctx, userID, "canvas-page-2", PushOptions{AutoResolve: true}); err != nil {
		t.Fatalf("push page-2: %v", err)
	}

	// Push v1 from Device A -> uploads 1 blob (playback skipped).
	push1, err := devA.PushCanvas(ctx, userID, "canvas-e2e", PushOptions{AutoResolve: true, Summary: "首次上传"})
	if err != nil || push1.CloudRevision != 1 || push1.UploadedBlobs != 1 || len(srv.blobs) != 1 {
		t.Fatalf("unexpected push1: %+v blobs=%d err=%v", push1, len(srv.blobs), err)
	}

	// Verify paginated ListCanvases sees both canvases on Device B.
	listBInit, err := devB.ListCanvases(ctx, userID)
	if err != nil || len(listBInit) != 2 {
		t.Fatalf("expected 2 canvases via cursor pagination on B, got %+v err=%v", listBInit, err)
	}

	// 2. Device B pulls canvas-e2e -> gets image blob + drawing draw-1!
	// First plant a corrupted pre-existing file at targetKey to verify materializeVerifiedBlob overwrites it!
	safeKey, _ := SafeSyncObjectKey(imgSHA, "image/png", "shot1.png")
	_ = fsB.Write(safeKey, bytes.NewReader([]byte("stale-corrupt-local-file")))
	pullB1, err := devB.PullCanvas(ctx, userID, "canvas-e2e", PullOptions{})
	if err != nil || pullB1.CloudRevision != 1 || pullB1.DownloadedBlobs != 1 {
		t.Fatalf("unexpected pullB1: %+v err=%v", pullB1, err)
	}
	fB, _ := fsB.Open(safeKey)
	gotBytesB, _ := io.ReadAll(fB)
	_ = fB.Close()
	if !bytes.Equal(gotBytesB, imgBytes) {
		t.Fatal("expected materializeVerifiedBlob to overwrite corrupted pre-existing file at targetKey")
	}
	liveDrawingsB, _ := devB.loadLocalDrawings(userID, "canvas-e2e")
	if len(liveDrawingsB) != 1 || liveDrawingsB[0].DrawingID != "draw-1" {
		t.Fatalf("expected draw-1 pulled on B, got %+v", liveDrawingsB)
	}

	// 3. Device A deletes draw-1 + edits n-text, pushes v2.
	if err := repository.New(dbA).TombstoneCanvasDrawing(userID, "canvas-e2e", "draw-1", time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	aPayloadV2 := `{"id":"canvas-e2e","title":"短剧分镜","nodes":[{"id":"n-img","type":"image","title":"角色定妆","position":{"x":0,"y":0},"width":300,"height":200,"metadata":{"storageKey":"resource:res-img-1","prompt":"初始设定"}},{"id":"n-text","type":"text","title":"对白","position":{"x":400,"y":0},"width":300,"height":160,"metadata":{"content":"Mac端修改的对白"}},{"id":"n-mac","type":"text","title":"Mac新增","position":{"x":800,"y":0}}],"connections":[{"id":"c-1","fromNodeId":"n-img","toNodeId":"n-text"}]}`
	_ = dbA.Model(&model.CanvasProject{}).Where("id = ?", "canvas-e2e").Updates(map[string]any{"payload_json": aPayloadV2, "revision": 2}).Error
	pushA2, err := devA.PushCanvas(ctx, userID, "canvas-e2e", PushOptions{AutoResolve: true, Summary: "Mac删画板并改对白"})
	if err != nil || pushA2.CloudRevision != 2 || pushA2.UploadedBlobs != 0 || pushA2.ReusedBlobs != 1 {
		t.Fatalf("unexpected pushA2: %+v err=%v", pushA2, err)
	}

	// Device B concurrently edits n-text (leaves draw-1 untouched) -> pushes with AutoResolve.
	bPayloadLocal := `{"id":"canvas-e2e","title":"短剧分镜","nodes":[{"id":"n-img","type":"image","title":"角色定妆","position":{"x":0,"y":0},"width":300,"height":200,"metadata":{"storageKey":"resource:res-img-1","prompt":"初始设定"}},{"id":"n-text","type":"text","title":"对白","position":{"x":400,"y":0},"width":300,"height":160,"metadata":{"content":"Win端修改的对白"}},{"id":"n-win","type":"text","title":"Win新增","position":{"x":800,"y":300}}],"connections":[{"id":"c-1","fromNodeId":"n-img","toNodeId":"n-text"}]}`
	_ = dbB.Model(&model.CanvasProject{}).Where("id = ?", "canvas-e2e").Updates(map[string]any{"payload_json": bPayloadLocal, "revision": 2}).Error

	pushB3, err := devB.PushCanvas(ctx, userID, "canvas-e2e", PushOptions{AutoResolve: true})
	if err != nil || !pushB3.Merged || pushB3.CloudRevision != 3 || pushB3.ConflictCount != 1 {
		t.Fatalf("expected merged v3 with 1 conflict copy, got %+v err=%v", pushB3, err)
	}
	if pushB3.ConflictNodes[0].ConflictFrameID == "" {
		t.Fatalf("expected native collapsed Frame wrapper on conflict copy, got %+v", pushB3.ConflictNodes[0])
	}
	// Verify draw-1 deletion from Device A propagated and tombstoned draw-1 on Device B!
	dRowB, err := repository.New(dbB).CanvasDrawingIncludingDeleted(userID, "canvas-e2e", "draw-1")
	if err != nil || dRowB.TombstonedAt == nil {
		t.Fatalf("expected draw-1 tombstoned on Device B after merge, got %+v err=%v", dRowB, err)
	}

	// 4. Device A pulls v3 -> sees primary + native collapsed Frame + child conflict copy + n-mac + n-win (6 nodes total).
	pullA3, err := devA.PullCanvas(ctx, userID, "canvas-e2e", PullOptions{})
	if err != nil || pullA3.CloudRevision != 3 || pullA3.Merged {
		t.Fatalf("expected fast-forward pull v3 on A, got %+v err=%v", pullA3, err)
	}
	var projA model.CanvasProject
	_ = dbA.First(&projA, "id = ?", "canvas-e2e").Error
	var parsedA struct {
		Nodes []map[string]any `json:"nodes"`
	}
	_ = json.Unmarshal([]byte(projA.PayloadJSON), &parsedA)
	if len(parsedA.Nodes) != 6 {
		t.Fatalf("expected 6 nodes (n-img, n-text, conflict-frame, conflict-child, n-mac, n-win), got %d", len(parsedA.Nodes))
	}

	// 5. Real Cloud Restore: Device A restores v1 -> creates new cloud v4 -> Device B pulls v4 and converges!
	restoreRes, err := devA.RestoreRevision(ctx, userID, "canvas-e2e", 1)
	if err != nil || restoreRes.RestoredCloudRev != 1 || restoreRes.CloudRevision != 4 {
		t.Fatalf("expected restore v1 to publish cloud v4, got %+v err=%v", restoreRes, err)
	}
	pullB4, err := devB.PullCanvas(ctx, userID, "canvas-e2e", PullOptions{})
	if err != nil || pullB4.CloudRevision != 4 {
		t.Fatalf("expected Device B to pull restored cloud v4, got %+v err=%v", pullB4, err)
	}
	var projB model.CanvasProject
	_ = dbB.First(&projB, "id = ?", "canvas-e2e").Error
	var parsedB struct {
		Nodes []map[string]any `json:"nodes"`
	}
	_ = json.Unmarshal([]byte(projB.PayloadJSON), &parsedB)
	if len(parsedB.Nodes) != 2 {
		t.Fatalf("expected Device B to converge to restored v1 (2 nodes), got %d", len(parsedB.Nodes))
	}
	// draw-1 should also be revived on Device B because v1 had draw-1!
	revivedDrawingsB, _ := devB.loadLocalDrawings(userID, "canvas-e2e")
	if len(revivedDrawingsB) != 1 || revivedDrawingsB[0].DrawingID != "draw-1" {
		t.Fatalf("expected draw-1 revived after restoring v1, got %+v", revivedDrawingsB)
	}

	// 6. Corrupted blob download MUST fail SHA-256 verification before touching FileStore.
	devC, dbC, fsC, _ := setupTestDevice(t, srv.server.URL, "sk-sync-test", "Linux-CI")
	srv.corruptBlob[imgSHA] = true
	if _, err := devC.PullCanvas(ctx, userID, "canvas-e2e", PullOptions{}); err == nil {
		t.Fatal("expected corrupted blob download to fail SHA-256 verification")
	}
	var countC int64
	dbC.Model(&model.Resource{}).Count(&countC)
	if countC != 0 || fsC.Exists(safeKey) == nil {
		t.Fatalf("corrupted download must not write DB (%d) or FileStore", countC)
	}
	srv.corruptBlob[imgSHA] = false

	// 7. DeleteCloudCanvas removes cloud copy -> Device B sees it as local_only -> pushing from B revives cleanly with base_revision=0!
	if err := devA.DeleteCloudCanvas(ctx, userID, "canvas-e2e"); err != nil {
		t.Fatalf("DeleteCloudCanvas: %v", err)
	}
	listBAfterDel, err := devB.ListCanvases(ctx, userID)
	if err != nil {
		t.Fatal(err)
	}
	foundLocalOnly := false
	for _, it := range listBAfterDel {
		if it.CanvasID == "canvas-e2e" && it.SyncState == SyncStateLocalOnly && !it.CloudExists {
			foundLocalOnly = true
		}
	}
	if !foundLocalOnly {
		t.Fatalf("expected deleted cloud canvas to classify as local_only on B, got %+v", listBAfterDel)
	}
	revivePush, err := devB.PushCanvas(ctx, userID, "canvas-e2e", PushOptions{AutoResolve: true, Summary: "重新上传复活"})
	if err != nil || revivePush.CloudRevision != 5 {
		t.Fatalf("expected push to revive deleted cloud canvas as v5, got %+v err=%v", revivePush, err)
	}
	_ = os.ErrNotExist
}

func TestPushConflictWithoutAutoResolveReturnsConflictError(t *testing.T) {
	ctx := context.Background()
	srv := newMockCloudSyncServer(t, "sk-conflict")
	devA, dbA, _, _ := setupTestDevice(t, srv.server.URL, "sk-conflict", "Mac")
	devB, dbB, _, _ := setupTestDevice(t, srv.server.URL, "sk-conflict", "Win")
	userID := "u1"
	now := time.Now().UTC()

	for _, db := range []*gorm.DB{dbA, dbB} {
		_ = db.Create(&model.CanvasProject{
			ID: "c-conflict", UserID: userID, Title: "冲突测试",
			PayloadJSON: `{"id":"c-conflict","nodes":[{"id":"n1","title":"初稿"}],"connections":[]}`,
			Revision:    1, CreatedAt: now, UpdatedAt: now,
		}).Error
	}
	if _, err := devA.PushCanvas(ctx, userID, "c-conflict", PushOptions{AutoResolve: false}); err != nil {
		t.Fatalf("devA push: %v", err)
	}
	_, err := devB.PushCanvas(ctx, userID, "c-conflict", PushOptions{AutoResolve: false})
	var conflictErr *ConflictError
	if !errors.As(err, &conflictErr) || conflictErr.Info.ServerRevision != 1 {
		t.Fatalf("expected *ConflictError with ServerRevision=1 regardless of error code string, got %v", err)
	}
}
