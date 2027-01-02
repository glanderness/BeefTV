package operations

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"
	"time"

	"infinite-canvas/backend/internal/canvas"
	"infinite-canvas/backend/internal/director"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/workspacesettings"
)

type directorTestDomain struct {
	unusedDomain
	revision int64
	nodes    map[string]map[string]any
	conns    []map[string]any
	nodeSeq  int
}

func newDirectorTestDomain() *directorTestDomain {
	return &directorTestDomain{
		revision: 1,
		nodes: map[string]map[string]any{
			"img-scene-1": {
				"id":    "img-scene-1",
				"type":  "image",
				"title": "街巷参考图",
				"metadata": map[string]any{
					"storageKey": "resource:res-scene-1",
					"content":    "/api/resources/res-scene-1/file",
				},
			},
		},
	}
}

func (d *directorTestDomain) UserCanvasProject(string, string) (json.RawMessage, error) {
	list := make([]map[string]any, 0, len(d.nodes))
	for _, n := range d.nodes {
		list = append(list, n)
	}
	return json.Marshal(map[string]any{
		"id":          "c1",
		"revision":    d.revision,
		"nodes":       list,
		"connections": d.conns,
	})
}

func (d *directorTestDomain) CreateUserCanvasNodes(_ string, _ string, drafts []canvas.NodeDraft, expectedRevision int64) (canvas.UserDataSummary, []canvas.CreatedNode, error) {
	if expectedRevision != d.revision {
		return canvas.UserDataSummary{}, nil, errors.New("revision conflict")
	}
	created := make([]canvas.CreatedNode, 0, len(drafts))
	for _, draft := range drafts {
		d.nodeSeq++
		id := "node-" + string(rune('a'+d.nodeSeq-1))
		meta := map[string]any{"status": "idle"}
		if draft.Prompt != "" {
			meta["composerContent"] = draft.Prompt
		}
		d.nodes[id] = map[string]any{
			"id":       id,
			"type":     draft.Type,
			"title":    draft.Title,
			"metadata": meta,
		}
		created = append(created, canvas.CreatedNode{ID: id, Title: draft.Title, Type: draft.Type})
	}
	d.revision++
	return canvas.UserDataSummary{Revision: d.revision}, created, nil
}

func (d *directorTestDomain) PatchUserCanvasDocument(_ string, _ string, patch canvas.DocumentPatch) (canvas.DocumentPatchResult, error) {
	for _, n := range patch.UpsertNodes {
		id, _ := n["id"].(string)
		if id != "" {
			d.nodes[id] = n
		}
	}
	d.conns = append(d.conns, patch.UpsertConnections...)
	d.revision++
	return canvas.DocumentPatchResult{Summary: canvas.UserDataSummary{Revision: d.revision}}, nil
}

type stubDirectorReconstructor struct{}

func (stubDirectorReconstructor) Reconstruct(_ context.Context, req director.ReconstructRequest) (director.ReconstructResult, error) {
	mode := req.Mode
	if mode == "" {
		mode = director.ReconstructCloud
	}
	return director.ReconstructResult{
		Mode:            mode,
		StageKind:       director.StageKindMetric3D,
		DepthResourceID: "res-depth-1",
		DepthStorageKey: "resource:res-depth-1",
		DepthURL:        "/api/resources/res-depth-1/file",
		DepthEncoding:   director.DepthEncodingDA3Metric16,
		MinDepthM:       0.2,
		MaxDepthM:       80.0,
		FOVDeg:          52.0,
		Width:           504,
		Height:          280,
		EngineLabel:     "BeefTV 云端 3D 重建",
	}, nil
}

func (stubDirectorReconstructor) GenerateCloud3DProp(_ context.Context, req director.GenerateCloud3DPropRequest) (director.GenerateCloud3DPropResult, error) {
	modelName := req.Model
	if modelName == "" {
		modelName = director.Cloud3DFlashModel
	}
	return director.GenerateCloud3DPropResult{
		ResourceID:        "res-glb-prop-1",
		StorageKey:        "resource:res-glb-prop-1",
		URL:               "/api/resources/res-glb-prop-1/file",
		PreviewResourceID: "res-glb-preview-1",
		PreviewURL:        "/api/resources/res-glb-preview-1/file",
		Model:             modelName,
		TaskID:            "3d-stub-1",
		CreditsConsumed:   15,
		CostCNY:           1.80,
	}, nil
}

type stubDirectorResourceStore struct {
	savedNames []string
}

func (s *stubDirectorResourceStore) Open(userID, resourceID string) (*model.Resource, io.ReadCloser, error) {
	return &model.Resource{ID: resourceID, UserID: userID, MimeType: "image/png"}, io.NopCloser(bytes.NewReader([]byte("png"))), nil
}

func (s *stubDirectorResourceStore) UploadLocalFile(userID, fileName string, size int64, kind string, width, height int, _ int64, _ io.ReadSeeker, _ ...string) (*model.Resource, error) {
	s.savedNames = append(s.savedNames, fileName)
	return &model.Resource{ID: "res-saved-" + fileName, UserID: userID, Kind: kind, Width: width, Height: height, Size: size}, nil
}

func TestDirectorStageOperationsEndToEnd(t *testing.T) {
	dom := newDirectorTestDomain()
	resStore := &stubDirectorResourceStore{}
	ctx := &Context{
		Context:               context.Background(),
		UserID:                "u1",
		Domain:                dom,
		DirectorReconstructor: stubDirectorReconstructor{},
		DirectorResources:     resStore,
	}

	// 1. Create stage from source image (cloud default, explicit capsule actorStyle)
	createOut, err := opDirectorStageCreate(ctx, json.RawMessage(`{"canvasId":"c1","title":"霓虹夜巷","sourceImageNodeId":"img-scene-1","actorStyle":"capsule","expectedRevision":1}`))
	if err != nil {
		t.Fatalf("stage.create failed: %v", err)
	}
	cMap := createOut.(map[string]any)
	nodeID := cMap["nodeId"].(string)
	rev := cMap["revision"].(int64)
	stageCfg := cMap["stage"].(director.StageConfig)
	if stageCfg.Kind != director.StageKindMetric3D || stageCfg.ReconstructionMode != director.ReconstructCloud || stageCfg.ActorStyle != director.ActorStyleCapsule {
		t.Fatalf("expected cloud metric_3d capsule stage, got %+v", stageCfg)
	}

	// 2. Block two actors and verify grounding + separation
	blockParams, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": nodeID, "expectedRevision": rev,
		"actions": []map[string]any{
			{"op": "add_actor", "actorId": "lead", "name": "林晚", "slot": "center", "pose": "stand", "facing": "camera"},
			{"op": "add_actor", "actorId": "rival", "name": "黑衣人", "position": []float64{0, 2.5, 0}, "pose": "fight_guard", "facing": "actor:lead"},
		},
	})
	blockOut, err := opDirectorCastBlock(ctx, blockParams)
	if err != nil {
		t.Fatalf("cast.block failed: %v", err)
	}
	bMap := blockOut.(map[string]any)
	rev = bMap["revision"].(int64)
	compiledCast := bMap["compiledCast"].([]director.CompiledCastMember)
	if len(compiledCast) != 2 {
		t.Fatalf("expected 2 compiled actors, got %d", len(compiledCast))
	}
	for _, a := range compiledCast {
		if a.Position[1] != 0 {
			t.Fatalf("actor %s left ground: y=%v", a.ID, a.Position[1])
		}
	}

	// 3. Direct OTS 180 orbit camera
	camParams, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": nodeID, "expectedRevision": rev,
		"shotSize": "medium_close", "angle": "over_shoulder", "cameraMove": "orbit_180",
		"subjectId": "lead", "overShoulderActorId": "rival", "focalLengthMm": 50, "durationSec": 5,
	})
	camOut, err := opDirectorCameraDirect(ctx, camParams)
	if err != nil {
		t.Fatalf("camera.direct failed: %v", err)
	}
	camMap := camOut.(map[string]any)
	rev = camMap["revision"].(int64)
	prompts := camMap["prompts"].(director.CompiledPrompts)
	if !strings.Contains(prompts.HeroFramePrompt, "过肩镜头") || !strings.Contains(prompts.VideoMotionPrompt, "180") {
		t.Fatalf("unexpected compiled prompts: %+v", prompts)
	}

	// 4a. Headless inspect falls back cleanly to top-down SVG saved to resources
	inspectOut, err := opDirectorStageInspect(ctx, json.RawMessage(`{"canvasId":"c1","nodeId":"`+nodeID+`"}`))
	if err != nil {
		t.Fatalf("stage.inspect headless failed: %v", err)
	}
	iMap := inspectOut.(map[string]any)
	if iMap["mode"] != "svg_topdown" || !strings.Contains(iMap["svg"].(string), "<svg") {
		t.Fatalf("expected svg_topdown fallback, got %+v", iMap["mode"])
	}

	// 4b. With CanvasUIBridge active subscriber, inspect returns WebGL 4-panel contact sheet
	bridge := NewCanvasUIBridge()
	bridge.renderTimeout = 2 * time.Second
	sub := bridge.SubscribeStream("u1", "c1", "desktop-1")
	defer sub.Cancel()
	go func() {
		cmd := <-sub.Commands
		if cmd.DirectorRender != nil {
			bridge.CompleteDirectorRender("u1", "c1", cmd.DirectorRender.RequestID, DirectorRenderResult{
				InspectImageURL:   "/api/resources/res-contact-1/file",
				InspectResourceID: "res-contact-1",
			})
		}
	}()
	ctx.CanvasUIBridge = bridge
	inspectWebGL, err := opDirectorStageInspect(ctx, json.RawMessage(`{"canvasId":"c1","nodeId":"`+nodeID+`"}`))
	if err != nil {
		t.Fatalf("stage.inspect bridge failed: %v", err)
	}
	if inspectWebGL.(map[string]any)["mode"] != "webgl_contact_sheet" {
		t.Fatalf("expected webgl_contact_sheet, got %+v", inspectWebGL)
	}

	// 5. Export pack wires real visual reference nodes + Two-Step Hero Frame & Final Video without submitting paid tasks
	go func() {
		cmd := <-sub.Commands
		if cmd.DirectorRender != nil {
			bridge.CompleteDirectorRender("u1", "c1", cmd.DirectorRender.RequestID, DirectorRenderResult{
				FirstFrameURL:        "/api/resources/res-first-1/file",
				FirstFrameResourceID: "res-first-1",
				EndFrameURL:          "/api/resources/res-end-1/file",
				EndFrameResourceID:   "res-end-1",
				ClayVideoURL:         "/api/resources/res-clay-1/file",
				ClayVideoResourceID:  "res-clay-1",
			})
		}
	}()
	exportParams, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": nodeID, "expectedRevision": rev,
	})
	exportOut, err := opDirectorExportPack(ctx, exportParams)
	if err != nil {
		t.Fatalf("export.pack failed: %v", err)
	}
	eMap := exportOut.(map[string]any)
	firstID := eMap["firstFrameNodeId"].(string)
	endID := eMap["endFrameNodeId"].(string)
	clayID := eMap["clayVideoNodeId"].(string)
	heroID := eMap["heroFrameNodeId"].(string)
	videoID := eMap["finalVideoNodeId"].(string)
	if firstID == "" || endID == "" || clayID == "" || heroID == "" || videoID == "" || !eMap["viewportRendered"].(bool) {
		t.Fatalf("unexpected export output: %+v", eMap)
	}
	if dom.nodes[firstID]["metadata"].(map[string]any)["status"] != "success" {
		t.Fatalf("expected firstFrame ref node ready")
	}
	if dom.nodes[firstID]["metadata"].(map[string]any)["resultOrigin"] != "derived" || dom.nodes[firstID]["metadata"].(map[string]any)["nodeRole"] != "result" {
		t.Fatalf("expected firstFrame ref marked result/derived so group run skips it")
	}
	if dom.nodes[clayID]["metadata"].(map[string]any)["directorClayDraft"] != true {
		t.Fatalf("expected clay video ref node marked directorClayDraft=true")
	}
	if dom.nodes[clayID]["metadata"].(map[string]any)["resultOrigin"] != "derived" {
		t.Fatalf("expected clay video ref marked resultOrigin=derived")
	}
	// Verify short role-first titles and auto-created expanded group frame
	if !strings.HasPrefix(dom.nodes[firstID]["title"].(string), "首帧图") {
		t.Fatalf("expected firstFrame title to start with 首帧图, got %q", dom.nodes[firstID]["title"])
	}
	if !strings.HasPrefix(dom.nodes[endID]["title"].(string), "尾帧图") {
		t.Fatalf("expected endFrame title to start with 尾帧图, got %q", dom.nodes[endID]["title"])
	}
	if !strings.HasPrefix(dom.nodes[clayID]["title"].(string), "3D 白模") {
		t.Fatalf("expected clayVideo title to start with 3D 白模, got %q", dom.nodes[clayID]["title"])
	}
	if !strings.HasPrefix(dom.nodes[heroID]["title"].(string), "精修首帧") {
		t.Fatalf("expected heroFrame title to start with 精修首帧, got %q", dom.nodes[heroID]["title"])
	}
	if !strings.HasPrefix(dom.nodes[videoID]["title"].(string), "电影成片") {
		t.Fatalf("expected finalVideo title to start with 电影成片, got %q", dom.nodes[videoID]["title"])
	}
	groupRegionID, _ := eMap["groupRegionId"].(string)
	if groupRegionID == "" || dom.nodes[groupRegionID] == nil || dom.nodes[groupRegionID]["type"] != "frame" {
		t.Fatalf("expected auto-created group frame, got %q", groupRegionID)
	}
	for _, cid := range []string{firstID, endID, clayID, heroID, videoID} {
		if dom.nodes[cid]["parentId"] != groupRegionID {
			t.Fatalf("expected %s parentId=%s, got %v", cid, groupRegionID, dom.nodes[cid]["parentId"])
		}
	}
	// Verify 4-column layout and clayVideo->finalVideo Bezier midpoint clearance below heroFrame
	posY := func(id string) float64 { return dom.nodes[id]["position"].(map[string]any)["y"].(float64) }
	posX := func(id string) float64 { return dom.nodes[id]["position"].(map[string]any)["x"].(float64) }
	dimH := func(id string) float64 { return dom.nodes[id]["height"].(float64) }
	if !(posX(firstID) == posX(endID) && posX(endID) == posX(clayID)) {
		t.Fatalf("expected ref nodes stacked in same column: first=%v end=%v clay=%v", posX(firstID), posX(endID), posX(clayID))
	}
	if !(posX(heroID) > posX(firstID) && posX(videoID) > posX(heroID)) {
		t.Fatalf("expected hero and video columns strictly to the right: ref=%v hero=%v video=%v", posX(firstID), posX(heroID), posX(videoID))
	}
	if !(posY(endID) >= posY(firstID)+dimH(firstID)+48 && posY(clayID) >= posY(endID)+dimH(endID)+48) {
		t.Fatalf("expected ref nodes vertically spaced >=48px apart")
	}
	clayCenterY := posY(clayID) + dimH(clayID)/2
	videoCenterY := posY(videoID) + dimH(videoID)/2
	heroBottom := posY(heroID) + dimH(heroID)
	if (clayCenterY+videoCenterY)/2 <= heroBottom {
		t.Fatalf("expected clay->video midpoint Y (%.1f) below heroFrame bottom (%.1f)", (clayCenterY+videoCenterY)/2, heroBottom)
	}
	heroPrompt := dom.nodes[heroID]["metadata"].(map[string]any)["composerContent"].(string)
	if !strings.Contains(heroPrompt, "@[node:"+firstID+"]") || !strings.Contains(heroPrompt, "@[node:img-scene-1]") {
		t.Fatalf("expected hero prompt to reference visual condition nodes, got: %s", heroPrompt)
	}
	videoMeta := dom.nodes[videoID]["metadata"].(map[string]any)
	if videoMeta["videoStartFrameNodeId"] != heroID {
		t.Fatalf("video node must bind hero frame %s", heroID)
	}
	videoPrompt := videoMeta["composerContent"].(string)
	if !strings.Contains(videoPrompt, "@[node:"+heroID+"]") || !strings.Contains(videoPrompt, "@[node:"+clayID+"]") {
		t.Fatalf("expected video prompt to reference both hero frame and clay video for omni-reference models, got: %s", videoPrompt)
	}
	if _, hasEnd := videoMeta["videoEndFrameNodeId"]; hasEnd {
		t.Fatalf("must never bind unrefined clay endFrame into videoEndFrameNodeId")
	}
	hasEdge := func(from, to string) bool {
		for _, c := range dom.conns {
			if c["fromNodeId"] == from && c["toNodeId"] == to {
				return true
			}
		}
		return false
	}
	if !hasEdge(firstID, heroID) || !hasEdge("img-scene-1", heroID) || !hasEdge(clayID, videoID) || !hasEdge(heroID, videoID) || hasEdge(endID, videoID) {
		t.Fatalf("unexpected export edge wiring: %+v", dom.conns)
	}

	// 5b. Re-exporting the same shot reuses existing node IDs instead of colliding on titles
	go func() {
		cmd := <-sub.Commands
		if cmd.DirectorRender != nil {
			bridge.CompleteDirectorRender("u1", "c1", cmd.DirectorRender.RequestID, DirectorRenderResult{
				FirstFrameURL:        "/api/resources/res-first-2/file",
				FirstFrameResourceID: "res-first-2",
				EndFrameURL:          "/api/resources/res-end-2/file",
				EndFrameResourceID:   "res-end-2",
				ClayVideoURL:         "/api/resources/res-clay-2/file",
				ClayVideoResourceID:  "res-clay-2",
			})
		}
	}()
	reExportParams, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": nodeID, "expectedRevision": dom.revision,
	})
	reExportOut, err := opDirectorExportPack(ctx, reExportParams)
	if err != nil {
		t.Fatalf("second export.pack failed: %v", err)
	}
	reMap := reExportOut.(map[string]any)
	if reMap["heroFrameNodeId"] != heroID || reMap["finalVideoNodeId"] != videoID {
		t.Fatalf("expected second export to reuse hero=%s video=%s, got %+v", heroID, videoID, reMap)
	}
	if reMap["groupRegionId"] != groupRegionID {
		t.Fatalf("expected second export to reuse groupRegionId=%s, got %+v", groupRegionID, reMap["groupRegionId"])
	}

	// 5c. Reject unknown placement slot and non-director node IDs
	badSlotParams, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": nodeID, "expectedRevision": dom.revision,
		"actions": []map[string]any{{"op": "add_actor", "name": "坏槽位", "slot": "unknown_mars_slot"}},
	})
	if _, err := opDirectorCastBlock(ctx, badSlotParams); err == nil {
		t.Fatalf("expected invalid_slot error for unknown placement slot")
	}
	wrongNodeParams, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": "img-scene-1", "expectedRevision": dom.revision,
		"actions": []map[string]any{{"op": "add_actor", "name": "误改图片", "slot": "center"}},
	})
	if _, err := opDirectorCastBlock(ctx, wrongNodeParams); err == nil {
		t.Fatalf("expected invalid_node_type error when targeting image node")
	}

	// 6a. Unapproved assistant caller is blocked fail-closed from spending on director.prop.generate_3d
	assistantCtx := *ctx
	assistantCtx.Caller = Caller{Kind: CallerAssistant}
	unapprovedPropParams, _ := json.Marshal(map[string]any{
		"canvasId":         "c1",
		"nodeId":           nodeID,
		"propName":         "未授权道具",
		"prompt":           "vintage taxi",
		"expectedRevision": dom.revision,
	})
	if _, err := opDirectorPropGenerate3D(&assistantCtx, unapprovedPropParams); err == nil || AsError(err).Reason != "approval_required" {
		t.Fatalf("expected approval_required for unapproved assistant prop.generate_3d, got %v", err)
	}

	// 6b. Generate a cloud Hy3D prop (manual caller) and attach GLBResourceID onto the director stage
	propParams, _ := json.Marshal(map[string]any{
		"canvasId":         "c1",
		"nodeId":           nodeID,
		"propName":         "纽约黄色出租车",
		"prompt":           "vintage yellow NYC checker cab",
		"model":            director.Cloud3DFlashModel,
		"expectedRevision": dom.revision,
	})
	propOut, err := opDirectorPropGenerate3D(ctx, propParams)
	if err != nil {
		t.Fatalf("prop.generate_3d failed: %v", err)
	}
	pMap := propOut.(map[string]any)
	if pMap["glbResourceId"] != "res-glb-prop-1" || pMap["creditsConsumed"] != 15 {
		t.Fatalf("unexpected prop.generate_3d output: %+v", pMap)
	}
}

func TestDirectorPropGenerate3DPrecheckMatchesUnquotedPermitContract(t *testing.T) {
	// Precheck for director.prop.generate_3d uses unquotedCount=1 matching acquirePaidSyncPermit (Unquoted: true),
	// so even without an active mandate or with a CNY-only mandate (MaxUnquotedCount==0) it requires explicit approval.
	precheckParams, _ := json.Marshal(map[string]any{
		"canvasId": "c1",
		"nodeId":   "node-a",
		"model":    director.Cloud3DFlashModel,
		"prompt":   "retro phone booth",
	})
	res, err := EvaluatePaidToolPrecheckInTx(nil, nil, "u1", ToolPrecheckRequest{
		CanvasID: "c1",
		TurnID:   "turn-1",
		CallID:   "call-1",
		ToolName: "director_prop_generate_3d",
		OpName:   "director.prop.generate_3d",
		Params:   precheckParams,
	})
	if err != nil {
		t.Fatalf("EvaluatePaidToolPrecheckInTx error: %v", err)
	}
	if res.Decision != "approval_required" || res.UnquotedCount != 1 || res.EstimatedCNY != nil {
		t.Fatalf("expected approval_required with UnquotedCount=1 and nil EstimatedCNY for director.prop.generate_3d, got %+v", res)
	}
}

func TestDirectorExportSequenceSupports30sAndCapsAt45s(t *testing.T) {
	dom := newDirectorTestDomain()
	ctx := &Context{Context: context.Background(), UserID: "u1", Domain: dom}
	createParams, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "title": "环太平洋机甲战", "templateId": "street_alley", "expectedRevision": 1,
	})
	created, err := opDirectorStageCreate(ctx, createParams)
	if err != nil {
		t.Fatalf("stage.create failed: %v", err)
	}
	nodeID := created.(map[string]any)["nodeId"].(string)
	for i := 1; i <= 6; i++ {
		shotParams, _ := json.Marshal(map[string]any{
			"canvasId": "c1", "nodeId": nodeID, "expectedRevision": dom.revision,
			"shotId": fmt.Sprintf("shot-%d", i), "name": fmt.Sprintf("镜 %d", i),
			"durationSec": 5, "cameraMove": "dolly_in",
		})
		if _, err := opDirectorCameraDirect(ctx, shotParams); err != nil {
			t.Fatalf("camera.direct shot-%d failed: %v", i, err)
		}
	}
	exportParams, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": nodeID, "sequence": true, "expectedRevision": dom.revision,
	})
	out, err := opDirectorExportPack(ctx, exportParams)
	if err != nil {
		t.Fatalf("sequence export.pack failed: %v", err)
	}
	vidID := out.(map[string]any)["finalVideoNodeId"].(string)
	vidNode := dom.nodes[vidID]
	if got := vidNode["title"]; !strings.HasPrefix(fmt.Sprint(got), "电影成片") {
		t.Fatalf("expected short role-first title starting with 电影成片, got %v", got)
	}
	seqRegionID, _ := out.(map[string]any)["groupRegionId"].(string)
	if seqRegionID == "" || !strings.Contains(fmt.Sprint(dom.nodes[seqRegionID]["title"]), "环太平洋机甲战（6 镜连贯）") {
		t.Fatalf("expected sequence title on group frame %q, got %v", seqRegionID, dom.nodes[seqRegionID])
	}
	if got := vidNode["metadata"].(map[string]any)["seconds"]; got != "30" {
		t.Fatalf("expected 30s sequence export seconds=30, got %v", got)
	}
	// Adding shots past 45s total should clamp cleanly to 45s (matching HappyWan 45s max)
	for i := 7; i <= 10; i++ {
		shotParams, _ := json.Marshal(map[string]any{
			"canvasId": "c1", "nodeId": nodeID, "expectedRevision": dom.revision,
			"shotId": fmt.Sprintf("shot-%d", i), "name": fmt.Sprintf("镜 %d", i),
			"durationSec": 5, "cameraMove": "orbit_right",
		})
		if _, err := opDirectorCameraDirect(ctx, shotParams); err != nil {
			t.Fatalf("camera.direct shot-%d failed: %v", i, err)
		}
	}
	exportParams2, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": nodeID, "sequence": true, "expectedRevision": dom.revision,
	})
	out2, err := opDirectorExportPack(ctx, exportParams2)
	if err != nil {
		t.Fatalf("50s sequence export.pack failed: %v", err)
	}
	vidID2 := out2.(map[string]any)["finalVideoNodeId"].(string)
	if got := dom.nodes[vidID2]["metadata"].(map[string]any)["seconds"]; got != "45" {
		t.Fatalf("expected 50s sequence export to clamp to 45s, got %v", got)
	}
	// Single-shot duration up to 45s is preserved (matching HappyWan 2–45s), and dynamic render timeout scales with duration.
	single45Params, _ := json.Marshal(map[string]any{
		"canvasId": "c1", "nodeId": nodeID, "expectedRevision": dom.revision,
		"shotId": "shot-single-45", "name": "45 秒一镜", "durationSec": 45, "cameraMove": "dolly_in",
	})
	if _, err := opDirectorCameraDirect(ctx, single45Params); err != nil {
		t.Fatalf("camera.direct 45s single shot failed: %v", err)
	}
	if got := directorRenderTimeout("export_pack", 45); got != 90*time.Second {
		t.Fatalf("expected 90s dynamic timeout for 45s export_pack, got %v", got)
	}
	if got := directorRenderTimeout("export_pack", 10); got != 60*time.Second {
		t.Fatalf("expected 60s baseline timeout for 10s export_pack, got %v", got)
	}
	if got := directorRenderTimeout("inspect_contact_sheet", 45); got != 30*time.Second {
		t.Fatalf("expected 30s timeout for inspect_contact_sheet, got %v", got)
	}
}

type stubDirectorWorkspaceSettingsHost struct {
	videoDefaultAudio string
}

func (s stubDirectorWorkspaceSettingsHost) GetWorkspaceSettings(_ context.Context) (workspacesettings.FullSnapshot, error) {
	return workspacesettings.FullSnapshot{
		Preferences: workspacesettings.Preferences{
			VideoDefaultAudio: s.videoDefaultAudio,
		},
	}, nil
}

func (s stubDirectorWorkspaceSettingsHost) UpdateWorkspaceSettings(_ context.Context, _ string, _ workspacesettings.FullUpdate) (workspacesettings.FullSnapshot, error) {
	return s.GetWorkspaceSettings(context.Background())
}

func TestDirectorExportPackInheritsWorkspaceVideoDefaultAudio(t *testing.T) {
	for _, tc := range []struct {
		pref string
		want any
	}{
		{pref: "on", want: "true"},
		{pref: "off", want: "false"},
		{pref: "model", want: nil},
	} {
		t.Run("pref_"+tc.pref, func(t *testing.T) {
			dom := newDirectorTestDomain()
			ctx := &Context{
				Context:           context.Background(),
				UserID:            "u1",
				Domain:            dom,
				WorkspaceSettings: stubDirectorWorkspaceSettingsHost{videoDefaultAudio: tc.pref},
			}
			createParams, _ := json.Marshal(map[string]any{
				"canvasId": "c1", "title": "音频继承测试", "templateId": "street_alley", "expectedRevision": 1,
			})
			created, err := opDirectorStageCreate(ctx, createParams)
			if err != nil {
				t.Fatalf("stage.create failed: %v", err)
			}
			nodeID := created.(map[string]any)["nodeId"].(string)
			exportParams, _ := json.Marshal(map[string]any{
				"canvasId": "c1", "nodeId": nodeID, "expectedRevision": dom.revision,
			})
			out, err := opDirectorExportPack(ctx, exportParams)
			if err != nil {
				t.Fatalf("export.pack failed: %v", err)
			}
			vidID := out.(map[string]any)["finalVideoNodeId"].(string)
			got := dom.nodes[vidID]["metadata"].(map[string]any)["generateAudio"]
			if got != tc.want {
				t.Fatalf("videoDefaultAudio=%q: expected generateAudio=%v, got %v", tc.pref, tc.want, got)
			}
		})
	}
}

func TestDirectorStageInspectIncludesSequenceAxisWarnings(t *testing.T) {
	dom := newDirectorTestDomain()
	ctx := &Context{Context: context.Background(), UserID: "u1", Domain: dom}
	spec := director.DefaultStageSpec("越轴检查")
	spec.Cast = []director.CastMember{
		{ID: "hero", Name: "主角", ColorTag: "blue", BodyPreset: "standard_male", Position: director.Vec3{-1.2, 0, 0}, Facing: "actor:rival"},
		{ID: "rival", Name: "对手", ColorTag: "red", BodyPreset: "standard_male", Position: director.Vec3{1.2, 0, 0}, Facing: "actor:hero"},
	}
	spec.Shots = []director.DirectorShot{
		{ID: "s1", Name: "镜1", DurationSec: 3, ShotSize: "medium", Angle: "eye_level", CameraMove: "static", FocalLengthMm: 35},
		{ID: "s2", Name: "镜2", DurationSec: 3, ShotSize: "medium", Angle: "eye_level", SubjectID: "hero", CameraOverride: &director.CameraOverride{Position: director.Vec3{-1.0, 1.4, -3.5}, Target: director.Vec3{-1.0, 1.3, 0}, FOVDeg: 40}},
	}
	createOut, err := opDirectorStageCreate(ctx, json.RawMessage(`{"canvasId":"c1","title":"越轴检查","templateId":"street_alley","expectedRevision":1}`))
	if err != nil {
		t.Fatalf("stage.create failed: %v", err)
	}
	nodeID := createOut.(map[string]any)["nodeId"].(string)
	specRaw, _ := json.Marshal(spec)
	var specMap map[string]any
	_ = json.Unmarshal(specRaw, &specMap)
	dom.nodes[nodeID]["metadata"].(map[string]any)["directorStage"] = specMap

	out, err := opDirectorStageInspect(ctx, json.RawMessage(`{"canvasId":"c1","nodeId":"`+nodeID+`"}`))
	if err != nil {
		t.Fatalf("stage.inspect failed: %v", err)
	}
	warnings, _ := out.(map[string]any)["warnings"].([]director.CompiledWarning)
	foundAxis := false
	for _, w := range warnings {
		if w.Code == "axis_180_crossed" {
			foundAxis = true
			break
		}
	}
	if !foundAxis {
		t.Fatalf("expected director.stage.inspect to include axis_180_crossed warning, got %+v", warnings)
	}
}
