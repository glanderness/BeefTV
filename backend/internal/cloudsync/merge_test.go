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

func TestMergeCanvasPayloadsConcurrentNonFrameCreatesCollapsedFrameAndStripsBatchFields(t *testing.T) {
	base := `{
		"id":"c1","title":"双人协作画布",
		"nodes":[
			{"id":"shot-1","type":"text","title":"开场旁白","parentId":"old-parent","position":{"x":100,"y":200},"width":320,"height":180,"metadata":{"prompt":"旧旁白","isBatchRoot":true,"batchChildIds":["c-1"],"batchRootId":"shot-1"}}
		],
		"connections":[]
	}`
	remote := `{
		"id":"c1","title":"双人协作画布",
		"nodes":[
			{"id":"shot-1","type":"text","title":"开场旁白","parentId":"old-parent","position":{"x":100,"y":200},"width":320,"height":180,"metadata":{"prompt":"云端版本","isBatchRoot":true,"batchChildIds":["c-1"],"batchRootId":"shot-1"}}
		],
		"connections":[]
	}`
	local := `{
		"id":"c1","title":"双人协作画布",
		"nodes":[
			{"id":"shot-1","type":"text","title":"开场旁白","parentId":"old-parent","isBatchRoot":true,"batchChildIds":["c-1"],"batchRootId":"shot-1","position":{"x":100,"y":200},"width":320,"height":180,"metadata":{"prompt":"本地版本","isBatchRoot":true,"batchChildIds":["c-1"],"batchRootId":"shot-1"}}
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
	if !strings.HasPrefix(info.ConflictFrameID, "shot-1__conflict_frame_") {
		t.Fatalf("expected native conflict frame id, got %q", info.ConflictFrameID)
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
	// Primary remote node + collapsed conflict frame + child conflict copy = 3 nodes.
	if len(doc.Nodes) != 3 {
		t.Fatalf("expected 3 nodes (primary + frame + child), got %d", len(doc.Nodes))
	}

	primary := doc.Nodes[0]
	frame := doc.Nodes[1]
	child := doc.Nodes[2]

	if primary["id"] != "shot-1" || primary["metadata"].(map[string]any)["prompt"] != "云端版本" {
		t.Fatalf("expected remote node as primary, got %+v", primary)
	}
	// Verify native collapsed Frame structure matching canvas-frame.ts.
	if frame["id"] != info.ConflictFrameID || frame["type"] != "frame" || frame["title"] != wantTitle {
		t.Fatalf("unexpected conflict frame: %+v", frame)
	}
	if frame["width"].(float64) != 240 || frame["height"].(float64) != 144 {
		t.Fatalf("expected collapsed frame 240x144, got %vx%v", frame["width"], frame["height"])
	}
	fPos := frame["position"].(map[string]any)
	// Primary is at (100, 200) with height 180 -> conflict frame sits cleanly below at (100, 428) with zero overlap.
	if fPos["x"].(float64) != 100 || fPos["y"].(float64) != 428 {
		t.Fatalf("expected frame placed cleanly below primary => (100,428), got %+v", fPos)
	}
	fMeta := frame["metadata"].(map[string]any)
	fFrame := fMeta["frame"].(map[string]any)
	if fFrame["collapsed"] != true || fFrame["expandedWidth"].(float64) != 368 || fFrame["expandedHeight"].(float64) != 260 {
		t.Fatalf("unexpected frame.metadata.frame: %+v", fFrame)
	}
	if fMeta["conflictCopy"] != true || fMeta["conflictSourceNodeId"] != "shot-1" || fMeta["conflictAuthor"] != "Win-Studio" {
		t.Fatalf("unexpected frame conflict metadata: %+v", fMeta)
	}

	// Verify child conflict copy inside the Frame: no dead top-level collapsed, batch fields stripped.
	if child["id"] != info.ConflictNodeID || child["parentId"] != info.ConflictFrameID || child["title"] != wantTitle {
		t.Fatalf("unexpected child conflict node: %+v", child)
	}
	if _, hasDead := child["collapsed"]; hasDead {
		t.Fatalf("must not write dead top-level collapsed field on child: %+v", child)
	}
	for _, stripped := range []string{"isBatchRoot", "batchChildIds", "batchRootId"} {
		if _, exists := child[stripped]; exists {
			t.Fatalf("expected top-level %s stripped on conflict copy", stripped)
		}
		if _, exists := child["metadata"].(map[string]any)[stripped]; exists {
			t.Fatalf("expected metadata.%s stripped on conflict copy", stripped)
		}
	}
	cPos := child["position"].(map[string]any)
	if cPos["x"].(float64) != 124 || cPos["y"].(float64) != 488 {
		t.Fatalf("expected child positioned at frame+(24,60)=(124,488), got %+v", cPos)
	}
	cMeta := child["metadata"].(map[string]any)
	if cMeta["prompt"] != "本地版本" || cMeta["conflictCopy"] != true {
		t.Fatalf("unexpected child metadata: %+v", cMeta)
	}
}

func TestMergeCanvasPayloadsConcurrentFrameNodeCollapsesDirectly(t *testing.T) {
	base := `{"id":"c1","nodes":[{"id":"f1","type":"frame","title":"分镜组","position":{"x":50,"y":60},"width":600,"height":400,"metadata":{"frame":{"collapsed":false,"expandedWidth":600,"expandedHeight":400}}}],"connections":[]}`
	remote := `{"id":"c1","nodes":[{"id":"f1","type":"frame","title":"分镜组-云端","position":{"x":50,"y":60},"width":600,"height":400,"metadata":{"frame":{"collapsed":false,"expandedWidth":600,"expandedHeight":400}}}],"connections":[]}`
	local := `{"id":"c1","nodes":[{"id":"f1","type":"frame","title":"分镜组-本地","parentId":"outer","position":{"x":50,"y":60},"width":600,"height":400,"metadata":{"frame":{"collapsed":false,"expandedWidth":600,"expandedHeight":400}}}],"connections":[]}`

	res, err := MergeCanvasPayloads(base, remote, local, "Mac")
	if err != nil {
		t.Fatalf("MergeCanvasPayloads: %v", err)
	}
	if res.ConflictCount != 1 || res.ConflictNodes[0].ConflictFrameID != "" {
		t.Fatalf("expected direct collapsed frame conflict without extra wrapper, got %+v", res.ConflictNodes)
	}
	var doc struct {
		Nodes []map[string]any `json:"nodes"`
	}
	_ = json.Unmarshal([]byte(res.PayloadJSON), &doc)
	if len(doc.Nodes) != 2 {
		t.Fatalf("expected 2 frame nodes, got %d", len(doc.Nodes))
	}
	copyFrame := doc.Nodes[1]
	if _, hasParent := copyFrame["parentId"]; hasParent {
		t.Fatal("expected old parentId stripped from conflicting frame")
	}
	if copyFrame["width"].(float64) != 240 || copyFrame["height"].(float64) != 144 {
		t.Fatalf("expected collapsed frame 240x144, got %vx%v", copyFrame["width"], copyFrame["height"])
	}
	fMeta := copyFrame["metadata"].(map[string]any)["frame"].(map[string]any)
	if fMeta["collapsed"] != true || fMeta["expandedWidth"].(float64) != 600 || fMeta["expandedHeight"].(float64) != 400 {
		t.Fatalf("unexpected frame metadata: %+v", fMeta)
	}
}

func TestMergeCanvasPayloadsIgnoresVolatileTimestampsAndNumericFormatting(t *testing.T) {
	base := `{"id":"c1","nodes":[{"id":"n1","title":"旧","position":{"x":100,"y":200},"updatedAt":"2026-01-01T00:00:00Z"}],"connections":[]}`
	remote := `{"id":"c1","nodes":[{"id":"n1","title":"旧","position":{"x":100.0,"y":200.0},"updatedAt":"2026-05-01T00:00:00Z"}],"connections":[]}`
	local := `{"id":"c1","nodes":[{"id":"n1","title":"本地改","position":{"x":100,"y":200},"updatedAt":"2026-06-01T00:00:00Z"}],"connections":[]}`

	res, err := MergeCanvasPayloads(base, remote, local, "Mac")
	if err != nil {
		t.Fatalf("MergeCanvasPayloads: %v", err)
	}
	if res.ConflictCount != 0 {
		t.Fatalf("expected 0 conflicts when remote only changed timestamp/numeric format, got %d", res.ConflictCount)
	}
	var doc struct {
		Nodes []map[string]any `json:"nodes"`
	}
	_ = json.Unmarshal([]byte(res.PayloadJSON), &doc)
	if len(doc.Nodes) != 1 || doc.Nodes[0]["title"] != "本地改" {
		t.Fatalf("expected local change to win cleanly, got %+v", doc.Nodes)
	}
}

func TestMergeDrawingsPropagatesDeletionsAndEdits(t *testing.T) {
	base := []SyncDrawingRef{
		{DrawingID: "d-keep", Engine: "sketch", SnapshotJSON: `{"a":1}`},
		{DrawingID: "d-remote-del", Engine: "sketch", SnapshotJSON: `{"b":1}`},
		{DrawingID: "d-local-del", Engine: "sketch", SnapshotJSON: `{"c":1}`},
		{DrawingID: "d-del-vs-edit", Engine: "sketch", SnapshotJSON: `{"d":1}`},
	}
	remote := []SyncDrawingRef{
		{DrawingID: "d-keep", Engine: "sketch", SnapshotJSON: `{"a":2}`},
		{DrawingID: "d-local-del", Engine: "sketch", SnapshotJSON: `{"c":1}`},
		{DrawingID: "d-remote-add", Engine: "sketch", SnapshotJSON: `{"r":1}`},
	}
	local := []SyncDrawingRef{
		{DrawingID: "d-keep", Engine: "sketch", SnapshotJSON: `{"a":1}`},
		{DrawingID: "d-remote-del", Engine: "sketch", SnapshotJSON: `{"b":1}`},
		{DrawingID: "d-del-vs-edit", Engine: "sketch", SnapshotJSON: `{"d":2}`},
		{DrawingID: "d-local-add", Engine: "sketch", SnapshotJSON: `{"l":1}`},
	}

	merged := MergeDrawings(base, remote, local)
	byID := indexDrawings(merged)
	if _, ok := byID["d-remote-del"]; ok {
		t.Fatal("d-remote-del should have been deleted")
	}
	if _, ok := byID["d-local-del"]; ok {
		t.Fatal("d-local-del should have been deleted")
	}
	if byID["d-keep"].SnapshotJSON != `{"a":2}` {
		t.Fatalf("expected remote edit on d-keep, got %+v", byID["d-keep"])
	}
	if byID["d-del-vs-edit"].SnapshotJSON != `{"d":2}` {
		t.Fatalf("expected locally modified d-del-vs-edit preserved, got %+v", byID["d-del-vs-edit"])
	}
	if _, ok := byID["d-remote-add"]; !ok {
		t.Fatal("expected d-remote-add kept")
	}
	if _, ok := byID["d-local-add"]; !ok {
		t.Fatal("expected d-local-add kept")
	}
}

func TestMergeCanvasPayloadsReconcilesFolderMetaOnUngroupAndCrossFolderMove(t *testing.T) {
	// 1. Local ungrouped while remote edited a node -> merged folderId="" and libraryFolder removed.
	base := `{"id":"c1","folderId":"f1","libraryFolder":{"id":"f1","name":"项目A"},"nodes":[{"id":"n1","title":"旧"}],"connections":[]}`
	remote := `{"id":"c1","folderId":"f1","libraryFolder":{"id":"f1","name":"项目A"},"nodes":[{"id":"n1","title":"云端改"}],"connections":[]}`
	localUngrouped := `{"id":"c1","folderId":"","nodes":[{"id":"n1","title":"旧"}],"connections":[]}`

	res1, err := MergeCanvasPayloads(base, remote, localUngrouped, "Mac")
	if err != nil {
		t.Fatalf("merge ungroup: %v", err)
	}
	folderID1, folderMeta1 := extractFolderMetaFromPayload(res1.PayloadJSON, "f1", "项目A")
	if folderID1 != "" || folderMeta1 != nil {
		t.Fatalf("expected ungrouped merge result without fallback, got folderID=%q meta=%+v payload=%s", folderID1, folderMeta1, res1.PayloadJSON)
	}

	// 2. Remote renamed f1 while local moved canvas to f2 -> merged folderId="f2" AND libraryFolder matches f2 (not f1).
	remoteRenamed := `{"id":"c1","folderId":"f1","libraryFolder":{"id":"f1","name":"项目A-改名"},"nodes":[{"id":"n1","title":"旧"}],"connections":[]}`
	localMoved := `{"id":"c1","folderId":"f2","libraryFolder":{"id":"f2","name":"项目B"},"nodes":[{"id":"n1","title":"旧"}],"connections":[]}`

	res2, err := MergeCanvasPayloads(base, remoteRenamed, localMoved, "Mac")
	if err != nil {
		t.Fatalf("merge cross-folder move: %v", err)
	}
	folderID2, folderMeta2 := extractFolderMetaFromPayload(res2.PayloadJSON, "f1", "项目A-改名")
	if folderID2 != "f2" || folderMeta2 == nil || folderMeta2.ID != "f2" || folderMeta2.Name != "项目B" {
		t.Fatalf("expected consistent f2/项目B after merge, got id=%q meta=%+v payload=%s", folderID2, folderMeta2, res2.PayloadJSON)
	}
}

func TestMergeCanvasPayloadsPrunesEmptyConflictWrapperFrameButKeepsUserEmptyFrame(t *testing.T) {
	// Base had a conflict wrapper frame + child + a normal user empty frame.
	// Remote (restored revision) removed the conflict wrapper frame and child.
	// Local expanded the conflict wrapper frame (collapsed=false) without modifying the child.
	base := `{
		"id":"c1",
		"nodes":[
			{"id":"n1","type":"text","title":"文本","position":{"x":100,"y":100},"width":300,"height":200},
			{"id":"n1__conflict_frame_abc","type":"frame","title":"文本（冲突副本 · Mac）","position":{"x":100,"y":348},"width":240,"height":144,"metadata":{"conflictCopy":true,"conflictSourceNodeId":"n1","frame":{"collapsed":true,"expandedWidth":360,"expandedHeight":260}}},
			{"id":"n1__conflict_abc","type":"text","parentId":"n1__conflict_frame_abc","title":"文本（冲突副本 · Mac）","position":{"x":124,"y":408},"width":300,"height":200,"metadata":{"conflictCopy":true}},
			{"id":"user-frame-1","type":"frame","title":"空分镜框","position":{"x":600,"y":100},"width":400,"height":300,"metadata":{"frame":{"collapsed":false}}}
		],
		"connections":[]
	}`
	remote := `{
		"id":"c1",
		"nodes":[
			{"id":"n1","type":"text","title":"文本","position":{"x":100,"y":100},"width":300,"height":200},
			{"id":"user-frame-1","type":"frame","title":"空分镜框","position":{"x":600,"y":100},"width":400,"height":300,"metadata":{"frame":{"collapsed":false}}}
		],
		"connections":[]
	}`
	local := `{
		"id":"c1",
		"nodes":[
			{"id":"n1","type":"text","title":"文本","position":{"x":100,"y":100},"width":300,"height":200},
			{"id":"n1__conflict_frame_abc","type":"frame","title":"文本（冲突副本 · Mac）","position":{"x":100,"y":348},"width":360,"height":260,"metadata":{"conflictCopy":true,"conflictSourceNodeId":"n1","frame":{"collapsed":false,"expandedWidth":360,"expandedHeight":260}}},
			{"id":"n1__conflict_abc","type":"text","parentId":"n1__conflict_frame_abc","title":"文本（冲突副本 · Mac）","position":{"x":124,"y":408},"width":300,"height":200,"metadata":{"conflictCopy":true}},
			{"id":"user-frame-1","type":"frame","title":"空分镜框","position":{"x":600,"y":100},"width":400,"height":300,"metadata":{"frame":{"collapsed":false}}}
		],
		"connections":[]
	}`

	res, err := MergeCanvasPayloads(base, remote, local, "Mac")
	if err != nil {
		t.Fatalf("MergeCanvasPayloads: %v", err)
	}
	var doc struct {
		Nodes []map[string]any `json:"nodes"`
	}
	if err := json.Unmarshal([]byte(res.PayloadJSON), &doc); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	ids := map[string]bool{}
	for _, n := range doc.Nodes {
		ids[n["id"].(string)] = true
	}
	if ids["n1__conflict_frame_abc"] || ids["n1__conflict_abc"] {
		t.Fatalf("expected empty orphan conflict wrapper frame pruned, got nodes=%v", ids)
	}
	if !ids["n1"] || !ids["user-frame-1"] {
		t.Fatalf("expected primary node and user empty frame preserved, got nodes=%v", ids)
	}
}
