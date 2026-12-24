package operations

import (
	"encoding/json"
	"reflect"
	"testing"

	"infinite-canvas/backend/internal/model"
)

func TestGenerationProposalDependencies(t *testing.T) {
	for _, tc := range []struct {
		name        string
		refMetadata map[string]any
		targets     []string
		wantBlocked bool
	}{
		{"same batch empty reference", nil, []string{"ref", "shot"}, true},
		{"external empty reference", nil, []string{"shot"}, true},
		{"ready reference", map[string]any{"storageKey": "resource:res-ready"}, []string{"shot"}, false},
		{"external url unpersisted reference", map[string]any{"content": "https://example.com/unsaved.png", "taskStatus": "succeeded"}, []string{"shot"}, true},
		{"old reference regenerated in same batch", map[string]any{"storageKey": "resource:res-old"}, []string{"ref", "shot"}, true},
		{"old reference still running", map[string]any{"storageKey": "resource:res-old", "taskStatus": "running"}, []string{"shot"}, true},
		{"old reference queued", map[string]any{"storageKey": "resource:res-old", "taskStatus": "queued"}, []string{"shot"}, true},
		{"old reference submitting", map[string]any{"storageKey": "resource:res-old", "generationSubmissionState": "submitting"}, []string{"shot"}, true},
		{"old reference unknown submission", map[string]any{"storageKey": "resource:res-old", "generationSubmissionState": "unknown"}, []string{"shot"}, true},
		{"old reference awaiting delivered result", map[string]any{"storageKey": "resource:res-old", "taskStatus": "succeeded", "resourceReloadAvailable": true}, []string{"shot"}, true},
		{"old reference missing new result", map[string]any{"storageKey": "resource:res-old", "taskStatus": "succeeded", "generationErrorCode": "results_missing"}, []string{"shot"}, true},
		{"completed reference", map[string]any{"storageKey": "resource:res-new", "generationSubmissionState": "accepted", "taskStatus": "succeeded"}, []string{"shot"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ref := imageNode("ref", "")
			ref["metadata"] = tc.refMetadata
			probe := dependencyProbe(t, []map[string]any{ref, imageNode("shot", "")}, [][2]string{{"ref", "shot"}})
			params, _ := json.Marshal(map[string]any{"canvasId": "c1", "kind": "image", "nodeIds": tc.targets})
			result, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, params)
			if !tc.wantBlocked {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			if err == nil || result != nil {
				t.Fatalf("unsafe proposal returned: result=%v err=%v", result, err)
			}
			opErr := AsError(err)
			if opErr.Reason != "generation_dependencies_not_ready" || opErr.Code != CodePreconditionFailed || !reflect.DeepEqual(opErr.Details["unreadyNodeIds"], []string{"ref"}) || !reflect.DeepEqual(opErr.Details["blockedNodeIds"], []string{"shot"}) {
				t.Fatalf("dependency error must identify prerequisites and blocked targets: %#v", opErr)
			}
		})
	}
}

func dependencyProbe(t *testing.T, nodes []map[string]any, edges [][2]string) *proposeProbe {
	t.Helper()
	connections := make([]map[string]any, 0, len(edges))
	for _, edge := range edges {
		connections = append(connections, map[string]any{"fromNodeId": edge[0], "toNodeId": edge[1]})
	}
	raw, err := json.Marshal(map[string]any{"id": "c1", "revision": 4, "nodes": nodes, "connections": connections})
	if err != nil {
		t.Fatal(err)
	}
	return &proposeProbe{doc: raw}
}

func TestGenerationDependencyReferenceSelection(t *testing.T) {
	for _, tc := range []struct {
		name        string
		kind        string
		prompt      string
		frame       string
		extra       []map[string]any
		edges       [][2]string
		wantBlocked bool
	}{
		{name: "script output is text context", extra: []map[string]any{{"id": "script", "type": "script"}}, edges: [][2]string{{"script", "shot"}}},
		{name: "unrelated empty media", edges: nil},
		{name: "ready media history is not a live dependency", edges: [][2]string{{"empty", "ready"}, {"ready", "shot"}}},
		{name: "config reference must finish", extra: []map[string]any{{"id": "config", "type": "config"}}, edges: [][2]string{{"shot", "config"}, {"empty", "config"}}, wantBlocked: true},
		{name: "config inputs take precedence", extra: []map[string]any{{"id": "config", "type": "config"}}, edges: [][2]string{{"shot", "config"}, {"ready", "config"}, {"empty", "shot"}}},
		{name: "explicit ready node selects subset", prompt: "use @[node:ready]", edges: [][2]string{{"empty", "shot"}, {"ready", "shot"}}},
		{name: "numbered reference skips empty placeholder", prompt: "use @图片1", edges: [][2]string{{"empty", "shot"}, {"ready", "shot"}}},
		{name: "numbered token needs boundary", prompt: "use @图片1suffix", edges: [][2]string{{"empty", "shot"}, {"ready", "shot"}}, wantBlocked: true},
		{name: "explicit empty node is not silently skipped", prompt: "use @[node:empty]", edges: [][2]string{{"empty", "shot"}}, wantBlocked: true},
		{name: "explicit text omits image reference", prompt: "use @文本1", extra: []map[string]any{{"id": "text", "type": "text", "metadata": map[string]any{"content": "instructions"}}}, edges: [][2]string{{"text", "shot"}, {"empty", "shot"}}},
		{name: "video uses all connected media", kind: "video", prompt: "use @[node:ready]", edges: [][2]string{{"empty", "shot"}, {"ready", "shot"}}, wantBlocked: true},
		{name: "structured frame still required", kind: "video", frame: "empty", prompt: "use @[node:ready]", edges: [][2]string{{"ready", "shot"}}, wantBlocked: true},
		{name: "deleted structured frame", kind: "video", frame: "deleted", wantBlocked: true},
		{name: "ready self edit", prompt: "use @[node:shot]"},
		{name: "character asset is hydrated elsewhere", extra: []map[string]any{{"id": "character", "type": "image", "metadata": map[string]any{"workflowKind": "character", "characterAssetId": "asset-1"}}}, edges: [][2]string{{"character", "shot"}}},
		{name: "pending conversion", extra: []map[string]any{{"id": "convert", "type": "media-conversion", "metadata": map[string]any{"mediaConversion": map[string]any{"status": "processing"}}}}, edges: [][2]string{{"convert", "shot"}}, wantBlocked: true},
		{name: "blank drawing blocked", extra: []map[string]any{{"id": "draw", "type": "drawing", "metadata": map[string]any{"drawingId": "missing"}}}, edges: [][2]string{{"draw", "shot"}}, wantBlocked: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			kind := tc.kind
			if kind == "" {
				kind = "image"
			}
			shot := imageNode("shot", "")
			shot["type"] = kind
			shot["metadata"] = map[string]any{"composerContent": tc.prompt, "storageKey": "resource:res-old-shot", "videoStartFrameNodeId": tc.frame}
			ready := imageNode("ready", "")
			ready["metadata"] = map[string]any{"storageKey": "resource:res-ready"}
			probe := dependencyProbe(t, append([]map[string]any{shot, ready, imageNode("empty", "")}, tc.extra...), tc.edges)
			params, _ := json.Marshal(map[string]any{"canvasId": "c1", "kind": kind, "nodeIds": []string{"shot"}})
			_, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, params)
			if tc.wantBlocked != (err != nil) {
				t.Fatalf("want blocked=%t, got %v", tc.wantBlocked, err)
			}
			if err != nil && AsError(err).Reason != "generation_dependencies_not_ready" {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}

func TestGenerationDependencyNodeMentionUsesNormalizedBoundary(t *testing.T) {
	for _, tc := range []struct {
		prompt  string
		blocked bool
	}{
		{"@[node:ready] next", false},
		{"@[node:ready]，旁边", false},
		{"@[node:ready]旁边", false},
		{"@[node:ready]suffix", false},
		{"@图片1\u3000next", false},
		{"@图片1\u00a0next", false},
		{"@图片1\vnext", false},
		{"@图片1\ufeffnext", false},
		{"@图片1\u0085next", true},
	} {
		t.Run(tc.prompt, func(t *testing.T) {
			ready := imageNode("ready", "")
			ready["metadata"] = map[string]any{"storageKey": "resource:res-ready"}
			pending := imageNode("pending", "")
			pending["metadata"] = map[string]any{"storageKey": "resource:res-old", "status": "loading", "taskStatus": "running"}
			shot := imageNode("shot", "")
			shot["metadata"] = map[string]any{"composerContent": tc.prompt}
			probe := dependencyProbe(t, []map[string]any{ready, pending, shot}, [][2]string{{"ready", "shot"}, {"pending", "shot"}})
			result, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","kind":"image","nodeIds":["shot"]}`))
			if !tc.blocked {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			if result != nil || err == nil {
				t.Fatalf("normalized mention falls back to all inputs; pending media must block: result=%v err=%v", result, err)
			}
			opErr := AsError(err)
			if opErr.Reason != "generation_dependencies_not_ready" || !reflect.DeepEqual(opErr.Details["unreadyNodeIds"], []string{"pending"}) {
				t.Fatalf("wrong rejection: %#v", opErr)
			}
		})
	}
}

func TestGenerationDependencyMissingColonNodeMention(t *testing.T) {
	ready := imageNode("node-ready-1", "")
	ready["metadata"] = map[string]any{"storageKey": "resource:res-ready"}
	pending := imageNode("pending", "")
	pending["metadata"] = map[string]any{"storageKey": "resource:res-old", "status": "loading", "taskStatus": "running"}
	shot := imageNode("shot", "")
	shot["metadata"] = map[string]any{"composerContent": "参考 @[node-ready-1] 生成新图"}
	probe := dependencyProbe(t, []map[string]any{ready, pending, shot}, [][2]string{{"node-ready-1", "shot"}, {"pending", "shot"}})
	if _, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","kind":"image","nodeIds":["shot"]}`)); err != nil {
		t.Fatalf("missing-colon mention to existing ready node should be selected: %v", err)
	}
	unknown := imageNode("shot-unknown", "")
	unknown["metadata"] = map[string]any{"composerContent": "参考 @[node-missing-999] 生成新图"}
	probeUnknown := dependencyProbe(t, []map[string]any{ready, pending, unknown}, [][2]string{{"node-ready-1", "shot-unknown"}, {"pending", "shot-unknown"}})
	if _, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probeUnknown}, json.RawMessage(`{"canvasId":"c1","kind":"image","nodeIds":["shot-unknown"]}`)); err == nil {
		t.Fatal("unknown missing-colon token must fall back to all connected inputs and be blocked by pending")
	}
}

func TestGenerationTargetsConfigNodeMatchesProposalReferences(t *testing.T) {
	shot := imageNode("shot", "")
	shot["metadata"] = map[string]any{"composerContent": "hero shot", "model": "gemini-3.1-flash-image-preview"}
	ready := imageNode("ready", "")
	ready["metadata"] = map[string]any{"storageKey": "resource:res-ready"}
	empty := imageNode("empty", "")
	cfg := map[string]any{"id": "cfg-1", "type": "config", "title": "配置"}
	probe := dependencyProbe(t, []map[string]any{shot, ready, empty, cfg}, [][2]string{
		{"shot", "cfg-1"},
		{"ready", "cfg-1"},
		{"empty", "shot"},
	})
	var doc map[string]any
	if err := json.Unmarshal(probe.doc, &doc); err != nil {
		t.Fatal(err)
	}
	targets, err := GenerationTargetsForUser(probe, "owner", doc, []string{"shot"}, nil)
	if err != nil {
		t.Fatalf("GenerationTargetsForUser failed: %v", err)
	}
	if len(targets) != 1 || !reflect.DeepEqual(targets[0].ReferenceNodeIDs, []string{"ready"}) {
		t.Fatalf("config node inputs must take precedence in GenerationTargetsForUser just like proposal: %+v", targets)
	}
	if _, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","kind":"image","nodeIds":["shot"]}`)); err != nil {
		t.Fatalf("opCanvasGenerationPropose should accept same config-routed references: %v", err)
	}
}

func TestEntityCardExternalURLOnlyBlocksProposeAndSubmitValidation(t *testing.T) {
	rawDoc := json.RawMessage(`{
		"id": "c-ent-ext",
		"revision": 2,
		"nodes": [
			{
				"id": "char-ext",
				"type": "text",
				"title": "外链角色卡",
				"metadata": {
					"workflowKind": "character",
					"characterAssetId": "ent-ext-url",
					"characterCoverUrl": "https://example.com/char-cover.png"
				}
			},
			{
				"id": "shot-1",
				"type": "image",
				"title": "分镜1",
				"metadata": {
					"composerContent": "hero shot",
					"model": "gemini-3.1-flash-image-preview"
				}
			}
		],
		"connections": [{"fromNodeId": "char-ext", "toNodeId": "shot-1"}]
	}`)
	dom := digestProbeDomain{
		doc: rawDoc,
		assets: map[string]*model.Asset{
			"ent-ext-url": {
				ID: "ent-ext-url", UserID: "owner", Kind: "entity", Category: "character", Title: "外链角色卡",
				PayloadJSON: `{"id":"ent-ext-url","kind":"entity","category":"character","title":"外链角色卡","data":{"representations":[{"role":"primary","url":"https://example.com/char-rep.png"}]}}`,
			},
		},
	}
	var doc map[string]any
	if err := json.Unmarshal(rawDoc, &doc); err != nil {
		t.Fatal(err)
	}
	nodes := map[string]map[string]any{}
	for _, raw := range doc["nodes"].([]any) {
		n := raw.(map[string]any)
		nodes[n["id"].(string)] = n
	}
	targets := []GenerationTarget{{
		NodeID:           "shot-1",
		Kind:             "image",
		ModelKey:         "gemini-3.1-flash-image-preview",
		ReferenceNodeIDs: []string{"char-ext"},
	}}
	err := validateProductionReferenceMediaReady(dom, "owner", "c-ent-ext", targets, nodes)
	if err == nil {
		t.Fatal("URL-only entity card must be rejected by validateProductionReferenceMediaReady")
	}
	opErr := AsError(err)
	if opErr.Reason != "generation_dependencies_not_ready" || !reflect.DeepEqual(opErr.Details["unreadyNodeIds"], []string{"char-ext"}) || !reflect.DeepEqual(opErr.Details["blockedNodeIds"], []string{"shot-1"}) {
		t.Fatalf("unexpected error: %#v", opErr)
	}
}

func TestGenerationReferenceNodeIDsDeduplicatedWithMentionsAndEdges(t *testing.T) {
	refVid := map[string]any{
		"id":    "ref-vid",
		"type":  "video",
		"title": "原片",
		"metadata": map[string]any{
			"storageKey": "resource:res-vid",
			"durationMs": 10000,
		},
	}
	refImg := map[string]any{
		"id":    "ref-img",
		"type":  "image",
		"title": "主角图",
		"metadata": map[string]any{
			"storageKey": "resource:res-img",
		},
	}
	shot := map[string]any{
		"id":    "shot-replace",
		"type":  "video",
		"title": "换角试样",
		"metadata": map[string]any{
			"model":              "happywan",
			"videoEditOperation": "replace_element",
			"composerContent":    "将 @视频1 中的主角替换为 @图片1 ，再参考 @视频1 与 @图片1 动作",
		},
	}
	// Edge order plus repeated mention tokens previously caused alternating duplicates [ref-vid, ref-img, ref-vid, ref-img]
	probe := dependencyProbe(t, []map[string]any{refVid, refImg, shot}, [][2]string{
		{"ref-vid", "shot-replace"},
		{"ref-img", "shot-replace"},
		{"ref-vid", "shot-replace"},
		{"ref-img", "shot-replace"},
	})
	var doc map[string]any
	if err := json.Unmarshal(probe.doc, &doc); err != nil {
		t.Fatal(err)
	}
	targets, err := GenerationTargetsForUser(probe, "owner", doc, []string{"shot-replace"}, nil)
	if err != nil {
		t.Fatalf("GenerationTargetsForUser failed: %v", err)
	}
	if len(targets) != 1 || len(targets[0].ReferenceNodeIDs) != 2 {
		t.Fatalf("expected exactly 2 unique referenceNodeIds, got %+v", targets)
	}
	refSet := map[string]bool{}
	for _, id := range targets[0].ReferenceNodeIDs {
		refSet[id] = true
	}
	if !refSet["ref-vid"] || !refSet["ref-img"] {
		t.Fatalf("expected referenceNodeIds {ref-vid, ref-img}, got %+v", targets[0].ReferenceNodeIDs)
	}
	res, err := opCanvasGenerationPropose(&Context{UserID: "owner", Domain: probe}, json.RawMessage(`{"canvasId":"c1","kind":"video","nodeIds":["shot-replace"]}`))
	if err != nil {
		t.Fatalf("opCanvasGenerationPropose failed: %v", err)
	}
	resMap, ok := res.(map[string]any)
	if !ok {
		t.Fatalf("unexpected propose result type: %T", res)
	}
	mapTargets, ok := resMap["targets"].([]map[string]any)
	if !ok || len(mapTargets) != 1 {
		t.Fatalf("unexpected targets in propose result: %#v", resMap["targets"])
	}
	gotRefs, _ := mapTargets[0]["referenceNodeIds"].([]string)
	proposeSet := map[string]bool{}
	for _, id := range gotRefs {
		proposeSet[id] = true
	}
	if len(gotRefs) != 2 || !proposeSet["ref-vid"] || !proposeSet["ref-img"] {
		t.Fatalf("expected 2 unique referenceNodeIds {ref-vid, ref-img} in propose map, got %#v", gotRefs)
	}
	// Verify non-adjacent dedup helper directly as well
	gotUnique := uniqueTargetIDs([]string{"ref-vid", "ref-img", "ref-vid", "ref-img"})
	if !reflect.DeepEqual(gotUnique, []string{"ref-vid", "ref-img"}) {
		t.Fatalf("uniqueTargetIDs failed to dedup non-adjacent IDs: %v", gotUnique)
	}
}

func TestGenerationDependencyDeduplicatesIncomingEdgesBeforeSlotNumbering(t *testing.T) {
	vid1 := map[string]any{"id": "vid-1", "type": "video", "metadata": map[string]any{"storageKey": "resource:res-v1"}}
	vid2 := map[string]any{"id": "vid-2", "type": "video", "metadata": map[string]any{"storageKey": "resource:res-v2"}}
	shot := map[string]any{
		"id":   "shot-img",
		"type": "image",
		"metadata": map[string]any{
			"composerContent": "reference @视频2 frame",
			"model":           "gemini-3.1-flash-image-preview",
		},
	}
	// Duplicate edge from vid-1 must NOT push vid-2 to @视频3.
	probe := dependencyProbe(t, []map[string]any{vid1, vid2, shot}, [][2]string{
		{"vid-1", "shot-img"},
		{"vid-1", "shot-img"},
		{"vid-2", "shot-img"},
	})
	var doc map[string]any
	if err := json.Unmarshal(probe.doc, &doc); err != nil {
		t.Fatal(err)
	}
	targets, err := GenerationTargetsForUser(probe, "owner", doc, []string{"shot-img"}, nil)
	if err != nil {
		t.Fatalf("GenerationTargetsForUser failed: %v", err)
	}
	if len(targets) != 1 || !reflect.DeepEqual(targets[0].ReferenceNodeIDs, []string{"vid-2"}) {
		t.Fatalf("expected @视频2 to map to vid-2 after incoming dedup, got %+v", targets)
	}
}
