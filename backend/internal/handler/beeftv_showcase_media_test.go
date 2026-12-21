package handler

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/kernel"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

func TestValidateShowcaseMediaURL(t *testing.T) {
	ctx := context.Background()

	staticAllowed := []string{
		"https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/static/showcase/v1/viral-character-swap.mp4",
		"https://cdn.beeftv.cn/showcase/demo.mp4",
		"https://beeftv.cn/showcase/demo.webp",
		"https://media.beeftv.app/showcase/demo.mp4",
	}
	for _, raw := range staticAllowed {
		parsed, err := url.Parse(raw)
		if err != nil || !isAllowedStaticShowcaseURL(parsed) {
			t.Fatalf("expected static allowlist acceptance for %q (err=%v)", raw, err)
		}
	}

	staticRejected := []string{
		"http://beeftv.cn/showcase/demo.mp4",
		"https://example.com/demo.mp4",
		"https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/private/user/demo.mp4",
		"https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/static/showcase/../private/demo.mp4",
		"https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/static/showcase/%2e%2e/private/demo.mp4",
		"https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/static/showcase/%5cprivate/demo.mp4",
		"https://beeftv.cn:8443/showcase/demo.mp4",
	}
	for _, raw := range staticRejected {
		parsed, err := url.Parse(raw)
		if err == nil && isAllowedStaticShowcaseURL(parsed) {
			t.Fatalf("expected static allowlist rejection for %q", raw)
		}
	}

	if _, err := validateShowcaseMediaURL(ctx, "http://beeftv.cn/showcase/demo.mp4", nil); err == nil {
		t.Fatal("expected HTTP showcase URL rejection")
	}
	if _, err := validateShowcaseMediaURL(ctx, "https://127.0.0.1/static/showcase/demo.mp4", nil); err == nil {
		t.Fatal("expected loopback IP showcase URL rejection")
	}
	if _, err := validateShowcaseMediaURL(ctx, "https://example.com/demo.mp4", nil); err == nil {
		t.Fatal("expected arbitrary third-party host rejection")
	}

	if !isAllowedShowcaseMIME("image", "image/webp") || isAllowedShowcaseMIME("image", "image/svg+xml") {
		t.Fatal("image MIME allowlist must allow webp and reject svg")
	}
	if !isAllowedShowcaseMIME("video", "video/mp4") || isAllowedShowcaseMIME("video", "text/html") {
		t.Fatal("video MIME allowlist must allow mp4 and reject text/html")
	}

	bundleAllowed := []string{
		"https://cdn.beeftv.cn/static/showcase/templates/director3d-titan-45s.zip",
		"https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/static/showcase/templates/director3d-moto-8s.zip",
	}
	for _, raw := range bundleAllowed {
		parsed, err := url.Parse(raw)
		if err != nil || !beeftv.IsAllowedShowcaseTemplateBundleURL(parsed) {
			t.Fatalf("expected template bundle allowlist acceptance for %q (err=%v)", raw, err)
		}
	}
	bundleRejected := []string{
		"https://beeftv.cn/api/v1/secret.zip",
		"https://beeftv.cn/static/showcase/templates/demo.zip",
		"https://media.beeftv.app/static/showcase/templates/demo.zip",
		"https://cdn.beeftv.cn/static/showcase/v2/director3d-titan-45s.mp4",
		"https://cdn.beeftv.cn/static/showcase/templates/not-a-zip.mp4",
		"https://cdn.beeftv.cn/static/showcase/templates/../private/secret.zip",
		"https://cdn.beeftv.cn/static/showcase/templates/%2e%2e/secret.zip",
		"https://evil.example.com/static/showcase/templates/demo.zip",
	}
	for _, raw := range bundleRejected {
		parsed, err := url.Parse(raw)
		if err == nil && beeftv.IsAllowedShowcaseTemplateBundleURL(parsed) {
			t.Fatalf("expected template bundle allowlist rejection for %q", raw)
		}
	}
}

func TestBeefTVShowcaseMediaImportStoresLocalResourceAndDeduplicates(t *testing.T) {
	gin.SetMode(gin.TestMode)
	dir := t.TempDir()
	db, err := gorm.Open(sqlite.Open(filepath.Join(dir, "test.db")), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatalf("migrate db: %v", err)
	}
	svc := app.NewLocal(repository.New(db), dir)
	if _, err := svc.LocalWorkspaceOwner(); err != nil {
		t.Fatalf("local workspace owner: %v", err)
	}

	router := gin.New()
	router.Use(RuntimeDependenciesMiddleware(RuntimeDependencies{RequestCoordinator: &stubRequestCoordinator{allowed: true}}))
	api := router.Group("/api")
	downloads := 0
	importer := showcaseMediaImporter{
		validateURL: func(_ context.Context, rawURL string, _ *beeftv.Service) (*url.URL, error) {
			return url.Parse(rawURL)
		},
		download: func(_ context.Context, parsed *url.URL, _ *beeftv.Service) (*http.Response, error) {
			downloads++
			if parsed.Path == "/static/showcase/v1/evil.svg" {
				svg := []byte("<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>")
				return &http.Response{
					StatusCode:    http.StatusOK,
					ContentLength: int64(len(svg)),
					Header:        http.Header{"Content-Type": []string{"image/svg+xml"}},
					Body:          io.NopCloser(bytes.NewReader(svg)),
				}, nil
			}
			payload := []byte("\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom")
			if parsed.Path == "/static/showcase/v1/second.mp4" {
				payload = []byte("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2")
			}
			return &http.Response{
				StatusCode:    http.StatusOK,
				ContentLength: int64(len(payload)),
				Header:        http.Header{"Content-Type": []string{"video/mp4"}},
				Body:          io.NopCloser(bytes.NewReader(payload)),
			}, nil
		},
	}
	registerBeefTVShowcaseMediaRoutesWithImporter(api, svc, svc.ResourceService(), svc, importer)

	doImport := func(mediaURL, idem string) model.Resource {
		body, _ := json.Marshal(map[string]string{
			"url":  mediaURL,
			"kind": "video",
		})
		req := httptest.NewRequest(http.MethodPost, "/api/beeftv/showcase/import-media", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if idem != "" {
			req.Header.Set("X-Idempotency-Key", idem)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d: %s", rec.Code, rec.Body.String())
		}
		var parsed struct {
			Code int `json:"code"`
			Data struct {
				Resource model.Resource `json:"resource"`
			} `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &parsed); err != nil {
			t.Fatalf("unmarshal response: %v", err)
		}
		if parsed.Code != 0 || parsed.Data.Resource.ID == "" || parsed.Data.Resource.Status != model.ResourceStatusReady {
			t.Fatalf("unexpected resource response: %+v", parsed)
		}
		return parsed.Data.Resource
	}

	urlOne := "https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/static/showcase/v1/viral-character-swap.mp4"
	urlTwo := "https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/static/showcase/v1/second.mp4"

	first := doImport(urlOne, "showcase-ref:showcase-viral-character-swap")
	second := doImport(urlOne, "showcase-ref:showcase-viral-character-swap")
	if first.ID != second.ID {
		t.Fatalf("expected deduplicated resource ID for same idempotency key & URL, got %q != %q", first.ID, second.ID)
	}
	distinct := doImport(urlTwo, "showcase-ref:showcase-viral-character-swap")
	if distinct.ID == first.ID {
		t.Fatalf("expected distinct resource ID for different URL sharing client idempotency key, got same ID %q", distinct.ID)
	}
	if downloads != 3 {
		t.Fatalf("unexpected download count %d", downloads)
	}

	// Reject SVG payload
	svgBody, _ := json.Marshal(map[string]string{
		"url":  "https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/static/showcase/v1/evil.svg",
		"kind": "image",
	})
	svgReq := httptest.NewRequest(http.MethodPost, "/api/beeftv/showcase/import-media", bytes.NewReader(svgBody))
	svgReq.Header.Set("Content-Type", "application/json")
	svgRec := httptest.NewRecorder()
	router.ServeHTTP(svgRec, svgReq)
	if svgRec.Code == http.StatusOK {
		t.Fatalf("expected SVG showcase import to be rejected, got 200 OK: %s", svgRec.Body.String())
	}

	// Reject invalid kind
	badBody, _ := json.Marshal(map[string]string{
		"url":  urlOne,
		"kind": "executable",
	})
	badReq := httptest.NewRequest(http.MethodPost, "/api/beeftv/showcase/import-media", bytes.NewReader(badBody))
	badReq.Header.Set("Content-Type", "application/json")
	badRec := httptest.NewRecorder()
	router.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on invalid kind, got %d: %s", badRec.Code, badRec.Body.String())
	}
}

func buildTestZipBytes(t *testing.T, entries map[string][]byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range entries {
		w, err := zw.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
		if err != nil {
			t.Fatalf("zip create %s: %v", name, err)
		}
		if _, err := w.Write(content); err != nil {
			t.Fatalf("zip write %s: %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("zip close: %v", err)
	}
	return buf.Bytes()
}

func TestBeefTVShowcaseFetchBundleValidatesZipAndLimits(t *testing.T) {
	gin.SetMode(gin.TestMode)
	dir := t.TempDir()
	db, err := gorm.Open(sqlite.Open(filepath.Join(dir, "bundle.db")), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatalf("migrate db: %v", err)
	}
	svc := app.NewLocal(repository.New(db), dir)
	if _, err := svc.LocalWorkspaceOwner(); err != nil {
		t.Fatalf("local workspace owner: %v", err)
	}

	router := gin.New()
	router.Use(RuntimeDependenciesMiddleware(RuntimeDependencies{RequestCoordinator: &stubRequestCoordinator{allowed: true}}))
	api := router.Group("/api")

	validZipBytes := buildTestZipBytes(t, map[string][]byte{
		"projects.json": []byte(`{"app":"infinite-canvas","version":4,"projects":[]}`),
	})
	missingProjectsZip := buildTestZipBytes(t, map[string][]byte{
		"other.txt": []byte("hello"),
	})
	truncatedZipBytes := []byte("PK\x03\x04\x14\x00\x00\x00truncated")
	oversizeZipBytes := buildTestZipBytes(t, map[string][]byte{
		"projects.json": bytes.Repeat([]byte("a"), 2048),
	})

	downloads := 0
	importer := showcaseMediaImporter{
		validateBundleURL: func(_ context.Context, rawURL string, _ *beeftv.Service) (*url.URL, error) {
			parsed, parseErr := url.Parse(rawURL)
			if parseErr != nil || !beeftv.IsAllowedShowcaseTemplateBundleURL(parsed) {
				return nil, kernel.BadAuthRequest("仅支持下载官方精选案例的同款画布包链接")
			}
			return parsed, nil
		},
		downloadBundle: func(_ context.Context, parsed *url.URL, _ *beeftv.Service) (*http.Response, error) {
			downloads++
			switch parsed.Path {
			case "/static/showcase/templates/director3d-titan-45s.zip":
				return &http.Response{
					StatusCode:    http.StatusOK,
					ContentLength: int64(len(validZipBytes)),
					Header:        http.Header{"Content-Type": []string{"application/zip"}},
					Body:          io.NopCloser(bytes.NewReader(validZipBytes)),
				}, nil
			case "/static/showcase/templates/missing-projects.zip":
				return &http.Response{
					StatusCode:    http.StatusOK,
					ContentLength: int64(len(missingProjectsZip)),
					Header:        http.Header{"Content-Type": []string{"application/zip"}},
					Body:          io.NopCloser(bytes.NewReader(missingProjectsZip)),
				}, nil
			case "/static/showcase/templates/truncated.zip":
				return &http.Response{
					StatusCode:    http.StatusOK,
					ContentLength: int64(len(truncatedZipBytes)),
					Header:        http.Header{"Content-Type": []string{"application/zip"}},
					Body:          io.NopCloser(bytes.NewReader(truncatedZipBytes)),
				}, nil
			case "/static/showcase/templates/not-a-zip.zip":
				html := []byte("<html><body>oops</body></html>")
				return &http.Response{
					StatusCode:    http.StatusOK,
					ContentLength: int64(len(html)),
					Header:        http.Header{"Content-Type": []string{"application/octet-stream"}},
					Body:          io.NopCloser(bytes.NewReader(html)),
				}, nil
			case "/static/showcase/templates/too-large-chunked.zip":
				return &http.Response{
					StatusCode:    http.StatusOK,
					ContentLength: -1,
					Header:        http.Header{"Content-Type": []string{"application/zip"}},
					Body:          io.NopCloser(bytes.NewReader(oversizeZipBytes)),
				}, nil
			default:
				return &http.Response{
					StatusCode: http.StatusNotFound,
					Header:     http.Header{},
					Body:       io.NopCloser(bytes.NewReader(nil)),
				}, nil
			}
		},
		bundleMaxBytes: 512,
	}
	registerBeefTVShowcaseMediaRoutesWithImporter(api, svc, svc.ResourceService(), svc, importer)

	postBundle := func(targetURL string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"url": targetURL})
		req := httptest.NewRequest(http.MethodPost, "/api/beeftv/showcase/fetch-bundle", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}

	okRec := postBundle("https://cdn.beeftv.cn/static/showcase/templates/director3d-titan-45s.zip")
	if okRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK for valid bundle, got %d: %s", okRec.Code, okRec.Body.String())
	}
	if !bytes.Equal(okRec.Body.Bytes(), validZipBytes) {
		t.Fatalf("expected exact ZIP payload")
	}
	if gotCT := okRec.Header().Get("Content-Type"); gotCT != "application/zip" {
		t.Fatalf("expected application/zip Content-Type, got %q", gotCT)
	}
	if gotCD := okRec.Header().Get("Content-Disposition"); gotCD != `attachment; filename="director3d-titan-45s.zip"` {
		t.Fatalf("unexpected Content-Disposition: %q", gotCD)
	}

	if rec := postBundle("https://cdn.beeftv.cn/static/showcase/templates/missing-projects.zip"); rec.Code != http.StatusBadGateway {
		t.Fatalf("expected 502 for ZIP without projects.json, got %d", rec.Code)
	}
	if rec := postBundle("https://cdn.beeftv.cn/static/showcase/templates/truncated.zip"); rec.Code != http.StatusBadGateway {
		t.Fatalf("expected 502 for truncated ZIP, got %d", rec.Code)
	}
	if rec := postBundle("https://cdn.beeftv.cn/static/showcase/templates/not-a-zip.zip"); rec.Code != http.StatusBadGateway {
		t.Fatalf("expected 502 for non-ZIP payload, got %d", rec.Code)
	}
	if rec := postBundle("https://cdn.beeftv.cn/static/showcase/templates/too-large-chunked.zip"); rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on chunked oversize bundle, got %d: %s", rec.Code, rec.Body.String())
	}

	downloadsBeforeReject := downloads
	for _, badURL := range []string{
		"https://evil.example.com/payload.zip",
		"https://beeftv.cn/api/v1/secret.zip",
		"https://cdn.beeftv.cn/static/showcase/v2/director3d-titan-45s.mp4",
	} {
		if rec := postBundle(badURL); rec.Code == http.StatusOK {
			t.Fatalf("expected rejection for %q, got 200 OK", badURL)
		}
	}
	if downloads != downloadsBeforeReject {
		t.Fatalf("rejected URLs must fail before any outbound download (delta=%d)", downloads-downloadsBeforeReject)
	}
}
