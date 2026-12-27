package operations_test

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/canvas/capability"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/operations"
)

func TestPhase1BVideoCapabilityExposesDraftAndTaskID(t *testing.T) {
	desc, ok := capability.BuiltinRegistry().Resolve("video")
	if !ok {
		t.Fatal("missing video capability descriptor")
	}
	for _, key := range []string{"draft", "videoDraftTaskId"} {
		if _, exists := desc.PatchFields[key]; !exists {
			t.Fatalf("video descriptor missing PatchField %q", key)
		}
	}
	if got := desc.PatchFields["draft"].Enum; len(got) != 2 || got[0] != "true" || got[1] != "false" {
		t.Fatalf("draft enum = %v, want [true false]", got)
	}
	if !desc.PatchFields["videoDraftTaskId"].Clearable || !desc.PatchFields["videoDraftTaskId"].ClearOnEmpty {
		t.Fatalf("videoDraftTaskId must be clearable on empty string")
	}
}

func TestPhase1BSplitShotOptionsAndEndFrameRange(t *testing.T) {
	opts, err := mediatools.NormalizeVideoShotSplitOptions(mediatools.VideoShotSplitOptions{
		CutsMs:           []int64{4000, 9000},
		CreateVideoClips: true,
		CreateKeyframes:  true,
		ExtractEndFrames: true,
	})
	if err != nil {
		t.Fatalf("NormalizeVideoShotSplitOptions: %v", err)
	}
	if !opts.ExtractEndFrames {
		t.Fatal("expected ExtractEndFrames to remain true")
	}
	shots, _ := mediatools.MergeSceneCutsToShots([]int64{4000, 9000}, 14000, 1500, 10)
	if len(shots) != 3 {
		t.Fatalf("expected 3 shots, got %d", len(shots))
	}
	for _, sh := range shots {
		if sh.EndKeyframeTimeMs <= sh.KeyframeTimeMs || sh.EndKeyframeTimeMs >= 14000 {
			t.Fatalf("invalid EndKeyframeTimeMs for shot %d: %+v", sh.ShotNumber, sh)
		}
	}
}

func TestPhase1BStoryboardFieldsApplyFactsAndPrepareUpgrades(t *testing.T) {
	h := newHarness(t)
	caller := operations.ManualCaller(false)

	// 1. Seed a shot clip, keyframe, entity card, and a storyboard node referencing them.
	seedDocRaw, err := h.service.UserCanvasProject(h.userID, h.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(seedDocRaw, &doc); err != nil {
		t.Fatal(err)
	}
	doc["nodes"] = append(doc["nodes"].([]any),
		map[string]any{
			"id": "shot-clip-1", "type": "video", "title": "原片 · 镜1",
			"position": map[string]any{"x": 0, "y": 400}, "width": 320, "height": 180,
			"metadata": map[string]any{"content": "https://example.com/s1.mp4", "sourceStartMs": 0, "sourceEndMs": 5000},
		},
		map[string]any{
			"id": "shot-kf-1", "type": "image", "title": "原片 · 镜1关键帧",
			"position": map[string]any{"x": 0, "y": 620}, "width": 320, "height": 180,
			"metadata": map[string]any{"content": "https://example.com/s1.png", "sourceStartMs": 0, "sourceEndMs": 5000},
		},
		map[string]any{
			"id": "shot-clip-2", "type": "video", "title": "原片 · 镜2",
			"position": map[string]any{"x": 400, "y": 400}, "width": 320, "height": 180,
			"metadata": map[string]any{"content": "https://example.com/s2.mp4", "sourceStartMs": 5000, "sourceEndMs": 10000},
		},
		map[string]any{
			"id": "hero-card", "type": "text", "title": "主角卡",
			"position": map[string]any{"x": 0, "y": 0}, "width": 260, "height": 180,
			"metadata": map[string]any{"workflowKind": "character", "characterAssetId": "asset-hero"},
		},
	)
	encoded, _ := json.Marshal(doc)
	summary, err := h.service.UpsertUserCanvasProject(h.userID, encoded)
	if err != nil {
		t.Fatal(err)
	}
	h.revision = summary.Revision

	// Create storyboard with 2 rows (row 1 bound to motion + keyframe + hero-card; row 2 placeholder timecode in plotDescription).
	prep, err := h.execute(t, caller, "canvas.script.prepare", "phase1b-seed-sb", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revision,
		"script": map[string]any{
			"title": "复刻分镜表",
			"rows": []any{
				map[string]any{
					"durationSeconds": 5,
					"plotDescription": "[原片 00:00-00:05 · 5.0s] 待结合看片与听声补全画面动作、运镜与音效",
					"shotSize":        "全景",
					"camera":          "缓推",
					"assetBindings": []any{
						map[string]any{"nodeId": "shot-clip-1", "role": "motion"},
						map[string]any{"nodeId": "shot-kf-1", "role": "keyframe"},
						map[string]any{"nodeId": "hero-card", "role": "character"},
					},
				},
				map[string]any{
					"durationSeconds": 5,
					"plotDescription": "[原片 00:05-00:10 · 5.0s] 待结合看片与听声补全画面动作、运镜与音效",
					"assetBindings": []any{
						map[string]any{"nodeId": "shot-clip-2", "role": "motion"},
					},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("seed storyboard failed: %v", err)
	}
	sbID := prep.Result.(map[string]any)["nodeId"].(string)
	h.revision = prep.Revision

	// 2. Apply MediaFactIR via canvas.script.apply_facts; verify cinematography fields, prompts, and preserved bindings.
	factIR := map[string]any{
		"version":   1,
		"mediaMeta": map[string]any{"durationSec": 10, "analyzedSec": 10, "hasAudio": true},
		"styleDNA": map[string]any{
			"visualStyle":  "写实暗黑青铜工业风",
			"colorPalette": "冷青与暗金对比",
			"lighting":     "顶光与侧逆光",
		},
		"locations": []any{map[string]any{"id": "loc_1", "name": "地下工坊", "details": "潮湿石壁与管道"}},
		"shots": []any{
			map[string]any{"index": 1, "startSec": 0, "endSec": 5, "locationId": "loc_1", "shotSize": "中景", "cameraMovement": "手持慢推", "action": "主角握紧核心穿过走廊", "audioCue": "低沉嗡鸣"},
			map[string]any{"index": 2, "startSec": 5, "endSec": 10, "locationId": "loc_1", "shotSize": "特写", "cameraMovement": "快速摇镜", "action": "主角举起长杖抵挡", "audioCue": "金属碰撞"},
		},
	}
	applied, err := h.execute(t, caller, "canvas.script.apply_facts", "phase1b-apply-facts", map[string]any{
		"canvasId":           h.canvasID,
		"nodeId":             sbID,
		"expectedRevision":   h.revision,
		"factIR":             factIR,
		"replacementSubject": "黑衣女侠",
	})
	if err != nil {
		t.Fatalf("canvas.script.apply_facts failed: %v", err)
	}
	h.revision = applied.Revision

	afterRaw, _ := h.service.UserCanvasProject(h.userID, h.canvasID)
	var afterDoc map[string]any
	_ = json.Unmarshal(afterRaw, &afterDoc)
	var sbNode map[string]any
	for _, raw := range afterDoc["nodes"].([]any) {
		n := raw.(map[string]any)
		if n["id"] == sbID {
			sbNode = n
		}
	}
	rows := sbNode["metadata"].(map[string]any)["storyboard"].(map[string]any)["rows"].([]any)
	r1 := rows[0].(map[string]any)
	r2 := rows[1].(map[string]any)
	if r1["shotSize"] != "全景" || r1["camera"] != "缓推" {
		t.Fatalf("overwritePrompts=false must preserve existing shotSize/camera, got %+v", r1)
	}
	if r1["audioEffects"] != "低沉嗡鸣" {
		t.Fatalf("empty audioEffects should be filled from facts, got %+v", r1)
	}
	if len(r1["assetBindings"].([]any)) != 3 {
		t.Fatalf("row 1 assetBindings must be preserved, got %+v", r1["assetBindings"])
	}
	if r1["imageGenerationPrompt"] == "" || r1["videoMotionPrompt"] == "" {
		t.Fatalf("row 1 prompts should be populated: img=%q vid=%q", r1["imageGenerationPrompt"], r1["videoMotionPrompt"])
	}
	if r2["shotSize"] != "特写" || r2["camera"] != "快速摇镜" {
		t.Fatalf("row 2 should match via [原片 00:05-00:10] placeholder: %+v", r2)
	}

	// 3. Test PrepareUserCanvasStoryboard with chainEndFrames=true and REVERSED RowIDs (must still sort by shotNumber).
	r1ID := r1["id"].(string)
	r2ID := r2["id"].(string)
	chainedSum, chained, err := h.service.CanvasService().PrepareUserCanvasStoryboard(h.userID, h.canvasID, sbID, canvas.StoryboardPreparation{
		RowIDs:         []string{r2ID, r1ID},
		ChainEndFrames: true,
		Image:          map[string]any{"model": "test::image-1"},
		Video:          map[string]any{"model": "test::video-1", "generateAudio": "true", "vquality": "480p", "videoEditOperation": "image_to_video"},
	}, h.revision)
	if err != nil {
		t.Fatalf("PrepareUserCanvasStoryboard chainEndFrames failed: %v", err)
	}
	// chained.Shots follows input RowIDs order: [0] is row 2, [1] is row 1.
	v1ID := chained.Shots[1].VideoNodeID
	i2ID := chained.Shots[0].ImageNodeID

	finalRaw, _ := h.service.UserCanvasProject(h.userID, h.canvasID)
	var finalDoc map[string]any
	_ = json.Unmarshal(finalRaw, &finalDoc)
	var v1Node map[string]any
	for _, raw := range finalDoc["nodes"].([]any) {
		n := raw.(map[string]any)
		if n["id"] == v1ID {
			v1Node = n
		}
	}
	v1Meta := v1Node["metadata"].(map[string]any)
	if v1Meta["videoEndFrameNodeId"] != i2ID {
		t.Fatalf("expected shot 1 videoEndFrameNodeId=%q, got %v", i2ID, v1Meta["videoEndFrameNodeId"])
	}
	if v1Meta["vquality"] != "480p" {
		t.Fatalf("expected vquality=480p forwarded, got %v", v1Meta["vquality"])
	}

	// 4. Test overwritePrompts=false preserves hand-authored prompt while overwritePrompts=true replaces it.
	_, err = h.execute(t, caller, "canvas.script.row.update", "phase1b-custom-prompt", map[string]any{
		"canvasId":         h.canvasID,
		"nodeId":           sbID,
		"expectedRevision": chainedSum.Revision,
		"patches": []any{
			map[string]any{"rowId": r1ID, "videoMotionPrompt": "用户手改运镜提示词"},
		},
	})
	if err != nil {
		t.Fatalf("update custom prompt failed: %v", err)
	}
	// Reload revision cleanly.
	reloadedRaw, _ := h.service.UserCanvasProject(h.userID, h.canvasID)
	var reloadedDoc map[string]any
	_ = json.Unmarshal(reloadedRaw, &reloadedDoc)
	revNow := int64(reloadedDoc["revision"].(float64))
	keptRes, err := h.execute(t, caller, "canvas.script.apply_facts", "phase1b-apply-keep", map[string]any{
		"canvasId":         h.canvasID,
		"nodeId":           sbID,
		"expectedRevision": revNow,
		"factIR":           factIR,
		"overwritePrompts": false,
	})
	if err != nil {
		t.Fatalf("apply_facts overwritePrompts=false failed: %v", err)
	}
	checkRaw, _ := h.service.UserCanvasProject(h.userID, h.canvasID)
	var checkDoc map[string]any
	_ = json.Unmarshal(checkRaw, &checkDoc)
	if got := findRowField(checkDoc, sbID, r1ID, "videoMotionPrompt"); got != "用户手改运镜提示词" {
		t.Fatalf("overwritePrompts=false must keep custom prompt, got %q", got)
	}
	_, err = h.execute(t, caller, "canvas.script.apply_facts", "phase1b-apply-overwrite", map[string]any{
		"canvasId":         h.canvasID,
		"nodeId":           sbID,
		"expectedRevision": keptRes.Revision,
		"factIR":           factIR,
		"overwritePrompts": true,
	})
	if err != nil {
		t.Fatalf("apply_facts overwritePrompts=true failed: %v", err)
	}
	checkRaw2, _ := h.service.UserCanvasProject(h.userID, h.canvasID)
	var checkDoc2 map[string]any
	_ = json.Unmarshal(checkRaw2, &checkDoc2)
	if got := findRowField(checkDoc2, sbID, r1ID, "videoMotionPrompt"); got == "用户手改运镜提示词" || got == "" {
		t.Fatalf("overwritePrompts=true should replace custom prompt, got %q", got)
	}
	if got := findRowField(checkDoc2, sbID, r1ID, "shotSize"); got != "中景" {
		t.Fatalf("overwritePrompts=true should update shotSize to 中景, got %q", got)
	}
	if got := findRowField(checkDoc2, sbID, r1ID, "camera"); got != "手持慢推" {
		t.Fatalf("overwritePrompts=true should update camera to 手持慢推, got %q", got)
	}

	// 5. Verify replacementSubject is injected into VideoPrompt even when action lacks literal "主角",
	// and zero-overlap ranges do not attach unrelated shots.
	noHeroIR := map[string]any{
		"version":   1,
		"mediaMeta": map[string]any{"durationSec": 5, "analyzedSec": 5, "hasAudio": true},
		"shots": []any{
			map[string]any{"index": 1, "startSec": 0, "endSec": 5, "shotSize": "近景", "cameraMovement": "固定", "action": "女孩拿起茶杯"},
		},
	}
	resNoHero, err := h.execute(t, caller, "canvas.script.apply_facts", "phase1b-apply-no-hero", map[string]any{
		"canvasId":           h.canvasID,
		"nodeId":             sbID,
		"expectedRevision":   func() int64 { raw, _ := h.service.UserCanvasProject(h.userID, h.canvasID); var d map[string]any; _ = json.Unmarshal(raw, &d); return int64(d["revision"].(float64)) }(),
		"factIR":             noHeroIR,
		"replacementSubject": "银甲骑士",
		"overwritePrompts":   true,
	})
	if err != nil {
		t.Fatalf("apply_facts no-hero failed: %v", err)
	}
	if matched := int(resNoHero.Result.(map[string]any)["matchedRows"].(float64)); matched != 1 {
		t.Fatalf("expected only overlapping row 1 matched (not zero-overlap row 2), got %d", matched)
	}
	nhRaw, _ := h.service.UserCanvasProject(h.userID, h.canvasID)
	var nhDoc map[string]any
	_ = json.Unmarshal(nhRaw, &nhDoc)
	if vp := findRowField(nhDoc, sbID, r1ID, "videoMotionPrompt"); !strings.Contains(vp, "银甲骑士") {
		t.Fatalf("expected replacementSubject '银甲骑士' injected into videoMotionPrompt even without literal 主角, got %q", vp)
	}

	// 6. Verify targetModel + preserveComposition + 1-to-many shot merge populate full storyboard fields.
	multiIR := map[string]any{
		"version":   1,
		"mediaMeta": map[string]any{"durationSec": 5, "analyzedSec": 5, "hasAudio": true},
		"styleDNA":  map[string]any{"visualStyle": "35mm cinematic", "lighting": "warm rim light"},
		"locations": []any{map[string]any{"id": "loc_1", "name": "青铜阁", "details": "红灯笼长廊"}},
		"shots": []any{
			map[string]any{
				"index": 1, "startSec": 0, "endSec": 2, "locationId": "loc_1",
				"shotSize": "中景", "cameraAngle": "低机位仰拍", "cameraMovement": "急推",
				"blocking": "主角在左侧向右冲", "startPose": "半蹲起跑", "action": "女孩冲过廊柱",
				"endPose": "急停贴柱", "audioCue": "急促脚步", "dialogue": "来了！",
			},
			map[string]any{
				"index": 2, "startSec": 2, "endSec": 5, "locationId": "loc_1",
				"shotSize": "特写", "cameraAngle": "过肩仰拍", "cameraMovement": "固定",
				"blocking": "主角偏右向左回头", "startPose": "手按青玉核", "action": "女孩拔出青玉核",
				"endPose": "举核回望", "audioCue": "嗡鸣声", "dialogue": "快走！",
			},
		},
	}
	resMulti, err := h.execute(t, caller, "canvas.script.apply_facts", "phase2-apply-h3-multi", map[string]any{
		"canvasId":            h.canvasID,
		"nodeId":              sbID,
		"expectedRevision":    func() int64 { raw, _ := h.service.UserCanvasProject(h.userID, h.canvasID); var d map[string]any; _ = json.Unmarshal(raw, &d); return int64(d["revision"].(float64)) }(),
		"factIR":              multiIR,
		"targetModel":         "minimax-h3-beeftv",
		"preserveComposition": true,
		"replacementSubject":  "银甲骑士",
		"overwritePrompts":    true,
	})
	if err != nil {
		t.Fatalf("apply_facts H3 multi-shot failed: %v", err)
	}
	if matched := int(resMulti.Result.(map[string]any)["matchedRows"].(float64)); matched != 1 {
		t.Fatalf("expected only overlapping row 1 matched, got %d", matched)
	}
	mRaw, _ := h.service.UserCanvasProject(h.userID, h.canvasID)
	var mDoc map[string]any
	_ = json.Unmarshal(mRaw, &mDoc)
	if vp := findRowField(mDoc, sbID, r1ID, "videoMotionPrompt"); !strings.Contains(vp, "integrated_multimodal_description: [Shot 1]") || !strings.Contains(vp, "non_diegetic_music: N/A") || !strings.Contains(vp, "银甲骑士") || !strings.Contains(vp, "拔出青玉核") {
		t.Fatalf("expected H3 multi-shot merged videoMotionPrompt, got %q", vp)
	}
	if ip := findRowField(mDoc, sbID, r1ID, "imageGenerationPrompt"); !strings.Contains(ip, "图1严格复刻参考原片关键帧的机位角度") {
		t.Fatalf("expected composition-locked imageGenerationPrompt, got %q", ip)
	}
	if got := findRowField(mDoc, sbID, r1ID, "viewerPOV"); !strings.Contains(got, "低机位仰拍") || !strings.Contains(got, "过肩仰拍") {
		t.Fatalf("expected viewerPOV populated from cameraAngle, got %q", got)
	}
	if got := findRowField(mDoc, sbID, r1ID, "performanceBlocking"); !strings.Contains(got, "主角在左侧向右冲") {
		t.Fatalf("expected performanceBlocking populated, got %q", got)
	}
	if got := findRowField(mDoc, sbID, r1ID, "continuityOut"); got != "举核回望" {
		t.Fatalf("expected continuityOut='举核回望', got %q", got)
	}
	if got := findRowField(mDoc, sbID, r1ID, "dialogue"); !strings.Contains(got, "来了！") || !strings.Contains(got, "快走！") {
		t.Fatalf("expected dialogue merged across both sub-shots, got %q", got)
	}
	if got := findRowField(mDoc, sbID, r1ID, "motion"); !strings.Contains(got, "半蹲起跑") || !strings.Contains(got, "举核回望") {
		t.Fatalf("expected motion populated with start/end poses, got %q", got)
	}
}

func containsSub(s, sub string) bool {
	return len(sub) == 0 || (len(s) >= len(sub) && func() bool {
		for i := 0; i <= len(s)-len(sub); i++ {
			if s[i:i+len(sub)] == sub {
				return true
			}
		}
		return false
	}())
}

func TestPhase1BPrepareMultiRefAndReplaceElement(t *testing.T) {
	h := newHarness(t)
	seedDocRaw, err := h.service.UserCanvasProject(h.userID, h.canvasID)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(seedDocRaw, &doc); err != nil {
		t.Fatal(err)
	}
	doc["nodes"] = append(doc["nodes"].([]any),
		map[string]any{
			"id": "m1", "type": "video", "title": "原片镜1",
			"position": map[string]any{"x": 0, "y": 400}, "width": 320, "height": 180,
			"metadata": map[string]any{"content": "https://example.com/m1.mp4"},
		},
		map[string]any{
			"id": "kf1", "type": "image", "title": "原片关键帧1",
			"position": map[string]any{"x": 0, "y": 600}, "width": 320, "height": 180,
			"metadata": map[string]any{"content": "https://example.com/kf1.png"},
		},
		map[string]any{
			"id": "redrawn1", "type": "image", "title": "重绘首帧1",
			"position": map[string]any{"x": 360, "y": 600}, "width": 320, "height": 180,
			"metadata": map[string]any{"content": "https://example.com/r1.png"},
		},
		map[string]any{
			"id": "ent1", "type": "text", "title": "新主角卡",
			"position": map[string]any{"x": 0, "y": 0}, "width": 260, "height": 180,
			"metadata": map[string]any{"workflowKind": "character", "characterAssetId": "asset-ent1"},
		},
	)
	encoded, _ := json.Marshal(doc)
	summary, err := h.service.UpsertUserCanvasProject(h.userID, encoded)
	if err != nil {
		t.Fatal(err)
	}
	dur := 5.0
	mot := "保持原片走位，替换为主角"
	_, created, err := h.service.CanvasService().PrepareUserCanvasStoryboard(h.userID, h.canvasID, "", canvas.StoryboardPreparation{
		Script: &canvas.StoryboardDraft{
			Title: "多参测试",
			Rows: []canvas.StoryboardRowDraft{{
				DurationSeconds:   &dur,
				VideoMotionPrompt: &mot,
				AssetBindings: &[]canvas.StoryboardAssetBinding{
					{NodeID: "m1", Role: "motion"},
					{NodeID: "kf1", Role: "keyframe"},
					{NodeID: "ent1", Role: "character"},
				},
			}},
		},
		Video: map[string]any{"model": "test::video-1", "generateAudio": "true", "videoEditOperation": "reference_to_video"},
	}, summary.Revision)
	if err != nil {
		t.Fatalf("reference_to_video prepare failed: %v", err)
	}
	v1ID := created.Shots[0].VideoNodeID
	rowID := created.Shots[0].RowID
	// Bind redrawn image on a second row for replace_element skipping raw keyframe test.
	afterRaw, _ := h.service.UserCanvasProject(h.userID, h.canvasID)
	var afterDoc map[string]any
	_ = json.Unmarshal(afterRaw, &afterDoc)
	var v1Meta map[string]any
	for _, raw := range afterDoc["nodes"].([]any) {
		n := raw.(map[string]any)
		if n["id"] == v1ID {
			v1Meta = n["metadata"].(map[string]any)
		}
	}
	if v1Meta["videoEditOperation"] != "reference_to_video" {
		t.Fatalf("expected reference_to_video, got %v", v1Meta["videoEditOperation"])
	}
	if _, hasStart := v1Meta["videoStartFrameNodeId"]; hasStart {
		t.Fatalf("reference_to_video must not force videoStartFrameNodeId")
	}
	sources := incomingNodeIDs(afterDoc, v1ID)
	if !sources["m1"] || !sources["ent1"] || !sources["kf1"] {
		t.Fatalf("expected m1, ent1, kf1 connected to reference_to_video node, got %v", sources)
	}

	// Now bind redrawn1 as row imageNodeId and verify replace_element skips raw kf1 while wiring m1 + ent1.
	redrawnID := "redrawn1"
	_, _, err = h.service.CanvasService().UpdateUserCanvasStoryboardRows(h.userID, h.canvasID, created.ScriptNodeID, []canvas.StoryboardRowPatch{{
		RowID:       rowID,
		ImageNodeID: &redrawnID,
	}}, int64(afterDoc["revision"].(float64)))
	if err != nil {
		t.Fatalf("bind redrawn image failed: %v", err)
	}
	rev2Raw, _ := h.service.UserCanvasProject(h.userID, h.canvasID)
	var rev2Doc map[string]any
	_ = json.Unmarshal(rev2Raw, &rev2Doc)
	// Clear videoNodeId so we can prepare a fresh replace_element draft on the same row.
	empty := ""
	_, _, err = h.service.CanvasService().UpdateUserCanvasStoryboardRows(h.userID, h.canvasID, created.ScriptNodeID, []canvas.StoryboardRowPatch{{
		RowID:       rowID,
		VideoNodeID: &empty,
	}}, int64(rev2Doc["revision"].(float64)))
	if err != nil {
		t.Fatalf("clear videoNodeId failed: %v", err)
	}
	rev3Raw, _ := h.service.UserCanvasProject(h.userID, h.canvasID)
	var rev3Doc map[string]any
	_ = json.Unmarshal(rev3Raw, &rev3Doc)
	_, rep, err := h.service.CanvasService().PrepareUserCanvasStoryboard(h.userID, h.canvasID, created.ScriptNodeID, canvas.StoryboardPreparation{
		RowIDs: []string{rowID},
		Video:  map[string]any{"model": "test::video-1", "generateAudio": "true", "videoEditOperation": "replace_element"},
	}, int64(rev3Doc["revision"].(float64)))
	if err != nil {
		t.Fatalf("replace_element prepare failed: %v", err)
	}
	repRaw, _ := h.service.UserCanvasProject(h.userID, h.canvasID)
	var repDoc map[string]any
	_ = json.Unmarshal(repRaw, &repDoc)
	repSources := incomingNodeIDs(repDoc, rep.Shots[0].VideoNodeID)
	if !repSources["m1"] || !repSources["ent1"] || repSources["kf1"] {
		t.Fatalf("replace_element should wire m1+ent1 and skip raw kf1 when redrawn imageNodeId exists, got %v", repSources)
	}
}

func findRowField(doc map[string]any, sbID, rowID, field string) string {
	for _, raw := range doc["nodes"].([]any) {
		n := raw.(map[string]any)
		if n["id"] != sbID {
			continue
		}
		rows := n["metadata"].(map[string]any)["storyboard"].(map[string]any)["rows"].([]any)
		for _, rr := range rows {
			r := rr.(map[string]any)
			if r["id"] == rowID {
				s, _ := r[field].(string)
				return s
			}
		}
	}
	return ""
}

func incomingNodeIDs(doc map[string]any, targetID string) map[string]bool {
	out := map[string]bool{}
	for _, raw := range doc["connections"].([]any) {
		e := raw.(map[string]any)
		if e["toNodeId"] == targetID {
			if from, ok := e["fromNodeId"].(string); ok {
				out[from] = true
			}
		}
	}
	return out
}
