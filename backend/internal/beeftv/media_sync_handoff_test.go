package beeftv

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
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestUploadReferenceSyncBlobZeroDownloadAndCacheDedupe(t *testing.T) {
	pngData := testPNGBytes(t, 12, 34, 56)
	sum := sha256.Sum256(pngData)
	sha := hex.EncodeToString(sum[:])

	var handoffCalls, openCalls, uploadCalls atomic.Int32
	var seenTeamHeader string
	var seenBody SyncBlobUploadRequest
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v1/media/uploads/from-sync-blob":
			handoffCalls.Add(1)
			seenTeamHeader = r.Header.Get(TeamIDHeader)
			if err := json.NewDecoder(r.Body).Decode(&seenBody); err != nil {
				http.Error(w, "bad json", http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(UploadedMedia{
				URL:       srv.URL + "/v1/media/refs/opaque.k1.sig",
				Kind:      seenBody.Kind,
				Mime:      seenBody.Mime,
				Bytes:     seenBody.Bytes,
				SHA256:    seenBody.SHA256,
				ExpiresAt: time.Now().UTC().Add(24 * time.Hour),
			})
		case r.URL.Path == "/v1/media/uploads":
			uploadCalls.Add(1)
			w.WriteHeader(http.StatusInternalServerError)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	var notified UploadedMedia
	client := &MediaClient{
		BaseURL:       srv.URL,
		APIKey:        "sk-test",
		TeamID:        "team_alpha",
		AllowHTTPTest: true,
		UploadCache:   NewUploadCache(64, 30*time.Minute),
		ResolveSyncBlob: func(_ context.Context, key string) (SyncBlobSource, bool) {
			if key != "resource:r1" {
				return SyncBlobSource{}, false
			}
			return SyncBlobSource{SHA256: sha, Bytes: int64(len(pngData)), Mime: "image/png"}, true
		},
		Open: func(context.Context, string) (io.ReadCloser, string, int64, error) {
			openCalls.Add(1)
			return nil, "", 0, errors.New("Open must not be called")
		},
		ReferenceUploaded: func(_ LocalMediaReference, u UploadedMedia) {
			notified = u
		},
	}

	ref := LocalMediaReference{
		MediaReference: MediaReference{Kind: "image", Role: "first_frame"},
		StorageKey:     "resource:r1",
		MIME:           "image/png",
		MaxBytes:       10 << 20,
	}
	gotURL, err := client.UploadReference(context.Background(), ref)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !strings.HasSuffix(gotURL, "/v1/media/refs/opaque.k1.sig") {
		t.Fatalf("unexpected url: %s", gotURL)
	}
	if handoffCalls.Load() != 1 || openCalls.Load() != 0 || uploadCalls.Load() != 0 {
		t.Fatalf("unexpected call counts handoff=%d open=%d upload=%d", handoffCalls.Load(), openCalls.Load(), uploadCalls.Load())
	}
	if seenTeamHeader != "team_alpha" || seenBody.SHA256 != sha || seenBody.Bytes != int64(len(pngData)) {
		t.Fatalf("unexpected request team=%q body=%+v", seenTeamHeader, seenBody)
	}
	if notified.URL != gotURL {
		t.Fatalf("ReferenceUploaded not invoked with minted URL")
	}

	// Second call hits UploadCache with zero extra network or Open calls.
	gotURL2, err := client.UploadReference(context.Background(), ref)
	if err != nil {
		t.Fatalf("second call failed: %v", err)
	}
	if gotURL2 != gotURL || handoffCalls.Load() != 1 || openCalls.Load() != 0 {
		t.Fatalf("expected cache hit url=%s handoff=%d open=%d", gotURL2, handoffCalls.Load(), openCalls.Load())
	}
}

func TestUploadReferenceSyncBlobFallbackAndStrictErrors(t *testing.T) {
	pngData := testPNGBytes(t, 90, 20, 40)
	sum := sha256.Sum256(pngData)
	sha := hex.EncodeToString(sum[:])

	fallbackStatuses := []struct {
		name   string
		status int
		code   string
	}{
		{"404-legacy", http.StatusNotFound, "not_found"},
		{"404-missing", http.StatusNotFound, "sync_blob_not_found"},
		{"405", http.StatusMethodNotAllowed, "method_not_allowed"},
		{"501", http.StatusNotImplemented, "not_implemented"},
		{"503-deterministic", http.StatusServiceUnavailable, "sync_handoff_unavailable"},
	}

	for _, tc := range fallbackStatuses {
		t.Run("fallback-"+tc.name, func(t *testing.T) {
			var handoffCalls, openCalls, createCalls, putCalls, completeCalls atomic.Int32
			var srv *httptest.Server
			srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/v1/media/uploads/from-sync-blob":
					handoffCalls.Add(1)
					w.WriteHeader(tc.status)
					_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": tc.code, "message": "fallback"}})
				case "/v1/media/uploads":
					createCalls.Add(1)
					_ = json.NewEncoder(w).Encode(UploadSession{UploadURL: srv.URL + "/put", UploadMethod: http.MethodPut, Ticket: "t1"})
				case "/put":
					putCalls.Add(1)
					_, _ = io.Copy(io.Discard, r.Body)
					w.WriteHeader(http.StatusOK)
				case "/v1/media/uploads/complete":
					completeCalls.Add(1)
					_ = json.NewEncoder(w).Encode(UploadedMedia{URL: srv.URL + "/v1/media/refs/fallback", Kind: "image", Mime: "image/png", Bytes: int64(len(pngData)), SHA256: sha})
				}
			}))
			defer srv.Close()

			client := &MediaClient{
				BaseURL:       srv.URL,
				APIKey:        "sk-test",
				AllowHTTPTest: true,
				UploadCache:   NewUploadCache(64, 30*time.Minute),
				ResolveSyncBlob: func(context.Context, string) (SyncBlobSource, bool) {
					return SyncBlobSource{SHA256: sha, Bytes: int64(len(pngData)), Mime: "image/png"}, true
				},
				Open: func(context.Context, string) (io.ReadCloser, string, int64, error) {
					openCalls.Add(1)
					return io.NopCloser(bytes.NewReader(pngData)), "image/png", int64(len(pngData)), nil
				},
			}
			ref := LocalMediaReference{
				MediaReference: MediaReference{Kind: "image", Role: "first_frame"},
				StorageKey:     "resource:r1",
			}
			gotURL, err := client.UploadReference(context.Background(), ref)
			if err != nil {
				t.Fatalf("expected fallback success, got %v", err)
			}
			if !strings.HasSuffix(gotURL, "/v1/media/refs/fallback") {
				t.Fatalf("unexpected fallback url: %s", gotURL)
			}
			if openCalls.Load() != 1 || createCalls.Load() != 1 || putCalls.Load() != 1 || completeCalls.Load() != 1 {
				t.Fatalf("expected direct upload fallback open=%d create=%d put=%d complete=%d", openCalls.Load(), createCalls.Load(), putCalls.Load(), completeCalls.Load())
			}
			if tc.code == "sync_handoff_unavailable" && handoffCalls.Load() != 1 {
				t.Fatalf("expected zero retries on deterministic 503 sync_handoff_unavailable, got %d", handoffCalls.Load())
			}
			// Subsequent call hits the shared UploadCache with zero extra handoff or Open calls.
			prevHandoff := handoffCalls.Load()
			gotURL2, err := client.UploadReference(context.Background(), ref)
			if err != nil || gotURL2 != gotURL || handoffCalls.Load() != prevHandoff || openCalls.Load() != 1 {
				t.Fatalf("expected cached fallback hit url2=%s err=%v handoff=%d->%d open=%d", gotURL2, err, prevHandoff, handoffCalls.Load(), openCalls.Load())
			}
		})
	}

	for _, status := range []int{http.StatusBadRequest, http.StatusUnauthorized, http.StatusPaymentRequired, http.StatusForbidden, http.StatusTooManyRequests} {
		t.Run("no-fallback-"+http.StatusText(status), func(t *testing.T) {
			var openCalls atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/v1/media/uploads/from-sync-blob" {
					w.Header().Set("Retry-After", "120")
					w.WriteHeader(status)
					_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": "rejected", "message": "denied"}})
					return
				}
				w.WriteHeader(http.StatusInternalServerError)
			}))
			defer srv.Close()

			client := &MediaClient{
				BaseURL:       srv.URL,
				APIKey:        "sk-test",
				AllowHTTPTest: true,
				ResolveSyncBlob: func(context.Context, string) (SyncBlobSource, bool) {
					return SyncBlobSource{SHA256: sha, Bytes: int64(len(pngData)), Mime: "image/png"}, true
				},
				Open: func(context.Context, string) (io.ReadCloser, string, int64, error) {
					openCalls.Add(1)
					return io.NopCloser(bytes.NewReader(pngData)), "image/png", int64(len(pngData)), nil
				},
			}
			_, err := client.UploadReference(context.Background(), LocalMediaReference{
				MediaReference: MediaReference{Kind: "image", Role: "first_frame"},
				StorageKey:     "resource:r1",
			})
			if err == nil {
				t.Fatalf("expected error for HTTP %d", status)
			}
			if openCalls.Load() != 0 {
				t.Fatalf("must not fall back to Open for HTTP %d", status)
			}
		})
	}
}

func TestUploadReferenceSyncBlobSkipsTranscodableAndHonorsValidation(t *testing.T) {
	pngData := testPNGBytes(t, 1, 2, 3)
	sum := sha256.Sum256(pngData)
	sha := hex.EncodeToString(sum[:])

	// 1. Transcodable formats (image/avif, audio/ogg, video/webm, video/x-matroska) skip fast-path.
	for _, tc := range []struct {
		kind string
		mime string
	}{
		{"image", "image/avif"},
		{"audio", "audio/ogg"},
		{"video", "video/webm"},
		{"video", "video/x-matroska"},
	} {
		var handoffCalls, openCalls atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/v1/media/uploads/from-sync-blob" {
				handoffCalls.Add(1)
			}
			w.WriteHeader(http.StatusInternalServerError)
		}))
		client := &MediaClient{
			BaseURL:       srv.URL,
			APIKey:        "sk-test",
			AllowHTTPTest: true,
			ResolveSyncBlob: func(context.Context, string) (SyncBlobSource, bool) {
				return SyncBlobSource{SHA256: sha, Bytes: 128, Mime: tc.mime}, true
			},
			Open: func(context.Context, string) (io.ReadCloser, string, int64, error) {
				openCalls.Add(1)
				return nil, tc.mime, 128, errors.New("stop-after-open")
			},
		}
		_, _ = client.UploadReference(context.Background(), LocalMediaReference{
			MediaReference: MediaReference{Kind: tc.kind},
			StorageKey:     "resource:r1",
		})
		srv.Close()
		if handoffCalls.Load() != 0 || openCalls.Load() != 1 {
			t.Fatalf("%s/%s expected skip fast-path handoff=%d open=%d", tc.kind, tc.mime, handoffCalls.Load(), openCalls.Load())
		}
	}

	// 2. ErrSyncBlobNeedsLocalProbe falls back to Open + InspectReference.
	var inspectCalls, openCalls, handoffCalls atomic.Int32
	client := &MediaClient{
		BaseURL:       "http://127.0.0.1:1",
		APIKey:        "sk-test",
		AllowHTTPTest: true,
		ResolveSyncBlob: func(context.Context, string) (SyncBlobSource, bool) {
			return SyncBlobSource{SHA256: sha, Bytes: int64(len(pngData)), Mime: "image/png"}, true
		},
		ValidateSyncBlob: func(context.Context, LocalMediaReference, int64, string) error {
			return ErrSyncBlobNeedsLocalProbe
		},
		InspectReference: func(context.Context, LocalMediaReference, io.ReaderAt, int64, string) error {
			inspectCalls.Add(1)
			return errors.New("stop-after-inspect")
		},
		Open: func(context.Context, string) (io.ReadCloser, string, int64, error) {
			openCalls.Add(1)
			return io.NopCloser(bytes.NewReader(pngData)), "image/png", int64(len(pngData)), nil
		},
	}
	_, _ = client.UploadReference(context.Background(), LocalMediaReference{
		MediaReference: MediaReference{Kind: "image"},
		StorageKey:     "resource:r1",
	})
	if openCalls.Load() != 1 || inspectCalls.Load() != 1 {
		t.Fatalf("expected ErrSyncBlobNeedsLocalProbe to fall back to Open+Inspect, open=%d inspect=%d", openCalls.Load(), inspectCalls.Load())
	}

	// 3. Real validation error stops immediately before Open or network.
	openCalls.Store(0)
	client.ValidateSyncBlob = func(context.Context, LocalMediaReference, int64, string) error {
		return errors.New("invalid dimensions")
	}
	_, err := client.UploadReference(context.Background(), LocalMediaReference{
		MediaReference: MediaReference{Kind: "image"},
		StorageKey:     "resource:r1",
	})
	if err == nil || openCalls.Load() != 0 || handoffCalls.Load() != 0 {
		t.Fatalf("expected immediate validation failure err=%v open=%d", err, openCalls.Load())
	}

	// 4. MaxBytes exceeded stops immediately before Open or network.
	client.ValidateSyncBlob = nil
	_, err = client.UploadReference(context.Background(), LocalMediaReference{
		MediaReference: MediaReference{Kind: "image"},
		StorageKey:     "resource:r1",
		MaxBytes:       int64(len(pngData)) - 1,
	})
	if err == nil || openCalls.Load() != 0 {
		t.Fatalf("expected MaxBytes rejection err=%v open=%d", err, openCalls.Load())
	}
}

func TestSyncBlobHandoff503DoesNotPoisonConcurrentFallbackUpload(t *testing.T) {
	pngData := testPNGBytes(t, 44, 88, 132)
	sum := sha256.Sum256(pngData)
	sha := hex.EncodeToString(sum[:])

	handoffStarted := make(chan struct{})
	releaseHandoff := make(chan struct{})
	fallbackStarted := make(chan struct{})
	var handoffCalls atomic.Int32
	var fallbackCalls atomic.Int32
	var validateCalls atomic.Int32
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/media/uploads/from-sync-blob":
			handoffCalls.Add(1)
			close(handoffStarted)
			<-releaseHandoff
			w.WriteHeader(http.StatusServiceUnavailable)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"error": map[string]any{"code": "sync_handoff_unavailable", "message": "cross region"},
			})
		case "/v1/media/uploads":
			if fallbackCalls.Add(1) == 1 {
				close(fallbackStarted)
			}
			_ = json.NewEncoder(w).Encode(UploadSession{UploadURL: srv.URL + "/put", UploadMethod: http.MethodPut, Ticket: "t1"})
		case "/put":
			_, _ = io.Copy(io.Discard, r.Body)
			w.WriteHeader(http.StatusOK)
		case "/v1/media/uploads/complete":
			_ = json.NewEncoder(w).Encode(UploadedMedia{
				URL:    srv.URL + "/v1/media/refs/fallback-ok",
				Kind:   "image",
				Mime:   "image/png",
				Bytes:  int64(len(pngData)),
				SHA256: sha,
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client := &MediaClient{
		BaseURL:       srv.URL,
		APIKey:        "sk-test",
		AllowHTTPTest: true,
		UploadCache:   NewUploadCache(64, 30*time.Minute),
		ResolveSyncBlob: func(context.Context, string) (SyncBlobSource, bool) {
			return SyncBlobSource{SHA256: sha, Bytes: int64(len(pngData)), Mime: "image/png"}, true
		},
		ValidateSyncBlob: func(context.Context, LocalMediaReference, int64, string) error {
			// Call #2 skips handoff and goes straight into direct upload (inflight)
			// while call #1 is still blocked inside handoffInflight.
			if validateCalls.Add(1) == 2 {
				return ErrSyncBlobNeedsLocalProbe
			}
			return nil
		},
		Open: func(context.Context, string) (io.ReadCloser, string, int64, error) {
			return io.NopCloser(bytes.NewReader(pngData)), "image/png", int64(len(pngData)), nil
		},
	}

	ref := LocalMediaReference{
		MediaReference: MediaReference{Kind: "image", Role: "reference"},
		StorageKey:     "resource:anchor1",
		MIME:           "image/png",
		MaxBytes:       10 << 20,
	}

	type res struct {
		url string
		err error
	}
	ch1 := make(chan res, 1)
	ch2 := make(chan res, 1)
	go func() {
		u, e := client.UploadReference(context.Background(), ref)
		ch1 <- res{u, e}
	}()
	<-handoffStarted
	go func() {
		u, e := client.UploadReference(context.Background(), ref)
		ch2 <- res{u, e}
	}()
	// Direct upload MUST complete while handoff is still blocked; on the buggy
	// shared-map implementation this deadlocks waiting for releaseHandoff.
	select {
	case <-fallbackStarted:
	case <-time.After(2 * time.Second):
		close(releaseHandoff)
		t.Fatal("direct fallback upload was blocked by in-flight sync-blob handoff")
	}
	r2 := <-ch2
	close(releaseHandoff)
	r1 := <-ch1
	if r1.err != nil || r2.err != nil {
		t.Fatalf("expected both concurrent callers to succeed without 503 poisoning: r1=%+v r2=%+v", r1, r2)
	}
	wantSuffix := "/v1/media/refs/fallback-ok"
	if !strings.HasSuffix(r1.url, wantSuffix) || !strings.HasSuffix(r2.url, wantSuffix) {
		t.Fatalf("unexpected urls r1=%q r2=%q", r1.url, r2.url)
	}
	if handoffCalls.Load() != 1 || fallbackCalls.Load() != 1 {
		t.Fatalf("expected handoff=1 fallback=1, got handoff=%d fallback=%d", handoffCalls.Load(), fallbackCalls.Load())
	}
}
