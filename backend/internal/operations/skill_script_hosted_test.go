package operations_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/skills"
)

func TestSkillScriptRunBlockedInHostedModeAndAllowedInDesktopMode(t *testing.T) {
	h := newHarness(t)

	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)
	for name, content := range map[string]string{
		"SKILL.md":         "---\nname: 托管脚本测试\ndescription: 验证 hosted 模式禁止执行技能脚本\n---\n运行 scripts/hello.js",
		"scripts/hello.js": "console.log('hi');",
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
	req := httptest.NewRequest(http.MethodPost, "/skills/install", &formBuf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	_ = req.ParseMultipartForm(10 << 20)
	defer req.MultipartForm.RemoveAll()

	installed, err := h.service.SkillsDomain().InstallSkillUpload(h.userID, "zip", req.MultipartForm.File["file"][0], skills.SkillInstallRequest{IsPrivate: true})
	if err != nil {
		t.Fatal(err)
	}
	pin := skills.Pin{SkillID: installed.SkillID, VersionID: installed.VersionID, ContentHash: installed.ContentHash}.Identity()

	const turnID = "1111222233334444"
	if _, err := h.service.BeginAssistantTurn(h.userID, h.canvasID, turnID, app.AssistantTurnInput{SkillPins: []skills.Pin{pin}}); err != nil {
		t.Fatal(err)
	}
	caller := operations.AssistantCaller(&agentops.AssistantScope{
		PermissionMode: "canvas",
		CanvasID:       h.canvasID,
		SkillPins:      map[skills.Pin]bool{pin: true},
	}, false)
	params, err := json.Marshal(map[string]any{
		"canvasId":    h.canvasID,
		"skillId":     pin.SkillID,
		"versionId":   pin.VersionID,
		"contentHash": pin.ContentHash,
		"scriptPath":  "scripts/hello.js",
	})
	if err != nil {
		t.Fatal(err)
	}

	// 1. Hosted mode: hidden from capability discovery AND execution fails closed with hosted_mode_disabled.
	hostedReg := operations.NewRegistry(h.service, operations.NewStore(h.service.Database()))
	operations.RegisterDefaultOps(hostedReg)
	hostedReg.SetHostedMode(true)

	for _, desc := range hostedReg.List(caller) {
		if desc.ID == "skill.script.run" {
			t.Fatal("skill.script.run must not be advertised in hosted mode")
		}
	}
	if _, execErr := hostedReg.Execute(operations.Request{
		Context:      context.Background(),
		Op:           "skill.script.run",
		OpID:         "hosted-script-1",
		UserID:       h.userID,
		Caller:       caller,
		TurnID:       turnID,
		TurnCanvasID: h.canvasID,
		Params:       params,
	}); execErr == nil {
		t.Fatal("expected skill.script.run to fail in hosted mode")
	} else {
		got := opErr(t, execErr)
		if got.Code != operations.CodeUnsupported || got.Reason != "hosted_mode_disabled" {
			t.Fatalf("hosted skill.script.run error = (%s, %s), want (unsupported, hosted_mode_disabled)", got.Code, got.Reason)
		}
		if status := operations.HTTPStatus(got.Code); status != http.StatusForbidden {
			t.Fatalf("hosted skill.script.run HTTP status = %d, want 403", status)
		}
	}

	// 2. Desktop / non-hosted mode: still advertised and returns confirmation proposal as before.
	desktopReg := operations.NewRegistry(h.service, operations.NewStore(h.service.Database()))
	operations.RegisterDefaultOps(desktopReg)

	foundScriptOp := false
	for _, desc := range desktopReg.List(caller) {
		if desc.ID == "skill.script.run" {
			foundScriptOp = true
			break
		}
	}
	if !foundScriptOp {
		t.Fatal("skill.script.run must remain advertised in desktop mode")
	}
	desktopRes, execErr := desktopReg.Execute(operations.Request{
		Context:      context.Background(),
		Op:           "skill.script.run",
		OpID:         "desktop-script-1",
		UserID:       h.userID,
		Caller:       caller,
		TurnID:       turnID,
		TurnCanvasID: h.canvasID,
		Params:       params,
	})
	if execErr != nil {
		t.Fatalf("desktop skill.script.run unexpectedly failed: %v", execErr)
	}
	body, ok := desktopRes.Result.(map[string]any)
	if !ok || body["status"] != "requires_confirmation" {
		t.Fatalf("desktop skill.script.run result = %#v, want status=requires_confirmation", desktopRes.Result)
	}
}
