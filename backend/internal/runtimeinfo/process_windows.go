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
		return false
	}
	createdAt := time.Unix(0, creation.Nanoseconds())
	return !createdAt.After(startedAt.Add(2 * time.Second))
}

func processMatchesStart(pid int, startedAt time.Time) bool {
	alive, _ := processMatchesStartWithAccess(pid, startedAt)
	return alive
}

func processMatchesStartWithAccess(pid int, startedAt time.Time) (alive bool, accessDenied bool) {
	if pid <= 0 {
		return false, false
	}
	access := uint32(syscall.SYNCHRONIZE | processQueryLimitedInformation)
	handle, err := windows.OpenProcess(access, false, uint32(pid))
	if err == nil {
		defer windows.CloseHandle(handle)
		status, waitErr := windows.WaitForSingleObject(handle, 0)
		if waitErr != nil || status != uint32(syscall.WAIT_TIMEOUT) {
			return false, false
		}
		return processStartMatchesHandle(handle, startedAt), false
	}
	if !errors.Is(err, windows.ERROR_ACCESS_DENIED) {
		if startedAt.IsZero() {
			return ProcessAlive(pid), false
		}
		return false, false
	}
	limited, limitedErr := windows.OpenProcess(processQueryLimitedInformation, false, uint32(pid))
	if limitedErr != nil {
		return false, errors.Is(limitedErr, windows.ERROR_ACCESS_DENIED)
	}
	defer windows.CloseHandle(limited)
	var exitCode uint32
	if err := windows.GetExitCodeProcess(limited, &exitCode); err != nil || exitCode != winStillActive {
		return false, false
	}
	return processStartMatchesHandle(limited, startedAt), false
}

func processMatchesRuntime(info Info) bool {
	alive, accessDenied := processMatchesStartWithAccess(info.PID, info.StartedAt)
	if alive {
		return true
	}
	if !accessDenied || info.PID <= 0 {
		return false
	}
	// Only fall back to the PID-bound workspace pipe probe when Windows denies
	// even limited query access (e.g. a medium-integrity CLI checking an
	// elevated desktop BeefTV instance of the same user).
	return workspacePipeAliveForPID(info.PipePath, info.PID, info.DataDirHash)
}

func workspacePipeAliveForPID(pipePath string, pid int, dataDirHash string) bool {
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
	if hash := strings.ToLower(strings.TrimSpace(dataDirHash)); len(hash) >= 12 {
		if !strings.HasPrefix(lower, windowsWorkspacePipePrefix+hash[:12]+"-") {
			return false
		}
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
