package operations

import (
	"strings"
	"sync/atomic"
)

var webModeEnabled atomic.Bool

// SetWebMode locks the operations registry into hosted ProfileWeb mode.
func SetWebMode(enabled bool) {
	webModeEnabled.Store(enabled)
}

// IsWebMode reports whether the operations registry is running under ProfileWeb.
func IsWebMode() bool {
	return webModeEnabled.Load()
}

// IsOpDisabledInWebMode reports whether opID touches local-host disks, proxies,
// BYOK channel configs, third-party plugins, or arbitrary local scripts.
func IsOpDisabledInWebMode(opID string) bool {
	id := strings.ToLower(strings.TrimSpace(opID))
	switch {
	case strings.HasPrefix(id, "localmount."):
		return true
	case strings.HasPrefix(id, "plugin."):
		return true
	case id == "skill.script.run" || id == "skill.market.install" || id == "skill.github.install":
		return true
	case id == "workspace.diagnose" || id == "workspace.web_search.configure" || id == "workspace.settings.get" || id == "workspace.settings.update":
		return true
	case id == "canvas.timeline.export_draft" || id == "canvas.timeline.draft_targets":
		return true
	case strings.HasPrefix(id, "workspace.storage."):
		return true
	case strings.HasPrefix(id, "workspace.channel."):
		return true
	case strings.HasPrefix(id, "workspace.cloud_sync."):
		return true
	case strings.HasPrefix(id, "business."):
		return true
	default:
		return false
	}
}
