package operations_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"infinite-canvas/backend/internal/detachedexec"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/repository"
	"infinite-canvas/backend/internal/skills"
)

func TestOperationsDetachedExecHelperProcess(t *testing.T) {
	if os.Getenv("BEEFTV_OPS_DETACHED_HELPER") != "1" {
		return
	}
	for i, arg := range os.Args {
		if arg == "--" && i+1 < len(os.Args) {
			if done, err := detachedexec.HandleHelperCommand(os.Args[i+1:]); done {
				if err != nil {
					fmt.Fprintln(os.Stderr, err)
					os.Exit(1)
				}
				os.Exit(0)
			}
		}
	}
	os.Exit(2)
}

func useOperationsDetachedHelper(t *testing.T) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	detachedexec.SetHelperCommand(exe, []string{"-test.run=^TestOperationsDetachedExecHelperProcess$", "--", detachedexec.HelperFlag}, []string{"BEEFTV_OPS_DETACHED_HELPER=1"})
	t.Cleanup(func() { detachedexec.SetHelperCommand("", nil, nil) })
}

func TestSkillScriptRunSurvivesProcessRestartWithoutLockoutOrDuplicateExecution(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix detached test")
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not on PATH")
	}
	useOperationsDetachedHelper(t)

	dir := t.TempDir()
	db, err := gorm.Open(sqlite.Open(filepath.Join(dir, "ops-detached-script.sqlite")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Skill{}, &model.SkillVersion{}, &model.SkillFile{}, &model.UserSkillState{}, &model.SystemSetting{}, &model.AgentOpRecord{}, &model.AssistantTurn{}); err != nil {
		t.Fatal(err)
	}
	rawDB, _ := db.DB()
	t.Cleanup(func() { _ = rawDB.Close() })

	if err := operations.SetSkillScriptAutoRun(db, true); err != nil {
		t.Fatal(err)
	}

	counterFile := filepath.Join(dir, "starts.log")
	skillSvc := skills.New(repository.New(db), dir, nil)
	scriptBody := fmt.Sprintf(`
const fs = require('fs');
const path = require('path');
fs.appendFileSync(%q, 'start\n');
console.log('step-1');
setTimeout(() => {
  console.log('step-2');
  if (process.env.BEEFTV_OUTPUT_DIR) {
    fs.writeFileSync(path.join(process.env.BEEFTV_OUTPUT_DIR, 'result.txt'), 'ok-from-detached');
  }
  console.log('step-3');
}, 450);
`, counterFile)

	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)
	for name, content := range map[string]string{
		"SKILL.md":       "---\nname: 脱壳续接测试\ndescription: 验证脚本跨重启续接\n---\n运行 scripts/slow.js",
		"scripts/slow.js": scriptBody,
	} {
		f, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.WriteString(f, content)
	}
	_ = zw.Close()

	var formBuf bytes.Buffer
	mw := multipart.NewWriter(&formBuf)
	fw, _ := mw.CreateFormFile("file", "skill.zip")
	_, _ = fw.Write(zipBuf.Bytes())
	_ = mw.Close()
	httpReq := httptest.NewRequest("POST", "/skills/install", &formBuf)
	httpReq.Header.Set("Content-Type", mw.FormDataContentType())
	_ = httpReq.ParseMultipartForm(10 << 20)
	defer httpReq.MultipartForm.RemoveAll()

	installed, err := skillSvc.InstallSkillUpload("owner", "zip", httpReq.MultipartForm.File["file"][0], skills.SkillInstallRequest{IsPrivate: true})
	if err != nil {
		t.Fatal(err)
	}
	pin := skills.Pin{SkillID: installed.SkillID, VersionID: installed.VersionID, ContentHash: installed.ContentHash}

	opID := "op-script-restart-1"
	payloadHash := operations.PayloadHash("skill.script.run", []byte(`{"scriptPath":"scripts/slow.js"}`))
	runFn := func(ctx context.Context) func(tx *gorm.DB) ([]byte, error) {
		return func(tx *gorm.DB) ([]byte, error) {
			out, runErr := operations.ProposeOrRunSkillScript(ctx, db, skillSvc, "owner", "turn-1", skills.ScriptRunRequest{
				CanvasID:              "canvas-1",
				SessionID:             "durable:33333333-3333-3333-3333-333333333333",
				TurnID:                "turn-1",
				DetachKey:             opID,
				Pin:                   pin,
				ScriptPath:            "scripts/slow.js",
				TimeoutSec:            20,
				UseWorkspaceOutputDir: true,
			})
			if runErr != nil {
				return nil, runErr
			}
			return json.Marshal(out)
		}
	}

	// Process #1 starts the script and detaches mid-run (simulating restart/upgrade).
	store1 := operations.NewStore(db)
	ctx1, cancel1 := context.WithTimeout(context.Background(), 150*time.Millisecond)
	_, err = store1.Run(ctx1, operations.RunRequest{
		UserID:      "owner",
		OpID:        opID,
		Op:          "skill.script.run",
		PayloadHash: payloadHash,
	}, runFn(ctx1))
	cancel1()
	if !errors.Is(err, detachedexec.ErrDetached) {
		t.Fatalf("process 1 expected ErrDetached, got: %v", err)
	}

	// Process #2 (fresh Store simulating restarted Go backend) replays the SAME opId immediately.
	// Must NOT hit 45-minute operation_in_progress lockout; must re-attach and collect complete result.
	store2 := operations.NewStore(db)
	outcome, err := store2.Run(context.Background(), operations.RunRequest{
		UserID:      "owner",
		OpID:        opID,
		Op:          "skill.script.run",
		PayloadHash: payloadHash,
	}, runFn(context.Background()))
	if err != nil {
		t.Fatalf("process 2 re-attach failed: %v", err)
	}
	if outcome.Replayed {
		t.Fatal("process 2 should complete the in-flight detached run rather than reading a prior succeeded receipt")
	}

	var parsed struct {
		Status string                  `json:"status"`
		Result *skills.ScriptRunResult `json:"result"`
	}
	if err := json.Unmarshal(outcome.Result, &parsed); err != nil {
		t.Fatalf("unmarshal outcome: %v", err)
	}
	if parsed.Status != "completed" || parsed.Result == nil || parsed.Result.ExitCode != 0 {
		t.Fatalf("unexpected script result: %+v", parsed)
	}
	if !strings.Contains(parsed.Result.Stdout, "step-1") || !strings.Contains(parsed.Result.Stdout, "step-3") {
		t.Fatalf("stdout missing steps after restart: %q", parsed.Result.Stdout)
	}
	if len(parsed.Result.OutputFiles) != 1 || parsed.Result.OutputFiles[0].Path != "result.txt" {
		t.Fatalf("expected result.txt output file after restart, got %+v", parsed.Result.OutputFiles)
	}

	startsRaw, err := os.ReadFile(counterFile)
	if err != nil {
		t.Fatalf("read counterFile: %v", err)
	}
	if got := len(strings.Fields(string(startsRaw))); got != 1 {
		t.Fatalf("script started %d times, want 1", got)
	}

	// Process #3 replaying the same opId gets the committed receipt without re-running.
	store3 := operations.NewStore(db)
	replayed, err := store3.Run(context.Background(), operations.RunRequest{
		UserID:      "owner",
		OpID:        opID,
		Op:          "skill.script.run",
		PayloadHash: payloadHash,
	}, runFn(context.Background()))
	if err != nil {
		t.Fatalf("process 3 replay failed: %v", err)
	}
	if !replayed.Replayed {
		t.Fatal("expected Replayed=true on third call after commit")
	}
}

func TestConfirmScriptProposalReconcilesCompletedDetachedRunAfterRestart(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix detached test")
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not on PATH")
	}
	useOperationsDetachedHelper(t)

	dir := t.TempDir()
	db, err := gorm.Open(sqlite.Open(filepath.Join(dir, "ops-confirm-reconcile.sqlite")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Skill{}, &model.SkillVersion{}, &model.SkillFile{}, &model.UserSkillState{}, &model.SystemSetting{}, &model.AgentOpRecord{}, &model.AssistantTurn{}); err != nil {
		t.Fatal(err)
	}
	rawDB, _ := db.DB()
	t.Cleanup(func() { _ = rawDB.Close() })

	counterFile := filepath.Join(dir, "confirm-starts.log")
	skillSvc := skills.New(repository.New(db), dir, nil)
	scriptBody := fmt.Sprintf(`
const fs = require('fs');
fs.appendFileSync(%q, 'start\n');
setTimeout(() => { console.log('confirmed-finished'); }, 350);
`, counterFile)

	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)
	for name, content := range map[string]string{
		"SKILL.md":       "---\nname: 手动确认脱壳测试\ndescription: 验证确认运行跨重启自动核销\n---\n运行 scripts/job.js",
		"scripts/job.js": scriptBody,
	} {
		f, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.WriteString(f, content)
	}
	_ = zw.Close()

	var formBuf bytes.Buffer
	mw := multipart.NewWriter(&formBuf)
	fw, _ := mw.CreateFormFile("file", "skill.zip")
	_, _ = fw.Write(zipBuf.Bytes())
	_ = mw.Close()
	httpReq := httptest.NewRequest("POST", "/skills/install", &formBuf)
	httpReq.Header.Set("Content-Type", mw.FormDataContentType())
	_ = httpReq.ParseMultipartForm(10 << 20)
	defer httpReq.MultipartForm.RemoveAll()

	installed, err := skillSvc.InstallSkillUpload("owner", "zip", httpReq.MultipartForm.File["file"][0], skills.SkillInstallRequest{IsPrivate: true})
	if err != nil {
		t.Fatal(err)
	}
	pin := skills.Pin{SkillID: installed.SkillID, VersionID: installed.VersionID, ContentHash: installed.ContentHash}

	// Default mode (auto-run off): propose returns pending proposal with canonical DetachKey.
	out, err := operations.ProposeOrRunSkillScript(context.Background(), db, skillSvc, "owner", "turn-confirm-1", skills.ScriptRunRequest{
		CanvasID:   "canvas-1",
		SessionID:  "durable:55555555-5555-5555-5555-555555555555",
		TurnID:     "turn-confirm-1",
		DetachKey:  "op-confirm-1",
		Pin:        pin,
		ScriptPath: "scripts/job.js",
		TimeoutSec: 15,
	})
	if err != nil {
		t.Fatal(err)
	}
	proposal := out.(map[string]any)["proposal"].(operations.SkillScriptProposal)
	if proposal.DetachKey != "op:op-confirm-1" {
		t.Fatalf("expected canonical DetachKey op:op-confirm-1, got %q", proposal.DetachKey)
	}

	// User clicks Run, then client/app restarts mid-script.
	ctx1, cancel1 := context.WithTimeout(context.Background(), 120*time.Millisecond)
	_, _, err = operations.ConfirmSkillScriptProposal(ctx1, db, skillSvc, "owner", "turn-confirm-1", proposal.ProposalID, "canvas-1", false)
	cancel1()
	if !errors.Is(err, detachedexec.ErrDetached) {
		t.Fatalf("expected ErrDetached, got %v", err)
	}

	// Wait for the detached script to finish while BeefTV is "restarting".
	time.Sleep(500 * time.Millisecond)

	// Reconcile on restart: finalizes the running proposal without re-running!
	loaded, err := operations.LookupSkillScriptProposal(db, "owner", proposal.ProposalID)
	if err != nil || loaded == nil {
		t.Fatalf("lookup proposal failed: %v", err)
	}
	if !operations.ReconcileDetachedSkillProposal(db, dir, "owner", loaded) {
		t.Fatal("expected ReconcileDetachedSkillProposal to finalize completed detached run")
	}
	if loaded.Status != "completed" || loaded.Result == nil || !strings.Contains(loaded.Result.Stdout, "confirmed-finished") {
		t.Fatalf("unexpected reconciled proposal: %+v", loaded)
	}
	startsRaw, err := os.ReadFile(counterFile)
	if err != nil {
		t.Fatal(err)
	}
	if got := len(strings.Fields(string(startsRaw))); got != 1 {
		t.Fatalf("script started %d times, want 1", got)
	}
}

func TestReconcileBeforeOpReplayDoesNotDuplicateAutoRun(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix detached test")
	}
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not available")
	}
	useOperationsDetachedHelper(t)

	dir := t.TempDir()
	db, err := gorm.Open(sqlite.Open(filepath.Join(dir, "test.db")), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Skill{}, &model.SkillVersion{}, &model.SkillFile{}, &model.UserSkillState{}, &model.SystemSetting{}, &model.AgentOpRecord{}, &model.AssistantTurn{}); err != nil {
		t.Fatal(err)
	}
	rawDB, _ := db.DB()
	t.Cleanup(func() { _ = rawDB.Close() })
	if err := operations.SetSkillScriptAutoRun(db, true); err != nil {
		t.Fatal(err)
	}

	skillSvc := skills.New(repository.New(db), dir, nil)
	counterFile := filepath.Join(dir, "starts.log")
	scriptBody := fmt.Sprintf(`
const fs = require('fs');
fs.appendFileSync(%q, 'start\n');
setTimeout(() => {
  console.log('reconciled-before-replay');
}, 300);
`, counterFile)

	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)
	for name, content := range map[string]string{
		"SKILL.md":       "---\nname: 核销先于重放防重测试\ndescription: 验证历史核销先于Op重放不重复执行\n---\n运行 scripts/job.js",
		"scripts/job.js": scriptBody,
	} {
		f, _ := zw.Create(name)
		_, _ = io.WriteString(f, content)
	}
	_ = zw.Close()

	var formBuf bytes.Buffer
	mw := multipart.NewWriter(&formBuf)
	fw, _ := mw.CreateFormFile("file", "skill.zip")
	_, _ = fw.Write(zipBuf.Bytes())
	_ = mw.Close()
	httpReq := httptest.NewRequest("POST", "/skills/install", &formBuf)
	httpReq.Header.Set("Content-Type", mw.FormDataContentType())
	_ = httpReq.ParseMultipartForm(10 << 20)
	defer httpReq.MultipartForm.RemoveAll()

	installed, err := skillSvc.InstallSkillUpload("owner", "zip", httpReq.MultipartForm.File["file"][0], skills.SkillInstallRequest{IsPrivate: true})
	if err != nil {
		t.Fatal(err)
	}
	pin := skills.Pin{SkillID: installed.SkillID, VersionID: installed.VersionID, ContentHash: installed.ContentHash}
	opID := "op-reconcile-before-replay-1"
	payloadHash := operations.PayloadHash("skill.script.run", []byte(`{"scriptPath":"scripts/job.js"}`))
	runFn := func(ctx context.Context) func(tx *gorm.DB) ([]byte, error) {
		return func(tx *gorm.DB) ([]byte, error) {
			out, runErr := operations.ProposeOrRunSkillScript(ctx, db, skillSvc, "owner", "turn-rr-1", skills.ScriptRunRequest{
				CanvasID:   "canvas-1",
				SessionID:  "durable:66666666-6666-6666-6666-666666666666",
				TurnID:     "turn-rr-1",
				DetachKey:  opID,
				Pin:        pin,
				ScriptPath: "scripts/job.js",
				TimeoutSec: 15,
			})
			if runErr != nil {
				return nil, runErr
			}
			return json.Marshal(out)
		}
	}

	// Process #1 starts auto-run script and detaches mid-run.
	store1 := operations.NewStore(db)
	ctx1, cancel1 := context.WithTimeout(context.Background(), 100*time.Millisecond)
	_, err = store1.Run(ctx1, operations.RunRequest{
		UserID:      "owner",
		OpID:        opID,
		Op:          "skill.script.run",
		PayloadHash: payloadHash,
	}, runFn(ctx1))
	cancel1()
	if !errors.Is(err, detachedexec.ErrDetached) {
		t.Fatalf("expected ErrDetached, got %v", err)
	}

	// Detached script completes while app restarts.
	time.Sleep(500 * time.Millisecond)

	// UI loads turn history BEFORE Pi Durable replays opID -> reconciles proposal to completed.
	proposals, err := operations.ListTurnSkillScriptProposals(db, "owner", "canvas-1", "turn-rr-1")
	if err != nil {
		t.Fatal(err)
	}
	if len(proposals) != 1 {
		t.Fatalf("expected 1 proposal, got %d", len(proposals))
	}
	// Explicitly reconcile with dir (in production DefaultRoot provides dataDir).
	loaded, _ := operations.LookupSkillScriptProposal(db, "owner", proposals[0].ProposalID)
	if !operations.ReconcileDetachedSkillProposal(db, dir, "owner", loaded) {
		t.Fatal("expected ReconcileDetachedSkillProposal to finalize proposal")
	}

	// Now Pi Durable replays the SAME opID -> must return committed result without re-running!
	store2 := operations.NewStore(db)
	outcome, err := store2.Run(context.Background(), operations.RunRequest{
		UserID:      "owner",
		OpID:        opID,
		Op:          "skill.script.run",
		PayloadHash: payloadHash,
	}, runFn(context.Background()))
	if err != nil {
		t.Fatalf("replay after reconcile failed: %v", err)
	}
	var parsed struct {
		Status string                  `json:"status"`
		Result *skills.ScriptRunResult `json:"result"`
	}
	if err := json.Unmarshal(outcome.Result, &parsed); err != nil {
		t.Fatal(err)
	}
	if parsed.Status != "completed" || parsed.Result == nil || !strings.Contains(parsed.Result.Stdout, "reconciled-before-replay") {
		t.Fatalf("unexpected replayed result: %+v", parsed)
	}
	startsRaw, err := os.ReadFile(counterFile)
	if err != nil {
		t.Fatal(err)
	}
	if got := len(strings.Fields(string(startsRaw))); got != 1 {
		t.Fatalf("script started %d times after reconcile+replay, want 1", got)
	}
}
