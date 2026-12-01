package handler

import (
	"crypto/subtle"
	"net"
	"net/http"
	"net/url"
	"path"
	"strconv"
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

func isCrossSiteFetch(r *http.Request) bool {
	return r != nil && strings.EqualFold(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")), "cross-site")
}

// isLoopbackOrTrustedHostedGateway preserves the exact loopback check for
// desktop and normal server profiles, and in ProfileHosted additionally admits
// requests authenticated by the trusted reverse proxy's constant-time shared
// secret with an absent or strictly allowlisted Origin (never cross-site).
func isLoopbackOrTrustedHostedGateway(r *http.Request, hosted *HostedModeConfig) bool {
	if hosted != nil && hosted.Enabled {
		if isCrossSiteFetch(r) {
			return false
		}
		if isTrustedHostedGatewayRequest(r, hosted) {
			return true
		}
		// Internal container loopback calls (e.g. agent-host -> Go backend) do
		// not carry foreign browser origins; reject any Origin outside the
		// explicit hosted allowlist so BEEFTV_ALLOWED_ORIGINS cannot weaken hosted mode.
		if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" && !isAllowedHostedOrigin(origin, hosted.AllowedOrigins) {
			return false
		}
		return isLoopbackRequest(r)
	}
	return isLoopbackRequest(r)
}

// isTrustedHostedGatewayRequest verifies that hosted mode is active, the
// X-Hosted-Gateway-Secret header matches the configured >=32-byte secret in
// constant time, Sec-Fetch-Site is not cross-site, and any browser Origin
// strictly matches HostedModeConfig.AllowedOrigins (never wildcard or Host fallback).
func isTrustedHostedGatewayRequest(r *http.Request, hosted *HostedModeConfig) bool {
	if r == nil || hosted == nil || !hosted.Enabled {
		return false
	}
	if isCrossSiteFetch(r) {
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
	return isAllowedHostedOrigin(origin, hosted.AllowedOrigins)
}

func isAllowedHostedOrigin(rawOrigin string, configured []string) bool {
	normalizedOrigin, ok := parseStrictOrigin(rawOrigin)
	if !ok {
		return false
	}
	explicit := collectStrictAllowedOrigins(configured)
	if len(explicit) == 0 {
		return false
	}
	_, matched := explicit[normalizedOrigin]
	return matched
}

func collectStrictAllowedOrigins(configured []string) map[string]struct{} {
	allowed := make(map[string]struct{}, len(configured))
	for _, item := range configured {
		if normalized, ok := parseStrictOrigin(item); ok {
			allowed[normalized] = struct{}{}
		}
	}
	return allowed
}

func parseStrictOrigin(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.Contains(trimmed, "*") || strings.ContainsAny(trimmed, "?#") {
		return "", false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" || parsed.User != nil || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", false
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", false
	}
	if strings.HasSuffix(parsed.Host, ":") {
		return "", false
	}
	hostname := strings.ToLower(parsed.Hostname())
	if hostname == "" || strings.ContainsAny(hostname, "* \t\r\n") {
		return "", false
	}
	port := parsed.Port()
	if port != "" {
		p, portErr := strconv.Atoi(port)
		if portErr != nil || p < 1 || p > 65535 {
			return "", false
		}
		if (scheme == "https" && p == 443) || (scheme == "http" && p == 80) {
			port = ""
		}
	}
	canonicalHost := hostname
	if strings.Contains(hostname, ":") {
		canonicalHost = "[" + hostname + "]"
	}
	if port != "" {
		canonicalHost = net.JoinHostPort(hostname, port)
	}
	return scheme + "://" + canonicalHost, true
}

func normalizeHostedRoutePath(rawPath string) string {
	trimmed := strings.TrimSpace(rawPath)
	if trimmed == "" {
		return ""
	}
	cleaned := strings.TrimRight(path.Clean("/"+trimmed), "/")
	if cleaned == "" {
		return "/"
	}
	return cleaned
}

// IsPublicHostedRoute identifies container health-probe routes that remain
// reachable without the reverse-proxy gateway secret in ProfileHosted.
func IsPublicHostedRoute(method, rawPath string) bool {
	upperMethod := strings.ToUpper(strings.TrimSpace(method))
	if upperMethod != http.MethodGet && upperMethod != http.MethodHead {
		return false
	}
	switch normalizeHostedRoutePath(rawPath) {
	case "/api/health", "/api/healthz", "/api/health/live", "/api/health/ready", "/api/health/startup":
		return true
	default:
		return false
	}
}

// HostedDisabledRouteReason identifies live host-local or platform-managed
// routes that must fail closed with HTTP 403 (reason=hosted_mode_disabled) in ProfileHosted.
func HostedDisabledRouteReason(method, rawPath string) (string, bool) {
	trimmed := normalizeHostedRoutePath(rawPath)
	if trimmed == "" {
		return "", false
	}
	upperMethod := strings.ToUpper(strings.TrimSpace(method))
	if hasPathPrefix(trimmed, "/api/network-proxy") || hasPathPrefix(trimmed, "/api/workspace/network-proxy") {
		return "托管模式不支持修改服务端网络代理设置", true
	}
	if hasPathPrefix(trimmed, "/api/eagle") ||
		hasPathPrefix(trimmed, "/api/plugins/eagle") ||
		hasPathPrefix(trimmed, "/api/plugins/beeftv-plugin-eagle-asset-connector") ||
		hasPathPrefix(trimmed, "/api/plugins/eagle-asset-connector") {
		return "托管模式不支持连接本机 Eagle 客户端", true
	}
	if isHostedDisabledPluginMutation(upperMethod, trimmed) {
		return "托管模式不支持上传、安装、更新或卸载插件包", true
	}
	if hasPathPrefix(trimmed, "/api/ops/clients") || hasPathPrefix(trimmed, "/api/agent-clients") {
		return "托管模式不支持本地外部 Agent 客户端登记与接入", true
	}
	if hasPathPrefix(trimmed, "/api/depth-captures") {
		return "托管模式不支持本机深度捕捉任务", true
	}
	if trimmed == "/api/beeftv/connection/start" ||
		trimmed == "/api/beeftv/connection/cancel" ||
		trimmed == "/api/beeftv/connection/disconnect" ||
		trimmed == "/api/beeftv/connection/open-wallet" ||
		hasPathPrefix(trimmed, "/api/beeftv/connection/topup") {
		return "托管模式由平台托管连接状态，不支持本机授权或钱包操作", true
	}
	if trimmed == "/api/assistant/host/config" ||
		trimmed == "/api/assistant/host/start" ||
		trimmed == "/api/assistant/host/stop" ||
		trimmed == "/api/assistant/host/restart" {
		return "托管模式不允许修改或手动控制内置助手宿主命令", true
	}
	if strings.HasPrefix(trimmed, "/api/assistant/turns/") &&
		strings.Contains(trimmed, "/script-proposals/") &&
		strings.HasSuffix(trimmed, "/run") {
		return "托管模式不支持运行技能脚本", true
	}
	return "", false
}

func isHostedDisabledPluginMutation(upperMethod, trimmedPath string) bool {
	switch upperMethod {
	case http.MethodPost:
		if trimmedPath == "/api/plugins" ||
			trimmedPath == "/api/plugins/install" ||
			trimmedPath == "/api/plugins/partners/sync" {
			return true
		}
		if strings.HasPrefix(trimmedPath, "/api/plugins/") && strings.HasSuffix(trimmedPath, "/update") {
			id := strings.TrimSuffix(strings.TrimPrefix(trimmedPath, "/api/plugins/"), "/update")
			return id != "" && !strings.Contains(id, "/")
		}
	case http.MethodDelete:
		if strings.HasPrefix(trimmedPath, "/api/plugins/") {
			id := strings.TrimPrefix(trimmedPath, "/api/plugins/")
			return id != "" && !strings.Contains(id, "/")
		}
	}
	return false
}

func hasPathPrefix(p, prefix string) bool {
	return p == prefix || strings.HasPrefix(p, prefix+"/")
}

// HostedModeGuardMiddleware enforces the unified hosted-mode security posture:
// 1) host-local/platform-managed disabled routes fail closed with 403 hosted_mode_disabled;
// 2) every /api/* route (except public health probes) that passes the upstream
//    CORS preflight layer requires either internal container loopback or a
//    trusted reverse-proxy request with valid constant-time
//    X-Hosted-Gateway-Secret, strict Origin allowlist match, and non-cross-site
//    Sec-Fetch-Site.
// In non-hosted profiles it is a no-op.
func HostedModeGuardMiddleware(hosted *HostedModeConfig) gin.HandlerFunc {
	return func(c *gin.Context) {
		if hosted == nil || !hosted.Enabled {
			c.Next()
			return
		}
		if msg, disabled := HostedDisabledRouteReason(c.Request.Method, c.Request.URL.Path); disabled {
			rejectHostedModeDisabled(c, msg)
			return
		}
		cleanPath := normalizeHostedRoutePath(c.Request.URL.Path)
		if hasPathPrefix(cleanPath, "/api") && !IsPublicHostedRoute(c.Request.Method, cleanPath) {
			if isCrossSiteFetch(c.Request) {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
					"code":   http.StatusForbidden,
					"reason": "forbidden",
					"msg":    "托管模式拒绝跨站请求",
				})
				return
			}
			if !isLoopbackOrTrustedHostedGateway(c.Request, hosted) {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
					"code":   http.StatusForbidden,
					"reason": "forbidden",
					"msg":    "托管模式要求通过受信任网关鉴权访问",
				})
				return
			}
		}
		c.Next()
	}
}
