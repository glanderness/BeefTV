package assistantturns_test

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/model"
)

func TestScopeForHostIncludesMaterializedAndSecondaryTaskOutputs(t *testing.T) {
	fx := openTurnFixture(t)
	if err := fx.db.AutoMigrate(&model.Task{}, &model.Result{}); err != nil {
		t.Fatal(err)
	}
	sessionID := "durable:11111111-1111-4111-8111-111111111111"
	otherSessionID := "durable:22222222-2222-4222-8222-222222222222"
	turn1 := "aa00aa00aa00aa01"
	turn2 := "aa00aa00aa00aa02"
	turnOtherSession := "aa00aa00aa00aa03"
	turnOtherCanvas := "aa00aa00aa00aa04"

	if _, err := fx.turns.Begin(fx.userID, fx.canvasID, turn1, assistantturns.Input{
		PermissionMode: assistantturns.PermissionCanvas,
		ResourceIDs:    []string{"res-chat-attach"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := fx.turns.BindDurableSession(fx.userID, turn1, sessionID, false); err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	receipts := []model.AgentOpRecord{
		{
			UserID: fx.userID, OpID: "op-mat-1", Op: "localmount.materialize", TurnID: turn1,
			Status: "succeeded", ResultJSON: `{"resourceId":"res-mounted","assetId":"asset-mounted"}`,
			CreatedAt: now, UpdatedAt: now,
		},
		{
			UserID: fx.userID, OpID: "op-prop-ok", Op: "director.prop.generate_3d", TurnID: turn1,
			Status: "succeeded", ResultJSON: `{"canvasId":"` + fx.canvasID + `","previewResourceId":"res-prop-preview"}`,
			CreatedAt: now, UpdatedAt: now,
		},
		{
			UserID: fx.userID, OpID: "op-submit-stem", Op: "canvas.generation.submit", TurnID: turn1,
			Status: "succeeded", ResultJSON: `{"canvasId":"` + fx.canvasID + `","taskId":"task-stem"}`,
			CreatedAt: now, UpdatedAt: now,
		},
		{
			UserID: fx.userID, OpID: "op-submit-cross-canvas-task", Op: "canvas.generation.submit", TurnID: turn1,
			Status: "succeeded", ResultJSON: `{"canvasId":"` + fx.canvasID + `","taskId":"task-from-other-canvas"}`,
			CreatedAt: now, UpdatedAt: now,
		},
	}
	for _, r := range receipts {
		if err := fx.db.Create(&r).Error; err != nil {
			t.Fatal(err)
		}
	}

	tasks := []model.Task{
		{ID: "task-stem", UserID: fx.userID, ProjectID: fx.canvasID, Type: "canvas_audio", Status: model.TaskStatusSucceeded},
		{ID: "task-from-other-canvas", UserID: fx.userID, ProjectID: "canvas-other", Type: "canvas_audio", Status: model.TaskStatusSucceeded},
		{ID: "task-other", UserID: fx.userID, ProjectID: fx.canvasID, Type: "canvas_audio", Status: model.TaskStatusSucceeded},
	}
	for _, task := range tasks {
		if err := fx.db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}
	}

	results := []model.Result{
		{
			ID: "r-stem-0", UserID: fx.userID, TaskID: "task-stem", Kind: "generation_output",
			Payload: `{"outputIndex":0,"materializedAssetId":"asset-stem-0","resourceId":"res-stem-0"}`,
		},
		{
			ID: "r-stem-1", UserID: fx.userID, TaskID: "task-stem", Kind: "generation_output",
			Payload: `{"outputIndex":1,"materializedAssetId":"asset-stem-1","resourceId":"res-stem-1"}`,
		},
		{
			ID: "r-stem-2-url", UserID: fx.userID, TaskID: "task-stem", Kind: "generation_output",
			URL:     "/api/resources/res-stem-2/file",
			Payload: `{"outputIndex":2}`,
		},
		{
			ID: "r-stem-deleted", UserID: fx.userID, TaskID: "task-stem", Kind: "generation_output",
			Payload: `{"outputIndex":3,"materializedAssetId":"asset-stem-deleted","resourceId":"res-stem-deleted","materializationErrorCode":"asset_deleted"}`,
		},
		{
			ID: "r-stem-mat-err", UserID: fx.userID, TaskID: "task-stem", Kind: "generation_output",
			Payload: `{"outputIndex":4,"materializedAssetId":"asset-stem-err","resourceId":"res-stem-err","materializationErrorCode":"resource_missing"}`,
		},
		{
			ID: "r-stem-foreign-user", UserID: "other-user", TaskID: "task-stem", Kind: "generation_output",
			Payload: `{"outputIndex":5,"materializedAssetId":"asset-foreign","resourceId":"res-foreign"}`,
		},
		{
			ID: "r-cross-canvas-task", UserID: fx.userID, TaskID: "task-from-other-canvas", Kind: "generation_output",
			Payload: `{"outputIndex":1,"materializedAssetId":"asset-cross-canvas","resourceId":"res-cross-canvas"}`,
		},
		{
			ID: "r-unauth-task", UserID: fx.userID, TaskID: "task-other", Kind: "generation_output",
			Payload: `{"outputIndex":1,"materializedAssetId":"asset-unauth","resourceId":"res-unauth"}`,
		},
	}
	for _, res := range results {
		if err := fx.db.Create(&res).Error; err != nil {
			t.Fatal(err)
		}
	}

	scope1, ok, err := fx.turns.ScopeForHost(fx.userID, turn1)
	if err != nil || !ok {
		t.Fatalf("ScopeForHost turn1: ok=%v err=%v", ok, err)
	}
	// ResourceIDs stays strictly chat-attached.
	if !slices.Equal(scope1.ResourceIDs, []string{"res-chat-attach"}) {
		t.Fatalf("ResourceIDs widened unexpectedly: %v", scope1.ResourceIDs)
	}
	for _, want := range []string{"res-mounted", "res-prop-preview", "res-stem-1", "res-stem-2"} {
		if !slices.Contains(scope1.MediaResourceIDs, want) {
			t.Fatalf("MediaResourceIDs missing %s: %v", want, scope1.MediaResourceIDs)
		}
	}
	for _, deny := range []string{"res-stem-0", "res-stem-deleted", "res-stem-err", "res-foreign", "res-cross-canvas", "res-unauth"} {
		if slices.Contains(scope1.MediaResourceIDs, deny) {
			t.Fatalf("MediaResourceIDs must exclude %s: %v", deny, scope1.MediaResourceIDs)
		}
	}
	for _, want := range []string{"asset-mounted", "asset-stem-1"} {
		if !slices.Contains(scope1.ReferencedAssetIDs, want) || !slices.Contains(scope1.AssetIDs, want) {
			t.Fatalf("AssetIDs/ReferencedAssetIDs missing %s: ref=%v all=%v", want, scope1.ReferencedAssetIDs, scope1.AssetIDs)
		}
	}
	for _, deny := range []string{"asset-stem-0", "asset-stem-deleted", "asset-stem-err", "asset-foreign", "asset-cross-canvas", "asset-unauth"} {
		if slices.Contains(scope1.AssetIDs, deny) {
			t.Fatalf("AssetIDs must exclude %s: %v", deny, scope1.AssetIDs)
		}
	}

	// Foreign-canvas director.prop.generate_3d receipt on an open turn is excluded in canvas mode.
	turnForeignProp := "aa00aa00aa00aa05"
	if _, err := fx.turns.Begin(fx.userID, fx.canvasID, turnForeignProp, assistantturns.Input{
		PermissionMode: assistantturns.PermissionCanvas,
	}); err != nil {
		t.Fatal(err)
	}
	if err := fx.db.Create(&model.AgentOpRecord{
		UserID: fx.userID, OpID: "op-prop-foreign-canvas", Op: "director.prop.generate_3d", TurnID: turnForeignProp,
		Status: "succeeded", ResultJSON: `{"canvasId":"other-canvas","previewResourceId":"res-prop-other-canvas"}`,
		CreatedAt: now, UpdatedAt: now,
	}).Error; err != nil {
		t.Fatal(err)
	}
	scopeForeignProp, ok, err := fx.turns.ScopeForHost(fx.userID, turnForeignProp)
	if err != nil || !ok {
		t.Fatalf("ScopeForHost turnForeignProp: ok=%v err=%v", ok, err)
	}
	if slices.Contains(scopeForeignProp.MediaResourceIDs, "res-prop-other-canvas") {
		t.Fatalf("foreign-canvas prop preview leaked into MediaResourceIDs: %v", scopeForeignProp.MediaResourceIDs)
	}

	// Follow-up turn in the same session/canvas inherits localmount & prop preview media refs.
	if err := fx.turns.Finalize(turn1); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.turns.Begin(fx.userID, fx.canvasID, turn2, assistantturns.Input{
		PermissionMode: assistantturns.PermissionCanvas,
	}); err != nil {
		t.Fatal(err)
	}
	if err := fx.turns.BindDurableSession(fx.userID, turn2, sessionID, false); err != nil {
		t.Fatal(err)
	}
	scope2, ok, err := fx.turns.ScopeForHost(fx.userID, turn2)
	if err != nil || !ok {
		t.Fatalf("ScopeForHost turn2: ok=%v err=%v", ok, err)
	}
	if slices.Contains(scope2.ResourceIDs, "res-mounted") {
		t.Fatalf("follow-up ResourceIDs must not include materialized mount resource: %v", scope2.ResourceIDs)
	}
	for _, want := range []string{"res-mounted", "res-prop-preview", "res-stem-1", "res-stem-2"} {
		if !slices.Contains(scope2.MediaResourceIDs, want) {
			t.Fatalf("follow-up MediaResourceIDs missing %s: %v", want, scope2.MediaResourceIDs)
		}
	}
	if !slices.Contains(scope2.ReferencedAssetIDs, "asset-mounted") || !slices.Contains(scope2.ReferencedAssetIDs, "asset-stem-1") {
		t.Fatalf("follow-up ReferencedAssetIDs missing inherited assets: %v", scope2.ReferencedAssetIDs)
	}
	if slices.Contains(scope2.MediaResourceIDs, "res-cross-canvas") || slices.Contains(scope2.ReferencedAssetIDs, "asset-cross-canvas") {
		t.Fatalf("follow-up leaked cross-canvas task output: media=%v assets=%v", scope2.MediaResourceIDs, scope2.ReferencedAssetIDs)
	}

	// NativeHistoryScope on settled origin turn1 matches media resources & secondary task outputs.
	histScope, err := fx.turns.NativeHistoryScope(fx.userID, turn2, turn1, sessionID)
	if err != nil {
		t.Fatalf("NativeHistoryScope: %v", err)
	}
	for _, want := range []string{"res-mounted", "res-prop-preview", "res-stem-1", "res-stem-2"} {
		if !slices.Contains(histScope.MediaResourceIDs, want) {
			t.Fatalf("NativeHistoryScope MediaResourceIDs missing %s: %v", want, histScope.MediaResourceIDs)
		}
	}
	if slices.Contains(histScope.ResourceIDs, "res-mounted") || slices.Contains(histScope.ResourceIDs, "res-stem-1") {
		t.Fatalf("NativeHistoryScope ResourceIDs widened unexpectedly: %v", histScope.ResourceIDs)
	}
	if !slices.Contains(histScope.ReferencedAssetIDs, "asset-stem-1") || !slices.Contains(histScope.ReferencedAssetIDs, "asset-mounted") {
		t.Fatalf("NativeHistoryScope ReferencedAssetIDs missing expected assets: %v", histScope.ReferencedAssetIDs)
	}

	// Different session on same canvas does NOT inherit turn1 media receipts.
	if _, err := fx.turns.Begin(fx.userID, fx.canvasID, turnOtherSession, assistantturns.Input{
		PermissionMode: assistantturns.PermissionCanvas,
	}); err != nil {
		t.Fatal(err)
	}
	if err := fx.turns.BindDurableSession(fx.userID, turnOtherSession, otherSessionID, false); err != nil {
		t.Fatal(err)
	}
	scopeOtherSession, ok, err := fx.turns.ScopeForHost(fx.userID, turnOtherSession)
	if err != nil || !ok {
		t.Fatalf("ScopeForHost otherSession: ok=%v err=%v", ok, err)
	}
	if slices.Contains(scopeOtherSession.MediaResourceIDs, "res-mounted") || slices.Contains(scopeOtherSession.AssetIDs, "asset-mounted") {
		t.Fatalf("other session leaked turn1 materialized refs: media=%v assets=%v", scopeOtherSession.MediaResourceIDs, scopeOtherSession.AssetIDs)
	}

	// Different canvas in same session does NOT inherit turn1 media receipts.
	otherCanvasID := "canvas-other"
	otherDoc, err := json.Marshal(map[string]any{"id": otherCanvasID, "title": "other", "revision": 0, "nodes": []any{}, "connections": []any{}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fx.canvas.UpsertUserCanvasProject(fx.userID, otherDoc); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.turns.Begin(fx.userID, otherCanvasID, turnOtherCanvas, assistantturns.Input{
		PermissionMode: assistantturns.PermissionCanvas,
	}); err != nil {
		t.Fatal(err)
	}
	if err := fx.turns.BindDurableSession(fx.userID, turnOtherCanvas, sessionID, false); err != nil {
		t.Fatal(err)
	}
	scopeOtherCanvas, ok, err := fx.turns.ScopeForHost(fx.userID, turnOtherCanvas)
	if err != nil || !ok {
		t.Fatalf("ScopeForHost otherCanvas: ok=%v err=%v", ok, err)
	}
	if slices.Contains(scopeOtherCanvas.MediaResourceIDs, "res-mounted") || slices.Contains(scopeOtherCanvas.MediaResourceIDs, "res-prop-preview") {
		t.Fatalf("other canvas leaked turn1 media refs: %v", scopeOtherCanvas.MediaResourceIDs)
	}
}
