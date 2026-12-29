package handler

import (
	"encoding/json"
	"fmt"
	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/assistantturns"
	"infinite-canvas/backend/internal/model"
	"net/http"
	"testing"
)

func TestAssistantContinuationHTTPHasNoBrowserClaimAndKeepsTrustedTurn(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := env.service.UserCanvasProject(owner.ID, env.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	json.Unmarshal(raw, &doc)
	node := doc["nodes"].([]any)[0].(map[string]any)
	node["type"] = "image"
	node["metadata"] = map[string]any{"taskId": "failed-task", "taskStatus": "failed", "status": "error"}
	raw, _ = json.Marshal(doc)
	if _, err = env.service.UpsertUserCanvasProject(owner.ID, raw); err != nil {
		t.Fatal(err)
	}
	source, session := "aabbccddeeff", "durable:11111111-2222-3333-4444-555555555555"
	if _, err = env.service.BeginAssistantTurn(owner.ID, env.canvasID, source, app.AssistantTurnInput{PermissionMode: assistantturns.PermissionCanvas}); err != nil {
		t.Fatal(err)
	}
	if err = env.service.AssistantTurns().BindDurableSession(owner.ID, source, session, false); err != nil {
		t.Fatal(err)
	}
	if err = env.service.FinalizeAssistantTurn(source); err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(assistantturns.ContinuationInput{CanvasID: env.canvasID, SessionID: session, SourceTurnID: source, ProposalID: "gp-fixture", Kind: "image", NodeIDs: []string{"n1"}})
	arm := env.call(t, http.MethodPost, "/assistant/continuations", string(body))
	if arm.Code != 200 {
		t.Fatal(arm.Code, arm.Body.String())
	}
	data := decodeEnvelope(t, arm)
	id := data["id"].(string)
	if ids, ok := data["taskIds"].([]any); !ok || len(ids) != 0 {
		t.Fatal("waiting task ids must be an empty array", data)
	}
	manifest := env.call(t, http.MethodPost, "/assistant/continuations/"+id+"/manifest", `{"sourceNodeId":"n1","submissions":[{"operationId":"proposal:gp-fixture:n1","outputNodeIds":["n1"]}]}`)
	if manifest.Code != 200 {
		t.Fatal(manifest.Code, manifest.Body.String())
	}
	operation := "proposal:gp-fixture:n1"
	if err = env.service.Database().Create(&model.Task{ID: "failed-task", UserID: owner.ID, ProjectID: env.canvasID, ClientOperationID: &operation, Type: "canvas_image", Status: model.TaskStatusFailed, InputJSON: `{"metadata":{"sourceNodeId":"n1","nodeId":"n1"}}`}).Error; err != nil {
		t.Fatal(err)
	}
	// The browser has no claim endpoint: only the backend worker claims a receipt.
	if env.call(t, http.MethodPost, "/assistant/continuations/"+id+"/claim", `{}`).Code != http.StatusNotFound {
		t.Fatal("frontend claim route still exists")
	}
	claimed, err := env.service.ClaimAssistantContinuation(owner.ID, id)
	if err != nil {
		t.Fatal(err)
	}
	if claimed.TurnID != data["turnId"] || claimed.RequestID != data["requestId"] || claimed.Message != assistantturns.ContinuationMessage || claimed.PermissionMode != "canvas" ||
		len(claimed.SelectedNodeIDs) != 1 || claimed.SelectedNodeIDs[0] != "n1" {
		t.Fatalf("untrusted continuation %+v", claimed)
	}
	var count int64
	env.service.Database().Model(&model.AssistantTurn{}).Count(&count)
	if count != 2 {
		t.Fatal("duplicate business turn", count)
	}
	invalid := env.call(t, http.MethodPost, "/assistant/cancel", `{"canvasId":"`+env.canvasID+`","sessionId":"`+session+`","requestId":"bad request"}`)
	if invalid.Code != 400 {
		t.Fatal(invalid.Code)
	}
	var row model.AssistantContinuation
	env.service.Database().First(&row, "id = ?", id)
	if row.State != "claimed" {
		t.Fatal("invalid stop mutated authority", row.State)
	}
	stopped := env.call(t, http.MethodPost, "/assistant/continuations/cancel", `{"canvasId":"`+env.canvasID+`","sessionId":"`+session+`"}`)
	if stopped.Code != 200 {
		t.Fatal(stopped.Code)
	}
	headers := map[string]string{"X-Beeftv-Agent-Token": assistantTestHostToken}
	completed := env.callWithHeaders(t, http.MethodPost, "/assistant/runtime/turns/"+row.TurnID+"/complete", "{}", headers)
	state := decodeEnvelope(t, completed)
	if completed.Code != 200 || state["open"] != false || state["continuationRevoked"] != true {
		t.Fatalf("cancelled host ack %d %s", completed.Code, completed.Body.String())
	}
	if _, err = env.service.ClaimAssistantContinuation(owner.ID, id); err == nil {
		t.Fatal("cancelled claim revived")
	}
}

func TestAssistantContinuationDisplayIdentityCannotBeSuppliedByManualTextOrJSON(t *testing.T) {
	var forwarded []map[string]any
	env := newAssistantTestEnv(t, func(env *assistantTestEnv) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/chat" {
				w.Write([]byte(`{}`))
				return
			}
			var input map[string]any
			json.NewDecoder(r.Body).Decode(&input)
			forwarded = append(forwarded, input)
			w.Header().Set("Content-Type", "application/x-ndjson")
			json.NewEncoder(w).Encode(map[string]any{"type": "session", "sessionId": input["sessionId"], "turnId": input["turnId"]})
		})
	})
	message, _ := json.Marshal(assistantturns.ContinuationMessage)
	for _, fields := range []string{"", `,"continuationId":"spoofed","ContinuationID":""`} {
		body := fmt.Sprintf(`{"canvasId":%q,"sessionId":"manual","message":%s,"permissionMode":"canvas"%s}`, env.canvasID, message, fields)
		response := env.call(t, http.MethodPost, "/assistant/chat", body)
		if response.Code != 200 {
			t.Fatal(response.Code, response.Body.String())
		}
		input := forwarded[len(forwarded)-1]
		if input["continuationId"] != nil || input["message"] != assistantturns.ContinuationMessage {
			t.Fatalf("manual message acquired automatic display identity: %+v", input)
		}
	}
	// The chat endpoint no longer reads continuationId at all: a receipt id is
	// neither claimed nor forwarded, so the browser cannot start a continuation.
	spoof := fmt.Sprintf(`{"canvasId":%q,"sessionId":"manual","message":%s,"permissionMode":"canvas","continuationId":"not-a-receipt"}`, env.canvasID, message)
	response := env.call(t, http.MethodPost, "/assistant/chat", spoof)
	if response.Code != 200 || len(forwarded) != 3 || forwarded[2]["continuationId"] != nil {
		t.Fatal("client continuationId reached host", response.Code, len(forwarded))
	}
}

func TestAssistantContinuationSkillLoadKeepsItsBoundTurnAuthorized(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := env.service.UserCanvasProject(owner.ID, env.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	json.Unmarshal(raw, &doc)
	node := doc["nodes"].([]any)[0].(map[string]any)
	node["type"] = "image"
	node["metadata"] = map[string]any{"taskId": "skill-load-task", "taskStatus": "failed", "status": "error"}
	doc["nodes"] = append(doc["nodes"].([]any), map[string]any{"id": "n2", "type": "image", "position": map[string]any{"x": 10, "y": 10}, "metadata": map[string]any{"taskId": "companion-task", "taskStatus": "failed", "status": "error"}})
	raw, _ = json.Marshal(doc)
	if _, err = env.service.UpsertUserCanvasProject(owner.ID, raw); err != nil {
		t.Fatal(err)
	}
	source := "aabbccddffee"
	env.beginTurn(t, source, app.AssistantTurnInput{})
	if err = env.service.AssistantTurns().BindDurableSession(owner.ID, source, skillSessionOne, false); err != nil {
		t.Fatal(err)
	}
	if err = env.service.FinalizeAssistantTurn(source); err != nil {
		t.Fatal(err)
	}
	row, err := env.service.AssistantTurns().ArmContinuation(owner.ID, assistantturns.ContinuationInput{CanvasID: env.canvasID, SessionID: skillSessionOne, SourceTurnID: source, ProposalID: "gp-load", Kind: "image", NodeIDs: []string{"n1"}})
	if err != nil {
		t.Fatal(err)
	}
	operation := "proposal:gp-load:n1"
	if err = env.service.AssistantTurns().RegisterContinuationManifest(owner.ID, row.ID, assistantturns.ContinuationManifest{SourceNodeID: "n1", Submissions: []assistantturns.ContinuationSubmission{{OperationID: operation, OutputNodeIDs: []string{"n1"}}}}); err != nil {
		t.Fatal(err)
	}
	if err = env.service.Database().Create(&model.Task{ID: "skill-load-task", UserID: owner.ID, ProjectID: env.canvasID, ClientOperationID: &operation, Type: "canvas_image", Status: model.TaskStatusFailed, InputJSON: `{"metadata":{"sourceNodeId":"n1","nodeId":"n1"}}`}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err = env.service.ClaimAssistantContinuation(owner.ID, row.ID); err != nil {
		t.Fatal(err)
	}
	if err = env.service.AssistantTurns().VerifyContinuation(owner.ID, row.ID, row.TurnID, skillSessionOne); err != nil {
		t.Fatal(err)
	}
	companion, err := env.service.AssistantTurns().ArmContinuation(owner.ID, assistantturns.ContinuationInput{CanvasID: env.canvasID, SessionID: skillSessionOne, SourceTurnID: source, ProposalID: "gp-companion", Kind: "image", NodeIDs: []string{"n2"}})
	if err != nil {
		t.Fatal(err)
	}
	companionOperation := "proposal:gp-companion:n2"
	if err = env.service.AssistantTurns().RegisterContinuationManifest(owner.ID, companion.ID, assistantturns.ContinuationManifest{SourceNodeID: "n2", Submissions: []assistantturns.ContinuationSubmission{{OperationID: companionOperation, OutputNodeIDs: []string{"n2"}}}}); err != nil {
		t.Fatal(err)
	}
	if err = env.service.Database().Create(&model.Task{ID: "companion-task", UserID: owner.ID, ProjectID: env.canvasID, ClientOperationID: &companionOperation, Type: "canvas_image", Status: model.TaskStatusFailed, InputJSON: `{"metadata":{"sourceNodeId":"n2","nodeId":"n2"}}`}).Error; err != nil {
		t.Fatal(err)
	}
	cancelled, err := env.service.AssistantTurns().ArmContinuation(owner.ID, assistantturns.ContinuationInput{CanvasID: env.canvasID, SessionID: skillSessionOne, SourceTurnID: source, ProposalID: "gp-cancelled", Kind: "image", NodeIDs: []string{"n2"}})
	if err != nil {
		t.Fatal(err)
	}
	if err = env.service.Database().Model(&model.AssistantContinuation{}).Where("id = ?", cancelled.ID).Update("state", "cancelled").Error; err != nil {
		t.Fatal(err)
	}
	pin := installTestSkill(t, env, owner.ID, map[string]string{"SKILL.md": "---\nname: Continue\ndescription: edit\n---\nInspect then edit."})
	path := "/assistant/runtime/turns/" + row.TurnID + "/skill-pins"
	headers := map[string]string{"X-Beeftv-Agent-Token": assistantTestHostToken}
	for _, body := range []string{
		`{"canvasId":"` + env.canvasID + `","pins":[]}`,
		`{"pins":[{"skillId":"x"}]}`,
		`{"canvasId":"` + env.canvasID + `","pins":[],"unknown":true}`,
	} {
		if response := env.callWithHeaders(t, http.MethodPost, path, body, headers); response.Code != http.StatusBadRequest {
			t.Fatal("invalid skill-pins payload accepted", response.Code, response.Body.String())
		}
	}
	body, _ := json.Marshal(map[string]any{"canvasId": env.canvasID, "pins": []any{pin}})
	if response := env.call(t, http.MethodPost, path, string(body)); response.Code != http.StatusForbidden {
		t.Fatal("UI spoofed host skill-pins", response.Code)
	}
	for range 2 {
		response := env.callWithHeaders(t, http.MethodPost, path, string(body), headers)
		if response.Code != http.StatusOK {
			t.Fatalf("skill-pins %d %s", response.Code, response.Body.String())
		}
		if _, allowed, scopeErr := env.service.AssistantTurns().ScopeForHost(owner.ID, row.TurnID); scopeErr != nil || !allowed {
			t.Fatal("skill-pins revoked operation authorization", scopeErr)
		}
	}
	scope, allowed, err := env.service.AssistantTurns().ScopeForHost(owner.ID, row.TurnID)
	if err != nil || !allowed || len(scope.SkillPins) != 1 || scope.SkillPins[0].Identity() != pin.Identity() {
		t.Fatalf("expected pin persisted in scope: %+v allowed=%v err=%v", scope, allowed, err)
	}
	if _, err = env.service.ClaimAssistantContinuation(owner.ID, companion.ID); err != nil {
		t.Fatal("other proposal cannot claim after runtime skill-pins", err)
	}
	if _, err = env.service.ClaimAssistantContinuation(owner.ID, cancelled.ID); err == nil {
		t.Fatal("cancelled result revived")
	}
	if response := env.callWithHeaders(t, http.MethodPost, "/assistant/runtime/turns/"+row.TurnID+"/skill-pins", `{"canvasId":"other-canvas","pins":[{"skillId":"`+pin.SkillID+`","versionId":"`+pin.VersionID+`","contentHash":"`+pin.ContentHash+`"}]}`, headers); response.Code != http.StatusConflict {
		t.Fatalf("foreign canvas skill-pins should fail conflict, got %d %s", response.Code, response.Body.String())
	}
	if err = env.service.FinalizeAssistantTurn(row.TurnID); err != nil {
		t.Fatal(err)
	}
	if response := env.callWithHeaders(t, http.MethodPost, path, string(body), headers); response.Code != http.StatusConflict {
		t.Fatalf("closed turn skill-pins should fail conflict, got %d %s", response.Code, response.Body.String())
	}
}
