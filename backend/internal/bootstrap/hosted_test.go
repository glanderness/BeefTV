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

	canvasHandler "infinite-canvas/backend/internal/handler"
	"infinite-canvas/backend/internal/outbound"
)

const testHostedSecret = "hosted-secret-for-bootstrap-tests-0123456789"

func TestHostedProfileFailsClosedWithoutValidGatewaySecret(t *testing.T) {
	t.Setenv(hostedGatewaySecretEnv, "")
	t.Setenv(hostedGatewaySecretFileEnv, "")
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

	// 3. Secret file with loose permissions (0644) -> refused on Unix.
	t.Setenv(hostedGatewaySecretEnv, "")
	if goruntime.GOOS != "windows" {
		looseFile := filepath.Join(t.TempDir(), "secret.txt")
		if err := os.WriteFile(looseFile, []byte(testHostedSecret+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		t.Setenv(hostedGatewaySecretFileEnv, looseFile)
		if _, err := Open(context.Background(), Config{
			Profile:     ProfileHosted,
			DataDir:     t.TempDir(),
			ListenAddr:  "127.0.0.1:0",
			AutoMigrate: true,
		}); err == nil {
			t.Fatal("expected ProfileHosted Open to reject group/world-readable gateway secret file")
		}
	}

	// 4. Secret file with strict permissions (0400) and >= 32 bytes -> succeeds.
	strictFile := filepath.Join(t.TempDir(), "secret-strict.txt")
	if err := os.WriteFile(strictFile, []byte(testHostedSecret+"\n"), 0o400); err != nil {
		t.Fatal(err)
	}
	t.Setenv(hostedGatewaySecretFileEnv, strictFile)
	rt, err := Open(context.Background(), Config{
		Profile:     ProfileHosted,
		DataDir:     t.TempDir(),
		ListenAddr:  "127.0.0.1:0",
		AutoMigrate: true,
	})
	if err != nil {
		t.Fatalf("expected ProfileHosted Open with strict secret file to succeed: %v", err)
	}
	defer rt.Close(context.Background())
	if !rt.HostedMode() || rt.Profile() != ProfileHosted {
		t.Fatalf("runtime profile = %q hosted=%v, want hosted/true", rt.Profile(), rt.HostedMode())
	}
}

func TestHostedProfileLocksPrivateUpstreamsOff(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	t.Setenv(hostedGatewaySecretEnv, testHostedSecret)
	t.Setenv(hostedGatewaySecretFileEnv, "")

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

	if rt.AllowPrivateUpstreams() {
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
}

func TestHostedProfileEnvInjectedBeefTVCredentialsAndSecretIsolation(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	t.Setenv(hostedGatewaySecretEnv, testHostedSecret)
	t.Setenv(hostedGatewaySecretFileEnv, "")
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
	rawConn, err := os.ReadFile(filepath.Join(dataDir, beeftvConnectionStoreFile))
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

	// Child agent-host environment must never inherit gateway secret or raw hosted API key.
	t.Setenv(hostedAPIKeyEnv, injectedKey)
	childEnv := strings.Join(hostedAssistantEnviron(), "\n")
	for _, forbidden := range []string{testHostedSecret, injectedKey, hostedGatewaySecretEnv + "=", hostedAPIKeyEnv + "="} {
		if strings.Contains(childEnv, forbidden) {
			t.Fatalf("hostedAssistantEnviron leaked %q", forbidden)
		}
	}
	if !strings.Contains(childEnv, "CANVAS_ALLOW_PRIVATE_UPSTREAMS=false") {
		t.Fatal("hostedAssistantEnviron must enforce CANVAS_ALLOW_PRIVATE_UPSTREAMS=false")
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
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	t.Setenv(hostedGatewaySecretEnv, testHostedSecret)
	t.Setenv(hostedGatewaySecretFileEnv, "")
	t.Setenv(hostedAPIKeyEnv, "")
	t.Setenv(hostedAPIKeyFileEnv, "")
	t.Setenv("CANVAS_CORS_ORIGINS", "https://studio.beeftv.app")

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

	call := func(method, path, secret, origin string) *httptest.ResponseRecorder {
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
		w := httptest.NewRecorder()
		rt.Handler().ServeHTTP(w, req)
		return w
	}

	// Health endpoints expose hostedMode=true.
	for _, healthPath := range []string{"/api/health", "/api/health/live"} {
		rec := call(http.MethodGet, healthPath, "", "")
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

	// Gateway secret grants /api/assistant/ui-session and /api/ops; missing/wrong secret gets 403.
	if rec := call(http.MethodPost, "/api/assistant/ui-session", "", "https://studio.beeftv.app"); rec.Code != http.StatusForbidden {
		t.Fatalf("ui-session without secret = %d, want 403", rec.Code)
	}
	if rec := call(http.MethodPost, "/api/assistant/ui-session", testHostedSecret, "https://studio.beeftv.app"); rec.Code != http.StatusOK {
		t.Fatalf("ui-session with secret = %d %s, want 200", rec.Code, rec.Body.String())
	}
	if rec := call(http.MethodPost, "/api/ops/skill.script.run", testHostedSecret, "https://studio.beeftv.app"); rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), canvasHandler.HostedModeDisabledReason) {
		t.Fatalf("skill.script.run in hosted runtime = %d %s, want 403 hosted_mode_disabled", rec.Code, rec.Body.String())
	}

	// Unmatched and matched host-local routes all fail closed with 403 hosted_mode_disabled.
	for _, item := range []struct{ method, path string }{
		{http.MethodGet, "/api/network-proxy/config"},
		{http.MethodGet, "/api/workspace/network-proxy"},
		{http.MethodGet, "/api/eagle/items"},
		{http.MethodGet, "/api/plugins/eagle/library"},
		{http.MethodGet, "/api/ops/clients"},
		{http.MethodGet, "/api/ops/clients/unknown"},
		{http.MethodGet, "/api/agent-clients"},
		{http.MethodPost, "/api/depth-captures"},
		{http.MethodPost, "/api/beeftv/connection/open-wallet"},
	} {
		rec := call(item.method, item.path, testHostedSecret, "https://studio.beeftv.app")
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
	req.Header.Set("Origin", "https://studio.beeftv.app")
	rec := httptest.NewRecorder()
	serverRT.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("ProfileServer must not bypass loopback via X-Hosted-Gateway-Secret: %d %s", rec.Code, rec.Body.String())
	}
}
