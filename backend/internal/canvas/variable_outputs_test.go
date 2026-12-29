package canvas

import (
	"testing"
)

func TestPrepareVariableOutputsStemSeparationAndTombstone(t *testing.T) {
	source := map[string]any{
		"id":       "src-audio",
		"type":     "audio",
		"title":    "原曲",
		"width":    320.0,
		"height":   120.0,
		"position": map[string]any{"x": 100.0, "y": 100.0},
		"metadata": map[string]any{},
	}
	root := map[string]any{
		"id":       "stem-root",
		"type":     "audio",
		"title":    "原曲 · 分轨中",
		"width":    320.0,
		"height":   120.0,
		"position": map[string]any{"x": 516.0, "y": 100.0},
		"metadata": map[string]any{"taskId": "stem-task", "content": "resource:r0", "status": "success"},
	}
	doc := map[string]any{
		"nodes":       []any{source, root},
		"connections": []any{map[string]any{"id": "e0", "fromNodeId": "src-audio", "toNodeId": "stem-root"}},
	}
	outputs := []TaskOutputBind{
		{NodeID: "stem-root", TaskID: "stem-task", OutputIndex: 0, MediaType: "audio", Content: "resource:r0", StorageKey: "resource:r0", AssetID: "a0", EffectKey: "ek0"},
		{NodeID: "audio-output-stem-task-1", TaskID: "stem-task", OutputIndex: 1, MediaType: "audio", Content: "resource:r1", StorageKey: "resource:r1", AssetID: "a1", EffectKey: "ek1"},
		{NodeID: "audio-output-stem-task-2", TaskID: "stem-task", OutputIndex: 2, MediaType: "audio", Content: "resource:r2", StorageKey: "resource:r2", AssetID: "a2", EffectKey: "ek2"},
	}
	opts := VariableOutputOptions{
		SourceNodeID: "src-audio",
		Titles: map[int]string{
			0: "人声",
			1: "伴奏",
			2: "音效",
		},
		ExtraMetadata: map[int]map[string]any{
			0: {"durationMs": int64(180000), "seedAudioToolOperation": "stem_separation", "generatedFromNodeId": "src-audio"},
			1: {"durationMs": int64(180000), "seedAudioToolOperation": "stem_separation", "generatedFromNodeId": "src-audio"},
			2: {"durationMs": int64(180000), "seedAudioToolOperation": "stem_separation", "generatedFromNodeId": "src-audio"},
		},
	}

	if !prepareVariableOutputs(doc, "stem-root", "stem-task", outputs, opts) {
		t.Fatal("expected stem separation expansion to modify doc")
	}
	if len(canvasDocNodes(doc)) != 4 {
		t.Fatalf("expected 4 nodes (source + 3 stems), got %d", len(canvasDocNodes(doc)))
	}
	if got := findCanvasNode(doc, "stem-root")["title"]; got != "人声" {
		t.Fatalf("expected root title 人声, got %v", got)
	}
	s1 := findCanvasNode(doc, "audio-output-stem-task-1")
	s2 := findCanvasNode(doc, "audio-output-stem-task-2")
	if s1 == nil || s2 == nil {
		t.Fatal("missing sibling stem nodes")
	}
	if s1["title"] != "伴奏" || s2["title"] != "音效" {
		t.Fatalf("unexpected sibling titles: %v / %v", s1["title"], s2["title"])
	}
	if s1["type"] != "audio" || nodeString(nodeMetadata(s1), "content") != "resource:r1" {
		t.Fatalf("unexpected sibling node payload: %#v", s1)
	}
	if conns := doc["connections"].([]any); len(conns) != 3 {
		t.Fatalf("expected 3 connections from source to stems, got %d", len(conns))
	}
	if prepareVariableOutputs(doc, "stem-root", "stem-task", outputs, opts) {
		t.Fatal("expected second pass to be idempotent")
	}

	// Deleting a sibling stem must not cause recovery to recreate it.
	doc["nodes"] = []any{source, findCanvasNode(doc, "stem-root"), s2}
	if prepareVariableOutputs(doc, "stem-root", "stem-task", outputs, opts) {
		t.Fatal("deleted stem sibling must not be resurrected")
	}
	if findCanvasNode(doc, "audio-output-stem-task-1") != nil {
		t.Fatal("deleted stem sibling was recreated")
	}
}

func TestPrepareVariableOutputsVideoTranslationSubtitlesAndReuse(t *testing.T) {
	source := map[string]any{
		"id":       "src-video",
		"type":     "video",
		"title":    "原片",
		"width":    360.0,
		"height":   220.0,
		"position": map[string]any{"x": 0.0, "y": 0.0},
		"metadata": map[string]any{},
	}
	root := map[string]any{
		"id":       "vid-out",
		"type":     "video",
		"title":    "原片 · 英语 (en)",
		"width":    360.0,
		"height":   220.0,
		"position": map[string]any{"x": 456.0, "y": 0.0},
		"metadata": map[string]any{"taskId": "vt-task", "content": "resource:v0", "status": "success"},
	}
	existingCompanion := map[string]any{
		"id":       "audio-reuse",
		"type":     "audio",
		"title":    "旧音频",
		"width":    320.0,
		"height":   120.0,
		"position": map[string]any{"x": 100.0, "y": 300.0},
		"metadata": map[string]any{"status": "loading", "generationSubmissionState": "submitting", "taskClientOperationId": "op-1"},
	}
	doc := map[string]any{
		"nodes":       []any{source, root, existingCompanion},
		"connections": []any{map[string]any{"id": "e0", "fromNodeId": "src-video", "toNodeId": "vid-out"}},
	}
	outputs := []TaskOutputBind{
		{NodeID: "vid-out", TaskID: "vt-task", OutputIndex: 0, MediaType: "video", Content: "resource:v0", StorageKey: "resource:v0", AssetID: "av0", EffectKey: "ekv0"},
		{NodeID: "audio-reuse", TaskID: "vt-task", OutputIndex: 1, MediaType: "audio", Content: "resource:a1", StorageKey: "resource:a1", AssetID: "aa1", EffectKey: "eka1"},
	}
	opts := VariableOutputOptions{
		SourceNodeID:      "src-video",
		Titles:            map[int]string{1: "英语 (en) 配音轨"},
		ReuseExisting:     map[int]bool{1: true},
		SubtitleEntries:   []map[string]any{{"index": 1, "startMs": int64(0), "endMs": int64(2000), "text": "Hello world"}},
		SubtitleUpdatedAt: "2026-12-29T06:00:00Z",
		ExtraMetadata:     map[int]map[string]any{1: {"seedAudioToolOperation": "video_translation", "generatedFromNodeId": "src-video"}},
	}
	if !prepareVariableOutputs(doc, "vid-out", "vt-task", outputs, opts) {
		t.Fatal("expected video_translation expansion to modify doc")
	}
	rootMeta := nodeMetadata(findCanvasNode(doc, "vid-out"))
	if subs, ok := rootMeta["subtitleEntries"].([]map[string]any); !ok || len(subs) != 1 {
		t.Fatalf("expected subtitleEntries attached to primary video node, got %#v", rootMeta["subtitleEntries"])
	}
	reused := findCanvasNode(doc, "audio-reuse")
	if reused["title"] != "原片 · 英语 (en) 配音轨" {
		t.Fatalf("expected companion audio title updated, got %v", reused["title"])
	}
	reusedMeta := nodeMetadata(reused)
	if nodeString(reusedMeta, "content") != "resource:a1" || reusedMeta["generationSubmissionState"] != nil {
		t.Fatalf("expected reused companion audio updated cleanly, got %#v", reusedMeta)
	}
	if len(doc["connections"].([]any)) != 2 {
		t.Fatalf("expected edge from src-video to audio-reuse, got %#v", doc["connections"])
	}
}

func TestPrepareVariableOutputsAgentPathInfersSourceFromConnections(t *testing.T) {
	source := map[string]any{
		"id":       "src-audio",
		"type":     "audio",
		"title":    "原曲",
		"width":    320.0,
		"height":   120.0,
		"position": map[string]any{"x": 40.0, "y": 80.0},
		"metadata": map[string]any{},
	}
	root := map[string]any{
		"id":       "stem-root",
		"type":     "audio",
		"title":    "音频",
		"width":    320.0,
		"height":   120.0,
		"position": map[string]any{"x": 456.0, "y": 80.0},
		"metadata": map[string]any{"taskId": "agent-stem", "content": "resource:r0", "status": "success"},
	}
	doc := map[string]any{
		"nodes":       []any{source, root},
		"connections": []any{map[string]any{"id": "e0", "fromNodeId": "src-audio", "toNodeId": "stem-root"}},
	}
	outputs := []TaskOutputBind{
		{NodeID: "stem-root", TaskID: "agent-stem", OutputIndex: 0, MediaType: "audio", Content: "resource:r0", StorageKey: "resource:r0", AssetID: "a0", EffectKey: "ek0"},
		{NodeID: "audio-output-agent-stem-1", TaskID: "agent-stem", OutputIndex: 1, MediaType: "audio", Content: "resource:r1", StorageKey: "resource:r1", AssetID: "a1", EffectKey: "ek1"},
	}
	opts := VariableOutputOptions{
		// Empty SourceNodeID simulates built-in Agent submission without metadata.sourceNodeId.
		SourceNodeID: "",
		Titles:       map[int]string{0: "人声", 1: "伴奏"},
		ExtraMetadata: map[int]map[string]any{
			1: {"seedAudioToolOperation": "stem_separation"},
		},
	}
	if !prepareVariableOutputs(doc, "stem-root", "agent-stem", outputs, opts) {
		t.Fatal("expected agent-path stem expansion to modify doc")
	}
	conns := doc["connections"].([]any)
	if len(conns) != 2 {
		t.Fatalf("expected inferred edge from src-audio to sibling stem, got %#v", conns)
	}
	sibling := findCanvasNode(doc, "audio-output-agent-stem-1")
	if sibling == nil || nodeString(nodeMetadata(sibling), "generatedFromNodeId") != "src-audio" {
		t.Fatalf("expected sibling generatedFromNodeId=src-audio, got %#v", sibling)
	}
	sx, _ := seedreamNodePosition(sibling)
	if sx != 40.0+320.0+96.0 {
		t.Fatalf("expected sibling anchored next to inferred source x=456, got %v", sx)
	}
}

func TestPrepareVariableOutputsReuseGuardAndRootEditPreservation(t *testing.T) {
	source := map[string]any{
		"id":       "src-video",
		"type":     "video",
		"title":    "短剧01",
		"width":    360.0,
		"height":   220.0,
		"position": map[string]any{"x": 0.0, "y": 0.0},
		"metadata": map[string]any{},
	}
	root := map[string]any{
		"id":       "vid-out",
		"type":     "video",
		"title":    "短剧01 · 英语",
		"width":    360.0,
		"height":   220.0,
		"position": map[string]any{"x": 456.0, "y": 0.0},
		"metadata": map[string]any{
			"taskId":                  "vt-task",
			"content":                 "resource:v0",
			"status":                  "success",
			"prompt":                  "user-edited-prompt",
			"durationMs":              float64(1234567),
			"generationOutputNodeIds": []any{"vid-out", "audio-reuse"},
		},
	}
	// Companion node already replaced by a newer client operation -> must NOT be overwritten.
	companion := map[string]any{
		"id":       "audio-reuse",
		"type":     "audio",
		"title":    "新任务音频",
		"width":    320.0,
		"height":   120.0,
		"position": map[string]any{"x": 100.0, "y": 300.0},
		"metadata": map[string]any{"status": "loading", "taskClientOperationId": "newer-op", "content": "resource:new"},
	}
	doc := map[string]any{"nodes": []any{source, root, companion}, "connections": []any{}}
	outputs := []TaskOutputBind{
		{NodeID: "vid-out", TaskID: "vt-task", OutputIndex: 0, MediaType: "video", Content: "resource:v0", StorageKey: "resource:v0", AssetID: "av0", EffectKey: "ekv0"},
		{NodeID: "audio-reuse", TaskID: "vt-task", OutputIndex: 1, MediaType: "audio", Content: "resource:a1", StorageKey: "resource:a1", AssetID: "aa1", EffectKey: "eka1"},
	}
	opts := VariableOutputOptions{
		SourceNodeID:              "src-video",
		ExpectedClientOperationID: "old-op",
		ReuseExisting:             map[int]bool{1: true},
		ExtraMetadata:             map[int]map[string]any{0: {"prompt": "default-prompt", "durationMs": int64(1234567)}},
	}
	if prepareVariableOutputs(doc, "vid-out", "vt-task", outputs, opts) {
		t.Fatal("expected already-expanded root with numeric-equal durationMs and user prompt to stay untouched")
	}
	if got := nodeString(nodeMetadata(findCanvasNode(doc, "vid-out")), "prompt"); got != "user-edited-prompt" {
		t.Fatalf("user-edited root prompt was overwritten: %q", got)
	}
	// Reset tombstone and verify ReuseExisting refuses mismatched clientOperationId.
	rootMeta := nodeMetadata(findCanvasNode(doc, "vid-out"))
	delete(rootMeta, "generationOutputNodeIds")
	findCanvasNode(doc, "vid-out")["metadata"] = rootMeta
	_ = prepareVariableOutputs(doc, "vid-out", "vt-task", outputs, opts)
	if got := nodeString(nodeMetadata(findCanvasNode(doc, "audio-reuse")), "content"); got != "resource:new" {
		t.Fatalf("mismatched companion node was overwritten: %q", got)
	}

	// Verify matching companion node clears stale audio metadata and updates title with source prefix.
	compMeta := nodeMetadata(findCanvasNode(doc, "audio-reuse"))
	compMeta["taskClientOperationId"] = "old-op"
	compMeta["durationMs"] = int64(99999)
	compMeta["previewContent"] = "stale-preview"
	compMeta["audioFormat"] = "wav"
	findCanvasNode(doc, "audio-reuse")["metadata"] = compMeta
	delete(rootMeta, "generationOutputNodeIds")
	findCanvasNode(doc, "vid-out")["metadata"] = rootMeta
	opts.Titles = map[int]string{1: "英语 (en) 配音轨"}
	if !prepareVariableOutputs(doc, "vid-out", "vt-task", outputs, opts) {
		t.Fatal("expected matching companion node to be reused")
	}
	reused := findCanvasNode(doc, "audio-reuse")
	if reused["title"] != "短剧01 · 英语 (en) 配音轨" {
		t.Fatalf("expected source-prefixed title, got %v", reused["title"])
	}
	reusedMeta := nodeMetadata(reused)
	if reusedMeta["previewContent"] != nil || reusedMeta["audioFormat"] != nil || reusedMeta["durationMs"] != nil {
		t.Fatalf("stale audio metadata was not cleared on reuse: %#v", reusedMeta)
	}
}
