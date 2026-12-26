package runtimeinfo

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"infinite-canvas/backend/internal/localipc"
)

func TestTerminatedWindowsProcessWithOpenHandleIsNotAlive(t *testing.T) {
	cmd := exec.Command(os.Args[0], "-test.run=^$")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	// Retaining a handle keeps the process object accessible after termination.
	held, err := os.FindProcess(cmd.Process.Pid)
	if err != nil {
		t.Fatal(err)
	}
	defer held.Release()
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if ProcessAlive(cmd.Process.Pid) {
		t.Fatal("terminated process with a retained handle reported alive")
	}
}

func TestWindowsProcessMatchesStartRejectsRecycledPIDCreatedAfterDescriptor(t *testing.T) {
	pid := os.Getpid()
	if !processMatchesStart(pid, time.Now().UTC()) {
		t.Fatal("current process should match a descriptor written after process creation")
	}
	if processMatchesStart(pid, time.Now().UTC().Add(-10*time.Minute)) {
		t.Fatal("process created minutes after descriptor timestamp was treated as original runtime")
	}
}

func TestWindowsWorkspacePipeAliveForPID(t *testing.T) {
	pid := os.Getpid()
	pipe := localipc.WorkspaceEndpoint(filepath.Join(t.TempDir(), "ws"))
	if pipe == "" {
		t.Skip("no default workspace pipe endpoint")
	}
	if workspacePipeAliveForPID(pipe, pid, "") {
		t.Fatal("non-existent pipe reported alive")
	}
	ln, err := localipc.Listen(pipe)
	if err != nil {
		t.Fatalf("localipc.Listen(%s): %v", pipe, err)
	}
	if !workspacePipeAliveForPID(pipe, pid, "") {
		_ = ln.Close()
		t.Fatalf("active workspace pipe %s for pid %d reported dead", pipe, pid)
	}
	if workspacePipeAliveForPID(pipe, pid+1, "") {
		_ = ln.Close()
		t.Fatalf("pipe PID mismatch must not report alive (pid=%s)", strconv.Itoa(pid+1))
	}
	if workspacePipeAliveForPID(pipe, pid, "000000000000dead") {
		_ = ln.Close()
		t.Fatal("pipe dataDirHash mismatch must not report alive")
	}
	if workspacePipeAliveForPID(`\\.\pipe\other-app-`+strconv.Itoa(pid), pid, "") {
		_ = ln.Close()
		t.Fatal("foreign pipe prefix must not report alive")
	}
	if err := ln.Close(); err != nil {
		t.Fatal(err)
	}
	if workspacePipeAliveForPID(pipe, pid, "") {
		t.Fatal("closed workspace pipe reported alive")
	}
}
