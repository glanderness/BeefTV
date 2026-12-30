package assistantturns

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestDiffCanvasTakeoverSnapshots_DetectsPromptAddRemoveEdge(t *testing.T) {
	beforeRaw := json.RawMessage(`{
		"revision": 10,
		"nodes": [
			{"id": "n1", "type": "image", "title": "镜1首帧", "position": {"x": 100, "y": 100}, "metadata": {"prompt": "阳光海滩", "model": "seedream-5.0"}},
			{"id": "n2", "type": "image", "title": "镜2首帧", "position": {"x": 400, "y": 100}, "metadata": {"prompt": "旧提示词"}},
			{"id": "n3", "type": "text", "title": "废弃备注", "position": {"x": 700, "y": 100}, "content": "删掉"}
		],
		"connections": [
			{"id": "e1", "fromNodeId": "n1", "toNodeId": "n2"}
		]
	}`)
	afterRaw := json.RawMessage(`{
		"revision": 13,
		"nodes": [
			{"id": "n1", "type": "image", "title": "镜1首帧", "position": {"x": 100, "y": 100}, "metadata": {"prompt": "阳光海滩", "model": "seedream-5.0"}},
			{"id": "n2", "type": "image", "title": "镜2首帧", "position": {"x": 400, "y": 100}, "metadata": {"prompt": "雨夜霓虹街景"}},
			{"id": "n4", "type": "video", "title": "镜2视频", "position": {"x": 720, "y": 100}, "metadata": {"prompt": "镜头推进"}}
		],
		"connections": [
			{"id": "e1", "fromNodeId": "n1", "toNodeId": "n2"},
			{"id": "e2", "fromNodeId": "n2", "toNodeId": "n4"}
		]
	}`)

	before := CaptureCanvasTakeoverSnapshot(beforeRaw)
	after := CaptureCanvasTakeoverSnapshot(afterRaw)
	diff := DiffCanvasTakeoverSnapshots(before, after)

	if !diff.Changed {
		t.Fatalf("expected diff.Changed=true")
	}
	if diff.RevisionBefore != 10 || diff.RevisionAfter != 13 {
		t.Fatalf("unexpected revisions: %d -> %d", diff.RevisionBefore, diff.RevisionAfter)
	}
	if len(diff.UpdatedNodes) != 1 || !strings.Contains(diff.UpdatedNodes[0], "镜2首帧") || !strings.Contains(diff.UpdatedNodes[0], "提示词") {
		t.Fatalf("unexpected updated nodes: %+v", diff.UpdatedNodes)
	}
	if len(diff.AddedNodes) != 1 || !strings.Contains(diff.AddedNodes[0], "镜2视频") {
		t.Fatalf("unexpected added nodes: %+v", diff.AddedNodes)
	}
	if len(diff.RemovedNodes) != 1 || !strings.Contains(diff.RemovedNodes[0], "废弃备注") {
		t.Fatalf("unexpected removed nodes: %+v", diff.RemovedNodes)
	}
	if diff.AddedEdges != 1 || diff.RemovedEdges != 0 {
		t.Fatalf("unexpected edges diff: +%d -%d", diff.AddedEdges, diff.RemovedEdges)
	}
	if !strings.Contains(diff.Summary, "修改了 1 个节点") || !strings.Contains(diff.Summary, "新增了 1 个节点") || !strings.Contains(diff.Summary, "删除了 1 个节点") {
		t.Fatalf("unexpected summary: %s", diff.Summary)
	}
}

func TestDiffCanvasTakeoverSnapshots_NoChange(t *testing.T) {
	raw := json.RawMessage(`{
		"revision": 5,
		"nodes": [{"id": "n1", "type": "image", "title": "镜1", "position": {"x": 100, "y": 100}, "metadata": {"prompt": "same"}}],
		"connections": []
	}`)
	before := CaptureCanvasTakeoverSnapshot(raw)
	after := CaptureCanvasTakeoverSnapshot(raw)
	diff := DiffCanvasTakeoverSnapshots(before, after)
	if diff.Changed {
		t.Fatalf("expected Changed=false, got %+v", diff)
	}
	if diff.Summary != "" {
		t.Fatalf("expected empty summary, got %q", diff.Summary)
	}
}
