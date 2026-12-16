package operations

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/diagnostics"
	"infinite-canvas/backend/internal/environment"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/supporttrace"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type stubDiagnosticsHost struct {
	report     environment.Report
	bundle     *diagnostics.Bundle
	exportErr  error
	lastUserID string
	lastReq    diagnostics.ExportRequest
	calls      int
}

func (s *stubDiagnosticsHost) CheckEnvironment(_ context.Context, _ bool) environment.Report {
	return s.report
}

func (s *stubDiagnosticsHost) Export(userID string, req diagnostics.ExportRequest) (*diagnostics.Bundle, error) {
	s.calls++
	s.lastUserID = userID
	s.lastReq = req
	if s.exportErr != nil {
		return nil, s.exportErr
	}
	return s.bundle, nil
}

type noopDiagnoseDomain struct{ Domain }
type noopDiagnoseBinder struct{}

func (noopDiagnoseBinder) BindDomain(*gorm.DB) Domain { return noopDiagnoseDomain{} }
func (noopDiagnoseBinder) VerifyOpenAssistantTurnInTx(*gorm.DB, string, string, string) error {
	return nil
}

func openDiagnoseTestRegistry(t *testing.T, host DiagnosticsHost) *Registry {
	t.Helper()
	db, err := gorm.Open(sqlite.Open("file:"+t.Name()+"?mode=memory&cache=shared"), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.AgentOpRecord{}, &model.AssistantTurn{}); err != nil {
		t.Fatal(err)
	}
	reg := NewRegistry(noopDiagnoseBinder{}, NewStore(db))
	RegisterDefaultOps(reg)
	if host != nil {
		reg.SetDiagnosticsHost(host)
	}
	return reg
}

func buildTestDiagnosticZip(t *testing.T, taskLines string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	now := time.Now().UTC()
	manifest := map[string]any{
		"schemaVersion":    diagnostics.SchemaVersion,
		"bundleId":         "DIAG_TEST",
		"generatedAt":      now,
		"redactionVersion": diagnostics.RedactionVersion,
		"timeRange": map[string]any{
			"from": now.Add(-24 * time.Hour),
			"to":   now,
		},
		"collectors": map[string]any{
			"tasks":            map[string]any{"status": "complete", "scope": "window", "records": 1},
			"canvasBindings":   map[string]any{"status": "complete", "scope": "window", "records": 0},
			"clientEvents":     map[string]any{"status": "complete", "scope": "window", "records": 0},
			"backendEvents":    map[string]any{"status": "complete", "scope": "window", "records": 0},
			"assistantTurns":   map[string]any{"status": "complete", "scope": "window", "records": 0},
			"assistantRuntime": map[string]any{"status": "complete", "scope": "window", "records": 0},
			"resources":        map[string]any{"status": "complete", "scope": "window", "records": 0},
		},
		"counts": map[string]any{},
	}
	manifestBytes, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{
		"manifest.json":                   manifestBytes,
		"backend/tasks.jsonl":             []byte(taskLines),
		"backend/canvas-bindings.jsonl":   nil,
		"client/events.jsonl":             nil,
		"backend/events.jsonl":            nil,
		"backend/assistant-turns.jsonl":   nil,
		"backend/assistant-runtime.jsonl": nil,
		"backend/resources.jsonl":         nil,
	}
	for name, body := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if len(body) > 0 {
			if _, err := w.Write(body); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

type allowReadScope struct{}

func (*allowReadScope) Allows(op *Op, _ json.RawMessage) error {
	if op != nil && op.ReadOnly {
		return nil
	}
	return PermissionDenied("read_only", "只读模式下禁止写操作")
}

func (*allowReadScope) Visible(op *Op) bool { return op != nil && op.ReadOnly }

func TestWorkspaceDiagnoseHealthyAndFaultFlows(t *testing.T) {
	// 1. Healthy environment + clean diagnostic bundle (including benign no_confirmed_failure) -> healthy=true, plain healthy summary.
	benignFindingLine := `{"id":"task-ok","taskType":"video","status":"completed"}` + "\n"
	healthyZip := buildTestDiagnosticZip(t, benignFindingLine)
	healthyHost := &stubDiagnosticsHost{
		report: environment.Report{
			OS:        "darwin",
			OSVersion: "15.0",
			Arch:      "arm64",
			Checks: []environment.Check{
				{ID: "storage-write", Title: "存储写入", Status: "pass", Detail: "ok"},
				{ID: "depth-model", Title: "可选深度模型", Status: "skipped", Detail: "not installed"},
			},
		},
		bundle: &diagnostics.Bundle{BundleID: "DIAG_OK", Data: healthyZip},
	}
	reg := openDiagnoseTestRegistry(t, healthyHost)
	roCaller := Caller{Kind: CallerAssistant, Scope: &allowReadScope{}, ReadOnly: true}

	out, err := reg.Execute(Request{
		UserID:       "u-1",
		Caller:       roCaller,
		TurnID:       "turn-ro",
		TurnCanvasID: "c-1",
		Op:           "workspace.diagnose",
		Params:       json.RawMessage(`{"hours": 12}`),
	})
	if err != nil {
		t.Fatalf("read-only assistant diagnose failed: %v", err)
	}
	res := out.Result.(map[string]any)
	if healthy, _ := res["healthy"].(bool); !healthy {
		t.Fatalf("expected healthy=true, got %+v", res)
	}
	if res["summary"] != "工作区运行环境正常，排查时间窗内未发现明确故障记录。" {
		t.Fatalf("expected clean healthy summary even with no_confirmed_failure finding, got %v", res["summary"])
	}
	if healthyHost.lastUserID != "u-1" || healthyHost.lastReq.ProjectID != "" {
		t.Fatalf("unexpected export request: user=%s req=%+v", healthyHost.lastUserID, healthyHost.lastReq)
	}

	// 2. Environment warning + confirmed failed task finding -> healthy=false + actionable recommendations.
	failedTaskLine := `{"id":"task-1","taskType":"video","status":"failed","error":"cert expired","failureDiagnostics":{"source":"local_render","stage":"ffmpeg","summary":"ffmpeg exited 1"}}` + "\n"
	faultZip := buildTestDiagnosticZip(t, failedTaskLine)
	faultHost := &stubDiagnosticsHost{
		report: environment.Report{
			OS:   "darwin",
			Arch: "arm64",
			Checks: []environment.Check{
				{ID: "storage-write", Title: "存储写入", Status: "pass", Detail: "ok"},
				{ID: "disk-space", Title: "磁盘剩余空间", Status: "warning", Detail: "可用空间不足 1 GB"},
				{ID: "media-tool", Title: "视频处理工具", Status: "warning", Detail: "缺少 ffmpeg"},
			},
		},
		bundle: &diagnostics.Bundle{BundleID: "DIAG_FAULT", Data: faultZip},
	}
	faultReg := openDiagnoseTestRegistry(t, faultHost)
	faultOut, err := faultReg.Execute(Request{
		UserID: "u-1",
		Caller: ExternalCaller(true),
		Op:     "workspace.diagnose",
		Params: json.RawMessage(`{"projectId":"proj-1","taskId":"task-1"}`),
	})
	if err != nil {
		t.Fatalf("diagnose fault run failed: %v", err)
	}
	faultRes := faultOut.Result.(map[string]any)
	if healthy, _ := faultRes["healthy"].(bool); healthy {
		t.Fatalf("expected healthy=false, got %+v", faultRes)
	}
	actions, _ := faultRes["recommendedActions"].([]any)
	if len(actions) < 3 {
		t.Fatalf("expected >= 3 deterministic recommendations for disk/ffmpeg/local_render, got %v", actions)
	}

	// 3. Export error degrades gracefully while preserving env checks.
	errHost := &stubDiagnosticsHost{
		report: environment.Report{
			OS:     "darwin",
			Arch:   "arm64",
			Checks: []environment.Check{{ID: "storage-write", Title: "存储写入", Status: "pass", Detail: "ok"}},
		},
		exportErr: errors.New("db busy"),
	}
	errReg := openDiagnoseTestRegistry(t, errHost)
	degradedOut, err := errReg.Execute(Request{
		UserID: "u-1",
		Caller: ManualCaller(true),
		Op:     "workspace.diagnose",
		Params: json.RawMessage(`{}`),
	})
	if err != nil {
		t.Fatalf("diagnose export error should degrade cleanly: %v", err)
	}
	degradedRes := degradedOut.Result.(map[string]any)
	if healthy, _ := degradedRes["healthy"].(bool); healthy {
		t.Fatalf("expected healthy=false when analysisWarning is present")
	}
	if degradedRes["analysisWarning"] != "db busy" {
		t.Fatalf("expected analysisWarning=db busy, got %v", degradedRes["analysisWarning"])
	}

	// 4. Invalid hours & unavailable host return proper operation errors.
	_, err = faultReg.Execute(Request{
		UserID: "u-1",
		Caller: ManualCaller(true),
		Op:     "workspace.diagnose",
		Params: json.RawMessage(`{"hours":999}`),
	})
	var opErr *Error
	if !errors.As(err, &opErr) || opErr.Code != CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument, got %v", err)
	}

	noHostReg := openDiagnoseTestRegistry(t, nil)
	_, err = noHostReg.Execute(Request{
		UserID: "u-1",
		Caller: ManualCaller(true),
		Op:     "workspace.diagnose",
		Params: json.RawMessage(`{}`),
	})
	if !errors.As(err, &opErr) || opErr.Code != CodeUnsupported {
		t.Fatalf("expected CodeUnsupported when host missing, got %v", err)
	}

	// 5. When >12 inconclusive findings precede a confirmed finding, confirmed findings sort first and survive truncation.
	var manyLines string
	for i := 0; i < 14; i++ {
		manyLines += `{"id":"task-inc-` + string(rune('a'+i)) + `","taskType":"image","status":"failed"}` + "\n"
	}
	manyLines += failedTaskLine
	prioZip := buildTestDiagnosticZip(t, manyLines)
	prioHost := &stubDiagnosticsHost{
		report: environment.Report{
			OS:     "darwin",
			Arch:   "arm64",
			Checks: []environment.Check{{ID: "storage-write", Title: "存储写入", Status: "pass", Detail: "ok"}},
		},
		bundle: &diagnostics.Bundle{BundleID: "DIAG_PRIO", Data: prioZip},
	}
	prioReg := openDiagnoseTestRegistry(t, prioHost)
	prioOut, err := prioReg.Execute(Request{
		UserID: "u-1",
		Caller: ManualCaller(true),
		Op:     "workspace.diagnose",
		Params: json.RawMessage(`{}`),
	})
	if err != nil {
		t.Fatalf("prioritization diagnose run failed: %v", err)
	}
	prioRes := prioOut.Result.(map[string]any)
	if healthy, _ := prioRes["healthy"].(bool); healthy {
		t.Fatalf("expected healthy=false with confirmed finding")
	}
	prioFindings, _ := prioRes["findings"].([]any)
	if len(prioFindings) != maxDiagnoseFindings {
		t.Fatalf("expected capped %d findings, got %d", maxDiagnoseFindings, len(prioFindings))
	}
	firstFinding, _ := prioFindings[0].(map[string]any)
	if firstFinding["status"] != "confirmed" {
		t.Fatalf("expected confirmed finding sorted first before cap, got %+v", firstFinding)
	}

	// 6. Real diagnostics.Service.Export on a clean store emits clientEvents:partial /
	//    bootLog:unavailable / updateLog:unavailable; healthy summary must stay clean.
	realDiag := diagnostics.New(diagnostics.Dependencies{
		DataDir:           t.TempDir(),
		Store:             stubDiagStore{},
		TraceSource:       stubTraceSource{},
		AssistantEvidence: stubAssistantEvidence{},
		Config:            stubModelConfig{},
	})
	realHost := &realExportDiagHost{
		report: environment.Report{
			OS:     "darwin",
			Arch:   "arm64",
			Checks: []environment.Check{{ID: "storage-write", Title: "存储写入", Status: "pass", Detail: "ok"}},
		},
		svc: realDiag,
	}
	realReg := openDiagnoseTestRegistry(t, realHost)
	realOut, err := realReg.Execute(Request{
		UserID: "u-1",
		Caller: ManualCaller(true),
		Op:     "workspace.diagnose",
		Params: json.RawMessage(`{}`),
	})
	if err != nil {
		t.Fatalf("real diagnostics export run failed: %v", err)
	}
	realRes := realOut.Result.(map[string]any)
	if healthy, _ := realRes["healthy"].(bool); !healthy {
		t.Fatalf("expected healthy=true on clean real export, got %+v", realRes)
	}
	if summary, _ := realRes["summary"].(string); !strings.Contains(summary, "未发现明确故障记录") {
		t.Fatalf("expected clean healthy summary despite clientEvents:partial, got %q; findings=%+v", summary, realRes["findings"])
	}
	if isActionableInconclusiveFinding(diagnostics.Finding{
		Status:          "inconclusive",
		Reason:          "evidence_incomplete",
		MissingEvidence: []string{"clientEvents:partial", "tasks:truncated"},
	}) != true {
		t.Fatalf("expected tasks:truncated to stay actionable")
	}
	if !IsOpDisabledInWebMode("workspace.diagnose") {
		t.Fatalf("expected workspace.diagnose disabled in web mode")
	}
}

type realExportDiagHost struct {
	report environment.Report
	svc    *diagnostics.Service
}

func (r *realExportDiagHost) CheckEnvironment(_ context.Context, _ bool) environment.Report {
	return r.report
}

func (r *realExportDiagHost) Export(userID string, req diagnostics.ExportRequest) (*diagnostics.Bundle, error) {
	return r.svc.Export(userID, req)
}

type stubDiagStore struct{}

func (stubDiagStore) TaskForUser(string, string) (*model.Task, error) { return nil, nil }
func (stubDiagStore) DiagnosticTasks(string, time.Time, time.Time, string, string) ([]model.Task, error) {
	return nil, nil
}
func (stubDiagStore) DiagnosticTaskLogs(string, time.Time, time.Time, string, string) ([]model.TaskLog, error) {
	return nil, nil
}
func (stubDiagStore) DiagnosticAPICallLogs(string, time.Time, time.Time, string, string) ([]model.ApiCallLog, error) {
	return nil, nil
}
func (stubDiagStore) CanvasProjectForUser(string, string) (*model.CanvasProject, error) {
	return nil, nil
}
func (stubDiagStore) DiagnosticAssistantTurns(string, time.Time, time.Time, string, string) ([]model.AssistantTurn, error) {
	return nil, nil
}
func (stubDiagStore) DiagnosticResources(string, []string) ([]model.AssetRepresentation, []model.AssetVersion, []model.Resource, error) {
	return nil, nil, nil, nil
}

type stubTraceSource struct{}

func (stubTraceSource) Snapshot(string, time.Time, time.Time) (supporttrace.Snapshot, error) {
	return supporttrace.Snapshot{
		Coverage: supporttrace.Coverage{Status: "complete"},
	}, nil
}

type stubAssistantEvidence struct{}

func (stubAssistantEvidence) DiagnosticAssistantEvidence(string, time.Time, time.Time, []diagnostics.AssistantTurnEvidence) (diagnostics.AssistantEvidenceSnapshot, error) {
	return diagnostics.AssistantEvidenceSnapshot{
		Coverage: diagnostics.CollectorCoverage{Status: "complete"},
	}, nil
}

type stubModelConfig struct{}

func (stubModelConfig) ReadLocalModelConfig() ([]byte, error) {
	return []byte("{}"), nil
}
