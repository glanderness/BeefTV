package handler

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestRuntimeLifecycleRequiresHostAndFencesStoppedTurn(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	const turnID = "aabbccdd00112233"
	env.beginTurn(t, turnID, assistantTurnInput(nil, nil))
	path := "/assistant/runtime/turns/" + turnID
	if got := env.call(t, http.MethodGet, path, ""); got.Code != http.StatusForbidden {
		t.Fatalf("UI obtained host lifecycle capability: %d", got.Code)
	}
	headers := map[string]string{"X-Beeftv-Agent-Token": assistantTestHostToken}
	state := decodeEnvelope(t, env.callWithHeaders(t, http.MethodGet, path, "", headers))
	if state["open"] != true || state["canvasId"] != env.canvasID {
		t.Fatalf("bad resumable state %#v", state)
	}
	for range 2 {
		state = decodeEnvelope(t, env.callWithHeaders(t, http.MethodPost, path+"/complete", "{}", headers))
		if state["open"] != false {
			t.Fatalf("completion not idempotent %#v", state)
		}
	}
	if status, _ := env.opsRaw("canvas.node.update", "after-stop", turnID, `{"canvasId":"`+env.canvasID+`","nodeId":"n1","expectedRevision":1,"patch":{"title":"must not write"}}`); status != http.StatusForbidden {
		t.Fatalf("stopped turn still writable: %d", status)
	}
	if got := env.callWithHeaders(t, http.MethodGet, "/assistant/runtime/turns/deadbeef", "", headers); got.Code != http.StatusForbidden {
		t.Fatalf("unknown task admitted %d", got.Code)
	}
	const wakeTurnID = "11223344556677889900aabb"
	wakeBody := `{"turnId":"` + wakeTurnID + `","canvasId":"` + env.canvasID + `","permissionMode":"canvas","sessionId":"durable:00000000-0000-4000-8000-000000000001"}`
	if got := env.call(t, http.MethodPost, "/assistant/runtime/turns", wakeBody); got.Code != http.StatusForbidden {
		t.Fatalf("UI opened runtime turn: %d", got.Code)
	}
	opened := decodeEnvelope(t, env.callWithHeaders(t, http.MethodPost, "/assistant/runtime/turns", wakeBody, headers))
	if opened["open"] != true || opened["canvasId"] != env.canvasID || opened["turnId"] != wakeTurnID {
		t.Fatalf("host runtime turn open failed: %#v", opened)
	}
}

func TestRuntimeCompleteReturnsAuthoritativeChange(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	const turnID = "aabbccdd00112244"
	env.beginTurn(t, turnID, assistantTurnInput(nil, nil))
	code, result := env.opsRaw("canvas.nodes.create", "op-rt-create", turnID, `{"canvasId":"`+env.canvasID+`","expectedRevision":1,"nodes":[{"type":"text","title":"Complete receipt node"}]}`)
	if code != http.StatusOK {
		t.Fatalf("canvas.nodes.create failed: %d %s", code, result)
	}
	headers := map[string]string{"X-Beeftv-Agent-Token": assistantTestHostToken}
	state := decodeEnvelope(t, env.callWithHeaders(t, http.MethodPost, "/assistant/runtime/turns/"+turnID+"/complete", "{}", headers))
	if state["open"] != false {
		t.Fatalf("expected settled turn, got %#v", state)
	}
	change, ok := state["change"].(map[string]any)
	if !ok {
		t.Fatalf("expected authoritative change in /complete response, got %#v", state["change"])
	}
	created, ok := change["createdNodeIds"].([]any)
	if !ok || len(created) != 1 {
		t.Fatalf("expected 1 createdNodeId, got %#v", change["createdNodeIds"])
	}
}

func TestTerminalLineRequiresMatchingBusinessTurn(t *testing.T) {
	for _, line := range []string{`{"type":"turn_end"}`, `{"type":"turn_end","turnId":"foreign"}`, `{"type":"text_delta","turnId":"owned"}`} {
		if assistantTerminalLine([]byte(line), "owned") {
			t.Fatalf("false completion %s", line)
		}
	}
	if !assistantTerminalLine([]byte(`{"type":"turn_end","turnId":"owned"}`), "owned") {
		t.Fatal("completion receipt rejected")
	}
}

func TestToolPrecheckDenyRecordsTraceEvent(t *testing.T) {
	env := newAssistantTestEnv(t, nil)
	const turnID = "deadbeef00112233"
	env.beginTurn(t, turnID, assistantTurnInput(nil, nil))
	headers := map[string]string{"X-Beeftv-Agent-Token": assistantTestHostToken}
	body := `{"canvasId":"nonexistent-canvas","sessionId":"sess-deny","turnId":"` + turnID + `","toolName":"canvas_generation_regenerate","opName":"canvas.generation.regenerate","callId":"call-deny-1","params":{"canvasId":"nonexistent-canvas","nodeIds":["node-secret-check"]}}`
	start := time.Now().UTC().Add(-time.Minute)
	res := env.callWithHeaders(t, http.MethodPost, "/assistant/runtime/tool-precheck", body, headers)
	if res.Code != http.StatusOK {
		t.Fatalf("expected 200 for precheck deny, got %d body=%s", res.Code, res.Body.String())
	}
	payload := decodeEnvelope(t, res)
	if payload["decision"] != "deny" || payload["reason"] != "canvas_not_found" {
		t.Fatalf("unexpected precheck response: %#v", payload)
	}
	owner, err := env.service.LocalWorkspaceOwner()
	if err != nil {
		t.Fatalf("owner: %v", err)
	}
	snap, err := env.service.SupportTrace().Snapshot(owner.ID, start, time.Now().UTC().Add(time.Minute))
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	found := false
	for _, ev := range snap.Events {
		if ev.Name == "assistant.tool_precheck_denied" {
			found = true
			if ev.Reason != "canvas_not_found" || ev.CanvasID != "nonexistent-canvas" || ev.TurnID != turnID {
				t.Fatalf("unexpected trace event: %+v", ev)
			}
			if strings.Contains(ev.Reason, "node-secret-check") {
				t.Fatalf("raw params leaked into trace event: %+v", ev)
			}
		}
	}
	if !found {
		t.Fatalf("expected assistant.tool_precheck_denied event, got %d events: %+v", len(snap.Events), snap.Events)
	}
}
