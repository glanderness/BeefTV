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
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
)

type mockCloudSyncServer struct {
	mu          sync.Mutex
	apiKey      string
	blobs       map[string][]byte
	uploaded    map[string][]byte // staged before confirm
	canvases    map[string]*mockCloudCanvas
	corruptBlob map[string]bool
	server      *httptest.Server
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
				"enabled":        true,
				"user_id":        42,
				"username":       "tester",
				"used_bytes":     used,
				"quota_bytes":    1073741824,
				"canvas_count":   canvasCount,
				"blob_count":     blobCount,
				"max_blob_bytes": 524288000,
			},
		})

	case r.Method == http.MethodPost && path == "/blobs/presign-upload":
		var req PresignUploadRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		m.mu.Lock()
		items := make([]map[string]any, 0, len(req.Items))
		for _, item := range req.Items {
			_, exists := m.blobs[item.SHA256]
			entry := map[string]any{
				"sha256":             item.SHA256,
				"exists":             exists,
				"expires_in_seconds": 900,
			}
			if !exists {
				entry["upload_url"] = m.server.URL + "/cos/upload/" + item.SHA256
				entry["headers"] = map[string]string{"Content-Type": item.MimeType}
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
		for _, sha := range req.SHA256s {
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
		items := make([]CloudCanvasSummary, 0, len(m.canvases))
		for _, c := range m.canvases {
			items = append(items, CloudCanvasSummary{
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
		m.mu.Unlock()
		writeJSON(w, http.StatusOK, map[string]any{"success": true, "data": map[string]any{"items": items}})

	case strings.HasPrefix(path, "/canvases/"):
		m.serveCanvasPath(w, r, strings.TrimPrefix(path, "/canvases/"))

	default:
		writeJSON(w, http.StatusNotFound, map[string]any{"success": false, "message": "not found"})
	}
}

func (m *mockCloudSyncServer) serveCOS(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "" {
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

	// /canvases/:id/revisions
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
		writeJSON(w, http.StatusOK, map[string]any{"success": true, "data": map[string]any{"items": items}})
		return
	}

	// /canvases/:id/revisions/:rev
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
		if !ok || c.detail.Deleted {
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
				"code":    ReasonRevisionConflict,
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
	svc := NewService(db, fs, StaticCredentialProvider{Origin: serverURL, APIKey: apiKey, AccountName: "tester"}, deviceName)
	svc.SetTempDir(DefaultTempDir(dir))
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

func TestEndToEndPushPullConflictAutoMergeAndRevisionRestore(t *testing.T) {
	ctx := context.Background()
	srv := newMockCloudSyncServer(t, "sk-sync-test")

	devA, dbA, fsA, _ := setupTestDevice(t, srv.server.URL, "sk-sync-test", "Mac-Mini")
	devB, dbB, fsB, _ := setupTestDevice(t, srv.server.URL, "sk-sync-test", "Win-Desk")
	userID := "local-owner"

	// 1. Seed Device A with a local image resource + playback transcode (must be skipped!).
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
	if err := dbA.Create(&model.Resource{
		ID:                "res-img-1",
		UserID:            userID,
		Kind:              "image",
		Status:            model.ResourceStatusReady,
		Provider:          "local",
		ObjectKey:         "u1/image/shot1.png",
		PublicURL:         "/api/resources/res-img-1/file",
		MimeType:          "image/png",
		Size:              int64(len(imgBytes)),
		Width:             1024,
		Height:            768,
		PlaybackStatus:    model.PlaybackStatusReady,
		PlaybackObjectKey: "playback/derived-h264.mp4",
		CreatedAt:         now,
		UpdatedAt:         now,
	}).Error; err != nil {
		t.Fatalf("create resource: %v", err)
	}

	v1Payload := `{"id":"canvas-e2e","title":"短剧分镜","nodes":[{"id":"n-img","type":"image","title":"角色定妆","position":{"x":0,"y":0},"width":300,"height":200,"metadata":{"storageKey":"resource:res-img-1","prompt":"初始设定"}},{"id":"n-text","type":"text","title":"对白","position":{"x":400,"y":0},"width":300,"height":160,"metadata":{"content":"你好世界"}}],"connections":[{"id":"c-1","fromNodeId":"n-img","toNodeId":"n-text"}]}`
	if err := dbA.Create(&model.CanvasProject{
		ID:          "canvas-e2e",
		UserID:      userID,
		Title:       "短剧分镜",
		PayloadJSON: v1Payload,
		Revision:    1,
		CreatedAt:   now,
		UpdatedAt:   now,
	}).Error; err != nil {
		t.Fatalf("create canvas: %v", err)
	}

	// Push v1 from Device A -> uploads 1 blob (playback blob is NOT uploaded).
	push1, err := devA.PushCanvas(ctx, userID, "canvas-e2e", PushOptions{AutoResolve: true, Summary: "首次上传"})
	if err != nil {
		t.Fatalf("push v1: %v", err)
	}
	if push1.CloudRevision != 1 || push1.UploadedBlobs != 1 || push1.ReusedBlobs != 0 {
		t.Fatalf("unexpected push1 result: %+v", push1)
	}
	if len(srv.blobs) != 1 {
		t.Fatalf("expected strictly 1 blob on server (skipping playback), got %d", len(srv.blobs))
	}

	// Verify blob hash cache was populated and hits on second call.
	var cachedBlob model.CloudSyncBlobCache
	if err := dbA.First(&cachedBlob, "resource_id = ?", "res-img-1").Error; err != nil || cachedBlob.SHA256 != imgSHA {
		t.Fatalf("expected blob cache hit for res-img-1, got %+v err=%v", cachedBlob, err)
	}
	_, _, hit, err := devA.hashLocalResource(model.Resource{ID: "res-img-1", ObjectKey: "u1/image/shot1.png"})
	if err != nil || !hit {
		t.Fatalf("expected cache hit=true on unchanged file, hit=%v err=%v", hit, err)
	}

	// 2. Device B pulls canvas-e2e -> downloads blob, verifies SHA-256, sets PlaybackStatus="none".
	pullB1, err := devB.PullCanvas(ctx, userID, "canvas-e2e", PullOptions{})
	if err != nil {
		t.Fatalf("pullB1: %v", err)
	}
	if pullB1.CloudRevision != 1 || pullB1.DownloadedBlobs != 1 || pullB1.Merged {
		t.Fatalf("unexpected pullB1: %+v", pullB1)
	}
	var resB model.Resource
	if err := dbB.First(&resB, "id = ?", "res-img-1").Error; err != nil {
		t.Fatalf("resource missing on Device B: %v", err)
	}
	if resB.Status != model.ResourceStatusReady || resB.Provider != "local" || resB.PlaybackStatus != model.PlaybackStatusNone || resB.PlaybackObjectKey != "" {
		t.Fatalf("unexpected pulled resource row: %+v", resB)
	}
	fB, err := fsB.Open(resB.ObjectKey)
	if err != nil {
		t.Fatalf("open pulled file on B: %v", err)
	}
	gotBytesB, _ := io.ReadAll(fB)
	_ = fB.Close()
	if !bytes.Equal(gotBytesB, imgBytes) {
		t.Fatalf("pulled file bytes mismatch on Device B")
	}

	// 3. Concurrent edits on BOTH devices to the SAME node ("n-text") + disjoint additions!
	aPayloadV2 := `{"id":"canvas-e2e","title":"短剧分镜","nodes":[{"id":"n-img","type":"image","title":"角色定妆","position":{"x":0,"y":0},"width":300,"height":200,"metadata":{"storageKey":"resource:res-img-1","prompt":"初始设定"}},{"id":"n-text","type":"text","title":"对白","position":{"x":400,"y":0},"width":300,"height":160,"metadata":{"content":"Mac端修改的对白"}},{"id":"n-mac","type":"text","title":"Mac新增","position":{"x":800,"y":0}}],"connections":[{"id":"c-1","fromNodeId":"n-img","toNodeId":"n-text"}]}`
	if err := dbA.Model(&model.CanvasProject{}).Where("id = ?", "canvas-e2e").Updates(map[string]any{"payload_json": aPayloadV2, "revision": 2}).Error; err != nil {
		t.Fatal(err)
	}
	pushA2, err := devA.PushCanvas(ctx, userID, "canvas-e2e", PushOptions{AutoResolve: true, Summary: "Mac改对白"})
	if err != nil {
		t.Fatalf("pushA2: %v", err)
	}
	if pushA2.CloudRevision != 2 || pushA2.UploadedBlobs != 0 || pushA2.ReusedBlobs != 1 {
		t.Fatalf("expected blob dedup on pushA2, got %+v", pushA2)
	}

	bPayloadLocal := `{"id":"canvas-e2e","title":"短剧分镜","nodes":[{"id":"n-img","type":"image","title":"角色定妆","position":{"x":0,"y":0},"width":300,"height":200,"metadata":{"storageKey":"resource:res-img-1","prompt":"初始设定"}},{"id":"n-text","type":"text","title":"对白","position":{"x":400,"y":0},"width":300,"height":160,"metadata":{"content":"Win端修改的对白"}},{"id":"n-win","type":"text","title":"Win新增","position":{"x":800,"y":300}}],"connections":[{"id":"c-1","fromNodeId":"n-img","toNodeId":"n-text"}]}`
	if err := dbB.Model(&model.CanvasProject{}).Where("id = ?", "canvas-e2e").Updates(map[string]any{"payload_json": bPayloadLocal, "revision": 2}).Error; err != nil {
		t.Fatal(err)
	}

	// ListCanvases on Device B must classify as "diverged".
	listB, err := devB.ListCanvases(ctx, userID)
	if err != nil || len(listB) != 1 || listB[0].SyncState != SyncStateDiverged {
		t.Fatalf("expected diverged on Device B, got %+v err=%v", listB, err)
	}

	// Device B pushes with AutoResolve: true -> hits 409, auto-merges, pushes v3!
	pushB3, err := devB.PushCanvas(ctx, userID, "canvas-e2e", PushOptions{AutoResolve: true})
	if err != nil {
		t.Fatalf("pushB3 auto-merge: %v", err)
	}
	if !pushB3.Merged || pushB3.CloudRevision != 3 || pushB3.ConflictCount != 1 {
		t.Fatalf("expected merged v3 with 1 conflict copy, got %+v", pushB3)
	}
	if !strings.Contains(pushB3.ConflictNodes[0].ConflictTitle, "冲突副本") || !strings.Contains(pushB3.ConflictNodes[0].ConflictTitle, "Win-Desk") {
		t.Fatalf("unexpected conflict node title: %+v", pushB3.ConflictNodes[0])
	}
	// Verify local before_merge snapshot was saved on Device B.
	var snapCount int64
	dbB.Model(&model.CanvasSnapshot{}).Where("canvas_id = ? AND reason = ?", "canvas-e2e", "before_merge").Count(&snapCount)
	if snapCount != 1 {
		t.Fatalf("expected 1 before_merge snapshot on Device B, got %d", snapCount)
	}

	// 4. Device A pulls v3 -> fast-forwards cleanly, gets Mac + Win + conflict copy!
	pullA3, err := devA.PullCanvas(ctx, userID, "canvas-e2e", PullOptions{})
	if err != nil {
		t.Fatalf("pullA3: %v", err)
	}
	if pullA3.CloudRevision != 3 || pullA3.Merged {
		t.Fatalf("expected clean fast-forward pull on A, got %+v", pullA3)
	}
	var projA model.CanvasProject
	_ = dbA.First(&projA, "id = ?", "canvas-e2e").Error
	var parsedA struct {
		Nodes []map[string]any `json:"nodes"`
	}
	_ = json.Unmarshal([]byte(projA.PayloadJSON), &parsedA)
	if len(parsedA.Nodes) != 5 { // n-img, n-text (Mac), n-text__conflict_... (Win), n-mac, n-win
		t.Fatalf("expected 5 nodes after 3-way merge, got %d", len(parsedA.Nodes))
	}

	// 5. Revisions & Restore v1 on Device A.
	revs, err := devA.ListRevisions(ctx, "canvas-e2e", 20)
	if err != nil || len(revs) != 3 || revs[0].CloudRevision != 3 || revs[2].CloudRevision != 1 {
		t.Fatalf("unexpected revisions: %+v err=%v", revs, err)
	}
	restoreRes, err := devA.RestoreRevision(ctx, userID, "canvas-e2e", 1)
	if err != nil {
		t.Fatalf("restore v1: %v", err)
	}
	if restoreRes.RestoredCloudRev != 1 {
		t.Fatalf("unexpected restore result: %+v", restoreRes)
	}
	var restoreSnaps int64
	dbA.Model(&model.CanvasSnapshot{}).Where("canvas_id = ? AND reason = ?", "canvas-e2e", "before_restore").Count(&restoreSnaps)
	if restoreSnaps != 1 {
		t.Fatalf("expected 1 before_restore snapshot, got %d", restoreSnaps)
	}
	_ = dbA.First(&projA, "id = ?", "canvas-e2e").Error
	_ = json.Unmarshal([]byte(projA.PayloadJSON), &parsedA)
	if len(parsedA.Nodes) != 2 {
		t.Fatalf("expected restored v1 to have 2 nodes, got %d", len(parsedA.Nodes))
	}

	// 6. Corrupted blob download MUST be rejected before writing to FileStore!
	devC, dbC, fsC, _ := setupTestDevice(t, srv.server.URL, "sk-sync-test", "Linux-CI")
	srv.mu.Lock()
	srv.corruptBlob[imgSHA] = true
	srv.mu.Unlock()
	if _, err := devC.PullCanvas(ctx, userID, "canvas-e2e", PullOptions{}); err == nil {
		t.Fatal("expected corrupted blob download to fail SHA-256 verification")
	}
	var countC int64
	dbC.Model(&model.Resource{}).Count(&countC)
	if countC != 0 {
		t.Fatalf("corrupted download must not upsert Resource rows, got %d", countC)
	}
	safeKey, _ := SafeSyncObjectKey(imgSHA, "image/png", "shot1.png")
	if fsC.Exists(safeKey) == nil {
		t.Fatal("corrupted blob must not be written into FileStore")
	}

	// 7. DeleteCloudCanvas removes cloud copy but leaves local canvas intact.
	if err := devA.DeleteCloudCanvas(ctx, userID, "canvas-e2e"); err != nil {
		t.Fatalf("DeleteCloudCanvas: %v", err)
	}
	if err := dbA.First(&projA, "id = ?", "canvas-e2e").Error; err != nil {
		t.Fatalf("local canvas should remain after cloud delete: %v", err)
	}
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
		t.Fatalf("expected *ConflictError with ServerRevision=1, got %v", err)
	}
}
