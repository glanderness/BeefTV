//go:build windows

package plugins

import (
	"context"
	"testing"

	"golang.org/x/sys/windows"
)

func TestNpmInstallCommandHidesConsoleWindowOnWindows(t *testing.T) {
	cmd := npmInstallCommand(context.Background(), []string{"node.exe", "npm-cli.js"}, "beeftv-plugin-market", NpmMirrorRegistry, t.TempDir())
	if cmd.SysProcAttr == nil || !cmd.SysProcAttr.HideWindow || cmd.SysProcAttr.CreationFlags&windows.CREATE_NO_WINDOW == 0 {
		t.Fatalf("expected hidden CREATE_NO_WINDOW SysProcAttr on Windows npm command, got %#v", cmd.SysProcAttr)
	}
}
