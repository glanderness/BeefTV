package app

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"gorm.io/gorm"

	"infinite-canvas/backend/internal/database"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/workspace"
)

func TestAssistantProductionConfirmSucceedsAfterV40ToV41Upgrade(t *testing.T) {
	svc, canvasID, _ := newAssistantTurnService(t)
	db := svc.Database()

	// Simulate an upgraded v40 database where v40 added tasks.team_id only and
	// assistant_continuations lacks team_id.
	if err := db.Exec("DELETE FROM local_schema_migrations WHERE version >= 41").Error; err != nil {
		t.Fatalf("rewind ledger to v40: %v", err)
	}
	if err := db.Exec("ALTER TABLE assistant_continuations DROP COLUMN team_id").Error; err != nil {
		t.Fatalf("drop assistant_continuations.team_id: %v", err)
	}
	if err := database.RequireLocalSchema(db); err == nil {
		t.Fatal("expected RequireLocalSchema to reject v40 DB missing assistant_continuations.team_id")
	}
	if err := database.MigrateLocalSchema(db); err != nil {
		t.Fatalf("upgrade v40->v41: %v", err)
	}
	if err := database.RequireLocalSchema(db); err != nil {
		t.Fatalf("RequireLocalSchema after v41: %v", err)
	}

	if err := svc.SaveLocalModelConfig([]byte(`{"imageModel":"custom::image","channels":[{"id":"custom","enabled":true,"baseUrl":"https://example.invalid/v1","apiKey":"test-only","models":["image"],"modelProfiles":[{"model":"image","capability":"image","protocol":"openai-image"}]}]}`)); err != nil {
		t.Fatal(err)
	}
	raw, _ := svc.UserCanvasProject("local", canvasID)
	var doc map[string]any
	_ = json.Unmarshal(raw, &doc)
	doc["nodes"] = []any{
		map[string]any{"id": "upgrade-img-1", "type": "image", "title": "镜头1", "metadata": map[string]any{"prompt": "雨后街景", "size": "9:16", "count": 1}},
	}
	doc["connections"] = []any{}
	raw, _ = json.Marshal(doc)
	if _, err := svc.UpsertUserCanvasProject("local", raw); err != nil {
		t.Fatal(err)
	}
	const source = "aabbccdd41410001"
	if _, err := svc.BeginAssistantTurn("local", canvasID, source, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	if err := svc.AssistantTurns().BindDurableSession("local", source, backgroundContinuationSession, false); err != nil {
		t.Fatal(err)
	}
	if err := svc.FinalizeAssistantTurn(source); err != nil {
		t.Fatal(err)
	}
	raw, _ = svc.UserCanvasProject("local", canvasID)
	_ = json.Unmarshal(raw, &doc)
	nodeIDs := []string{"upgrade-img-1"}
	targets, err := operations.GenerationTargets(svc.BindDomain(nil), doc, nodeIDs)
	if err != nil {
		t.Fatal(err)
	}
	req := AssistantProductionConfirmation{
		CanvasID: canvasID, ProposalID: "gp-v41-upgrade", Kind: "image",
		NodeIDs: nodeIDs, Targets: targets, ContinuePlan: true,
	}
	if err := db.Transaction(func(tx *gorm.DB) error {
		return operations.UpsertGenerationOrderInTx(tx, "local", operations.GenerationOrder{
			OrderID: req.ProposalID, ProposalID: req.ProposalID, CanvasID: canvasID,
			CallerKind: operations.CallerAssistant, ApprovalMode: operations.ApprovalModeAsk,
			Status: operations.GenerationOrderPending, Kind: "image", NodeIDs: nodeIDs,
			ProductionNodeIDs: nodeIDs, Targets: targets, SourceTurnID: source,
		})
	}); err != nil {
		t.Fatal(err)
	}
	res, err := svc.ConfirmAssistantProduction("local", source, req)
	if err != nil {
		t.Fatalf("ConfirmAssistantProduction after v40->v41 upgrade failed: %v", err)
	}
	payload := res.(map[string]any)
	contID, _ := payload["continuationId"].(string)
	if contID == "" {
		t.Fatalf("expected continuationId to be armed, got %#v", payload)
	}
	var saved model.AssistantContinuation
	if err := db.First(&saved, "id = ?", contID).Error; err != nil {
		t.Fatalf("load armed continuation: %v", err)
	}
	if saved.ProposalID != req.ProposalID || saved.TeamID != "" {
		t.Fatalf("unexpected continuation row: %+v", saved)
	}
}

func TestOperationSessionCachesLocalModelConfigAcross90NodeBatch(t *testing.T) {
	svc, canvasID, _ := newAssistantTurnService(t)
	if err := svc.SaveLocalModelConfig([]byte(`{"imageModel":"custom::image","channels":[{"id":"custom","enabled":true,"baseUrl":"https://example.invalid/v1","apiKey":"test-only","models":["image"],"modelProfiles":[{"model":"image","capability":"image","protocol":"openai-image"}]}]}`)); err != nil {
		t.Fatal(err)
	}

	// Prove a single operationSession caches both AgentModelCatalog and
	// ResolveAssistantGenerationModel without re-reading disk after the first load.
	session := svc.BindDomain(nil).(*operationSession)
	firstCatalog, err := session.AgentModelCatalog()
	if err != nil {
		t.Fatalf("first AgentModelCatalog: %v", err)
	}
	firstModel, err := session.ResolveAssistantGenerationModel("image", "")
	if err != nil {
		t.Fatalf("first ResolveAssistantGenerationModel: %v", err)
	}

	// Temporarily move local-model-config.json aside to guarantee subsequent calls
	// inside the same session never hit disk again.
	cfgPath := filepath.Join(svc.dataDir, workspace.LocalProviderConfigFile)
	cfgBackup := cfgPath + ".test-aside"
	if err := os.Rename(cfgPath, cfgBackup); err != nil {
		t.Fatalf("move local model config aside: %v", err)
	}
	restored := false
	defer func() {
		if !restored {
			_ = os.Rename(cfgBackup, cfgPath)
		}
	}()

	for i := 0; i < 90; i++ {
		cat, err := session.AgentModelCatalog()
		if err != nil {
			t.Fatalf("cached AgentModelCatalog #%d failed: %v", i, err)
		}
		if cat != firstCatalog {
			t.Fatalf("expected cached catalog pointer on call #%d", i)
		}
		resolved, err := session.ResolveAssistantGenerationModel("image", "")
		if err != nil {
			t.Fatalf("cached ResolveAssistantGenerationModel #%d failed: %v", i, err)
		}
		if resolved != firstModel {
			t.Fatalf("resolved model mismatch #%d: got %+v want %+v", i, resolved, firstModel)
		}
	}

	// Restore config and verify a full 90-node confirmation succeeds cleanly.
	if err := os.Rename(cfgBackup, cfgPath); err != nil {
		t.Fatalf("restore local model config: %v", err)
	}
	restored = true

	raw, _ := svc.UserCanvasProject("local", canvasID)
	var doc map[string]any
	_ = json.Unmarshal(raw, &doc)
	nodes := make([]any, 0, 90)
	nodeIDs := make([]string, 0, 90)
	for i := 1; i <= 90; i++ {
		id := fmt.Sprintf("batch90-img-%d", i)
		nodeIDs = append(nodeIDs, id)
		nodes = append(nodes, map[string]any{
			"id": id, "type": "image", "title": id,
			"metadata": map[string]any{"prompt": "角色特写镜头", "size": "9:16", "count": 1},
		})
	}
	doc["nodes"] = nodes
	doc["connections"] = []any{}
	raw, _ = json.Marshal(doc)
	if _, err := svc.UpsertUserCanvasProject("local", raw); err != nil {
		t.Fatal(err)
	}
	const source = "aabbccdd90900090"
	if _, err := svc.BeginAssistantTurn("local", canvasID, source, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	if err := svc.AssistantTurns().BindDurableSession("local", source, backgroundContinuationSession, false); err != nil {
		t.Fatal(err)
	}
	if err := svc.FinalizeAssistantTurn(source); err != nil {
		t.Fatal(err)
	}
	raw, _ = svc.UserCanvasProject("local", canvasID)
	_ = json.Unmarshal(raw, &doc)
	targets, err := operations.GenerationTargets(svc.BindDomain(nil), doc, nodeIDs)
	if err != nil {
		t.Fatal(err)
	}
	req := AssistantProductionConfirmation{
		CanvasID: canvasID, ProposalID: "gp-batch-90", Kind: "image",
		NodeIDs: nodeIDs, Targets: targets, ContinuePlan: true,
	}
	if err := svc.Database().Transaction(func(tx *gorm.DB) error {
		return operations.UpsertGenerationOrderInTx(tx, "local", operations.GenerationOrder{
			OrderID: req.ProposalID, ProposalID: req.ProposalID, CanvasID: canvasID,
			CallerKind: operations.CallerAssistant, ApprovalMode: operations.ApprovalModeAsk,
			Status: operations.GenerationOrderPending, Kind: "image", NodeIDs: nodeIDs,
			ProductionNodeIDs: nodeIDs, Targets: targets, SourceTurnID: source,
		})
	}); err != nil {
		t.Fatal(err)
	}
	res, err := svc.ConfirmAssistantProduction("local", source, req)
	if err != nil {
		t.Fatalf("90-node ConfirmAssistantProduction failed: %v", err)
	}
	payload := res.(map[string]any)
	taskIDs, _ := payload["taskIds"].([]string)
	if len(taskIDs) != 90 {
		t.Fatalf("expected 90 created tasks, got %d", len(taskIDs))
	}
}
