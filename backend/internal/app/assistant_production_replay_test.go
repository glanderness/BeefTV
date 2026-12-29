package app

import (
	"encoding/json"
	"reflect"
	"testing"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

func TestAssistantProductionConfirmationReplayAfterClaim(t *testing.T) {
	svc, canvasID, _ := newAssistantTurnService(t)
	if err := svc.SaveLocalModelConfig([]byte(`{"imageModel":"custom::image","channels":[{"id":"custom","enabled":true,"baseUrl":"https://example.invalid/v1","apiKey":"test-only","models":["image"],"modelProfiles":[{"model":"image","capability":"image","protocol":"openai-image"}]}]}`)); err != nil {
		t.Fatal(err)
	}
	raw, err := svc.UserCanvasProject("local", canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err = json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	doc["nodes"] = []any{map[string]any{"id": "image", "type": "image", "metadata": map[string]any{"prompt": "雨后的花店", "size": "9:16", "count": 1}}}
	doc["connections"] = []any{}
	raw, _ = json.Marshal(doc)
	if _, err = svc.UpsertUserCanvasProject("local", raw); err != nil {
		t.Fatal(err)
	}
	const source = "ccddeeff11229900"
	if _, err = svc.BeginAssistantTurn("local", canvasID, source, AssistantTurnInput{}); err != nil {
		t.Fatal(err)
	}
	if err = svc.AssistantTurns().BindDurableSession("local", source, backgroundContinuationSession, false); err != nil {
		t.Fatal(err)
	}
	if err = svc.FinalizeAssistantTurn(source); err != nil {
		t.Fatal(err)
	}
	raw, _ = svc.UserCanvasProject("local", canvasID)
	_ = json.Unmarshal(raw, &doc)
	targets, err := operations.GenerationTargets(svc.BindDomain(nil), doc, []string{"image"})
	if err != nil {
		t.Fatal(err)
	}
	request := AssistantProductionConfirmation{CanvasID: canvasID, ProposalID: "gp-confirmation-replay", Kind: "image", NodeIDs: []string{"image"}, Targets: targets}
	first, err := svc.ConfirmAssistantProduction("local", source, request)
	if err != nil {
		t.Fatal(err)
	}
	accepted := first.(map[string]any)
	taskIDs := accepted["taskIds"].([]string)
	if _, hasCont := accepted["continuationId"]; hasCont {
		t.Fatal("confirmation must not arm cross-turn continuation", accepted)
	}
	if err = svc.Database().Model(&model.Task{}).Where("id = ?", taskIDs[0]).Update("status", model.TaskStatusFailed).Error; err != nil {
		t.Fatal(err)
	}
	replay, err := svc.ConfirmAssistantProduction("local", source, request)
	if err != nil {
		t.Fatal("accepted confirmation could not recover its original receipt", err)
	}
	result := replay.(map[string]any)
	if !reflect.DeepEqual(result["taskIds"], taskIDs) {
		t.Fatal("confirmation replay replaced accepted identities", result)
	}
	var count int64
	if err := svc.Database().Model(&model.Task{}).Count(&count).Error; err != nil || count != 1 {
		t.Fatal("confirmation replay duplicated paid tasks", count, err)
	}
	if err := svc.AssistantTurns().InvalidateTurnProposals("local", canvasID, backgroundContinuationSession); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ConfirmAssistantProduction("local", source, request); err == nil {
		t.Fatal("stopped confirmation was revived")
	}
}
