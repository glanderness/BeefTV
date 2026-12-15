package app

import (
	"encoding/json"
	"testing"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/operations"
)

func TestProjectDramaOperationsEndToEnd(t *testing.T) {
	fx := newLockOrderFixture(t)
	caller := agentops.AssistantCaller(&agentops.AssistantScope{
		PermissionMode: assistantturns.PermissionCanvas,
		CanvasID:       fx.canvasID,
	}, false)

	// 1. project.drama.upsert
	p1, _ := json.Marshal(map[string]any{
		"name":        "暴雨夜反转短剧",
		"aspectRatio": "9:16",
		"unitTitle":   "第1集 · 假面晚宴",
		"sourceText":  "暴雨砸在落地窗上，沈清一把扯下项链摔在桌上：你以为换掉体检报告就能独吞沈氏？",
		"canvasId":    fx.canvasID,
	})
	res1, err := fx.registry.Execute(operations.Request{Op: "project.drama.upsert", OpID: "drama-upsert-1", UserID: fx.userID, Caller: caller, Params: p1})
	if err != nil {
		t.Fatalf("project.drama.upsert failed: %v", err)
	}
	rawBytes, _ := json.Marshal(res1.Result)
	var decoded struct {
		Project struct {
			ID string `json:"id"`
		} `json:"project"`
		Unit struct {
			ID string `json:"id"`
		} `json:"unit"`
		LinkedCanvas bool `json:"linkedCanvas"`
	}
	if err := json.Unmarshal(rawBytes, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.Project.ID == "" || decoded.Unit.ID == "" || !decoded.LinkedCanvas {
		t.Fatalf("unexpected project.drama.upsert output: %s", string(rawBytes))
	}

	// 2. project.character.lock
	p2, _ := json.Marshal(map[string]any{
		"projectId":       decoded.Project.ID,
		"canvasId":        fx.canvasID,
		"name":            "沈清",
		"wardrobeAnchor":  "白色真丝晚礼服，翡翠耳坠",
		"appearanceNotes": "25岁，清冷眼神凌厉",
	})
	if _, err := fx.registry.Execute(operations.Request{Op: "project.character.lock", OpID: "char-lock-1", UserID: fx.userID, Caller: caller, Params: p2}); err != nil {
		t.Fatalf("project.character.lock failed: %v", err)
	}

	// 3. project.unit.shots_upsert
	p3, _ := json.Marshal(map[string]any{
		"projectId": decoded.Project.ID,
		"canvasId":  fx.canvasID,
		"unitId":    decoded.Unit.ID,
		"shots": []map[string]any{
			{
				"title":          "SC.01 开场特写",
				"description":    "暴雨落地窗前沈清摔项链质问",
				"dialogue":       "顾沉，你以为换掉我的体检报告就能独吞沈氏？",
				"shotSize":       "特写",
				"cameraMovement": "微推静止",
				"durationMs":     5000,
			},
		},
	})
	res3, err := fx.registry.Execute(operations.Request{Op: "project.unit.shots_upsert", OpID: "shots-upsert-1", UserID: fx.userID, Caller: caller, Params: p3})
	if err != nil {
		t.Fatalf("project.unit.shots_upsert failed: %v", err)
	}
	var res3Decoded struct {
		ShotCount int `json:"shotCount"`
	}
	res3Bytes, _ := json.Marshal(res3.Result)
	if err := json.Unmarshal(res3Bytes, &res3Decoded); err != nil || res3Decoded.ShotCount != 1 {
		t.Fatalf("expected shotCount=1, got %+v", res3.Result)
	}

	// 4. project.delivery.precheck (resolves projectId cleanly via canvasId too!)
	p4, _ := json.Marshal(map[string]any{
		"canvasId": fx.canvasID,
		"unitId":   decoded.Unit.ID,
	})
	res4, err := fx.registry.Execute(operations.Request{Op: "project.delivery.precheck", UserID: fx.userID, Caller: caller, Params: p4})
	if err != nil {
		t.Fatalf("project.delivery.precheck failed: %v", err)
	}
	var precheckDecoded struct {
		ShotCount      int `json:"shotCount"`
		CharacterCount int `json:"characterCount"`
	}
	res4Bytes, _ := json.Marshal(res4.Result)
	if err := json.Unmarshal(res4Bytes, &precheckDecoded); err != nil || precheckDecoded.ShotCount != 1 || precheckDecoded.CharacterCount != 1 {
		t.Fatalf("unexpected precheck counts: %+v", res4.Result)
	}

	// 5. Foreign user must be denied
	foreignCaller := operations.ExternalCaller(false)
	if _, err := fx.registry.Execute(operations.Request{Op: "project.delivery.precheck", UserID: "intruder", Caller: foreignCaller, Params: p4}); err == nil {
		t.Fatal("expected ownership denial for intruder")
	}

	// 6. project.drama.upsert with canvasId only (no unitTitle/sourceText) still creates & links default episode
	p6, _ := json.Marshal(map[string]any{
		"name":     "无分集标题初始化",
		"canvasId": fx.canvasID,
	})
	res6, err := fx.registry.Execute(operations.Request{Op: "project.drama.upsert", OpID: "drama-upsert-default-unit", UserID: fx.userID, Caller: caller, Params: p6})
	if err != nil {
		t.Fatalf("project.drama.upsert without unitTitle failed: %v", err)
	}
	res6Bytes, _ := json.Marshal(res6.Result)
	var res6Decoded struct {
		Unit struct {
			ID string `json:"id"`
		} `json:"unit"`
		LinkedCanvas bool `json:"linkedCanvas"`
	}
	if err := json.Unmarshal(res6Bytes, &res6Decoded); err != nil || res6Decoded.Unit.ID == "" || !res6Decoded.LinkedCanvas {
		t.Fatalf("expected default unit & linkedCanvas=true, got %s", string(res6Bytes))
	}

	// 7. LinkCanvasUnit errors must surface rather than returning 200 OK with linkedCanvas=false
	p7, _ := json.Marshal(map[string]any{
		"name":     "错误画布应失败",
		"canvasId": "non-existent-canvas-id",
	})
	if _, err := fx.registry.Execute(operations.Request{Op: "project.drama.upsert", OpID: "drama-upsert-bad-canvas", UserID: fx.userID, Caller: caller, Params: p7}); err == nil {
		t.Fatal("expected project.drama.upsert with unknown canvasId to return an error")
	}
}
