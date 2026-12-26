package handler

import (
	"bytes"
	"encoding/json"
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

func newTurnQueueTestEnv(t *testing.T, handlerFn http.HandlerFunc) *assistantTestEnv {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "turn-queue.db")),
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
	canvasID := "turn-queue-canvas"
	doc := map[string]any{
		"id":          canvasID,
		"title":       "排队测试",
		"revision":    0,
		"nodes":       []any{},
		"connections": []any{},
	}
	encoded, _ := json.Marshal(doc)
	if _, err := service.UpsertUserCanvasProject(owner.ID, encoded); err != nil {
		t.Fatal(err)
	}
	t.Setenv("BEEFTV_AGENT_HOST_TOKEN", assistantTestHostToken)
	t.Setenv("BEEFTV_AGENT_HOST_URL", "http://127.0.0.1:18500")

	ui := newUISessionStore()
	uiToken := ui.issue(owner.ID).Token
	assistantHost := assistantruntime.New(assistantruntime.OptionsFromService(service))
	t.Cleanup(func() { _ = assistantHost.Stop() })

	hostServer := httptest.NewServer(handlerFn)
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

func TestAssistantTurnQueuePassthroughKeepsTurnOpen(t *testing.T) {
	var capturedTurnID string
	env := newTurnQueueTestEnv(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/turns" && r.Method == http.MethodPost {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			capturedTurnID, _ = body["turnId"].(string)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"admitted":true,"sessionId":"durable:00000000-0000-0000-0000-000000000001","turnId":"` + capturedTurnID + `","requestId":"req-q-1","status":"queued","queue":{"position":3,"ahead":2,"estimatedWaitSec":30}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	})

	raw, _ := json.Marshal(map[string]any{
		"canvasId":  env.canvasID,
		"message":   "帮我生成分镜",
		"requestId": "req-q-1",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/assistant/turns", bytes.NewReader(raw))
	req.RemoteAddr = "127.0.0.1:43210"
	req.Host = "127.0.0.1:8080"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Beeftv-Ui-Session", env.uiToken)
	rec := httptest.NewRecorder()
	env.router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Code int `json:"code"`
		Data struct {
			Status string `json:"status"`
			Queue  struct {
				Position         int `json:"position"`
				Ahead            int `json:"ahead"`
				EstimatedWaitSec int `json:"estimatedWaitSec"`
			} `json:"queue"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if resp.Data.Status != "queued" || resp.Data.Queue.Position != 3 || resp.Data.Queue.Ahead != 2 {
		t.Fatalf("unexpected queue response: %+v", resp.Data)
	}
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	state, err := env.service.AssistantTurns().RuntimeState(owner.ID, capturedTurnID)
	if err != nil {
		t.Fatalf("expected queued turn to stay queryable: %v", err)
	}
	if !state.Open {
		t.Fatalf("expected queued turn %s to remain open", capturedTurnID)
	}
}

func TestAssistantTurnQueueRejectionsPropagateAdmissionHeaderAndSettleTurn(t *testing.T) {
	cases := []struct {
		name       string
		statusCode int
		reason     string
	}{
		{name: "concurrency_limit", statusCode: http.StatusTooManyRequests, reason: "concurrency_limit_reached"},
		{name: "queue_full", statusCode: http.StatusTooManyRequests, reason: "queue_full"},
		{name: "host_draining", statusCode: http.StatusServiceUnavailable, reason: "host_draining"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var capturedTurnID string
			env := newTurnQueueTestEnv(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/turns" && r.Method == http.MethodPost {
					var body map[string]any
					_ = json.NewDecoder(r.Body).Decode(&body)
					capturedTurnID, _ = body["turnId"].(string)
					w.Header().Set("Content-Type", "application/json")
					w.Header().Set("X-Beeftv-Turn-Admission", "rejected")
					w.WriteHeader(tc.statusCode)
					_, _ = w.Write([]byte(`{"code":429,"reason":"` + tc.reason + `"}`))
					return
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"ok":true}`))
			})

			raw, _ := json.Marshal(map[string]any{
				"canvasId":  env.canvasID,
				"message":   "测试拒单",
				"requestId": "req-rej-" + tc.name,
			})
			req := httptest.NewRequest(http.MethodPost, "/api/assistant/turns", bytes.NewReader(raw))
			req.RemoteAddr = "127.0.0.1:43210"
			req.Host = "127.0.0.1:8080"
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Beeftv-Ui-Session", env.uiToken)
			rec := httptest.NewRecorder()
			env.router.ServeHTTP(rec, req)

			if rec.Code != tc.statusCode {
				t.Fatalf("expected %d, got %d body=%s", tc.statusCode, rec.Code, rec.Body.String())
			}
			if rec.Header().Get("X-Beeftv-Turn-Admission") != "rejected" {
				t.Fatalf("expected X-Beeftv-Turn-Admission: rejected, got %q", rec.Header().Get("X-Beeftv-Turn-Admission"))
			}
			var body struct {
				Reason string `json:"reason"`
				Msg    string `json:"msg"`
			}
			_ = json.Unmarshal(rec.Body.Bytes(), &body)
			if body.Reason != tc.reason || body.Msg == "" || body.Msg == "内置创作助手宿主拒绝了这次对话" {
				t.Fatalf("expected friendly reason-specific msg for %s, got %+v", tc.reason, body)
			}
			owner, _ := env.service.LocalWorkspaceOwner()
			state, err := env.service.AssistantTurns().RuntimeState(owner.ID, capturedTurnID)
			if err != nil {
				t.Fatalf("runtime state: %v", err)
			}
			if state.Open {
				t.Fatalf("expected rejected turn %s to be settled/closed", capturedTurnID)
			}
		})
	}
}

func TestAssistantTurnStreamSettlesOnNotFoundButKeepsOpenOnRemoteQueue(t *testing.T) {
	cases := []struct {
		name       string
		statusCode int
		reason     string
		expectOpen bool
	}{
		{name: "turn_not_found_settles", statusCode: http.StatusNotFound, reason: "turn_not_found", expectOpen: false},
		{name: "queued_on_other_host_stays_open", statusCode: http.StatusServiceUnavailable, reason: "queued_on_other_host", expectOpen: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var capturedTurnID string
			env := newTurnQueueTestEnv(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/turns" && r.Method == http.MethodPost {
					var body map[string]any
					_ = json.NewDecoder(r.Body).Decode(&body)
					capturedTurnID, _ = body["turnId"].(string)
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{"admitted":true,"sessionId":"durable:00000000-0000-0000-0000-000000000001","turnId":"` + capturedTurnID + `","requestId":"req-stream-1","status":"queued","queue":{"position":1,"ahead":0,"estimatedWaitSec":15}}`))
					return
				}
				if r.URL.Path == "/turns/stream" && r.Method == http.MethodGet {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(tc.statusCode)
					_, _ = w.Write([]byte(`{"code":404,"reason":"` + tc.reason + `"}`))
					return
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"ok":true}`))
			})

			raw, _ := json.Marshal(map[string]any{
				"canvasId":  env.canvasID,
				"message":   "测试重连观测流",
				"requestId": "req-stream-1",
			})
			submitReq := httptest.NewRequest(http.MethodPost, "/api/assistant/turns", bytes.NewReader(raw))
			submitReq.RemoteAddr = "127.0.0.1:43210"
			submitReq.Host = "127.0.0.1:8080"
			submitReq.Header.Set("Content-Type", "application/json")
			submitReq.Header.Set("X-Beeftv-Ui-Session", env.uiToken)
			submitRec := httptest.NewRecorder()
			env.router.ServeHTTP(submitRec, submitReq)
			if submitRec.Code != http.StatusOK {
				t.Fatalf("submit status=%d body=%s", submitRec.Code, submitRec.Body.String())
			}

			streamReq := httptest.NewRequest(http.MethodGet, "/api/assistant/turns/"+capturedTurnID+"/stream?canvasId="+env.canvasID+"&requestId=req-stream-1", nil)
			streamReq.RemoteAddr = "127.0.0.1:43210"
			streamReq.Host = "127.0.0.1:8080"
			streamReq.Header.Set("X-Beeftv-Ui-Session", env.uiToken)
			streamRec := httptest.NewRecorder()
			env.router.ServeHTTP(streamRec, streamReq)
			if streamRec.Code != tc.statusCode {
				t.Fatalf("stream status=%d want=%d body=%s", streamRec.Code, tc.statusCode, streamRec.Body.String())
			}

			owner, _ := env.service.LocalWorkspaceOwner()
			state, err := env.service.AssistantTurns().RuntimeState(owner.ID, capturedTurnID)
			if err != nil {
				t.Fatalf("runtime state: %v", err)
			}
			if state.Open != tc.expectOpen {
				t.Fatalf("turn %s open=%v, want %v", capturedTurnID, state.Open, tc.expectOpen)
			}
		})
	}
}
