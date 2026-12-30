package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"infinite-canvas/backend/internal/desktopstorage"
	"infinite-canvas/backend/internal/runtimeinfo"
)

type bearerRoundTripper struct {
	token string
	base  http.RoundTripper
}

func (rt *bearerRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	clone := req.Clone(req.Context())
	clone.Header.Set("Authorization", "Bearer "+rt.token)
	base := rt.base
	if base == nil {
		base = http.DefaultTransport
	}
	return base.RoundTrip(clone)
}

func newTestMockWorkspaceServer(t *testing.T) (*httptest.Server, *sync.Mutex, *[]string) {
	t.Helper()
	var mu sync.Mutex
	var seenClients []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		mu.Lock()
		seenClients = append(seenClients, r.Header.Get("X-Beeftv-Client")+"|"+r.Header.Get("Authorization"))
		mu.Unlock()
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/ops":
			_, _ = w.Write([]byte(`{"code":0,"data":{"ops":[
				{"id":"agent.guide","category":"workspace","summary":"读使用说明","readOnly":true,"scope":"workspace_read","params":{"type":"object","properties":{}}},
				{"id":"canvas.get","category":"canvas","summary":"读画布","readOnly":true,"scope":"canvas","params":{"type":"object","properties":{"canvasId":{"type":"string"}},"required":["canvasId"]}},
				{"id":"canvas.search","category":"canvas","summary":"搜索画布","readOnly":true,"scope":"canvas","params":{"type":"object","properties":{"query":{"type":"string"}}}}
			]},"msg":"ok"}`))
		case r.Method == http.MethodGet && r.URL.Path == "/business/tools":
			_, _ = w.Write([]byte(`{"code":0,"data":{"readOnly":false,"tools":[]},"msg":"ok"}`))
		case r.Method == http.MethodPost && r.URL.Path == "/ops/agent.guide":
			_, _ = w.Write([]byte(`{"code":0,"data":{"op":"agent.guide","result":{"name":"beeftv-canvas","version":"1.0.0","text":"guide ok"}},"msg":"ok"}`))
		case r.Method == http.MethodPost && r.URL.Path == "/ops/canvas.get":
			_, _ = w.Write([]byte(`{"code":0,"data":{"op":"canvas.get","result":{"canvasId":"c1","revision":3,"title":"HTTP 测试画布"}},"msg":"ok"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":404,"reason":"not_found","msg":"not found"}`))
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &mu, &seenClients
}

func TestMCPHTTPAuthAndOriginGuards(t *testing.T) {
	const secret = "test-http-bearer-token-0123456789abcdef"
	server := mcp.NewServer(&mcp.Implementation{Name: "beeftv-test", Version: "1.0.0"}, nil)
	handler := newMCPHTTPHandler(server, "/mcp", secret)
	httpSrv := httptest.NewServer(handler)
	defer httpSrv.Close()

	initBody := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}`

	authCases := []struct {
		name   string
		header string
	}{
		{"missing", ""},
		{"basic_scheme", "Basic dXNlcjpwYXNz"},
		{"empty_bearer", "Bearer "},
		{"wrong_token", "Bearer wrong-token-0123456789abcdef"},
		{"trailing_space", "Bearer " + secret + " "},
		{"internal_space", "Bearer " + secret + " extra"},
	}
	for _, tc := range authCases {
		t.Run("reject_"+tc.name, func(t *testing.T) {
			// Invoke handler directly so net/http client does not strip trailing OWS from Authorization.
			req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1/mcp", strings.NewReader(initBody))
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Accept", "application/json, text/event-stream")
			if tc.header != "" {
				req.Header.Set("Authorization", tc.header)
			}
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, req)
			resp := rec.Result()
			defer resp.Body.Close()
			body, _ := io.ReadAll(resp.Body)
			if resp.StatusCode != http.StatusUnauthorized {
				t.Fatalf("status=%d, want 401; body=%s", resp.StatusCode, string(body))
			}
			if got := resp.Header.Get("WWW-Authenticate"); got != `Bearer realm="beeftv-mcp"` {
				t.Fatalf("WWW-Authenticate=%q", got)
			}
			if got := resp.Header.Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control=%q, want no-store", got)
			}
			if strings.Contains(string(body), secret) {
				t.Fatal("401 response leaked secret token")
			}
		})
	}

	t.Run("reject_evil_origin", func(t *testing.T) {
		req, err := http.NewRequest(http.MethodPost, httpSrv.URL+"/mcp", strings.NewReader(initBody))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		req.Header.Set("Authorization", "Bearer "+secret)
		req.Header.Set("Origin", "https://evil.example")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("status=%d, want 403", resp.StatusCode)
		}
	})

	t.Run("reject_cross_site_fetch", func(t *testing.T) {
		req, err := http.NewRequest(http.MethodPost, httpSrv.URL+"/mcp", strings.NewReader(initBody))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		req.Header.Set("Authorization", "Bearer "+secret)
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("status=%d, want 403", resp.StatusCode)
		}
	})

	t.Run("allow_loopback_origin", func(t *testing.T) {
		req, err := http.NewRequest(http.MethodPost, httpSrv.URL+"/mcp", strings.NewReader(initBody))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		req.Header.Set("Authorization", "Bearer "+secret)
		req.Header.Set("Origin", "http://127.0.0.1:3000")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			body, _ := io.ReadAll(resp.Body)
			t.Fatalf("status=%d, want 200; body=%s", resp.StatusCode, string(body))
		}
	})

	t.Run("allow_reverse_proxy_host_without_origin", func(t *testing.T) {
		req, err := http.NewRequest(http.MethodPost, httpSrv.URL+"/mcp", strings.NewReader(initBody))
		if err != nil {
			t.Fatal(err)
		}
		req.Host = "my-mac.tailnet.ts.net"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		req.Header.Set("Authorization", "Bearer "+secret)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			body, _ := io.ReadAll(resp.Body)
			t.Fatalf("reverse proxy Host should succeed with valid Bearer token, got %d; body=%s", resp.StatusCode, string(body))
		}
	})
}

func TestMCPHTTPHealthAndNotFound(t *testing.T) {
	const secret = "test-http-bearer-token-0123456789abcdef"
	server := mcp.NewServer(&mcp.Implementation{Name: "beeftv-test", Version: "1.0.0"}, nil)
	httpSrv := httptest.NewServer(newMCPHTTPHandler(server, "/mcp", secret))
	defer httpSrv.Close()

	resp, err := http.Get(httpSrv.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /healthz status=%d, want 200", resp.StatusCode)
	}
	if strings.Contains(string(body), secret) {
		t.Fatal("/healthz leaked secret")
	}
	var health map[string]any
	if err := json.Unmarshal(body, &health); err != nil {
		t.Fatalf("invalid health JSON: %v (%s)", err, string(body))
	}
	if health["ok"] != true || health["service"] != "beeftv-mcp" || health["transport"] != "streamable-http" {
		t.Fatalf("unexpected health payload: %v", health)
	}

	headReq, _ := http.NewRequest(http.MethodHead, httpSrv.URL+"/healthz", nil)
	headResp, err := http.DefaultClient.Do(headReq)
	if err != nil {
		t.Fatal(err)
	}
	defer headResp.Body.Close()
	if headResp.StatusCode != http.StatusOK {
		t.Fatalf("HEAD /healthz status=%d, want 200", headResp.StatusCode)
	}
	headBody, _ := io.ReadAll(headResp.Body)
	if len(headBody) != 0 {
		t.Fatalf("HEAD /healthz must return empty body, got %q", string(headBody))
	}

	postResp, err := http.Post(httpSrv.URL+"/healthz", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer postResp.Body.Close()
	if postResp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("POST /healthz status=%d, want 405", postResp.StatusCode)
	}
	if got := postResp.Header.Get("Allow"); got != "GET, HEAD" {
		t.Fatalf("POST /healthz Allow=%q, want 'GET, HEAD'", got)
	}

	nfResp, err := http.Get(httpSrv.URL + "/unknown")
	if err != nil {
		t.Fatal(err)
	}
	defer nfResp.Body.Close()
	if nfResp.StatusCode != http.StatusNotFound {
		t.Fatalf("GET /unknown status=%d, want 404", nfResp.StatusCode)
	}
}

func TestMCPHTTPFullClientLoopAndGracefulShutdown(t *testing.T) {
	dataDir := t.TempDir()
	t.Setenv("USERPROFILE", t.TempDir())
	t.Setenv("BEEFTV_DATA_DIR", dataDir)
	t.Setenv("BEEFTV_BASE_URL", "")
	t.Setenv("BEEFTV_OWNER_TOKEN", "")
	t.Setenv("BEEFTV_DESKTOP_TOKEN", "")
	t.Setenv("BEEFTV_CLIENT_ID", "client-http-test")
	t.Setenv("BEEFTV_CLIENT_TOKEN", "client-secret-token")
	t.Setenv("BEEFTV_CLIENT_TOKEN_FILE", "")
	t.Setenv("BEEFTV_MCP_HTTP_TOKEN", "")

	mockWS, mu, seenClients := newTestMockWorkspaceServer(t)
	if err := runtimeinfo.Write(dataDir, mockWS.URL, "", "v-test"); err != nil {
		t.Fatal(err)
	}

	c, err := newClient()
	if err != nil {
		t.Fatal(err)
	}
	c.servingMCP = true
	server := mcp.NewServer(&mcp.Implementation{Name: "beeftv", Version: "1.0.0"}, &mcp.ServerOptions{Instructions: mcpServerInstructions(false)})
	rt := newMCPRuntime(c)
	defer rt.Close()
	cat := newMCPCatalog(c, server, rt, false, false, false)
	server.AddReceivingMiddleware(mcpToolAliasMiddleware(cat.resolveAlias))
	cat.applyOfflineCatalog()

	ctx, cancel := context.WithCancel(context.Background())
	readyCh := make(chan string, 1)
	doneCh := make(chan error, 1)
	go func() {
		doneCh <- serveMCPHTTP(ctx, server, mcpHTTPConfig{
			ListenAddr: "127.0.0.1:0",
			Path:       "/mcp",
		}, "test", func(addr string) {
			readyCh <- addr
		})
	}()

	var addr string
	select {
	case addr = <-readyCh:
	case err := <-doneCh:
		t.Fatalf("server exited before ready: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for HTTP server ready")
	}

	tokenBytes, err := os.ReadFile(filepath.Join(dataDir, mcpHTTPTokenFileName))
	if err != nil {
		t.Fatalf("expected auto-generated token file: %v", err)
	}
	token := strings.TrimSpace(string(tokenBytes))
	if len(token) < 32 {
		t.Fatalf("auto-generated token too short: %d", len(token))
	}

	httpClient := &http.Client{
		Transport: &bearerRoundTripper{token: token},
	}
	mcpClient := mcp.NewClient(&mcp.Implementation{Name: "http-test-client", Version: "1.0.0"}, nil)
	session, err := mcpClient.Connect(ctx, &mcp.StreamableClientTransport{
		Endpoint:   "http://" + addr + "/mcp",
		HTTPClient: httpClient,
	}, nil)
	if err != nil {
		cancel()
		t.Fatalf("StreamableClientTransport connect failed: %v", err)
	}

	listed, err := session.ListTools(ctx, nil)
	if err != nil {
		cancel()
		t.Fatalf("ListTools failed: %v", err)
	}
	if len(listed.Tools) != 19 {
		t.Fatalf("expected 19 default tools, got %d", len(listed.Tools))
	}

	guideRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "agent_guide"})
	if err != nil || guideRes.IsError {
		cancel()
		t.Fatalf("agent_guide failed: err=%v res=%+v", err, guideRes)
	}

	discoverRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_discover"})
	if err != nil || discoverRes.IsError {
		cancel()
		t.Fatalf("beeftv_discover failed: err=%v res=%+v", err, discoverRes)
	}

	canvasRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      "canvas_get",
		Arguments: map[string]any{"canvasId": "c1"},
	})
	if err != nil || canvasRes.IsError {
		cancel()
		t.Fatalf("canvas_get failed: err=%v res=%+v", err, canvasRes)
	}
	if len(canvasRes.Content) == 0 {
		cancel()
		t.Fatal("canvas_get returned empty content")
	}
	textBlock, ok := canvasRes.Content[0].(*mcp.TextContent)
	if !ok || !strings.Contains(textBlock.Text, "HTTP 测试画布") {
		cancel()
		t.Fatalf("unexpected canvas_get response: %+v", canvasRes.Content[0])
	}

	mu.Lock()
	sawCreds := false
	for _, entry := range *seenClients {
		if entry == "client-http-test|Bearer client-secret-token" {
			sawCreds = true
			break
		}
	}
	mu.Unlock()
	if !sawCreds {
		cancel()
		t.Fatalf("mock workspace did not receive expected client credentials: %v", *seenClients)
	}

	// Cancel context while SSE session is still open; shutdown must complete promptly.
	shutdownStart := time.Now()
	cancel()
	select {
	case err := <-doneCh:
		if err != nil {
			t.Fatalf("graceful shutdown returned error: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("graceful shutdown hung with active SSE session")
	}
	if elapsed := time.Since(shutdownStart); elapsed > 2*time.Second {
		t.Fatalf("graceful shutdown took too long: %v", elapsed)
	}
	_ = session.Close()
}

func TestMCPHTTPFlagAndValidationGuards(t *testing.T) {
	if err := run([]string{"mcp", "serve", "--help"}); err != nil {
		t.Fatalf("mcp serve --help should exit cleanly, got %v", err)
	}

	badListenCases := []string{
		"0.0.0.0:18390",
		":18390",
		"[::]:18390",
		"192.168.1.2:18390",
		"example.com:18390",
	}
	for _, addr := range badListenCases {
		err := validateLoopbackListenAddr(addr)
		cliErr, ok := err.(*cliError)
		if !ok || cliErr.code != exitUsage || cliErr.reason != "listen_not_loopback" {
			t.Fatalf("addr=%q expected listen_not_loopback exitUsage, got %v", addr, err)
		}
	}

	for _, addr := range []string{"127.0.0.1:18390", "127.0.0.1:0", "[::1]:18390", "localhost:18390"} {
		if err := validateLoopbackListenAddr(addr); err != nil {
			t.Fatalf("addr=%q should be accepted, got %v", addr, err)
		}
	}

	invalidCLICases := []struct {
		args       []string
		wantReason string
	}{
		{[]string{"mcp", "serve", "--transport", "foo"}, "invalid_transport"},
		{[]string{"mcp", "serve", "--transport", "http", "--http-path", "/healthz"}, "invalid_http_path"},
		{[]string{"mcp", "serve", "--transport", "http", "--http-path", "mcp"}, "invalid_http_path"},
		{[]string{"mcp", "serve", "--transport", "http", "--http-path", "/a/../b"}, "invalid_http_path"},
		{[]string{"mcp", "serve", "--listen", "127.0.0.1:18390"}, "http_flag_requires_http_transport"},
		{[]string{"mcp", "serve", "--transport", "stdio", "--http-path", "/custom"}, "http_flag_requires_http_transport"},
		{[]string{"mcp", "serve", "--transport", "http", "--listen", "0.0.0.0:18390"}, "listen_not_loopback"},
	}
	t.Setenv("BEEFTV_BASE_URL", "")
	t.Setenv("BEEFTV_MCP_TRANSPORT", "")
	for _, tc := range invalidCLICases {
		err := run(tc.args)
		cliErr, ok := err.(*cliError)
		if !ok || cliErr.code != exitUsage || cliErr.reason != tc.wantReason {
			t.Fatalf("args=%v expected exitUsage/%s, got %v", tc.args, tc.wantReason, err)
		}
	}
}

func TestResolveMCPHTTPToken(t *testing.T) {
	t.Run("explicit_file_wins_and_fails_closed", func(t *testing.T) {
		dir := t.TempDir()
		tokenFile := filepath.Join(dir, "custom.token")
		if err := os.WriteFile(tokenFile, []byte("file-secret-token-123456\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("BEEFTV_MCP_HTTP_TOKEN", "env-secret-token-654321")

		tok, src, gen, err := resolveMCPHTTPToken(tokenFile)
		if err != nil || tok != "file-secret-token-123456" || src != tokenFile || gen {
			t.Fatalf("unexpected result: tok=%q src=%q gen=%v err=%v", tok, src, gen, err)
		}

		// Missing explicit file must NOT fall back to env token.
		if _, _, _, err := resolveMCPHTTPToken(filepath.Join(dir, "missing.token")); err == nil {
			t.Fatal("missing explicit token file must fail closed")
		}
		// Empty/short explicit file must NOT fall back to env token.
		shortFile := filepath.Join(dir, "short.token")
		if err := os.WriteFile(shortFile, []byte("short\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := resolveMCPHTTPToken(shortFile); err == nil {
			t.Fatal("short explicit token file must fail closed")
		}
	})

	t.Run("env_token_length_enforced", func(t *testing.T) {
		t.Setenv("BEEFTV_MCP_HTTP_TOKEN", "too-short")
		if _, _, _, err := resolveMCPHTTPToken(""); err == nil {
			t.Fatal("short BEEFTV_MCP_HTTP_TOKEN must fail closed")
		}
		t.Setenv("BEEFTV_MCP_HTTP_TOKEN", "valid-env-token-0123456789")
		tok, _, gen, err := resolveMCPHTTPToken("")
		if err != nil || tok != "valid-env-token-0123456789" || gen {
			t.Fatalf("unexpected env token result: tok=%q gen=%v err=%v", tok, gen, err)
		}
	})

	t.Run("auto_generates_0600_and_reuses", func(t *testing.T) {
		dataDir := t.TempDir()
		t.Setenv("BEEFTV_DATA_DIR", dataDir)
		t.Setenv("BEEFTV_MCP_HTTP_TOKEN", "")

		tok1, src1, gen1, err := resolveMCPHTTPToken("")
		if err != nil || !gen1 || len(tok1) < 32 {
			t.Fatalf("first auto-gen failed: len=%d gen=%v err=%v", len(tok1), gen1, err)
		}
		info, err := os.Stat(src1)
		if err != nil {
			t.Fatal(err)
		}
		if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
			t.Fatalf("token file perm=%o, want 0600", info.Mode().Perm())
		}

		tok2, src2, gen2, err := resolveMCPHTTPToken("")
		if err != nil || gen2 || tok2 != tok1 || src2 != src1 {
			t.Fatalf("second load should reuse token: same=%v gen=%v err=%v", tok2 == tok1, gen2, err)
		}

		// Corrupted/short default token file must fail closed without overwriting.
		if err := os.WriteFile(src1, []byte("bad\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := resolveMCPHTTPToken(""); err == nil {
			t.Fatal("corrupted default token file must fail closed")
		}
	})
}

func TestMCPHTTPConcurrentClientsRaceFree(t *testing.T) {
	dataDir := t.TempDir()
	t.Setenv("USERPROFILE", t.TempDir())
	t.Setenv("BEEFTV_DATA_DIR", dataDir)
	t.Setenv("BEEFTV_BASE_URL", "")
	t.Setenv("BEEFTV_OWNER_TOKEN", "")
	t.Setenv("BEEFTV_DESKTOP_TOKEN", "")
	t.Setenv("BEEFTV_CLIENT_ID", "client-concurrent")
	t.Setenv("BEEFTV_CLIENT_TOKEN", "client-concurrent-secret")
	t.Setenv("BEEFTV_CLIENT_TOKEN_FILE", "")
	const httpToken = "concurrent-test-token-0123456789abcdef"
	t.Setenv("BEEFTV_MCP_HTTP_TOKEN", httpToken)

	mockWS, _, _ := newTestMockWorkspaceServer(t)
	if err := runtimeinfo.Write(dataDir, mockWS.URL, "", "v-test"); err != nil {
		t.Fatal(err)
	}

	c, err := newClient()
	if err != nil {
		t.Fatal(err)
	}
	c.servingMCP = true
	server := mcp.NewServer(&mcp.Implementation{Name: "beeftv", Version: "1.0.0"}, nil)
	rt := newMCPRuntime(c)
	defer rt.Close()
	cat := newMCPCatalog(c, server, rt, false, false, false)
	server.AddReceivingMiddleware(mcpToolAliasMiddleware(cat.resolveAlias))
	cat.applyOfflineCatalog()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	readyCh := make(chan string, 1)
	doneCh := make(chan error, 1)
	go func() {
		doneCh <- serveMCPHTTP(ctx, server, mcpHTTPConfig{
			ListenAddr: "127.0.0.1:0",
			Path:       "/mcp",
		}, "concurrent-test", func(addr string) {
			readyCh <- addr
		})
	}()
	addr := <-readyCh

	var wg sync.WaitGroup
	errCh := make(chan error, 4)
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			httpClient := &http.Client{Transport: &bearerRoundTripper{token: httpToken}}
			mcpClient := mcp.NewClient(&mcp.Implementation{Name: "concurrent-client", Version: "1.0.0"}, nil)
			session, err := mcpClient.Connect(ctx, &mcp.StreamableClientTransport{
				Endpoint:   "http://" + addr + "/mcp",
				HTTPClient: httpClient,
			}, nil)
			if err != nil {
				errCh <- err
				return
			}
			defer session.Close()
			if _, err := session.ListTools(ctx, nil); err != nil {
				errCh <- err
				return
			}
			if _, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_discover"}); err != nil {
				errCh <- err
				return
			}
			res, err := session.CallTool(ctx, &mcp.CallToolParams{
				Name:      "canvas_get",
				Arguments: map[string]any{"canvasId": "c1"},
			})
			if err != nil {
				errCh <- err
				return
			}
			if res.IsError {
				errCh <- &cliError{code: exitInternal, reason: "tool_error", msg: "canvas_get returned error"}
				return
			}
		}(i)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent client error: %v", err)
	}

	cancel()
	if err := <-doneCh; err != nil {
		t.Fatalf("server shutdown error: %v", err)
	}
}

func TestMCPHTTPCrossSessionDoesNotRebase(t *testing.T) {
	dataDir := t.TempDir()
	t.Setenv("USERPROFILE", t.TempDir())
	t.Setenv("BEEFTV_DATA_DIR", dataDir)
	t.Setenv("BEEFTV_BASE_URL", "")
	t.Setenv("BEEFTV_OWNER_TOKEN", "")
	t.Setenv("BEEFTV_DESKTOP_TOKEN", "")
	t.Setenv("BEEFTV_CLIENT_ID", "client-isolation")
	t.Setenv("BEEFTV_CLIENT_TOKEN", "client-isolation-secret")
	t.Setenv("BEEFTV_CLIENT_TOKEN_FILE", "")
	const httpToken = "isolation-test-token-0123456789abcdef"
	t.Setenv("BEEFTV_MCP_HTTP_TOKEN", httpToken)

	var mu sync.Mutex
	currentRev := int64(4)
	var sentRevs []int64

	mockWS := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/ops":
			_, _ = w.Write([]byte(`{"code":0,"data":{"ops":[
				{"id":"canvas.nodes.create","category":"canvas","summary":"建节点","readOnly":false,"scope":"canvas","params":{"type":"object","properties":{"canvasId":{"type":"string"},"expectedRevision":{"type":"integer"}},"required":["canvasId","expectedRevision"]}},
				{"id":"canvas.search","category":"canvas","summary":"搜索画布","readOnly":true,"scope":"canvas","params":{"type":"object","properties":{}}}
			]},"msg":"ok"}`))
		case r.Method == http.MethodGet && r.URL.Path == "/business/tools":
			_, _ = w.Write([]byte(`{"code":0,"data":{"readOnly":false,"tools":[]},"msg":"ok"}`))
		case r.Method == http.MethodPost && r.URL.Path == "/ops/canvas.nodes.create":
			var body struct {
				Params struct {
					ExpectedRevision int64 `json:"expectedRevision"`
				} `json:"params"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			sentRevs = append(sentRevs, body.Params.ExpectedRevision)
			if body.Params.ExpectedRevision != currentRev {
				mu.Unlock()
				w.WriteHeader(http.StatusConflict)
				_, _ = w.Write([]byte(`{"code":409,"reason":"revision_conflict","msg":"画布已更新，请重新读取"}`))
				return
			}
			currentRev++
			next := currentRev
			mu.Unlock()
			resp, _ := json.Marshal(map[string]any{
				"code": 0,
				"data": map[string]any{
					"op":       "canvas.nodes.create",
					"revision": next,
					"result":   map[string]any{"canvasId": "c1", "revision": next},
				},
				"msg": "ok",
			})
			_, _ = w.Write(resp)
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":404,"reason":"not_found","msg":"not found"}`))
		}
	}))
	defer mockWS.Close()

	if err := runtimeinfo.Write(dataDir, mockWS.URL, "", "v-test"); err != nil {
		t.Fatal(err)
	}
	c, err := newClient()
	if err != nil {
		t.Fatal(err)
	}
	c.servingMCP = true
	server := mcp.NewServer(&mcp.Implementation{Name: "beeftv", Version: "1.0.0"}, nil)
	rt := newMCPRuntime(c)
	defer rt.Close()
	cat := newMCPCatalog(c, server, rt, false, false, false)
	server.AddReceivingMiddleware(mcpToolAliasMiddleware(cat.resolveAlias))
	cat.applyOfflineCatalog()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	readyCh := make(chan string, 1)
	doneCh := make(chan error, 1)
	go func() {
		doneCh <- serveMCPHTTP(ctx, server, mcpHTTPConfig{
			ListenAddr: "127.0.0.1:0",
			Path:       "/mcp",
			Token:      httpToken,
		}, "isolation-test", func(addr string) {
			readyCh <- addr
		})
	}()
	addr := <-readyCh

	httpClient := &http.Client{Transport: &bearerRoundTripper{token: httpToken}}
	clientA := mcp.NewClient(&mcp.Implementation{Name: "agent-a", Version: "1.0.0"}, nil)
	sessA, err := clientA.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: "http://" + addr + "/mcp", HTTPClient: httpClient}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer sessA.Close()

	clientB := mcp.NewClient(&mcp.Implementation{Name: "agent-b", Version: "1.0.0"}, nil)
	sessB, err := clientB.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: "http://" + addr + "/mcp", HTTPClient: httpClient}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer sessB.Close()

	// Session A advances canvas rev 4 -> 5.
	resA1, err := sessA.CallTool(ctx, &mcp.CallToolParams{
		Name: "canvas_nodes_create",
		Arguments: map[string]any{
			"canvasId":         "c1",
			"expectedRevision": 4,
			"operationId":      "op-a-1",
		},
	})
	if err != nil || resA1.IsError {
		t.Fatalf("session A write 1 failed: err=%v res=%+v", err, resA1)
	}

	// Session A's OWN parallel/stale write from rev 4 SHOULD rebase to 5 -> 6.
	resA2, err := sessA.CallTool(ctx, &mcp.CallToolParams{
		Name: "canvas_nodes_create",
		Arguments: map[string]any{
			"canvasId":         "c1",
			"expectedRevision": 4,
			"operationId":      "op-a-2",
		},
	})
	if err != nil || resA2.IsError {
		t.Fatalf("session A same-session rebase failed: err=%v res=%+v", err, resA2)
	}

	// Session B still holding rev 4 MUST NOT rebase onto A's chain; it must get revision_conflict!
	resB, err := sessB.CallTool(ctx, &mcp.CallToolParams{
		Name: "canvas_nodes_create",
		Arguments: map[string]any{
			"canvasId":         "c1",
			"expectedRevision": 4,
			"operationId":      "op-b-1",
		},
	})
	if err != nil {
		t.Fatalf("session B unexpected transport error: %v", err)
	}
	if !resB.IsError {
		t.Fatalf("session B stale write MUST fail with revision_conflict, got success: %+v", resB)
	}
	txt, _ := resB.Content[0].(*mcp.TextContent)
	if txt == nil || !strings.Contains(txt.Text, "revision_conflict") {
		t.Fatalf("expected revision_conflict in session B error, got %+v", resB.Content[0])
	}

	mu.Lock()
	defer mu.Unlock()
	if len(sentRevs) != 3 || sentRevs[0] != 4 || sentRevs[1] != 5 || sentRevs[2] != 4 {
		t.Fatalf("unexpected sent expectedRevisions: got %v, want [4 5 4]", sentRevs)
	}

	cancel()
	if err := <-doneCh; err != nil {
		t.Fatalf("shutdown error: %v", err)
	}
}

func TestMCPHTTPTokenConcurrencyPermissionsAndMigration(t *testing.T) {
	t.Run("concurrent_auto_generation_is_atomic", func(t *testing.T) {
		dataDir := t.TempDir()
		t.Setenv("BEEFTV_DATA_DIR", dataDir)
		t.Setenv("BEEFTV_MCP_HTTP_TOKEN", "")

		const workers = 8
		type result struct {
			tok string
			gen bool
			err error
		}
		results := make([]result, workers)
		start := make(chan struct{})
		var wg sync.WaitGroup
		for i := 0; i < workers; i++ {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				<-start
				tok, _, gen, err := resolveMCPHTTPToken("")
				results[idx] = result{tok: tok, gen: gen, err: err}
			}(i)
		}
		close(start)
		wg.Wait()

		var expected string
		genCount := 0
		for i, r := range results {
			if r.err != nil {
				t.Fatalf("worker %d failed: %v", i, r.err)
			}
			if expected == "" {
				expected = r.tok
			} else if r.tok != expected {
				t.Fatalf("worker %d got mismatched token", i)
			}
			if r.gen {
				genCount++
			}
		}
		if genCount != 1 {
			t.Fatalf("expected exactly 1 generator winner, got %d", genCount)
		}
	})

	t.Run("permissive_modes_rejected_and_0400_explicit_allowed", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("POSIX mode bits test")
		}
		dir := t.TempDir()
		defaultDir := filepath.Join(dir, "data")
		if err := os.MkdirAll(defaultDir, 0o700); err != nil {
			t.Fatal(err)
		}
		t.Setenv("BEEFTV_DATA_DIR", defaultDir)
		t.Setenv("BEEFTV_MCP_HTTP_TOKEN", "")

		defaultFile := filepath.Join(defaultDir, mcpHTTPTokenFileName)
		if err := os.WriteFile(defaultFile, []byte("default-token-0123456789abcdef\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := resolveMCPHTTPToken(""); err == nil {
			t.Fatal("default token file with 0644 must fail closed")
		}

		explicitLoose := filepath.Join(dir, "loose.token")
		if err := os.WriteFile(explicitLoose, []byte("explicit-token-0123456789abcdef\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := resolveMCPHTTPToken(explicitLoose); err == nil {
			t.Fatal("explicit token file with 0644 must fail closed")
		}

		explicitReadOnly := filepath.Join(dir, "ro.token")
		if err := os.WriteFile(explicitReadOnly, []byte("explicit-ro-token-0123456789abcdef\n"), 0o400); err != nil {
			t.Fatal(err)
		}
		tok, _, _, err := resolveMCPHTTPToken(explicitReadOnly)
		if err != nil || tok != "explicit-ro-token-0123456789abcdef" {
			t.Fatalf("explicit 0400 token file should be allowed, got err=%v", err)
		}
	})

	t.Run("follows_migrated_data_dir", func(t *testing.T) {
		configHome := t.TempDir()
		t.Setenv("HOME", configHome)
		t.Setenv("USERPROFILE", configHome)
		t.Setenv("XDG_CONFIG_HOME", configHome)
		t.Setenv("APPDATA", configHome)
		t.Setenv("BEEFTV_MCP_HTTP_TOKEN", "")

		oldRoot, err := desktopstorage.DefaultRoot()
		if err != nil {
			t.Fatal(err)
		}
		migrated := filepath.Join(t.TempDir(), "migrated-beeftv")
		if err := os.MkdirAll(migrated, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := desktopstorage.Save(oldRoot, migrated, oldRoot); err != nil {
			t.Fatal(err)
		}
		t.Setenv("BEEFTV_DATA_DIR", oldRoot)

		_, src, gen, err := resolveMCPHTTPToken("")
		if err != nil || !gen {
			t.Fatalf("expected token generated in migrated dir, got src=%q gen=%v err=%v", src, gen, err)
		}
		if filepath.Dir(src) != migrated {
			t.Fatalf("expected token inside migrated dir %q, got %q", migrated, src)
		}
	})
}

func TestMCPHTTPPrepareConfigEnvAndBodyLimit(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("BEEFTV_DATA_DIR", dir)
	t.Setenv("BEEFTV_MCP_HTTP_LISTEN", "127.0.0.1:19444")
	t.Setenv("BEEFTV_MCP_HTTP_PATH", "/custom-mcp/")
	t.Setenv("BEEFTV_MCP_HTTP_TOKEN_FILE", "")
	t.Setenv("BEEFTV_MCP_HTTP_TOKEN", "")

	tr, err := normalizeMCPTransport("streamable-http")
	if err != nil || tr != "http" {
		t.Fatalf("expected streamable-http normalized to http, got %q err=%v", tr, err)
	}
	cfg, err := prepareMCPHTTPConfig("", "", "")
	if err != nil {
		t.Fatalf("prepareMCPHTTPConfig failed: %v", err)
	}
	if cfg.ListenAddr != "127.0.0.1:19444" || cfg.Path != "/custom-mcp" || !cfg.TokenGenerated || cfg.Token == "" {
		t.Fatalf("unexpected prepared config: %+v", cfg)
	}

	server := mcp.NewServer(&mcp.Implementation{Name: "beeftv-test", Version: "1.0.0"}, nil)
	handler := newMCPHTTPHandler(server, "/mcp", cfg.Token)

	// Origin edge cases
	for _, origin := range []string{"null", "http://localhost.evil.com", "http://127.0.0.1.nip.io", "file:///tmp"} {
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1/mcp", strings.NewReader(`{}`))
		req.Header.Set("Authorization", "Bearer "+cfg.Token)
		req.Header.Set("Origin", origin)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("origin=%q got status=%d, want 403", origin, rec.Code)
		}
	}
	ipv6Req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}`))
	ipv6Req.Header.Set("Authorization", "Bearer "+cfg.Token)
	ipv6Req.Header.Set("Origin", "http://[::1]:3000")
	ipv6Req.Header.Set("Content-Type", "application/json")
	ipv6Req.Header.Set("Accept", "application/json, text/event-stream")
	ipv6Rec := httptest.NewRecorder()
	handler.ServeHTTP(ipv6Rec, ipv6Req)
	if ipv6Rec.Code != http.StatusOK {
		t.Fatalf("ipv6 loopback origin got %d, want 200", ipv6Rec.Code)
	}

	// Body limit (4 MiB) -> 413 Request Entity Too Large
	oversized := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"pad":"` + strings.Repeat("a", mcpHTTPMaxBodyBytes+1024) + `"}}`
	bigReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1/mcp", strings.NewReader(oversized))
	bigReq.Header.Set("Authorization", "Bearer "+cfg.Token)
	bigReq.Header.Set("Content-Type", "application/json")
	bigReq.Header.Set("Accept", "application/json, text/event-stream")
	bigRec := httptest.NewRecorder()
	handler.ServeHTTP(bigRec, bigReq)
	if bigRec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized request got status=%d, want 413", bigRec.Code)
	}
}
