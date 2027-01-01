package handler

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/webauth"

	"github.com/gin-gonic/gin"
)

func buildTestWebGuardEngine(t *testing.T) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	prevWebMode := operations.IsWebMode()
	operations.SetWebMode(true)
	t.Cleanup(func() { operations.SetWebMode(prevWebMode) })

	dir := t.TempDir()
	db, err := database.Open(database.Config{Driver: "sqlite", DSN: filepath.Join(dir, "guard.db")})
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

	key, _ := webauth.ParseSessionKey("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	webAuthSvc, err := webauth.NewService(db, webauth.Config{
		BeefTVOrigin:      beeftv.ProductionOrigin,
		WebPublicOrigin:   "https://web.beeftv.cn",
		AllowedOrigins:    []string{"https://web.beeftv.cn"},
		ClientSecret:      "guard-test-client-secret-1234",
		SessionKey:        key,
		SessionTTL:        time.Hour,
		MembershipCacheTTL: time.Minute,
	}, nil)
	if err != nil {
		t.Fatalf("webauth.NewService: %v", err)
	}
	btSvc, err := beeftv.NewWebService(beeftv.WebOptions{Origin: beeftv.ProductionOrigin})
	if err != nil {
		t.Fatalf("beeftv.NewWebService: %v", err)
	}
	t.Cleanup(btSvc.Close)

	repo := repository.New(db)
	svc := app.NewLocal(repo, dir)
	svc.SetBeefTV(btSvc)

	r := gin.New()
	r.Use(MarkWebMode())
	r.Use(WebModeGuardMiddleware())
	api := r.Group("/api")
	api.Use(WebAuthMiddleware(webAuthSvc, "agent-host-shared-secret-value", dir))
	RegisterWebAuthRoutes(api, webAuthSvc)
	RegisterDesktopCanvasAPIWithDependencies(api, svc, RuntimeDependencies{
		BeefTV:  btSvc,
		WebMode: true,
		WebAuth: webAuthSvc,
	})
	return r
}

func TestWebModeRouteGuardEnumerationAndTraversal(t *testing.T) {
	r := buildTestWebGuardEngine(t)

	hostOnlyCases := []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/media/ticket-1"},
		{http.MethodGet, "/api/local-mounts"},
		{http.MethodPost, "/api/local-mounts"},
		{http.MethodGet, "/api//local-mounts"},
		{http.MethodGet, "/api/web-auth/../local-mounts"},
		{http.MethodGet, "/api/plugins/beeftv-plugin-eagle-asset-connector/status"},
		{http.MethodPost, "/api/plugins/install"},
		{http.MethodPost, "/api/plugins/partners/sync"},
		{http.MethodPost, "/api/plugins"},
		{http.MethodDelete, "/api/plugins/demo"},
		{http.MethodPost, "/api/plugins/demo/enable"},
		{http.MethodPost, "/api/plugins/demo/disable"},
		{http.MethodGet, "/api/workspace/network-proxy"},
		{http.MethodPut, "/api/workspace/network-proxy"},
		{http.MethodGet, "/api/workspace/settings"},
		{http.MethodPatch, "/api/workspace/settings"},
		{http.MethodGet, "/api/workspace/web-search-config"},
		{http.MethodPut, "/api/workspace/web-search-config"},
		{http.MethodGet, "/api/cloud-sync/status"},
		{http.MethodGet, "/api/cloud-sync/canvases"},
		{http.MethodGet, "/api/cloud-sync/preferences/status"},
		{http.MethodGet, "/api/assistant/personalization"},
		{http.MethodPut, "/api/assistant/personalization"},
		{http.MethodGet, "/api/assistant/settings"},
		{http.MethodPut, "/api/assistant/settings"},
		{http.MethodGet, "/api/workspace/model-config"},
		{http.MethodPut, "/api/workspace/model-config"},
		{http.MethodPost, "/api/workspace/model-config/recover-corrupt"},
		{http.MethodPost, "/api/plugins/demo/load-error"},
		{http.MethodPost, "/api/ai/custom"},
		{http.MethodGet, "/api/ai/models"},
		{http.MethodGet, "/api/ai/request-urls"},
		{http.MethodPost, "/api/skills/install"},
		{http.MethodPost, "/api/skills/install/github"},
		{http.MethodPost, "/api/skills/market/install"},
		{http.MethodPost, "/api/skills/demo/sync"},
		{http.MethodPost, "/api/assistant/turns/t1/script-proposals/p1/run"},
		{http.MethodGet, "/api/ops/clients"},
		{http.MethodPost, "/api/ops/clients"},
		{http.MethodGet, "/api/agent-clients"},
		{http.MethodPost, "/api/assistant/host/start"},
		{http.MethodGet, "/api/assistant/mcp-servers"},
		{http.MethodPost, "/api/depth-captures"},
		{http.MethodGet, "/api/storage/cleanup-preview"},
		{http.MethodPost, "/api/storage/cleanup"},
		{http.MethodGet, "/api/resources/storage-usage"},
		{http.MethodDelete, "/api/resources/playback-cache"},
		{http.MethodPost, "/api/resources/uploads"},
		{http.MethodPut, "/api/resources/uploads/upload-1/parts/0"},
		{http.MethodPost, "/api/resources/uploads/upload-1/complete"},
		{http.MethodPost, "/api/resources/res-1/frames"},
		{http.MethodPost, "/api/resources/res-1/crop"},
		{http.MethodPost, "/api/beeftv/connection/start"},
		{http.MethodPost, "/api/beeftv/connection/cancel"},
		{http.MethodPost, "/api/beeftv/connection/disconnect"},
		{http.MethodPost, "/api/beeftv/connection/open-wallet"},
		{http.MethodPost, "/api/beeftv/connection/topup/close-window"},
		{http.MethodGet, "/api/diagnostics/bundle"},
	}

	for _, tc := range hostOnlyCases {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s %s: status=%d body=%s (expected 403)", tc.method, tc.path, rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), `"web_mode_disabled"`) {
			t.Fatalf("%s %s: expected reason web_mode_disabled, got %s", tc.method, tc.path, rec.Body.String())
		}
	}

	// Enumerate registered routes to ensure every blocked prefix is enforced.
	for _, route := range r.Routes() {
		if _, shouldBlock := WebDisabledRouteReason(route.Method, route.Path); shouldBlock {
			concretePath := strings.ReplaceAll(route.Path, ":id", "id1")
			concretePath = strings.ReplaceAll(concretePath, ":turnId", "turn1")
			concretePath = strings.ReplaceAll(concretePath, ":proposalId", "prop1")
			req := httptest.NewRequest(route.Method, concretePath, nil)
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"web_mode_disabled"`) {
				t.Fatalf("registered host-local route %s %s bypassed guard: status=%d body=%s", route.Method, route.Path, rec.Code, rec.Body.String())
			}
		}
	}
}

func TestWebCSRFAndDisabledOpsMatrix(t *testing.T) {
	allowed := map[string]struct{}{
		"https://web.beeftv.cn": {},
	}
	csrfCases := []struct {
		name         string
		origin       string
		referer      string
		secFetchSite string
		wantAllow    bool
	}{
		{"allowed_origin", "https://web.beeftv.cn", "", "same-origin", true},
		{"evil_origin", "https://evil.example", "", "cross-site", false},
		{"cross_site_with_matching_origin", "https://web.beeftv.cn", "", "cross-site", false},
		{"missing_origin_sec_none", "", "", "none", false},
		{"missing_origin_sec_same_site", "", "", "same-site", false},
		{"missing_origin_sec_same_origin", "", "", "same-origin", true},
		{"referer_allowed", "", "https://web.beeftv.cn/canvas/1", "", true},
		{"referer_disallowed", "", "https://evil.example/page", "", false},
	}
	for _, tc := range csrfCases {
		req := httptest.NewRequest(http.MethodPost, "/api/web-auth/callback", nil)
		if tc.origin != "" {
			req.Header.Set("Origin", tc.origin)
		}
		if tc.referer != "" {
			req.Header.Set("Referer", tc.referer)
		}
		if tc.secFetchSite != "" {
			req.Header.Set("Sec-Fetch-Site", tc.secFetchSite)
		}
		reason, _, ok := validateBrowserMutationOrigin(req, allowed, false)
		if ok != tc.wantAllow {
			t.Fatalf("%s: ok=%v reason=%q want=%v", tc.name, ok, reason, tc.wantAllow)
		}
	}
	if isExemptCSRFPath("/api/web-auth/callback") {
		t.Fatal("POST /api/web-auth/callback must not be exempt from CSRF checks")
	}

	disabledOps := []string{
		"localmount.list", "plugin.install", "skill.script.run",
		"skill.market.install", "skill.github.install",
		"workspace.diagnose", "workspace.web_search.configure", "workspace.settings.get", "workspace.settings.update",
		"workspace.storage.cleanup", "workspace.channel.update",
		"workspace.cloud_sync.run", "business.execute",
	}
	for _, op := range disabledOps {
		if !operations.IsOpDisabledInWebMode(op) {
			t.Fatalf("expected operation %q to be disabled in web mode", op)
		}
	}
	if operations.IsOpDisabledInWebMode("canvas.read") {
		t.Fatal("canvas.read must remain enabled in web mode")
	}

	// Verify sandbox flag unlocks ONLY skill.script.run and its confirmation route.
	prevSB := operations.IsWebSkillScriptSandboxEnabled()
	operations.SetWebSkillScriptSandboxEnabled(true)
	t.Cleanup(func() { operations.SetWebSkillScriptSandboxEnabled(prevSB) })
	if operations.IsOpDisabledInWebMode("skill.script.run") {
		t.Fatal("skill.script.run must be enabled when sandbox flag is true")
	}
	if _, blocked := WebDisabledRouteReason(http.MethodPost, "/api/assistant/turns/t1/script-proposals/p1/run"); blocked {
		t.Fatal("script proposal confirm route must be enabled when sandbox flag is true")
	}
	if !operations.IsOpDisabledInWebMode("skill.github.install") {
		t.Fatal("skill.github.install must remain disabled even when sandbox flag is true")
	}
}

func TestBuildWebAssistantTurnEnvelopeStripsSpoofedAuth(t *testing.T) {
	gin.SetMode(gin.TestMode)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/assistant/turns", nil)
	WithWebPrincipal(c, &WebPrincipal{
		User:            &model.User{ID: "beeftv:42"},
		RawSessionToken: "real-session-cookie",
		Credential:      beeftv.Credential{APIKey: "sk-real-key", BaseURL: "https://beeftv.cn"},
		EffectiveTeamID: "team_studio_7",
		TenantKey:       "beeftv:42#team:team_studio_7",
	})
	rawInput := `{"message":"hi","model":"gemini-2.5-pro","runtimeAuth":{"apiKey":"sk-spoofed"},"opsForwardHeaders":{"X-Beeftv-User-Id":"beeftv:999"}}`
	out, err := buildWebAssistantTurnEnvelope(c, []byte(rawInput))
	if err != nil {
		t.Fatalf("buildWebAssistantTurnEnvelope: %v", err)
	}
	s := string(out)
	if strings.Contains(s, "sk-spoofed") || strings.Contains(s, "beeftv:999") {
		t.Fatalf("spoofed auth/headers survived envelope: %s", s)
	}
	if !strings.Contains(s, "sk-real-key") || !strings.Contains(s, "beeftv:42") || !strings.Contains(s, "team_studio_7") || !strings.Contains(s, "real-session-cookie") {
		t.Fatalf("server credentials missing from envelope: %s", s)
	}

	// Empty model defaults to DefaultManagedAssistantModel, and channel-prefixed models strip the prefix.
	emptyOut, err := buildWebAssistantTurnEnvelope(c, []byte(`{"message":"hello"}`))
	if err != nil {
		t.Fatalf("buildWebAssistantTurnEnvelope(empty model): %v", err)
	}
	var emptyParsed map[string]any
	if err := json.Unmarshal(emptyOut, &emptyParsed); err != nil {
		t.Fatalf("unmarshal emptyOut: %v", err)
	}
	emptyAuth, _ := emptyParsed["runtimeAuth"].(map[string]any)
	if got := emptyAuth["modelId"]; got != beeftv.DefaultManagedAssistantModel {
		t.Fatalf("empty modelId = %v, want %q", got, beeftv.DefaultManagedAssistantModel)
	}

	prefixedOut, err := buildWebAssistantTurnEnvelope(c, []byte(`{"message":"hello","model":"beeftv-official::deepseek-v4.1-flash"}`))
	if err != nil {
		t.Fatalf("buildWebAssistantTurnEnvelope(prefixed model): %v", err)
	}
	var prefixedParsed map[string]any
	if err := json.Unmarshal(prefixedOut, &prefixedParsed); err != nil {
		t.Fatalf("unmarshal prefixedOut: %v", err)
	}
	prefixedAuth, _ := prefixedParsed["runtimeAuth"].(map[string]any)
	if got := prefixedAuth["modelId"]; got != "deepseek-v4.1-flash" {
		t.Fatalf("prefixed modelId = %v, want %q", got, "deepseek-v4.1-flash")
	}
	if !isWebPublicRoute(http.MethodGet, "/api/openapi.yaml") {
		t.Fatal("GET /api/openapi.yaml should be public in Web mode per OpenAPI spec")
	}
	if reason, blocked := WebDisabledRouteReason(http.MethodPost, "/api/workspace/model-config/capability"); !blocked || reason != "web_mode_disabled" {
		t.Fatalf("WebDisabledRouteReason(/api/workspace/model-config/capability) = (%q, %v), want (web_mode_disabled, true)", reason, blocked)
	}
	if _, err := buildWebAssistantTurnEnvelope(c, []byte(`{"message":"hello","model":"custom-ch::gpt-4"}`)); err == nil {
		t.Fatal("expected buildWebAssistantTurnEnvelope to reject custom channel prefix")
	} else {
		var appErr *app.AppError
		if !errors.As(err, &appErr) || appErr.Status != http.StatusForbidden || appErr.Reason != "web_mode_disabled" {
			t.Fatalf("unexpected custom channel assistant err = %#v", err)
		}
	}
}

func TestWebAuthDirectLoginHTTPAndFreeLockedWorkspace(t *testing.T) {
	gin.SetMode(gin.TestMode)
	prevWebMode := operations.IsWebMode()
	operations.SetWebMode(true)
	t.Cleanup(func() { operations.SetWebMode(prevWebMode) })

	authUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/oauth/web/methods":
			_, _ = w.Write([]byte(`{"success":true,"password_enabled":true,"wechat_enabled":true,"wechat_qrcode":"https://beeftv.cn/qr.png","phone_sms_enabled":false}`))
		case r.Method == http.MethodPost && r.URL.Path == "/api/oauth/web/direct-login":
			var req struct {
				Method   string `json:"method"`
				Username string `json:"username"`
				Password string `json:"password"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			switch req.Username {
			case "pro":
				_, _ = w.Write([]byte(`{"access_token":"sk-pro","token_id":1,"user":{"id":10,"username":"pro","display_name":"Pro 用户","email":"pro@beeftv.cn"},"membership":{"plan_code":"pro","plan_name":"Pro 专业版","scope":"personal","status":"active","web_access_enabled":true,"monthly_cloud_export_minutes":60},"spaces":[]}`))
			case "free":
				_, _ = w.Write([]byte(`{"access_token":"sk-free","token_id":2,"user":{"id":11,"username":"free","display_name":"Free 用户","email":"free@beeftv.cn"},"membership":{"plan_code":"free","plan_name":"Free 体验版","scope":"personal","status":"active","web_access_enabled":false,"monthly_cloud_export_minutes":0},"spaces":[]}`))
			case "2fa":
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"code":"two_fa_required","message":"请前往官网完成两步验证"}`))
			default:
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"code":"invalid_credentials","message":"账号或密码错误"}`))
			}
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer authUpstream.Close()

	dir := t.TempDir()
	db, err := database.Open(database.Config{Driver: "sqlite", DSN: filepath.Join(dir, "direct.db")})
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
	key, _ := webauth.ParseSessionKey("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	svc, err := webauth.NewService(db, webauth.Config{
		BeefTVOrigin:       authUpstream.URL,
		WebPublicOrigin:    "https://web.beeftv.cn",
		AllowedOrigins:     []string{"https://web.beeftv.cn"},
		ClientSecret:       "guard-test-client-secret-1234",
		SessionKey:         key,
		SessionTTL:         time.Hour,
		MembershipCacheTTL: time.Minute,
		AllowLoopbackHTTP:  true,
	}, authUpstream.Client())
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	appSvc := app.NewLocal(repository.New(db), dir)
	r := gin.New()
	api := r.Group("/api")
	api.Use(WebAuthMiddleware(svc, "agent-tok", dir))
	RegisterWebAuthRoutes(api, svc)
	RegisterWorkspaceRoutes(api, appSvc)
	api.GET("/canvas-projects", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"code": 0}) })

	// 1. Methods endpoint works unauthenticated.
	recMethods := httptest.NewRecorder()
	r.ServeHTTP(recMethods, httptest.NewRequest(http.MethodGet, "/api/web-auth/methods", nil))
	if recMethods.Code != http.StatusOK || !strings.Contains(recMethods.Body.String(), `"passwordEnabled":true`) {
		t.Fatalf("GET /api/web-auth/methods = %d %s", recMethods.Code, recMethods.Body.String())
	}

	doPost := func(path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "https://web.beeftv.cn")
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}

	// 2. Wrong password & 2FA responses.
	if rec := doPost("/api/web-auth/direct-login", `{"method":"password","username":"wrong","password":"x"}`); rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), `"invalid_credentials"`) {
		t.Fatalf("bad password = %d %s", rec.Code, rec.Body.String())
	}
	if rec := doPost("/api/web-auth/direct-login", `{"method":"password","username":"2fa","password":"x"}`); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"two_fa_required"`) {
		t.Fatalf("2fa = %d %s", rec.Code, rec.Body.String())
	}

	// 3. Free login sets cookie; /workspace/bootstrap succeeds with webAccessEnabled=false, while /canvas-projects blocks with 403.
	recFree := doPost("/api/web-auth/direct-login", `{"method":"password","username":"free","password":"ok"}`)
	if recFree.Code != http.StatusOK || len(recFree.Result().Cookies()) == 0 {
		t.Fatalf("free login = %d %s", recFree.Code, recFree.Body.String())
	}
	freeCookie := recFree.Result().Cookies()[0]

	reqBoot := httptest.NewRequest(http.MethodGet, "/api/workspace/bootstrap", nil)
	reqBoot.AddCookie(freeCookie)
	recBoot := httptest.NewRecorder()
	r.ServeHTTP(recBoot, reqBoot)
	if recBoot.Code != http.StatusOK || !strings.Contains(recBoot.Body.String(), `"authenticated":true`) || !strings.Contains(recBoot.Body.String(), `"webAccessEnabled":false`) {
		t.Fatalf("free bootstrap = %d %s", recBoot.Code, recBoot.Body.String())
	}

	reqGated := httptest.NewRequest(http.MethodGet, "/api/canvas-projects", nil)
	reqGated.AddCookie(freeCookie)
	recGated := httptest.NewRecorder()
	r.ServeHTTP(recGated, reqGated)
	if recGated.Code != http.StatusForbidden || !strings.Contains(recGated.Body.String(), `"web_membership_required"`) {
		t.Fatalf("free gated route = %d %s", recGated.Code, recGated.Body.String())
	}
}

func TestBuildWebRuntimeAuthPayloadModelExplicitAndCatalog(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/v1/models" {
			_, _ = w.Write([]byte(`{"data":[{"id":"deepseek-v4.1-flash","supported_endpoint_types":["openai"]},{"id":"claude-sonnet-4-6","supported_endpoint_types":["anthropic"]}]}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	beef, err := beeftv.NewWebService(beeftv.WebOptions{Origin: srv.URL, HTTPClient: srv.Client()})
	if err != nil {
		t.Fatalf("NewWebService: %v", err)
	}
	cred := beeftv.Credential{BaseURL: srv.URL, APIKey: "sk-test-catalog", AccountID: "1"}
	ctx := beeftv.WithRequestCredential(t.Context(), cred)

	implicit := buildWebRuntimeAuthPayloadForUser(ctx, beef, "", cred, "")
	if implicit["modelExplicit"] != false {
		t.Fatalf("expected modelExplicit=false for empty model, got %#v", implicit["modelExplicit"])
	}
	catalog, _ := implicit["catalogModels"].([]map[string]any)
	foundSonnet := false
	for _, item := range catalog {
		if item["modelId"] == "claude-sonnet-4-6" && item["modelApi"] == "anthropic-messages" {
			foundSonnet = true
		}
	}
	if len(catalog) != 2 || !foundSonnet {
		t.Fatalf("expected catalogModels with anthropic-messages mapping, got %#v", implicit["catalogModels"])
	}

	explicit := buildWebRuntimeAuthPayloadForUser(ctx, beef, "", cred, "beeftv::claude-sonnet-4-6")
	if explicit["modelExplicit"] != true || explicit["modelId"] != "claude-sonnet-4-6" || explicit["modelApi"] != "anthropic-messages" {
		t.Fatalf("unexpected explicit runtimeAuth: %#v", explicit)
	}
}

func TestAttachWebRuntimeAuthHeaderSetsEncodedAuthAndOpsHeaders(t *testing.T) {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/assistant/history?canvasId=c1", nil)
	c.Set(webModeGinKey, true)
	c.Set(webPrincipalGinKey, &WebPrincipal{
		User:            &model.User{ID: "u-1"},
		RawSessionToken: "sess-tok",
		EffectiveTeamID: "team-9",
		Credential: beeftv.Credential{
			BaseURL:   "https://api.beeftv.ai",
			APIKey:    "sk-header-test",
			AccountID: "acc-1",
		},
	})
	upstream := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:9999/history?canvasId=c1", nil)
	attachWebRuntimeAuthHeader(c, upstream)

	if got := upstream.Header.Get(assistantruntime.ForwardUserIDHeader); got != "u-1" {
		t.Fatalf("expected user id header u-1, got %q", got)
	}
	if got := upstream.Header.Get(assistantruntime.ForwardTeamIDHeader); got != "team-9" {
		t.Fatalf("expected team id header team-9, got %q", got)
	}
	if got := upstream.Header.Get(assistantruntime.ForwardWebSessionTokenHeader); got != "sess-tok" {
		t.Fatalf("expected session token header, got %q", got)
	}
	encoded := upstream.Header.Get(webRuntimeAuthHeader)
	if encoded == "" {
		t.Fatal("expected X-Beeftv-Runtime-Auth header to be set")
	}
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatalf("decode runtime auth header: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal runtime auth header: %v", err)
	}
	if decoded["apiKey"] != "sk-header-test" {
		t.Fatalf("expected apiKey sk-header-test, got %#v", decoded["apiKey"])
	}

	// Non-web mode request must be a no-op.
	w2 := httptest.NewRecorder()
	c2, _ := gin.CreateTestContext(w2)
	c2.Request = httptest.NewRequest(http.MethodGet, "/api/assistant/history?canvasId=c1", nil)
	upstream2 := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:9999/history?canvasId=c1", nil)
	attachWebRuntimeAuthHeader(c2, upstream2)
	if upstream2.Header.Get(webRuntimeAuthHeader) != "" {
		t.Fatalf("expected non-web mode not to attach runtime auth header")
	}
}

func TestDirectLoginRateLimitIgnoresSpoofedForwardedFor(t *testing.T) {
	gin.SetMode(gin.TestMode)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"success":false,"error":{"code":"invalid_credentials","message":"用户名或密码错误"}}`))
	}))
	defer upstream.Close()

	dir := t.TempDir()
	db, err := database.Open(database.Config{Driver: "sqlite", DSN: filepath.Join(dir, "ratelimit.db")})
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
	key, _ := webauth.ParseSessionKey("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	authSvc, err := webauth.NewService(db, webauth.Config{
		BeefTVOrigin:       upstream.URL,
		WebPublicOrigin:    "https://web.beeftv.cn",
		AllowedOrigins:     []string{"https://web.beeftv.cn"},
		ClientSecret:       "guard-test-client-secret-1234",
		SessionKey:         key,
		SessionTTL:         time.Hour,
		MembershipCacheTTL: time.Minute,
		AllowLoopbackHTTP:  true,
	}, upstream.Client())
	if err != nil {
		t.Fatalf("webauth.NewService: %v", err)
	}
	r := gin.New()
	api := r.Group("/api")
	RegisterWebAuthRoutes(api, authSvc)

	for i := 0; i < 13; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/web-auth/direct-login", strings.NewReader(`{"method":"password","username":"victim@example.com","password":"wrong"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Forwarded-For", fmt.Sprintf("203.0.113.%d", i+1))
		req.RemoteAddr = "198.51.100.10:12345"
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		if i < 12 && rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d = %d, want 401", i+1, rec.Code)
		}
		if i == 12 && (rec.Code != http.StatusTooManyRequests || !strings.Contains(rec.Body.String(), `"rate_limited"`)) {
			t.Fatalf("attempt 13 with spoofed XFF = %d %s, want 429 rate_limited", rec.Code, rec.Body.String())
		}
	}
}

func TestWebPublicShowcaseRouteAllowlist(t *testing.T) {
	if !isWebPublicRoute(http.MethodGet, "/api/beeftv/showcase") {
		t.Fatal("GET /api/beeftv/showcase should be publicly readable in Web Edition")
	}
	if isWebPublicRoute(http.MethodPost, "/api/beeftv/showcase/import-media") {
		t.Fatal("POST /api/beeftv/showcase/import-media must require authentication")
	}
	if isWebPublicRoute(http.MethodPost, "/api/beeftv/showcase/fetch-bundle") {
		t.Fatal("POST /api/beeftv/showcase/fetch-bundle must require authentication")
	}
}

func TestWebPublicShowcaseMiddlewareAndPerIPRateLimit(t *testing.T) {
	gin.SetMode(gin.TestMode)
	prevWebMode := operations.IsWebMode()
	operations.SetWebMode(true)
	t.Cleanup(func() { operations.SetWebMode(prevWebMode) })

	dir := t.TempDir()
	db, err := database.Open(database.Config{Driver: "sqlite", DSN: filepath.Join(dir, "showcase-guard.db")})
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

	upstreamHits := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/canvas/showcase" {
			upstreamHits++
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"success":true,"data":{"revision":"rev-1","cases":[]}}`))
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(upstream.Close)

	key, _ := webauth.ParseSessionKey("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	authSvc, err := webauth.NewService(db, webauth.Config{
		BeefTVOrigin:       upstream.URL,
		WebPublicOrigin:    "https://app.beeftv.ai",
		AllowedOrigins:     []string{"https://app.beeftv.ai"},
		ClientSecret:       "guard-test-client-secret-1234",
		SessionKey:         key,
		SessionTTL:         time.Hour,
		MembershipCacheTTL: time.Minute,
		AllowLoopbackHTTP:  true,
	}, upstream.Client())
	if err != nil {
		t.Fatalf("webauth.NewService: %v", err)
	}

	r := gin.New()
	api := r.Group("/api")
	api.Use(WebAuthMiddleware(authSvc, "", ""))
	RegisterBeefTVConnectionRoutes(api, nil)
	api.POST("/beeftv/showcase/import-media", func(c *gin.Context) { c.Status(http.StatusOK) })
	api.POST("/beeftv/showcase/fetch-bundle", func(c *gin.Context) { c.Status(http.StatusOK) })

	// 1. Unauthenticated GET /api/beeftv/showcase returns 200 without workspace
	req := httptest.NewRequest(http.MethodGet, "/api/beeftv/showcase", nil)
	req.RemoteAddr = "198.51.100.10:12345"
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("unauthenticated GET /api/beeftv/showcase = %d %s, want 200", rec.Code, rec.Body.String())
	}

	// 2. Unauthenticated ?refresh=1 still succeeds (force flag is suppressed for guests)
	reqRefresh := httptest.NewRequest(http.MethodGet, "/api/beeftv/showcase?refresh=1", nil)
	reqRefresh.RemoteAddr = "198.51.100.10:12346"
	recRefresh := httptest.NewRecorder()
	r.ServeHTTP(recRefresh, reqRefresh)
	if recRefresh.Code != http.StatusOK {
		t.Fatalf("unauthenticated GET /api/beeftv/showcase?refresh=1 = %d, want 200", recRefresh.Code)
	}

	// 3. Exhausting IP A's 60 req/min budget returns 429 on #61 without affecting IP B
	for i := 2; i < 60; i++ {
		rA := httptest.NewRequest(http.MethodGet, "/api/beeftv/showcase", nil)
		rA.RemoteAddr = "198.51.100.10:20000"
		wA := httptest.NewRecorder()
		r.ServeHTTP(wA, rA)
		if wA.Code != http.StatusOK {
			t.Fatalf("IP A request %d = %d, want 200", i+1, wA.Code)
		}
	}
	rAOver := httptest.NewRequest(http.MethodGet, "/api/beeftv/showcase", nil)
	rAOver.RemoteAddr = "198.51.100.10:20001"
	wAOver := httptest.NewRecorder()
	r.ServeHTTP(wAOver, rAOver)
	if wAOver.Code != http.StatusTooManyRequests {
		t.Fatalf("IP A request 61 = %d, want 429", wAOver.Code)
	}

	rB := httptest.NewRequest(http.MethodGet, "/api/beeftv/showcase", nil)
	rB.RemoteAddr = "203.0.113.20:30000"
	wB := httptest.NewRecorder()
	r.ServeHTTP(wB, rB)
	if wB.Code != http.StatusOK {
		t.Fatalf("IP B request while IP A throttled = %d, want 200", wB.Code)
	}

	// 4. Unauthenticated POST showcase mutation routes stay 401
	for _, path := range []string{"/api/beeftv/showcase/import-media", "/api/beeftv/showcase/fetch-bundle"} {
		postReq := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{}`))
		postReq.Header.Set("Content-Type", "application/json")
		postReq.Header.Set("Origin", "https://app.beeftv.ai")
		postReq.RemoteAddr = "203.0.113.20:30001"
		postRec := httptest.NewRecorder()
		r.ServeHTTP(postRec, postReq)
		if postRec.Code != http.StatusUnauthorized {
			t.Fatalf("unauthenticated POST %s = %d, want 401", path, postRec.Code)
		}
	}
	_ = upstreamHits
}
