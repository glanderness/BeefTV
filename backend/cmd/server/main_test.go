package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/bootstrap"

	"github.com/gin-gonic/gin"
)

func TestAllowedOriginWildcard(t *testing.T) {
	t.Setenv("CANVAS_CORS_ORIGINS", "*")
	context, _ := gin.CreateTestContext(httptest.NewRecorder())
	context.Request = httptest.NewRequest("GET", "http://backend/api/health", nil)
	if !allowedOrigin(context, "https://example.com") {
		t.Fatal("wildcard CORS should allow a valid HTTPS origin")
	}
	if allowedOrigin(context, "ftp://example.com") {
		t.Fatal("wildcard CORS should reject non-HTTP origins")
	}
}

func TestEnvironmentParsers(t *testing.T) {
	t.Setenv("CANVAS_AUTO_MIGRATE", "false")
	value, err := envBool("CANVAS_AUTO_MIGRATE", true)
	if err != nil || value {
		t.Fatalf("envBool = %v, %v", value, err)
	}
	t.Setenv("CANVAS_SHUTDOWN_TIMEOUT", "45s")
	duration, err := envDuration("CANVAS_SHUTDOWN_TIMEOUT", time.Minute)
	if err != nil || duration != 45*time.Second {
		t.Fatalf("envDuration = %v, %v", duration, err)
	}
}

func TestAllowedOriginUsesForwardedHost(t *testing.T) {
	t.Setenv("CANVAS_CORS_ORIGINS", "")
	context, _ := gin.CreateTestContext(httptest.NewRecorder())
	context.Request = httptest.NewRequest("GET", "http://backend/api/health", nil)
	context.Request.Header.Set("X-Forwarded-Host", " canvas.example.com, proxy.internal")
	if !allowedOrigin(context, "https://canvas.example.com") {
		t.Fatal("forwarded public host should be treated as same-origin")
	}
}

func TestParseCORSPolicyNormalizesConfiguredOrigins(t *testing.T) {
	policy, err := parseCORSPolicy(" https://Canvas.example.com/ , http://localhost:3000 ")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := policy.origins["https://canvas.example.com"]; !ok {
		t.Fatal("configured origin was not normalized")
	}
	if _, ok := policy.origins["http://localhost:3000"]; !ok {
		t.Fatal("configured port was not preserved")
	}
}

func TestParseCORSPolicyRejectsNonOriginValue(t *testing.T) {
	if _, err := parseCORSPolicy("https://example.com/app"); err == nil {
		t.Fatal("path-bearing CORS value should be rejected")
	}
	if _, err := parseCORSPolicy("ftp://example.com"); err == nil {
		t.Fatal("non-HTTP CORS value should be rejected")
	}
}

func TestAllowedOriginConfiguredListDoesNotFallbackToArbitraryLocalhost(t *testing.T) {
	t.Setenv("CANVAS_CORS_ORIGINS", "https://app.example.com")
	context, _ := gin.CreateTestContext(httptest.NewRecorder())
	context.Request = httptest.NewRequest("GET", "http://backend/api/health", nil)
	if allowedOrigin(context, "http://localhost:3000") {
		t.Fatal("configured CORS list should disable the implicit localhost fallback")
	}
}

func TestCORSPreflightTraceHeadersRespectConfiguredOrigins(t *testing.T) {
	t.Setenv("CANVAS_CORS_ORIGINS", "https://app.example.com")
	for _, tc := range []struct {
		name   string
		origin string
		status int
	}{
		{name: "configured origin", origin: "https://app.example.com", status: http.StatusNoContent},
		{name: "unconfigured remote origin", origin: "https://blocked.example.com", status: http.StatusForbidden},
		{name: "unconfigured localhost origin", origin: "http://localhost:3000", status: http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			middleware, err := cors(bootstrap.ProfileServer)
			if err != nil {
				t.Fatal(err)
			}
			called := false
			router := gin.New()
			router.Use(middleware)
			router.Any("/api/projects", func(c *gin.Context) {
				called = true
				c.Status(http.StatusOK)
			})
			request := httptest.NewRequest(http.MethodOptions, "http://backend/api/projects", nil)
			request.Header.Set("Origin", tc.origin)
			request.Header.Set("Access-Control-Request-Method", http.MethodPost)
			request.Header.Set("Access-Control-Request-Headers", "traceparent, x-canvas-trace-id")
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			if response.Code != tc.status {
				t.Fatalf("preflight status = %d, want %d", response.Code, tc.status)
			}
			if called {
				t.Fatal("preflight executed the business handler")
			}
			if tc.status == http.StatusForbidden {
				if response.Header().Get("Access-Control-Allow-Origin") != "" {
					t.Fatal("forbidden origin received CORS authorization")
				}
				return
			}
			if got := response.Header().Get("Access-Control-Allow-Origin"); got != tc.origin {
				t.Fatalf("allowed origin = %q, want %q", got, tc.origin)
			}
			for _, requested := range []string{"traceparent", "x-canvas-trace-id", "x-canvas-stream-client"} {
				found := false
				for _, allowed := range strings.Split(response.Header().Get("Access-Control-Allow-Headers"), ",") {
					if strings.EqualFold(strings.TrimSpace(allowed), requested) {
						found = true
						break
					}
				}
				if !found {
					t.Fatalf("preflight does not allow requested header %q", requested)
				}
			}
		})
	}
}

func TestServerListenAddrDefaultsToLoopback(t *testing.T) {
	t.Setenv("CANVAS_BACKEND_ADDR", "")
	if got := env("CANVAS_BACKEND_ADDR", bootstrap.DefaultServerListenAddr); got != "127.0.0.1:8080" {
		t.Fatalf("empty CANVAS_BACKEND_ADDR = %q", got)
	}
	t.Setenv("CANVAS_BACKEND_ADDR", ":8080")
	if got := env("CANVAS_BACKEND_ADDR", bootstrap.DefaultServerListenAddr); got != ":8080" {
		t.Fatalf("explicit CANVAS_BACKEND_ADDR = %q", got)
	}
	if listenAddrBeyondLoopback("127.0.0.1:8080") || listenAddrBeyondLoopback("[::1]:8080") {
		t.Fatal("loopback listen should not be reported as exposed")
	}
	for _, addr := range []string{":8080", "0.0.0.0:8080", "192.168.1.8:8080", "localhost:8080"} {
		if !listenAddrBeyondLoopback(addr) {
			t.Fatalf("%s should be reported as beyond loopback", addr)
		}
	}
}

func TestResolveServerProfileAndHostedCORSHeaders(t *testing.T) {
	t.Setenv("CANVAS_HOSTED_MODE", "")
	t.Setenv("CANVAS_PROFILE", "")
	if profile, err := resolveServerProfile(); err != nil || profile != bootstrap.ProfileServer {
		t.Fatalf("default profile = (%q, %v), want server", profile, err)
	}

	t.Setenv("CANVAS_HOSTED_MODE", "true")
	if profile, err := resolveServerProfile(); err != nil || profile != bootstrap.ProfileHosted {
		t.Fatalf("CANVAS_HOSTED_MODE=true profile = (%q, %v), want hosted", profile, err)
	}
	cfg, err := buildServerBootstrapConfig(nil)
	if err != nil || cfg.Profile != bootstrap.ProfileHosted {
		t.Fatalf("buildServerBootstrapConfig = (%+v, %v), want ProfileHosted", cfg, err)
	}

	t.Setenv("CANVAS_PROFILE", "server")
	if _, err := resolveServerProfile(); err == nil {
		t.Fatal("expected conflict between CANVAS_PROFILE=server and CANVAS_HOSTED_MODE=true")
	}

	t.Setenv("CANVAS_HOSTED_MODE", "false")
	t.Setenv("CANVAS_PROFILE", "hosted")
	if profile, err := resolveServerProfile(); err != nil || profile != bootstrap.ProfileHosted {
		t.Fatalf("CANVAS_PROFILE=hosted profile = (%q, %v), want hosted", profile, err)
	}

	t.Setenv("CANVAS_PROFILE", "unknown")
	if _, err := resolveServerProfile(); err == nil {
		t.Fatal("expected unknown CANVAS_PROFILE to fail closed")
	}

	if strings.Contains(strings.ToLower(corsAllowedHeaders), strings.ToLower(bootstrap.HostedGatewaySecretHeader)) {
		t.Fatal("CORS allowed headers must never expose server-to-server X-Hosted-Gateway-Secret")
	}
	if !strings.Contains(corsAllowedHeaders, "X-Beeftv-Ui-Session") {
		t.Fatal("CORS allowed headers must allow X-Beeftv-Ui-Session for hosted assistant requests")
	}
}

func TestHostedCORSPolicyStrictAndDecoupled(t *testing.T) {
	// 1. Empty CANVAS_HOSTED_ALLOWED_ORIGINS fails closed even if CANVAS_CORS_ORIGINS is set.
	t.Setenv("CANVAS_HOSTED_ALLOWED_ORIGINS", "")
	t.Setenv("CANVAS_CORS_ORIGINS", "http://localhost:3000")
	if _, err := cors(bootstrap.ProfileHosted); err == nil {
		t.Fatal("expected hosted CORS to fail closed when CANVAS_HOSTED_ALLOWED_ORIGINS is empty")
	}

	// 2. Wildcard in CANVAS_HOSTED_ALLOWED_ORIGINS fails closed.
	t.Setenv("CANVAS_HOSTED_ALLOWED_ORIGINS", "*")
	t.Setenv("CANVAS_CORS_ORIGINS", "")
	if _, err := cors(bootstrap.ProfileHosted); err == nil {
		t.Fatal("expected hosted CORS to reject wildcard CANVAS_HOSTED_ALLOWED_ORIGINS")
	}

	// 3. Wildcard in CANVAS_CORS_ORIGINS fails closed when hosted mode is active.
	t.Setenv("CANVAS_HOSTED_ALLOWED_ORIGINS", "https://studio.beeftv.app")
	t.Setenv("CANVAS_CORS_ORIGINS", "*")
	if _, err := cors(bootstrap.ProfileHosted); err == nil {
		t.Fatal("expected hosted CORS to reject wildcard CANVAS_CORS_ORIGINS")
	}

	// 4. Path-bearing origin fails closed.
	t.Setenv("CANVAS_HOSTED_ALLOWED_ORIGINS", "https://studio.beeftv.app/app")
	t.Setenv("CANVAS_CORS_ORIGINS", "")
	if _, err := cors(bootstrap.ProfileHosted); err == nil {
		t.Fatal("expected hosted CORS to reject path-bearing origin")
	}

	// 5. Docker Compose CANVAS_CORS_ORIGINS=http://localhost:3000 stays decoupled from hosted origins,
	//    and Host/X-Forwarded-Host fallback is disabled in hosted mode.
	t.Setenv("CANVAS_HOSTED_ALLOWED_ORIGINS", "https://studio.beeftv.app:443")
	t.Setenv("CANVAS_CORS_ORIGINS", "http://localhost:3000")
	middleware, err := cors(bootstrap.ProfileHosted)
	if err != nil {
		t.Fatalf("cors(ProfileHosted) failed: %v", err)
	}
	router := gin.New()
	router.Use(middleware)
	router.GET("/api/health", func(c *gin.Context) { c.Status(http.StatusOK) })

	for _, tc := range []struct {
		name      string
		origin    string
		fwdHost   string
		wantCode  int
		wantAllow string
	}{
		{name: "configured hosted origin allowed", origin: "https://studio.beeftv.app", wantCode: http.StatusOK, wantAllow: "https://studio.beeftv.app"},
		{name: "decoupled Compose localhost origin rejected", origin: "http://localhost:3000", wantCode: http.StatusForbidden},
		{name: "arbitrary localhost fallback disabled", origin: "http://127.0.0.1:5173", wantCode: http.StatusForbidden},
		{name: "X-Forwarded-Host fallback disabled in hosted mode", origin: "https://other.beeftv.app", fwdHost: "other.beeftv.app", wantCode: http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "http://other.beeftv.app/api/health", nil)
			req.Header.Set("Origin", tc.origin)
			if tc.fwdHost != "" {
				req.Header.Set("X-Forwarded-Host", tc.fwdHost)
			}
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code != tc.wantCode {
				t.Fatalf("status = %d, want %d (body=%s)", w.Code, tc.wantCode, w.Body.String())
			}
			if got := w.Header().Get("Access-Control-Allow-Origin"); got != tc.wantAllow {
				t.Fatalf("Access-Control-Allow-Origin = %q, want %q", got, tc.wantAllow)
			}
		})
	}

	// Verify CORS preflight OPTIONS works for allowlisted origin even without gateway secret,
	// while rejecting disallowed origins before reaching HostedModeGuardMiddleware.
	preflightOK := httptest.NewRequest(http.MethodOptions, "http://studio.beeftv.app/api/canvas-projects", nil)
	preflightOK.Header.Set("Origin", "https://studio.beeftv.app")
	preflightOK.Header.Set("Access-Control-Request-Method", http.MethodPost)
	wOK := httptest.NewRecorder()
	router.ServeHTTP(wOK, preflightOK)
	if wOK.Code != http.StatusNoContent {
		t.Fatalf("hosted CORS preflight for allowlisted origin = %d, want 204", wOK.Code)
	}
	preflightBad := httptest.NewRequest(http.MethodOptions, "http://studio.beeftv.app/api/canvas-projects", nil)
	preflightBad.Header.Set("Origin", "http://localhost:3000")
	preflightBad.Header.Set("Access-Control-Request-Method", http.MethodPost)
	wBad := httptest.NewRecorder()
	router.ServeHTTP(wBad, preflightBad)
	if wBad.Code != http.StatusForbidden {
		t.Fatalf("hosted CORS preflight for decoupled localhost origin = %d, want 403", wBad.Code)
	}
}
