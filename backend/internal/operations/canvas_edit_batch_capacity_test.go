package operations

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/canvas/capability"
)

type batchCapacityDomainStub struct {
	Domain
	doc json.RawMessage
}

func (s *batchCapacityDomainStub) UserCanvasProject(_ string, _ string) (json.RawMessage, error) {
	return append(json.RawMessage(nil), s.doc...), nil
}

func (s *batchCapacityDomainStub) CommitUserCanvasDocument(_ string, _ string, _ int64, raw json.RawMessage) (canvas.UserDataSummary, json.RawMessage, error) {
	s.doc = append(json.RawMessage(nil), raw...)
	return canvas.UserDataSummary{Revision: 2}, s.doc, nil
}

func TestOpCanvasEdgesCreateEnforcesCumulativeMaxInputsAndFocusActivity(t *testing.T) {
	capped, err := capability.NewRegistry([]capability.Descriptor{
		{Type: "text", Version: "1", Label: "文本", DefaultWidth: 340, DefaultHeight: 240, InputKind: "text", Connection: capability.ConnectionPolicy{CanSource: true}},
		{Type: "capped-target", Version: "1", Label: "单输入目标", DefaultWidth: 340, DefaultHeight: 120, InputKind: "text", Connection: capability.ConnectionPolicy{CanTarget: true, MaxInputCount: 1, AcceptedInputKinds: []string{"text"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	orig := canvasBatchCapabilityRegistry
	canvasBatchCapabilityRegistry = func() *capability.Registry { return capped }
	t.Cleanup(func() { canvasBatchCapabilityRegistry = orig })

	initialDoc := json.RawMessage(`{
		"id":"c-cap","revision":1,"title":"容量校验",
		"nodes":[
			{"id":"t1","title":"缺省类型按text处理"},
			{"id":"t2","type":"text","title":"文本2"},
			{"id":"target","type":"capped-target","title":"目标"}
		],
		"connections":[]
	}`)
	stub := &batchCapacityDomainStub{doc: initialDoc}
	ctx := &Context{Context: context.Background(), Domain: stub, UserID: "u1"}

	// Two distinct inputs in the SAME batch targeting a MaxInputCount=1 node must fail atomically.
	_, err = opCanvasEdgesCreate(ctx, json.RawMessage(`{
		"canvasId":"c-cap","expectedRevision":1,
		"edges":[
			{"fromNodeId":"t1","toNodeId":"target"},
			{"fromNodeId":"t2","toNodeId":"target"}
		]
	}`))
	if err == nil || AsError(err).Reason != "max_inputs_exceeded" {
		t.Fatalf("expected max_inputs_exceeded on cumulative batch inputs, got %v", err)
	}
	if !strings.Contains(AsError(err).Message, "第 2 条连线：") {
		t.Fatalf("expected indexed colon message, got %q", AsError(err).Message)
	}
	// Ensure canvas was NOT mutated on rejection.
	if string(stub.doc) != string(initialDoc) {
		t.Fatal("failed batch edge create mutated stub canvas document")
	}

	// Single input from blank-type node (defaults to "text") succeeds.
	res, err := opCanvasEdgesCreate(ctx, json.RawMessage(`{
		"canvasId":"c-cap","expectedRevision":1,
		"edges":[{"fromNodeId":"t1","toNodeId":"target"}]
	}`))
	if err != nil {
		t.Fatalf("expected single valid edge from default-text node to succeed, got %v", err)
	}
	resMap, ok := res.(map[string]any)
	if !ok || resMap["createdCount"] != 1 {
		t.Fatalf("unexpected result: %#v", res)
	}

	// buildWriteAgentActivity extracts FocusNodeIDs from edges[] for canvas.edges.create.
	activity, ok := buildWriteAgentActivity(
		"canvas.edges.create",
		"c-cap",
		"turn-1",
		AssistantCaller(nil, false),
		nil,
		json.RawMessage(`{"canvasId":"c-cap","edges":[{"fromNodeId":"t1","toNodeId":"target"}]}`),
		2,
	)
	if !ok {
		t.Fatal("expected buildWriteAgentActivity to succeed")
	}
	if len(activity.FocusNodeIDs) != 2 || activity.FocusNodeIDs[0] != "t1" || activity.FocusNodeIDs[1] != "target" {
		t.Fatalf("expected FocusNodeIDs=[t1 target], got %#v", activity.FocusNodeIDs)
	}
}
