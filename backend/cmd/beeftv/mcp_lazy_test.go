package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"infinite-canvas/backend/internal/runtimeinfo"
)

func connectDesktopDiscoveryMCP(t *testing.T, ctx context.Context, dataDir string, args ...string) *mcp.ClientSession {
	t.Helper()
	cmd := exec.Command(os.Args[0], append([]string{"-test.run=^TestMCPProcessHelper$", "--", "mcp", "serve"}, args...)...)
	cmd.Env = append(os.Environ(),
		"BEEFTV_TEST_PROCESS=1",
		"BEEFTV_BASE_URL=",
		"BEEFTV_DATA_DIR="+dataDir,
		"BEEFTV_OWNER_TOKEN=owner-token-for-test",
	)
	session, err := mcp.NewClient(&mcp.Implementation{Name: "lazy-fixture", Version: "1"}, nil).Connect(ctx, &mcp.CommandTransport{Command: cmd}, nil)
	if err != nil {
		t.Fatalf("offline MCP handshake failed: %v", err)
	}
	t.Cleanup(func() { _ = session.Close() })
	return session
}

func TestMCPOfflineHandshakeAndLazyReconnect(t *testing.T) {
	home := t.TempDir()
	dataDir := t.TempDir()
	t.Setenv("USERPROFILE", home)
	t.Setenv("HOME", home)
	t.Setenv("BEEFTV_DATA_DIR", dataDir)
	t.Setenv("BEEFTV_BASE_URL", "")

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	// Start MCP with no running BeefTV workspace.
	session := connectDesktopDiscoveryMCP(t, ctx, dataDir)
	listed, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatalf("ListTools while offline failed: %v", err)
	}
	if len(listed.Tools) != 19 {
		t.Fatalf("expected 19 tools offline (17 core + 2 gateway), got %d", len(listed.Tools))
	}

	// Workspace tool call returns runtime_not_found without dropping the MCP session.
	offlineCall, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "canvas_get", Arguments: map[string]any{"canvasId": "c1"}})
	if err != nil {
		t.Fatalf("transport failed while offline: %v", err)
	}
	if !offlineCall.IsError || !strings.Contains(toolText(offlineCall), "runtime_not_found") {
		t.Fatalf("expected runtime_not_found tool error while offline, got %+v", offlineCall)
	}

	// beeftv_discover works offline and flags desktopRunning=false.
	offlineDiscover, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_discover", Arguments: map[string]any{}})
	if err != nil || offlineDiscover.IsError {
		t.Fatalf("beeftv_discover while offline failed: err=%v res=%+v", err, offlineDiscover)
	}
	if !strings.Contains(toolText(offlineDiscover), `"desktopRunning":false`) {
		t.Fatalf("offline discover must report desktopRunning:false, got %s", toolText(offlineDiscover))
	}

	// Now bring up a mock workspace backend and verify lazy reconnect + X-BeefTV-MCP header suppression on discovery.
	var mu sync.Mutex
	var discoveryHadMCPHeader []string
	var callHeaders []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		mcpHeader := r.Header.Get("X-BeefTV-MCP")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/ops":
			mu.Lock()
			if mcpHeader != "" {
				discoveryHadMCPHeader = append(discoveryHadMCPHeader, r.URL.Path)
			}
			mu.Unlock()
			_, _ = w.Write([]byte(`{"code":0,"data":{"ops":[
				{"id":"canvas.get","category":"canvas","summary":"读画布","readOnly":true,"params":{"type":"object"}},
				{"id":"canvas.nodes.create","category":"canvas","summary":"创建节点","readOnly":false,"params":{"type":"object"}},
				{"id":"canvas.video.extract_frames","category":"media","summary":"视频抽首尾帧","readOnly":false,"params":{"type":"object"}}
			]}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/business/tools":
			mu.Lock()
			if mcpHeader != "" {
				discoveryHadMCPHeader = append(discoveryHadMCPHeader, r.URL.Path)
			}
			mu.Unlock()
			_, _ = w.Write([]byte(`{"code":0,"data":{"tools":[
				{"id":"business_get_projects","category":"library","summary":"列出项目","method":"GET","path":"/projects","readOnly":true,"params":{"type":"object","properties":{}}}
			]}}`))
		default:
			mu.Lock()
			callHeaders = append(callHeaders, r.Method+" "+r.URL.Path+" mcp="+mcpHeader)
			mu.Unlock()
			_, _ = w.Write([]byte(`{"code":0,"data":{"ok":true,"path":"` + r.URL.Path + `"}}`))
		}
	}))
	defer server.Close()
	if err := runtimeinfo.Write(dataDir, server.URL, "", "v-test-1"); err != nil {
		t.Fatal(err)
	}

	// Without restarting MCP, canvas_get connects and succeeds.
	readRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "canvas_get", Arguments: map[string]any{"canvasId": "c1"}})
	if err != nil || readRes.IsError {
		t.Fatalf("canvas_get after desktop startup failed: err=%v res=%+v", err, readRes)
	}
	if !strings.Contains(toolText(readRes), "/ops/canvas.get") {
		t.Fatalf("unexpected canvas_get result: %s", toolText(readRes))
	}

	// beeftv_discover now includes live business tools.
	liveDiscover, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_discover", Arguments: map[string]any{"category": "library"}})
	if err != nil || liveDiscover.IsError || !strings.Contains(toolText(liveDiscover), "business_get_projects") {
		t.Fatalf("live discover missing business tool: err=%v res=%s", err, toolText(liveDiscover))
	}

	// beeftv_call executes both deferred op and business tool.
	deferredRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_call", Arguments: map[string]any{
		"tool":        "canvas.video.extract_frames",
		"operationId": "lazy-extract-1",
		"args":        map[string]any{"canvasId": "c1"},
	}})
	if err != nil || deferredRes.IsError || !strings.Contains(toolText(deferredRes), "/ops/canvas.video.extract_frames") {
		t.Fatalf("deferred op call failed: err=%v res=%s", err, toolText(deferredRes))
	}
	bizRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_call", Arguments: map[string]any{
		"tool": "business_get_projects",
	}})
	if err != nil || bizRes.IsError || !strings.Contains(toolText(bizRes), "/projects") {
		t.Fatalf("business call failed: err=%v res=%s", err, toolText(bizRes))
	}

	mu.Lock()
	defer mu.Unlock()
	if len(discoveryHadMCPHeader) > 0 {
		t.Fatalf("discovery calls must not send X-BeefTV-MCP: %v", discoveryHadMCPHeader)
	}
	for _, want := range []string{"POST /ops/canvas.get mcp=1", "POST /ops/canvas.video.extract_frames mcp=1", "GET /projects mcp=1"} {
		found := false
		for _, got := range callHeaders {
			if got == want {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("missing expected MCP call header %q in %v", want, callHeaders)
		}
	}
}

func TestMCPHotRefreshOnDesktopRestartAndReadOnlyDowngrade(t *testing.T) {
	home := t.TempDir()
	dataDir := t.TempDir()
	t.Setenv("USERPROFILE", home)
	t.Setenv("HOME", home)
	t.Setenv("BEEFTV_DATA_DIR", dataDir)
	t.Setenv("BEEFTV_BASE_URL", "")

	newBackend := func(version string, opsJSON string, bizJSON string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch {
			case r.Method == http.MethodGet && r.URL.Path == "/ops":
				_, _ = w.Write([]byte(`{"code":0,"data":{"ops":` + opsJSON + `}}`))
			case r.Method == http.MethodGet && r.URL.Path == "/business/tools":
				_, _ = w.Write([]byte(`{"code":0,"data":{"tools":` + bizJSON + `}}`))
			default:
				_, _ = w.Write([]byte(`{"code":0,"data":{"version":"` + version + `","path":"` + r.URL.Path + `"}}`))
			}
		}))
	}

	s1 := newBackend("v1",
		`[{"id":"canvas.get","category":"canvas","summary":"读画布","readOnly":true,"params":{"type":"object"}},{"id":"canvas.nodes.create","category":"canvas","summary":"创建节点","readOnly":false,"params":{"type":"object"}}]`,
		`[{"id":"business_get_alpha","category":"library","summary":"alpha","method":"GET","path":"/alpha","readOnly":true,"params":{"type":"object","properties":{}}}]`,
	)
	defer s1.Close()
	if err := runtimeinfo.Write(dataDir, s1.URL, "", "v1"); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	session := connectDesktopDiscoveryMCP(t, ctx, dataDir)

	d1, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_discover", Arguments: map[string]any{"category": "library"}})
	if err != nil || d1.IsError || !strings.Contains(toolText(d1), "business_get_alpha") {
		t.Fatalf("v1 discover missing alpha: err=%v res=%s", err, toolText(d1))
	}

	// Simulate upgrade/restart on a new port and version exposing tool beta instead of alpha.
	s2 := newBackend("v2",
		`[{"id":"canvas.get","category":"canvas","summary":"读画布","readOnly":true,"params":{"type":"object"}},{"id":"canvas.nodes.create","category":"canvas","summary":"创建节点","readOnly":false,"params":{"type":"object"}}]`,
		`[{"id":"business_get_beta","category":"library","summary":"beta","method":"GET","path":"/beta","readOnly":true,"params":{"type":"object","properties":{}}}]`,
	)
	defer s2.Close()
	if err := runtimeinfo.Write(dataDir, s2.URL, "", "v2"); err != nil {
		t.Fatal(err)
	}

	d2, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_discover", Arguments: map[string]any{"category": "library"}})
	if err != nil || d2.IsError || !strings.Contains(toolText(d2), "business_get_beta") || strings.Contains(toolText(d2), "business_get_alpha") {
		t.Fatalf("v2 hot-refresh failed: err=%v res=%s", err, toolText(d2))
	}
	b2, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_call", Arguments: map[string]any{"tool": "business_get_beta"}})
	if err != nil || b2.IsError || !strings.Contains(toolText(b2), `"version":"v2"`) {
		t.Fatalf("v2 business call failed: err=%v res=%s", err, toolText(b2))
	}

	// Simulate a read-only credential returning only read-only ops and readOnly:true business catalog:
	// both direct write tools and write business tools must be hidden.
	s3 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/ops":
			_, _ = w.Write([]byte(`{"code":0,"data":{"ops":[{"id":"canvas.get","category":"canvas","summary":"读画布","readOnly":true,"params":{"type":"object"}}]}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/business/tools":
			_, _ = w.Write([]byte(`{"code":0,"data":{"readOnly":true,"tools":[
				{"id":"business_get_assets","category":"library","summary":"读取资产","method":"GET","path":"/assets","readOnly":true,"params":{"type":"object","properties":{}}},
				{"id":"business_post_tasks","category":"generate","summary":"提交生成","method":"POST","path":"/tasks","readOnly":false,"params":{"type":"object","properties":{}}}
			]}}`))
		default:
			_, _ = w.Write([]byte(`{"code":0,"data":{"version":"v3-ro","path":"` + r.URL.Path + `"}}`))
		}
	}))
	defer s3.Close()
	if err := runtimeinfo.Write(dataDir, s3.URL, "", "v3-ro"); err != nil {
		t.Fatal(err)
	}
	if _, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "canvas_get", Arguments: map[string]any{"canvasId": "c1"}}); err != nil {
		t.Fatalf("canvas_get on v3-ro failed: %v", err)
	}
	listed, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range listed.Tools {
		if tool.Name == "canvas_nodes_create" {
			t.Fatalf("write tool canvas_nodes_create should have been removed after read-only sync")
		}
	}
	d3, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_discover", Arguments: map[string]any{}})
	if err != nil || d3 == nil || d3.IsError {
		t.Fatalf("beeftv_discover on v3-ro failed: err=%v res=%v", err, d3)
	}
	d3Text := toolText(d3)
	if !strings.Contains(d3Text, "business_get_assets") || strings.Contains(d3Text, "business_post_tasks") {
		t.Fatalf("server-reported readOnly:true must keep read-only business tools and hide write business tools: res=%s", d3Text)
	}
}

func TestMCPImplicitDiscoveryHandshakeDoesNotBlockOnHangingOps(t *testing.T) {
	home := t.TempDir()
	dataDir := t.TempDir()
	t.Setenv("USERPROFILE", home)
	t.Setenv("HOME", home)
	t.Setenv("BEEFTV_DATA_DIR", dataDir)
	t.Setenv("BEEFTV_BASE_URL", "")

	var opsHits atomic.Int32
	release := make(chan struct{})
	hanging := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ops" {
			opsHits.Add(1)
			select {
			case <-release:
			case <-r.Context().Done():
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"code":0,"data":{"ops":[]}}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer hanging.Close()
	defer close(release)
	if err := runtimeinfo.Write(dataDir, hanging.URL, "", "v-hanging"); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	start := time.Now()
	session := connectDesktopDiscoveryMCP(t, ctx, dataDir)
	listed, err := session.ListTools(ctx, nil)
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("ListTools failed while /ops hangs: %v", err)
	}
	if len(listed.Tools) != 19 {
		t.Fatalf("expected 19 compiled tools offline/before sync, got %d", len(listed.Tools))
	}
	if elapsed >= 2*time.Second {
		t.Fatalf("implicit discovery handshake took too long (%v) with hanging /ops", elapsed)
	}
	if opsHits.Load() != 0 {
		t.Fatalf("expected zero /ops probes before first tool call, got %d", opsHits.Load())
	}
}

func TestMCPReadOnlyOfflineHidesWriteTools(t *testing.T) {
	home := t.TempDir()
	dataDir := t.TempDir()
	t.Setenv("USERPROFILE", home)
	t.Setenv("HOME", home)
	t.Setenv("BEEFTV_DATA_DIR", dataDir)
	t.Setenv("BEEFTV_BASE_URL", "")

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	session := connectDesktopDiscoveryMCP(t, ctx, dataDir, "--read-only")
	listed, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(listed.Tools) == 0 {
		t.Fatal("expected read-only tools offline")
	}
	for _, tool := range listed.Tools {
		if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
			raw, _ := json.Marshal(tool)
			t.Fatalf("non-read-only tool leaked in offline --read-only mode: %s", string(raw))
		}
	}
}

func TestMCPLazySyncSurfacesAuthErrorInsteadOfUnknownTool(t *testing.T) {
	home := t.TempDir()
	dataDir := t.TempDir()
	t.Setenv("USERPROFILE", home)
	t.Setenv("HOME", home)
	t.Setenv("BEEFTV_DATA_DIR", dataDir)
	t.Setenv("BEEFTV_BASE_URL", "")

	unauthorized := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"code":401,"reason":"invalid_client_token","msg":"凭据无效或已吊销"}`))
	}))
	defer unauthorized.Close()
	if err := runtimeinfo.Write(dataDir, unauthorized.URL, "", "v-auth-err"); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	session := connectDesktopDiscoveryMCP(t, ctx, dataDir)

	callRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_call", Arguments: map[string]any{"tool": "business_get_projects"}})
	if err != nil {
		t.Fatalf("transport error: %v", err)
	}
	if !callRes.IsError || !strings.Contains(toolText(callRes), "invalid_client_token") || strings.Contains(toolText(callRes), "unknown_tool") {
		t.Fatalf("expected invalid_client_token instead of unknown_tool, got %s", toolText(callRes))
	}

	discRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_discover", Arguments: map[string]any{}})
	if err != nil {
		t.Fatalf("transport error: %v", err)
	}
	if !discRes.IsError || !strings.Contains(toolText(discRes), "invalid_client_token") {
		t.Fatalf("expected invalid_client_token on discover, got %s", toolText(discRes))
	}
}

func connectUnauthenticatedDesktopMCP(t *testing.T, ctx context.Context, dataDir string, args ...string) *mcp.ClientSession {
	t.Helper()
	cmd := exec.Command(os.Args[0], append([]string{"-test.run=^TestMCPProcessHelper$", "--", "mcp", "serve"}, args...)...)
	env := make([]string, 0, len(os.Environ())+4)
	for _, entry := range os.Environ() {
		if strings.HasPrefix(entry, "BEEFTV_BASE_URL=") ||
			strings.HasPrefix(entry, "BEEFTV_DATA_DIR=") ||
			strings.HasPrefix(entry, "BEEFTV_OWNER_TOKEN=") ||
			strings.HasPrefix(entry, "BEEFTV_DESKTOP_TOKEN=") ||
			strings.HasPrefix(entry, "BEEFTV_CLIENT_ID=") ||
			strings.HasPrefix(entry, "BEEFTV_CLIENT_TOKEN=") ||
			strings.HasPrefix(entry, "BEEFTV_CLIENT_TOKEN_FILE=") {
			continue
		}
		env = append(env, entry)
	}
	cmd.Env = append(env, "BEEFTV_TEST_PROCESS=1", "BEEFTV_BASE_URL=", "BEEFTV_DATA_DIR="+dataDir)
	session, err := mcp.NewClient(&mcp.Implementation{Name: "unauth-fixture", Version: "1"}, nil).Connect(ctx, &mcp.CommandTransport{Command: cmd}, nil)
	if err != nil {
		t.Fatalf("unauthenticated MCP handshake failed: %v", err)
	}
	t.Cleanup(func() { _ = session.Close() })
	return session
}

func TestMCPUnauthenticatedGuideAndCatalogFallback(t *testing.T) {
	home := t.TempDir()
	dataDir := t.TempDir()
	t.Setenv("USERPROFILE", home)
	t.Setenv("HOME", home)
	t.Setenv("BEEFTV_DATA_DIR", dataDir)
	t.Setenv("BEEFTV_BASE_URL", "")

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	session := connectUnauthenticatedDesktopMCP(t, ctx, dataDir)

	// Offline: agent_guide returns bundled guide with offline status.
	offlineGuide, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "agent_guide", Arguments: map[string]any{}})
	if err != nil || offlineGuide.IsError {
		t.Fatalf("offline agent_guide failed: err=%v res=%+v", err, offlineGuide)
	}
	offlineGuideText := toolText(offlineGuide)
	if !strings.Contains(offlineGuideText, `"connectionStatus":"offline"`) ||
		!strings.Contains(offlineGuideText, `"connected":false`) ||
		!strings.Contains(offlineGuideText, `"hint":`) ||
		!strings.Contains(offlineGuideText, "设置 → 外部工具 (MCP)") ||
		!strings.Contains(offlineGuideText, `"text":`) ||
		!strings.Contains(offlineGuideText, `canvas.search`) {
		t.Fatalf("unexpected offline agent_guide payload: %s", offlineGuideText)
	}

	// Simulate an older desktop (e.g. 3.0.6) returning 403 desktop_token_required.
	legacyDesktop := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"code":403,"reason":"desktop_token_required","msg":"桌面运行时授权无效"}`))
	}))
	defer legacyDesktop.Close()
	if err := runtimeinfo.Write(dataDir, legacyDesktop.URL, "", "v3.0.6-test"); err != nil {
		t.Fatal(err)
	}

	guideRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "agent_guide", Arguments: map[string]any{}})
	if err != nil || guideRes.IsError {
		t.Fatalf("unauthenticated agent_guide failed: err=%v res=%+v", err, guideRes)
	}
	guideText := toolText(guideRes)
	if !strings.Contains(guideText, `"connectionStatus":"catalog_only"`) ||
		!strings.Contains(guideText, `"authReason":"client_credentials_required"`) ||
		!strings.Contains(guideText, "设置 → 外部工具 (MCP)") {
		t.Fatalf("unexpected unauthenticated agent_guide payload: %s", guideText)
	}

	callGuideRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_call", Arguments: map[string]any{"tool": "agent_guide"}})
	if err != nil || callGuideRes.IsError || !strings.Contains(toolText(callGuideRes), `"connectionStatus":"catalog_only"`) {
		t.Fatalf("beeftv_call(agent_guide) failed: err=%v res=%+v", err, callGuideRes)
	}

	discSummary, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_discover", Arguments: map[string]any{}})
	if err != nil || discSummary.IsError {
		t.Fatalf("unauthenticated beeftv_discover summary failed: err=%v res=%+v", err, discSummary)
	}
	summaryText := toolText(discSummary)
	if !strings.Contains(summaryText, `"connectionStatus":"catalog_only"`) ||
		!strings.Contains(summaryText, `"desktopRunning":true`) ||
		!strings.Contains(summaryText, `"connected":false`) ||
		!strings.Contains(summaryText, `"sampleBusinessTools":[]`) ||
		!strings.Contains(summaryText, `canvas.search`) ||
		!strings.Contains(summaryText, "设置 → 外部工具 (MCP)") {
		t.Fatalf("unexpected discover summary payload: %s", summaryText)
	}

	discGen, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_discover", Arguments: map[string]any{"category": "generate"}})
	if err != nil || discGen.IsError {
		t.Fatalf("unauthenticated beeftv_discover(generate) failed: err=%v res=%+v", err, discGen)
	}
	if !strings.Contains(toolText(discGen), `"connectionStatus":"catalog_only"`) {
		t.Fatalf("unexpected discover(generate) payload: %s", toolText(discGen))
	}

	// Workspace tools must still fail loudly with client_credentials_required (rewritten from legacy desktop_token_required).
	canvasRes, err := session.CallTool(ctx, &mcp.CallToolParams{Name: "canvas_get", Arguments: map[string]any{"canvasId": "c1"}})
	if err != nil {
		t.Fatalf("transport error: %v", err)
	}
	canvasText := toolText(canvasRes)
	if !canvasRes.IsError || !strings.Contains(canvasText, "client_credentials_required") || strings.Contains(canvasText, "desktop_token_required") || !strings.Contains(canvasText, "设置 → 外部工具 (MCP)") {
		t.Fatalf("expected rewritten client_credentials_required on canvas_get, got %s", canvasText)
	}

	// When connected, beeftv_discover reports connected:true.
	authedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/ops":
			_, _ = w.Write([]byte(`{"code":0,"data":{"ops":[{"id":"canvas.get","category":"canvas","summary":"读画布","readOnly":true,"params":{"type":"object"}}]}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/business/tools":
			_, _ = w.Write([]byte(`{"code":0,"data":{"tools":[]}}`))
		default:
			_, _ = w.Write([]byte(`{"code":0,"data":{"ok":true}}`))
		}
	}))
	defer authedServer.Close()
	if err := runtimeinfo.Write(dataDir, authedServer.URL, "", "v-connected"); err != nil {
		t.Fatal(err)
	}
	authedSession := connectDesktopDiscoveryMCP(t, ctx, dataDir)
	connectedDisc, err := authedSession.CallTool(ctx, &mcp.CallToolParams{Name: "beeftv_discover", Arguments: map[string]any{}})
	if err != nil || connectedDisc.IsError {
		t.Fatalf("connected beeftv_discover failed: err=%v res=%+v", err, connectedDisc)
	}
	if !strings.Contains(toolText(connectedDisc), `"connectionStatus":"connected"`) || !strings.Contains(toolText(connectedDisc), `"connected":true`) {
		t.Fatalf("expected connected status in discover summary, got %s", toolText(connectedDisc))
	}

	// Missing/empty BEEFTV_CLIENT_TOKEN_FILE without BEEFTV_CLIENT_ID is unauthenticated per resolveClientToken semantics.
	t.Setenv("BEEFTV_CLIENT_ID", "")
	t.Setenv("BEEFTV_CLIENT_TOKEN", "")
	t.Setenv("BEEFTV_OWNER_TOKEN", "")
	t.Setenv("BEEFTV_DESKTOP_TOKEN", "")
	t.Setenv("BEEFTV_CLIENT_TOKEN_FILE", home+"/does-not-exist.token")
	cNoID, err := newClient()
	if err != nil {
		t.Fatal(err)
	}
	if cNoID.hasAuthCredentials() {
		t.Fatal("missing token file without client ID must not count as configured credentials")
	}
}
