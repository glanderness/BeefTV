package operations_test

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"

	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
)

type fakeDraftResourceStore struct {
	payloads map[string][]byte
}

func (f fakeDraftResourceStore) Open(_ string, resourceID string) (*model.Resource, io.ReadCloser, error) {
	data, ok := f.payloads[resourceID]
	if !ok {
		return nil, nil, os.ErrNotExist
	}
	return &model.Resource{
		ID:        resourceID,
		ObjectKey: resourceID + ".mp4",
		MimeType:  "video/mp4",
	}, io.NopCloser(bytes.NewReader(data)), nil
}

func (f fakeDraftResourceStore) UploadLocalFile(string, string, int64, string, int, int, int64, io.ReadSeeker, ...string) (*model.Resource, error) {
	return nil, os.ErrPermission
}

func TestCanvasTimelineDraftTargetsAndExport(t *testing.T) {
	prevWeb := operations.IsWebMode()
	operations.SetWebMode(false)
	t.Cleanup(func() { operations.SetWebMode(prevWeb) })

	h := newHarness(t)
	caller := operations.ExternalCaller(false)

	// 1. Draft targets lists jianying and capcut
	targetsRes, err := h.execute(t, caller, "canvas.timeline.draft_targets", "", map[string]any{})
	if err != nil {
		t.Fatalf("draft_targets failed: %v", err)
	}
	targetsMap := targetsRes.Result.(map[string]any)
	if targetsMap["webModeDisabled"] != false {
		t.Fatalf("expected desktop webModeDisabled=false, got %#v", targetsMap)
	}
	rawTargets := targetsMap["targets"]
	tb, _ := json.Marshal(rawTargets)
	var targets []map[string]any
	if err := json.Unmarshal(tb, &targets); err != nil || len(targets) != 2 {
		t.Fatalf("expected 2 targets (jianying, capcut), got %s (err=%v)", string(tb), err)
	}

	// 2. Seed a ready video resource + canvas timeline pointing at it
	res := model.Resource{
		ID:         "res-draft-v1",
		UserID:     h.userID,
		Kind:       "video",
		Status:     model.ResourceStatusReady,
		ObjectKey:  "res-draft-v1.mp4",
		MimeType:   "video/mp4",
		DurationMs: 4000,
	}
	if err := h.service.Database().Create(&res).Error; err != nil {
		t.Fatal(err)
	}
	docRaw, err := h.service.UserCanvasProject(h.userID, h.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(docRaw, &doc); err != nil {
		t.Fatal(err)
	}
	nodes := doc["nodes"].([]any)
	nodes = append(nodes, map[string]any{
		"id":    "vid-draft-1",
		"type":  "video",
		"title": "片头镜头",
		"metadata": map[string]any{
			"storageKey": "resource:res-draft-v1",
			"durationMs": 4000,
		},
	})
	doc["nodes"] = nodes
	doc["timeline"] = map[string]any{
		"version":    2,
		"durationMs": 3000,
		"tracks":     []any{map[string]any{"id": "v1", "kind": "video"}},
		"clips": []any{map[string]any{
			"id":         "clip-1",
			"kind":       "video",
			"nodeId":     "vid-draft-1",
			"trackId":    "v1",
			"startMs":    0,
			"durationMs": 3000,
			"directMedia": map[string]any{
				"id":         "res-draft-v1",
				"kind":       "video",
				"storageKey": "resource:res-draft-v1",
			},
		}},
		"output": map[string]any{"width": 1080, "height": 1920, "fps": 30},
	}
	encoded, _ := json.Marshal(doc)
	if _, _, err := h.service.CanvasService().CommitUserCanvasDocument(h.userID, h.canvasID, h.revisionNow(t), encoded); err != nil {
		t.Fatal(err)
	}

	// Execute via op registry with fake DirectorResources and temp HOME Jianying draft root
	fakeHome := t.TempDir()
	t.Setenv("HOME", fakeHome)
	defaultJianyingRoot := filepath.Join(fakeHome, "Movies", "JianyingPro", "User Data", "Projects", "com.lveditor.draft")
	if err := os.MkdirAll(defaultJianyingRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	fakeStore := fakeDraftResourceStore{payloads: map[string][]byte{"res-draft-v1": []byte("mp4-bytes")}}
	h.registry.SetDirectorStageServices(nil, fakeStore)

	opRes, err := h.execute(t, caller, "canvas.timeline.export_draft", "draft-op-ok", map[string]any{
		"canvasId": h.canvasID,
		"app":      "jianying",
		"title":    "测试草稿OP",
	})
	if err != nil {
		t.Fatalf("canvas.timeline.export_draft op failed: %v", err)
	}
	opDraftDir := ""
	if b, mErr := json.Marshal(opRes.Result); mErr == nil {
		var parsed struct {
			DraftDir string `json:"draftDir"`
		}
		_ = json.Unmarshal(b, &parsed)
		opDraftDir = parsed.DraftDir
	}
	if opDraftDir == "" {
		t.Fatalf("expected draftDir in op result, got %#v", opRes.Result)
	}
	for _, rel := range []string{"draft_content.json", "draft_meta_info.json", "draft_virtual_store.json", "Resources", "materials"} {
		if _, err := os.Stat(filepath.Join(opDraftDir, rel)); err != nil {
			t.Fatalf("expected %s in op draft dir, got error: %v", rel, err)
		}
	}

	// Execute via op registry must reject draftRoot param (additionalProperties: false)
	if _, err := h.execute(t, caller, "canvas.timeline.export_draft", "draft-op-reject-root", map[string]any{
		"canvasId":  h.canvasID,
		"app":       "jianying",
		"draftRoot": t.TempDir(),
	}); err == nil {
		t.Fatal("expected canvas.timeline.export_draft op to reject arbitrary draftRoot param")
	}

	// Also verify direct ExportCanvasTimelineDraftDirect
	draftRoot := t.TempDir()
	exported, err := operations.ExportCanvasTimelineDraftDirect(
		h.userID,
		h.canvasID,
		"jianying",
		draftRoot,
		"测试草稿",
		nil,
		h.service.Database(),
		h.service.CanvasService(),
		fakeStore,
	)
	if err != nil {
		t.Fatalf("ExportCanvasTimelineDraftDirect failed: %v", err)
	}
	for _, rel := range []string{"draft_content.json", "draft_meta_info.json", "draft_virtual_store.json", "Resources", "materials"} {
		if _, err := os.Stat(filepath.Join(exported.DraftDir, rel)); err != nil {
			t.Fatalf("expected %s in draft dir, got error: %v", rel, err)
		}
	}

	// 3. Web mode blocks export_draft
	operations.SetWebMode(true)
	if _, err := operations.ExportCanvasTimelineDraftDirect(h.userID, h.canvasID, "jianying", draftRoot, "web-test", nil, h.service.Database(), h.service.CanvasService(), fakeStore); err == nil {
		t.Fatal("expected web mode to block draft export")
	}
	if _, err := h.execute(t, caller, "canvas.timeline.export_draft", "draft-web-block", map[string]any{
		"canvasId": h.canvasID,
		"app":      "jianying",
	}); err == nil {
		t.Fatal("expected web mode to block canvas.timeline.export_draft op")
	}
}
