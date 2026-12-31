package handler

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/app"
	"infinite-canvas/backend/internal/skills"
)

func TestAssistantHistoryLabelsSkillsFromStoredPins(t *testing.T) {
	turnID := "0123456789abcdef"
	hash := strings.Repeat("c", 64)
	env := newAssistantTestEnv(t, func(env *assistantTestEnv) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/history" {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"sessionId": "s1", "turns": []any{map[string]any{
				"turnId": turnID, "userText": "拆资产",
				"skills": []any{
					map[string]any{"skillId": "batch", "versionId": "v1", "contentHash": hash},
					map[string]any{"skillId": "gone", "versionId": "v9", "contentHash": hash, "skillName": "宿主自报"},
				},
				"supplementInputs": []any{map[string]any{"message": "再补一句", "skills": []any{map[string]any{"skillId": "batch", "versionId": "v1", "contentHash": hash}}}},
			}}})
		})
	})
	owner, _ := env.service.LocalWorkspaceOwner()
	pin := skills.Pin{SkillID: "batch", VersionID: "v1", ContentHash: hash, SkillName: "短剧资产分批流程", Version: "1"}
	if _, err := env.service.BeginAssistantTurn(owner.ID, env.canvasID, turnID, app.AssistantTurnInput{SkillPins: []skills.Pin{pin}}); err != nil {
		t.Fatal(err)
	}
	history := decodeEnvelope(t, env.call(t, http.MethodGet, "/assistant/history?canvasId="+env.canvasID, ""))
	turn := history["turns"].([]any)[0].(map[string]any)
	list := turn["skills"].([]any)
	labeled := list[0].(map[string]any)
	if labeled["skillName"] != "短剧资产分批流程" || labeled["version"] != "1" {
		t.Fatalf("stored pin labels must reach the UI: %#v", labeled)
	}
	if unknown := list[1].(map[string]any); unknown["skillName"] != nil || unknown["version"] != nil {
		t.Fatalf("a skill without a stored label must not carry host-provided labels: %#v", unknown)
	}
	supplement := turn["supplementInputs"].([]any)[0].(map[string]any)["skills"].([]any)[0].(map[string]any)
	if supplement["skillName"] != "短剧资产分批流程" {
		t.Fatalf("supplement skills must be labeled too: %#v", supplement)
	}
}
