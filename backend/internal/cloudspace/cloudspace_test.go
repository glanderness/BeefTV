package cloudspace

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/gorm"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/taskdelivery"
)

type mockCloudSyncServer struct {
	t      *testing.T
	srv    *httptest.Server
	cosSrv *httptest.Server

	mu                      sync.Mutex
	blobs                   map[string]map[string][]byte // space -> sha -> bytes
	pendingBlobs            map[string]map[string]bool
	canvases                map[string]map[string]*mockCloudCanvas // space -> canvasID -> doc
	preferences             map[string]*mockPrefs                  // user -> prefs
	sessions                map[string]map[string][]cloudsync.RemoteCanvasSessionItem
	previewUnsupported      bool
	posterUnsupported       bool
	lastPresignDownloadMode string
	lastPrefTeamHeaders     []string
	listCanvasSessionsCalls atomic.Int32
	failGetCanvasIDs        map[string]bool
	failPutCanvasIDs        map[string]bool
}

type mockCloudCanvas struct {
	Detail    cloudsync.CloudCanvasDetail
	Revisions map[int64]cloudsync.SyncRevisionDetail
}

type mockPrefs struct {
	Revision int64
	Hash     string
	Raw      json.RawMessage
}

func newMockCloudSyncServer(t *testing.T) *mockCloudSyncServer {
	t.Helper()
	m := &mockCloudSyncServer{
		t:            t,
		blobs:        map[string]map[string][]byte{},
		pendingBlobs: map[string]map[string]bool{},
		canvases:     map[string]map[string]*mockCloudCanvas{},
		preferences:      map[string]*mockPrefs{},
		sessions:         map[string]map[string][]cloudsync.RemoteCanvasSessionItem{},
		failGetCanvasIDs: map[string]bool{},
		failPutCanvasIDs: map[string]bool{},
	}

	m.cosSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		space := strings.TrimSpace(r.URL.Query().Get("space"))
		sha := strings.TrimPrefix(r.URL.Path, "/cos/")
		switch r.Method {
		case http.MethodPut:
			body, err := io.ReadAll(r.Body)
			if err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			m.mu.Lock()
			if m.blobs[space] == nil {
				m.blobs[space] = map[string][]byte{}
			}
			m.blobs[space][sha] = body
			m.mu.Unlock()
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			m.mu.Lock()
			data, ok := m.blobs[space][sha]
			m.mu.Unlock()
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Type", "application/octet-stream")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(data)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))

	m.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
		team := strings.TrimSpace(r.Header.Get("X-BeefTV-Team-Id"))
		space := token
		if team != "" {
			space = token + "#team:" + team
		}
		writeData := func(status int, data any) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": status >= 200 && status < 300,
				"data":    data,
			})
		}

		path := r.URL.Path
		switch {
		case path == "/v1/beeftv/sync/status":
			writeData(http.StatusOK, cloudsync.SyncStatus{
				Connected: true,
				Enabled:   true,
				SpaceType: func() string {
					if team != "" {
						return "team"
					}
					return "personal"
				}(),
				TeamID:     team,
				QuotaBytes: 10 << 30,
			})

		case path == "/v1/beeftv/sync/blobs/presign-upload" && r.Method == http.MethodPost:
			var req cloudsync.PresignUploadRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			m.mu.Lock()
			if m.pendingBlobs[space] == nil {
				m.pendingBlobs[space] = map[string]bool{}
			}
			items := make([]cloudsync.PresignUploadResultItem, 0, len(req.Items))
			for _, it := range req.Items {
				_, exists := m.blobs[space][it.SHA256]
				if !exists {
					m.pendingBlobs[space][it.SHA256] = true
				}
				items = append(items, cloudsync.PresignUploadResultItem{
					SHA256:           it.SHA256,
					Exists:           exists,
					ObjectKey:        "sync/" + it.SHA256,
					SizeBytes:        it.SizeBytes,
					MimeType:         it.MimeType,
					UploadURL:        m.cosSrv.URL + "/cos/" + it.SHA256 + "?space=" + url.QueryEscape(space),
					Method:           http.MethodPut,
					ExpiresInSeconds: 300,
				})
			}
			m.mu.Unlock()
			writeData(http.StatusOK, cloudsync.PresignUploadResponse{Items: items})

		case path == "/v1/beeftv/sync/blobs/confirm" && r.Method == http.MethodPost:
			var req cloudsync.ConfirmBlobsRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			m.mu.Lock()
			confirmed, missing := []string{}, []string{}
			for _, sha := range req.SHA256s {
				if _, ok := m.blobs[space][sha]; ok {
					delete(m.pendingBlobs[space], sha)
					confirmed = append(confirmed, sha)
				} else {
					missing = append(missing, sha)
				}
			}
			m.mu.Unlock()
			writeData(http.StatusOK, cloudsync.ConfirmBlobsResponse{Confirmed: confirmed, Missing: missing})

		case path == "/v1/beeftv/sync/blobs/import" && r.Method == http.MethodPost:
			var req cloudsync.ImportBlobRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			srcSpace := space
			sha := ""
			if u, uErr := url.Parse(strings.TrimSpace(req.SourceURL)); uErr == nil {
				if qSpace := strings.TrimSpace(u.Query().Get("space")); qSpace != "" {
					srcSpace = qSpace
				}
				sha = strings.TrimPrefix(u.Path, "/cos/")
			}
			m.mu.Lock()
			data, ok := m.blobs[srcSpace][sha]
			if ok {
				if m.blobs[space] == nil {
					m.blobs[space] = map[string][]byte{}
				}
				copied := make([]byte, len(data))
				copy(copied, data)
				m.blobs[space][sha] = copied
			}
			m.mu.Unlock()
			if !ok {
				writeData(http.StatusNotFound, map[string]any{"code": "source_not_found", "message": "source blob not found"})
				return
			}
			writeData(http.StatusOK, cloudsync.ImportBlobResponse{
				SHA256:    sha,
				ObjectKey: "sync/" + sha,
				SizeBytes: int64(len(data)),
				MimeType:  "image/png",
			})

		case path == "/v1/beeftv/sync/blobs/presign-download" && r.Method == http.MethodPost:
			var req cloudsync.PresignDownloadRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			m.mu.Lock()
			m.lastPresignDownloadMode = req.Mode
			unsupported := (m.previewUnsupported && req.Mode == "preview") || (m.posterUnsupported && req.Mode == "poster")
			unsupportedCode := "preview_not_supported"
			if m.posterUnsupported && req.Mode == "poster" {
				unsupportedCode = "poster_not_supported"
			}
			urls := map[string]string{}
			items := []cloudsync.PresignDownloadItem{}
			missing := []string{}
			for _, sha := range req.SHA256s {
				if _, ok := m.blobs[space][sha]; !ok {
					missing = append(missing, sha)
					continue
				}
				u := m.cosSrv.URL + "/cos/" + sha + "?space=" + url.QueryEscape(space) + "&mode=" + req.Mode
				urls[sha] = u
				items = append(items, cloudsync.PresignDownloadItem{SHA256: sha, DownloadURL: u})
			}
			m.mu.Unlock()
			if unsupported {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"success": false,
					"code":    unsupportedCode,
					"message": unsupportedCode,
				})
				return
			}
			writeData(http.StatusOK, cloudsync.PresignDownloadResponse{
				URLs:             urls,
				Items:            items,
				Missing:          missing,
				ExpiresInSeconds: 300,
			})

		case path == "/v1/beeftv/sync/canvases" && r.Method == http.MethodGet:
			m.mu.Lock()
			items := []cloudsync.CloudCanvasSummary{}
			for _, c := range m.canvases[space] {
				if c.Detail.Deleted {
					continue
				}
				items = append(items, cloudsync.CloudCanvasSummary{
					CanvasID:      c.Detail.CanvasID,
					Title:         c.Detail.Title,
					FolderID:      c.Detail.FolderID,
					FolderName:    c.Detail.FolderName,
					CloudRevision: c.Detail.CloudRevision,
					ContentHash:   c.Detail.ContentHash,
					ResourceCount: len(c.Detail.Resources),
					UpdatedAt:     c.Detail.UpdatedAt,
					CreatedAt:     c.Detail.CreatedAt,
				})
			}
			m.mu.Unlock()
			writeData(http.StatusOK, map[string]any{"items": items, "has_more": false, "next_cursor": ""})

		case strings.HasPrefix(path, "/v1/beeftv/sync/canvases/"):
			rest := strings.TrimPrefix(path, "/v1/beeftv/sync/canvases/")
			parts := strings.Split(rest, "/")
			canvasID := parts[0]
			switch {
			case len(parts) == 1 && r.Method == http.MethodGet:
				includeDeleted := r.URL.Query().Get("include_deleted") == "true"
				m.mu.Lock()
				failGet := m.failGetCanvasIDs[canvasID]
				rec := m.canvases[space][canvasID]
				m.mu.Unlock()
				if failGet {
					writeData(http.StatusServiceUnavailable, map[string]any{"message": "injected get failure"})
					return
				}
				if rec == nil || (rec.Detail.Deleted && !includeDeleted) {
					writeData(http.StatusNotFound, map[string]any{"message": "not found"})
					return
				}
				writeData(http.StatusOK, rec.Detail)

			case len(parts) == 1 && r.Method == http.MethodPut:
				var req cloudsync.PutCanvasRequest
				_ = json.NewDecoder(r.Body).Decode(&req)
				m.mu.Lock()
				if m.failPutCanvasIDs[canvasID] {
					m.mu.Unlock()
					writeData(http.StatusServiceUnavailable, map[string]any{"message": "injected put failure"})
					return
				}
				if m.canvases[space] == nil {
					m.canvases[space] = map[string]*mockCloudCanvas{}
				}
				rec := m.canvases[space][canvasID]
				var curRev int64
				if rec != nil {
					curRev = rec.Detail.CloudRevision
				}
				expectedBase := curRev
				if rec != nil && rec.Detail.Deleted {
					expectedBase = 0
				}
				if req.BaseRevision != expectedBase {
					m.mu.Unlock()
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusConflict)
					_ = json.NewEncoder(w).Encode(map[string]any{
						"success": false,
						"code":    "sync_revision_conflict",
						"message": "conflict",
						"data": cloudsync.ConflictInfo{
							CanvasID:       canvasID,
							ServerRevision: curRev,
						},
					})
					return
				}
				nextRev := curRev + 1
				now := cloudsync.FlexTime{Time: time.Now().UTC()}
				createdAt := now
				if rec != nil && !rec.Detail.CreatedAt.IsZero() {
					createdAt = rec.Detail.CreatedAt
				}
				folderID, folderName := "", ""
				if req.FolderID != nil {
					folderID = *req.FolderID
				}
				if req.FolderName != nil {
					folderName = *req.FolderName
				}
				detail := cloudsync.CloudCanvasDetail{
					CanvasID:      canvasID,
					Title:         req.Title,
					FolderID:      folderID,
					FolderName:    folderName,
					CloudRevision: nextRev,
					ContentHash:   "hash-v" + strconv.FormatInt(nextRev, 10),
					PayloadJSON:   req.PayloadJSON,
					Drawings:      append([]cloudsync.SyncDrawingRef(nil), req.Drawings...),
					Resources:     append([]cloudsync.SyncResourceRef(nil), req.Resources...),
					UpdatedAt:     now,
					CreatedAt:     createdAt,
				}
				if rec == nil {
					rec = &mockCloudCanvas{Revisions: map[int64]cloudsync.SyncRevisionDetail{}}
					m.canvases[space][canvasID] = rec
				}
				rec.Detail = detail
				rec.Revisions[nextRev] = cloudsync.SyncRevisionDetail{
					CloudRevision: nextRev,
					Title:         req.Title,
					FolderID:      folderID,
					FolderName:    folderName,
					PayloadJSON:   req.PayloadJSON,
					Drawings:      detail.Drawings,
					Resources:     detail.Resources,
					ContentHash:   detail.ContentHash,
					Summary:       req.Summary,
					CreatedAt:     now,
				}
				m.mu.Unlock()
				writeData(http.StatusOK, cloudsync.PutCanvasResponse{
					CanvasID:      canvasID,
					CloudRevision: nextRev,
					ContentHash:   detail.ContentHash,
					UpdatedAt:     now,
				})

			case len(parts) == 1 && r.Method == http.MethodDelete:
				m.mu.Lock()
				rec := m.canvases[space][canvasID]
				if rec == nil {
					m.mu.Unlock()
					writeData(http.StatusNotFound, map[string]any{"message": "not found"})
					return
				}
				rec.Detail.Deleted = true
				m.mu.Unlock()
				writeData(http.StatusOK, map[string]any{"deleted": true})

			case len(parts) == 2 && parts[1] == "revisions" && r.Method == http.MethodGet:
				m.mu.Lock()
				rec := m.canvases[space][canvasID]
				items := []cloudsync.SyncRevisionSummary{}
				if rec != nil {
					for _, rv := range rec.Revisions {
						items = append(items, cloudsync.SyncRevisionSummary{
							CloudRevision: rv.CloudRevision,
							Title:         rv.Title,
							Summary:       rv.Summary,
							ContentHash:   rv.ContentHash,
							ResourceCount: len(rv.Resources),
							CreatedAt:     rv.CreatedAt,
						})
					}
				}
				m.mu.Unlock()
				writeData(http.StatusOK, map[string]any{"canvas_id": canvasID, "items": items})

			case len(parts) == 3 && parts[1] == "revisions" && r.Method == http.MethodGet:
				rev, _ := strconv.ParseInt(parts[2], 10, 64)
				m.mu.Lock()
				rec := m.canvases[space][canvasID]
				var revDetail cloudsync.SyncRevisionDetail
				var found bool
				if rec != nil {
					revDetail, found = rec.Revisions[rev]
				}
				m.mu.Unlock()
				if !found {
					writeData(http.StatusNotFound, map[string]any{"message": "revision not found"})
					return
				}
				writeData(http.StatusOK, revDetail)

			case len(parts) == 2 && parts[1] == "sessions" && r.Method == http.MethodGet:
				m.listCanvasSessionsCalls.Add(1)
				m.mu.Lock()
				items := append([]cloudsync.RemoteCanvasSessionItem(nil), m.sessions[space][canvasID]...)
				m.mu.Unlock()
				writeData(http.StatusOK, cloudsync.RemoteCanvasSessionListResponse{CanvasID: canvasID, Items: items})

			case len(parts) == 3 && parts[1] == "sessions" && r.Method == http.MethodPut:
				sessID := parts[2]
				var req cloudsync.PutCanvasSessionRequest
				_ = json.NewDecoder(r.Body).Decode(&req)
				m.mu.Lock()
				if m.sessions[space] == nil {
					m.sessions[space] = map[string][]cloudsync.RemoteCanvasSessionItem{}
				}
				item := cloudsync.RemoteCanvasSessionItem{
					SessionID:   sessID,
					IsCurrent:   req.IsCurrent,
					Title:       req.Title,
					TurnCount:   req.TurnCount,
					Revision:    req.BaseRevision + 1,
					ContentHash: "sess-" + strconv.Itoa(req.TurnCount),
					Payload:     req.Payload,
					UpdatedAt:   cloudsync.FlexTime{Time: time.Now().UTC()},
				}
				list := m.sessions[space][canvasID]
				replaced := false
				for i := range list {
					if list[i].SessionID == sessID {
						list[i] = item
						replaced = true
						break
					}
				}
				if !replaced {
					list = append(list, item)
				}
				m.sessions[space][canvasID] = list
				m.mu.Unlock()
				writeData(http.StatusOK, item)

			default:
				w.WriteHeader(http.StatusNotFound)
			}

		case path == "/v1/beeftv/sync/preferences":
			m.mu.Lock()
			m.lastPrefTeamHeaders = append(m.lastPrefTeamHeaders, team)
			pref := m.preferences[token]
			if r.Method == http.MethodGet {
				m.mu.Unlock()
				if pref == nil {
					writeData(http.StatusOK, cloudsync.RemotePreferencesResponse{Exists: false})
					return
				}
				writeData(http.StatusOK, cloudsync.RemotePreferencesResponse{
					Exists:      true,
					Revision:    pref.Revision,
					ContentHash: pref.Hash,
					Preferences: pref.Raw,
				})
				return
			}
			var req cloudsync.PutPreferencesRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			var curRev int64
			if pref != nil {
				curRev = pref.Revision
			}
			if pref != nil && !req.Force && req.BaseRevision != curRev {
				m.mu.Unlock()
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusConflict)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"success": false,
					"code":    "sync_revision_conflict",
					"message": "conflict",
					"data": cloudsync.ConflictInfo{
						ServerRevision: curRev,
					},
				})
				return
			}
			nextRev := curRev + 1
			m.preferences[token] = &mockPrefs{
				Revision: nextRev,
				Hash:     "pref-v" + strconv.FormatInt(nextRev, 10),
				Raw:      req.Preferences,
			}
			m.mu.Unlock()
			writeData(http.StatusOK, cloudsync.RemotePreferencesResponse{
				Exists:      true,
				Revision:    nextRev,
				ContentHash: "pref-v" + strconv.FormatInt(nextRev, 10),
				Preferences: req.Preferences,
			})

		case path == "/v1/beeftv/sync/trash/purge" && r.Method == http.MethodPost:
			m.mu.Lock()
			purged := 0
			for id, rec := range m.canvases[space] {
				if rec != nil && rec.Detail.Deleted {
					delete(m.canvases[space], id)
					purged++
				}
			}
			m.mu.Unlock()
			writeData(http.StatusOK, cloudsync.TrashPurgeResult{
				PurgedCanvases: purged,
				FreedBlobs:     purged,
				FreedBytes:     int64(purged) * 512,
				UsedBytes:      0,
				QuotaBytes:     10240,
			})

		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(func() {
		m.srv.Close()
		m.cosSrv.Close()
	})
	return m
}

type fakeSessionBridge struct {
	mu       sync.Mutex
	imported map[string][]cloudsync.PortableSessionExport
	exported []cloudsync.PortableSessionExport
}

func (f *fakeSessionBridge) ExportCanvasSessions(_ context.Context, _ string, _ int) ([]cloudsync.PortableSessionExport, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]cloudsync.PortableSessionExport(nil), f.exported...), nil
}

func (f *fakeSessionBridge) ImportCanvasSessions(_ context.Context, canvasID string, sessions []cloudsync.PortableSessionExport) (cloudsync.PortableSessionImportResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.imported == nil {
		f.imported = map[string][]cloudsync.PortableSessionExport{}
	}
	f.imported[canvasID] = append([]cloudsync.PortableSessionExport(nil), sessions...)
	return cloudsync.PortableSessionImportResult{Imported: len(sessions)}, nil
}

func testTinyPNGBytes(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: 255, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func openCloudSpaceTestEnv(t *testing.T, mock *mockCloudSyncServer) (*gorm.DB, *repository.Repository, *Service, *localasset.Service, *canvas.Service, string) {
	t.Helper()
	dir := t.TempDir()
	db, err := database.Open(database.Config{
		Driver: "sqlite",
		DSN:    filepath.Join(dir, "cloudspace.db"),
	})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, sqlErr := db.DB(); sqlErr == nil {
			_ = sqlDB.Close()
		}
	})
	if err := database.MigrateWebSchema(db); err != nil {
		t.Fatalf("migrate web schema: %v", err)
	}
	repo := repository.New(db)
	btSvc, err := beeftv.NewWebService(beeftv.WebOptions{Origin: mock.srv.URL})
	if err != nil {
		t.Fatalf("beeftv.NewWebService: %v", err)
	}
	btSvc.SetWebCredentialResolver(func(_ context.Context, userID, teamID string) (beeftv.Credential, error) {
		tok := "tok-" + userID
		if strings.HasPrefix(teamID, "shared:") {
			tok = "shared-team-owner"
		}
		return beeftv.Credential{
			APIKey:       tok,
			BaseURL:      mock.srv.URL,
			AccountID:    userID,
			AccountEmail: userID + "@beeftv.cn",
			ActiveTeamID: teamID,
		}, nil
	})
	t.Cleanup(btSvc.Close)

	httpCli := mock.srv.Client()
	cs := New(Options{
		DB:                  db,
		BeefTV:              btSvc,
		Client:              cloudsync.NewClientWithOptions(httpCli, mock.cosSrv.Client(), true),
		BlobHTTPClient:      mock.cosSrv.Client(),
		AllowUnsafeTestURLs: true,
	})
	t.Cleanup(func() { _ = cs.Close(context.Background()) })

	assetSvc := localasset.NewService(localasset.Dependencies{
		Repository: localasset.NewRepository(repo),
		Blobs:      localasset.NewFileStore(dir),
		DataDir:    dir,
	})
	assetSvc.SetCloudResourceStore(cs)

	canvasSvc := canvas.New(repo, canvas.NewHost(canvas.HostConfig{
		Repo: repo,
		DeleteUserAssetWithResource: func(ctx context.Context, u, aid string, status ...string) error {
			return assetSvc.WithContext(ctx).DeleteUserAssetWithResources(u, aid, status...)
		},
	}))
	canvasSvc.SetCloudBackend(cs)
	return db, repo, cs, assetSvc, canvasSvc, dir
}

func assertZeroFilesInResourcesDir(t *testing.T, dataDir string) {
	t.Helper()
	resDir := filepath.Join(dataDir, "resources")
	if _, err := os.Stat(resDir); os.IsNotExist(err) {
		return
	}
	var found []string
	_ = filepath.Walk(resDir, func(p string, info os.FileInfo, err error) error {
		if err == nil && info != nil && !info.IsDir() {
			found = append(found, p)
		}
		return nil
	})
	if len(found) > 0 {
		t.Fatalf("expected ZERO files in %s, found: %v", resDir, found)
	}
}

func TestCloudSpaceCanvasHistoryFoldersDrawingsArchiveAndConflicts(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	db, _, cs, _, canvasSvc, dataDir := openCloudSpaceTestEnv(t, mock)

	// 1. Upload PNG directly via presign + confirm (browser flow).
	pngBytes := testTinyPNGBytes(t)
	sum := sha256.Sum256(pngBytes)
	shaHex := hex.EncodeToString(sum[:])

	ctx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "")
	presigned, err := cs.PresignBrowserUpload(ctx, "u1", BrowserPresignRequest{
		SHA256:    shaHex,
		SizeBytes: int64(len(pngBytes)),
		MimeType:  "image/png",
		Kind:      "image",
		Width:     2,
		Height:    2,
	})
	if err != nil || presigned.Exists || presigned.Resource.Status != model.ResourceStatusPending {
		t.Fatalf("PresignBrowserUpload = (%+v, %v)", presigned, err)
	}
	putReq, _ := http.NewRequest(http.MethodPut, presigned.UploadURL, bytes.NewReader(pngBytes))
	putResp, err := mock.cosSrv.Client().Do(putReq)
	if err != nil || putResp.StatusCode != http.StatusOK {
		t.Fatalf("mock COS PUT = (%v, %v)", putResp, err)
	}
	_ = putResp.Body.Close()

	confirmed, err := cs.ConfirmBrowserUpload(ctx, "u1", presigned.Resource.ID)
	if err != nil || confirmed.Status != model.ResourceStatusReady {
		t.Fatalf("ConfirmBrowserUpload = (%+v, %v)", confirmed, err)
	}

	// Missing blob confirm must fail 409.
	missingPresign, err := cs.PresignBrowserUpload(ctx, "u1", BrowserPresignRequest{
		SHA256:    strings.Repeat("a", 64),
		SizeBytes: 128,
		MimeType:  "image/png",
	})
	if err != nil {
		t.Fatalf("PresignBrowserUpload missing = %v", err)
	}
	if _, err := cs.ConfirmBrowserUpload(ctx, "u1", missingPresign.Resource.ID); err == nil {
		t.Fatal("expected missing blob confirm to fail")
	}

	// 2. Folder creation with ready cover resource.
	scopedCanvas := canvasSvc.WithContext(ctx)
	folderRaw, _ := json.Marshal(map[string]any{"id": "f1", "name": "分镜目录", "coverResourceId": confirmed.ID})
	folder, err := scopedCanvas.UpsertUserCanvasFolder("u1", "f1", folderRaw)
	if err != nil || folder.Name != "分镜目录" {
		t.Fatalf("UpsertUserCanvasFolder = (%+v, %v)", folder, err)
	}

	// 3. Create canvas v1 with referenced resource + folder.
	docV1, _ := json.Marshal(map[string]any{
		"id":       "c1",
		"title":    "第一集",
		"folderId": "f1",
		"revision": 0,
		"nodes": []any{
			map[string]any{"id": "n1", "type": "image", "metadata": map[string]any{"storageKey": "resource:" + confirmed.ID, "content": "/api/resources/" + confirmed.ID + "/file"}},
		},
		"connections": []any{},
	})
	sum1, err := scopedCanvas.UpsertUserCanvasProject("u1", docV1)
	if err != nil || sum1.Revision != 1 || sum1.FolderID != "f1" {
		t.Fatalf("UpsertUserCanvasProject v1 = (%+v, %v)", sum1, err)
	}

	// 4. Upsert drawing d1 (rev 0 -> 1) and verify later canvas save preserves drawings.
	drawRaw, _ := json.Marshal(map[string]any{
		"drawingId":         "d1",
		"engine":            "excalidraw",
		"revision":          0,
		"snapshot":          map[string]any{"elements": []any{map[string]any{"id": "el1"}}},
		"shapeCount":        1,
		"previewResourceId": confirmed.ID,
	})
	drawing, err := scopedCanvas.UpsertUserCanvasDrawing("u1", "c1", "d1", drawRaw)
	if err != nil || drawing.Revision != 1 {
		t.Fatalf("UpsertUserCanvasDrawing = (%+v, %v)", drawing, err)
	}
	// UpsertCanvasDrawing bumped cloud rev to 2; update canvas v2 -> v3 and confirm d1 survives!
	docV2, _ := json.Marshal(map[string]any{
		"id":          "c1",
		"title":       "第一集改版",
		"folderId":    "f1",
		"revision":    2,
		"nodes":       []any{},
		"connections": []any{},
	})
	sum3, err := scopedCanvas.UpsertUserCanvasProject("u1", docV2)
	if err != nil || sum3.Revision != 3 {
		t.Fatalf("UpsertUserCanvasProject v3 = (%+v, %v)", sum3, err)
	}
	drawings, err := scopedCanvas.UserCanvasDrawings("u1", "c1")
	if err != nil || len(drawings) != 1 || drawings[0].DrawingID != "d1" {
		t.Fatalf("expected drawing d1 preserved across canvas save, got (%+v, %v)", drawings, err)
	}

	// Stale revision conflict must map to ReasonStaleRevision (409).
	if _, err := scopedCanvas.UpsertUserCanvasProject("u1", docV2); err == nil {
		t.Fatal("expected stale revision conflict")
	} else if appErr, ok := err.(*kernel.AppError); !ok || appErr.Status != http.StatusConflict || appErr.Reason != kernel.ReasonStaleRevision {
		t.Fatalf("expected ReasonStaleRevision 409, got %+v", err)
	}

	// Unready/missing resource must map to ReasonCanvasAssetChanged (409).
	badRefDoc, _ := json.Marshal(map[string]any{
		"id":          "c1",
		"title":       "Bad Ref",
		"revision":    3,
		"nodes":       []any{map[string]any{"id": "n1", "type": "image", "metadata": map[string]any{"storageKey": "resource:missing-res-99"}}},
		"connections": []any{},
	})
	if _, err := scopedCanvas.UpsertUserCanvasProject("u1", badRefDoc); err == nil {
		t.Fatal("expected canvas_asset_changed error")
	} else if appErr, ok := err.(*kernel.AppError); !ok || appErr.Status != http.StatusConflict || appErr.Reason != kernel.ReasonCanvasAssetChanged {
		t.Fatalf("expected ReasonCanvasAssetChanged 409, got %+v", err)
	}

	// 5. History & restore must send restore_from_revision and preserve folderId!
	hist, err := scopedCanvas.CanvasHistory("u1", "c1")
	if err != nil || hist.CurrentRevision != 3 || len(hist.Snapshots) < 2 {
		t.Fatalf("CanvasHistory = (%+v, %v)", hist, err)
	}
	snap, err := scopedCanvas.CanvasHistorySnapshot("u1", "c1", "rev-1")
	if err != nil || !strings.Contains(snap.PayloadJSON, "n1") {
		t.Fatalf("CanvasHistorySnapshot rev-1 = (%+v, %v)", snap, err)
	}
	baseRev := int64(3)
	restored, err := scopedCanvas.RestoreCanvasHistory("u1", "c1", "rev-1", &baseRev)
	if err != nil || restored.Revision != 4 || restored.FolderID != "f1" {
		t.Fatalf("RestoreCanvasHistory = (%+v, %v)", restored, err)
	}

	// 6. Archive filter + ListCanvasesPage + zero canvas_projects rows in SQLite/PG.
	archSum, _, err := scopedCanvas.SetUserCanvasProjectArchived("u1", "c1", true)
	if err != nil || archSum.ArchivedAt == nil {
		t.Fatalf("SetUserCanvasProjectArchived = (%+v, %v)", archSum, err)
	}
	activePage, err := scopedCanvas.UserCanvasProjectsPageFiltered("u1", 1, 20, "", "", "updated_desc", "active")
	if err != nil || activePage.Total != 0 {
		t.Fatalf("expected 0 active canvases, got (%+v, %v)", activePage, err)
	}
	archPage, err := scopedCanvas.UserCanvasProjectsPageFiltered("u1", 1, 20, "", "", "updated_desc", "archived")
	if err != nil || archPage.Total != 1 {
		t.Fatalf("expected 1 archived canvas, got (%+v, %v)", archPage, err)
	}

	var count int64
	_ = db.Model(&model.CanvasProject{}).Count(&count).Error
	if count != 0 {
		t.Fatalf("expected 0 local canvas_projects rows, got %d", count)
	}
	assertZeroFilesInResourcesDir(t, dataDir)
}

func TestCloudSpaceStudioSharingVsPersonalIsolationAndDelivery(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	db, repo, cs, assetSvc, canvasSvc, dataDir := openCloudSpaceTestEnv(t, mock)

	// Studio team "shared:t1": u1 uploads and saves canvas; u2 in same team opens canvas & resource!
	u1TeamCtx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "shared:t1")
	u2TeamCtx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u2", "shared:t1")
	u2PersonalCtx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u2", "")

	pngBytes := testTinyPNGBytes(t)
	upKey := "u1:team-img:0"
	res1, created, err := cs.StoreStream(u1TeamCtx, "u1", "image", "a.png", "image/png", int64(len(pngBytes)), 2, 2, 0, bytes.NewReader(pngBytes), &upKey)
	if err != nil || !created {
		t.Fatalf("StoreStream = (%+v, %v, %v)", res1, created, err)
	}
	// Duplicate uploadKey returns existing without error.
	resDup, createdDup, err := cs.StoreStream(u1TeamCtx, "u1", "image", "a.png", "image/png", int64(len(pngBytes)), 2, 2, 0, bytes.NewReader(pngBytes), &upKey)
	if err != nil || createdDup || resDup.ID != res1.ID {
		t.Fatalf("StoreStream dedupe = (%+v, %v, %v)", resDup, createdDup, err)
	}

	doc, _ := json.Marshal(map[string]any{
		"id":          "team-c1",
		"title":       "团队画布",
		"revision":    0,
		"nodes":       []any{map[string]any{"id": "n1", "type": "image", "metadata": map[string]any{"storageKey": "resource:" + res1.ID}}},
		"connections": []any{},
	})
	if _, err := canvasSvc.WithContext(u1TeamCtx).UpsertUserCanvasProject("u1", doc); err != nil {
		t.Fatalf("u1 UpsertUserCanvasProject: %v", err)
	}

	// u2 in same team space reads canvas & resource.
	if _, err := canvasSvc.WithContext(u2TeamCtx).UserCanvasProject("u2", "team-c1"); err != nil {
		t.Fatalf("u2 team should access team canvas: %v", err)
	}
	if _, err := assetSvc.WithContext(u2TeamCtx).Resource("u2", res1.ID); err != nil {
		t.Fatalf("u2 team should access team resource: %v", err)
	}

	// u2 in personal space MUST NOT see team resource.
	if _, err := assetSvc.WithContext(u2PersonalCtx).Resource("u2", res1.ID); err == nil {
		t.Fatal("personal space must not access team resource")
	}

	// Preview redirect + preview_not_supported fallback + video poster ResourceFileMissing.
	mock.mu.Lock()
	mock.previewUnsupported = true
	mock.mu.Unlock()
	prev, err := assetSvc.WithContext(u2TeamCtx).OpenImagePreview(u2TeamCtx, "u2", res1.ID, 640, localasset.PreviewColorSRGB)
	if err != nil || !strings.Contains(prev.RedirectURL, "mode=inline") {
		t.Fatalf("expected preview_not_supported fallback to inline redirect, got (%+v, %v)", prev, err)
	}
	if _, err := assetSvc.WithContext(u2TeamCtx).OpenVideoPoster(u2TeamCtx, "u2", res1.ID); err == nil {
		t.Fatal("expected video poster to return ResourceFileMissing in cloud mode")
	}

	// Strict URL validator rejects http:// and private IPs when allowUnsafeTestURLs=false.
	strictClient := cloudsync.NewClientWithOptions(nil, nil, false)
	for _, bad := range []string{"http://cdn.myqcloud.com/a.png", "https://127.0.0.1/a.png", "https://10.0.0.1/a.png"} {
		if _, err := strictClient.ValidateDownloadRedirectURL(context.Background(), bad); err == nil {
			t.Fatalf("expected strict validator to reject %s", bad)
		}
	}

	// Generation task delivery: dataURL + HTTPS URL through Deliver + RepoStore(resources) with 0 files on disk!
	dataURI := "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngBytes)
	deliveryMedia := cs.NewDeliveryMedia(func() (int64, error) { return 32 << 20, nil })
	sum := sha256.Sum256(pngBytes)
	mock.mu.Lock()
	if mock.blobs["tok-u1"] == nil {
		mock.blobs["tok-u1"] = map[string][]byte{}
	}
	mock.blobs["tok-u1"][hex.EncodeToString(sum[:])] = pngBytes
	mock.mu.Unlock()

	teamTask := model.Task{
		ID:        "task-team-1",
		UserID:    "u1",
		ProjectID: "team-c1",
		Type:      "image",
		Status:    model.TaskStatusSucceeded,
		TeamID:    "shared:t1",
		InputJSON: `{"config":{"managedTeamId":"shared:t1"}}`,
	}
	if err := db.Create(&teamTask).Error; err != nil {
		t.Fatalf("create task: %v", err)
	}
	resData, err := deliveryMedia.PersistRemoteArtifact("u1", "image", dataURI, "task-team-1:0")
	if err != nil || resData.Status != model.ResourceStatusReady {
		t.Fatalf("PersistRemoteArtifact dataURI = (%+v, %v)", resData, err)
	}
	remoteImgURL := mock.cosSrv.URL + "/cos/" + shaHexString(pngBytes) + "?space=" + urlEncode("shared:t1")
	_ = remoteImgURL
	resHTTP, err := deliveryMedia.PersistRemoteArtifact("u1", "image", mock.cosSrv.URL+"/cos/"+hex.EncodeToString(sum[:])+"?space=tok-u1", "task-team-1:1")
	if err != nil || resHTTP.Status != model.ResourceStatusReady {
		t.Fatalf("PersistRemoteArtifact remote = (%+v, %v)", resHTTP, err)
	}
	store := taskdelivery.NewRepoStore(repo, localtaskInputPassthrough, assetSvc)
	if _, err := store.ResourceForUser("u1", resData.ID); !errors.Is(err, taskdelivery.ErrNotFound) {
		t.Fatalf("expected unscoped RepoStore.ResourceForUser to fail across spaces, got %v", err)
	}
	teamStore := taskdelivery.RepoStore{Repo: repo, PublicInput: localtaskInputPassthrough, Resources: assetSvc}.ForTask(teamTask)
	if _, err := teamStore.ResourceForUser("u1", resData.ID); err != nil {
		t.Fatalf("RepoStore.ForTask.ResourceForUser on web_cloud_resources failed: %v", err)
	}
	if _, err := teamStore.Resource(resData.ID); err != nil {
		t.Fatalf("RepoStore.ForTask.Resource on web_cloud_resources failed: %v", err)
	}
	_, streamBody, _, err := cs.OpenStream(u1TeamCtx, "u1", resData.ID, 1<<20)
	if err != nil {
		t.Fatalf("OpenStream = %v", err)
	}
	streamBytes, _ := io.ReadAll(streamBody)
	_ = streamBody.Close()
	if !bytes.Equal(streamBytes, pngBytes) {
		t.Fatalf("OpenStream bytes mismatch")
	}

	assertZeroFilesInResourcesDir(t, dataDir)
}

func shaHexString(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

func urlEncode(s string) string {
	return strings.ReplaceAll(s, ":", "%3A")
}

func localtaskInputPassthrough(s string) string { return s }

func TestCloudSpacePreferencesAndAssistantSessionSync(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	_, _, cs, _, _, _ := openCloudSpaceTestEnv(t, mock)
	bridge := &fakeSessionBridge{}
	cs.SetSessionBridge(bridge)

	// Even inside a Studio team context, Preferences MUST omit X-BeefTV-Team-Id.
	teamCtx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "shared:t99")
	prefs := defaultSafePreferencesPayload()
	prefs.Assistant.Instructions = "保持简洁"
	prefs.Assistant.Prompts = []cloudsync.SafeAssistantPrompt{{Name: "quick", Description: "d", Content: "body"}}
	saved, err := cs.PutPreferences(teamCtx, "u1", 0, false, prefs)
	if err != nil || saved.Revision != 1 {
		t.Fatalf("PutPreferences = (%+v, %v)", saved, err)
	}
	got, err := cs.GetPreferences(teamCtx, "u1")
	if err != nil || !got.Exists || got.Preferences.Assistant.Instructions != "保持简洁" {
		t.Fatalf("GetPreferences = (%+v, %v)", got, err)
	}
	mock.mu.Lock()
	for _, hdr := range mock.lastPrefTeamHeaders {
		if hdr != "" {
			mock.mu.Unlock()
			t.Fatalf("preferences request must omit X-BeefTV-Team-Id, saw %q", hdr)
		}
	}
	mock.mu.Unlock()

	// Session hydration: remote -> bridge (60s TTL dedupe).
	mock.mu.Lock()
	mock.sessions["tok-u1"] = map[string][]cloudsync.RemoteCanvasSessionItem{
		"c1": {{
			SessionID:   "durable:s1",
			IsCurrent:   true,
			Title:       "Remote Session",
			TurnCount:   5,
			Revision:    2,
			ContentHash: "remote-h5",
			Payload:     json.RawMessage(`{"messages":[1,2,3,4,5]}`),
		}},
	}
	mock.mu.Unlock()

	if err := cs.EnsureCanvasSessionsHydrated(context.Background(), "u1", "", "c1"); err != nil {
		t.Fatalf("EnsureCanvasSessionsHydrated #1: %v", err)
	}
	if err := cs.EnsureCanvasSessionsHydrated(context.Background(), "u1", "", "c1"); err != nil {
		t.Fatalf("EnsureCanvasSessionsHydrated #2: %v", err)
	}
	if calls := mock.listCanvasSessionsCalls.Load(); calls != 1 {
		t.Fatalf("expected 60s TTL dedupe to make 1 remote session list call, got %d", calls)
	}
	bridge.mu.Lock()
	importedCount := len(bridge.imported["c1"])
	bridge.mu.Unlock()
	if importedCount != 1 {
		t.Fatalf("expected 1 imported session on bridge, got %d", importedCount)
	}

	// Background push: stale local TurnCount (< remote 5) MUST NOT overwrite remote, whereas newer TurnCount (6) pushes cleanly!
	bridge.mu.Lock()
	bridge.exported = []cloudsync.PortableSessionExport{
		{SessionID: "durable:s1", IsCurrent: true, Title: "Stale", TurnCount: 3, ContentHash: "h3", Payload: json.RawMessage(`{"messages":[1,2,3]}`)},
		{SessionID: "durable:s2", IsCurrent: false, Title: "New", TurnCount: 6, ContentHash: "h6", Payload: json.RawMessage(`{"messages":[1,2,3,4,5,6]}`)},
	}
	bridge.mu.Unlock()

	cs.ScheduleCanvasSessionsPush(context.Background(), "u1", "", "c1")
	if err := cs.Close(context.Background()); err != nil {
		t.Fatalf("Close drain: %v", err)
	}
	mock.mu.Lock()
	pushed := mock.sessions["tok-u1"]["c1"]
	mock.mu.Unlock()
	if len(pushed) != 2 {
		t.Fatalf("expected s1 kept + s2 pushed, got %+v", pushed)
	}
	for _, it := range pushed {
		if it.SessionID == "durable:s1" && it.TurnCount != 5 {
			t.Fatalf("expected stale local s1 (3 turns) NOT to overwrite remote s1 (5 turns), got %d", it.TurnCount)
		}
		if it.SessionID == "durable:s2" && it.TurnCount != 6 {
			t.Fatalf("expected s2 (6 turns) pushed, got %d", it.TurnCount)
		}
	}
}

func TestCloudSpacePutCanvasFailClosedAndAllowReviveDeleted(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	_, _, cs, _, _, _ := openCloudSpaceTestEnv(t, mock)
	ctx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "")

	// Seed a remote canvas with an existing drawing, then clear LRU cache and fail GetCanvas.
	mock.mu.Lock()
	mock.canvases["tok-u1"] = map[string]*mockCloudCanvas{
		"c-revive": {
			Detail: cloudsync.CloudCanvasDetail{
				CanvasID:      "c-revive",
				Title:         "With Drawing",
				CloudRevision: 1,
				PayloadJSON:   `{"id":"c-revive","nodes":[],"connections":[]}`,
				Drawings:      []cloudsync.SyncDrawingRef{{DrawingID: "d1", Engine: "excalidraw", Revision: 1, SnapshotJSON: `{"type":"excalidraw","elements":[]}`}},
				Resources:     []cloudsync.SyncResourceRef{},
			},
			Revisions: map[int64]cloudsync.SyncRevisionDetail{},
		},
	}
	mock.failGetCanvasIDs["c-revive"] = true
	mock.mu.Unlock()

	proj := &model.CanvasProject{
		ID:          "c-revive",
		UserID:      "u1",
		Title:       "Should Fail Closed",
		PayloadJSON: `{"id":"c-revive","revision":1,"nodes":[],"connections":[]}`,
	}
	if _, err := cs.PutCanvasProject(ctx, "u1", proj, 1, false); err == nil {
		t.Fatal("expected PutCanvasProject to fail closed when GetCanvas errors with uncached drawings")
	}

	// Soft-delete c-revive, clear injected failure, and verify allowReviveDeleted sends BaseRevision=0 and preserves drawings.
	mock.mu.Lock()
	delete(mock.failGetCanvasIDs, "c-revive")
	mock.canvases["tok-u1"]["c-revive"].Detail.Deleted = true
	mock.mu.Unlock()

	revived, err := cs.PutCanvasProject(ctx, "u1", proj, 99, true)
	if err != nil {
		t.Fatalf("PutCanvasProject allowReviveDeleted failed: %v", err)
	}
	if revived.Revision != 2 {
		t.Fatalf("expected revived revision 2, got %d", revived.Revision)
	}
	mock.mu.Lock()
	detail := mock.canvases["tok-u1"]["c-revive"].Detail
	mock.mu.Unlock()
	if detail.Deleted || len(detail.Drawings) != 1 || detail.Drawings[0].DrawingID != "d1" {
		t.Fatalf("expected revived canvas to clear Deleted and keep drawing d1, got %+v", detail)
	}
}

func TestCloudSpaceUploadKeyIdempotencyAndNonDowngrade(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	db, _, cs, _, _, _ := openCloudSpaceTestEnv(t, mock)
	ctx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "")
	pngBytes := testTinyPNGBytes(t)
	sha := shaHexString(pngBytes)

	var wg sync.WaitGroup
	ids := make([]string, 4)
	errs := make([]error, 4)
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			resp, err := cs.PresignBrowserUpload(ctx, "u1", BrowserPresignRequest{
				SHA256:    sha,
				SizeBytes: int64(len(pngBytes)),
				MimeType:  "image/png",
				Kind:      "image",
				UploadKey: "idem-key-1",
			})
			errs[idx] = err
			if resp.Resource.ID != "" {
				ids[idx] = resp.Resource.ID
			}
		}(i)
	}
	wg.Wait()
	for i := 0; i < 4; i++ {
		if errs[i] != nil {
			t.Fatalf("concurrent PresignBrowserUpload[%d] err = %v", i, errs[i])
		}
		if ids[i] == "" || ids[i] != ids[0] {
			t.Fatalf("expected identical Resource.ID across concurrent PresignBrowserUpload calls, got %v", ids)
		}
	}

	// Upload bytes to mock COS and confirm -> ready.
	reqPut, _ := http.NewRequest(http.MethodPut, mock.cosSrv.URL+"/cos/"+sha+"?space=tok-u1", bytes.NewReader(pngBytes))
	resPut, err := http.DefaultClient.Do(reqPut)
	if err != nil || resPut.StatusCode != http.StatusOK {
		t.Fatalf("COS PUT = (%v, %v)", resPut, err)
	}
	_ = resPut.Body.Close()

	confirmed, err := cs.ConfirmBrowserUpload(ctx, "u1", ids[0])
	if err != nil || confirmed.Status != model.ResourceStatusReady {
		t.Fatalf("ConfirmBrowserUpload = (%+v, %v)", confirmed, err)
	}

	// Re-presigning with the same UploadKey MUST NOT downgrade ready -> pending.
	rePresigned, err := cs.PresignBrowserUpload(ctx, "u1", BrowserPresignRequest{
		SHA256:    sha,
		SizeBytes: int64(len(pngBytes)),
		MimeType:  "image/png",
		Kind:      "image",
		UploadKey: "idem-key-1",
	})
	if err != nil || rePresigned.Resource.Status != model.ResourceStatusReady || rePresigned.Resource.ID != ids[0] {
		t.Fatalf("re-presign downgraded or changed resource: (%+v, %v)", rePresigned, err)
	}
	var row model.WebCloudResource
	if err := db.Where("space_key = ? AND resource_id = ?", "u:u1", ids[0]).First(&row).Error; err != nil || row.Status != model.ResourceStatusReady {
		t.Fatalf("DB row status after repeat presign = (%+v, %v)", row, err)
	}
}

func TestCloudSpaceListCanvasesPageProjectIDPagination(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	_, _, cs, _, _, _ := openCloudSpaceTestEnv(t, mock)
	ctx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "")

	mock.mu.Lock()
	mock.canvases["tok-u1"] = map[string]*mockCloudCanvas{}
	for _, tc := range []struct {
		id    string
		title string
		ws    string
	}{
		{"ws-1", "A-1", "ws-target"},
		{"ws-2", "A-2", "ws-target"},
		{"ws-3", "A-3", "ws-target"},
		{"ot-1", "B-1", "ws-other"},
		{"ot-2", "B-2", "ws-other"},
	} {
		payload := `{"id":"` + tc.id + `","workspaceProjectId":"` + tc.ws + `","nodes":[],"connections":[]}`
		mock.canvases["tok-u1"][tc.id] = &mockCloudCanvas{
			Detail: cloudsync.CloudCanvasDetail{
				CanvasID:      tc.id,
				Title:         tc.title,
				CloudRevision: 1,
				PayloadJSON:   payload,
			},
			Revisions: map[int64]cloudsync.SyncRevisionDetail{},
		}
	}
	mock.mu.Unlock()

	p1, err := cs.ListCanvasesPage(ctx, "u1", 1, 2, "ws-target", "", "title_asc", "all")
	if err != nil || p1.Total != 3 || !p1.HasMore || len(p1.Projects) != 2 {
		t.Fatalf("page 1 = (%+v, %v)", p1, err)
	}
	p2, err := cs.ListCanvasesPage(ctx, "u1", 2, 2, "ws-target", "", "title_asc", "all")
	if err != nil || p2.Total != 3 || p2.HasMore || len(p2.Projects) != 1 || p2.Projects[0].Title != "A-3" {
		t.Fatalf("page 2 = (%+v, %v)", p2, err)
	}
}

func TestCloudSpaceRestoreCanvasHistoryPreservesProjectAndCreatedAt(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	_, _, cs, _, _, _ := openCloudSpaceTestEnv(t, mock)
	ctx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "")

	curCreated := cloudsync.FlexTime{Time: time.Date(2025, 2, 2, 12, 0, 0, 0, time.UTC)}
	mock.mu.Lock()
	mock.canvases["tok-u1"] = map[string]*mockCloudCanvas{
		"c-hist": {
			Detail: cloudsync.CloudCanvasDetail{
				CanvasID:      "c-hist",
				Title:         "Current",
				CloudRevision: 2,
				PayloadJSON:   `{"id":"c-hist","projectId":"curr-proj","createdAt":"2025-02-02T12:00:00Z","nodes":[]}`,
				CreatedAt:     curCreated,
			},
			Revisions: map[int64]cloudsync.SyncRevisionDetail{
				1: {
					CloudRevision: 1,
					Title:         "Old v1",
					PayloadJSON:   `{"id":"c-hist","projectId":"old-proj","createdAt":"2020-01-01T00:00:00Z","revision":1,"nodes":[{"id":"n1"}]}`,
				},
			},
		},
	}
	mock.mu.Unlock()

	summary, err := cs.RestoreCanvasHistory(ctx, "u1", "c-hist", "rev-1", 2)
	if err != nil || summary.Revision != 3 || summary.CreatedAt.IsZero() {
		t.Fatalf("RestoreCanvasHistory = (%+v, %v)", summary, err)
	}
	mock.mu.Lock()
	restoredPayload := mock.canvases["tok-u1"]["c-hist"].Detail.PayloadJSON
	mock.mu.Unlock()
	if !strings.Contains(restoredPayload, `"projectId":"curr-proj"`) || !strings.Contains(restoredPayload, `"createdAt":"2025-02-02T12:00:00Z"`) || strings.Contains(restoredPayload, `"old-proj"`) {
		t.Fatalf("restored payload did not preserve current projectId/createdAt: %s", restoredPayload)
	}
}

func TestCloudSpaceDeleteCanvasFolderRemoteFirst(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	db, _, cs, _, _, _ := openCloudSpaceTestEnv(t, mock)
	ctx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "")

	folder, err := cs.UpsertCanvasFolder(ctx, "u1", "folder-a", json.RawMessage(`{"name":"Folder A"}`))
	if err != nil {
		t.Fatalf("UpsertCanvasFolder: %v", err)
	}
	_, err = cs.PutCanvasProject(ctx, "u1", &model.CanvasProject{
		ID:              "c-fld",
		UserID:          "u1",
		LibraryFolderID: folder.ID,
		Title:           "In Folder",
		PayloadJSON:     `{"id":"c-fld","nodes":[],"connections":[]}`,
	}, 0, false)
	if err != nil {
		t.Fatalf("PutCanvasProject: %v", err)
	}

	mock.mu.Lock()
	mock.failPutCanvasIDs["c-fld"] = true
	mock.mu.Unlock()

	if err := cs.DeleteCanvasFolder(ctx, "u1", folder.ID); err == nil {
		t.Fatal("expected DeleteCanvasFolder to fail when remote unbind PutCanvas fails")
	}
	var cnt int64
	if err := db.Model(&model.WebCloudCanvasFolder{}).Where("space_key = ? AND folder_id = ?", "u:u1", folder.ID).Count(&cnt).Error; err != nil || cnt != 1 {
		t.Fatalf("expected local folder row to remain on remote unbind error, count=%d err=%v", cnt, err)
	}

	mock.mu.Lock()
	delete(mock.failPutCanvasIDs, "c-fld")
	mock.mu.Unlock()
	if err := cs.DeleteCanvasFolder(ctx, "u1", folder.ID); err != nil {
		t.Fatalf("DeleteCanvasFolder retry: %v", err)
	}
	if err := db.Model(&model.WebCloudCanvasFolder{}).Where("space_key = ? AND folder_id = ?", "u:u1", folder.ID).Count(&cnt).Error; err != nil || cnt != 0 {
		t.Fatalf("expected local folder row deleted after remote unbind succeeded, count=%d err=%v", cnt, err)
	}
	mock.mu.Lock()
	folderAfter := mock.canvases["tok-u1"]["c-fld"].Detail.FolderID
	mock.mu.Unlock()
	if folderAfter != "" {
		t.Fatalf("expected remote FolderID cleared, got %q", folderAfter)
	}
}

func TestCloudSpacePreferencesConflictReturns409(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	_, _, cs, _, _, _ := openCloudSpaceTestEnv(t, mock)
	ctx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "")

	prefs := defaultSafePreferencesPayload()
	prefs.Assistant.Instructions = "v1"
	if _, err := cs.PutPreferences(ctx, "u1", 0, false, prefs); err != nil {
		t.Fatalf("PutPreferences initial: %v", err)
	}
	prefs.Assistant.Instructions = "v2-stale"
	_, err := cs.PutPreferences(ctx, "u1", 0, false, prefs)
	var appErr *kernel.AppError
	if !errors.As(err, &appErr) || appErr.Status != http.StatusConflict {
		t.Fatalf("expected 409 conflict AppError on stale PutPreferences, got %v", err)
	}
}

func TestCloudSpaceCrossSpaceFailClosedAndDeleteIsolation(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	db, _, cs, _, _, _ := openCloudSpaceTestEnv(t, mock)

	// Missing auth/credential MUST fail closed instead of falling back to personal space.
	if sk, err := cs.SpaceKeyForContext(context.Background(), ""); err == nil || sk != "" {
		t.Fatalf("expected SpaceKeyForContext fail-closed on empty user, got (%q, %v)", sk, err)
	}
	ctxPersonal := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "")
	ctxTeam := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "shared:t1")
	pngBytes := testTinyPNGBytes(t)

	rPersonal, _, err := cs.StoreStream(ctxPersonal, "u1", "personal-del-1", "image", "image/png", int64(len(pngBytes)), 2, 2, 0, bytes.NewReader(pngBytes), nil)
	if err != nil {
		t.Fatalf("StoreStream personal: %v", err)
	}
	rTeam, _, err := cs.StoreStream(ctxTeam, "u1", "team-keep-1", "image", "image/png", int64(len(pngBytes)), 2, 2, 0, bytes.NewReader(pngBytes), nil)
	if err != nil {
		t.Fatalf("StoreStream team: %v", err)
	}

	if err := cs.DeleteResourcesInSpace(ctxPersonal, "u1", []string{rPersonal.ID, rTeam.ID}); err != nil {
		t.Fatalf("DeleteResourcesInSpace: %v", err)
	}
	var cntPersonal, cntTeam int64
	_ = db.Model(&model.WebCloudResource{}).Where("space_key = ? AND resource_id = ?", "u:u1", rPersonal.ID).Count(&cntPersonal).Error
	_ = db.Model(&model.WebCloudResource{}).Where("space_key = ? AND resource_id = ?", "t:shared:t1", rTeam.ID).Count(&cntTeam).Error
	if cntPersonal != 0 || cntTeam != 1 {
		t.Fatalf("expected personal resource deleted and team resource retained, counts=(%d, %d)", cntPersonal, cntTeam)
	}
}

func TestCloudSpaceTeamAssetDeleteContextIsolation(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	db, _, cs, _, canvasSvc, _ := openCloudSpaceTestEnv(t, mock)
	ctxPersonal := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "")
	ctxTeam := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "shared:t1")
	pngBytes := testTinyPNGBytes(t)

	rPersonal, _, err := cs.StoreStream(ctxPersonal, "u1", "personal-asset-keep", "image", "image/png", int64(len(pngBytes)), 2, 2, 0, bytes.NewReader(pngBytes), nil)
	if err != nil {
		t.Fatalf("StoreStream personal: %v", err)
	}
	rTeam, _, err := cs.StoreStream(ctxTeam, "u1", "team-asset-del", "image", "image/png", int64(len(pngBytes)), 2, 2, 0, bytes.NewReader(pngBytes), nil)
	if err != nil {
		t.Fatalf("StoreStream team: %v", err)
	}

	if err := db.Create(&model.Asset{
		ID: "asset-team-1", UserID: "u1", Kind: "image", Status: model.AssetVersionStatusConfirmed,
		PrimaryVersionID: "av-team-1", Title: "Team Asset", PayloadJSON: "{}",
	}).Error; err != nil {
		t.Fatalf("create asset: %v", err)
	}
	if err := db.Create(&model.AssetVersion{
		ID: "av-team-1", AssetID: "asset-team-1", Version: 1, Status: model.AssetVersionStatusConfirmed,
	}).Error; err != nil {
		t.Fatalf("create asset version: %v", err)
	}
	if err := db.Create(&model.AssetRepresentation{
		ID: "rep-team-1", TaskID: "t-team-1", AssetVersionID: "av-team-1", ResourceID: rTeam.ID, MediaType: "image", Role: "original", MetadataJSON: "{}",
	}).Error; err != nil {
		t.Fatalf("create asset rep: %v", err)
	}

	if err := canvasSvc.WithContext(ctxTeam).DeleteUserAsset("u1", "asset-team-1"); err != nil {
		t.Fatalf("DeleteUserAsset with team context: %v", err)
	}
	var cntPersonal, cntTeam int64
	_ = db.Model(&model.WebCloudResource{}).Where("space_key = ? AND resource_id = ?", "u:u1", rPersonal.ID).Count(&cntPersonal).Error
	_ = db.Model(&model.WebCloudResource{}).Where("space_key = ? AND resource_id = ?", "t:shared:t1", rTeam.ID).Count(&cntTeam).Error
	if cntPersonal != 1 || cntTeam != 0 {
		t.Fatalf("expected team delete to remove only team resource, counts=(personal=%d, team=%d)", cntPersonal, cntTeam)
	}
}

func TestClaimCloudPlaybackTranscodeReclaimsStaleProcessing(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	db, _, cs, _, _, _ := openCloudSpaceTestEnv(t, mock)
	ctx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "shared:t1")
	res, _, err := cs.StoreStream(ctx, "u1", "video", "clip.mp4", "video/mp4", 4, 1280, 720, 4000, bytes.NewReader([]byte("mp4!")), nil)
	if err != nil {
		t.Fatalf("StoreStream: %v", err)
	}

	first, claimed, err := cs.ClaimCloudPlaybackTranscode(ctx, "u1", res.ID)
	if err != nil || !claimed || first.PlaybackStatus != model.PlaybackStatusProcessing {
		t.Fatalf("first claim = (%+v, claimed=%v, err=%v)", first, claimed, err)
	}
	// Fresh processing row must NOT be double-claimed.
	if _, secondClaimed, err := cs.ClaimCloudPlaybackTranscode(ctx, "u1", res.ID); err != nil || secondClaimed {
		t.Fatalf("fresh processing row must not be reclaimed: claimed=%v err=%v", secondClaimed, err)
	}

	// Simulate process crash leaving playback_status=processing older than staleCloudPlaybackClaimTTL.
	staleAt := time.Now().UTC().Add(-staleCloudPlaybackClaimTTL - time.Minute)
	if err := db.Model(&model.WebCloudResource{}).Where("resource_id = ?", res.ID).Update("updated_at", staleAt).Error; err != nil {
		t.Fatalf("age updated_at: %v", err)
	}
	reclaimed, okReclaimed, err := cs.ClaimCloudPlaybackTranscode(ctx, "u1", res.ID)
	if err != nil || !okReclaimed || reclaimed.PlaybackStatus != model.PlaybackStatusProcessing {
		t.Fatalf("stale processing row should be reclaimed: (%+v, ok=%v, err=%v)", reclaimed, okReclaimed, err)
	}
}

func TestPresignDownloadPosterFallback(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	_, _, cs, _, _, _ := openCloudSpaceTestEnv(t, mock)
	ctx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "")

	vidRes, _, err := cs.StoreStream(ctx, "u1", "video", "shot.mp4", "video/mp4", 4, 1280, 720, 4000, bytes.NewReader([]byte("mp4!")), nil)
	if err != nil {
		t.Fatalf("StoreStream video: %v", err)
	}
	imgRes, _, err := cs.StoreStream(ctx, "u1", "image", "pic.png", "image/png", 4, 64, 64, 0, bytes.NewReader([]byte("png!")), nil)
	if err != nil {
		t.Fatalf("StoreStream image: %v", err)
	}

	// 1. Video with empty PosterObjectKey requests mode="poster" and gets validated snapshot URL.
	_, dlURL, err := cs.PresignDownloadURL(ctx, "u1", vidRes.ID, "poster")
	if err != nil {
		t.Fatalf("video poster presign failed: %v", err)
	}
	if !strings.Contains(dlURL, "mode=poster") {
		t.Fatalf("expected snapshot URL with mode=poster, got %q", dlURL)
	}
	mock.mu.Lock()
	seenMode := mock.lastPresignDownloadMode
	mock.mu.Unlock()
	if seenMode != "poster" {
		t.Fatalf("expected server to receive mode=poster, got %q", seenMode)
	}

	// 2. Non-video without PosterObjectKey still returns ResourceFileMissing.
	if _, _, err := cs.PresignDownloadURL(ctx, "u1", imgRes.ID, "poster"); err == nil || !errors.Is(err, localasset.ResourceFileMissing()) {
		var appErr *kernel.AppError
		if !errors.As(err, &appErr) || appErr.Status != http.StatusNotFound {
			t.Fatalf("expected 404 ResourceFileMissing for non-video poster, got %v", err)
		}
	}

	// 3. poster_not_supported maps cleanly to 404 ResourceFileMissing (non-CI buckets).
	mock.mu.Lock()
	mock.posterUnsupported = true
	mock.mu.Unlock()
	if _, _, err := cs.PresignDownloadURL(ctx, "u1", vidRes.ID, "poster"); err == nil {
		t.Fatalf("expected ResourceFileMissing when poster_not_supported")
	} else {
		var appErr *kernel.AppError
		if !errors.As(err, &appErr) || appErr.Status != http.StatusNotFound {
			t.Fatalf("expected 404 ResourceFileMissing for poster_not_supported, got %v", err)
		}
	}
}

func TestPurgeTrash(t *testing.T) {
	mock := newMockCloudSyncServer(t)
	_, _, cs, _, _, _ := openCloudSpaceTestEnv(t, mock)

	// Unconnected service (no BeefTV client) returns error
	unconnected := New(Options{})
	if _, err := unconnected.PurgeTrash(context.Background(), "u-missing"); err == nil {
		t.Fatal("expected error for unconnected user")
	}

	// Connected user purges deleted canvases
	ctx := cs.beefTV.WithResolvedUserCredential(context.Background(), "u1", "")
	mock.mu.Lock()
	mock.canvases["tok-u1"] = map[string]*mockCloudCanvas{
		"deleted-1": {Detail: cloudsync.CloudCanvasDetail{CanvasID: "deleted-1", Deleted: true}},
		"active-1":  {Detail: cloudsync.CloudCanvasDetail{CanvasID: "active-1", Deleted: false}},
	}
	mock.mu.Unlock()

	res, err := cs.PurgeTrash(ctx, "u1")
	if err != nil {
		t.Fatalf("PurgeTrash failed: %v", err)
	}
	if res.PurgedCanvases != 1 || res.FreedBytes != 512 {
		t.Fatalf("unexpected PurgeTrash result: %+v", res)
	}
	mock.mu.Lock()
	_, stillDeleted := mock.canvases["tok-u1"]["deleted-1"]
	_, stillActive := mock.canvases["tok-u1"]["active-1"]
	mock.mu.Unlock()
	if stillDeleted || !stillActive {
		t.Fatalf("expected deleted-1 removed and active-1 kept (deleted=%v active=%v)", stillDeleted, stillActive)
	}
}
