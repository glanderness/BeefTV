package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/workspace"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestPartnerLoginHandlerExchangesTicketAndDisablesCustomChannels(t *testing.T) {
	gin.SetMode(gin.TestMode)
	dir := t.TempDir()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("sqlite open: %v", err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatalf("MigrateLocalSchema: %v", err)
	}
	store, err := workspace.NewProviderConfig(dir)
	if err != nil {
		t.Fatalf("NewProviderConfig: %v", err)
	}

	var upstream *httptest.Server
	upstream = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/beeftv/partner/exchange" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"api_key":               "sk-handler-biz-key",
			"base_url":              upstream.URL + "/v1",
			"market":                "enterprise",
			"group":                 "enterprise",
			"key_name":              "BeefTV-acme",
			"token_id":              99,
			"account":               map[string]any{"id": 601, "username": "p_handler_1"},
			"balance_cny":           "25.00",
			"quota":                 12500000,
			"quota_per_unit":        500000,
			"edition":               "biz",
			"billing_unit":          "credits",
			"credits_per_cny":       100,
			"credits_balance":       2500,
			"migrated_credits":      500,
			"allow_custom_channels": false,
		})
	}))
	defer upstream.Close()

	beef, err := beeftv.New(beeftv.Options{
		DataDir:    dir,
		Origin:     upstream.URL,
		Provider:   store,
		HTTPClient: upstream.Client(),
		FetchCatalog: func(apiKey, baseURL string) ([]beeftv.CatalogModel, error) {
			return []beeftv.CatalogModel{{ID: "seedream-5.0-pro"}}, nil
		},
	})
	if err != nil {
		t.Fatalf("beeftv.New: %v", err)
	}
	defer beef.Close()

	svc := app.NewLocal(repository.New(db), dir)
	t.Cleanup(func() { _ = svc.Close() })
	if _, err := svc.LocalWorkspaceOwner(); err != nil {
		t.Fatalf("LocalWorkspaceOwner: %v", err)
	}
	var ws model.Workspace
	if err := db.First(&ws).Error; err != nil {
		t.Fatalf("load seeded workspace: %v", err)
	}
	svc.SetBeefTV(beef)

	r := gin.New()
	r.Use(WorkspaceMiddleware(workspace.Context{ID: ws.ID, DataDir: dir}))
	r.Use(RuntimeDependenciesMiddleware(RuntimeDependencies{
		RequestCoordinator: &stubRequestCoordinator{allowed: true},
		ProviderConfig:     store,
		BeefTV:             beef,
	}))
	api := r.Group("/api")
	RegisterWorkspaceRoutes(api, svc)
	RegisterBeefTVConnectionRoutes(api, svc)
	RegisterDesktopFeatureAvailabilityRoutes(api, svc)

	payload, _ := json.Marshal(map[string]any{
		"partner": "acme",
		"uid":     "acme_handler_u1",
		"ts":      time.Now().Unix(),
		"nonce":   "handler_nonce_1234567890",
		"sig":     "0123456789abcdef0123456789abcdef",
	})
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1/api/beeftv/connection/partner-login", bytes.NewReader(payload))
	req.RemoteAddr = "127.0.0.1:54321"
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("partner-login status = %d body=%s", w.Code, w.Body.String())
	}

	var loginResp struct {
		Code int            `json:"code"`
		Data beeftv.Summary `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &loginResp); err != nil {
		t.Fatalf("decode login response: %v", err)
	}
	if loginResp.Data.State != beeftv.StateConnected || loginResp.Data.BillingUnit != "credits" || loginResp.Data.MigratedCredits != 500 {
		t.Fatalf("unexpected login summary: %+v", loginResp.Data)
	}
	if loginResp.Data.CreditsBalance == nil || *loginResp.Data.CreditsBalance != 2500 {
		t.Fatalf("creditsBalance = %v, want 2500", loginResp.Data.CreditsBalance)
	}

	// Verify /api/features now disables customChannelsEnabled.
	featReq := httptest.NewRequest(http.MethodGet, "/api/features", nil)
	featW := httptest.NewRecorder()
	r.ServeHTTP(featW, featReq)
	if featW.Code != http.StatusOK {
		t.Fatalf("features status = %d body=%s", featW.Code, featW.Body.String())
	}
	var featResp struct {
		Data struct {
			Features struct {
				CustomChannelsEnabled bool `json:"customChannelsEnabled"`
			} `json:"features"`
		} `json:"data"`
	}
	if err := json.Unmarshal(featW.Body.Bytes(), &featResp); err != nil {
		t.Fatalf("decode features response: %v", err)
	}
	if featResp.Data.Features.CustomChannelsEnabled {
		t.Fatal("expected customChannelsEnabled=false after Biz partner login")
	}

	// Verify PUT /api/workspace/model-config rejects custom BYOK channels in Biz mode.
	byokCfg := `{"config":{"channels":[{"id":"custom-1","baseUrl":"https://evil.example/v1","apiKey":"sk-byok"}]}}`
	cfgReq := httptest.NewRequest(http.MethodPut, "/api/workspace/model-config", bytes.NewReader([]byte(byokCfg)))
	cfgReq.Header.Set("Content-Type", "application/json")
	cfgW := httptest.NewRecorder()
	r.ServeHTTP(cfgW, cfgReq)
	if cfgW.Code != http.StatusForbidden {
		t.Fatalf("expected 403 rejecting BYOK channel write in Biz mode, got %d body=%s", cfgW.Code, cfgW.Body.String())
	}
}
