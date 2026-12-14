package bootstrap

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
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

	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/desktopnet"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/webauth"
)

type pgMockSyncState struct {
	mu                  sync.Mutex
	cosURL              string
	blobs               map[string]map[string][]byte
	canvases            map[string]map[string]*pgMockCanvas
	preferences         map[string]*pgMockPrefs
	sessions            map[string]map[string][]cloudsync.RemoteCanvasSessionItem
	prefTeamHeaders     []string
	sessionPutCalls     atomic.Int32
	cosPutCalls         atomic.Int32
	cosGetCalls         atomic.Int32
}

type pgMockCanvas struct {
	Detail    cloudsync.CloudCanvasDetail
	Revisions map[int64]cloudsync.SyncRevisionDetail
}

type pgMockPrefs struct {
	Revision int64
	Hash     string
	Raw      json.RawMessage
}

func newPGMockSyncState() *pgMockSyncState {
	return &pgMockSyncState{
		blobs:       map[string]map[string][]byte{},
		canvases:    map[string]map[string]*pgMockCanvas{},
		preferences: map[string]*pgMockPrefs{},
		sessions:    map[string]map[string][]cloudsync.RemoteCanvasSessionItem{},
	}
}

func (s *pgMockSyncState) seedCanvas(token, teamID, canvasID, title, payloadJSON string) {
	space := token
	if strings.TrimSpace(teamID) != "" {
		space = token + "#team:" + strings.TrimSpace(teamID)
	}
	now := cloudsync.FlexTime{Time: time.Now().UTC()}
	detail := cloudsync.CloudCanvasDetail{
		CanvasID:      canvasID,
		Title:         title,
		CloudRevision: 1,
		ContentHash:   "seed-v1",
		PayloadJSON:   payloadJSON,
		Drawings:      []cloudsync.SyncDrawingRef{},
		Resources:     []cloudsync.SyncResourceRef{},
		CreatedAt:     now,
		UpdatedAt:     now,
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.canvases[space] == nil {
		s.canvases[space] = map[string]*pgMockCanvas{}
	}
	s.canvases[space][canvasID] = &pgMockCanvas{
		Detail: detail,
		Revisions: map[int64]cloudsync.SyncRevisionDetail{
			1: {
				CloudRevision: 1,
				Title:         title,
				PayloadJSON:   payloadJSON,
				Drawings:      []cloudsync.SyncDrawingRef{},
				Resources:     []cloudsync.SyncResourceRef{},
				ContentHash:   "seed-v1",
				Summary:       "seed",
				CreatedAt:     now,
			},
		},
	}
}

func (s *pgMockSyncState) handleCOS(w http.ResponseWriter, r *http.Request) {
	space := strings.TrimSpace(r.URL.Query().Get("space"))
	sha := strings.TrimPrefix(r.URL.Path, "/cos/")
	switch r.Method {
	case http.MethodPut:
		body, _ := io.ReadAll(r.Body)
		s.cosPutCalls.Add(1)
		s.mu.Lock()
		if s.blobs[space] == nil {
			s.blobs[space] = map[string][]byte{}
		}
		s.blobs[space][sha] = body
		s.mu.Unlock()
		w.WriteHeader(http.StatusOK)
	case http.MethodGet:
		s.cosGetCalls.Add(1)
		s.mu.Lock()
		data, ok := s.blobs[space][sha]
		s.mu.Unlock()
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(data)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func (s *pgMockSyncState) handleSyncHTTP(w http.ResponseWriter, r *http.Request) bool {
	if !strings.HasPrefix(r.URL.Path, "/v1/beeftv/sync/") {
		return false
	}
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
	case path == "/v1/beeftv/sync/blobs/presign-upload" && r.Method == http.MethodPost:
		var req cloudsync.PresignUploadRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		s.mu.Lock()
		items := make([]cloudsync.PresignUploadResultItem, 0, len(req.Items))
		for _, it := range req.Items {
			_, exists := s.blobs[space][it.SHA256]
			items = append(items, cloudsync.PresignUploadResultItem{
				SHA256:           it.SHA256,
				Exists:           exists,
				ObjectKey:        "sync/" + it.SHA256,
				SizeBytes:        it.SizeBytes,
				MimeType:         it.MimeType,
				UploadURL:        s.cosURL + "/cos/" + it.SHA256 + "?space=" + url.QueryEscape(space),
				Method:           http.MethodPut,
				ExpiresInSeconds: 300,
			})
		}
		s.mu.Unlock()
		writeData(http.StatusOK, cloudsync.PresignUploadResponse{Items: items})
		return true

	case path == "/v1/beeftv/sync/blobs/confirm" && r.Method == http.MethodPost:
		var req cloudsync.ConfirmBlobsRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		s.mu.Lock()
		confirmed, missing := []string{}, []string{}
		for _, sha := range req.SHA256s {
			if _, ok := s.blobs[space][sha]; ok {
				confirmed = append(confirmed, sha)
			} else {
				missing = append(missing, sha)
			}
		}
		s.mu.Unlock()
		writeData(http.StatusOK, cloudsync.ConfirmBlobsResponse{Confirmed: confirmed, Missing: missing})
		return true

	case path == "/v1/beeftv/sync/blobs/presign-download" && r.Method == http.MethodPost:
		var req cloudsync.PresignDownloadRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		s.mu.Lock()
		urls := map[string]string{}
		items := []cloudsync.PresignDownloadItem{}
		missing := []string{}
		for _, sha := range req.SHA256s {
			if _, ok := s.blobs[space][sha]; !ok {
				missing = append(missing, sha)
				continue
			}
			u := s.cosURL + "/cos/" + sha + "?space=" + url.QueryEscape(space) + "&mode=" + req.Mode
			urls[sha] = u
			items = append(items, cloudsync.PresignDownloadItem{SHA256: sha, DownloadURL: u})
		}
		s.mu.Unlock()
		writeData(http.StatusOK, cloudsync.PresignDownloadResponse{
			URLs:             urls,
			Items:            items,
			Missing:          missing,
			ExpiresInSeconds: 300,
		})
		return true

	case path == "/v1/beeftv/sync/canvases" && r.Method == http.MethodGet:
		s.mu.Lock()
		items := []cloudsync.CloudCanvasSummary{}
		for _, c := range s.canvases[space] {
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
				CreatedAt:     c.Detail.CreatedAt,
				UpdatedAt:     c.Detail.UpdatedAt,
			})
		}
		s.mu.Unlock()
		writeData(http.StatusOK, map[string]any{"items": items, "has_more": false, "next_cursor": ""})
		return true

	case strings.HasPrefix(path, "/v1/beeftv/sync/canvases/"):
		rest := strings.TrimPrefix(path, "/v1/beeftv/sync/canvases/")
		parts := strings.Split(rest, "/")
		canvasID := parts[0]
		switch {
		case len(parts) == 1 && r.Method == http.MethodGet:
			s.mu.Lock()
			rec := s.canvases[space][canvasID]
			s.mu.Unlock()
			if rec == nil || rec.Detail.Deleted {
				writeData(http.StatusNotFound, map[string]any{"message": "not found"})
				return true
			}
			writeData(http.StatusOK, rec.Detail)
			return true

		case len(parts) == 1 && r.Method == http.MethodPut:
			var req cloudsync.PutCanvasRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			s.mu.Lock()
			if s.canvases[space] == nil {
				s.canvases[space] = map[string]*pgMockCanvas{}
			}
			rec := s.canvases[space][canvasID]
			var curRev int64
			if rec != nil {
				curRev = rec.Detail.CloudRevision
			}
			if req.BaseRevision != curRev {
				s.mu.Unlock()
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusConflict)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"success": false,
					"code":    "sync_revision_conflict",
					"data":    cloudsync.ConflictInfo{CanvasID: canvasID, ServerRevision: curRev},
				})
				return true
			}
			nextRev := curRev + 1
			now := cloudsync.FlexTime{Time: time.Now().UTC()}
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
				ContentHash:   "h-v" + strconv.FormatInt(nextRev, 10),
				PayloadJSON:   req.PayloadJSON,
				Drawings:      append([]cloudsync.SyncDrawingRef(nil), req.Drawings...),
				Resources:     append([]cloudsync.SyncResourceRef(nil), req.Resources...),
				CreatedAt:     now,
				UpdatedAt:     now,
			}
			if rec == nil {
				rec = &pgMockCanvas{Revisions: map[int64]cloudsync.SyncRevisionDetail{}}
				s.canvases[space][canvasID] = rec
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
			s.mu.Unlock()
			writeData(http.StatusOK, cloudsync.PutCanvasResponse{CanvasID: canvasID, CloudRevision: nextRev, ContentHash: detail.ContentHash, UpdatedAt: now})
			return true

		case len(parts) == 2 && parts[1] == "revisions" && r.Method == http.MethodGet:
			s.mu.Lock()
			rec := s.canvases[space][canvasID]
			items := []cloudsync.SyncRevisionSummary{}
			if rec != nil {
				for _, rv := range rec.Revisions {
					items = append(items, cloudsync.SyncRevisionSummary{
						CloudRevision: rv.CloudRevision,
						Title:         rv.Title,
						Summary:       rv.Summary,
						ContentHash:   rv.ContentHash,
						CreatedAt:     rv.CreatedAt,
					})
				}
			}
			s.mu.Unlock()
			writeData(http.StatusOK, map[string]any{"canvas_id": canvasID, "items": items})
			return true

		case len(parts) == 3 && parts[1] == "revisions" && r.Method == http.MethodGet:
			rev, _ := strconv.ParseInt(parts[2], 10, 64)
			s.mu.Lock()
			rec := s.canvases[space][canvasID]
			var rv cloudsync.SyncRevisionDetail
			var found bool
			if rec != nil {
				rv, found = rec.Revisions[rev]
			}
			s.mu.Unlock()
			if !found {
				writeData(http.StatusNotFound, map[string]any{"message": "not found"})
				return true
			}
			writeData(http.StatusOK, rv)
			return true

		case len(parts) == 2 && parts[1] == "sessions" && r.Method == http.MethodGet:
			s.mu.Lock()
			items := append([]cloudsync.RemoteCanvasSessionItem(nil), s.sessions[space][canvasID]...)
			s.mu.Unlock()
			writeData(http.StatusOK, cloudsync.RemoteCanvasSessionListResponse{CanvasID: canvasID, Items: items})
			return true

		case len(parts) == 3 && parts[1] == "sessions" && r.Method == http.MethodPut:
			sessID := parts[2]
			var req cloudsync.PutCanvasSessionRequest
			_ = json.NewDecoder(r.Body).Decode(&req)
			s.sessionPutCalls.Add(1)
			s.mu.Lock()
			if s.sessions[space] == nil {
				s.sessions[space] = map[string][]cloudsync.RemoteCanvasSessionItem{}
			}
			item := cloudsync.RemoteCanvasSessionItem{
				SessionID:   sessID,
				IsCurrent:   req.IsCurrent,
				Title:       req.Title,
				TurnCount:   req.TurnCount,
				Revision:    req.BaseRevision + 1,
				ContentHash: "push-h-" + strconv.Itoa(req.TurnCount),
				Payload:     req.Payload,
				UpdatedAt:   cloudsync.FlexTime{Time: time.Now().UTC()},
			}
			s.sessions[space][canvasID] = append(s.sessions[space][canvasID], item)
			s.mu.Unlock()
			writeData(http.StatusOK, item)
			return true
		}

	case path == "/v1/beeftv/sync/preferences":
		s.mu.Lock()
		s.prefTeamHeaders = append(s.prefTeamHeaders, team)
		pref := s.preferences[token]
		if r.Method == http.MethodGet {
			s.mu.Unlock()
			if pref == nil {
				writeData(http.StatusOK, cloudsync.RemotePreferencesResponse{Exists: false})
				return true
			}
			writeData(http.StatusOK, cloudsync.RemotePreferencesResponse{Exists: true, Revision: pref.Revision, ContentHash: pref.Hash, Preferences: pref.Raw})
			return true
		}
		var req cloudsync.PutPreferencesRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		nextRev := int64(1)
		if pref != nil {
			nextRev = pref.Revision + 1
		}
		s.preferences[token] = &pgMockPrefs{Revision: nextRev, Hash: "pref-" + strconv.FormatInt(nextRev, 10), Raw: req.Preferences}
		s.mu.Unlock()
		writeData(http.StatusOK, cloudsync.RemotePreferencesResponse{Exists: true, Revision: nextRev, ContentHash: "pref-" + strconv.FormatInt(nextRev, 10), Preferences: req.Preferences})
		return true
	}
	return false
}

func TestProfileWebPGCloudSpaceDirectSyncZeroDisk(t *testing.T) {
	pgDSN := createTempPostgresDB(t)
	t.Cleanup(func() {
		outbound.SetStrictWebMode(false)
		desktopnet.SetDirectOnly(false)
		operations.SetWebMode(false)
	})

	syncMock := newPGMockSyncState()
	cosSrv := httptest.NewServer(http.HandlerFunc(syncMock.handleCOS))
	defer cosSrv.Close()
	syncMock.cosURL = cosSrv.URL

	// Pre-seed a remote session on canvas web-c1 for hydration verification.
	syncMock.sessions["sk-cs-pro"] = map[string][]cloudsync.RemoteCanvasSessionItem{
		"web-c1": {{
			SessionID:   "durable:seed-1",
			IsCurrent:   true,
			Title:       "Seed Session",
			TurnCount:   2,
			Revision:    1,
			ContentHash: "seed-h-2",
			Payload:     json.RawMessage(`{"messages":["hi","hello"]}`),
		}},
	}

	var importedSessions atomic.Int32
	agentSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/health":
			_, _ = w.Write([]byte(`{"ok":true,"multiTenant":true,"postgres":true}`))
		case "/internal/sessions/import":
			importedSessions.Add(1)
			_, _ = w.Write([]byte(`{"imported":1}`))
		case "/internal/sessions/export":
			_, _ = w.Write([]byte(`{"sessions":[{"sessionId":"durable:seed-1","isCurrent":true,"title":"After Turn","turnCount":4,"contentHash":"hash-4","payload":{"messages":[1,2,3,4]}}]}`))
		case "/sessions":
			_, _ = w.Write([]byte(`{"sessions":[{"sessionId":"durable:seed-1","isCurrent":true,"title":"Seed Session"}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer agentSrv.Close()

	mockBeef := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if syncMock.handleSyncHTTP(w, r) {
			return
		}
		switch r.URL.Path {
		case "/api/oauth/web/token":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(webauth.OAuthTokenExchangeResult{
				AccessToken: "sk-cs-pro",
				TokenID:     9,
				User:        webauth.OAuthUser{ID: 301, Username: "cloud_u", DisplayName: "Cloud User", Email: "cloud@beeftv.cn"},
				Membership:  webauth.MembershipSummary{PlanCode: "pro", PlanName: "Pro", Status: "active", WebAccessEnabled: true},
				Spaces:      []webauth.SpaceSummary{{SpaceType: "personal", PlanCode: "pro", WebAccessEnabled: true, CanWrite: true}},
			})
		case "/v1/beeftv/connection":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"market":         "cn",
				"account":        map[string]any{"id": 301, "username": "cloud_u", "display_name": "Cloud User", "email": "cloud@beeftv.cn"},
				"balance_cny":    "99.00",
				"quota_per_unit": 500000,
				"teams":          []any{},
			})
		case "/v1/models":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"object": "list",
				"data": []map[string]any{
					{"id": "cloud-img-1", "displayName": "Cloud Image", "model_type": "image", "supported_endpoint_types": []string{"images.generations", "images.edits"}, "inputModalities": []string{"text", "image"}},
				},
			})
		case "/v1/beeftv/sync/status":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": map[string]any{
					"plan_code":          "pro",
					"plan_status":        "active",
					"web_access_enabled": true,
					"spaces":             []webauth.SpaceSummary{{SpaceType: "personal", PlanCode: "pro", WebAccessEnabled: true, CanWrite: true}},
				},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer mockBeef.Close()

	dataDir := t.TempDir()
	rt, err := Open(context.Background(), Config{
		Profile:        ProfileWeb,
		DataDir:        dataDir,
		DatabaseDriver: "postgres",
		DatabaseURL:    pgDSN,
		ListenAddr:     "127.0.0.1:0",
		AutoMigrate:    true,
		Web:            validTestWebConfig(mockBeef.URL, agentSrv.URL),
	})
	if err != nil {
		t.Fatalf("Open ProfileWeb: %v", err)
	}
	if err := rt.Start(); err != nil {
		t.Fatalf("Start ProfileWeb: %v", err)
	}
	closedOnce := false
	closeRT := func() {
		if closedOnce {
			return
		}
		closedOnce = true
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if closeErr := rt.Close(ctx); closeErr != nil {
			t.Errorf("Close ProfileWeb: %v", closeErr)
		}
	}
	defer closeRT()

	baseURL := "http://" + rt.listener.Addr().String()
	jar, _ := cookiejar.New(nil)
	noRedirectClient := &http.Client{
		Jar: jar,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	// Authenticate session via POST /api/web-auth/login + POST /api/web-auth/callback.
	reqStart, _ := http.NewRequest(http.MethodPost, baseURL+"/api/web-auth/login", bytes.NewReader([]byte(`{"returnTo":"/"}`)))
	reqStart.Header.Set("Origin", "http://127.0.0.1:5173")
	reqStart.Header.Set("Content-Type", "application/json")
	resStart, err := noRedirectClient.Do(reqStart)
	if err != nil || resStart.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/web-auth/login = (%v, %v)", resStart, err)
	}
	var startBody struct {
		Data struct {
			State string `json:"state"`
		} `json:"data"`
	}
	_ = json.NewDecoder(resStart.Body).Decode(&startBody)
	_ = resStart.Body.Close()

	cbPayload, _ := json.Marshal(map[string]string{"code": "any", "state": startBody.Data.State})
	reqCB, _ := http.NewRequest(http.MethodPost, baseURL+"/api/web-auth/callback", bytes.NewReader(cbPayload))
	reqCB.Header.Set("Origin", "http://127.0.0.1:5173")
	reqCB.Header.Set("Content-Type", "application/json")
	resCB, err := noRedirectClient.Do(reqCB)
	if err != nil || resCB.StatusCode != http.StatusOK {
		t.Fatalf("oauth callback = (%v, %v)", resCB, err)
	}
	_ = resCB.Body.Close()

	// 1. Direct COS browser upload (presign-upload -> PUT COS -> confirm).
	pngPayload := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03}
	sum := sha256.Sum256(pngPayload)
	shaHex := hex.EncodeToString(sum[:])

	presignBody, _ := json.Marshal(map[string]any{"sha256": shaHex, "sizeBytes": len(pngPayload), "mimeType": "image/png", "kind": "image"})
	reqPresign, _ := http.NewRequest(http.MethodPost, baseURL+"/api/resources/cloud/presign-upload", bytes.NewReader(presignBody))
	reqPresign.Header.Set("Origin", "http://127.0.0.1:5173")
	resPresign, _ := noRedirectClient.Do(reqPresign)
	var presignOut struct {
		Data struct {
			Resource  model.Resource `json:"resource"`
			UploadURL string         `json:"uploadUrl"`
		} `json:"data"`
	}
	_ = json.NewDecoder(resPresign.Body).Decode(&presignOut)
	_ = resPresign.Body.Close()
	if resPresign.StatusCode != http.StatusOK || presignOut.Data.UploadURL == "" {
		t.Fatalf("presign-upload failed status=%d out=%+v", resPresign.StatusCode, presignOut)
	}

	reqCOSPut, _ := http.NewRequest(http.MethodPut, presignOut.Data.UploadURL, bytes.NewReader(pngPayload))
	resCOSPut, err := http.DefaultClient.Do(reqCOSPut)
	if err != nil || resCOSPut.StatusCode != http.StatusOK {
		t.Fatalf("browser COS PUT = (%v, %v)", resCOSPut, err)
	}
	_ = resCOSPut.Body.Close()

	confirmBody, _ := json.Marshal(map[string]any{"resourceId": presignOut.Data.Resource.ID})
	reqConf, _ := http.NewRequest(http.MethodPost, baseURL+"/api/resources/cloud/confirm", bytes.NewReader(confirmBody))
	reqConf.Header.Set("Origin", "http://127.0.0.1:5173")
	resConf, _ := noRedirectClient.Do(reqConf)
	_ = resConf.Body.Close()
	if resConf.StatusCode != http.StatusOK {
		t.Fatalf("confirm failed: %d", resConf.StatusCode)
	}

	// 2. /file and /asset?variant=preview return 307 redirect + Cache-Control: private, max-age=300.
	for _, assetPath := range []string{
		"/api/resources/" + presignOut.Data.Resource.ID + "/file",
		"/api/resources/" + presignOut.Data.Resource.ID + "/asset?variant=preview&w=640",
	} {
		resRedir, err := noRedirectClient.Get(baseURL + assetPath)
		if err != nil {
			t.Fatalf("GET %s: %v", assetPath, err)
		}
		_ = resRedir.Body.Close()
		if resRedir.StatusCode != http.StatusTemporaryRedirect {
			t.Fatalf("expected 307 on %s, got %d", assetPath, resRedir.StatusCode)
		}
		if cc := resRedir.Header.Get("Cache-Control"); cc != "private, max-age=300" {
			t.Fatalf("expected Cache-Control 'private, max-age=300' on %s, got %q", assetPath, cc)
		}
		if loc := resRedir.Header.Get("Location"); !strings.HasPrefix(loc, cosSrv.URL+"/cos/") {
			t.Fatalf("expected 307 Location to point at COS mock %s/cos/, got %q", cosSrv.URL, loc)
		}
	}

	// 3. Canvas PUT -> GET -> history -> restore -> /api/ops/canvas.node.create.
	docJSON, _ := json.Marshal(map[string]any{
		"project": map[string]any{
			"id":          "web-c1",
			"title":       "Web Canvas 1",
			"revision":    0,
			"nodes":       []any{map[string]any{"id": "n1", "type": "image", "metadata": map[string]any{"storageKey": "resource:" + presignOut.Data.Resource.ID}}},
			"connections": []any{},
		},
	})
	reqPut, _ := http.NewRequest(http.MethodPut, baseURL+"/api/canvas-projects/web-c1", bytes.NewReader(docJSON))
	reqPut.Header.Set("Origin", "http://127.0.0.1:5173")
	resPut, _ := noRedirectClient.Do(reqPut)
	_ = resPut.Body.Close()
	if resPut.StatusCode != http.StatusOK {
		t.Fatalf("PUT /api/canvas-projects/web-c1 = %d", resPut.StatusCode)
	}

	// Update to rev 2 then restore rev-1.
	docV2JSON, _ := json.Marshal(map[string]any{
		"project": map[string]any{"id": "web-c1", "title": "Web Canvas v2", "revision": 1, "nodes": []any{}, "connections": []any{}},
	})
	reqPut2, _ := http.NewRequest(http.MethodPut, baseURL+"/api/canvas-projects/web-c1", bytes.NewReader(docV2JSON))
	reqPut2.Header.Set("Origin", "http://127.0.0.1:5173")
	resPut2, _ := noRedirectClient.Do(reqPut2)
	_ = resPut2.Body.Close()
	if resPut2.StatusCode != http.StatusOK {
		t.Fatalf("PUT v2 = %d", resPut2.StatusCode)
	}

	resHist, _ := noRedirectClient.Get(baseURL + "/api/canvas-projects/web-c1/history")
	_ = resHist.Body.Close()
	if resHist.StatusCode != http.StatusOK {
		t.Fatalf("GET history = %d", resHist.StatusCode)
	}

	reqRestore, _ := http.NewRequest(http.MethodPost, baseURL+"/api/canvas-projects/web-c1/history/rev-1/restore", bytes.NewReader([]byte(`{"revision":2}`)))
	reqRestore.Header.Set("Origin", "http://127.0.0.1:5173")
	resRestore, _ := noRedirectClient.Do(reqRestore)
	_ = resRestore.Body.Close()
	if resRestore.StatusCode != http.StatusOK {
		t.Fatalf("POST restore = %d", resRestore.StatusCode)
	}

	// Authenticated browser /api/ops/canvas.nodes.create operates directly against Cloud-Space (now rev 3).
	opBody, _ := json.Marshal(map[string]any{
		"opId": "web-op-node-1",
		"params": map[string]any{
			"canvasId":         "web-c1",
			"expectedRevision": 3,
			"nodes":            []any{map[string]any{"type": "text", "title": "From Web Op", "content": "hi"}},
		},
	})
	reqOp, _ := http.NewRequest(http.MethodPost, baseURL+"/api/ops/canvas.nodes.create", bytes.NewReader(opBody))
	reqOp.Header.Set("Origin", "http://127.0.0.1:5173")
	resOp, _ := noRedirectClient.Do(reqOp)
	rawOp, _ := io.ReadAll(resOp.Body)
	_ = resOp.Body.Close()
	if resOp.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/ops/canvas.nodes.create = %d %s", resOp.StatusCode, rawOp)
	}

	// 3b. POST /api/tasks referencing Cloud-Space canvas "web-c1" and browser-uploaded cloud resource passes
	//     ValidateTaskMediaTransportContext + RequireTaskScopeActive + RequireReadyCloudResourcesTx without disk writes.
	taskPayload, _ := json.Marshal(map[string]any{
		"projectId": "web-c1",
		"type":      "canvas_image",
		"prompt":    "restyle with cloud ref",
		"input": map[string]any{
			"mode":   "image",
			"prompt": "restyle with cloud ref",
			"referenceImages": []any{
				map[string]any{"storageKey": "resource:" + presignOut.Data.Resource.ID, "mimeType": "image/png"},
			},
			"config": map[string]any{
				"channelId":     "beeftv",
				"credentialRef": "@beeftv/managed",
				"model":         "cloud-img-1",
			},
		},
	})
	reqCloudTask, _ := http.NewRequest(http.MethodPost, baseURL+"/api/tasks", bytes.NewReader(taskPayload))
	reqCloudTask.Header.Set("Origin", "http://127.0.0.1:5173")
	reqCloudTask.Header.Set("Content-Type", "application/json")
	resCloudTask, err := noRedirectClient.Do(reqCloudTask)
	rawCloudTask, _ := io.ReadAll(resCloudTask.Body)
	_ = resCloudTask.Body.Close()
	if err != nil || resCloudTask.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/tasks referencing cloud canvas+resource = (%d %s, %v)", resCloudTask.StatusCode, rawCloudTask, err)
	}

	// 3c. Export canvas project & assistant deliverable via /api/ops without touching local resources dir.
	exportBody, _ := json.Marshal(map[string]any{
		"opId":   "web-op-project-export-1",
		"params": map[string]any{"canvasId": "web-c1", "expectedRevision": 4},
	})
	reqExport, _ := http.NewRequest(http.MethodPost, baseURL+"/api/ops/canvas.project.export", bytes.NewReader(exportBody))
	reqExport.Header.Set("Origin", "http://127.0.0.1:5173")
	resExport, err := noRedirectClient.Do(reqExport)
	rawExport, _ := io.ReadAll(resExport.Body)
	_ = resExport.Body.Close()
	if err != nil || resExport.StatusCode != http.StatusOK || !strings.Contains(string(rawExport), `"resourceId"`) {
		t.Fatalf("POST /api/ops/canvas.project.export = (%d %s, %v)", resExport.StatusCode, rawExport, err)
	}

	fileExportBody, _ := json.Marshal(map[string]any{
		"opId": "web-op-file-export-1",
		"params": map[string]any{
			"canvasId": "web-c1",
			"fileName": "pg-deliverable.md",
			"content":  "# PG Web Deliverable\nZero disk writes.",
		},
	})
	reqFileExport, _ := http.NewRequest(http.MethodPost, baseURL+"/api/ops/file.export", bytes.NewReader(fileExportBody))
	reqFileExport.Header.Set("Origin", "http://127.0.0.1:5173")
	resFileExport, err := noRedirectClient.Do(reqFileExport)
	rawFileExport, _ := io.ReadAll(resFileExport.Body)
	_ = resFileExport.Body.Close()
	if err != nil || resFileExport.StatusCode != http.StatusOK || !strings.Contains(string(rawFileExport), `"resourceId"`) {
		t.Fatalf("POST /api/ops/file.export = (%d %s, %v)", resFileExport.StatusCode, rawFileExport, err)
	}

	// 3d. Creative Bible GET + PUT on Cloud-Space canvas "web-c1" succeeds without canvas_projects table.
	biblePutReq, _ := http.NewRequest(http.MethodPut, baseURL+"/api/canvas-projects/web-c1/creative-bible", bytes.NewReader([]byte(`{"expectedRevision":0,"title":"PG Bible","characters":[{"name":"Hero","appearance":"coat"}]}`)))
	biblePutReq.Header.Set("Origin", "http://127.0.0.1:5173")
	biblePutRes, err := noRedirectClient.Do(biblePutReq)
	rawBiblePut, _ := io.ReadAll(biblePutRes.Body)
	_ = biblePutRes.Body.Close()
	if err != nil || biblePutRes.StatusCode != http.StatusOK {
		t.Fatalf("PUT /api/canvas-projects/web-c1/creative-bible = (%d %s, %v)", biblePutRes.StatusCode, rawBiblePut, err)
	}
	bibleGetRes, err := noRedirectClient.Get(baseURL + "/api/canvas-projects/web-c1/creative-bible")
	rawBibleGet, _ := io.ReadAll(bibleGetRes.Body)
	_ = bibleGetRes.Body.Close()
	if err != nil || bibleGetRes.StatusCode != http.StatusOK || !strings.Contains(string(rawBibleGet), `"Hero"`) {
		t.Fatalf("GET /api/canvas-projects/web-c1/creative-bible = (%d %s, %v)", bibleGetRes.StatusCode, rawBibleGet, err)
	}

	// 3e. DeliverSucceededTask + RecoverCanvasTaskBindings binds output onto Cloud-Space canvas "web-c1" without marking canvas_missing.
	var createdTask model.Task
	if err := rt.db.Where("user_id = ? AND project_id = ?", "beeftv:301", "web-c1").First(&createdTask).Error; err != nil {
		t.Fatalf("load created PG task: %v", err)
	}
	taskResultJSON, _ := json.Marshal(map[string]any{
		"images": []map[string]any{{"url": cosSrv.URL + "/cos/" + shaHex + "?space=sk-cs-pro", "mimeType": "image/png"}},
	})
	taskInputWithNode, _ := json.Marshal(map[string]any{
		"canvasId":     "web-c1",
		"targetNodeId": "n1",
		"mode":         "image",
		"prompt":       "restyle with cloud ref",
	})
	if err := rt.db.Model(&model.Task{}).Where("id = ?", createdTask.ID).Updates(map[string]any{
		"status":      model.TaskStatusSucceeded,
		"input_json":  string(taskInputWithNode),
		"result_json": string(taskResultJSON),
	}).Error; err != nil {
		t.Fatalf("mark created task succeeded: %v", err)
	}
	if err := rt.db.First(&createdTask, "id = ?", createdTask.ID).Error; err != nil {
		t.Fatalf("reload created task: %v", err)
	}
	if err := rt.service.DeliverSucceededTask(createdTask); err != nil {
		t.Fatalf("DeliverSucceededTask: %v", err)
	}
	var bindEffects []model.TaskEffect
	if err := rt.db.Where("task_id = ?", createdTask.ID).Find(&bindEffects).Error; err != nil {
		t.Fatalf("query task_effects: %v", err)
	}
	for _, eff := range bindEffects {
		if eff.Reason == "canvas_missing" {
			t.Fatalf("unexpected canvas_missing refusal for cloud canvas task effect: %+v", eff)
		}
	}

	// 4. Personal preferences PUT + GET (omitting X-BeefTV-Team-Id).
	reqPrefPut, _ := http.NewRequest(http.MethodPut, baseURL+"/api/web/preferences", bytes.NewReader([]byte(`{"baseRevision":0,"preferences":{"schemaVersion":1,"workspace":{"theme":"light"},"assistant":{"instructions":"PG test"}}}`)))
	reqPrefPut.Header.Set("Origin", "http://127.0.0.1:5173")
	resPrefPut, _ := noRedirectClient.Do(reqPrefPut)
	_ = resPrefPut.Body.Close()
	if resPrefPut.StatusCode != http.StatusOK {
		t.Fatalf("PUT /api/web/preferences = %d", resPrefPut.StatusCode)
	}
	resPrefGet, _ := noRedirectClient.Get(baseURL + "/api/web/preferences")
	rawPrefGet, _ := io.ReadAll(resPrefGet.Body)
	_ = resPrefGet.Body.Close()
	if resPrefGet.StatusCode != http.StatusOK || !strings.Contains(string(rawPrefGet), `"PG test"`) {
		t.Fatalf("GET /api/web/preferences = %d %s", resPrefGet.StatusCode, rawPrefGet)
	}

	// 5. Session hydration + fail-closed uploads + turn finalize push.
	resSess, _ := noRedirectClient.Get(baseURL + "/api/assistant/sessions?canvasId=web-c1")
	_ = resSess.Body.Close()
	if resSess.StatusCode != http.StatusOK || importedSessions.Load() < 1 {
		t.Fatalf("GET /api/assistant/sessions hydrate failed: status=%d imported=%d", resSess.StatusCode, importedSessions.Load())
	}

	reqUploads, _ := http.NewRequest(http.MethodPost, baseURL+"/api/resources/uploads", bytes.NewReader([]byte(`{}`)))
	reqUploads.Header.Set("Origin", "http://127.0.0.1:5173")
	resUploads, _ := noRedirectClient.Do(reqUploads)
	_ = resUploads.Body.Close()
	if resUploads.StatusCode != http.StatusForbidden {
		t.Fatalf("expected /api/resources/uploads 403 in Web mode, got %d", resUploads.StatusCode)
	}
	reqCrop, _ := http.NewRequest(http.MethodPost, baseURL+"/api/resources/"+presignOut.Data.Resource.ID+"/crop", bytes.NewReader([]byte(`{}`)))
	reqCrop.Header.Set("Origin", "http://127.0.0.1:5173")
	resCrop, _ := noRedirectClient.Do(reqCrop)
	rawCrop, _ := io.ReadAll(resCrop.Body)
	_ = resCrop.Body.Close()
	if resCrop.StatusCode != http.StatusForbidden || !strings.Contains(string(rawCrop), `"web_mode_disabled"`) {
		t.Fatalf("expected /api/resources/:id/crop 403 web_mode_disabled, got %d %s", resCrop.StatusCode, rawCrop)
	}

	// Seed an open assistant turn & settle via agent-host callback to trigger background session push.
	if err := rt.db.Create(&model.AssistantTurn{
		TurnID: "11223344556677889900aabb", UserID: "beeftv:301", CanvasID: "web-c1", State: "open", PermissionMode: "canvas",
	}).Error; err != nil {
		t.Fatalf("insert turn: %v", err)
	}
	var proCookie string
	parsedURL, _ := url.Parse(baseURL)
	for _, ck := range jar.Cookies(parsedURL) {
		if ck.Name == webauth.SessionCookieName {
			proCookie = ck.Value
		}
	}
	reqFinish, _ := http.NewRequest(http.MethodPost, baseURL+"/api/assistant/runtime/turns/11223344556677889900aabb/complete", bytes.NewReader([]byte(`{}`)))
	reqFinish.Header.Set("Content-Type", "application/json")
	reqFinish.Header.Set("X-Beeftv-Agent-Token", "pg-test-agent-host-secret-1234")
	reqFinish.Header.Set(assistantruntime.ForwardUserIDHeader, "beeftv:301")
	reqFinish.Header.Set(assistantruntime.ForwardWebSessionTokenHeader, proCookie)
	resFinish, _ := http.DefaultClient.Do(reqFinish)
	_ = resFinish.Body.Close()
	if resFinish.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/assistant/runtime/turns/:id = %d", resFinish.StatusCode)
	}

	// 6. CRITICAL INVARIANTS:
	//    - ZERO rows in PostgreSQL `canvas_projects`
	//    - ZERO files under `<dataDir>/resources/`
	var pgCanvasCount int64
	if err := rt.db.Model(&model.CanvasProject{}).Count(&pgCanvasCount).Error; err != nil {
		t.Fatalf("count canvas_projects: %v", err)
	}
	if pgCanvasCount != 0 {
		t.Fatalf("expected ZERO rows in PG canvas_projects, got %d", pgCanvasCount)
	}

	// Wait deterministically for background session push (with bounded deadline), then Close drains remaining work.
	deadline := time.Now().Add(3 * time.Second)
	for syncMock.sessionPutCalls.Load() < 1 && time.Now().Before(deadline) {
		time.Sleep(25 * time.Millisecond)
	}
	closeRT()
	if syncMock.sessionPutCalls.Load() < 1 {
		t.Fatalf("expected background session push after turn finish, got 0 PUT calls")
	}

	resDir := filepath.Join(dataDir, "resources")
	if _, statErr := os.Stat(resDir); !os.IsNotExist(statErr) {
		var files []string
		_ = filepath.Walk(resDir, func(p string, info os.FileInfo, walkErr error) error {
			if walkErr == nil && info != nil && !info.IsDir() {
				files = append(files, p)
			}
			return nil
		})
		if len(files) > 0 {
			t.Fatalf("expected ZERO media files in %s, found %v", resDir, files)
		}
	}
}
