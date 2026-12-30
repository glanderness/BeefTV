package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"infinite-canvas/backend/internal/runtimeinfo"
	"infinite-canvas/backend/internal/securefile"
)

const (
	defaultMCPHTTPListen  = "127.0.0.1:18390"
	defaultMCPHTTPPath    = "/mcp"
	mcpHTTPTokenFileName  = "mcp-http.token"
	mcpHTTPTokenMinLen    = 16
	mcpHTTPSessionTimeout = 30 * time.Minute
	mcpHTTPMaxBodyBytes   = 4 << 20 // 4 MiB
)

type mcpHTTPConfig struct {
	ListenAddr       string
	Path             string
	TokenFile        string
	Token            string
	TokenSource      string
	TokenGenerated   bool
	MissingCredsHint bool
}

func normalizeMCPTransport(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "stdio":
		return "stdio", nil
	case "http", "streamable-http":
		return "http", nil
	default:
		return "", &cliError{
			code:   exitUsage,
			reason: "invalid_transport",
			msg:    "不支持的传输模式（仅支持 stdio 或 http）：" + raw,
		}
	}
}

func isLoopbackHost(host string) bool {
	trimmed := strings.Trim(strings.TrimSpace(host), "[]")
	if trimmed == "" {
		return false
	}
	if strings.EqualFold(trimmed, "localhost") {
		return true
	}
	ip, err := netip.ParseAddr(trimmed)
	if err != nil {
		return false
	}
	return ip.IsLoopback()
}

func validateLoopbackListenAddr(addr string) error {
	trimmed := strings.TrimSpace(addr)
	host, portStr, err := net.SplitHostPort(trimmed)
	if err != nil {
		return &cliError{
			code:   exitUsage,
			reason: "invalid_listen_addr",
			msg:    fmt.Sprintf("无效的监听地址 %q，示例：127.0.0.1:18390", addr),
		}
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 0 || port > 65535 {
		return &cliError{
			code:   exitUsage,
			reason: "invalid_listen_addr",
			msg:    fmt.Sprintf("无效的监听端口 %q，必须为 0 到 65535 的整数", portStr),
		}
	}
	if !isLoopbackHost(host) {
		return &cliError{
			code:   exitUsage,
			reason: "listen_not_loopback",
			msg:    "MCP HTTP 仅允许监听本机回环地址（127.0.0.1、::1 或 localhost）；如需远程访问请保持 127.0.0.1 并配合 Tailscale Serve / Cloudflare Tunnel 等 HTTPS 通道",
		}
	}
	return nil
}

func normalizeMCPHTTPPath(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return defaultMCPHTTPPath, nil
	}
	if !strings.HasPrefix(trimmed, "/") || strings.ContainsAny(trimmed, "?# \t\r\n") || strings.Contains(trimmed, "..") {
		return "", &cliError{
			code:   exitUsage,
			reason: "invalid_http_path",
			msg:    fmt.Sprintf("无效的 --http-path %q，必须以 / 开头且不能包含空白、查询串或 ..", raw),
		}
	}
	if len(trimmed) > 1 {
		trimmed = strings.TrimRight(trimmed, "/")
		if trimmed == "" {
			trimmed = "/"
		}
	}
	if trimmed == "/healthz" {
		return "", &cliError{
			code:   exitUsage,
			reason: "invalid_http_path",
			msg:    "--http-path 不能与健康检查路径 /healthz 冲突",
		}
	}
	return trimmed, nil
}

func validateMCPHTTPTokenValue(token, source string) error {
	if len(token) < mcpHTTPTokenMinLen {
		return &cliError{
			code:   exitUsage,
			reason: "invalid_http_token",
			msg:    fmt.Sprintf("%s 不能为空且长度至少为 %d 位", source, mcpHTTPTokenMinLen),
		}
	}
	if strings.ContainsAny(token, " \t\r\n") {
		return &cliError{
			code:   exitUsage,
			reason: "invalid_http_token",
			msg:    fmt.Sprintf("%s 内容不能包含空白字符", source),
		}
	}
	return nil
}

func verifyExplicitTokenFilePerm(path string) error {
	if runtime.GOOS == "windows" {
		return nil
	}
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	// Allow owner-only modes (e.g. 0600 or read-only 0400 secret mounts); reject group/other access.
	if info.Mode().Perm()&0o077 != 0 {
		return &cliError{
			code:   exitUsage,
			reason: "invalid_http_token",
			msg:    fmt.Sprintf("令牌文件 %s 权限过于宽松（%o），请收紧为仅当前用户可读（如 chmod 600 或 400）", path, info.Mode().Perm()),
		}
	}
	return nil
}

func readMCPHTTPTokenFile(path string, strictSecureFile bool) (string, error) {
	if strictSecureFile {
		if err := securefile.Verify(path); err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return "", err
			}
			return "", &cliError{
				code:   exitUsage,
				reason: "invalid_http_token",
				msg:    fmt.Sprintf("令牌文件 %s 权限不安全：%v", path, err),
			}
		}
	} else {
		if err := verifyExplicitTokenFilePerm(path); err != nil {
			return "", err
		}
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	token := strings.TrimSpace(string(raw))
	if err := validateMCPHTTPTokenValue(token, "令牌文件 "+path); err != nil {
		if strictSecureFile {
			return "", &cliError{
				code:   exitUsage,
				reason: "invalid_http_token",
				msg:    fmt.Sprintf("%s（若文件损坏或为空，可删除该文件后重新启动自动生成）", err.Error()),
			}
		}
		return "", err
	}
	return token, nil
}

func defaultMCPHTTPTokenDir() (string, error) {
	dataDir, err := runtimeinfo.DefaultDataDir()
	if err != nil {
		return "", err
	}
	if migrated, ok := runtimeinfo.ResolveMigratedDataDir(dataDir); ok {
		return migrated, nil
	}
	return dataDir, nil
}

// writeNewSecureTokenFile creates tokenPath atomically with no-clobber semantics
// so concurrent startups never observe an empty or half-written file. It hardens
// permissions via securefile.Protect/Verify before writing any secret bytes.
func writeNewSecureTokenFile(tokenPath, newToken string) (created bool, err error) {
	dir := filepath.Dir(tokenPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return false, &cliError{
			code:   exitInternal,
			reason: "http_token_dir_failed",
			msg:    fmt.Sprintf("无法创建数据目录 %s：%v", dir, err),
		}
	}
	tmp, err := os.CreateTemp(dir, ".mcp-http-token-*")
	if err != nil {
		return false, &cliError{
			code:   exitInternal,
			reason: "http_token_write_failed",
			msg:    fmt.Sprintf("无法创建临时令牌文件：%v", err),
		}
	}
	tmpName := tmp.Name()
	cleanupTmp := func() { _ = os.Remove(tmpName) }
	defer cleanupTmp()

	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return false, &cliError{
			code:   exitInternal,
			reason: "http_token_write_failed",
			msg:    fmt.Sprintf("无法收紧令牌文件权限：%v", err),
		}
	}
	if err := securefile.Protect(tmpName); err != nil {
		_ = tmp.Close()
		return false, &cliError{
			code:   exitInternal,
			reason: "http_token_write_failed",
			msg:    fmt.Sprintf("无法保护令牌文件访问权限：%v", err),
		}
	}
	if err := securefile.Verify(tmpName); err != nil {
		_ = tmp.Close()
		return false, &cliError{
			code:   exitInternal,
			reason: "http_token_write_failed",
			msg:    fmt.Sprintf("令牌文件权限校验失败：%v", err),
		}
	}
	if _, err := tmp.WriteString(newToken + "\n"); err != nil {
		_ = tmp.Close()
		return false, &cliError{
			code:   exitInternal,
			reason: "http_token_write_failed",
			msg:    fmt.Sprintf("无法写入令牌文件：%v", err),
		}
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return false, &cliError{
			code:   exitInternal,
			reason: "http_token_write_failed",
			msg:    fmt.Sprintf("无法同步令牌文件：%v", err),
		}
	}
	if err := tmp.Close(); err != nil {
		return false, &cliError{
			code:   exitInternal,
			reason: "http_token_write_failed",
			msg:    fmt.Sprintf("无法关闭令牌文件：%v", err),
		}
	}

	// Atomic no-clobber install: only succeeds if tokenPath does not exist yet.
	// Readers never observe a zero-byte or partial file.
	if err := os.Link(tmpName, tokenPath); err != nil {
		if errors.Is(err, os.ErrExist) {
			return false, os.ErrExist
		}
		return false, &cliError{
			code:   exitInternal,
			reason: "http_token_write_failed",
			msg:    fmt.Sprintf("无法保存令牌文件 %s：%v", tokenPath, err),
		}
	}
	if err := securefile.Verify(tokenPath); err != nil {
		_ = os.Remove(tokenPath)
		return false, &cliError{
			code:   exitInternal,
			reason: "http_token_write_failed",
			msg:    fmt.Sprintf("令牌文件安装后权限校验失败：%v", err),
		}
	}
	return true, nil
}

// resolveMCPHTTPToken loads the Bearer token for Streamable HTTP mode without
// accepting tokens on command-line flags (keeps secrets out of process lists).
// Precedence: explicit --http-token-file / BEEFTV_MCP_HTTP_TOKEN_FILE (fail
// closed, no env fallback) -> BEEFTV_MCP_HTTP_TOKEN -> auto-managed securefile
// at <dataDir>/mcp-http.token (follows migrated BEEFTV_DATA_DIR).
func resolveMCPHTTPToken(tokenFileFlag string) (token, source string, generated bool, err error) {
	if explicitFile := strings.TrimSpace(tokenFileFlag); explicitFile != "" {
		token, readErr := readMCPHTTPTokenFile(explicitFile, false)
		if readErr != nil {
			if _, ok := readErr.(*cliError); ok {
				return "", "", false, readErr
			}
			return "", "", false, &cliError{
				code:   exitUsage,
				reason: "invalid_http_token",
				msg:    fmt.Sprintf("无法读取令牌文件 %s：%v", explicitFile, readErr),
			}
		}
		return token, explicitFile, false, nil
	}

	if envToken := strings.TrimSpace(os.Getenv("BEEFTV_MCP_HTTP_TOKEN")); envToken != "" {
		if err := validateMCPHTTPTokenValue(envToken, "BEEFTV_MCP_HTTP_TOKEN"); err != nil {
			return "", "", false, err
		}
		return envToken, "环境变量 BEEFTV_MCP_HTTP_TOKEN", false, nil
	}

	dataDir, dirErr := defaultMCPHTTPTokenDir()
	if dirErr != nil {
		return "", "", false, &cliError{
			code:   exitInternal,
			reason: "http_token_dir_failed",
			msg:    fmt.Sprintf("无法定位 BeefTV 数据目录以保存 HTTP 令牌：%v", dirErr),
		}
	}
	tokenPath := filepath.Join(dataDir, mcpHTTPTokenFileName)
	existing, readErr := readMCPHTTPTokenFile(tokenPath, true)
	if readErr == nil {
		return existing, tokenPath, false, nil
	}
	if !errors.Is(readErr, os.ErrNotExist) {
		if _, ok := readErr.(*cliError); ok {
			return "", "", false, readErr
		}
		return "", "", false, &cliError{
			code:   exitUsage,
			reason: "invalid_http_token",
			msg:    fmt.Sprintf("无法读取令牌文件 %s：%v", tokenPath, readErr),
		}
	}

	var randomBytes [32]byte
	if _, randErr := rand.Read(randomBytes[:]); randErr != nil {
		return "", "", false, &cliError{
			code:   exitInternal,
			reason: "http_token_gen_failed",
			msg:    fmt.Sprintf("无法生成随机令牌：%v", randErr),
		}
	}
	newToken := base64.RawURLEncoding.EncodeToString(randomBytes[:])
	created, writeErr := writeNewSecureTokenFile(tokenPath, newToken)
	if errors.Is(writeErr, os.ErrExist) {
		// Another process atomically linked a complete file first.
		raced, raceErr := readMCPHTTPTokenFile(tokenPath, true)
		if raceErr != nil {
			if _, ok := raceErr.(*cliError); ok {
				return "", "", false, raceErr
			}
			return "", "", false, &cliError{
				code:   exitUsage,
				reason: "invalid_http_token",
				msg:    fmt.Sprintf("并发读取令牌文件 %s 失败：%v", tokenPath, raceErr),
			}
		}
		return raced, tokenPath, false, nil
	}
	if writeErr != nil {
		return "", "", false, writeErr
	}
	return newToken, tokenPath, created, nil
}

func prepareMCPHTTPConfig(listenFlag, httpPathFlag, tokenFileFlag string) (mcpHTTPConfig, error) {
	listenAddr := strings.TrimSpace(listenFlag)
	if listenAddr == "" {
		listenAddr = strings.TrimSpace(os.Getenv("BEEFTV_MCP_HTTP_LISTEN"))
	}
	if listenAddr == "" {
		listenAddr = defaultMCPHTTPListen
	}
	if err := validateLoopbackListenAddr(listenAddr); err != nil {
		return mcpHTTPConfig{}, err
	}
	httpPathRaw := strings.TrimSpace(httpPathFlag)
	if httpPathRaw == "" {
		httpPathRaw = strings.TrimSpace(os.Getenv("BEEFTV_MCP_HTTP_PATH"))
	}
	httpPath, err := normalizeMCPHTTPPath(httpPathRaw)
	if err != nil {
		return mcpHTTPConfig{}, err
	}
	tokenFile := strings.TrimSpace(tokenFileFlag)
	if tokenFile == "" {
		tokenFile = strings.TrimSpace(os.Getenv("BEEFTV_MCP_HTTP_TOKEN_FILE"))
	}
	token, tokenSource, generated, err := resolveMCPHTTPToken(tokenFile)
	if err != nil {
		return mcpHTTPConfig{}, err
	}
	return mcpHTTPConfig{
		ListenAddr:     listenAddr,
		Path:           httpPath,
		TokenFile:      tokenFile,
		Token:          token,
		TokenSource:    tokenSource,
		TokenGenerated: generated,
	}, nil
}

func writeJSONHTTP(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func newMCPHTTPHandler(server *mcp.Server, httpPath, token string) http.Handler {
	expectedHash := sha256.Sum256([]byte(token))

	// DisableLocalhostProtection is set because this listener binds strictly to
	// loopback, enforces mandatory constant-time Bearer token auth on every MCP
	// request, and validates Origin + Sec-Fetch-Site against browser CSRF / DNS
	// rebinding. Keeping the SDK's Host==loopback check would block same-host
	// HTTPS reverse proxies (Tailscale Serve, Cloudflare Tunnel, local Caddy/Nginx)
	// that forward their tailnet/public Host header.
	streamable := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server {
		return server
	}, &mcp.StreamableHTTPOptions{
		SessionTimeout:             mcpHTTPSessionTimeout,
		MaxRequestBodyBytes:        mcpHTTPMaxBodyBytes,
		DisableLocalhostProtection: true,
	})

	mcpAuthHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")

		if strings.EqualFold(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")), "cross-site") {
			writeJSONHTTP(w, http.StatusForbidden, map[string]string{
				"error":   "forbidden_origin",
				"message": "拒绝跨站浏览器请求",
			})
			return
		}
		if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
			parsed, err := url.Parse(origin)
			if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || !isLoopbackHost(parsed.Hostname()) {
				writeJSONHTTP(w, http.StatusForbidden, map[string]string{
					"error":   "forbidden_origin",
					"message": "拒绝非本机回环 Origin",
				})
				return
			}
		}

		scheme, presented, ok := strings.Cut(r.Header.Get("Authorization"), " ")
		if !ok || !strings.EqualFold(scheme, "bearer") || presented == "" ||
			strings.TrimSpace(presented) != presented || strings.ContainsAny(presented, " \t\r\n") {
			w.Header().Set("WWW-Authenticate", `Bearer realm="beeftv-mcp"`)
			writeJSONHTTP(w, http.StatusUnauthorized, map[string]string{
				"error":   "unauthorized",
				"message": "需要有效的 Authorization: Bearer 令牌",
			})
			return
		}
		presentedHash := sha256.Sum256([]byte(presented))
		if subtle.ConstantTimeCompare(presentedHash[:], expectedHash[:]) != 1 {
			w.Header().Set("WWW-Authenticate", `Bearer realm="beeftv-mcp"`)
			writeJSONHTTP(w, http.StatusUnauthorized, map[string]string{
				"error":   "unauthorized",
				"message": "需要有效的 Authorization: Bearer 令牌",
			})
			return
		}

		streamable.ServeHTTP(w, r)
	})

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/healthz":
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				w.Header().Set("Allow", "GET, HEAD")
				writeJSONHTTP(w, http.StatusMethodNotAllowed, map[string]string{
					"error":   "method_not_allowed",
					"message": "健康检查仅支持 GET / HEAD",
				})
				return
			}
			if r.Method == http.MethodHead {
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.WriteHeader(http.StatusOK)
				return
			}
			writeJSONHTTP(w, http.StatusOK, map[string]any{
				"ok":        true,
				"service":   "beeftv-mcp",
				"transport": "streamable-http",
			})
		case httpPath:
			mcpAuthHandler.ServeHTTP(w, r)
		default:
			http.NotFound(w, r)
		}
	})
}

func serveMCPHTTP(ctx context.Context, server *mcp.Server, cfg mcpHTTPConfig, statusLine string, onReady func(boundAddr string)) error {
	if err := validateLoopbackListenAddr(cfg.ListenAddr); err != nil {
		return err
	}
	httpPath, err := normalizeMCPHTTPPath(cfg.Path)
	if err != nil {
		return err
	}
	token, tokenSource, generated := cfg.Token, cfg.TokenSource, cfg.TokenGenerated
	if token == "" {
		token, tokenSource, generated, err = resolveMCPHTTPToken(cfg.TokenFile)
		if err != nil {
			return err
		}
	}

	ln, err := net.Listen("tcp", strings.TrimSpace(cfg.ListenAddr))
	if err != nil {
		hint := ""
		if strings.Contains(strings.ToLower(err.Error()), "address already in use") {
			hint = "（可通过 --listen 127.0.0.1:<其他端口> 更换端口）"
		}
		return &cliError{
			code:   exitTransportFailure,
			reason: "http_listen_failed",
			msg:    fmt.Sprintf("无法监听 %s：%v%s", cfg.ListenAddr, err, hint),
		}
	}
	boundAddr := ln.Addr().String()
	srv := &http.Server{
		Handler:           newMCPHTTPHandler(server, httpPath, token),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       0,
		WriteTimeout:      0, // Keep 0 so long task_wait/generation calls and SSE streams never time out prematurely.
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
		BaseContext:       func(net.Listener) context.Context { return ctx },
	}

	genNote := ""
	if generated {
		genNote = "，已自动生成并设为仅当前用户可读"
	}
	fmt.Fprintf(os.Stderr, "beeftv mcp serve (http): %s\n", statusLine)
	fmt.Fprintf(os.Stderr, "  MCP 端点: http://%s%s\n", boundAddr, httpPath)
	fmt.Fprintf(os.Stderr, "  健康检查: http://%s/healthz\n", boundAddr)
	fmt.Fprintf(os.Stderr, "  鉴权令牌: %s（请求头需带 Authorization: Bearer <token>%s）\n", tokenSource, genNote)
	if cfg.MissingCredsHint {
		fmt.Fprintf(os.Stderr, "  工作区凭据: 未检测到 BEEFTV_CLIENT_ID / BEEFTV_CLIENT_TOKEN_FILE（当前仅内置帮助与目录可用；如需操作画布，请先在桌面端「设置 → 外部工具 (MCP)」获取凭据并随启动传入）\n")
	}
	fmt.Fprintf(os.Stderr, "  付费护栏: 复用桌面端「设置 → 外部工具 (MCP)」的单次/每日限额与审批策略\n")

	if onReady != nil {
		onReady(boundAddr)
	}

	serveErrCh := make(chan error, 1)
	go func() {
		serveErrCh <- srv.Serve(ln)
	}()

	select {
	case err := <-serveErrCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			return &cliError{
				code:   exitTransportFailure,
				reason: "http_serve_failed",
				msg:    fmt.Sprintf("MCP HTTP 服务异常退出：%v", err),
			}
		}
		return nil
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil && !errors.Is(err, context.DeadlineExceeded) && !errors.Is(err, http.ErrServerClosed) {
			_ = srv.Close()
		} else if errors.Is(err, context.DeadlineExceeded) {
			_ = srv.Close()
		}
		<-serveErrCh
		return nil
	}
}
