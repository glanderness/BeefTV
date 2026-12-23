package bootstrap

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/assistantruntime"
	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/database"
	_ "infinite-canvas/backend/internal/database/pgdriver"
	"infinite-canvas/backend/internal/desktopnet"
	"infinite-canvas/backend/internal/localcrypto"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/outbound"
	localtask "infinite-canvas/backend/internal/task"
	"infinite-canvas/backend/internal/webauth"
)

func createTempPostgresDB(t *testing.T) string {
	t.Helper()
	adminDSN := strings.TrimSpace(os.Getenv("CANVAS_TEST_POSTGRES_ADMIN_URL"))
	if adminDSN == "" {
		t.Skip("CANVAS_TEST_POSTGRES_ADMIN_URL not set; skipping PostgreSQL integration test")
	}
	adminDB, err := database.Open(database.Config{Driver: "postgres", DSN: adminDSN})
	if err != nil {
		t.Fatalf("connect local postgres 16 (%s): %v", adminDSN, err)
	}
	sqlAdmin, err := adminDB.DB()
	if err != nil {
		t.Fatalf("postgres sql.DB: %v", err)
	}
	dbName := fmt.Sprintf("beeftv_web_test_%d", time.Now().UnixNano())
	if _, err := sqlAdmin.Exec("CREATE DATABASE " + dbName); err != nil {
		_ = sqlAdmin.Close()
		t.Fatalf("create temp postgres db %s: %v", dbName, err)
	}
	t.Cleanup(func() {
		_, _ = sqlAdmin.Exec("DROP DATABASE IF EXISTS " + dbName + " WITH (FORCE)")
		_ = sqlAdmin.Close()
	})
	u, err := url.Parse(adminDSN)
	if err != nil {
		t.Fatalf("parse admin dsn: %v", err)
	}
	u.Path = "/" + dbName
	return u.String()
}

func validTestWebConfig(beefOrigin, agentURL string) *WebConfig {
	key, _ := webauth.ParseSessionKey("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	secureFalse := false
	return &WebConfig{
		BeefTVOrigin:       beefOrigin,
		WebPublicOrigin:    "http://127.0.0.1:5173",
		AllowedOrigins:     []string{"http://127.0.0.1:5173"},
		ClientSecret:       "pg-test-client-secret-value-1234",
		SessionKey:         key,
		SessionTTL:         time.Hour,
		MembershipCacheTTL: 5 * time.Minute,
		AgentHostURL:       agentURL,
		AgentHostToken:     "pg-test-agent-host-secret-1234",
		CookieSecure:       &secureFalse,
		AllowLoopbackHTTP:  true,
	}
}

func TestProfileWebFailClosedStartupValidation(t *testing.T) {
	pgDSN := createTempPostgresDB(t)
	defer func() {
		outbound.SetStrictWebMode(false)
		desktopnet.SetDirectOnly(false)
		operations.SetWebMode(false)
	}()

	dir := t.TempDir()
	// 1. SQLite driver must be rejected.
	if _, err := Open(context.Background(), Config{
		Profile:        ProfileWeb,
		DataDir:        dir,
		DatabaseDriver: "sqlite",
		DatabaseURL:    filepath.Join(dir, "nope.db"),
		AutoMigrate:    true,
		Web:            validTestWebConfig("http://127.0.0.1:9999", "http://127.0.0.1:9998"),
	}); err == nil {
		t.Fatal("expected sqlite driver to fail in ProfileWeb")
	}

	// 2. Empty Postgres DB with AutoMigrate=false must fail closed.
	if _, err := Open(context.Background(), Config{
		Profile:        ProfileWeb,
		DataDir:        dir,
		DatabaseDriver: "postgres",
		DatabaseURL:    pgDSN,
		AutoMigrate:    false,
		Web:            validTestWebConfig("http://127.0.0.1:9999", "http://127.0.0.1:9998"),
	}); err == nil {
		t.Fatal("expected AutoMigrate=false on unmigrated PG database to fail closed")
	}
}

func TestProfileWebPGMultiTenantIsolationAndAgentCallbacks(t *testing.T) {
	pgDSN := createTempPostgresDB(t)
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	t.Cleanup(func() {
		outbound.SetStrictWebMode(false)
		desktopnet.SetDirectOnly(false)
		operations.SetWebMode(false)
	})

	type userFixture struct {
		token     string
		tokenID   int
		user      webauth.OAuthUser
		mem       webauth.MembershipSummary
		spaces    []webauth.SpaceSummary
		balance   string
		teamsResp []map[string]any
		models    []map[string]any
	}
	fixtures := map[string]*userFixture{
		"code-free": {
			token:   "sk-free",
			tokenID: 1,
			user:    webauth.OAuthUser{ID: 201, Username: "free_u"},
			mem:     webauth.MembershipSummary{PlanCode: "free", PlanName: "Free", Status: "active", WebAccessEnabled: false},
		},
		"code-pro": {
			token:   "sk-pro",
			tokenID: 2,
			user:    webauth.OAuthUser{ID: 202, Username: "pro_u", DisplayName: "Pro User", Email: "pro@beeftv.cn"},
			mem:     webauth.MembershipSummary{PlanCode: "pro", PlanName: "Pro 个人版", Status: "active", WebAccessEnabled: true, MonthlyCloudExportMinutes: 60},
			spaces:  []webauth.SpaceSummary{{SpaceType: "personal", PlanCode: "pro", WebAccessEnabled: true, CanWrite: true}},
			balance: "88.50",
			models: []map[string]any{
				{"id": "pro-model-only", "displayName": "Pro Model", "supported_endpoint_types": []string{"anthropic"}, "inputModalities": []string{"text", "image"}},
				{"id": "pro-whisper-1", "displayName": "Pro Whisper", "supported_endpoint_types": []string{"audio.transcriptions"}},
			},
		},
		"code-studio": {
			token:   "sk-studio",
			tokenID: 3,
			user:    webauth.OAuthUser{ID: 203, Username: "studio_u", DisplayName: "Studio User", Email: "studio@beeftv.cn"},
			mem:     webauth.MembershipSummary{PlanCode: "studio", PlanName: "Studio 团队版", Status: "active", WebAccessEnabled: true, MonthlyCloudExportMinutes: 200},
			spaces:  []webauth.SpaceSummary{{SpaceType: "team", TeamID: "team_studio_9", Name: "Nine Studio", Role: "admin", PlanCode: "studio", WebAccessEnabled: true, CanWrite: true}},
			balance: "500.00",
			teamsResp: []map[string]any{
				{"id": "team_studio_9", "name": "Nine Studio", "status": "active", "role": "admin", "member_status": "active"},
			},
			models: []map[string]any{
				{"id": "studio-model-only", "displayName": "Studio Model"},
				{"id": "studio-img-1", "displayName": "Studio Image", "model_type": "image", "supported_endpoint_types": []string{"images.generations"}},
			},
		},
	}

	var agentHostHealthy atomic.Bool
	var agentHostMultiTenant atomic.Bool
	agentHostHealthy.Store(true)
	agentHostMultiTenant.Store(true)
	var chatMu sync.Mutex
	var lastChatAuth map[string]any
	var lastChatHeaders map[string]string
	var sigDelivered = make(chan map[string]string, 4)
	var lastChatTurnID string
	agentHostSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/health":
			if !agentHostHealthy.Load() {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			if !agentHostMultiTenant.Load() {
				_, _ = w.Write([]byte(`{"ok":true,"multiTenant":false}`))
				return
			}
			_, _ = w.Write([]byte(`{"ok":true,"multiTenant":true,"postgres":true}`))
			return
		case (r.URL.Path == "/chat" || r.URL.Path == "/turns") && r.Method == http.MethodPost:
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			chatMu.Lock()
			lastChatAuth, _ = body["runtimeAuth"].(map[string]any)
			if tid, _ := body["turnId"].(string); tid != "" {
				lastChatTurnID = tid
			}
			lastChatHeaders = map[string]string{
				"tenant": r.Header.Get(assistantruntime.TenantKeyHeader),
				"user":   r.Header.Get(assistantruntime.ForwardUserIDHeader),
				"team":   r.Header.Get(assistantruntime.ForwardTeamIDHeader),
				"token":  r.Header.Get(assistantruntime.ForwardWebSessionTokenHeader),
			}
			chatMu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			if r.URL.Path == "/turns" {
				w.WriteHeader(http.StatusAccepted)
				_, _ = w.Write([]byte(`{"ok":true,"turnId":"turn-pg-1","sessionId":"sess-pg-1","status":"accepted"}`))
				return
			}
			_, _ = w.Write([]byte("data: {\"type\":\"done\"}\n\n"))
			return
		case r.URL.Path == "/turns/stream" && r.Method == http.MethodGet:
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("event: ready\ndata: {\"ok\":true}\n\n"))
			return
		case r.URL.Path == "/signals" && r.Method == http.MethodPost:
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			hdrSnap := map[string]string{
				"tenant":   r.Header.Get(assistantruntime.TenantKeyHeader),
				"user":     r.Header.Get(assistantruntime.ForwardUserIDHeader),
				"sigToken": r.Header.Get(assistantruntime.ForwardWebSessionTokenHeader),
			}
			chatMu.Lock()
			lastChatAuth, _ = body["runtimeAuth"].(map[string]any)
			lastChatHeaders = hdrSnap
			chatMu.Unlock()
			select {
			case sigDelivered <- hdrSnap:
			default:
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"result":"delivered"}`))
			return
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer agentHostSrv.Close()

	syncMock := newPGMockSyncState()
	cosSrv := httptest.NewServer(http.HandlerFunc(syncMock.handleCOS))
	defer cosSrv.Close()
	syncMock.cosURL = cosSrv.URL

	mockBeef := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if syncMock.handleSyncHTTP(w, r) {
			return
		}
		switch r.URL.Path {
		case "/api/oauth/web/token":
			var body struct {
				Code string `json:"code"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			f := fixtures[body.Code]
			if f == nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(webauth.OAuthTokenExchangeResult{
				AccessToken: f.token,
				TokenID:     f.tokenID,
				User:        f.user,
				Membership:  f.mem,
				Spaces:      f.spaces,
			})
		case "/api/oauth/web/revoke":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"revoked":true}`))
		case "/v1/beeftv/connection":
			bearer := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
			for _, f := range fixtures {
				if f.token == bearer {
					w.Header().Set("Content-Type", "application/json")
					_ = json.NewEncoder(w).Encode(map[string]any{
						"market":         "cn",
						"account":        map[string]any{"id": f.user.ID, "username": f.user.Username, "display_name": f.user.DisplayName, "email": f.user.Email},
						"balance_cny":    f.balance,
						"quota_per_unit": 500000,
						"teams":          f.teamsResp,
					})
					return
				}
			}
			w.WriteHeader(http.StatusUnauthorized)
		case "/v1/models":
			bearer := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
			for _, f := range fixtures {
				if f.token == bearer {
					w.Header().Set("Content-Type", "application/json")
					_ = json.NewEncoder(w).Encode(map[string]any{"object": "list", "data": f.models})
					return
				}
			}
			w.WriteHeader(http.StatusUnauthorized)
		case "/v1/beeftv/sync/status":
			bearer := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
			for _, f := range fixtures {
				if f.token == bearer {
					w.Header().Set("Content-Type", "application/json")
					_ = json.NewEncoder(w).Encode(map[string]any{
						"success": true,
						"data": map[string]any{
							"plan_code":          f.mem.PlanCode,
							"plan_name":          f.mem.PlanName,
							"plan_status":        f.mem.Status,
							"web_access_enabled": f.mem.WebAccessEnabled,
							"spaces":             f.spaces,
						},
					})
					return
				}
			}
			w.WriteHeader(http.StatusUnauthorized)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer mockBeef.Close()

	rt, err := Open(context.Background(), Config{
		Profile:        ProfileWeb,
		DataDir:        t.TempDir(),
		DatabaseDriver: "postgres",
		DatabaseURL:    pgDSN,
		ListenAddr:     "127.0.0.1:0",
		AutoMigrate:    true,
		Web:            validTestWebConfig(mockBeef.URL, agentHostSrv.URL),
	})
	if err != nil {
		t.Fatalf("Open ProfileWeb: %v", err)
	}
	if err := rt.Start(); err != nil {
		t.Fatalf("Start ProfileWeb: %v", err)
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if closeErr := rt.Close(ctx); closeErr != nil {
			t.Errorf("Close ProfileWeb: %v", closeErr)
		}
	}()

	baseURL := "http://" + rt.listener.Addr().String()

	// Strict SSRF + no-proxy locks must hold even when CANVAS_ALLOW_PRIVATE_UPSTREAMS=true.
	if outbound.AllowedPrivateUpstreamHost("127.0.0.1") {
		t.Fatal("expected strict web mode to block private upstream host even with env set")
	}
	if err := desktopnet.SetMode(desktopnet.ModeSystem); err == nil {
		t.Fatal("expected desktopnet.SetMode(system) to be rejected in strict web mode")
	}
	if desktopnet.CurrentMode() != desktopnet.ModeDirect {
		t.Fatalf("expected desktopnet locked to direct in web mode, got %q", desktopnet.CurrentMode())
	}

	// Verify agent-host multi-tenant remote probe (including rejecting single-tenant hosts).
	if h := rt.assistantHost.Probe(context.Background()); !h.OK {
		t.Fatalf("expected healthy assistantHost.Probe, got %+v", h)
	}
	agentHostMultiTenant.Store(false)
	if h := rt.assistantHost.Probe(context.Background()); h.OK || h.Reason != "agent_host_not_multitenant" {
		t.Fatalf("expected single-tenant agent-host to be rejected, got %+v", h)
	}
	agentHostMultiTenant.Store(true)
	agentHostHealthy.Store(false)
	if h := rt.assistantHost.Probe(context.Background()); h.OK {
		t.Fatalf("expected unhealthy remote agent-host probe, got %+v", h)
	}
	agentHostHealthy.Store(true)

	// Ready & unauthenticated bootstrap check + strict CORS check.
	respReady, err := http.Get(baseURL + "/api/health/ready")
	if err != nil || respReady.StatusCode != http.StatusOK {
		t.Fatalf("/api/health/ready = (%v, %v)", respReady, err)
	}
	_ = respReady.Body.Close()

	reqEvilCORS, _ := http.NewRequest(http.MethodGet, baseURL+"/api/workspace/bootstrap", nil)
	reqEvilCORS.Header.Set("Origin", "https://evil.example")
	respEvilCORS, err := http.DefaultClient.Do(reqEvilCORS)
	if err != nil || respEvilCORS.StatusCode != http.StatusForbidden {
		t.Fatalf("expected evil CORS 403, got (%v, %v)", respEvilCORS, err)
	}
	_ = respEvilCORS.Body.Close()

	respUnauthOps, err := http.Get(baseURL + "/api/ops")
	if err != nil || respUnauthOps.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected unauthenticated /api/ops 401, got (%v, %v)", respUnauthOps, err)
	}
	_ = respUnauthOps.Body.Close()

	if res := func() string {
		r, gErr := http.Get(baseURL + "/api/workspace/bootstrap")
		if gErr != nil || r.StatusCode != http.StatusOK {
			t.Fatalf("unauth /api/workspace/bootstrap = (%v, %v)", r, gErr)
		}
		defer r.Body.Close()
		b, _ := io.ReadAll(r.Body)
		return string(b)
	}(); !strings.Contains(res, `"profile":"web"`) || !strings.Contains(res, `"authenticated":false`) {
		t.Fatalf("unexpected unauth bootstrap payload: %s", res)
	}

	loginClient := func(t *testing.T, code string) (*http.Client, string) {
		t.Helper()
		jar, _ := cookiejar.New(nil)
		client := &http.Client{Jar: jar}
		reqStart, _ := http.NewRequest(http.MethodPost, baseURL+"/api/web-auth/login", bytes.NewReader([]byte(`{"returnTo":"/"}`)))
		reqStart.Header.Set("Origin", "http://127.0.0.1:5173")
		reqStart.Header.Set("Content-Type", "application/json")
		resStart, err := client.Do(reqStart)
		if err != nil || resStart.StatusCode != http.StatusOK {
			t.Fatalf("start login: %v status=%v", err, resStart)
		}
		var startEnv struct {
			Data struct {
				State string `json:"state"`
			} `json:"data"`
		}
		_ = json.NewDecoder(resStart.Body).Decode(&startEnv)
		_ = resStart.Body.Close()

		cbBody, _ := json.Marshal(map[string]string{"code": code, "state": startEnv.Data.State})
		reqCB, _ := http.NewRequest(http.MethodPost, baseURL+"/api/web-auth/callback", bytes.NewReader(cbBody))
		reqCB.Header.Set("Origin", "http://127.0.0.1:5173")
		reqCB.Header.Set("Content-Type", "application/json")
		resCB, err := client.Do(reqCB)
		if err != nil {
			t.Fatalf("callback: %v", err)
		}
		defer resCB.Body.Close()
		rawCB, _ := io.ReadAll(resCB.Body)
		if code == "code-free" {
			if resCB.StatusCode != http.StatusForbidden || !strings.Contains(string(rawCB), `"web_membership_required"`) {
				t.Fatalf("expected 403 web_membership_required for free user, got %d %s", resCB.StatusCode, rawCB)
			}
			return client, ""
		}
		if resCB.StatusCode != http.StatusOK {
			t.Fatalf("callback %s failed: %d %s", code, resCB.StatusCode, rawCB)
		}
		parsedURL, _ := url.Parse(baseURL)
		for _, ck := range jar.Cookies(parsedURL) {
			if ck.Name == webauth.SessionCookieName {
				return client, ck.Value
			}
		}
		t.Fatalf("missing session cookie for %s", code)
		return client, ""
	}

	_, _ = loginClient(t, "code-free")
	proClient, proCookie := loginClient(t, "code-pro")
	studioClient, _ := loginClient(t, "code-studio")

	// Cross-tenant team isolation check: Pro user cannot pass Studio team header.
	reqTeamDeny, _ := http.NewRequest(http.MethodGet, baseURL+"/api/beeftv/connection", nil)
	reqTeamDeny.Header.Set(webauth.TeamIDHeader, "team_studio_9")
	resTeamDeny, err := proClient.Do(reqTeamDeny)
	if err != nil || resTeamDeny.StatusCode != http.StatusForbidden {
		t.Fatalf("expected Pro + foreign team 403, got (%v, %v)", resTeamDeny, err)
	}
	_ = resTeamDeny.Body.Close()

	// Concurrent multi-tenant requests must never leak credentials or models across users.
	var wg sync.WaitGroup
	errs := make(chan error, 16)
	for i := 0; i < 6; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			reqMod, _ := http.NewRequest(http.MethodPost, baseURL+"/api/beeftv/connection/models", nil)
			reqMod.Header.Set("Origin", "http://127.0.0.1:5173")
			resMod, err := proClient.Do(reqMod)
			if err != nil {
				errs <- err
				return
			}
			rawMod, _ := io.ReadAll(resMod.Body)
			_ = resMod.Body.Close()
			if resMod.StatusCode != http.StatusOK || !strings.Contains(string(rawMod), "pro-model-only") || strings.Contains(string(rawMod), "studio-model-only") {
				errs <- fmt.Errorf("pro models isolation failure: %d %s", resMod.StatusCode, rawMod)
				return
			}
			res, err := proClient.Get(baseURL + "/api/beeftv/connection?refresh=1")
			if err != nil {
				errs <- err
				return
			}
			defer res.Body.Close()
			raw, _ := io.ReadAll(res.Body)
			if res.StatusCode != http.StatusOK || !strings.Contains(string(raw), `"88.50"`) || strings.Contains(string(raw), `"500.00"`) {
				errs <- fmt.Errorf("pro isolation failure: %d %s", res.StatusCode, raw)
			}
		}()
		go func() {
			defer wg.Done()
			req, _ := http.NewRequest(http.MethodGet, baseURL+"/api/beeftv/connection?refresh=1", nil)
			req.Header.Set(webauth.TeamIDHeader, "team_studio_9")
			res, err := studioClient.Do(req)
			if err != nil {
				errs <- err
				return
			}
			defer res.Body.Close()
			raw, _ := io.ReadAll(res.Body)
			if res.StatusCode != http.StatusOK || !strings.Contains(string(raw), `"500.00"`) || !strings.Contains(string(raw), `"team_studio_9"`) {
				errs <- fmt.Errorf("studio isolation failure: %d %s", res.StatusCode, raw)
			}
		}()
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Fatal(e)
	}

	// Agent-host callback security checks.
	reqBadTok, _ := http.NewRequest(http.MethodGet, baseURL+"/api/ops", nil)
	reqBadTok.Header.Set("X-Beeftv-Agent-Token", "wrong-secret")
	reqBadTok.Header.Set(assistantruntime.ForwardUserIDHeader, "beeftv:202")
	reqBadTok.Header.Set(assistantruntime.ForwardWebSessionTokenHeader, proCookie)
	resBadTok, _ := http.DefaultClient.Do(reqBadTok)
	if resBadTok.StatusCode != http.StatusForbidden {
		t.Fatalf("expected invalid agent token 403, got %d", resBadTok.StatusCode)
	}
	_ = resBadTok.Body.Close()

	reqWrongUser, _ := http.NewRequest(http.MethodGet, baseURL+"/api/ops", nil)
	reqWrongUser.Header.Set("X-Beeftv-Agent-Token", "pg-test-agent-host-secret-1234")
	reqWrongUser.Header.Set(assistantruntime.ForwardUserIDHeader, "beeftv:203")
	reqWrongUser.Header.Set(assistantruntime.ForwardWebSessionTokenHeader, proCookie)
	resWrongUser, _ := http.DefaultClient.Do(reqWrongUser)
	if resWrongUser.StatusCode != http.StatusForbidden {
		t.Fatalf("expected mismatched forwarded user 403, got %d", resWrongUser.StatusCode)
	}
	_ = resWrongUser.Body.Close()

	// Verified agent-host callback succeeds on /api/ops, but CANNOT approve orders.
	reqGoodAgent, _ := http.NewRequest(http.MethodGet, baseURL+"/api/ops", nil)
	reqGoodAgent.Header.Set("X-Beeftv-Agent-Token", "pg-test-agent-host-secret-1234")
	reqGoodAgent.Header.Set(assistantruntime.ForwardUserIDHeader, "beeftv:202")
	reqGoodAgent.Header.Set(assistantruntime.ForwardWebSessionTokenHeader, proCookie)
	resGoodAgent, err := http.DefaultClient.Do(reqGoodAgent)
	if err != nil || resGoodAgent.StatusCode != http.StatusOK {
		t.Fatalf("expected verified agent-host /api/ops 200, got (%v, %v)", resGoodAgent, err)
	}
	_ = resGoodAgent.Body.Close()

	reqAgentApprove, _ := http.NewRequest(http.MethodPost, baseURL+"/api/ops/orders/prop-1/approve", bytes.NewReader([]byte(`{}`)))
	reqAgentApprove.Header.Set("X-Beeftv-Agent-Token", "pg-test-agent-host-secret-1234")
	reqAgentApprove.Header.Set(assistantruntime.ForwardUserIDHeader, "beeftv:202")
	reqAgentApprove.Header.Set(assistantruntime.ForwardWebSessionTokenHeader, proCookie)
	resAgentApprove, _ := http.DefaultClient.Do(reqAgentApprove)
	rawApprove, _ := io.ReadAll(resAgentApprove.Body)
	_ = resAgentApprove.Body.Close()
	if resAgentApprove.StatusCode != http.StatusForbidden || !strings.Contains(string(rawApprove), `"agent_token_cannot_approve"`) {
		t.Fatalf("expected agent_token_cannot_approve 403, got %d %s", resAgentApprove.StatusCode, rawApprove)
	}

	// Multi-replica PGTaskWaitStore keyed Upsert/Delete must never wipe another replica's rows.
	waitStore := assistantruntime.NewPGTaskWaitStore(rt.db)
	replicaB := assistantruntime.NewPGTaskWaitStore(rt.db)
	sub1 := assistantruntime.TaskWaitSubscription{TenantKey: "beeftv:202", UserID: "beeftv:202", CanvasID: "c1", SessionID: "s1", DurableTaskID: 10, TaskIDs: []string{"t1"}}
	sub2 := assistantruntime.TaskWaitSubscription{TenantKey: "beeftv:203#team:team_studio_9", UserID: "beeftv:203", TeamID: "team_studio_9", CanvasID: "c1", SessionID: "s1", DurableTaskID: 20, TaskIDs: []string{"t2"}}
	if err := waitStore.Upsert(sub1); err != nil {
		t.Fatalf("replicaA Upsert: %v", err)
	}
	if err := replicaB.Upsert(sub2); err != nil {
		t.Fatalf("replicaB Upsert: %v", err)
	}
	if err := waitStore.Delete(sub1.TenantKey, sub1.CanvasID, sub1.SessionID, sub1.DurableTaskID); err != nil {
		t.Fatalf("replicaA Delete: %v", err)
	}
	loaded, err := replicaB.LoadAll()
	if err != nil || len(loaded) != 1 || loaded[0].TenantKey != "beeftv:203#team:team_studio_9" {
		t.Fatalf("replicaB row must survive replicaA Delete: (%+v, %v)", loaded, err)
	}

	// End-to-end Cloud-Space canvas + /api/assistant/{chat,turns,turns/:id/stream} + POST /api/tasks + /signals + expired logout.
	syncMock.seedCanvas("sk-pro", "", "c-e2e", "E2E", "{}")
	syncMock.seedCanvas("sk-studio", "team_studio_9", "c-e2e-studio", "E2E Studio", "{}")
	reqTurn, _ := http.NewRequest(http.MethodPost, baseURL+"/api/assistant/turns", bytes.NewReader([]byte(`{"canvasId":"c-e2e","message":"hello web","model":"pro-model-only","runtimeAuth":{"apiKey":"spoofed-client"}}`)))
	reqTurn.Header.Set("Origin", "http://127.0.0.1:5173")
	reqTurn.Header.Set("Content-Type", "application/json")
	resTurn, err := proClient.Do(reqTurn)
	rawTurn, _ := io.ReadAll(resTurn.Body)
	_ = resTurn.Body.Close()
	if err != nil || resTurn.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/assistant/turns = (%d %s, %v)", resTurn.StatusCode, rawTurn, err)
	}
	chatMu.Lock()
	if lastChatHeaders["tenant"] != "beeftv:202" || lastChatAuth["apiKey"] != "sk-pro" || lastChatAuth["modelApi"] != "anthropic-messages" || lastChatTurnID == "" {
		chatMu.Unlock()
		t.Fatalf("unexpected agent-host forward: headers=%+v auth=%+v turnId=%q", lastChatHeaders, lastChatAuth, lastChatTurnID)
	}
	capturedTurnID := lastChatTurnID
	chatMu.Unlock()

	resStream, err := proClient.Get(baseURL + "/api/assistant/turns/" + capturedTurnID + "/stream?canvasId=c-e2e")
	if err != nil || resStream.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/assistant/turns/:turnId/stream = (%v, %v)", resStream, err)
	}
	_ = resStream.Body.Close()

	// POST /api/tasks uses request BeefTV credential (Studio team header validated end-to-end).
	taskBody := `{"projectId":"c-e2e-studio","type":"canvas_text","prompt":"hello","input":{"mode":"text","config":{"channelId":"beeftv","credentialRef":"@beeftv/managed","model":"studio-model-only"}}}`
	reqTask, _ := http.NewRequest(http.MethodPost, baseURL+"/api/tasks", bytes.NewReader([]byte(taskBody)))
	reqTask.Header.Set("Origin", "http://127.0.0.1:5173")
	reqTask.Header.Set("Content-Type", "application/json")
	reqTask.Header.Set(webauth.TeamIDHeader, "team_studio_9")
	resTask, err := studioClient.Do(reqTask)
	rawTask, _ := io.ReadAll(resTask.Body)
	_ = resTask.Body.Close()
	if err != nil || resTask.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/tasks in Studio mode = (%d %s, %v)", resTask.StatusCode, rawTask, err)
	}

	// Real TaskWaitRegistry dispatch -> mints int1 delegation token + runtimeAuth -> verifies against Go /api/ops.
	if err := rt.db.Create(&model.Task{
		ID:          "t-sig-done",
		UserID:      "beeftv:202",
		ProjectID:   "c-e2e",
		Type:        "canvas_text",
		Prompt:      "done",
		Status:      model.TaskStatusSucceeded,
		ResultState: "ready",
		ResultJSON:  `{"text":"done"}`,
	}).Error; err != nil {
		t.Fatalf("insert settled task: %v", err)
	}
	if err := rt.assistantHost.TaskWaits().Register(assistantruntime.TaskWaitSubscription{
		TenantKey:     "beeftv:202",
		UserID:        "beeftv:202",
		CanvasID:      "c-e2e",
		SessionID:     "sess-sig-1",
		DurableTaskID: 55,
		Signal:        "business_task_settled",
		TaskIDs:       []string{"t-sig-done"},
	}); err != nil {
		t.Fatalf("TaskWaits.Register: %v", err)
	}
	rt.assistantHost.NotifyTaskChanged("t-sig-done")
	var deliveredHdrs map[string]string
	select {
	case deliveredHdrs = <-sigDelivered:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for TaskWaitRegistry signal dispatch")
	}
	if !strings.HasPrefix(deliveredHdrs["sigToken"], "int1.") {
		t.Fatalf("expected int1 delegation token on signal, got %+v", deliveredHdrs)
	}
	reqSigOps, _ := http.NewRequest(http.MethodGet, baseURL+"/api/ops", nil)
	reqSigOps.Header.Set("X-Beeftv-Agent-Token", "pg-test-agent-host-secret-1234")
	reqSigOps.Header.Set(assistantruntime.ForwardUserIDHeader, "beeftv:202")
	reqSigOps.Header.Set(assistantruntime.ForwardWebSessionTokenHeader, deliveredHdrs["sigToken"])
	resSigOps, err := http.DefaultClient.Do(reqSigOps)
	if err != nil || resSigOps.StatusCode != http.StatusOK {
		t.Fatalf("signal delegation token /api/ops = (%v, %v)", resSigOps, err)
	}
	_ = resSigOps.Body.Close()

	// Logout with an expired/bogus cookie must return 200 and clear cookie cleanly.
	reqExpiredLogout, _ := http.NewRequest(http.MethodPost, baseURL+"/api/web-auth/logout", nil)
	reqExpiredLogout.Header.Set("Origin", "http://127.0.0.1:5173")
	reqExpiredLogout.AddCookie(&http.Cookie{Name: webauth.SessionCookieName, Value: "expired-bogus-cookie"})
	resExpiredLogout, err := http.DefaultClient.Do(reqExpiredLogout)
	if err != nil || resExpiredLogout.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/web-auth/logout with expired cookie = (%v, %v)", resExpiredLogout, err)
	}
	_ = resExpiredLogout.Body.Close()

	// Verify TaskWait JSON helper on Postgres `beeftv_json_object_field`.
	var jsonType string
	if err := rt.db.Raw(`SELECT beeftv_json_object_field('{"upscaleMode":"4k"}', 'upscaleMode')`).Scan(&jsonType).Error; err != nil || jsonType != "string" {
		t.Fatalf("beeftv_json_object_field = (%q, %v)", jsonType, err)
	}

	// Verify PG JSONB paginated asset search/counts, sibling canvases, and asset deletion (Blockers #1 & #2).
	if err := rt.db.Create(&[]model.Asset{
		{
			ID:          "asset-pg-1",
			UserID:      "beeftv:202",
			Kind:        "entity",
			Category:    "character",
			Title:       "Hero",
			Status:      "active",
			PayloadJSON: `{"title":"Hero","tags":["crimson","lead"],"metadata":{"favorite":true,"savedToLibrary":true,"projectName":"Film A"},"data":{"definition":{"hair":"silver","aliases":["Crimson Blade"]},"voice":{"tone":"calm"}}}`,
		},
		{
			ID:          "asset-del-1",
			UserID:      "beeftv:202",
			Kind:        "image",
			Category:    "scene",
			Title:       "Temp Scene",
			Status:      "active",
			PayloadJSON: `{"source":"生成任务","metadata":{"generationEffectKey":"eff-1"}}`,
		},
	}).Error; err != nil {
		t.Fatalf("insert test PG assets: %v", err)
	}
	resAssets, err := proClient.Get(baseURL + "/api/assets?page=1&pageSize=10&q=crimson")
	rawAssets, _ := io.ReadAll(resAssets.Body)
	_ = resAssets.Body.Close()
	if err != nil || resAssets.StatusCode != http.StatusOK || !strings.Contains(string(rawAssets), "Crimson Blade") || !strings.Contains(string(rawAssets), `"favoriteTotal":1`) || !strings.Contains(string(rawAssets), `"generatedTotal":1`) {
		t.Fatalf("GET /api/assets?page=1&q=crimson = (%v, %s, %v)", resAssets.StatusCode, rawAssets, err)
	}
	reqDelAsset, _ := http.NewRequest(http.MethodDelete, baseURL+"/api/assets/asset-del-1", nil)
	reqDelAsset.Header.Set("Origin", "http://127.0.0.1:5173")
	resDelAsset, err := proClient.Do(reqDelAsset)
	rawDelAsset, _ := io.ReadAll(resDelAsset.Body)
	_ = resDelAsset.Body.Close()
	if err != nil || resDelAsset.StatusCode != http.StatusOK {
		t.Fatalf("DELETE /api/assets/asset-del-1 = (%d %s, %v)", resDelAsset.StatusCode, rawDelAsset, err)
	}
	if err := rt.db.Create(&[]model.CanvasProject{
		{
			ID:          "c-e2e-pg-root",
			UserID:      "beeftv:202",
			Title:       "PG Root",
			PayloadJSON: `{"nodes":[]}`,
			Revision:    1,
		},
		{
			ID:          "c-e2e-sibling",
			UserID:      "beeftv:202",
			Title:       "Sibling",
			PayloadJSON: `{"workspaceProjectId":"c-e2e-pg-root","nodes":[]}`,
			Revision:    1,
		},
	}).Error; err != nil {
		t.Fatalf("insert sibling canvas: %v", err)
	}
	siblings, err := rt.repo.WorkspaceSiblingCanvases("beeftv:202", "c-e2e-pg-root")
	if err != nil || len(siblings) < 2 {
		t.Fatalf("WorkspaceSiblingCanvases PG = (%d, %v)", len(siblings), err)
	}

	// Verify POST /api/ops/orders/:proposalId/approve uses web catalog + Studio TeamID for tasks & continuations (Blockers #3 & #4).
	orderDoc := map[string]any{
		"revision": 1,
		"nodes": []any{
			map[string]any{"id": "img-1", "type": "image", "title": "Frame 1", "metadata": map[string]any{"prompt": "neon skyline", "model": "studio-img-1"}},
			map[string]any{"id": "img-2", "type": "image", "title": "Frame 2", "metadata": map[string]any{"prompt": "dawn skyline", "model": "studio-img-1"}},
		},
		"connections": []any{},
	}
	orderDocBytes, _ := json.Marshal(orderDoc)
	syncMock.seedCanvas("sk-studio", "team_studio_9", "c-order-studio", "Studio Order", string(orderDocBytes))
	if err := rt.db.Create(&model.AssistantTurn{
		TurnID: "abcdef1234567890abcdef12", UserID: "beeftv:203", CanvasID: "c-order-studio", DurableSessionID: "dur-studio-1", State: "settled", PermissionMode: "canvas",
	}).Error; err != nil {
		t.Fatalf("insert studio turn: %v", err)
	}
	if err := rt.db.Create(&model.AssistantSkillContext{
		UserID: "beeftv:203", CanvasID: "c-order-studio", DurableSessionID: "dur-studio-1", ScopeID: "scope-studio-1", Revision: 1, ActivePinsJSON: "[]", Lifecycle: "active",
	}).Error; err != nil {
		t.Fatalf("insert studio skill context: %v", err)
	}
	studioCtx := beeftv.WithRequestCredential(context.Background(), beeftv.Credential{
		APIKey: "sk-studio", BaseURL: mockBeef.URL + "/v1", AccountID: "203", ActiveTeamID: "team_studio_9",
	})
	orderTargets, err := operations.GenerationTargetsForUser(rt.service.BindDomain(rt.db.WithContext(studioCtx)), "beeftv:203", orderDoc, []string{"img-1", "img-2"}, nil)
	if err != nil || len(orderTargets) != 2 {
		t.Fatalf("GenerationTargetsForUser studio = (%d, %v)", len(orderTargets), err)
	}
	if err := operations.UpsertGenerationOrderInTx(rt.db, "beeftv:203", operations.GenerationOrder{
		ProposalID:        "gp-studio-web-1",
		OrderID:           "gp-studio-web-1",
		SourceTurnID:      "abcdef1234567890abcdef12",
		CanvasID:          "c-order-studio",
		Kind:              "image",
		NodeIDs:           []string{"img-1"},
		ProductionNodeIDs: []string{"img-1", "img-2"},
		Targets:           orderTargets,
		Status:            operations.GenerationOrderPending,
	}); err != nil {
		t.Fatalf("UpsertGenerationOrderInTx: %v", err)
	}
	reqOrderApprove, _ := http.NewRequest(http.MethodPost, baseURL+"/api/ops/orders/gp-studio-web-1/approve", bytes.NewReader([]byte(`{}`)))
	reqOrderApprove.Header.Set("Origin", "http://127.0.0.1:5173")
	reqOrderApprove.Header.Set(webauth.TeamIDHeader, "team_studio_9")
	resOrderApprove, err := studioClient.Do(reqOrderApprove)
	rawOrderApprove, _ := io.ReadAll(resOrderApprove.Body)
	_ = resOrderApprove.Body.Close()
	if err != nil || resOrderApprove.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/ops/orders/gp-studio-web-1/approve = (%d %s, %v)", resOrderApprove.StatusCode, rawOrderApprove, err)
	}
	var approvedTask model.Task
	if err := rt.db.Where("user_id = ? AND project_id = ?", "beeftv:203", "c-order-studio").First(&approvedTask).Error; err != nil {
		t.Fatalf("expected studio task row created: %v", err)
	}
	decryptedOrderInput, decErr := localcrypto.TaskCodec{DataDir: rt.cfg.DataDir}.DecryptInputJSON(approvedTask.InputJSON)
	if decErr != nil {
		t.Fatalf("DecryptTaskInputJSON: %v", decErr)
	}
	if !strings.Contains(decryptedOrderInput, `"managedTeamId":"team_studio_9"`) {
		t.Fatalf("expected managedTeamId in studio approved task input, got %s", decryptedOrderInput)
	}
	var armedCont model.AssistantContinuation
	if err := rt.db.Where("user_id = ? AND proposal_id = ?", "beeftv:203", "gp-studio-web-1").First(&armedCont).Error; err != nil || armedCont.TeamID != "team_studio_9" {
		t.Fatalf("expected armed continuation TeamID=team_studio_9, got (%+v, %v)", armedCont, err)
	}

	// Verify context-aware web transcription binding + real HTTP POST /api/timeline/transcriptions TokenID propagation.
	proCtx := beeftv.WithRequestCredential(context.Background(), beeftv.Credential{
		APIKey: "sk-pro", BaseURL: mockBeef.URL + "/v1", AccountID: "202", TokenID: "2",
	})
	tokID, err := localtask.BindTranscriptionModelWithConfig(proCtx, rt.beefTV, nil, nil, "pro-whisper-1")
	if err != nil || tokID != "2" {
		t.Fatalf("BindTranscriptionModelWithConfig web pro-whisper-1 = (%q, %v)", tokID, err)
	}
	if _, err := localtask.BindTranscriptionModelWithConfig(proCtx, rt.beefTV, nil, nil, "custom::whisper-1"); err == nil {
		t.Fatal("expected custom transcription channel to be rejected in ProfileWeb")
	}
	if err := rt.db.Create(&model.WebCloudResource{
		SpaceKey:       "u:beeftv:202",
		ResourceID:     "res-audio-1",
		UploaderUserID: "beeftv:202",
		MimeType:       "audio/wav",
		Kind:           "audio",
		Status:         model.ResourceStatusReady,
		SHA256:         strings.Repeat("b", 64),
	}).Error; err != nil {
		t.Fatalf("insert test audio resource: %v", err)
	}
	reqTS, _ := http.NewRequest(http.MethodPost, baseURL+"/api/timeline/transcriptions", bytes.NewReader([]byte(`{"projectId":"c-e2e","resourceId":"res-audio-1","model":"pro-whisper-1"}`)))
	reqTS.Header.Set("Origin", "http://127.0.0.1:5173")
	reqTS.Header.Set("Content-Type", "application/json")
	resTS, err := proClient.Do(reqTS)
	rawTS, _ := io.ReadAll(resTS.Body)
	_ = resTS.Body.Close()
	if err != nil || resTS.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/timeline/transcriptions = (%d %s, %v)", resTS.StatusCode, rawTS, err)
	}
	var createdTS model.Task
	if err := rt.db.Where("user_id = ? AND type = ? AND model = ?", "beeftv:202", model.TaskTypeTimelineTranscription, "pro-whisper-1").First(&createdTS).Error; err != nil {
		t.Fatalf("expected persisted timeline_transcription task: %v", err)
	}
	decTSInput, err := localcrypto.TaskCodec{DataDir: rt.cfg.DataDir}.DecryptInputJSON(createdTS.InputJSON)
	if err != nil || createdTS.Provider != "beeftv" || !strings.Contains(decTSInput, `"managedTokenId":"2"`) {
		t.Fatalf("expected managedTokenId=\"2\" via cookie TokenID propagation, got provider=%q input=%s err=%v", createdTS.Provider, decTSInput, err)
	}
	resolvedProCred, err := rt.beefTV.ResolveForUser(context.Background(), "beeftv:202", "")
	if err != nil || resolvedProCred.TokenID != "2" {
		t.Fatalf("ResolveForUser must preserve TokenID=2, got (%+v, %v)", resolvedProCred, err)
	}
	reqCustomTS, _ := http.NewRequest(http.MethodPost, baseURL+"/api/timeline/transcriptions", bytes.NewReader([]byte(`{"projectId":"c-e2e","resourceId":"res-audio-1","model":"custom::whisper-1"}`)))
	reqCustomTS.Header.Set("Origin", "http://127.0.0.1:5173")
	reqCustomTS.Header.Set("Content-Type", "application/json")
	resCustomTS, err := proClient.Do(reqCustomTS)
	if err == nil {
		_ = resCustomTS.Body.Close()
	}
	if err != nil || resCustomTS.StatusCode == http.StatusOK {
		t.Fatalf("expected custom BYOK transcription rejected in web mode, got (%v, %v)", resCustomTS, err)
	}
}

func TestMigrateWebSchemaWidensExistingPostgresAgentOpID(t *testing.T) {
	pgDSN := createTempPostgresDB(t)
	db, err := database.Open(database.Config{Driver: "postgres", DSN: pgDSN})
	if err != nil {
		t.Fatalf("open temp postgres db: %v", err)
	}
	if err := db.Exec(`CREATE TABLE agent_op_records (
		user_id varchar(191) NOT NULL,
		op_id varchar(80) NOT NULL,
		op varchar(64) NOT NULL DEFAULT '',
		status varchar(32) NOT NULL DEFAULT '',
		PRIMARY KEY (user_id, op_id)
	)`).Error; err != nil {
		t.Fatalf("create legacy agent_op_records: %v", err)
	}
	if err := db.Exec(`INSERT INTO agent_op_records (user_id, op_id, op, status) VALUES ('u-1', 'short-op-id', 'canvas.get', 'ok')`).Error; err != nil {
		t.Fatalf("seed legacy row: %v", err)
	}
	if err := db.Exec(`CREATE TABLE web_schema_migrations (
		version integer PRIMARY KEY,
		name text NOT NULL,
		applied_at timestamptz NOT NULL DEFAULT now()
	)`).Error; err != nil {
		t.Fatalf("create legacy web_schema_migrations: %v", err)
	}
	if err := db.Exec(`INSERT INTO web_schema_migrations (version, name) VALUES (3, 'web-runtime-v3')`).Error; err != nil {
		t.Fatalf("seed v3 migration row: %v", err)
	}
	if err := database.MigrateWebSchema(db); err != nil {
		t.Fatalf("MigrateWebSchema: %v", err)
	}
	var maxLen int
	if err := db.Raw(`SELECT COALESCE(character_maximum_length, 0) FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'agent_op_records' AND column_name = 'op_id'`).Scan(&maxLen).Error; err != nil {
		t.Fatalf("query column width: %v", err)
	}
	if maxLen < 191 {
		t.Fatalf("expected agent_op_records.op_id width >= 191, got %d", maxLen)
	}
	var existingCount int64
	if err := db.Table("agent_op_records").Where("user_id = ? AND op_id = ?", "u-1", "short-op-id").Count(&existingCount).Error; err != nil || existingCount != 1 {
		t.Fatalf("expected existing row preserved, got count=%d err=%v", existingCount, err)
	}
	longOpID := "external-write:attach-node:9c468fd022019288c443e02cd05739ca:video-node-12345678901234567890:0"
	if err := db.Create(&model.AgentOpRecord{UserID: "u-1", OpID: longOpID, Op: "canvas.task.bind", Status: "ok"}).Error; err != nil {
		t.Fatalf("insert long op_id after migration: %v", err)
	}
}
