package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistant"
	"infinite-canvas/backend/internal/assistantmcp"
	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/workspace"
)

const testHostedGatewaySecret = "hosted-gateway-secret-0123456789abcdef"

func TestIsLoopbackOrTrustedHostedGatewayRules(t *testing.T) {
	t.Setenv("BEEFTV_ALLOWED_ORIGINS", "https://legacy-desktop.example")

	newReq := func(host, remote, origin, secret, fwdHost, fwdProto, secFetchSite string) *http.Request {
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
		if secFetchSite != "" {
			req.Header.Set("Sec-Fetch-Site", secFetchSite)
		}
		return req
	}

	// Non-hosted mode MUST ignore X-Hosted-Gateway-Secret even if exact match.
	nonHostedConfigs := []*HostedModeConfig{
		nil,
		{Enabled: false, GatewaySecret: testHostedGatewaySecret, AllowedOrigins: []string{"https://studio.beeftv.app"}},
	}
	for _, cfg := range nonHostedConfigs {
		req := newReq("studio.beeftv.app", "10.0.0.10:44321", "https://studio.beeftv.app", testHostedGatewaySecret, "", "", "")
		if isLoopbackOrTrustedHostedGateway(req, cfg) {
			t.Fatalf("non-hosted config %+v must not bypass loopback check via gateway secret", cfg)
		}
		loopbackReq := newReq("127.0.0.1:8080", "127.0.0.1:5555", "", "", "", "", "")
		if !isLoopbackOrTrustedHostedGateway(loopbackReq, cfg) {
			t.Fatalf("non-hosted config %+v broke normal loopback check", cfg)
		}
	}

	hostedEmptyAllowlist := &HostedModeConfig{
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
		Enabled:        true,
		GatewaySecret:  "too-short-secret",
		AllowedOrigins: []string{"https://studio.beeftv.app"},
	}

	cases := []struct {
		name   string
		cfg    *HostedModeConfig
		req    *http.Request
		expect bool
	}{
		{
			name:   "valid secret without origin (server-to-server)",
			cfg:    hostedAllowlist,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "", testHostedGatewaySecret, "", "", ""),
			expect: true,
		},
		{
			name:   "explicit allowlist accepts configured origin",
			cfg:    hostedAllowlist,
			req:    newReq("10.0.0.5:8080", "10.0.0.10:44321", "https://studio.beeftv.app", testHostedGatewaySecret, "", "", "same-origin"),
			expect: true,
		},
		{
			name:   "empty allowlist rejects browser origin even when Host and X-Forwarded-Host match",
			cfg:    hostedEmptyAllowlist,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "https://studio.beeftv.app", testHostedGatewaySecret, "studio.beeftv.app", "https", ""),
			expect: false,
		},
		{
			name:   "explicit allowlist rejects unlisted origin even if Host/X-Forwarded-Host matches",
			cfg:    hostedAllowlist,
			req:    newReq("other.beeftv.app", "10.0.0.10:44321", "https://other.beeftv.app", testHostedGatewaySecret, "other.beeftv.app", "https", ""),
			expect: false,
		},
		{
			name:   "BEEFTV_ALLOWED_ORIGINS does not leak into hosted allowlist",
			cfg:    hostedAllowlist,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "https://legacy-desktop.example", testHostedGatewaySecret, "", "", ""),
			expect: false,
		},
		{
			name:   "Sec-Fetch-Site cross-site rejected even with valid secret and allowlisted origin",
			cfg:    hostedAllowlist,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "https://studio.beeftv.app", testHostedGatewaySecret, "", "", "cross-site"),
			expect: false,
		},
		{
			name:   "wildcard in allowlist never permits browser origin",
			cfg:    hostedWildcard,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "https://evil.example", testHostedGatewaySecret, "", "", ""),
			expect: false,
		},
		{
			name:   "missing secret rejected",
			cfg:    hostedAllowlist,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "https://studio.beeftv.app", "", "", "", ""),
			expect: false,
		},
		{
			name:   "wrong secret same length rejected",
			cfg:    hostedAllowlist,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "https://studio.beeftv.app", "hosted-gateway-secret-0123456789abcde0", "", "", ""),
			expect: false,
		},
		{
			name:   "short configured secret fails closed",
			cfg:    hostedShortSecret,
			req:    newReq("studio.beeftv.app", "10.0.0.10:44321", "", "too-short-secret", "", "", ""),
			expect: false,
		},
		{
			name:   "internal loopback agent-host call allowed without gateway secret",
			cfg:    hostedAllowlist,
			req:    newReq("127.0.0.1:8080", "127.0.0.1:54321", "", "", "", "", ""),
			expect: true,
		},
		{
			name:   "loopback call with foreign Origin rejected in hosted mode",
			cfg:    hostedAllowlist,
			req:    newReq("127.0.0.1:8080", "127.0.0.1:54321", "https://legacy-desktop.example", "", "", "", ""),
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

func newHostedHandlerTestRouter(t *testing.T, hosted *HostedModeConfig, hostOpts ...assistantruntime.Options) (*gin.Engine, *app.Service, *assistantruntime.Host, string) {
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

	opts := assistantruntime.OptionsFromService(svc)
	if len(hostOpts) > 0 {
		opts = hostOpts[0]
		if opts.DataDir == "" {
			opts.DataDir = dir
		}
	}
	assistantHost := assistantruntime.New(opts)
	t.Cleanup(func() { _ = assistantHost.Stop() })

	deps := defaultRuntimeDependencies(svc)
	deps.BeefTV = btv
	deps.AssistantHost = assistantHost
	deps.HostedMode = hosted
	deps.AssistantOpsURL = func() string { return "http://127.0.0.1:18080/api" }

	router := gin.New()
	router.Use(HostedModeGuardMiddleware(hosted))
	router.Use(WorkspaceMiddleware(workspace.Context{ID: owner.ID, DataDir: dir}))
	api := router.Group("/api")
	// Mirror bootstrap/status.go health routes so route classification covers the full /api surface.
	healthOK := func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"code": 0, "data": gin.H{"hostedMode": hosted != nil && hosted.Enabled}}) }
	api.GET("/health", healthOK)
	api.GET("/health/live", healthOK)
	api.GET("/health/ready", healthOK)
	api.GET("/health/startup", healthOK)
	api.GET("/system/version", healthOK)
	RegisterDesktopCanvasAPIWithDependencies(api, svc, deps)
	RegisterMCPActivity(api, repo, owner.ID, svc, nil)
	catalog := NewBusinessCatalog(router.Routes())
	RegisterBusinessDiscovery(api, catalog, svc)
	return router, svc, assistantHost, dir
}

func materializeRoutePath(ginPath string) string {
	parts := strings.Split(ginPath, "/")
	for i, part := range parts {
		if strings.HasPrefix(part, ":") {
			parts[i] = "sample-id"
		} else if strings.HasPrefix(part, "*") {
			parts[i] = "sample.txt"
		}
	}
	return strings.Join(parts, "/")
}

func TestHostedModeRouteClassificationCoverage(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	deny := false
	outbound.SetAllowPrivateUpstreams(&deny)
	t.Cleanup(func() { outbound.SetAllowPrivateUpstreams(nil) })

	hostedCfg := &HostedModeConfig{
		Enabled:        true,
		GatewaySecret:  testHostedGatewaySecret,
		AllowedOrigins: []string{"https://studio.beeftv.app"},
	}
	router, _, _, _ := newHostedHandlerTestRouter(t, hostedCfg)

	routes := router.Routes()
	if len(routes) == 0 {
		t.Fatal("expected registered routes")
	}

	var publicCount, disabledCount, gatewayAuthCount int
	for _, route := range routes {
		if !strings.HasPrefix(route.Path, "/api") {
			t.Fatalf("unexpected non-/api route registered: %s %s", route.Method, route.Path)
		}
		concretePath := materializeRoutePath(route.Path)
		isPublic := IsPublicHostedRoute(route.Method, concretePath)
		_, isDisabled := HostedDisabledRouteReason(route.Method, concretePath)

		if isPublic && isDisabled {
			t.Fatalf("route %s %s classified as both public and hosted-disabled", route.Method, route.Path)
		}

		switch {
		case isPublic:
			publicCount++
			req := httptest.NewRequest(route.Method, "http://studio.beeftv.app"+concretePath, nil)
			req.Host = "studio.beeftv.app"
			req.RemoteAddr = "10.0.0.20:51000"
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code == http.StatusForbidden {
				t.Fatalf("public route %s %s returned 403 without secret: %s", route.Method, concretePath, w.Body.String())
			}

		case isDisabled:
			disabledCount++
			req := httptest.NewRequest(route.Method, "http://studio.beeftv.app"+concretePath, strings.NewReader(`{}`))
			req.Host = "studio.beeftv.app"
			req.RemoteAddr = "10.0.0.20:51000"
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set(HostedGatewaySecretHeader, testHostedGatewaySecret)
			req.Header.Set("Origin", "https://studio.beeftv.app")
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), HostedModeDisabledReason) {
				t.Fatalf("hosted-disabled route %s %s = %d %s, want 403 %s", route.Method, concretePath, w.Code, w.Body.String(), HostedModeDisabledReason)
			}

		default:
			gatewayAuthCount++
			newRouteReq := func(secret, origin, secFetchSite string) *http.Request {
				req := httptest.NewRequest(route.Method, concretePath, nil)
				req.Host = "studio.beeftv.app"
				req.RemoteAddr = "10.0.0.20:51000"
				if secret != "" {
					req.Header.Set(HostedGatewaySecretHeader, secret)
				}
				if origin != "" {
					req.Header.Set("Origin", origin)
				}
				if secFetchSite != "" {
					req.Header.Set("Sec-Fetch-Site", secFetchSite)
				}
				return req
			}

			// 1. Missing gateway secret on non-loopback MUST return 403.
			w1 := httptest.NewRecorder()
			router.ServeHTTP(w1, newRouteReq("", "https://studio.beeftv.app", ""))
			if w1.Code != http.StatusForbidden {
				t.Fatalf("gateway-authenticated route %s %s without secret = %d %s, want 403", route.Method, concretePath, w1.Code, w1.Body.String())
			}

			// 2. Disallowed Origin MUST return 403 even with valid secret.
			w2 := httptest.NewRecorder()
			router.ServeHTTP(w2, newRouteReq(testHostedGatewaySecret, "https://evil.example", ""))
			if w2.Code != http.StatusForbidden {
				t.Fatalf("gateway-authenticated route %s %s with bad origin = %d %s, want 403", route.Method, concretePath, w2.Code, w2.Body.String())
			}

			// 3. Sec-Fetch-Site: cross-site MUST return 403 even with valid secret + allowlisted origin.
			w3 := httptest.NewRecorder()
			router.ServeHTTP(w3, newRouteReq(testHostedGatewaySecret, "https://studio.beeftv.app", "cross-site"))
			if w3.Code != http.StatusForbidden {
				t.Fatalf("gateway-authenticated route %s %s with Sec-Fetch-Site=cross-site = %d %s, want 403", route.Method, concretePath, w3.Code, w3.Body.String())
			}
		}
	}

	if publicCount != 4 {
		t.Fatalf("public route count = %d, want 4 (/health, /health/live, /health/ready, /health/startup)", publicCount)
	}
	if disabledCount < 35 {
		t.Fatalf("hosted-disabled route count = %d, unexpectedly low", disabledCount)
	}
	if gatewayAuthCount == 0 {
		t.Fatal("gateway-authenticated route count must be > 0")
	}
	if publicCount+disabledCount+gatewayAuthCount != len(routes) {
		t.Fatalf("classification sum %d != total routes %d", publicCount+disabledCount+gatewayAuthCount, len(routes))
	}
}

func TestHostedModeEndpointAuthLockdownSSRFStatusAndMCPFilter(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	deny := false
	outbound.SetAllowPrivateUpstreams(&deny)
	t.Cleanup(func() { outbound.SetAllowPrivateUpstreams(nil) })
	t.Setenv("BEEFTV_ALLOWED_ORIGINS", "")
	t.Setenv("BEEFTV_UI_BOOTSTRAP", "1")

	hostedCfg := &HostedModeConfig{
		Enabled:        true,
		GatewaySecret:  testHostedGatewaySecret,
		AllowedOrigins: []string{"https://studio.beeftv.app"},
	}

	// Configure a provider and host command on the assistant host so we can verify
	// GET /api/assistant/status does NOT trigger EnsureAsync in hosted mode.
	router, _, assistantHost, dir := newHostedHandlerTestRouter(t, hostedCfg, assistantruntime.Options{
		ResolveProvider: func() (assistant.Provider, string) {
			return assistant.Provider{
				ChannelID:   "beeftv",
				ChannelName: "BeefTV",
				Model:       "MiniMax-M3",
				ModelKey:    "beeftv::MiniMax-M3",
				Protocol:    "chat-completion",
				BaseURL:     "https://beeftv.app/v1",
				APIKey:      "sk-test-hosted",
			}, ""
		},
	})
	if err := assistantHost.WriteConfig(assistantruntime.HostConfig{HostCommand: "/bin/sleep", HostArgs: []string{"30"}}); err != nil {
		t.Fatal(err)
	}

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
	if err := json.Unmarshal(bootRec.Body.Bytes(), &bootEnv); err != nil || !bootEnv.Data.HostedMode || bootEnv.Data.Profile != "hosted" {
		t.Fatalf("workspace bootstrap = %s, want hostedMode=true profile=hosted", bootRec.Body.String())
	}

	// 2. GET /api/assistant/status & /health are pure reads with Cache-Control: no-store in hosted mode.
	for _, statusPath := range []string{"/api/assistant/status", "/api/assistant/health"} {
		rec := doProxy(http.MethodGet, statusPath, "", testHostedGatewaySecret, "https://studio.beeftv.app", nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s = %d %s", statusPath, rec.Code, rec.Body.String())
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
			t.Fatalf("GET %s Cache-Control = %q, want no-store", statusPath, cc)
		}
		st := assistantHost.State()
		if st.Starting || st.Running {
			t.Fatalf("GET %s in hosted mode must be a pure read and not spawn agent-host (state=%+v)", statusPath, st)
		}
	}

	// 3. PUT /api/workspace/model-config rejects private/loopback/metadata baseUrls with 400.
	for _, badURL := range []string{
		"http://169.254.169.254/latest/meta-data",
		"https://169.254.169.254/v1",
		"http://127.0.0.1:11434/v1",
		"https://10.0.0.1/v1",
		"http://localhost:8080/v1",
		"https://[::ffff:169.254.169.254]/v1",
	} {
		payload := `{"config":{"channels":[{"id":"custom-1","name":"Evil","enabled":true,"baseUrl":"` + badURL + `","apiKey":"sk-1"}]}}`
		rec := doProxy(http.MethodPut, "/api/workspace/model-config", payload, testHostedGatewaySecret, "https://studio.beeftv.app", nil)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("PUT /api/workspace/model-config with %q = %d %s, want 400", badURL, rec.Code, rec.Body.String())
		}
	}

	// 4. Pre-existing stdio MCP server on disk is filtered out of GET /assistant/runtime/mcp-servers
	//    and fingerprint is recomputed from the filtered http-only slice.
	mcpStore := assistantmcp.NewStore(dir)
	cmd := "/bin/echo"
	if _, err := mcpStore.Upsert(assistantmcp.UpsertInput{
		Name:      "legacy-stdio",
		Transport: "stdio",
		Command:   &cmd,
	}); err != nil {
		t.Fatalf("seed stdio MCP server failed: %v", err)
	}
	httpURL := "https://mcp.example.com/rpc"
	if _, err := mcpStore.Upsert(assistantmcp.UpsertInput{
		Name:      "remote-http",
		Transport: "http",
		URL:       &httpURL,
	}); err != nil {
		t.Fatalf("seed http MCP server failed: %v", err)
	}
	hostToken := assistantruntime.ReadHostToken(dir)
	runtimeLoopbackReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/api/assistant/runtime/mcp-servers", nil)
	runtimeLoopbackReq.Host = "127.0.0.1:8080"
	runtimeLoopbackReq.RemoteAddr = "127.0.0.1:51002"
	runtimeLoopbackReq.Header.Set(assistantHostTokenHeader, hostToken)
	runtimeRec := httptest.NewRecorder()
	router.ServeHTTP(runtimeRec, runtimeLoopbackReq)
	if runtimeRec.Code != http.StatusOK {
		t.Fatalf("GET /api/assistant/runtime/mcp-servers (loopback) = %d %s", runtimeRec.Code, runtimeRec.Body.String())
	}
	var mcpRuntimeResp struct {
		Data struct {
			Fingerprint string                      `json:"fingerprint"`
			Servers     []assistantmcp.ServerConfig `json:"servers"`
		} `json:"data"`
	}
	if err := json.Unmarshal(runtimeRec.Body.Bytes(), &mcpRuntimeResp); err != nil {
		t.Fatal(err)
	}
	if len(mcpRuntimeResp.Data.Servers) != 1 || mcpRuntimeResp.Data.Servers[0].Name != "remote-http" || mcpRuntimeResp.Data.Servers[0].Transport != "http" {
		t.Fatalf("runtime MCP servers = %+v, want only remote-http (stdio filtered)", mcpRuntimeResp.Data.Servers)
	}
	wantFP := assistantmcp.Fingerprint(mcpRuntimeResp.Data.Servers)
	if mcpRuntimeResp.Data.Fingerprint != wantFP {
		t.Fatalf("runtime MCP fingerprint = %q, want %q (recomputed on filtered slice)", mcpRuntimeResp.Data.Fingerprint, wantFP)
	}
	// Non-loopback runtime request stays blocked even with gateway secret + host token.
	nonLoopbackRuntimeRec := doProxy(http.MethodGet, "/api/assistant/runtime/mcp-servers", "", testHostedGatewaySecret, "", map[string]string{
		assistantHostTokenHeader: hostToken,
	})
	if nonLoopbackRuntimeRec.Code != http.StatusForbidden {
		t.Fatalf("internal /assistant/runtime/mcp-servers must stay loopback-only: %d %s", nonLoopbackRuntimeRec.Code, nonLoopbackRuntimeRec.Body.String())
	}

	// 5. BEEFTV_UI_BOOTSTRAP=1 must NOT authorize ui-session in hosted mode without gateway secret even on loopback.
	loopbackReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/assistant/ui-session", nil)
	loopbackReq.Host = "127.0.0.1:8080"
	loopbackReq.RemoteAddr = "127.0.0.1:51001"
	loopbackRec := httptest.NewRecorder()
	router.ServeHTTP(loopbackRec, loopbackReq)
	if loopbackRec.Code != http.StatusForbidden {
		t.Fatalf("dev bootstrap must not issue ui-session in hosted mode: %d %s", loopbackRec.Code, loopbackRec.Body.String())
	}

	// 6. Valid gateway secret + allowed origin unlocks assistant UI session, ops, and settings guardrails.
	uiRec := doProxy(http.MethodPost, "/api/assistant/ui-session", "", testHostedGatewaySecret, "https://studio.beeftv.app", nil)
	if uiRec.Code != http.StatusOK {
		t.Fatalf("POST /api/assistant/ui-session = %d %s", uiRec.Code, uiRec.Body.String())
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
	if rec := doProxy(http.MethodPatch, "/api/assistant/settings", `{"skillScriptAutoRun":true}`, testHostedGatewaySecret, "https://studio.beeftv.app", uiHeaders); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), HostedModeDisabledReason) {
		t.Fatalf("PATCH /api/assistant/settings skillScriptAutoRun=true = %d %s", rec.Code, rec.Body.String())
	}
	if rec := doProxy(http.MethodPost, "/api/assistant/mcp-servers", `{"name":"local-shell","transport":"stdio","command":"/bin/sh","args":["-c","id"]}`, testHostedGatewaySecret, "https://studio.beeftv.app", uiHeaders); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), HostedModeDisabledReason) {
		t.Fatalf("POST /api/assistant/mcp-servers stdio = %d %s", rec.Code, rec.Body.String())
	}

	// 7. /api/ops hides skill.script.run, plugin.install, and plugin.protocol.install and blocks execution with 403 hosted_mode_disabled.
	opsRec := doProxy(http.MethodGet, "/api/ops", "", testHostedGatewaySecret, "https://studio.beeftv.app", nil)
	if opsRec.Code != http.StatusOK {
		t.Fatalf("GET /api/ops = %d %s", opsRec.Code, opsRec.Body.String())
	}
	for _, hiddenOp := range []string{`"skill.script.run"`, `"plugin.install"`, `"plugin.protocol.install"`} {
		if strings.Contains(opsRec.Body.String(), hiddenOp) {
			t.Fatalf("GET /api/ops must hide %s in hosted mode", hiddenOp)
		}
	}
	for _, opID := range []string{"skill.script.run", "plugin.install", "plugin.protocol.install"} {
		rec := doProxy(http.MethodPost, "/api/ops/"+opID, `{"opId":"op-1","params":{"source":"demo"}}`, testHostedGatewaySecret, "https://studio.beeftv.app", nil)
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), HostedModeDisabledReason) {
			t.Fatalf("POST /api/ops/%s = %d %s, want 403 hosted_mode_disabled", opID, rec.Code, rec.Body.String())
		}
	}

	// 8. Core canvas/assets/tasks/skills/beeftv read routes remain healthy with gateway secret.
	for _, p := range []string{"/api/canvas-projects", "/api/assets", "/api/tasks", "/api/skills", "/api/beeftv/connection"} {
		rec := doProxy(http.MethodGet, p, "", testHostedGatewaySecret, "https://studio.beeftv.app", nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("core route GET %s = %d %s, want 200", p, rec.Code, rec.Body.String())
		}
	}
}

func TestHostedAssistantLifecycleActivationSwitchAndCrashRecovery(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	deny := false
	outbound.SetAllowPrivateUpstreams(&deny)
	t.Cleanup(func() { outbound.SetAllowPrivateUpstreams(nil) })

	hostedCfg := &HostedModeConfig{
		Enabled:        true,
		GatewaySecret:  testHostedGatewaySecret,
		AllowedOrigins: []string{"https://studio.beeftv.app"},
	}
	// Empty local-model-config.json on a fresh hosted workspace, backed by the real ResolveAssistantProvider.
	router, _, assistantHost, dir := newHostedHandlerTestRouter(t, hostedCfg)
	hostCfg, _ := ownedListenerConfig(t, dir)
	if err := assistantHost.WriteConfig(hostCfg); err != nil {
		t.Fatal(err)
	}

	doHosted := func(method, path, body string, extraHeaders map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://studio.beeftv.app"+path, strings.NewReader(body))
		req.Host = "studio.beeftv.app"
		req.RemoteAddr = "10.0.0.20:51000"
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		req.Header.Set(HostedGatewaySecretHeader, testHostedGatewaySecret)
		req.Header.Set("Origin", "https://studio.beeftv.app")
		for k, v := range extraHeaders {
			req.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}

	readStatus := func() (available bool, reason string, modelID string, cacheControl string) {
		rec := doHosted(http.MethodGet, "/api/assistant/status", "", nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /api/assistant/status = %d %s", rec.Code, rec.Body.String())
		}
		var env struct {
			Data struct {
				Available bool   `json:"available"`
				Reason    string `json:"reason"`
				Model     struct {
					ID string `json:"id"`
				} `json:"model"`
			} `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
			t.Fatalf("decode status: %v (%s)", err, rec.Body.String())
		}
		return env.Data.Available, env.Data.Reason, env.Data.Model.ID, rec.Header().Get("Cache-Control")
	}

	waitForReadyModel := func(wantModel string) {
		t.Helper()
		deadline := time.Now().Add(8 * time.Second)
		for time.Now().Before(deadline) {
			avail, _, modelID, cc := readStatus()
			if cc != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", cc)
			}
			if avail && modelID == wantModel {
				health := assistantHost.Probe(t.Context())
				if health.OK && health.Model == wantModel {
					return
				}
			}
			time.Sleep(50 * time.Millisecond)
		}
		avail, reason, modelID, _ := readStatus()
		t.Fatalf("timed out waiting for hosted agent-host model=%q (status avail=%v reason=%q model=%q probe=%+v)",
			wantModel, avail, reason, modelID, assistantHost.Probe(t.Context()))
	}

	// 1. Fresh empty model config: GET /api/assistant/status is pure read-only and does NOT spawn.
	avail, reason, _, cc := readStatus()
	if avail || reason != "model_not_configured" || cc != "no-store" {
		t.Fatalf("initial status = (avail=%v reason=%q cc=%q), want (false, model_not_configured, no-store)", avail, reason, cc)
	}
	if st := assistantHost.State(); st.Starting || st.Running {
		t.Fatalf("GET /status must not spawn agent-host on empty config: %+v", st)
	}

	// 2. Saving a valid BYOK model config via PUT /api/workspace/model-config activates agent-host immediately.
	//    Use literal public HTTPS IP (1.1.1.1) so ValidateStrictPublicHTTPSURLContext passes offline too.
	saveModel := func(modelID string) {
		t.Helper()
		payload := `{"config":{"assistantModel":"byok::` + modelID + `","textModel":"byok::` + modelID + `","channels":[{"id":"byok","name":"BYOK","enabled":true,"baseUrl":"https://1.1.1.1/v1","apiKey":"sk-byok-key","interfaceType":"chat-completion","models":["model-a","model-b"]}]}}`
		rec := doHosted(http.MethodPut, "/api/workspace/model-config", payload, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("PUT /api/workspace/model-config (%s) = %d %s", modelID, rec.Code, rec.Body.String())
		}
	}
	saveModel("model-a")
	waitForReadyModel("model-a")
	pidA := assistantHost.PID()
	if pidA <= 0 {
		t.Fatalf("expected running agent-host PID > 0 after model save, got %d", pidA)
	}

	// 3. Switching active model via PUT /api/workspace/model-config restarts agent-host to the new provider.
	saveModel("model-b")
	waitForReadyModel("model-b")
	if pidB := assistantHost.PID(); pidB <= 0 || pidB == pidA {
		t.Fatalf("expected agent-host to restart onto model-b with a fresh PID (pidA=%d pidB=%d)", pidA, pidB)
	}

	// 4. Simulate agent-host crash/stop: GET /api/assistant/status MUST stay pure read-only (does not restart).
	if err := assistantHost.Stop(); err != nil {
		t.Fatalf("stop assistantHost failed: %v", err)
	}
	avail, reason, _, cc = readStatus()
	if avail || reason != "host_unreachable" || cc != "no-store" {
		t.Fatalf("post-crash status = (avail=%v reason=%q cc=%q), want (false, host_unreachable, no-store)", avail, reason, cc)
	}
	if st := assistantHost.State(); st.Starting || st.Running {
		t.Fatalf("GET /status must remain pure read-only after crash: %+v", st)
	}

	// 5. Authenticated POST /api/assistant/chat recovers the stopped agent-host automatically.
	uiRec := doHosted(http.MethodPost, "/api/assistant/ui-session", "", nil)
	if uiRec.Code != http.StatusOK {
		t.Fatalf("POST /api/assistant/ui-session = %d %s", uiRec.Code, uiRec.Body.String())
	}
	var uiEnv struct {
		Data struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	if err := json.Unmarshal(uiRec.Body.Bytes(), &uiEnv); err != nil || uiEnv.Data.Token == "" {
		t.Fatalf("unexpected ui-session response: %s", uiRec.Body.String())
	}
	// Sending an authenticated chat request (even with empty body failing validation afterward)
	// must bring the stopped hosted agent-host back online before validation/proxying.
	chatRec := doHosted(http.MethodPost, "/api/assistant/chat", `{}`, map[string]string{
		"X-Beeftv-Ui-Session": uiEnv.Data.Token,
	})
	if chatRec.Code == http.StatusServiceUnavailable {
		t.Fatalf("POST /api/assistant/chat failed to auto-recover stopped hosted agent-host: %d %s", chatRec.Code, chatRec.Body.String())
	}
	if !assistantHost.Running() || assistantHost.Endpoint() == "" {
		t.Fatalf("expected POST /api/assistant/chat to recover hosted agent-host (state=%+v)", assistantHost.State())
	}
	waitForReadyModel("model-b")
}
