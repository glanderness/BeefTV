package bootstrap

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	goruntime "runtime"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/assistantmcp"
	canvasHandler "infinite-canvas/backend/internal/handler"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/outbound"
	"infinite-canvas/backend/internal/pluginhost"
	"infinite-canvas/backend/internal/plugins"
)

const (
	testHostedSecret = "hosted-secret-for-bootstrap-tests-0123456789"
	testHostedOrigin = "https://studio.beeftv.app"
)

func resetHostedProcessPolicies(t *testing.T) {
	t.Helper()
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", os.Getenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS"))
	t.Cleanup(func() {
		outbound.SetAllowPrivateUpstreams(nil)
		pluginhost.SetHostedMode(false)
		plugins.SetHostedMode(false)
		operations.SetDefaultHostedMode(false)
	})
}

func TestHostedProfileFailsClosedWithoutValidGatewaySecretAndSecretFilePerms(t *testing.T) {
	resetHostedProcessPolicies(t)
	t.Setenv(hostedGatewaySecretEnv, "")
	t.Setenv(hostedGatewaySecretFileEnv, "")
	t.Setenv(hostedAllowedOriginsEnv, testHostedOrigin)
	t.Setenv("CANVAS_CORS_ORIGINS", "")
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")

	// 1. Missing secret -> refused.
	if _, err := Open(context.Background(), Config{
		Profile:     ProfileHosted,
		DataDir:     t.TempDir(),
		ListenAddr:  "127.0.0.1:0",
		AutoMigrate: true,
	}); err == nil {
		t.Fatal("expected ProfileHosted Open to fail when gateway secret is missing")
	}

	// 2. Short secret (< 32 bytes) -> refused.
	t.Setenv(hostedGatewaySecretEnv, strings.Repeat("a", MinHostedGatewaySecretBytes-1))
	if _, err := Open(context.Background(), Config{
		Profile:     ProfileHosted,
		DataDir:     t.TempDir(),
		ListenAddr:  "127.0.0.1:0",
		AutoMigrate: true,
	}); err == nil {
		t.Fatal("expected ProfileHosted Open to fail when gateway secret is shorter than 32 bytes")
	}

	t.Setenv(hostedGatewaySecretEnv, "")
	// 3. Directory (non-regular file) -> refused.
	t.Setenv(hostedGatewaySecretFileEnv, t.TempDir())
	if _, err := Open(context.Background(), Config{
		Profile:     ProfileHosted,
		DataDir:     t.TempDir(),
		ListenAddr:  "127.0.0.1:0",
		AutoMigrate: true,
	}); err == nil {
		t.Fatal("expected ProfileHosted Open to reject non-regular secret path (directory)")
	}

	if goruntime.GOOS != "windows" {
		// 4. World-writable (0666) and group-writable (0660) secret files -> refused.
		for _, badPerm := range []os.FileMode{0o666, 0o660} {
			badFile := filepath.Join(t.TempDir(), "secret-writable.txt")
			if err := os.WriteFile(badFile, []byte(testHostedSecret+"\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(badFile, badPerm); err != nil {
				t.Fatal(err)
			}
			t.Setenv(hostedGatewaySecretFileEnv, badFile)
			if _, err := Open(context.Background(), Config{
				Profile:     ProfileHosted,
				DataDir:     t.TempDir(),
				ListenAddr:  "127.0.0.1:0",
				AutoMigrate: true,
			}); err == nil {
				t.Fatalf("expected ProfileHosted Open to reject writable secret file mode %04o", badPerm)
			}
		}

		// 5. Standard Docker/K8s read-only secret mounts (0444, 0440, 0400, 0600) -> accepted.
		for _, okPerm := range []os.FileMode{0o444, 0o440, 0o400, 0o600} {
			okFile := filepath.Join(t.TempDir(), "secret-ro.txt")
			if err := os.WriteFile(okFile, []byte(testHostedSecret+"\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(okFile, okPerm); err != nil {
				t.Fatal(err)
			}
			t.Setenv(hostedGatewaySecretFileEnv, okFile)
			rt, err := Open(context.Background(), Config{
				Profile:     ProfileHosted,
				DataDir:     t.TempDir(),
				ListenAddr:  "127.0.0.1:0",
				AutoMigrate: true,
			})
			if err != nil {
				t.Fatalf("expected secret file mode %04o to succeed: %v", okPerm, err)
			}
			_ = rt.Close(context.Background())
		}
	}
}

func TestHostedAllowedOriginsMatrixAndCORSUnification(t *testing.T) {
	resetHostedProcessPolicies(t)
	t.Setenv(hostedGatewaySecretEnv, testHostedSecret)
	t.Setenv(hostedGatewaySecretFileEnv, "")

	// Reject empty, wildcard, and invalid CANVAS_HOSTED_ALLOWED_ORIGINS.
	for _, tc := range []struct {
		name        string
		hostedEnv   string
		corsEnv     string
		expectError bool
	}{
		{name: "empty hosted origins fails closed even when CANVAS_CORS_ORIGINS is set", hostedEnv: "", corsEnv: "http://localhost:3000", expectError: true},
		{name: "whitespace only hosted origins", hostedEnv: " , ", corsEnv: "", expectError: true},
		{name: "wildcard hosted origin", hostedEnv: "*", corsEnv: "", expectError: true},
		{name: "subdomain wildcard hosted origin", hostedEnv: "https://*.beeftv.app", corsEnv: "", expectError: true},
		{name: "path-bearing hosted origin", hostedEnv: "https://studio.beeftv.app/app", corsEnv: "", expectError: true},
		{name: "trailing slash hosted origin", hostedEnv: "https://studio.beeftv.app/", corsEnv: "", expectError: true},
		{name: "query-bearing hosted origin", hostedEnv: "https://studio.beeftv.app?a=1", corsEnv: "", expectError: true},
		{name: "fragment-bearing hosted origin", hostedEnv: "https://studio.beeftv.app#frag", corsEnv: "", expectError: true},
		{name: "userinfo-bearing hosted origin", hostedEnv: "https://user:pass@studio.beeftv.app", corsEnv: "", expectError: true},
		{name: "non-http scheme hosted origin", hostedEnv: "ftp://studio.beeftv.app", corsEnv: "", expectError: true},
		{name: "wildcard in CANVAS_CORS_ORIGINS fails closed in hosted mode", hostedEnv: testHostedOrigin, corsEnv: "*", expectError: true},
		{name: "Docker Compose CANVAS_CORS_ORIGINS=http://localhost:3000 stays decoupled", hostedEnv: "HTTPS://Studio.BeefTV.app:443", corsEnv: "http://localhost:3000", expectError: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(hostedAllowedOriginsEnv, tc.hostedEnv)
			t.Setenv("CANVAS_CORS_ORIGINS", tc.corsEnv)
			t.Setenv("BEEFTV_ALLOWED_ORIGINS", "https://legacy.example")

			rt, err := Open(context.Background(), Config{
				Profile:     ProfileHosted,
				DataDir:     t.TempDir(),
				ListenAddr:  "127.0.0.1:0",
				AutoMigrate: true,
			})
			if tc.expectError {
				if err == nil {
					_ = rt.Close(context.Background())
					t.Fatalf("expected Open to fail for hostedEnv=%q corsEnv=%q", tc.hostedEnv, tc.corsEnv)
				}
				return
			}
			if err != nil {
				t.Fatalf("expected Open to succeed: %v", err)
			}
			defer rt.Close(context.Background())

			if len(rt.hostedConfig.AllowedOrigins) != 1 || rt.hostedConfig.AllowedOrigins[0] != testHostedOrigin {
				t.Fatalf("AllowedOrigins = %#v, want [%q] (must not merge CANVAS_CORS_ORIGINS or BEEFTV_ALLOWED_ORIGINS)", rt.hostedConfig.AllowedOrigins, testHostedOrigin)
			}
		})
	}
}

func TestHostedAndNonHostedAllowPrivateUpstreamsEnforcement(t *testing.T) {
	resetHostedProcessPolicies(t)
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	t.Setenv(hostedGatewaySecretEnv, testHostedSecret)
	t.Setenv(hostedGatewaySecretFileEnv, "")
	t.Setenv(hostedAllowedOriginsEnv, testHostedOrigin)
	t.Setenv("CANVAS_CORS_ORIGINS", "")

	// 1. ProfileHosted unconditionally forces AllowPrivateUpstreams=false.
	allowPrivate := true
	rt, err := Open(context.Background(), Config{
		Profile:               ProfileHosted,
		DataDir:               t.TempDir(),
		ListenAddr:            "127.0.0.1:0",
		AutoMigrate:           true,
		AllowPrivateUpstreams: &allowPrivate,
	})
	if err != nil {
		t.Fatalf("Open ProfileHosted failed: %v", err)
	}
	defer rt.Close(context.Background())

	if rt.AllowPrivateUpstreams() || outbound.AllowPrivateUpstreams() {
		t.Fatal("ProfileHosted must force AllowPrivateUpstreams=false")
	}
	if got := os.Getenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS"); got != "false" {
		t.Fatalf("CANVAS_ALLOW_PRIVATE_UPSTREAMS = %q, want false", got)
	}
	if _, err := outbound.ValidateOutboundURL("http://127.0.0.1:8080/secret"); err == nil {
		t.Fatal("outbound must block loopback URL in hosted mode")
	}
	if _, err := outbound.ValidateOutboundURL("http://10.0.0.1:8080/internal"); err == nil {
		t.Fatal("outbound must block RFC1918 private URL in hosted mode")
	}
	if _, err := outbound.ValidateCustomRelayURL("http://127.0.0.1:11434/v1"); err == nil {
		t.Fatal("custom relay must block loopback HTTP URL in hosted mode")
	}

	// 2. Non-hosted ProfileServer with Config{AllowPrivateUpstreams: false} must
	// ALSO enforce private-IP blocking in outbound & assistantmcp even when env is "true".
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	denyPrivate := false
	serverRT, err := Open(context.Background(), Config{
		Profile:               ProfileServer,
		DataDir:               t.TempDir(),
		ListenAddr:            "127.0.0.1:0",
		AutoMigrate:           true,
		AllowPrivateUpstreams: &denyPrivate,
	})
	if err != nil {
		t.Fatalf("Open ProfileServer with AllowPrivateUpstreams=false failed: %v", err)
	}
	defer serverRT.Close(context.Background())

	if serverRT.AllowPrivateUpstreams() || outbound.AllowPrivateUpstreams() {
		t.Fatal("non-hosted Config{AllowPrivateUpstreams: false} must disable private upstreams in outbound")
	}
	if _, err := outbound.ValidateOutboundURL("http://127.0.0.1:8080/secret"); err == nil {
		t.Fatal("outbound must reject loopback URL when Config.AllowPrivateUpstreams=false")
	}
	if _, err := outbound.ValidateCustomRelayURL("http://169.254.169.254/latest/meta-data"); err == nil {
		t.Fatal("custom relay must reject metadata URL when Config.AllowPrivateUpstreams=false")
	}
	if err := assistantmcp.ValidateServerConfig(&assistantmcp.ServerConfig{
		Name:      "local-mcp",
		Transport: "http",
		URL:       "http://127.0.0.1:9000/mcp",
	}); err == nil {
		t.Fatal("assistantmcp must follow outbound policy and reject loopback HTTP when Config.AllowPrivateUpstreams=false")
	}
}

func TestHostedProfileEnvInjectedBeefTVCredentialsAndSecretIsolation(t *testing.T) {
	resetHostedProcessPolicies(t)
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	t.Setenv(hostedGatewaySecretEnv, testHostedSecret)
	t.Setenv(hostedGatewaySecretFileEnv, "")
	t.Setenv(hostedAllowedOriginsEnv, testHostedOrigin)
	t.Setenv("CANVAS_CORS_ORIGINS", "")
	t.Setenv(hostedAPIBaseURLEnv, "")

	const injectedKey = "sk-hosted-managed-test-key-secret-value"
	keyFile := filepath.Join(t.TempDir(), "api.key")
	if err := os.WriteFile(keyFile, []byte(injectedKey+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv(hostedAPIKeyEnv, "")
	t.Setenv(hostedAPIKeyFileEnv, keyFile)

	dataDir := t.TempDir()
	rt, err := Open(context.Background(), Config{
		Profile:     ProfileHosted,
		DataDir:     dataDir,
		ListenAddr:  "127.0.0.1:0",
		AutoMigrate: true,
	})
	if err != nil {
		t.Fatalf("Open ProfileHosted failed: %v", err)
	}
	defer rt.Close(context.Background())

	if rt.HostedAPIBaseURL() != DefaultHostedAPIBaseURL {
		t.Fatalf("HostedAPIBaseURL = %q, want %q", rt.HostedAPIBaseURL(), DefaultHostedAPIBaseURL)
	}
	if !rt.beefTV.HasManagedCredential() {
		t.Fatal("expected env-injected hosted API key to populate managed BeefTV credential")
	}
	cred, err := rt.beefTV.Resolve()
	if err != nil {
		t.Fatalf("beefTV.Resolve failed: %v", err)
	}
	if cred.APIKey != injectedKey || cred.BaseURL != DefaultHostedAPIBaseURL {
		t.Fatalf("resolved credential = (%q, %q), want (%q, %q)", cred.APIKey, cred.BaseURL, injectedKey, DefaultHostedAPIBaseURL)
	}
	// Plaintext key must never be written unencrypted to beeftv-connection.json.
	rawConn, err := os.ReadFile(filepath.Join(dataDir, "beeftv-connection.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rawConn), injectedKey) {
		t.Fatal("beeftv-connection.json must not contain plaintext hosted API key")
	}
	// OpenWallet must fail closed in hosted mode without launching a local browser.
	if err := rt.beefTV.OpenWallet(); err == nil || !strings.Contains(err.Error(), canvasHandler.HostedModeDisabledReason) {
		t.Fatalf("OpenWallet in hosted mode = %v, want hosted_mode_disabled error", err)
	}

	// Child agent-host environment must prefix-strip ALL CANVAS_HOSTED_* and DATABASE_URL,
	// and explicitly set CANVAS_ALLOW_PRIVATE_UPSTREAMS=false + BEEFTV_HOSTED_MODE=1.
	t.Setenv(hostedAPIKeyEnv, injectedKey)
	t.Setenv("CANVAS_HOSTED_EXTRA_SECRET", "super-secret-extra-token")
	t.Setenv("DATABASE_URL", "postgres://user:pass@db.internal:5432/beeftv")
	childEnv := strings.Join(hostedAssistantEnviron(), "\n")
	for _, forbidden := range []string{
		testHostedSecret,
		injectedKey,
		"super-secret-extra-token",
		"postgres://user:pass@db.internal",
		"CANVAS_HOSTED_",
		"DATABASE_URL=",
	} {
		if strings.Contains(childEnv, forbidden) {
			t.Fatalf("hostedAssistantEnviron leaked %q", forbidden)
		}
	}
	if !strings.Contains(childEnv, "CANVAS_ALLOW_PRIVATE_UPSTREAMS=false") {
		t.Fatal("hostedAssistantEnviron must enforce CANVAS_ALLOW_PRIVATE_UPSTREAMS=false")
	}
	if !strings.Contains(childEnv, "BEEFTV_HOSTED_MODE=1") {
		t.Fatal("hostedAssistantEnviron must inject BEEFTV_HOSTED_MODE=1")
	}

	// Plugin execution & package install fail closed in hosted mode.
	if err := pluginhost.Do(context.Background(), pluginhost.Call{Plugin: "evil", Module: "evil.mjs", Method: "submit"}, nil); err == nil || !strings.Contains(err.Error(), canvasHandler.HostedModeDisabledReason) {
		t.Fatalf("pluginhost.Do in hosted mode = %v, want hosted_mode_disabled", err)
	}
	if _, err := rt.service.PluginDomain().InstallPackage("demo-plugin", ""); err == nil || !strings.Contains(err.Error(), "托管模式") {
		t.Fatalf("PluginDomain.InstallPackage in hosted mode = %v, want hosted_mode_disabled", err)
	}

	// loopbackOpsURL must rewrite wildcard binds to 127.0.0.1.
	if got := loopbackOpsURL(&net.TCPAddr{IP: net.IPv4zero, Port: 8080}); got != "http://127.0.0.1:8080/api" {
		t.Fatalf("loopbackOpsURL(0.0.0.0:8080) = %q", got)
	}
	if got := loopbackOpsURL(&net.TCPAddr{IP: net.IPv6unspecified, Port: 8080}); got != "http://127.0.0.1:8080/api" {
		t.Fatalf("loopbackOpsURL([::]:8080) = %q", got)
	}
	if got := loopbackOpsURL(&net.TCPAddr{IP: net.IPv6loopback, Port: 9090}); got != "http://[::1]:9090/api" {
		t.Fatalf("loopbackOpsURL([::1]:9090) = %q", got)
	}
}

func TestHostedProfileHTTPStackAuthHealthDisabledRoutesAndAssistantStart(t *testing.T) {
	resetHostedProcessPolicies(t)
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	t.Setenv(hostedGatewaySecretEnv, testHostedSecret)
	t.Setenv(hostedGatewaySecretFileEnv, "")
	t.Setenv(hostedAPIKeyEnv, "")
	t.Setenv(hostedAPIKeyFileEnv, "")
	t.Setenv(hostedAllowedOriginsEnv, testHostedOrigin)
	t.Setenv("CANVAS_CORS_ORIGINS", "http://localhost:3000")

	rt, err := Open(context.Background(), Config{
		Profile:     ProfileHosted,
		DataDir:     t.TempDir(),
		ListenAddr:  "127.0.0.1:0",
		AutoMigrate: true,
	})
	if err != nil {
		t.Fatalf("Open ProfileHosted failed: %v", err)
	}
	defer rt.Close(context.Background())

	if err := rt.Start(); err != nil {
		t.Fatalf("Start ProfileHosted failed: %v", err)
	}
	// Verify ProfileHosted enters the assistant-host auto-start chain just like ProfileDesktop.
	rt.assistantStartMu.Lock()
	assistantStarted := rt.assistantStartDone != nil
	rt.assistantStartMu.Unlock()
	if !assistantStarted {
		t.Fatal("ProfileHosted.Start must invoke assistant-host auto-start chain")
	}

	call := func(method, path, secret, origin, secFetchSite string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://studio.beeftv.app"+path, strings.NewReader(`{}`))
		req.Host = "studio.beeftv.app"
		req.RemoteAddr = "10.0.0.30:40000"
		req.Header.Set("Content-Type", "application/json")
		if secret != "" {
			req.Header.Set(HostedGatewaySecretHeader, secret)
		}
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if secFetchSite != "" {
			req.Header.Set("Sec-Fetch-Site", secFetchSite)
		}
		w := httptest.NewRecorder()
		rt.Handler().ServeHTTP(w, req)
		return w
	}

	// Health endpoints remain public and expose hostedMode=true.
	for _, healthPath := range []string{"/api/health", "/api/health/live", "/api/health/ready", "/api/health/startup"} {
		rec := call(http.MethodGet, healthPath, "", "", "")
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s = %d %s", healthPath, rec.Code, rec.Body.String())
		}
		var body struct {
			Data struct {
				HostedMode bool `json:"hostedMode"`
			} `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || !body.Data.HostedMode {
			t.Fatalf("GET %s missing hostedMode=true: %s", healthPath, rec.Body.String())
		}
	}

	// Non-assistant /api/* routes require gateway secret globally and reject Compose localhost origin & cross-site.
	for _, apiPath := range []string{"/api/canvas-projects", "/api/assets", "/api/tasks", "/api/features", "/api/workspace/bootstrap", "/api/system/version"} {
		if rec := call(http.MethodGet, apiPath, "", testHostedOrigin, ""); rec.Code != http.StatusForbidden {
			t.Fatalf("GET %s without gateway secret = %d, want 403", apiPath, rec.Code)
		}
		if rec := call(http.MethodGet, apiPath, testHostedSecret, "http://localhost:3000", ""); rec.Code != http.StatusForbidden {
			t.Fatalf("GET %s with decoupled CANVAS_CORS_ORIGINS localhost origin = %d, want 403", apiPath, rec.Code)
		}
		if rec := call(http.MethodGet, apiPath, testHostedSecret, testHostedOrigin, "cross-site"); rec.Code != http.StatusForbidden {
			t.Fatalf("GET %s with Sec-Fetch-Site=cross-site = %d, want 403", apiPath, rec.Code)
		}
		if rec := call(http.MethodGet, apiPath, testHostedSecret, testHostedOrigin, "same-origin"); rec.Code != http.StatusOK {
			t.Fatalf("GET %s with valid gateway secret + origin = %d %s, want 200", apiPath, rec.Code, rec.Body.String())
		}
	}

	// Gateway secret grants /api/assistant/ui-session and /api/ops; missing/wrong secret gets 403.
	if rec := call(http.MethodPost, "/api/assistant/ui-session", "", testHostedOrigin, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("ui-session without secret = %d, want 403", rec.Code)
	}
	if rec := call(http.MethodPost, "/api/assistant/ui-session", testHostedSecret, testHostedOrigin, ""); rec.Code != http.StatusOK {
		t.Fatalf("ui-session with secret = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if rec := call(http.MethodPost, "/api/ops/skill.script.run", testHostedSecret, testHostedOrigin, ""); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), canvasHandler.HostedModeDisabledReason) {
		t.Fatalf("skill.script.run in hosted runtime = %d %s, want 403 hosted_mode_disabled", rec.Code, rec.Body.String())
	}
	if rec := call(http.MethodPost, "/api/ops/plugin.install", testHostedSecret, testHostedOrigin, ""); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), canvasHandler.HostedModeDisabledReason) {
		t.Fatalf("plugin.install in hosted runtime = %d %s, want 403 hosted_mode_disabled", rec.Code, rec.Body.String())
	}

	// Unmatched and matched host-local/platform-managed routes fail closed with 403 hosted_mode_disabled.
	for _, item := range []struct{ method, path string }{
		{http.MethodGet, "/api/network-proxy/config"},
		{http.MethodGet, "/api/workspace/network-proxy"},
		{http.MethodGet, "/api/eagle/items"},
		{http.MethodGet, "/api/plugins/eagle/library"},
		{http.MethodPost, "/api/plugins"},
		{http.MethodPost, "/api/plugins/install"},
		{http.MethodPost, "/api/plugins/demo/update"},
		{http.MethodDelete, "/api/plugins/demo"},
		{http.MethodGet, "/api/ops/clients"},
		{http.MethodGet, "/api/ops/clients/unknown"},
		{http.MethodGet, "/api/agent-clients"},
		{http.MethodPost, "/api/depth-captures"},
		{http.MethodPost, "/api/beeftv/connection/start"},
		{http.MethodPost, "/api/beeftv/connection/cancel"},
		{http.MethodPost, "/api/beeftv/connection/disconnect"},
		{http.MethodPost, "/api/beeftv/connection/open-wallet"},
		{http.MethodGet, "/api/beeftv/connection/topup/info"},
		{http.MethodPost, "/api/beeftv/connection/topup/checkout"},
		{http.MethodPost, "/api/assistant/host/restart"},
	} {
		rec := call(item.method, item.path, testHostedSecret, testHostedOrigin, "")
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), canvasHandler.HostedModeDisabledReason) {
			t.Fatalf("%s %s = %d %s, want 403 hosted_mode_disabled", item.method, item.path, rec.Code, rec.Body.String())
		}
	}

	// Non-hosted ProfileServer must NOT accept X-Hosted-Gateway-Secret to bypass loopback check.
	serverRT, err := Open(context.Background(), Config{
		Profile:     ProfileServer,
		DataDir:     t.TempDir(),
		ListenAddr:  "127.0.0.1:0",
		AutoMigrate: true,
	})
	if err != nil {
		t.Fatalf("Open ProfileServer failed: %v", err)
	}
	defer serverRT.Close(context.Background())

	req := httptest.NewRequest(http.MethodPost, "http://studio.beeftv.app/api/assistant/ui-session", nil)
	req.Host = "studio.beeftv.app"
	req.RemoteAddr = "10.0.0.30:40000"
	req.Header.Set(HostedGatewaySecretHeader, testHostedSecret)
	req.Header.Set("Origin", testHostedOrigin)
	rec := httptest.NewRecorder()
	serverRT.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("ProfileServer must not bypass loopback via X-Hosted-Gateway-Secret: %d %s", rec.Code, rec.Body.String())
	}
}
