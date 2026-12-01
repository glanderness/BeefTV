package handler

import (
	"crypto/subtle"
	"net"
	"net/http"
	"net/url"
	"path"
	"strings"

	"github.com/gin-gonic/gin"
)

const (
	// HostedGatewaySecretHeader is injected server-to-server by the trusted
	// hosted reverse proxy on the private network hop to a user's container.
	HostedGatewaySecretHeader = "X-Hosted-Gateway-Secret"

	// MinHostedGatewaySecretBytes enforces high-entropy gateway secrets in hosted mode.
	MinHostedGatewaySecretBytes = 32

	// HostedModeDisabledReason is the stable machine-readable reason returned
	// with HTTP 403 when a host-local desktop capability is invoked in hosted mode.
	HostedModeDisabledReason = "hosted_mode_disabled"
)

// HostedModeConfig carries the verified hosted-mode security posture from the
// composition root into request guards without relying on process globals.
type HostedModeConfig struct {
	Enabled        bool
	GatewaySecret  string
	AllowedOrigins []string
}

func hostedModeConfig(c *gin.Context) *HostedModeConfig {
	if c == nil {
		return nil
	}
	deps, ok := runtimeDependencies(c)
	if !ok {
		return nil
	}
	return deps.HostedMode
}

func isHostedMode(c *gin.Context) bool {
	cfg := hostedModeConfig(c)
	return cfg != nil && cfg.Enabled
}

func rejectHostedModeDisabled(c *gin.Context, message string) {
	if strings.TrimSpace(message) == "" {
		message = "该功能在托管网页版中已禁用"
	}
	c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
		"code":   http.StatusForbidden,
		"reason": HostedModeDisabledReason,
		"msg":    message,
	})
}

// isLoopbackOrTrustedHostedGateway preserves the exact loopback check for
// desktop and normal server profiles, and in ProfileHosted additionally admits
// requests authenticated by the trusted reverse proxy's constant-time shared
// secret with an absent or explicitly trusted Origin.
func isLoopbackOrTrustedHostedGateway(r *http.Request, hosted *HostedModeConfig) bool {
	if isLoopbackRequest(r) {
		return true
	}
	return isTrustedHostedGatewayRequest(r, hosted)
}

// isTrustedHostedGatewayRequest verifies that hosted mode is active, the
// X-Hosted-Gateway-Secret header matches the configured >=32-byte secret in
// constant time, and any browser Origin is explicitly trusted (never wildcard).
func isTrustedHostedGatewayRequest(r *http.Request, hosted *HostedModeConfig) bool {
	if r == nil || hosted == nil || !hosted.Enabled {
		return false
	}
	secret := strings.TrimSpace(hosted.GatewaySecret)
	if len(secret) < MinHostedGatewaySecretBytes {
		return false
	}
	got := r.Header.Get(HostedGatewaySecretHeader)
	if len(got) != len(secret) || subtle.ConstantTimeCompare([]byte(got), []byte(secret)) != 1 {
		return false
	}
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	return isAllowedHostedOrigin(r, origin, hosted.AllowedOrigins)
}

func isAllowedHostedOrigin(r *http.Request, rawOrigin string, configured []string) bool {
	normalizedOrigin, parsed, ok := parseNormalizedOrigin(rawOrigin)
	if !ok {
		return false
	}
	explicit := collectExplicitAllowedOrigins(configured)
	if len(explicit) > 0 {
		_, matched := explicit[normalizedOrigin]
		return matched
	}
	if proto := firstForwardedValue(r.Header.Get("X-Forwarded-Proto")); proto != "" {
		lowerProto := strings.ToLower(proto)
		if (lowerProto == "http" || lowerProto == "https") && parsed.Scheme != lowerProto {
			return false
		}
	}
	reqHost := effectiveHostedRequestHost(r)
	if reqHost == "" {
		return false
	}
	return normalizeHostForScheme(parsed.Host, parsed.Scheme) == normalizeHostForScheme(reqHost, parsed.Scheme)
}

func collectExplicitAllowedOrigins(configured []string) map[string]struct{} {
	allowed := make(map[string]struct{})
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" || trimmed == "*" {
			return
		}
		if normalized, _, ok := parseNormalizedOrigin(trimmed); ok {
			allowed[normalized] = struct{}{}
		}
	}
	for _, item := range configured {
		add(item)
	}
	for _, item := range allowedOrigins() {
		add(item)
	}
	return allowed
}

func parseNormalizedOrigin(raw string) (string, *url.URL, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "*" {
		return "", nil, false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", nil, false
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return "", nil, false
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", nil, false
	}
	host := normalizeHostForScheme(parsed.Host, scheme)
	if host == "" {
		return "", nil, false
	}
	parsed.Scheme = scheme
	parsed.Host = host
	return scheme + "://" + host, parsed, true
}

func effectiveHostedRequestHost(r *http.Request) string {
	if forwarded := firstForwardedValue(r.Header.Get("X-Forwarded-Host")); forwarded != "" {
		return forwarded
	}
	return strings.TrimSpace(r.Host)
}

func firstForwardedValue(raw string) string {
	first, _, _ := strings.Cut(raw, ",")
	return strings.TrimSpace(first)
}

func normalizeHostForScheme(host, scheme string) string {
	host = strings.ToLower(strings.TrimSpace(host))
	if host == "" {
		return ""
	}
	name, port, err := net.SplitHostPort(host)
	if err != nil {
		return strings.Trim(host, "[]")
	}
	name = strings.Trim(name, "[]")
	if name == "" {
		return ""
	}
	if (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
		return name
	}
	return net.JoinHostPort(name, port)
}

// HostedDisabledRouteReason identifies host-local desktop routes that must fail
// closed with HTTP 403 (reason=hosted_mode_disabled) in ProfileHosted.
func HostedDisabledRouteReason(rawPath string) (string, bool) {
	if strings.TrimSpace(rawPath) == "" {
		return "", false
	}
	trimmed := strings.TrimRight(path.Clean("/"+strings.TrimSpace(rawPath)), "/")
	if trimmed == "" {
		return "", false
	}
	if hasPathPrefix(trimmed, "/api/network-proxy") || hasPathPrefix(trimmed, "/api/workspace/network-proxy") {
		return "托管模式不支持修改服务端网络代理设置", true
	}
	if hasPathPrefix(trimmed, "/api/eagle") ||
		hasPathPrefix(trimmed, "/api/plugins/eagle") ||
		hasPathPrefix(trimmed, "/api/plugins/beeftv-plugin-eagle-asset-connector") ||
		hasPathPrefix(trimmed, "/api/plugins/eagle-asset-connector") {
		return "托管模式不支持连接本机 Eagle 客户端", true
	}
	if hasPathPrefix(trimmed, "/api/ops/clients") || hasPathPrefix(trimmed, "/api/agent-clients") {
		return "托管模式不支持本地外部 Agent 客户端登记与接入", true
	}
	if hasPathPrefix(trimmed, "/api/depth-captures") {
		return "托管模式不支持本机深度捕捉任务", true
	}
	if trimmed == "/api/beeftv/connection/open-wallet" ||
		hasPathPrefix(trimmed, "/api/open-external") ||
		hasPathPrefix(trimmed, "/api/reveal") ||
		hasPathPrefix(trimmed, "/api/desktop-update") ||
		hasPathPrefix(trimmed, "/api/storage-path") ||
		hasPathPrefix(trimmed, "/api/workspace/storage-path") {
		return "托管模式不支持本机桌面系统操作", true
	}
	if trimmed == "/api/assistant/host/config" ||
		trimmed == "/api/assistant/host/start" ||
		trimmed == "/api/assistant/host/stop" {
		return "托管模式不允许修改或手动控制内置助手宿主命令", true
	}
	if strings.HasPrefix(trimmed, "/api/assistant/turns/") &&
		strings.Contains(trimmed, "/script-proposals/") &&
		strings.HasSuffix(trimmed, "/run") {
		return "托管模式不支持运行技能脚本", true
	}
	return "", false
}

func hasPathPrefix(path, prefix string) bool {
	return path == prefix || strings.HasPrefix(path, prefix+"/")
}

// HostedModeGuardMiddleware blocks host-local routes in ProfileHosted with a
// consistent HTTP 403 hosted_mode_disabled response before any handler runs.
// In non-hosted profiles it is a no-op.
func HostedModeGuardMiddleware(hosted *HostedModeConfig) gin.HandlerFunc {
	return func(c *gin.Context) {
		if hosted == nil || !hosted.Enabled {
			c.Next()
			return
		}
		if msg, disabled := HostedDisabledRouteReason(c.Request.URL.Path); disabled {
			rejectHostedModeDisabled(c, msg)
			return
		}
		c.Next()
	}
}
