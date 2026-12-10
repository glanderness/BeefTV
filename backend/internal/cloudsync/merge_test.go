package cloudsync

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestMergeCanvasPayloadsDisjointEditsMergeCleanly(t *testing.T) {
	base := `{
		"id":"c1","title":"分镜草稿",
		"viewport":{"x":0,"y":0,"k":1},
		"nodes":[
			{"id":"n1","type":"text","title":"镜头1","position":{"x":100,"y":100},"width":300,"height":200,"metadata":{"content":"初稿1"}},
			{"id":"n2","type":"text","title":"镜头2","position":{"x":500,"y":100},"width":300,"height":200,"metadata":{"content":"初稿2"}}
		],
		"connections":[
			{"id":"e1","fromNodeId":"n1","toNodeId":"n2"}
		]
	}`
	remote := `{
		"id":"c1","title":"分镜草稿",
		"viewport":{"x":200,"y":50,"k":1.2},
		"nodes":[
			{"id":"n1","type":"text","title":"镜头1-云端润色","position":{"x":100,"y":100},"width":300,"height":200,"metadata":{"content":"云端修改1"}},
			{"id":"n2","type":"text","title":"镜头2","position":{"x":500,"y":100},"width":300,"height":200,"metadata":{"content":"初稿2"}},
			{"id":"n3","type":"image","title":"云端新图","position":{"x":900,"y":100},"width":320,"height":240}
		],
		"connections":[
			{"id":"e1","fromNodeId":"n1","toNodeId":"n2"},
			{"id":"e2","fromNodeId":"n2","toNodeId":"n3"}
		]
	}`
	local := `{
		"id":"c1","title":"分镜草稿",
		"viewport":{"x":-40,"y":10,"k":0.8},
		"nodes":[
			{"id":"n1","type":"text","title":"镜头1","position":{"x":100,"y":100},"width":300,"height":200,"metadata":{"content":"初稿1"}},
			{"id":"n2","type":"text","title":"镜头2-本地精修","position":{"x":520,"y":140},"width":300,"height":200,"metadata":{"content":"本地修改2"}},
			{"id":"n4","type":"video","title":"本地新视频","position":{"x":500,"y":420},"width":320,"height":240}
		],
		"connections":[
			{"id":"e1","fromNodeId":"n1","toNodeId":"n2"},
			{"id":"e3","fromNodeId":"n2","toNodeId":"n4"}
		]
	}`

	res, err := MergeCanvasPayloads(base, remote, local, "MacBook-Pro")
	if err != nil {
		t.Fatalf("MergeCanvasPayloads: %v", err)
	}
	if res.ConflictCount != 0 || len(res.ConflictNodes) != 0 {
		t.Fatalf("expected 0 conflicts, got %d: %+v", res.ConflictCount, res.ConflictNodes)
	}

	var merged struct {
		Viewport    map[string]float64 `json:"viewport"`
		Nodes       []map[string]any   `json:"nodes"`
		Connections []map[string]any   `json:"connections"`
	}
	if err := json.Unmarshal([]byte(res.PayloadJSON), &merged); err != nil {
		t.Fatalf("unmarshal merged: %v", err)
	}
	if len(merged.Nodes) != 4 {
		t.Fatalf("expected 4 nodes, got %d", len(merged.Nodes))
	}
	byID := map[string]map[string]any{}
	for _, n := range merged.Nodes {
		byID[n["id"].(string)] = n
	}
	if byID["n1"]["title"] != "镜头1-云端润色" {
		t.Fatalf("expected remote edit on n1, got %v", byID["n1"]["title"])
	}
	if byID["n2"]["title"] != "镜头2-本地精修" {
		t.Fatalf("expected local edit on n2, got %v", byID["n2"]["title"])
	}
	if byID["n3"] == nil || byID["n4"] == nil {
		t.Fatalf("expected both n3 and n4 added nodes, got keys=%v", byID)
	}
	if len(merged.Connections) != 3 {
		t.Fatalf("expected 3 connections, got %d", len(merged.Connections))
	}
	if merged.Viewport["x"] != -40 {
		t.Fatalf("expected local viewport preserved, got %+v", merged.Viewport)
	}
}

func TestMergeCanvasPayloadsConcurrentSameNodeCreatesCollapsedConflictCopy(t *testing.T) {
	base := `{
		"id":"c1","title":"双人协作画布",
		"nodes":[
			{"id":"shot-1","type":"text","title":"开场旁白","position":{"x":100,"y":200},"width":300,"height":180,"data":{"prompt":"旧旁白"},"metadata":{"prompt":"旧旁白"}}
		],
		"connections":[]
	}`
	remote := `{
		"id":"c1","title":"双人协作画布",
		"nodes":[
			{"id":"shot-1","type":"text","title":"开场旁白","position":{"x":100,"y":200},"width":300,"height":180,"data":{"prompt":"云端版本"},"metadata":{"prompt":"云端版本"}}
		],
		"connections":[]
	}`
	local := `{
		"id":"c1","title":"双人协作画布",
		"nodes":[
			{"id":"shot-1","type":"text","title":"开场旁白","position":{"x":100,"y":200},"width":300,"height":180,"data":{"prompt":"本地版本"},"metadata":{"prompt":"本地版本"}}
		],
		"connections":[]
	}`

	res, err := MergeCanvasPayloads(base, remote, local, "Win-Studio")
	if err != nil {
		t.Fatalf("MergeCanvasPayloads: %v", err)
	}
	if res.ConflictCount != 1 || len(res.ConflictNodes) != 1 {
		t.Fatalf("expected 1 conflict, got %d: %+v", res.ConflictCount, res.ConflictNodes)
	}
	info := res.ConflictNodes[0]
	if info.OriginalNodeID != "shot-1" {
		t.Fatalf("unexpected original id: %+v", info)
	}
	if !strings.HasPrefix(info.ConflictNodeID, "shot-1__conflict_") {
		t.Fatalf("unexpected conflict node id: %s", info.ConflictNodeID)
	}
	wantTitle := "开场旁白（冲突副本 · Win-Studio）"
	if info.ConflictTitle != wantTitle {
		t.Fatalf("want conflict title %q, got %q", wantTitle, info.ConflictTitle)
	}

	var doc struct {
		Nodes []map[string]any `json:"nodes"`
	}
	if err := json.Unmarshal([]byte(res.PayloadJSON), &doc); err != nil {
		t.Fatalf("unmarshal merged: %v", err)
	}
	if len(doc.Nodes) != 2 {
		t.Fatalf("expected primary + conflict copy = 2 nodes, got %d", len(doc.Nodes))
	}

	primary := doc.Nodes[0]
	conflict := doc.Nodes[1]
	if primary["id"] != "shot-1" {
		t.Fatalf("expected primary id shot-1, got %v", primary["id"])
	}
	if primary["metadata"].(map[string]any)["prompt"] != "云端版本" {
		t.Fatalf("expected remote node as primary, got %+v", primary["metadata"])
	}
	if conflict["id"] != info.ConflictNodeID {
		t.Fatalf("conflict id mismatch: %v != %s", conflict["id"], info.ConflictNodeID)
	}
	if conflict["title"] != wantTitle {
		t.Fatalf("conflict title mismatch: %v", conflict["title"])
	}
	if conflict["collapsed"] != true {
		t.Fatalf("expected top-level collapsed=true, got %v", conflict["collapsed"])
	}
	if conflict["data"].(map[string]any)["collapsed"] != true {
		t.Fatalf("expected data.collapsed=true, got %+v", conflict["data"])
	}
	meta := conflict["metadata"].(map[string]any)
	if meta["conflictCopy"] != true || meta["conflictSourceNodeId"] != "shot-1" || meta["conflictAuthor"] != "Win-Studio" {
		t.Fatalf("unexpected conflict metadata: %+v", meta)
	}
	if meta["prompt"] != "本地版本" {
		t.Fatalf("expected local content preserved in conflict copy, got %+v", meta)
	}
	pos := conflict["position"].(map[string]any)
	if pos["x"].(float64) != 148 || pos["y"].(float64) != 248 {
		t.Fatalf("expected position offset (+48,+48) => (148,248), got %+v", pos)
	}
}

func TestMergeCanvasPayloadsIdenticalEditsDoNotCreateConflict(t *testing.T) {
	base := `{"id":"c1","nodes":[{"id":"n1","title":"旧","position":{"x":0,"y":0}}],"connections":[]}`
	same := `{"id":"c1","nodes":[{"id":"n1","title":"同步改动","position":{"x":10,"y":20}}],"connections":[]}`

	res, err := MergeCanvasPayloads(base, same, same, "Mac")
	if err != nil {
		t.Fatalf("MergeCanvasPayloads: %v", err)
	}
	if res.ConflictCount != 0 {
		t.Fatalf("identical edits should produce 0 conflicts, got %d", res.ConflictCount)
	}
	var doc struct {
		Nodes []map[string]any `json:"nodes"`
	}
	_ = json.Unmarshal([]byte(res.PayloadJSON), &doc)
	if len(doc.Nodes) != 1 {
		t.Fatalf("expected 1 node, got %d", len(doc.Nodes))
	}
}

func TestComputeContentHashIgnoresVolatileMetadata(t *testing.T) {
	p1 := `{"id":"c1","title":"测试","revision":1,"updatedAt":"2026-01-01T00:00:00Z","viewport":{"x":0,"y":0,"k":1},"nodes":[{"id":"n1","title":"A"}],"connections":[]}`
	p2 := `{"id":"c1","title":"测试","revision":9,"updatedAt":"2026-12-10T12:00:00Z","viewport":{"x":999,"y":888,"k":2.5},"nodes":[{"id":"n1","title":"A"}],"connections":[]}`
	h1 := ComputeContentHash("测试", p1, nil)
	h2 := ComputeContentHash("测试", p2, nil)
	if h1 != h2 || len(h1) != 64 {
		t.Fatalf("expected identical 64-char hashes, got %q vs %q", h1, h2)
	}
	p3 := `{"id":"c1","title":"测试","revision":9,"nodes":[{"id":"n1","title":"B"}],"connections":[]}`
	if ComputeContentHash("测试", p3, nil) == h1 {
		t.Fatal("different node content produced same hash")
	}
}
