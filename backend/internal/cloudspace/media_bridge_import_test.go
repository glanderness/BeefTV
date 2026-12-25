package cloudspace

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/cloudsync"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
)

func newImportCloudSpaceTestService(t *testing.T, importHandler func(w http.ResponseWriter, r *http.Request, req cloudsync.ImportBlobRequest)) (*Service, *atomic.Int32, *atomic.Int32, string, string) {
	t.Helper()
	db, err := database.Open(database.Config{
		Driver: "sqlite",
		DSN:    filepath.Join(t.TempDir(), "import_test.db"),
	})
	if err != nil {
		t.Fatalf("database.Open failed: %v", err)
	}
	if err := database.MigrateWebSchema(db); err != nil {
		t.Fatalf("database.MigrateWebSchema failed: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})

	var downloadHits atomic.Int32
	var cosPutHits atomic.Int32

	artifactSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut {
			cosPutHits.Add(1)
			w.WriteHeader(http.StatusOK)
			return
		}
		downloadHits.Add(1)
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write([]byte("fake-png-bytes"))
	}))
	t.Cleanup(artifactSrv.Close)

	syncSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/beeftv/sync/blobs/import":
			var req cloudsync.ImportBlobRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			importHandler(w, r, req)
		case "/v1/beeftv/sync/blobs/presign-upload":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data": map[string]any{
					"items": []map[string]any{{
						"sha256":     strings.Repeat("a", 64),
						"exists":     false,
						"object_key": "sync/blobs/v1/u1/aa/" + strings.Repeat("a", 64),
						"upload_url": artifactSrv.URL + "/cos-put",
						"method":     "PUT",
					}},
				},
			})
		case "/v1/beeftv/sync/blobs/confirm":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": true,
				"data":    map[string]any{"confirmed": []string{}},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(syncSrv.Close)

	client := cloudsync.NewClientWithOptions(syncSrv.Client(), artifactSrv.Client(), true)
	btSvc, err := beeftv.NewWebService(beeftv.WebOptions{Origin: syncSrv.URL})
	if err != nil {
		t.Fatalf("beeftv.NewWebService failed: %v", err)
	}
	btSvc.SetWebCredentialResolver(func(_ context.Context, userID, teamID string) (beeftv.Credential, error) {
		return beeftv.Credential{
			APIKey:       "sk-test",
			BaseURL:      syncSrv.URL,
			AccountID:    userID,
			ActiveTeamID: teamID,
		}, nil
	})
	svc := New(Options{
		DB:             db,
		BeefTV:         btSvc,
		Client:         client,
		BlobHTTPClient: artifactSrv.Client(),
	})
	return svc, &downloadHits, &cosPutHits, artifactSrv.URL + "/artifact.png", syncSrv.URL
}

func testCredCtx(origin string) context.Context {
	return beeftv.WithRequestCredential(context.Background(), beeftv.Credential{
		APIKey:    "sk-test",
		BaseURL:   origin,
		AccountID: "u1",
	})
}

func TestAdoptMPSOutputZeroProxy(t *testing.T) {
	sum := sha256.Sum256([]byte("mps-video"))
	sha := hex.EncodeToString(sum[:])

	var seen cloudsync.ImportBlobRequest
	svc, dlHits, putHits, fallbackURL, syncURL := newImportCloudSpaceTestService(t, func(w http.ResponseWriter, _ *http.Request, req cloudsync.ImportBlobRequest) {
		seen = req
		_ = json.NewEncoder(w).Encode(map[string]any{
			"success": true,
			"data": cloudsync.ImportBlobResponse{
				SHA256:     sha,
				ObjectKey:  "sync/blobs/v1/u1/" + sha[:2] + "/" + sha,
				SizeBytes:  1024,
				MimeType:   "video/mp4",
				Width:      1280,
				Height:     720,
				DurationMs: 5000,
			},
		})
	})

	ctx := testCredCtx(syncURL)
	res, err := svc.AdoptMPSOutputArtifact(ctx, "u1", "video", "mjob_123", "sync/mps-out/v1/u1/mjob_123/out.mp4", fallbackURL, "out.mp4", "task1:0", 10<<20, 0, 0, 0)
	if err != nil {
		t.Fatalf("AdoptMPSOutputArtifact failed: %v", err)
	}
	if seen.SourceType != "mps_output" || seen.JobID != "mjob_123" || seen.ObjectKey != "sync/mps-out/v1/u1/mjob_123/out.mp4" {
		t.Fatalf("unexpected import request: %+v", seen)
	}
	if res.ETag != sha || res.Width != 1280 || res.Height != 720 || res.DurationMs != 5000 || res.Status != model.ResourceStatusReady {
		t.Fatalf("unexpected resource: %+v", res)
	}
	if dlHits.Load() != 0 || putHits.Load() != 0 {
		t.Fatalf("expected 0 proxy downloads/puts, got dl=%d put=%d", dlHits.Load(), putHits.Load())
	}

	gotSHA, err := svc.AdoptMPSOutputBlob(ctx, "u1", "mjob_123", "sync/mps-out/v1/u1/mjob_123/pb.mp4", fallbackURL, "pb.mp4", 10<<20)
	if err != nil || gotSHA != sha {
		t.Fatalf("AdoptMPSOutputBlob failed: sha=%q err=%v", gotSHA, err)
	}
	if dlHits.Load() != 0 || putHits.Load() != 0 {
		t.Fatalf("expected 0 proxy downloads/puts after blob adopt, got dl=%d put=%d", dlHits.Load(), putHits.Load())
	}
}

func TestAdoptRemoteArtifactZeroProxyAndFallbackRules(t *testing.T) {
	sum := sha256.Sum256([]byte("gen-img"))
	sha := hex.EncodeToString(sum[:])

	// 1. Server-side import succeeds -> 0 download, 0 PUT.
	svc, dlHits, putHits, artifactURL, syncURL := newImportCloudSpaceTestService(t, func(w http.ResponseWriter, _ *http.Request, req cloudsync.ImportBlobRequest) {
		if req.SourceType != "remote_url" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"success": true,
			"data": cloudsync.ImportBlobResponse{
				SHA256:    sha,
				ObjectKey: "sync/blobs/v1/u1/" + sha[:2] + "/" + sha,
				SizeBytes: 2048,
				MimeType:  "image/png",
				Width:     512,
				Height:    512,
			},
		})
	})
	ctx := testCredCtx(syncURL)
	res, err := svc.AdoptRemoteArtifact(ctx, "u1", "image", artifactURL, "gen.png", "gen1:0", 10<<20, 0, 0, 0)
	if err != nil || res.ETag != sha || res.Width != 512 {
		t.Fatalf("zero-proxy remote_url adopt failed: res=%+v err=%v", res, err)
	}
	if dlHits.Load() != 0 || putHits.Load() != 0 {
		t.Fatalf("expected 0 downloads/puts, got dl=%d put=%d", dlHits.Load(), putHits.Load())
	}

	// 2. Hard errors (413 quota exceeded, 402 expired, 403 forbidden) MUST NOT fall back to download.
	for _, status := range []int{http.StatusRequestEntityTooLarge, http.StatusPaymentRequired, http.StatusForbidden} {
		svcHard, dlHard, putHard, urlHard, syncHard := newImportCloudSpaceTestService(t, func(w http.ResponseWriter, _ *http.Request, _ cloudsync.ImportBlobRequest) {
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": false,
				"code":    "sync_quota_exceeded",
				"message": "quota error",
			})
		})
		if _, err := svcHard.AdoptRemoteArtifact(testCredCtx(syncHard), "u1", "image", urlHard, "gen.png", "hard:0", 10<<20, 0, 0, 0); err == nil {
			t.Fatalf("expected hard error for HTTP %d", status)
		}
		if dlHard.Load() != 0 || putHard.Load() != 0 {
			t.Fatalf("HTTP %d must NOT trigger fallback download/put (dl=%d put=%d)", status, dlHard.Load(), putHard.Load())
		}
	}

	// 3. Explicit fallback error (422 sync_import_source_unsupported / 501 / 404) triggers legacy download path.
	for _, tc := range []struct {
		status int
		code   string
	}{
		{http.StatusUnprocessableEntity, cloudsync.ReasonImportSourceUnsupported},
		{http.StatusNotImplemented, cloudsync.ReasonImportUnavailable},
		{http.StatusNotFound, "not_found"},
	} {
		svcFb, dlFb, _, urlFb, syncFb := newImportCloudSpaceTestService(t, func(w http.ResponseWriter, _ *http.Request, _ cloudsync.ImportBlobRequest) {
			w.WriteHeader(tc.status)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"success": false,
				"code":    tc.code,
				"message": "fallback",
			})
		})
		_, _ = svcFb.AdoptRemoteArtifact(testCredCtx(syncFb), "u1", "image", urlFb, "gen.png", "fb:0", 10<<20, 0, 0, 0)
		if dlFb.Load() == 0 {
			t.Fatalf("expected fallback download for HTTP %d (%s)", tc.status, tc.code)
		}
	}
}
