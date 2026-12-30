package webauth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"

	"gorm.io/gorm"
)

func openTestWebAuthDB(t *testing.T) *gorm.DB {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "webauth-test.db")
	db, err := database.Open(database.Config{Driver: "sqlite", DSN: dbPath})
	if err != nil {
		t.Fatalf("open sqlite db: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	if err := db.AutoMigrate(&model.WebAuthSession{}, &model.WebOAuthState{}); err != nil {
		t.Fatalf("automigrate webauth models: %v", err)
	}
	return db
}

type mockBeefTVAuthServer struct {
	server        *httptest.Server
	secret        string
	revokedCount  atomic.Int32
	lastChallenge atomic.Value
	exchangeFn    func(verifier string) (int, any)
	directLoginFn func(method, username, password, wechatCode string) (int, any)
	methodsFn     func() (int, any)
	statusFn      func(bearer string) (int, any)
}

func newMockBeefTVAuthServer(t *testing.T, secret string) *mockBeefTVAuthServer {
	t.Helper()
	m := &mockBeefTVAuthServer{secret: secret}
	m.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/oauth/web/token":
			if r.Header.Get(ClientSecretHeader) != m.secret {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":"invalid_client"}`))
				return
			}
			var body struct {
				ClientID     string `json:"client_id"`
				Code         string `json:"code"`
				RedirectURI  string `json:"redirect_uri"`
				CodeVerifier string `json:"code_verifier"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			wantChallenge, _ := m.lastChallenge.Load().(string)
			if wantChallenge != "" {
				sum := sha256.Sum256([]byte(body.CodeVerifier))
				got := base64.RawURLEncoding.EncodeToString(sum[:])
				if got != wantChallenge {
					w.WriteHeader(http.StatusBadRequest)
					_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
					return
				}
			}
			if m.exchangeFn != nil {
				status, payload := m.exchangeFn(body.CodeVerifier)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(status)
				_ = json.NewEncoder(w).Encode(payload)
				return
			}
			w.WriteHeader(http.StatusBadRequest)
		case r.Method == http.MethodGet && r.URL.Path == "/api/oauth/web/methods":
			if m.methodsFn != nil {
				status, payload := m.methodsFn()
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(status)
				_ = json.NewEncoder(w).Encode(payload)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"success":true,"password_enabled":true,"wechat_enabled":true,"wechat_qrcode":"https://beeftv.cn/qr.png","phone_sms_enabled":false}`))
		case r.Method == http.MethodPost && r.URL.Path == "/api/oauth/web/direct-login":
			if r.Header.Get(ClientSecretHeader) != m.secret {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"error":"invalid_client"}`))
				return
			}
			var body struct {
				ClientID   string `json:"client_id"`
				Method     string `json:"method"`
				Username   string `json:"username"`
				Password   string `json:"password"`
				WeChatCode string `json:"wechat_code"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if m.directLoginFn != nil {
				status, payload := m.directLoginFn(body.Method, body.Username, body.Password, body.WeChatCode)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(status)
				_ = json.NewEncoder(w).Encode(payload)
				return
			}
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"code":"invalid_credentials","message":"账号或密码错误"}`))
		case r.Method == http.MethodPost && r.URL.Path == "/api/oauth/web/revoke":
			if r.Header.Get(ClientSecretHeader) != m.secret {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			m.revokedCount.Add(1)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"revoked":true}`))
		case r.Method == http.MethodGet && r.URL.Path == "/v1/beeftv/sync/status":
			auth := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
			if m.statusFn != nil {
				status, payload := m.statusFn(auth)
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(status)
				_ = json.NewEncoder(w).Encode(payload)
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"success":true,"data":{"plan_code":"pro","plan_name":"Pro 个人版","plan_status":"active","web_access_enabled":true,"spaces":[]}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(m.server.Close)
	return m
}

func testServiceConfig(beefOrigin string) Config {
	key, _ := ParseSessionKey("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	return Config{
		BeefTVOrigin:       beefOrigin,
		WebPublicOrigin:    "https://web.beeftv.cn",
		AllowedOrigins:     []string{"https://web.beeftv.cn"},
		ClientSecret:       "test-client-secret-value-1234",
		SessionKey:         key,
		SessionTTL:         time.Hour,
		StateTTL:           10 * time.Minute,
		MembershipCacheTTL: 5 * time.Second,
		AllowLoopbackHTTP:  true,
	}
}

func TestConfigValidationAndStrictSecretFiles(t *testing.T) {
	if _, err := ParseAllowedOrigins("*", true); err == nil {
		t.Fatal("expected wildcard origin to be rejected")
	}
	if _, err := ParseAllowedOrigins("http://app.beeftv.cn", false); err == nil {
		t.Fatal("expected non-loopback plain http origin to be rejected")
	}
	if _, err := ParseAllowedOrigins("https://web.beeftv.cn/app", false); err == nil {
		t.Fatal("expected origin with path to be rejected")
	}

	dir := t.TempDir()
	insecurePath := filepath.Join(dir, "insecure.key")
	if err := os.WriteFile(insecurePath, []byte("secret-value-1234567890"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(insecurePath, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadStrictSecretFile(insecurePath); !errors.Is(err, ErrSecretFileInsecure) {
		t.Fatalf("expected ErrSecretFileInsecure for 0644 file, got %v", err)
	}
	if err := os.Chmod(insecurePath, 0o664); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadStrictSecretFile(insecurePath); !errors.Is(err, ErrSecretFileInsecure) {
		t.Fatalf("expected ErrSecretFileInsecure for 0664 file, got %v", err)
	}

	strictPath := filepath.Join(dir, "strict.key")
	if err := os.WriteFile(strictPath, []byte("secret-value-1234567890\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	val, err := LoadStrictSecretFile(strictPath)
	if err != nil || val != "secret-value-1234567890" {
		t.Fatalf("LoadStrictSecretFile = (%q, %v)", val, err)
	}
}

func TestPKCEStateReplayAndAESGCMAAD(t *testing.T) {
	db := openTestWebAuthDB(t)
	mockAuth := newMockBeefTVAuthServer(t, "test-client-secret-value-1234")
	mockAuth.exchangeFn = func(_ string) (int, any) {
		return http.StatusOK, OAuthTokenExchangeResult{
			AccessToken: "sk-pro-token-1",
			TokenID:     11,
			User:        OAuthUser{ID: 42, Username: "prouser", DisplayName: "Pro", Email: "pro@beeftv.cn"},
			Membership:  MembershipSummary{PlanCode: "pro", PlanName: "Pro 个人版", Status: "active", WebAccessEnabled: true, MonthlyCloudExportMinutes: 60},
		}
	}
	svc, err := NewService(db, testServiceConfig(mockAuth.server.URL), nil)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	start, err := svc.StartLogin(context.Background(), "/canvas/demo?tab=1")
	if err != nil {
		t.Fatalf("StartLogin: %v", err)
	}
	u, err := url.Parse(start.AuthorizeURL)
	if err != nil {
		t.Fatal(err)
	}
	challenge := u.Query().Get("code_challenge")
	if u.Query().Get("code_challenge_method") != "S256" || challenge == "" {
		t.Fatalf("unexpected authorize URL: %s", start.AuthorizeURL)
	}
	mockAuth.lastChallenge.Store(challenge)

	// Mismatched tx cookie must fail without consuming state.
	if _, _, err := svc.CompleteCallback(context.Background(), "code-1", start.State, "wrong-tx"); !errors.Is(err, ErrOAuthStateInvalid) {
		t.Fatalf("expected ErrOAuthStateInvalid on tx mismatch, got %v", err)
	}

	// Valid callback succeeds once.
	rawToken, auth, err := svc.CompleteCallback(context.Background(), "code-1", start.State, start.TxToken)
	if err != nil {
		t.Fatalf("CompleteCallback: %v", err)
	}
	if auth.UserID != "beeftv:42" || auth.ReturnTo != "/canvas/demo?tab=1" {
		t.Fatalf("unexpected auth session: %+v", auth)
	}

	// State replay must be rejected.
	if _, _, err := svc.CompleteCallback(context.Background(), "code-1", start.State, start.TxToken); !errors.Is(err, ErrOAuthStateInvalid) {
		t.Fatalf("expected ErrOAuthStateInvalid on replay, got %v", err)
	}

	// AAD mismatch / tampering on stored ciphertext rejects decryption.
	var row model.WebAuthSession
	if err := db.Where("session_id = ?", auth.SessionID).First(&row).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := decryptWithAAD(svc.cfg.SessionKey, row.AccessTokenEnc, "web_session:"+auth.SessionID+":beeftv:999"); err == nil {
		t.Fatal("expected AES-GCM AAD mismatch to fail")
	}
	if err := db.Model(&model.WebAuthSession{}).Where("session_id = ?", auth.SessionID).Update("user_id", "beeftv:999").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AuthenticateSession(context.Background(), rawToken, false); !errors.Is(err, ErrSessionNotFound) {
		t.Fatalf("expected tampered user_id AAD check to fail with ErrSessionNotFound, got %v", err)
	}
}

func TestFreeUserRejectedAndProDowngradeResetAndRevoke(t *testing.T) {
	db := openTestWebAuthDB(t)
	mockAuth := newMockBeefTVAuthServer(t, "test-client-secret-value-1234")
	svc, err := NewService(db, testServiceConfig(mockAuth.server.URL), nil)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	svc.now = func() time.Time { return now }

	// 1. Free user rejected & upstream token immediately revoked.
	mockAuth.exchangeFn = func(_ string) (int, any) {
		return http.StatusOK, OAuthTokenExchangeResult{
			AccessToken: "sk-free-token",
			TokenID:     7,
			User:        OAuthUser{ID: 100, Username: "freeuser"},
			Membership:  MembershipSummary{PlanCode: "free", PlanName: "Free", Status: "active", WebAccessEnabled: false},
		}
	}
	startFree, _ := svc.StartLogin(context.Background(), "https://evil.com/phish")
	if _, _, err := svc.CompleteCallback(context.Background(), "code-free", startFree.State, startFree.TxToken); !errors.Is(err, ErrWebMembershipRequired) {
		t.Fatalf("expected ErrWebMembershipRequired, got %v", err)
	}
	if mockAuth.revokedCount.Load() != 1 {
		t.Fatalf("expected free token to be revoked immediately, revokedCount=%d", mockAuth.revokedCount.Load())
	}

	// 2. Pro + Studio user logs in, switches space, then experiences membership downgrade + upstream 401.
	mockAuth.exchangeFn = func(_ string) (int, any) {
		return http.StatusOK, OAuthTokenExchangeResult{
			AccessToken: "sk-studio-token",
			TokenID:     8,
			User:        OAuthUser{ID: 101, Username: "studiouser", DisplayName: "Studio", Email: "s@beeftv.cn"},
			Membership:  MembershipSummary{PlanCode: "studio", PlanName: "Studio 团队版", Status: "active", WebAccessEnabled: true, MonthlyCloudExportMinutes: 200},
			Spaces: []SpaceSummary{
				{SpaceType: "team", TeamID: "team_a", Name: "Alpha 工作室", Role: "member", PlanCode: "studio", WebAccessEnabled: true, CanWrite: true},
			},
		}
	}
	startPro, _ := svc.StartLogin(context.Background(), "https://evil.com")
	rawTok, auth, err := svc.CompleteCallback(context.Background(), "code-studio", startPro.State, startPro.TxToken)
	if err != nil {
		t.Fatalf("studio callback: %v", err)
	}
	if auth.ReturnTo != "/" {
		t.Fatalf("expected unsafe returnTo sanitized to '/', got %q", auth.ReturnTo)
	}

	view, err := svc.SetActiveSpace(context.Background(), rawTok, "team_a")
	if err != nil || view.ActiveTeamID != "team_a" {
		t.Fatalf("SetActiveSpace(team_a) = (%+v, %v)", view, err)
	}
	if _, err := svc.SetActiveSpace(context.Background(), rawTok, "team_forbidden"); !errors.Is(err, ErrTeamAccessDenied) {
		t.Fatalf("expected ErrTeamAccessDenied, got %v", err)
	}

	// Advance clock past MembershipCacheTTL and downgrade user to Free in sync/status.
	now = now.Add(30 * time.Second)
	mockAuth.statusFn = func(_ string) (int, any) {
		return http.StatusOK, map[string]any{
			"success": true,
			"data": map[string]any{
				"plan_code":                    "free",
				"plan_name":                    "Free",
				"plan_status":                  "active",
				"web_access_enabled":           false,
				"monthly_cloud_export_minutes": 0,
				"spaces": []SpaceSummary{
					{SpaceType: "personal", PlanCode: "free", PlanName: "Free", PlanStatus: "active", WebAccessEnabled: false, CanWrite: true},
				},
			},
		}
	}
	refreshed, err := svc.AuthenticateSession(context.Background(), rawTok, false)
	if err != nil {
		t.Fatalf("AuthenticateSession refresh: %v", err)
	}
	if refreshed.View.WebAccessEnabled || refreshed.View.PlanCode != "free" || refreshed.View.MonthlyExportMinutes != 0 {
		t.Fatalf("expected downgrade reset to free, got %+v", refreshed.View)
	}

	// Upstream 401 auto-revokes local session.
	mockAuth.statusFn = func(_ string) (int, any) {
		return http.StatusUnauthorized, map[string]any{"error": "unauthorized"}
	}
	if _, err := svc.AuthenticateSession(context.Background(), rawTok, true); !errors.Is(err, ErrWebUnauthorized) {
		t.Fatalf("expected ErrWebUnauthorized, got %v", err)
	}
	if _, err := svc.AuthenticateSession(context.Background(), rawTok, false); !errors.Is(err, ErrSessionNotFound) {
		t.Fatalf("expected auto-revoked session to return ErrSessionNotFound, got %v", err)
	}
}

func TestStaleActiveTeamAutoClearSingleflightBackoffAndInternalToken(t *testing.T) {
	db := openTestWebAuthDB(t)
	mockAuth := newMockBeefTVAuthServer(t, "test-client-secret-value-1234")
	mockAuth.exchangeFn = func(_ string) (int, any) {
		return http.StatusOK, OAuthTokenExchangeResult{
			AccessToken: "sk-studio-refresh",
			TokenID:     15,
			User:        OAuthUser{ID: 77, Username: "studio77", DisplayName: "Studio 77", Email: "s77@beeftv.cn"},
			Membership:  MembershipSummary{PlanCode: "studio", PlanName: "Studio", Status: "active", WebAccessEnabled: true},
			Spaces: []SpaceSummary{
				{SpaceType: "personal", PlanCode: "pro", WebAccessEnabled: true, CanWrite: true},
				{SpaceType: "team", TeamID: "team_active", Name: "Team Active", Role: "member", PlanCode: "studio", WebAccessEnabled: true, CanWrite: true},
			},
		}
	}
	svc, err := NewService(db, testServiceConfig(mockAuth.server.URL), nil)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	svc.now = func() time.Time { return now }

	start, _ := svc.StartLogin(context.Background(), "/")
	rawTok, _, err := svc.CompleteCallback(context.Background(), "code-s77", start.State, start.TxToken)
	if err != nil {
		t.Fatalf("CompleteCallback: %v", err)
	}
	if _, err := svc.SetActiveSpace(context.Background(), rawTok, "team_active"); err != nil {
		t.Fatalf("SetActiveSpace: %v", err)
	}

	// Internal short-lived callback delegation token works via AuthenticateCallbackToken.
	ta, err := svc.ResolveActiveTenantAuth(context.Background(), "beeftv:77", "team_active")
	if err != nil || !strings.HasPrefix(ta.CallbackToken, "int1.") || ta.TenantKey != "beeftv:77#team:team_active" {
		t.Fatalf("ResolveActiveTenantAuth = (%+v, %v)", ta, err)
	}
	cbAuth, err := svc.AuthenticateCallbackToken(context.Background(), ta.CallbackToken)
	if err != nil || cbAuth.UserID != "beeftv:77" {
		t.Fatalf("AuthenticateCallbackToken = (%+v, %v)", cbAuth, err)
	}
	if _, err := svc.AuthenticateCallbackToken(context.Background(), ta.CallbackToken+"tamper"); err == nil {
		t.Fatal("expected tampered internal token to fail")
	}

	// Simulate team removal on upstream + concurrent stale refresh calls -> singleflight coalesces to 1 HTTP call & auto-clears ActiveTeamID!
	var statusHits atomic.Int32
	mockAuth.statusFn = func(_ string) (int, any) {
		statusHits.Add(1)
		time.Sleep(25 * time.Millisecond)
		return http.StatusOK, map[string]any{
			"success": true,
			"data": map[string]any{
				"plan_code":          "pro",
				"plan_name":          "Pro",
				"plan_status":        "active",
				"web_access_enabled": true,
				"spaces": []SpaceSummary{
					{SpaceType: "personal", PlanCode: "pro", WebAccessEnabled: true, CanWrite: true},
				},
			},
		}
	}
	now = now.Add(10 * time.Minute)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			auth, aErr := svc.AuthenticateSession(context.Background(), rawTok, false)
			if aErr != nil {
				t.Errorf("concurrent AuthenticateSession failed: %v", aErr)
				return
			}
			effTeam, tErr := svc.ResolveEffectiveTeamID(auth, "")
			if tErr != nil || effTeam != "" {
				t.Errorf("expected stale team cleared to personal space, got (%q, %v)", effTeam, tErr)
			}
			if _, expErr := svc.ResolveEffectiveTeamID(auth, "team_active"); !errors.Is(expErr, ErrTeamAccessDenied) {
				t.Errorf("expected explicit removed team header rejected, got %v", expErr)
			}
		}()
	}
	wg.Wait()
	if statusHits.Load() != 1 {
		t.Fatalf("expected singleflight to coalesce 8 refreshes into 1 upstream call, got %d", statusHits.Load())
	}

	// Simulate transient 502 upstream failure -> backoff prevents stampeding on immediate retries.
	now = now.Add(10 * time.Minute)
	statusHits.Store(0)
	mockAuth.statusFn = func(_ string) (int, any) {
		statusHits.Add(1)
		return http.StatusBadGateway, map[string]any{"error": "bad_gateway"}
	}
	for i := 0; i < 4; i++ {
		if _, err := svc.AuthenticateSession(context.Background(), rawTok, false); err != nil {
			t.Fatalf("expected cached session during transient upstream failure, got %v", err)
		}
	}
	if statusHits.Load() != 1 {
		t.Fatalf("expected 30s backoff to suppress repeat upstream calls, got %d", statusHits.Load())
	}

	// Revoking session invalidates int1 callback tokens immediately.
	if err := svc.Logout(context.Background(), rawTok); err != nil {
		t.Fatalf("Logout: %v", err)
	}
	if _, err := svc.AuthenticateCallbackToken(context.Background(), ta.CallbackToken); err == nil {
		t.Fatal("expected revoked session to reject internal delegation token")
	}
}

func TestStudioTeamOnlyMemberLoginAndRefresh(t *testing.T) {
	db := openTestWebAuthDB(t)
	mockAuth := newMockBeefTVAuthServer(t, "test-client-secret-value-1234")
	now := time.Unix(1770000000, 0).UTC()
	svc, err := NewService(db, testServiceConfig(mockAuth.server.URL), nil)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	svc.now = func() time.Time { return now }

	login, err := svc.StartLogin(context.Background(), "/projects")
	if err != nil {
		t.Fatalf("StartLogin: %v", err)
	}
	parsedAuth, _ := url.Parse(login.AuthorizeURL)
	mockAuth.lastChallenge.Store(parsedAuth.Query().Get("code_challenge"))

	studioSpaces := []SpaceSummary{
		{
			SpaceType:                 "personal",
			TeamID:                    "",
			Name:                      "个人空间",
			Role:                      "owner",
			PlanCode:                  "free",
			PlanName:                  "Free 免费版",
			PlanStatus:                "active",
			WebAccessEnabled:          false,
			MonthlyCloudExportMinutes: 0,
			CanWrite:                  true,
		},
		{
			SpaceType:                 "team",
			TeamID:                    "team_studio_1",
			Name:                      "Studio Team",
			Role:                      "member",
			PlanCode:                  "studio",
			PlanName:                  "Studio 团队版",
			PlanStatus:                "active",
			WebAccessEnabled:          true,
			MonthlyCloudExportMinutes: 300,
			CanWrite:                  true,
		},
	}

	mockAuth.exchangeFn = func(_ string) (int, any) {
		return http.StatusOK, map[string]any{
			"access_token": "sk-studio-team-only-token",
			"token_id":     88,
			"user": OAuthUser{
				ID:          303,
				Username:    "studio_member",
				DisplayName: "Studio Member",
			},
			"membership": MembershipSummary{
				PlanCode:                  "free",
				PlanName:                  "Free 免费版",
				Scope:                     "personal",
				Status:                    "active",
				WebAccessEnabled:          false,
				MonthlyCloudExportMinutes: 0,
			},
			"spaces": studioSpaces,
		}
	}

	rawTok, auth, err := svc.CompleteCallback(context.Background(), "code-studio-only", login.State, login.TxToken)
	if err != nil {
		t.Fatalf("CompleteCallback failed for Studio-team-only member: %v", err)
	}
	if mockAuth.revokedCount.Load() != 0 {
		t.Fatalf("expected no token revocation for entitled Studio member, got %d", mockAuth.revokedCount.Load())
	}
	if !auth.View.WebAccessEnabled || auth.View.PlanCode != "studio" || auth.View.MonthlyExportMinutes != 300 {
		t.Fatalf("unexpected Studio member view: %+v", auth.View)
	}
	if auth.View.ActiveTeamID != "" {
		t.Fatalf("expected initial ActiveTeamID empty (personal selected), got %q", auth.View.ActiveTeamID)
	}

	// Forced refresh returning personal=free in top-level fields + Studio team in spaces must preserve entitlement.
	mockAuth.statusFn = func(_ string) (int, any) {
		return http.StatusOK, map[string]any{
			"success": true,
			"data": map[string]any{
				"plan_code":                    "free",
				"plan_name":                    "Free 免费版",
				"plan_status":                  "active",
				"web_access_enabled":           false,
				"monthly_cloud_export_minutes": 0,
				"spaces":                       studioSpaces,
			},
		}
	}
	refreshed, err := svc.AuthenticateSession(context.Background(), rawTok, true)
	if err != nil {
		t.Fatalf("AuthenticateSession(forceRefresh) failed: %v", err)
	}
	if !refreshed.View.WebAccessEnabled || refreshed.View.PlanCode != "studio" || refreshed.View.MonthlyExportMinutes != 300 {
		t.Fatalf("expected Studio entitlement preserved on refresh, got %+v", refreshed.View)
	}

	// Forced refresh after Studio team removal drops WebAccessEnabled cleanly to false / free.
	mockAuth.statusFn = func(_ string) (int, any) {
		return http.StatusOK, map[string]any{
			"success": true,
			"data": map[string]any{
				"plan_code":                    "free",
				"plan_name":                    "Free 免费版",
				"plan_status":                  "active",
				"web_access_enabled":           false,
				"monthly_cloud_export_minutes": 0,
				"spaces":                       studioSpaces[:1],
			},
		}
	}
	downgraded, err := svc.AuthenticateSession(context.Background(), rawTok, true)
	if err != nil {
		t.Fatalf("AuthenticateSession(downgrade) failed: %v", err)
	}
	if downgraded.View.WebAccessEnabled || downgraded.View.PlanCode != "free" || downgraded.View.MonthlyExportMinutes != 0 {
		t.Fatalf("expected downgraded free view after Studio removal, got %+v", downgraded.View)
	}
}

func TestServiceDirectLoginAndMethods(t *testing.T) {
	db := openTestWebAuthDB(t)
	mockAuth := newMockBeefTVAuthServer(t, "test-client-secret-value-1234")
	cfg := testServiceConfig(mockAuth.server.URL)
	svc, err := NewService(db, cfg, mockAuth.server.Client())
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	methods := svc.GetLoginMethods(context.Background())
	if !methods.PasswordEnabled || !methods.WeChatEnabled || methods.WeChatQRCode != "https://beeftv.cn/qr.png" || methods.PhoneSMSEnabled {
		t.Fatalf("unexpected methods: %+v", methods)
	}

	mockAuth.directLoginFn = func(method, username, password, wechatCode string) (int, any) {
		if method == "password" && username == "freeuser" && password == "secret" {
			return http.StatusOK, map[string]any{
				"access_token": "sk-free-web",
				"token_id":     88,
				"user":         map[string]any{"id": 901, "username": "freeuser", "display_name": "Free 用户", "email": "free@beeftv.cn"},
				"membership":   map[string]any{"plan_code": "free", "plan_name": "Free 体验版", "scope": "personal", "status": "active", "web_access_enabled": false, "monthly_cloud_export_minutes": 0},
				"spaces":       []any{},
			}
		}
		if username == "2fauser" {
			return http.StatusForbidden, map[string]any{"code": "two_fa_required", "message": "需要两步验证"}
		}
		return http.StatusUnauthorized, map[string]any{"code": "invalid_credentials", "message": "账号或密码错误"}
	}

	if _, _, err := svc.DirectLogin(context.Background(), DirectLoginInput{Method: "password", Username: "bad", Password: "wrong"}); !errors.Is(err, ErrWebInvalidCredentials) {
		t.Fatalf("expected ErrWebInvalidCredentials, got %v", err)
	}
	if _, _, err := svc.DirectLogin(context.Background(), DirectLoginInput{Method: "password", Username: "2fauser", Password: "secret"}); !errors.Is(err, ErrWebTwoFARequired) {
		t.Fatalf("expected ErrWebTwoFARequired, got %v", err)
	}
	tok, auth, err := svc.DirectLogin(context.Background(), DirectLoginInput{Method: "password", Username: "freeuser", Password: "secret"})
	if err != nil {
		t.Fatalf("DirectLogin(freeuser): %v", err)
	}
	if tok == "" || auth == nil || auth.View.WebAccessEnabled || auth.View.DisplayName != "Free 用户" {
		t.Fatalf("expected persisted Free session without entitlement rejection, got %+v", auth)
	}
	if mockAuth.revokedCount.Load() != 0 {
		t.Fatalf("Free DirectLogin must not revoke token so locked workspace keeps identity")
	}
}

func TestParseAllowedUserIDsAndBetaAllowlistEnforcement(t *testing.T) {
	ids, err := ParseAllowedUserIDs(" 1, 2 , 1 ")
	if err != nil {
		t.Fatalf("ParseAllowedUserIDs valid: %v", err)
	}
	if len(ids) != 2 || ids[0] != 1 || ids[1] != 2 {
		t.Fatalf("unexpected parsed ids: %v", ids)
	}
	if empty, emptyErr := ParseAllowedUserIDs("   "); emptyErr != nil || len(empty) != 0 {
		t.Fatalf("expected empty allowlist nil/no error, got (%v, %v)", empty, emptyErr)
	}
	for _, bad := range []string{"1,,2", "abc", "0", "-5"} {
		if _, badErr := ParseAllowedUserIDs(bad); badErr == nil {
			t.Fatalf("expected invalid allowlist %q to fail", bad)
		}
	}

	db := openTestWebAuthDB(t)
	mockAuth := newMockBeefTVAuthServer(t, "test-client-secret-value-1234")
	cfg := testServiceConfig(mockAuth.server.URL)
	cfg.AllowedBeefTVUserIDs = []int{1, 2}
	svc, err := NewService(db, cfg, mockAuth.server.Client())
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}

	// Non-allowlisted Pro user rejected on OAuth callback + token revoked.
	startDenied, err := svc.StartLogin(context.Background(), "/canvas")
	if err != nil {
		t.Fatalf("StartLogin: %v", err)
	}
	parsedAuth, _ := url.Parse(startDenied.AuthorizeURL)
	mockAuth.lastChallenge.Store(parsedAuth.Query().Get("code_challenge"))
	mockAuth.exchangeFn = func(_ string) (int, any) {
		return http.StatusOK, map[string]any{
			"access_token": "sk-pro-non-beta",
			"token_id":     9001,
			"user":         map[string]any{"id": 999, "username": "outsider", "display_name": "Outsider"},
			"membership":   map[string]any{"plan_code": "pro", "plan_name": "Pro", "status": "active", "web_access_enabled": true},
			"spaces":       []any{},
		}
	}
	if _, _, err := svc.CompleteCallback(context.Background(), "code-outsider", startDenied.State, startDenied.TxToken); !errors.Is(err, ErrWebBetaInviteOnly) {
		t.Fatalf("expected ErrWebBetaInviteOnly on OAuth callback, got %v", err)
	}
	if mockAuth.revokedCount.Load() != 1 {
		t.Fatalf("expected outsider OAuth token revoked once, got %d", mockAuth.revokedCount.Load())
	}

	// Non-allowlisted user rejected on direct login + token revoked.
	mockAuth.directLoginFn = func(_, username, _, _ string) (int, any) {
		uid := 2
		if username == "outsider" {
			uid = 999
		}
		return http.StatusOK, map[string]any{
			"access_token": "sk-direct",
			"token_id":     uid,
			"user":         map[string]any{"id": uid, "username": username, "display_name": username},
			"membership":   map[string]any{"plan_code": "studio", "plan_name": "Studio", "status": "active", "web_access_enabled": true},
			"spaces":       []any{},
		}
	}
	if _, _, err := svc.DirectLogin(context.Background(), DirectLoginInput{Method: "password", Username: "outsider", Password: "secret"}); !errors.Is(err, ErrWebBetaInviteOnly) {
		t.Fatalf("expected ErrWebBetaInviteOnly on direct login, got %v", err)
	}
	if mockAuth.revokedCount.Load() != 2 {
		t.Fatalf("expected outsider direct token revoked, got %d", mockAuth.revokedCount.Load())
	}

	// Allowlisted user (id=2) succeeds cleanly.
	tok, auth, err := svc.DirectLogin(context.Background(), DirectLoginInput{Method: "password", Username: "lucas", Password: "secret"})
	if err != nil {
		t.Fatalf("expected allowlisted user id=2 to succeed: %v", err)
	}
	if tok == "" || auth == nil || auth.View.BeefTVUserID != 2 {
		t.Fatalf("unexpected allowlisted session: %+v", auth)
	}
	if _, err := svc.AuthenticateSession(context.Background(), tok, false); err != nil {
		t.Fatalf("AuthenticateSession allowlisted failed: %v", err)
	}

	// Tightening allowlist to only [1] immediately blocks existing id=2 session.
	cfgStrict := cfg
	cfgStrict.AllowedBeefTVUserIDs = []int{1}
	svcStrict, err := NewService(db, cfgStrict, mockAuth.server.Client())
	if err != nil {
		t.Fatalf("NewService strict: %v", err)
	}
	if _, err := svcStrict.AuthenticateSession(context.Background(), tok, false); !errors.Is(err, ErrWebBetaInviteOnly) {
		t.Fatalf("expected tightened allowlist to block user id=2 session, got %v", err)
	}
	var sessionCount int64
	if err := db.Model(&model.WebAuthSession{}).Where("session_id = ? AND revoked_at IS NOT NULL", HashToken(tok)).Count(&sessionCount).Error; err != nil || sessionCount != 1 {
		t.Fatalf("expected revoked_at populated for tightened session, count=%d err=%v", sessionCount, err)
	}

	// Empty allowlist permits users outside [1,2] cleanly.
	cfgOpen := cfg
	cfgOpen.AllowedBeefTVUserIDs = nil
	svcOpen, err := NewService(db, cfgOpen, mockAuth.server.Client())
	if err != nil {
		t.Fatalf("NewService open: %v", err)
	}
	tokOpen, authOpen, err := svcOpen.DirectLogin(context.Background(), DirectLoginInput{Method: "password", Username: "outsider", Password: "secret"})
	if err != nil || tokOpen == "" || authOpen == nil || authOpen.View.BeefTVUserID != 999 {
		t.Fatalf("expected empty allowlist to allow outsider, got (%v, %+v)", err, authOpen)
	}
	taOpen, err := svcOpen.ResolveActiveTenantAuth(context.Background(), authOpen.UserID, "")
	if err != nil || taOpen == nil {
		t.Fatalf("ResolveActiveTenantAuth open failed: %v", err)
	}
	if _, err := svcOpen.AuthenticateCallbackToken(context.Background(), taOpen.CallbackToken); err != nil {
		t.Fatalf("AuthenticateCallbackToken open failed: %v", err)
	}
	if _, err := svcStrict.ResolveActiveTenantAuth(context.Background(), authOpen.UserID, ""); !errors.Is(err, ErrWebBetaInviteOnly) {
		t.Fatalf("expected strict ResolveActiveTenantAuth rejected with ErrWebBetaInviteOnly, got %v", err)
	}
	if _, err := svcStrict.AuthenticateCallbackToken(context.Background(), taOpen.CallbackToken); !errors.Is(err, ErrWebBetaInviteOnly) {
		t.Fatalf("expected strict AuthenticateCallbackToken rejected with ErrWebBetaInviteOnly, got %v", err)
	}
}

func TestOAuthClientGlobalAPIRoutesAuthorizeToWebOrigin(t *testing.T) {
	var seenMethodPath string
	hc := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			seenMethodPath = r.Method + " " + r.URL.Scheme + "://" + r.URL.Host + r.URL.Path
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": []string{"application/json"}},
				Body:       io.NopCloser(strings.NewReader(`{"success":true,"password_enabled":true,"wechat_enabled":false,"phone_sms_enabled":false}`)),
			}, nil
		}),
	}
	for _, rawOrigin := range []string{"https://api.beeftv.ai", "https://api.beeftv.ai:443"} {
		seenMethodPath = ""
		client := newOAuthClient(Config{
			BeefTVOrigin: rawOrigin,
			ClientSecret: "secret-1234",
		}, hc)

		rawAuth := client.BuildAuthorizeURL("https://app.beeftv.ai/api/auth/callback", "chal", "st")
		parsed, err := url.Parse(rawAuth)
		if err != nil {
			t.Fatalf("parse authorize url for %s: %v", rawOrigin, err)
		}
		if parsed.Scheme != "https" || parsed.Host != "beeftv.ai" || parsed.Path != "/oauth/web/authorize" {
			t.Fatalf("unexpected authorize url for %s: %s", rawOrigin, rawAuth)
		}

		// S2S calls must continue targeting api.beeftv.ai directly (without :443).
		methods, err := client.GetLoginMethods(context.Background())
		if err != nil {
			t.Fatalf("GetLoginMethods(%s) failed: %v", rawOrigin, err)
		}
		if !methods.PasswordEnabled || methods.WeChatEnabled {
			t.Fatalf("unexpected methods for %s: %+v", rawOrigin, methods)
		}
		if seenMethodPath != "GET https://api.beeftv.ai/api/oauth/web/methods" {
			t.Fatalf("S2S request target for %s = %q, want GET https://api.beeftv.ai/api/oauth/web/methods", rawOrigin, seenMethodPath)
		}
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}
