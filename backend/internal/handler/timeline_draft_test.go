package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/repository"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestTimelineDraftRoutesTargetsAndExportValidation(t *testing.T) {
	gin.SetMode(gin.TestMode)
	prevWeb := operations.IsWebMode()
	operations.SetWebMode(false)
	t.Cleanup(func() { operations.SetWebMode(prevWeb) })

	fakeHome := t.TempDir()
	t.Setenv("HOME", fakeHome)

	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	svc := app.NewLocal(repository.New(db), dir)
	t.Cleanup(func() { _ = svc.Close() })
	owner, err := svc.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}

	router := gin.New()
	RegisterTimelineDraftRoutes(router.Group("/api"), svc, svc, svc.CanvasService(), svc.ResourceService())

	// 1. GET /api/timeline/draft-targets returns 200 with targets on desktop
	req := httptest.NewRequest(http.MethodGet, "/api/timeline/draft-targets", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("draft-targets status=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Data struct {
			Targets         []map[string]any `json:"targets"`
			WebModeDisabled bool             `json:"webModeDisabled"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Data.WebModeDisabled || len(resp.Data.Targets) != 2 {
		t.Fatalf("unexpected draft-targets response: %s", rec.Body.String())
	}
	if _, hasRunning := resp.Data.Targets[0]["running"]; hasRunning {
		t.Fatalf("expected unused running field removed from draft target: %#v", resp.Data.Targets[0])
	}

	// 2. Removed route POST /api/timeline/open-draft-dir must return 404
	rmReq := httptest.NewRequest(http.MethodPost, "/api/timeline/open-draft-dir", bytes.NewReader([]byte(`{}`)))
	rmReq.Header.Set("Content-Type", "application/json")
	rmRec := httptest.NewRecorder()
	router.ServeHTTP(rmRec, rmReq)
	if rmRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for removed open-draft-dir route, got %d", rmRec.Code)
	}

	// 3. Seed canvas + ready video resource for export-draft validation
	upload, err := svc.ResourceService().UploadLocalFile(owner.ID, "shot.mp4", int64(len("mp4-bytes")), "video", 1920, 1080, 3000, bytes.NewReader([]byte("mp4-bytes")))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.Resource{}).Where("id = ?", upload.ID).Updates(map[string]any{
		"status":    model.ResourceStatusReady,
		"kind":      "video",
		"mime_type": "video/mp4",
	}).Error; err != nil {
		t.Fatal(err)
	}
	canvasID := "canvas-http-draft"
	docRaw, _ := json.Marshal(map[string]any{
		"id":       canvasID,
		"title":    "HTTP草稿测试",
		"revision": 1,
		"nodes": []any{map[string]any{
			"id":       "v1",
			"type":     "video",
			"title":    "镜头1",
			"metadata": map[string]any{"storageKey": "resource:" + upload.ID, "durationMs": 3000},
		}},
		"connections": []any{},
		"timeline": map[string]any{
			"version":    2,
			"durationMs": 2000,
			"tracks":     []any{map[string]any{"id": "trk-v1", "kind": "video"}},
			"clips": []any{map[string]any{
				"id":         "c1",
				"kind":       "video",
				"nodeId":     "v1",
				"trackId":    "trk-v1",
				"startMs":    0,
				"durationMs": 2000,
				"directMedia": map[string]any{
					"id":         upload.ID,
					"kind":       "video",
					"storageKey": "resource:" + upload.ID,
				},
			}},
		},
	})
	if err := db.Create(&model.CanvasProject{
		ID:          canvasID,
		UserID:      owner.ID,
		Title:       "HTTP草稿测试",
		Revision:    1,
		PayloadJSON: string(docRaw),
	}).Error; err != nil {
		t.Fatal(err)
	}

	// 4. Reject custom draftRoot outside HOME (400)
	outsideDir := t.TempDir()
	outBody, _ := json.Marshal(map[string]any{"app": "jianying", "draftRoot": outsideDir})
	outReq := httptest.NewRequest(http.MethodPost, "/api/canvases/"+canvasID+"/timeline/export-draft", bytes.NewReader(outBody))
	outReq.Header.Set("Content-Type", "application/json")
	outRec := httptest.NewRecorder()
	router.ServeHTTP(outRec, outReq)
	if outRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for outside-HOME draftRoot, got %d body=%s", outRec.Code, outRec.Body.String())
	}

	// 5. Accept valid custom draftRoot inside HOME (200)
	insideDir := filepath.Join(fakeHome, "Drafts")
	if err := os.MkdirAll(insideDir, 0o755); err != nil {
		t.Fatal(err)
	}
	okBody, _ := json.Marshal(map[string]any{"app": "jianying", "draftRoot": insideDir, "title": "内嵌草稿"})
	okReq := httptest.NewRequest(http.MethodPost, "/api/canvases/"+canvasID+"/timeline/export-draft", bytes.NewReader(okBody))
	okReq.Header.Set("Content-Type", "application/json")
	okRec := httptest.NewRecorder()
	router.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid inside-HOME draftRoot, got %d body=%s", okRec.Code, okRec.Body.String())
	}
}

func TestTimelineDraftRoutesWebModeReturns403(t *testing.T) {
	gin.SetMode(gin.TestMode)
	prevWeb := operations.IsWebMode()
	operations.SetWebMode(true)
	t.Cleanup(func() { operations.SetWebMode(prevWeb) })

	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	svc := app.NewLocal(repository.New(db), t.TempDir())
	t.Cleanup(func() { _ = svc.Close() })

	router := gin.New()
	router.Use(MarkWebMode())
	RegisterTimelineDraftRoutes(router.Group("/api"), svc, svc, svc.CanvasService(), svc.ResourceService())

	// GET /api/timeline/draft-targets -> 403 web_mode_disabled
	getReq := httptest.NewRequest(http.MethodGet, "/api/timeline/draft-targets", nil)
	getRec := httptest.NewRecorder()
	router.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for web-mode draft-targets, got %d body=%s", getRec.Code, getRec.Body.String())
	}
	// POST /api/canvases/:id/timeline/export-draft -> 403 web_mode_disabled
	postReq := httptest.NewRequest(http.MethodPost, "/api/canvases/c1/timeline/export-draft", bytes.NewReader([]byte(`{"app":"jianying"}`)))
	postReq.Header.Set("Content-Type", "application/json")
	postRec := httptest.NewRecorder()
	router.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for web-mode export-draft, got %d body=%s", postRec.Code, postRec.Body.String())
	}
}
