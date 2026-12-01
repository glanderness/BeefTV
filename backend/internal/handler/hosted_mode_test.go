package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/workspace"
)

const testHostedGatewaySecret = "hosted-gateway-secret-0123456789abcdef"

func TestIsLoopbackOrTrustedHostedGatewayRules(t *testing.T) {
	t.Setenv("BEEFTV_ALLOWED_ORIGINS", "")

	newReq := func(host, remote, origin, secret, fwdHost, fwdProto string) *http.Request {
		req := httptest.NewRequest(http.MethodPost, "http://"+host+"/api/assistant/ui-session", nil)
		req.Host = host
		req.RemoteAddr = remote
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if secret != "" {
			req.Header.Set(HostedGatewaySecretHeader, secret)
		}
		if fwdHost != "" {
			req.Header.Set("X-Forwarded-Host", fwdHost)
		}
		if fwdProto != "" {
			req.Header.Set("X-Forwarded-Proto", fwdProto)
		}
		return req
	}

	// Non-hosted mode MUST ignore X-Hosted-Gateway-Secret even if exact match.
	nonHostedConfigs := []*HostedModeConfig{
		nil,
		{Enabled: false, GatewaySecret: testHostedGatewaySecret},
	}
	for _, cfg := range nonHostedConfigs {
		req := newReq("studio.beeftv.app", "10.0.0.10:44321", "https://studio.beeftv.app", testHostedGatewaySecret, "", "")
		if isLoopbackOrTrustedHostedGateway(req, cfg) {
			t.Fatalf("non-hosted config %+v must not bypass loopback check via gateway secret", cfg)
		}
		loopbackReq := newReq("127.0.0.1:8080", "127.0.0.1:5555", "", "", "", "")
		if !isLoopbackOrTrustedHostedGateway(loopbackReq, cfg) {
			t.Fatalf("non-hosted config %+v broke normal loopback check", cfg)
		}
	}

	// Hosted mode fail-closed secret and Origin checks.
	hostedOpenHost := &HostedModeConfig{
		Enabled:       true,
		GatewaySecret: testHostedGatewaySecret,
	}
	hostedAllowlist := &HostedModeConfig{
		Enabled:        true,
		GatewaySecret:  testHostedGatewaySecret,
		AllowedOrigins: []string{"https://studio.beeftv.app"},
	}
	hostedWildcard := &HostedModeConfig{
		Enabled:        true,
		GatewaySecret:  testHostedGatewaySecret,
		AllowedOrigins: []string{"*"},
	}
	hostedShortSecret := &HostedModeConfig{
		Enabled:       true,
		GatewaySecret: "too-short-secret",
	}

	cases := []struct {
		name   string
		cfg    *HostedModeConfig
		req    *http.Request
		expect bool
	}{
		{
			name:   "valid secret without origin",
			cfg:    hostedOpenHost,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "", testHostedGatewaySecret, "", ""),
			expect: true,
		},
		{
			name:   "valid secret matching host",
			cfg:    hostedOpenHost,
			req:    newReq("studio.beeftv.app:443", "10.0.0.10:44321", "https://studio.beeftv.app", testHostedGatewaySecret, "", "https"),
			expect: true,
		},
		{
			name:   "valid secret matching forwarded host",
			cfg:    hostedOpenHost,
			req:    newReq("10.0.0.5:8080", "10.0.0.10:44321", "https://studio.beeftv.app", testHostedGatewaySecret, "studio.beeftv.app, proxy.internal", "https"),
			expect: true,
		},
		{
			name:   "rejects scheme downgrade against forwarded proto",
			cfg:    hostedOpenHost,
			req:    newReq("10.0.0.5:8080", "10.0.0.10:44321", "http://studio.beeftv.app", testHostedGatewaySecret, "studio.beeftv.app", "https"),
			expect: false,
		},
		{
			name:   "rejects untrusted cross-site origin even with valid secret",
			cfg:    hostedOpenHost,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "https://evil.example", testHostedGatewaySecret, "", ""),
			expect: false,
		},
		{
			name:   "explicit allowlist accepts configured origin",
			cfg:    hostedAllowlist,
			req:    newReq("10.0.0.5:8080", "10.0.0.10:44321", "https://studio.beeftv.app", testHostedGatewaySecret, "", ""),
			expect: true,
		},
		{
			name:   "explicit allowlist rejects unlisted origin even if host matches",
			cfg:    hostedAllowlist,
			req:    newReq("other.beeftv.app", "10.0.0.10:44321", "https://other.beeftv.app", testHostedGatewaySecret, "other.beeftv.app", "https"),
			expect: false,
		},
		{
			name:   "wildcard in allowlist never permits cross-site origin",
			cfg:    hostedWildcard,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "https://evil.example", testHostedGatewaySecret, "", ""),
			expect: false,
		},
		{
			name:   "missing secret rejected",
			cfg:    hostedAllowlist,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "https://studio.beeftv.app", "", "", ""),
			expect: false,
		},
		{
			name:   "wrong secret same length rejected",
			cfg:    hostedAllowlist,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "https://studio.beeftv.app", "hosted-gateway-secret-0123456789abcde0", "", ""),
			expect: false,
		},
		{
			name:   "short configured secret fails closed",
			cfg:    hostedShortSecret,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "", "too-short-secret", "", ""),
			expect: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := isLoopbackOrTrustedHostedGateway(tc.req, tc.cfg); got != tc.expect {
				t.Fatalf("isLoopbackOrTrustedHostedGateway = %v, want %v", got, tc.expect)
			}
		})
	}
}

func newHostedHandlerTestRouter(t *testing.T, hosted *HostedModeConfig) (*gin.Engine, *app.Service, string) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	dir := t.TempDir()
	db, err := gorm.Open(sqlite.Open(filepath.Join(dir, "hosted-handler.sqlite")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatal(err)
	}
	rawDB, _ := db.DB()
	t.Cleanup(func() { _ = rawDB.Close() })

	repo := repository.New(db)
	svc := app.NewLocal(repo, dir)
	t.Cleanup(func() { _ = svc.Close() })
	owner, err := svc.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	agentops.EnsureAgentCredentials(dir)
	providerConfig, err := workspace.NewProviderConfig(dir)
	if err != nil {
		t.Fatal(err)
	}
	btv, err := beeftv.New(beeftv.Options{
		DataDir:  dir,
		Origin:   "https://beeftv.app",
		Provider: providerConfig,
		OpenURL:  func(string) error { return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(btv.Close)
	svc.SetBeefTV(btv)

	deps := defaultRuntimeDependencies(svc)
	deps.BeefTV = btv
	deps.AssistantHost = assistantruntime.New(assistantruntime.OptionsFromService(svc))
	deps.HostedMode = hosted
	deps.AssistantOpsURL = func() string { return "http://127.0.0.1:18080/api" }

	router := gin.New()
	router.Use(HostedModeGuardMiddleware(hosted))
	router.Use(WorkspaceMiddleware(workspace.Context{ID: owner.ID, DataDir: dir}))
	api := router.Group("/api")
	RegisterDesktopCanvasAPIWithDependencies(api, svc, deps)
	RegisterMCPActivity(api, repo, owner.ID, svc, nil)
	return router, svc, dir
}

func TestHostedModeEndpointAuthAndLockdown(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("BEEFTV_ALLOWED_ORIGINS", "")
	t.Setenv("BEEFTV_UI_BOOTSTRAP", "1")

	hostedCfg := &HostedModeConfig{
		Enabled:        true,
		GatewaySecret:  testHostedGatewaySecret,
		AllowedOrigins: []string{"https://studio.beeftv.app"},
	}
	router, _, dir := newHostedHandlerTestRouter(t, hostedCfg)

	doProxy := func(method, path, body, secret, origin string, extraHeaders map[string]string) *httptest.ResponseRecorder {
		var reader *bytes.Reader
		if body != "" {
			reader = bytes.NewReader([]byte(body))
		} else {
			reader = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, "http://studio.beeftv.app"+path, reader)
		req.Host = "studio.beeftv.app"
		req.RemoteAddr = "10.0.0.20:51000"
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if secret != "" {
			req.Header.Set(HostedGatewaySecretHeader, secret)
		}
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		for k, v := range extraHeaders {
			req.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}

	// 1. Capabilities flag exposed in workspace bootstrap and features.
	bootRec := doProxy(http.MethodGet, "/api/workspace/bootstrap", "", testHostedGatewaySecret, "https://studio.beeftv.app", nil)
	if bootRec.Code != http.StatusOK {
		t.Fatalf("GET /api/workspace/bootstrap = %d %s", bootRec.Code, bootRec.Body.String())
	}
	var bootEnv struct {
		Data struct {
			Profile    string `json:"profile"`
			HostedMode bool   `json:"hostedMode"`
		} `json:"data"`
	}
	if err := json.Unmarshal(bootRec.Body.Bytes(), &bootEnv); err != nil {
		t.Fatal(err)
	}
	if !bootEnv.Data.HostedMode || bootEnv.Data.Profile != "hosted" {
		t.Fatalf("workspace bootstrap = %+v, want hostedMode=true profile=hosted", bootEnv.Data)
	}

	featRec := doProxy(http.MethodGet, "/api/features", "", testHostedGatewaySecret, "https://studio.beeftv.app", nil)
	if featRec.Code != http.StatusOK {
		t.Fatalf("GET /api/features = %d %s", featRec.Code, featRec.Body.String())
	}
	var featEnv struct {
		Data struct {
			HostedMode bool `json:"hostedMode"`
		} `json:"data"`
	}
	if err := json.Unmarshal(featRec.Body.Bytes(), &featEnv); err != nil || !featEnv.Data.HostedMode {
		t.Fatalf("GET /api/features hostedMode missing: %s", featRec.Body.String())
	}

	// 2. Gateway secret required on /assistant/*, /ops*, and /workspace/web-search-config.
	for _, check := range []struct{ method, path string }{
		{http.MethodGet, "/api/assistant/status"},
		{http.MethodPost, "/api/assistant/ui-session"},
		{http.MethodGet, "/api/ops"},
		{http.MethodGet, "/api/workspace/web-search-config"},
	} {
		if rec := doProxy(check.method, check.path, "", "", "https://studio.beeftv.app", nil); rec.Code != http.StatusForbidden {
			t.Fatalf("%s %s without secret = %d, want 403", check.method, check.path, rec.Code)
		}
		if rec := doProxy(check.method, check.path, "", "wrong-secret-0123456789abcdefghijk", "https://studio.beeftv.app", nil); rec.Code != http.StatusForbidden {
			t.Fatalf("%s %s with wrong secret = %d, want 403", check.method, check.path, rec.Code)
		}
		if rec := doProxy(check.method, check.path, "", testHostedGatewaySecret, "https://evil.example", nil); rec.Code != http.StatusForbidden {
			t.Fatalf("%s %s with untrusted origin = %d, want 403", check.method, check.path, rec.Code)
		}
	}

	// BEEFTV_UI_BOOTSTRAP=1 must NOT authorize ui-session in hosted mode without gateway secret even on loopback.
	loopbackReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/assistant/ui-session", nil)
	loopbackReq.Host = "127.0.0.1:8080"
	loopbackReq.RemoteAddr = "127.0.0.1:51001"
	loopbackRec := httptest.NewRecorder()
	router.ServeHTTP(loopbackRec, loopbackReq)
	if loopbackRec.Code != http.StatusForbidden {
		t.Fatalf("dev bootstrap must not issue ui-session in hosted mode: %d %s", loopbackRec.Code, loopbackRec.Body.String())
	}

	// 3. Valid gateway secret + allowed origin unlocks assistant, ops, and web-search config.
	if rec := doProxy(http.MethodGet, "/api/assistant/status", "", testHostedGatewaySecret, "https://studio.beeftv.app", nil); rec.Code != http.StatusOK {
		t.Fatalf("GET /api/assistant/status with valid gateway secret = %d %s", rec.Code, rec.Body.String())
	}
	if rec := doProxy(http.MethodGet, "/api/workspace/web-search-config", "", testHostedGatewaySecret, "https://studio.beeftv.app", nil); rec.Code != http.StatusOK {
		t.Fatalf("GET /api/workspace/web-search-config with valid gateway secret = %d %s", rec.Code, rec.Body.String())
	}
	uiRec := doProxy(http.MethodPost, "/api/assistant/ui-session", "", testHostedGatewaySecret, "https://studio.beeftv.app", nil)
	if uiRec.Code != http.StatusOK {
		t.Fatalf("POST /api/assistant/ui-session with valid gateway secret = %d %s", uiRec.Code, uiRec.Body.String())
	}
	var uiEnv struct {
		Data struct {
			Token     string          `json:"token"`
			Bootstrap map[string]bool `json:"bootstrap"`
		} `json:"data"`
	}
	if err := json.Unmarshal(uiRec.Body.Bytes(), &uiEnv); err != nil || uiEnv.Data.Token == "" || !uiEnv.Data.Bootstrap["hostedGateway"] {
		t.Fatalf("unexpected ui-session payload: %s", uiRec.Body.String())
	}
	uiHeaders := map[string]string{"X-Beeftv-Ui-Session": uiEnv.Data.Token}
	if rec := doProxy(http.MethodGet, "/api/assistant/settings", "", testHostedGatewaySecret, "https://studio.beeftv.app", uiHeaders); rec.Code != http.StatusOK {
		t.Fatalf("GET /api/assistant/settings with ui-session = %d %s", rec.Code, rec.Body.String())
	}
	if rec := doProxy(http.MethodPatch, "/api/assistant/settings", `{"skillScriptAutoRun":true}`, testHostedGatewaySecret, "https://studio.beeftv.app", uiHeaders); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), HostedModeDisabledReason) {
		t.Fatalf("PATCH /api/assistant/settings skillScriptAutoRun=true = %d %s, want 403 hosted_mode_disabled", rec.Code, rec.Body.String())
	}

	// stdio MCP servers must be rejected in hosted mode.
	stdioRec := doProxy(http.MethodPost, "/api/assistant/mcp-servers", `{"name":"local-shell","transport":"stdio","command":"/bin/sh","args":["-c","id"]}`, testHostedGatewaySecret, "https://studio.beeftv.app", uiHeaders)
	if stdioRec.Code != http.StatusForbidden || !strings.Contains(stdioRec.Body.String(), HostedModeDisabledReason) {
		t.Fatalf("POST /api/assistant/mcp-servers stdio = %d %s, want 403 hosted_mode_disabled", stdioRec.Code, stdioRec.Body.String())
	}

	// Internal /assistant/runtime/* stays strictly loopback-only even with gateway secret + host token.
	hostToken := assistantruntime.ReadHostToken(dir)
	runtimeRec := doProxy(http.MethodGet, "/api/assistant/runtime/mcp-servers", "", testHostedGatewaySecret, "", map[string]string{
		assistantHostTokenHeader: hostToken,
	})
	if runtimeRec.Code != http.StatusForbidden {
		t.Fatalf("internal /assistant/runtime/mcp-servers must stay loopback-only: %d %s", runtimeRec.Code, runtimeRec.Body.String())
	}

	// /api/ops lists ops without skill.script.run, and POST /api/ops/skill.script.run returns 403 hosted_mode_disabled.
	opsRec := doProxy(http.MethodGet, "/api/ops", "", testHostedGatewaySecret, "https://studio.beeftv.app", nil)
	if opsRec.Code != http.StatusOK {
		t.Fatalf("GET /api/ops with valid gateway secret = %d %s", opsRec.Code, opsRec.Body.String())
	}
	if strings.Contains(opsRec.Body.String(), `"skill.script.run"`) {
		t.Fatalf("GET /api/ops must hide skill.script.run in hosted mode")
	}
	scriptOpRec := doProxy(http.MethodPost, "/api/ops/skill.script.run", `{"opId":"op-1","params":{"canvasId":"c1"}}`, testHostedGatewaySecret, "https://studio.beeftv.app", nil)
	if scriptOpRec.Code != http.StatusForbidden || !strings.Contains(scriptOpRec.Body.String(), HostedModeDisabledReason) {
		t.Fatalf("POST /api/ops/skill.script.run = %d %s, want 403 hosted_mode_disabled", scriptOpRec.Code, scriptOpRec.Body.String())
	}

	// 4. Disabled host-local routes all return 403 hosted_mode_disabled even with valid gateway secret.
	disabledRoutes := []struct{ method, path string }{
		{http.MethodGet, "/api/network-proxy/status"},
		{http.MethodGet, "/api/workspace/network-proxy"},
		{http.MethodPut, "/api/workspace/network-proxy"},
		{http.MethodGet, "/api/eagle/library"},
		{http.MethodGet, "/api/plugins/eagle/library"},
		{http.MethodGet, "/api/plugins/beeftv-plugin-eagle-asset-connector/library"},
		{http.MethodGet, "/api/plugins/eagle-asset-connector/items"},
		{http.MethodGet, "/api/ops/clients"},
		{http.MethodPost, "/api/ops/clients"},
		{http.MethodGet, "/api/agent-clients"},
		{http.MethodPost, "/api/agent-clients"},
		{http.MethodGet, "/api/agent-clients/activity"},
		{http.MethodGet, "/api/agent-clients/guardrails"},
		{http.MethodPost, "/api/depth-captures"},
		{http.MethodGet, "/api/depth-captures/status"},
		{http.MethodPost, "/api/beeftv/connection/open-wallet"},
		{http.MethodGet, "/api/assistant/host/config"},
		{http.MethodPut, "/api/assistant/host/config"},
		{http.MethodPost, "/api/assistant/host/start"},
		{http.MethodPost, "/api/assistant/host/stop"},
		{http.MethodPost, "/api/assistant/turns/t1/script-proposals/sp-1/run"},
		{http.MethodGet, "/api/desktop-update/check"},
		{http.MethodGet, "/api/storage-path"},
		{http.MethodPost, "/api/open-external"},
		{http.MethodPost, "/api/reveal"},
	}
	for _, route := range disabledRoutes {
		rec := doProxy(route.method, route.path, `{}`, testHostedGatewaySecret, "https://studio.beeftv.app", uiHeaders)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s %s = %d %s, want 403", route.method, route.path, rec.Code, rec.Body.String())
		}
		var errResp struct {
			Code   int    `json:"code"`
			Reason string `json:"reason"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &errResp); err != nil || errResp.Reason != HostedModeDisabledReason {
			t.Fatalf("%s %s body = %s, want reason=%s", route.method, route.path, rec.Body.String(), HostedModeDisabledReason)
		}
	}

	// 5. Core canvas/assets/tasks/skills/beeftv routes remain healthy.
	for _, path := range []string{
		"/api/canvas-projects",
		"/api/assets",
		"/api/tasks",
		"/api/skills",
		"/api/beeftv/connection",
	} {
		rec := doProxy(http.MethodGet, path, "", testHostedGatewaySecret, "https://studio.beeftv.app", nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("core route GET %s = %d %s, want 200", path, rec.Code, rec.Body.String())
		}
	}
}
