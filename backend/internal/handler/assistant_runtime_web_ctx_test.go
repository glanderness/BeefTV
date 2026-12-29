package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/repository"

	"github.com/gin-gonic/gin"
)

func TestAssistantToolPrecheckPropagatesWebRequestCredentialContext(t *testing.T) {
	gin.SetMode(gin.TestMode)
	prevWebMode := operations.IsWebMode()
	operations.SetWebMode(true)
	t.Cleanup(func() { operations.SetWebMode(prevWebMode) })

	var sawCatalogAuth string
	var sawPricingAuth string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/models":
			sawCatalogAuth = r.Header.Get("Authorization")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []any{
					map[string]any{
						"id":                         "img-web",
						"owned_by":                   "beeftv",
						"model_type":                 "image",
						"supported_endpoint_types":   []string{"image-generation"},
						"image_capabilities_version": "v1",
						"image_capabilities":         map[string]any{"size": map[string]any{"parameter": "size", "values": []string{"1K"}, "default": "1K", "allowCustom": false}},
					},
				},
			})
		case "/v1/pricing/estimate":
			sawPricingAuth = r.Header.Get("Authorization")
			amount := 0.05
			_ = json.NewEncoder(w).Encode(map[string]any{
				"items":   []any{map[string]any{"amount": amount, "text": "约 ¥0.05"}},
				"summary": map[string]any{"priced": 1, "text": "共 ¥0.05"},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	dir := t.TempDir()
	db, err := database.Open(database.Config{Driver: "sqlite", DSN: filepath.Join(dir, "precheck.db")})
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	if err := database.MigrateWebSchema(db); err != nil {
		t.Fatalf("migrate web schema: %v", err)
	}

	upstreamURL, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatalf("parse upstream URL: %v", err)
	}
	client := &http.Client{
		Transport: roundTripRewriteHost{base: upstream.Client().Transport, target: upstreamURL},
	}
	btSvc, err := beeftv.NewWebService(beeftv.WebOptions{Origin: beeftv.ProductionOrigin, HTTPClient: client})
	if err != nil {
		t.Fatalf("NewWebService: %v", err)
	}
	t.Cleanup(btSvc.Close)
	svc := app.NewLocal(repository.New(db), dir)
	svc.SetBeefTV(btSvc)

	userID := "web-u-1"
	canvasID := "canvas-web-1"
	rawCanvas := `{"id":"canvas-web-1","title":"Web Canvas","revision":1,"nodes":[{"id":"img-1","type":"image","title":"Image","position":{"x":0,"y":0},"width":100,"height":100,"metadata":{"prompt":"a cat","model":"beeftv::img-web"}}],"connections":[]}`
	if err := db.Create(&model.CanvasProject{
		ID:          canvasID,
		UserID:      userID,
		Title:       "Web Canvas",
		PayloadJSON: rawCanvas,
		Revision:    1,
	}).Error; err != nil {
		t.Fatalf("seed canvas: %v", err)
	}

	r := gin.New()
	r.Use(func(c *gin.Context) {
		ctx := beeftv.WithRequestCredential(c.Request.Context(), beeftv.Credential{
			APIKey:    "sk-web-precheck",
			BaseURL:   beeftv.ProductionOrigin,
			AccountID: "acct-precheck",
		})
		c.Request = c.Request.WithContext(ctx)
		c.Set(webModeGinKey, true)
		c.Set(webPrincipalGinKey, &WebPrincipal{
			User:                &model.User{ID: userID},
			IsAgentHostCallback: true,
		})
		c.Set("userId", userID)
		c.Set("agentUserId", userID)
		c.Set("runtimeDependencies", RuntimeDependencies{BeefTV: btSvc, WebMode: true})
		c.Next()
	})
	api := r.Group("/api")
	registerAssistantRuntimeRoutes(api, svc, nil, nil)

	payload, _ := json.Marshal(map[string]any{
		"canvasId":  canvasID,
		"sessionId": "sess-1",
		"turnId":    "turn-1",
		"toolName":  "canvas_generation_submit",
		"opName":    "canvas.generation.submit",
		"callId":    "call-1",
		"params":    map[string]any{"canvasId": canvasID, "nodeIds": []string{"img-1"}},
	})
	req := httptest.NewRequest(http.MethodPost, "/api/assistant/runtime/tool-precheck", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr = "127.0.0.1:12345"
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	t.Logf("tool-precheck response: %s", rec.Body.String())
	if strings.Contains(rec.Body.String(), "尚未连接 BeefTV") {
		t.Fatalf("tool-precheck lost web credential context: %s", rec.Body.String())
	}
	if sawCatalogAuth != "Bearer sk-web-precheck" {
		t.Fatalf("expected catalog call with web auth, got %q", sawCatalogAuth)
	}
	if sawPricingAuth != "Bearer sk-web-precheck" {
		t.Fatalf("expected pricing estimate call with web auth, got %q", sawPricingAuth)
	}
	var envelope struct {
		Data operations.ToolPrecheckResult `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if envelope.Data.Decision != "approval_required" || envelope.Data.Approval == nil {
		t.Fatalf("expected approval_required with approval record, got %+v", envelope.Data)
	}
	digestCtx := beeftv.WithRequestCredential(req.Context(), beeftv.Credential{
		APIKey:    "sk-web-precheck",
		BaseURL:   beeftv.ProductionOrigin,
		AccountID: "acct-precheck",
	})
	if err := verifyGenerationApprovalTargetDigest(digestCtx, svc, userID, envelope.Data.Approval); err != nil {
		t.Fatalf("verifyGenerationApprovalTargetDigest in web mode: %v", err)
	}
}

type roundTripRewriteHost struct {
	base   http.RoundTripper
	target *url.URL
}

func (rt roundTripRewriteHost) RoundTrip(r *http.Request) (*http.Response, error) {
	cloned := r.Clone(r.Context())
	cloned.URL.Scheme = rt.target.Scheme
	cloned.URL.Host = rt.target.Host
	base := rt.base
	if base == nil {
		base = http.DefaultTransport
	}
	return base.RoundTrip(cloned)
}
