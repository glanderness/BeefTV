package handler

import (
	"net/http"
	"path"
	"strings"

	"infinite-canvas/backend/internal/operations"

	"github.com/gin-gonic/gin"
)

// WebDisabledRouteReason classifies host-local / desktop-only routes that MUST fail
// closed with 403 `web_mode_disabled` in ProfileWeb.
func WebDisabledRouteReason(method, rawPath string) (string, bool) {
	clean := path.Clean("/" + strings.TrimSpace(rawPath))
	upperMethod := strings.ToUpper(strings.TrimSpace(method))

	switch {
	case clean == "/media" || strings.HasPrefix(clean, "/media/"):
		return "web_mode_disabled", true
	case clean == "/api/local-mounts" || strings.HasPrefix(clean, "/api/local-mounts/"):
		return "web_mode_disabled", true
	case strings.HasPrefix(clean, "/api/plugins/eagle/") ||
		clean == "/api/plugins/eagle" ||
		strings.HasPrefix(clean, "/api/plugins/beeftv-plugin-eagle-asset-connector/") ||
		clean == "/api/plugins/beeftv-plugin-eagle-asset-connector" ||
		strings.HasPrefix(clean, "/api/plugins/eagle-asset-connector/") ||
		clean == "/api/plugins/eagle-asset-connector":
		return "web_mode_disabled", true
	case clean == "/api/workspace/network-proxy" ||
		clean == "/api/workspace/settings" ||
		strings.HasPrefix(clean, "/api/workspace/settings/") ||
		clean == "/api/workspace/web-search-config" ||
		strings.HasPrefix(clean, "/api/workspace/web-search-config/") ||
		clean == "/api/cloud-sync" ||
		strings.HasPrefix(clean, "/api/cloud-sync/") ||
		clean == "/api/assistant/personalization" ||
		strings.HasPrefix(clean, "/api/assistant/personalization/") ||
		clean == "/api/assistant/settings" ||
		strings.HasPrefix(clean, "/api/assistant/settings/"):
		return "web_mode_disabled", true
	case clean == "/api/plugins" && upperMethod == http.MethodPost:
		return "web_mode_disabled", true
	case clean == "/api/plugins/install" || clean == "/api/plugins/partners/sync":
		return "web_mode_disabled", true
	case strings.HasPrefix(clean, "/api/plugins/") && (upperMethod == http.MethodDelete ||
		strings.HasSuffix(clean, "/update") ||
		strings.HasSuffix(clean, "/enable") ||
		strings.HasSuffix(clean, "/disable") ||
		strings.HasSuffix(clean, "/activation") ||
		strings.HasSuffix(clean, "/load-error")):
		return "web_mode_disabled", true
	case clean == "/api/skills/install" ||
		clean == "/api/skills/install/github" ||
		clean == "/api/skills/market/install" ||
		(strings.HasPrefix(clean, "/api/skills/") && strings.HasSuffix(clean, "/sync")) ||
		(!operations.IsWebSkillScriptSandboxEnabled() && strings.HasPrefix(clean, "/api/assistant/turns/") && strings.Contains(clean, "/script-proposals/") && strings.HasSuffix(clean, "/run")):
		return "web_mode_disabled", true
	case clean == "/api/ops/clients" ||
		clean == "/api/agent-clients" || strings.HasPrefix(clean, "/api/agent-clients/") ||
		clean == "/api/business/tools":
		return "web_mode_disabled", true
	case clean == "/api/assistant/host/config" ||
		clean == "/api/assistant/host/start" ||
		clean == "/api/assistant/host/stop" ||
		clean == "/api/assistant/host/restart" ||
		clean == "/api/assistant/mcp-servers" ||
		strings.HasPrefix(clean, "/api/assistant/mcp-servers/"):
		return "web_mode_disabled", true
	case clean == "/api/depth-captures":
		return "web_mode_disabled", true
	case clean == "/api/storage/cleanup-preview" ||
		clean == "/api/storage/cleanup" ||
		clean == "/api/resources/storage-usage" ||
		clean == "/api/resources/playback-cache" ||
		clean == "/api/resources/uploads" ||
		strings.HasPrefix(clean, "/api/resources/uploads/") ||
		(strings.HasPrefix(clean, "/api/resources/") && (strings.HasSuffix(clean, "/frames") || strings.HasSuffix(clean, "/crop"))):
		return "web_mode_disabled", true
	case clean == "/api/workspace/model-config" ||
		strings.HasPrefix(clean, "/api/workspace/model-config/") ||
		clean == "/api/ai/custom" ||
		clean == "/api/ai/models" ||
		clean == "/api/ai/request-urls":
		return "web_mode_disabled", true
	case clean == "/api/beeftv/connection/start" ||
		clean == "/api/beeftv/connection/cancel" ||
		clean == "/api/beeftv/connection/disconnect" ||
		clean == "/api/beeftv/connection/open-wallet" ||
		clean == "/api/beeftv/connection/topup/close-window":
		return "web_mode_disabled", true
	case strings.HasPrefix(clean, "/api/diagnostics/"):
		return "web_mode_disabled", true
	default:
		return "", false
	}
}

// WebModeGuardMiddleware fails closed on all host-local routes with HTTP 403 `web_mode_disabled`.
func WebModeGuardMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if reason, blocked := WebDisabledRouteReason(c.Request.Method, c.Request.URL.Path); blocked {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
				"code":   http.StatusForbidden,
				"reason": reason,
				"msg":    "该本地主机能力在网页版中不可用",
			})
			return
		}
		c.Next()
	}
}
