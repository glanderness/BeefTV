package pluginhost

import (
	"context"
	"strings"
	"testing"
)

func TestPluginHostFailsClosedInHostedMode(t *testing.T) {
	SetHostedMode(true)
	t.Cleanup(func() { SetHostedMode(false) })

	spawned := false
	h := &Host{
		resolve: func() (string, string, error) {
			spawned = true
			return "/bin/false", "plugin-host.mjs", nil
		},
	}
	err := h.Do(context.Background(), Call{
		Plugin:  "custom-js-plugin",
		Version: "1.0.0",
		Module:  "index.mjs",
		Method:  "submit",
	}, nil)
	if err == nil || !strings.Contains(err.Error(), "hosted_mode_disabled") {
		t.Fatalf("Host.Do in hosted mode = %v, want hosted_mode_disabled error", err)
	}
	if spawned {
		t.Fatal("pluginhost must not resolve or spawn node process in hosted mode")
	}
}
