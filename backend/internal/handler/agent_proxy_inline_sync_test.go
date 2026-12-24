package handler

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
)

func newInlineSyncTestEnv(t *testing.T, capture *map[string]any) *assistantTestEnv {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "inline-sync.db")),
		&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Workspace{ID: "local", Name: "本地工作区"}).Error; err != nil {
		t.Fatal(err)
	}
	dataDir := t.TempDir()
	service := app.NewLocal(repository.New(db), dataDir)
	owner, err := service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	canvasID := "inline-sync-canvas"
	doc := map[string]any{
		"id":       canvasID,
		"title":    "内联同步测试",
		"revision": 0,
		"nodes": []any{
			map[string]any{
				"id":       "n1",
				"type":     "text",
				"title":    "起点",
				"position": map[string]any{"x": 0, "y": 0},
			},
		},
		"connections": []any{},
	}
	encoded, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.UpsertUserCanvasProject(owner.ID, encoded); err != nil {
		t.Fatal(err)
	}
	t.Setenv("BEEFTV_AGENT_HOST_TOKEN", assistantTestHostToken)
	t.Setenv("BEEFTV_AGENT_HOST_URL", "http://127.0.0.1:18500")

	ui := newUISessionStore()
	uiToken := ui.issue(owner.ID).Token
	assistantHost := assistantruntime.New(assistantruntime.OptionsFromService(service))
	t.Cleanup(func() { _ = assistantHost.Stop() })

	hostServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(assistantruntime.InstanceHeader) != assistantTestNonce {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"ok":false,"reason":"instance_mismatch"}`))
			return
		}
		if r.URL.Path == "/turns" && r.Method == http.MethodPost {
			raw, _ := io.ReadAll(r.Body)
			if capture != nil {
				var parsed map[string]any
				if err := json.Unmarshal(raw, &parsed); err == nil {
					*capture = parsed
				}
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"admitted":true,"sessionId":"s-1","turnId":"t-1","requestId":"r-1","status":"running"}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	t.Cleanup(hostServer.Close)
	assistantHost.TestingUseOwnedEndpoint(hostServer.URL, assistantTestNonce, "")

	router := gin.New()
	router.Use(RuntimeDependenciesMiddleware(RuntimeDependencies{AssistantHost: assistantHost}))
	api := router.Group("/api")
	clients := agentops.NewClientRegistry(dataDir)
	opsRegistry := RegisterAgentOpsRoutes(api, service, agentops.NewStore(db), clients)
	RegisterAgentProxyRoutesWithOps(api, service, clients, ui, assistantHost, opsRegistry)
	return &assistantTestEnv{
		router:        router,
		service:       service,
		clients:       clients,
		assistantHost: assistantHost,
		uiToken:       uiToken,
		canvasID:      canvasID,
	}
}

func TestAssistantTurnInlineCanvasSyncAppliesPatchBeforeSelectionAndStripsPayload(t *testing.T) {
	var forwarded map[string]any
	env := newInlineSyncTestEnv(t, &forwarded)

	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	projectRaw, err := env.service.UserCanvasProject(owner.ID, env.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var project struct {
		Revision int64 `json:"revision"`
	}
	if err := json.Unmarshal(projectRaw, &project); err != nil {
		t.Fatal(err)
	}

	reqBody := map[string]any{
		"canvasId":        env.canvasID,
		"message":         "请看我刚刚新增的镜头",
		"selectedNodeIds": []string{"n2"},
		"requestId":       "req-inline-1",
		"pendingCanvasSync": map[string]any{
			"operationId":      "op-inline-sync-1",
			"expectedRevision": project.Revision,
			"patch": map[string]any{
				"baseRevision": project.Revision,
				"upsertNodes": []any{
					map[string]any{
						"id":       "n2",
						"type":     "text",
						"title":    "新增镜头",
						"position": map[string]any{"x": 240, "y": 40},
						"metadata": map[string]any{"prompt": "雨夜茶馆"},
					},
				},
			},
		},
	}
	raw, _ := json.Marshal(reqBody)
	req := httptest.NewRequest(http.MethodPost, "/api/assistant/turns", bytes.NewReader(raw))
	req.RemoteAddr = "127.0.0.1:43210"
	req.Host = "127.0.0.1:8080"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Beeftv-Ui-Session", env.uiToken)
	rec := httptest.NewRecorder()
	env.router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Code int `json:"code"`
		Data struct {
			CanvasRevision int64 `json:"canvasRevision"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Data.CanvasRevision <= project.Revision {
		t.Fatalf("expected canvasRevision > %d, got %d (body=%s)", project.Revision, resp.Data.CanvasRevision, rec.Body.String())
	}
	if forwarded == nil {
		t.Fatal("expected request forwarded to assistant host")
	}
	if _, leaked := forwarded["pendingCanvasSync"]; leaked {
		t.Fatalf("pendingCanvasSync must be stripped before forwarding to host: %#v", forwarded)
	}
	if revBefore, ok := forwarded["revisionBefore"].(float64); !ok || int64(revBefore) != resp.Data.CanvasRevision {
		t.Fatalf("expected revisionBefore=%d forwarded to host, got %#v", resp.Data.CanvasRevision, forwarded["revisionBefore"])
	}

	updatedRaw, err := env.service.UserCanvasProject(owner.ID, env.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(updatedRaw, []byte(`"n2"`)) || !bytes.Contains(updatedRaw, []byte(`雨夜茶馆`)) {
		t.Fatalf("expected inline patch persisted on canvas, got %s", string(updatedRaw))
	}
}

func TestAssistantTurnInlineCanvasSyncStaleRevisionReturns409Rejected(t *testing.T) {
	var forwarded map[string]any
	env := newInlineSyncTestEnv(t, &forwarded)

	reqBody := map[string]any{
		"canvasId":        env.canvasID,
		"message":         "旧版本整份提交",
		"selectedNodeIds": []string{},
		"requestId":       "req-inline-stale",
		"pendingCanvasSync": map[string]any{
			"operationId":      "op-inline-stale-1",
			"expectedRevision": 99,
			"document": map[string]any{
				"id":       env.canvasID,
				"title":    "冲突文档",
				"revision": 99,
				"nodes": []any{
					map[string]any{
						"id":       "n-stale",
						"type":     "text",
						"title":    "冲突节点",
						"position": map[string]any{"x": 10, "y": 10},
					},
				},
				"connections": []any{},
			},
		},
	}
	raw, _ := json.Marshal(reqBody)
	req := httptest.NewRequest(http.MethodPost, "/api/assistant/turns", bytes.NewReader(raw))
	req.RemoteAddr = "127.0.0.1:43210"
	req.Host = "127.0.0.1:8080"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Beeftv-Ui-Session", env.uiToken)
	rec := httptest.NewRecorder()
	env.router.ServeHTTP(rec, req)

	if rec.Code != http.StatusConflict {
		t.Fatalf("expected 409 Conflict, got %d body=%s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("X-Beeftv-Turn-Admission"); got != "rejected" {
		t.Fatalf("expected X-Beeftv-Turn-Admission=rejected, got %q", got)
	}
	var errResp struct {
		Reason string `json:"reason"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &errResp); err != nil {
		t.Fatal(err)
	}
	if errResp.Reason != "stale_revision" {
		t.Fatalf("expected reason=stale_revision, got %q (body=%s)", errResp.Reason, rec.Body.String())
	}
	if forwarded != nil {
		t.Fatalf("stale_revision rejection must not forward turn to host: %#v", forwarded)
	}
}

func TestAssistantTurnInlineCanvasSyncReturnsMergedDocumentWhenServerAdvanced(t *testing.T) {
	var forwarded map[string]any
	env := newInlineSyncTestEnv(t, &forwarded)

	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	projectRaw, err := env.service.UserCanvasProject(owner.ID, env.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var project map[string]any
	if err := json.Unmarshal(projectRaw, &project); err != nil {
		t.Fatal(err)
	}
	baseRev := int64(project["revision"].(float64))

	// Advance server with a non-overlapping node n-remote so baseRev < liveRev.
	project["nodes"] = append(project["nodes"].([]any), map[string]any{
		"id":       "n-remote",
		"type":     "text",
		"title":    "远端节点",
		"position": map[string]any{"x": 500, "y": 0},
	})
	advancedRaw, _ := json.Marshal(project)
	if _, err := env.service.UpsertUserCanvasProject(owner.ID, advancedRaw); err != nil {
		t.Fatal(err)
	}

	reqBody := map[string]any{
		"canvasId":        env.canvasID,
		"message":         "并发合并补丁",
		"selectedNodeIds": []string{"n-local"},
		"requestId":       "req-inline-merge",
		"pendingCanvasSync": map[string]any{
			"operationId":      "op-inline-merge-1",
			"expectedRevision": baseRev,
			"patch": map[string]any{
				"baseRevision": baseRev,
				"upsertNodes": []any{
					map[string]any{
						"id":       "n-local",
						"type":     "text",
						"title":    "本地新增节点",
						"position": map[string]any{"x": 100, "y": 200},
					},
				},
			},
		},
	}
	raw, _ := json.Marshal(reqBody)
	req := httptest.NewRequest(http.MethodPost, "/api/assistant/turns", bytes.NewReader(raw))
	req.RemoteAddr = "127.0.0.1:43210"
	req.Host = "127.0.0.1:8080"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Beeftv-Ui-Session", env.uiToken)
	rec := httptest.NewRecorder()
	env.router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Data struct {
			CanvasRevision       int64          `json:"canvasRevision"`
			CanvasServerAdvanced bool           `json:"canvasServerAdvanced"`
			CanvasDocument       map[string]any `json:"canvasDocument"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.Data.CanvasServerAdvanced || resp.Data.CanvasDocument == nil {
		t.Fatalf("expected canvasServerAdvanced=true with merged canvasDocument, got %s", rec.Body.String())
	}
	mergedJSON, _ := json.Marshal(resp.Data.CanvasDocument)
	if !bytes.Contains(mergedJSON, []byte(`"n-remote"`)) || !bytes.Contains(mergedJSON, []byte(`"n-local"`)) {
		t.Fatalf("expected merged canvasDocument to contain both n-remote and n-local, got %s", string(mergedJSON))
	}
}
