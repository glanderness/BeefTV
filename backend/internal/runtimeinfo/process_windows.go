package runtimeinfo

import (
	"errors"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"infinite-canvas/backend/internal/localipc"
)

const (
	processQueryLimitedInformation = 0x1000
	winStillActive                 = 259
	windowsWorkspacePipePrefix     = `\\.\pipe\beeftv-ws-`
)

var (
	runtimeKernel32DLL       = windows.NewLazySystemDLL("kernel32.dll")
	runtimeProcWaitNamedPipe = runtimeKernel32DLL.NewProc("WaitNamedPipeW")
)

func ProcessAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	// Signal(0) is unsupported on Windows. A terminated process can still have
	// an open handle, so FindProcess alone is not evidence that it is alive.
	handle, err := windows.OpenProcess(syscall.SYNCHRONIZE, false, uint32(pid))
	if err == nil {
		defer windows.CloseHandle(handle)
		status, waitErr := windows.WaitForSingleObject(handle, 0)
		return waitErr == nil && status == uint32(syscall.WAIT_TIMEOUT)
	}
	if !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
		return false
	}
	// Retry with limited query access when SYNCHRONIZE is denied by integrity level.
	limited, limitedErr := windows.OpenProcess(processQueryLimitedInformation, false, uint32(pid))
	if limitedErr != nil {
		return false
	}
	defer windows.CloseHandle(limited)
	var exitCode uint32
	if err := windows.GetExitCodeProcess(limited, &exitCode); err != nil {
		return false
	}
	return exitCode == winStillActive
}

func processStartMatchesHandle(handle windows.Handle, startedAt time.Time) bool {
	if startedAt.IsZero() {
		return true
	}
	var creation, exit, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(handle, &creation, &exit, &kernel, &user); err != nil {
		return true
	}
	createdAt := time.Unix(0, creation.Nanoseconds())
	return !createdAt.After(startedAt.Add(2 * time.Second))
}

func processMatchesStart(pid int, startedAt time.Time) bool {
	if pid <= 0 {
		return false
	}
	access := uint32(syscall.SYNCHRONIZE | processQueryLimitedInformation)
	handle, err := windows.OpenProcess(access, false, uint32(pid))
	if err == nil {
		defer windows.CloseHandle(handle)
		status, waitErr := windows.WaitForSingleObject(handle, 0)
		if waitErr != nil || status != uint32(syscall.WAIT_TIMEOUT) {
			return false
		}
		return processStartMatchesHandle(handle, startedAt)
	}
	if !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
		if startedAt.IsZero() {
			return ProcessAlive(pid)
		}
		return false
	}
	limited, limitedErr := windows.OpenProcess(processQueryLimitedInformation, false, uint32(pid))
	if limitedErr != nil {
		return false
	}
	defer windows.CloseHandle(limited)
	var exitCode uint32
	if err := windows.GetExitCodeProcess(limited, &exitCode); err != nil || exitCode != winStillActive {
		return false
	}
	return processStartMatchesHandle(limited, startedAt)
}

func processMatchesRuntime(info Info) bool {
	if processMatchesStart(info.PID, info.StartedAt) {
		return true
	}
	if info.PID <= 0 {
		return false
	}
	// Only fall back to the PID-bound workspace pipe probe when Windows denies
	// even limited query access (e.g. a medium-integrity CLI checking an
	// elevated desktop BeefTV instance of the same user).
	if !isProcessAccessDenied(info.PID) {
		return false
	}
	return workspacePipeAliveForPID(info.PipePath, info.PID)
}

func isProcessAccessDenied(pid int) bool {
	handle, err := windows.OpenProcess(processQueryLimitedInformation, false, uint32(pid))
	if err == nil {
		_ = windows.CloseHandle(handle)
		return false
	}
	return errors.Is(err, windows.ERROR_ACCESS_DENIED)
}

func workspacePipeAliveForPID(pipePath string, pid int) bool {
	if pid <= 0 {
		return false
	}
	trimmed := strings.TrimSpace(pipePath)
	if !localipc.ValidEndpoint(trimmed) {
		return false
	}
	lower := strings.ToLower(trimmed)
	if !strings.HasPrefix(lower, windowsWorkspacePipePrefix) {
		return false
	}
	if !strings.HasSuffix(lower, "-"+strconv.Itoa(pid)) {
		return false
	}
	namePtr, err := windows.UTF16PtrFromString(trimmed)
	if err != nil {
		return false
	}
	r1, _, callErr := runtimeProcWaitNamedPipe.Call(uintptr(unsafe.Pointer(namePtr)), 1)
	if r1 != 0 {
		return true
	}
	return errors.Is(callErr, windows.ERROR_SEM_TIMEOUT)
}
