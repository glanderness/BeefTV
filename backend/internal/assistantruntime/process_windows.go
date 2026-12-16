//go:build windows

package assistantruntime

import (
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

func ConfigureHostProcess(cmd *exec.Cmd) {
	// The host remains supervised through stdin and keeps its diagnostic handles,
	// but a GUI launch must not allocate or flash a separate Node/npm console window.
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: windows.CREATE_NO_WINDOW,
	}
}
