package app

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	"infinite-canvas/backend/internal/agentops"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func TestAssistantScopeCanvasModeSecondaryStemAndMaterializeEndToEnd(t *testing.T) {
	svc, canvasID, _ := newAssistantTurnService(t)
	db := svc.repo.DB()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 8, 8))); err != nil {
		t.Fatal(err)
	}
	pngBytes := buf.Bytes()

	saveRes := func(id, owner string) {
		rel := filepath.Join("users", owner, "image", id+".png")
		full := filepath.Join(svc.dataDir, "resources", rel)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, pngBytes, 0o644); err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&model.Resource{
			ID: id, UserID: owner, Kind: "image", MimeType: "image/png",
			Size: int64(len(pngBytes)), Width: 8, Height: 8,
			Provider: "local", ObjectKey: filepath.ToSlash(rel), Status: model.ResourceStatusReady,
		}).Error; err != nil {
			t.Fatal(err)
		}
	}
	saveRes("res-stem-extra", "local")
	saveRes("res-mounted-local", "local")
	saveRes("res-other-owner", "other-user")

	raw, _ := json.Marshal(map[string]any{
		"id": canvasID, "title": "ScopeMedia", "revision": canvasRevisionOf(t, svc, canvasID),
		"nodes": []any{
			map[string]any{"id": "bind-target", "type": "image", "metadata": map[string]any{}},
		},
		"connections": []any{},
	})
	if _, err := svc.UpsertUserCanvasProject("local", raw); err != nil {
		t.Fatal(err)
	}

	turnID := "bb00bb00bb00bb01"
	if _, err := svc.BeginAssistantTurn("local", canvasID, turnID, AssistantTurnInput{
		PermissionMode: assistantturns.PermissionCanvas,
	}); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	for _, rec := range []model.AgentOpRecord{
		{
			UserID: "local", OpID: "op-submit-1", Op: "canvas.generation.submit", TurnID: turnID,
			Status: "succeeded", ResultJSON: `{"canvasId":"` + canvasID + `","taskId":"task-stem-e2e"}`,
			CreatedAt: now, UpdatedAt: now,
		},
		{
			UserID: "local", OpID: "op-mat-e2e", Op: "localmount.materialize", TurnID: turnID,
			Status: "succeeded", ResultJSON: `{"resourceId":"res-mounted-local"}`,
			CreatedAt: now, UpdatedAt: now,
		},
	} {
		if err := db.Create(&rec).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Create(&model.Task{
		ID: "task-stem-e2e", UserID: "local", ProjectID: canvasID, Type: "canvas_audio", Status: model.TaskStatusSucceeded,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Result{
		ID: "res-row-stem-1", UserID: "local", TaskID: "task-stem-e2e", Kind: "generation_output",
		Payload: `{"outputIndex":1,"resourceId":"res-stem-extra"}`,
	}).Error; err != nil {
		t.Fatal(err)
	}

	hostScope, ok, err := svc.AssistantTurns().ScopeForHost("local", turnID)
	if err != nil || !ok {
		t.Fatalf("ScopeForHost: ok=%v err=%v", ok, err)
	}
	scope := &agentops.AssistantScope{
		PermissionMode:   hostScope.PermissionMode,
		CanvasID:         hostScope.CanvasID,
		AssetIDs:         agentops.IDSet(hostScope.ReferencedAssetIDs),
		CanvasIDs:        agentops.IDSet(hostScope.CanvasIDs),
		ResourceIDs:      agentops.IDSet(hostScope.ResourceIDs),
		MediaResourceIDs: agentops.IDSet(hostScope.MediaResourceIDs),
		TaskIDs:          agentops.IDSet(hostScope.TaskIDs),
	}
	reg := svc.workspaceOperations()
	execOp := func(op, opID string, params map[string]any) (operations.Result, error) {
		p, _ := json.Marshal(params)
		return reg.Execute(operations.Request{
			Context: context.Background(),
			UserID:  "local",
			TurnID:  turnID,
			Op:      op,
			OpID:    opID,
			Caller:  operations.AssistantCaller(scope, false),
			Params:  p,
		})
	}

	// Both secondary task output and materialized local-mount resource are inspectable via media.overview.
	for _, rid := range []string{"res-stem-extra", "res-mounted-local"} {
		if _, err := execOp("media.overview", "", map[string]any{"canvasId": canvasID, "resourceId": rid}); err != nil {
			t.Fatalf("media.overview(%s) failed in canvas mode: %v", rid, err)
		}
		if _, err := execOp("file.read", "", map[string]any{"resourceId": rid}); err == nil || operations.AsError(err).Reason != "scope_denied" {
			t.Fatalf("file.read(%s) must remain scope_denied, got %v", rid, err)
		}
	}
	// Secondary task output can be bound onto a canvas node in canvas mode.
	if _, err := execOp("canvas.node.bind_asset", "op-bind-stem-1", map[string]any{
		"canvasId": canvasID, "nodeId": "bind-target", "resourceId": "res-stem-extra",
		"expectedRevision": canvasRevisionOf(t, svc, canvasID),
	}); err != nil {
		t.Fatalf("canvas.node.bind_asset(res-stem-extra) failed: %v", err)
	}
	// Cross-user resource remains denied.
	if _, err := execOp("media.overview", "", map[string]any{"canvasId": canvasID, "resourceId": "res-other-owner"}); err == nil || operations.AsError(err).Reason != "scope_denied" {
		t.Fatalf("cross-user resource must remain scope_denied, got %v", err)
	}
}
