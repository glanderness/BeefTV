package app

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	localasset "infinite-canvas/backend/internal/asset"
	cw "infinite-canvas/backend/internal/canvasworkflow"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/model"
	localtask "infinite-canvas/backend/internal/task"
)

func replacementString(s string) *string { return &s }

func TestReplacementLocalRetryDoesNotRefreshProviderCredentials(t *testing.T) {
	s, _, _ := workflowFixture(t)
	input, err := cw.PrepareRetryCredentials(s.compileHost(), model.CanvasWorkflowRun{RecipeCipher: "unreadable"}, "replace", &model.Task{Type: model.TaskTypeCanvasMediaTransform, Status: model.TaskStatusFailed, InputJSON: `{"node":{}}`})
	if err != nil || input != "" {
		t.Fatalf("local media retry reached provider credentials: %q %v", input, err)
	}
}

func TestReplacementRetryReconcilesSuccessfulChildWithoutResubmitting(t *testing.T) {
	s, db, _ := workflowFixture(t)
	task := model.Task{ID: "successful-child", UserID: "owner", Type: "canvas_video", Status: model.TaskStatusSucceeded}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	state, _ := json.Marshal(cw.Run{Status: "failed", Steps: []cw.Step{{NodeID: "replace", Status: "failed", TaskID: task.ID, Replacement: &cw.ReplacementProgress{}}}})
	row := model.CanvasWorkflowRun{ID: "retry-reconciliation", UserID: "owner", Status: "failed", StateJSON: string(state)}
	if err := db.Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	run, err := s.workflowRuns().Retry("owner", row.ID)
	if err != nil {
		t.Fatal(err)
	}
	if run.Steps[0].TaskID != task.ID || run.Steps[0].Status != "pending" {
		t.Fatal("successful child was not retained for reconciliation")
	}
}

func TestReplacementCancelFindsChildBeforeParentCheckpoint(t *testing.T) {
	s, db, _ := workflowFixture(t)
	n := cw.Node{ID: "replace", OperationID: cw.CharacterReplacementOperation}
	d, _ := json.Marshal(cw.Definition{Nodes: []cw.Node{n}})
	p, _ := cw.PlanCharacterReplacement(640, 360, 30, 30, nil, 12)
	p.SourceResourceID = "old-action"
	p.Segments[0].ResourceID = "new-depth"
	state, _ := json.Marshal(cw.Run{Status: "running", Steps: []cw.Step{{NodeID: n.ID, Status: "running", Replacement: &cw.ReplacementProgress{PrepareTaskID: "done-prepare", Plan: &p}}}})
	row := model.CanvasWorkflowRun{ID: "cancel-replacement", UserID: "owner", Status: "running", DefinitionJSON: string(d), StateJSON: string(state)}
	if e := db.Create(&row).Error; e != nil {
		t.Fatal(e)
	}
	child := model.Task{ID: "uncheckpointed-child", UserID: "owner", Type: model.TaskTypeCanvasMediaTransform, Status: model.TaskStatusQueued, ClientOperationID: replacementString(cw.StepOperation(row.ID, n.ID) + ":part:0")}
	if e := db.Create(&child).Error; e != nil {
		t.Fatal(e)
	}
	if _, e := s.workflowRuns().Cancel(context.Background(), "owner", row.ID); e != nil {
		t.Fatal(e)
	}
	saved, e := s.repo.TaskForUser("owner", child.ID)
	if e != nil {
		t.Fatal(e)
	}
	if saved.Status != model.TaskStatusCancelled {
		t.Fatal("uncheckpointed child was not cancelled")
	}
}

func TestReplacementReconcilesChildrenAcrossCheckpointCrash(t *testing.T) {
	s, db, _ := workflowFixture(t)
	n := cw.Node{ID: "replace", Title: "Replace", Role: "operation", OperationID: cw.CharacterReplacementOperation, OperationVersion: 1, MediaType: "video", Config: map[string]any{"modelOption": "channel::seedance-2.0-fast"}}
	d := cw.Definition{Version: 1, Nodes: []cw.Node{
		{ID: "source", Role: "input", Title: "原视频", MediaType: "video"},
		{ID: "character", Role: "input", Title: "参考图", MediaType: "image"}, n,
	}, OutputNodeIDs: []string{n.ID}, Edges: []cw.Edge{{From: "source", To: n.ID, ToPort: "video"}, {From: "character", To: n.ID, ToPort: "character"}}}
	steps := map[string]*cw.Step{"source": {Status: "succeeded", ResourceID: "old-action"}, "character": {Status: "succeeded", ResourceID: "new-person"}}
	rawDefinition, _ := json.Marshal(d)
	state, _ := json.Marshal(cw.Run{Steps: []cw.Step{
		{NodeID: "source", Status: "succeeded", ResourceID: steps["source"].ResourceID},
		{NodeID: "character", Status: "succeeded", ResourceID: steps["character"].ResourceID},
		{NodeID: n.ID, Status: "pending"},
	}})
	cipher, err := s.encryptSettingSecret("{}")
	if err != nil {
		t.Fatal(err)
	}
	row := model.CanvasWorkflowRun{ID: "run-replacement", UserID: "owner", Status: "running", DefinitionJSON: string(rawDefinition), StateJSON: string(state), RecipeCipher: cipher}
	if err := db.Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	base := cw.StepOperation(row.ID, n.ID)
	p, _ := cw.PlanCharacterReplacement(640, 360, 30, 30, nil, 12)
	p.SourceResourceID = "old-action"
	p.Segments[0].ResourceID = "new-depth"
	prepare, _ := json.Marshal(map[string]any{"replacementPlan": p})
	tasks := []model.Task{{ID: "prep", UserID: "owner", Type: model.TaskTypeCanvasMediaTransform, Status: model.TaskStatusSucceeded, ClientOperationID: replacementString(base + ":prepare"), ResultJSON: string(prepare)},
		{ID: "part", UserID: "owner", Type: "canvas_video", Status: model.TaskStatusSucceeded, ClientOperationID: replacementString(base + ":part:0"), ResultJSON: `{"video":{"resourceId":"new-output"}}`},
		{ID: "finish", UserID: "owner", Type: model.TaskTypeCanvasMediaTransform, Status: model.TaskStatusSucceeded, ClientOperationID: replacementString(base + ":finish"), ResultJSON: `{"video":{"resourceId":"old-output"}}`}}
	for i := range tasks {
		if e := db.Create(&tasks[i]).Error; e != nil {
			t.Fatal(e)
		}
	}
	for i := 0; i < 3; i++ {
		s.workflowRuns().Advance(&row)
		if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
			t.Fatal(err)
		}
	}
	run, err := cw.RunFromRow(row)
	if err != nil {
		t.Fatal(err)
	}
	step := run.Steps[2]
	if step.Status != "succeeded" || !step.ReviewRequired || step.ResourceID != "old-output" || step.Replacement.Plan.Segments[0].OutputResourceID != "new-output" {
		t.Fatalf("bad final checkpoint %+v", step)
	}
	var count int64
	db.Model(&model.Task{}).Where("client_operation_id LIKE ?", base+"%").Count(&count)
	if count != 3 {
		t.Fatalf("duplicated child tasks: %d", count)
	}
}

func TestReplacementSegmentRejectsOutOfBoundsReferenceVideoDimensionsAndBytes(t *testing.T) {
	s, db, _ := workflowFixture(t)
	if err := db.Create(&model.Resource{ID: "seg-small-dim", UserID: "owner", Kind: "video", Status: model.ResourceStatusReady, MimeType: "video/mp4", Width: 640, Height: 360, Size: 256, DurationMs: 4000}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Resource{ID: "seg-large-bytes", UserID: "owner", Kind: "video", Status: model.ResourceStatusReady, MimeType: "video/mp4", Width: 1280, Height: 720, Size: 2048, DurationMs: 4000}).Error; err != nil {
		t.Fatal(err)
	}
	n := cw.Node{ID: "replace", Title: "Replace", Role: "operation", OperationID: cw.CharacterReplacementOperation, OperationVersion: 1, MediaType: "video", Config: map[string]any{"modelOption": "channel::custom-hd"}}
	d := cw.Definition{Version: 1, Nodes: []cw.Node{
		{ID: "source", Role: "input", Title: "原视频", MediaType: "video"},
		{ID: "character", Role: "input", Title: "参考图", MediaType: "image"}, n,
	}, OutputNodeIDs: []string{n.ID}, Edges: []cw.Edge{{From: "source", To: n.ID, ToPort: "video"}, {From: "character", To: n.ID, ToPort: "character"}}}
	rawDefinition, _ := json.Marshal(d)
	capCfg := map[string]any{
		"video": map[string]any{
			"operations":  []string{"reference_to_video"},
			"resolutions": []string{"720p"},
			"duration":    map[string]any{"selection": "range", "min": 4, "max": 10, "default": 5},
			"references": map[string]any{
				"minImages":      1,
				"maxImages":      2,
				"maxVideos":      1,
				"maxVideoBytes":  512,
				"minVideoWidth":  1280,
				"minVideoHeight": 720,
				"maxVideoWidth":  1920,
				"maxVideoHeight": 1080,
			},
		},
	}
	recipesRaw, _ := json.Marshal(cw.RecipesByNode{
		n.ID: {
			Request: cw.RecipeRequest{
				Type:  "canvas_video",
				Model: "custom-hd",
				Input: map[string]any{"config": map[string]any{"interfaceType": "volcengine-ark-video", "capabilityConfig": capCfg}},
			},
		},
	})
	cipher, err := s.encryptSettingSecret(string(recipesRaw))
	if err != nil {
		t.Fatal(err)
	}
	for _, segID := range []string{"seg-small-dim", "seg-large-bytes"} {
		p := cw.ReplacementPlan{
			Width:            1280,
			Height:           720,
			FPS:              30,
			SourceResourceID: "old-action",
			Segments:         []cw.ReplacementSegment{{ResourceID: segID, GenerationSeconds: 4, ReferenceFrames: 120, EndFrame: 120, ReferenceEndFrame: 120}},
		}
		state, _ := json.Marshal(cw.Run{Steps: []cw.Step{
			{NodeID: "source", Status: "succeeded", ResourceID: "old-action"},
			{NodeID: "character", Status: "succeeded", ResourceID: "new-person"},
			{NodeID: n.ID, Status: "running", Replacement: &cw.ReplacementProgress{PrepareTaskID: "done-prep", Plan: &p}},
		}})
		row := model.CanvasWorkflowRun{ID: "reject-" + segID, UserID: "owner", ClientOperationID: "op-" + segID, Status: "running", DefinitionJSON: string(rawDefinition), StateJSON: string(state), RecipeCipher: cipher}
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
		s.workflowRuns().Advance(&row)
		if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
			t.Fatal(err)
		}
		if row.Status != "failed" {
			t.Fatalf("expected segment %s to be rejected, got status=%s state=%s", segID, row.Status, row.StateJSON)
		}
	}
}

func makeReplacementTestMP4(t *testing.T, ffmpeg, path, duration string, withAudio bool) []byte {
	t.Helper()
	args := []string{"-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30"}
	if withAudio {
		args = append(args, "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=44100", "-t", duration, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path)
	} else {
		args = append(args, "-t", duration, "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", path)
	}
	cmd := exec.Command(ffmpeg, args...)
	mediatools.HideConsole(cmd)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("ffmpeg fixture %s: %s %v", path, out, err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestReplacementWaitsForRemoteDeliveryAndFinishesWithAudio(t *testing.T) {
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip(err)
	}
	s, db, _ := workflowFixture(t)
	tmpDir := t.TempDir()
	sourcePath := filepath.Join(tmpDir, "source.mp4")
	makeReplacementTestMP4(t, ffmpeg, sourcePath, "2.233333333", true)
	sourceFile, err := os.Open(sourcePath)
	if err != nil {
		t.Fatal(err)
	}
	defer sourceFile.Close()
	sourceInfo, _ := sourceFile.Stat()
	sourceRes, err := s.resourceDomain().RecoverOwned("owner", "remote-replacement-source", func() (localasset.RecoveredArtifact, error) {
		return localasset.RecoveredArtifact{Kind: "video", FileName: "source.mp4", MimeType: "video/mp4", Size: sourceInfo.Size(), Width: 640, Height: 360, DurationMs: 2233, Body: sourceFile}, nil
	})
	if err != nil {
		t.Fatal(err)
	}

	replacedBytes := makeReplacementTestMP4(t, ffmpeg, filepath.Join(tmpDir, "replaced.mp4"), "4.0", false)
	mediaServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = w.Write(replacedBytes)
	}))
	defer mediaServer.Close()

	n := cw.Node{ID: "replace", Title: "单人物替换 1", Role: "operation", OperationID: cw.CharacterReplacementOperation, OperationVersion: 1, MediaType: "video", Config: map[string]any{"modelOption": "beeftv::happywan"}}
	d := cw.Definition{
		Version: 1,
		Nodes: []cw.Node{
			{ID: "source", Role: "input", Title: "原视频", MediaType: "video"},
			{ID: "character", Role: "input", Title: "目标人物参考图", MediaType: "image"},
			n,
		},
		OutputNodeIDs: []string{n.ID},
		Edges:         []cw.Edge{{From: "source", To: n.ID, ToPort: "video"}, {From: "character", To: n.ID, ToPort: "character"}},
	}
	rawDefinition, _ := json.Marshal(d)
	state, _ := json.Marshal(cw.Run{Status: "running", Steps: []cw.Step{
		{NodeID: "source", Status: "succeeded", ResourceID: sourceRes.ID},
		{NodeID: "character", Status: "succeeded", ResourceID: "new-person"},
		{NodeID: n.ID, Status: "pending"},
	}})
	cipher, err := s.encryptSettingSecret("{}")
	if err != nil {
		t.Fatal(err)
	}
	row := model.CanvasWorkflowRun{ID: "run-remote-delivery", UserID: "owner", ClientOperationID: "op-remote-delivery", Status: "running", DefinitionJSON: string(rawDefinition), StateJSON: string(state), RecipeCipher: cipher}
	if err := db.Create(&row).Error; err != nil {
		t.Fatal(err)
	}

	// 1. Admit and execute real FFmpeg prepare step.
	s.workflowRuns().Advance(&row)
	if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
		t.Fatal(err)
	}
	run, err := cw.RunFromRow(row)
	if err != nil || run.Steps[2].Replacement == nil || run.Steps[2].Replacement.PrepareTaskID == "" {
		t.Fatalf("prepare task not admitted: %+v %v", run, err)
	}
	prepTask, err := s.repo.TaskForUser("owner", run.Steps[2].Replacement.PrepareTaskID)
	if err != nil {
		t.Fatal(err)
	}
	prepTask.Status = model.TaskStatusRunning
	db.Model(prepTask).Update("status", prepTask.Status)
	if err := s.taskWorker().processCanvasMedia(prepTask, context.Background()); err != nil {
		t.Fatal(err)
	}

	// 2. Advance past prepare and seed the cloud segment task in the post-persist / pre-download state
	// (Status=succeeded, remote HTTP URL only, no resourceId in ResultJSON).
	s.workflowRuns().Advance(&row)
	if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
		t.Fatal(err)
	}
	base := cw.StepOperation(row.ID, n.ID)
	partOp := base + ":part:0"
	remoteResultJSON, _ := json.Marshal(map[string]any{
		"mode":  "video",
		"video": map[string]any{"url": mediaServer.URL + "/replaced.mp4", "mimeType": "video/mp4"},
	})
	partTask := model.Task{
		ID:                "remote-part-0",
		UserID:            "owner",
		Type:              "canvas_video",
		Status:            model.TaskStatusSucceeded,
		Stage:             "任务完成",
		Progress:          100,
		ClientOperationID: replacementString(partOp),
		ResultJSON:        string(remoteResultJSON),
	}
	if err := db.Create(&partTask).Error; err != nil {
		t.Fatal(err)
	}

	// 3. Advancing during the download window must keep the workflow running instead of failing.
	s.workflowRuns().Advance(&row)
	if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
		t.Fatal(err)
	}
	waitingRun, err := cw.RunFromRow(row)
	if err != nil {
		t.Fatal(err)
	}
	if waitingRun.Status != "running" || waitingRun.Steps[2].Status != "running" || waitingRun.Steps[2].TaskID != partTask.ID {
		t.Fatalf("workflow failed instead of waiting for remote delivery: %+v", waitingRun)
	}
	if waitingRun.Steps[2].Stage != "正在下载生成视频（1/1）" {
		t.Fatalf("unexpected delivery wait stage: %q", waitingRun.Steps[2].Stage)
	}

	// 4. Run real Deliverer to download the remote MP4 into local storage (ResultJSON stays unchanged).
	if err := s.generationDeliverer().Deliver(partTask); err != nil {
		t.Fatalf("Deliver() error = %v", err)
	}
	reloadedPart, err := s.repo.TaskForUser("owner", partTask.ID)
	if err != nil {
		t.Fatal(err)
	}
	if cw.OutputResource(reloadedPart.ResultJSON) != "" {
		t.Fatalf("test assumption changed: ResultJSON unexpectedly gained resourceId: %s", reloadedPart.ResultJSON)
	}

	// 5. Next Advance reads the delivered resource ID, protects it, and advances to finish.
	s.workflowRuns().Advance(&row)
	if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
		t.Fatal(err)
	}
	afterPartRun, err := cw.RunFromRow(row)
	if err != nil {
		t.Fatal(err)
	}
	deliveredResID := afterPartRun.Steps[2].Replacement.Plan.Segments[0].OutputResourceID
	if deliveredResID == "" || afterPartRun.Steps[2].TaskID != "" {
		t.Fatalf("delivered remote segment was not bound to plan: %+v", afterPartRun.Steps[2])
	}
	var protectedCount int64
	db.Model(&model.CanvasWorkflowResource{}).Where("owner_id = ? AND resource_id = ?", row.ID, deliveredResID).Count(&protectedCount)
	if protectedCount != 1 {
		t.Fatalf("delivered segment resource was not protected: count=%d", protectedCount)
	}

	// 6. Admit and execute real FFmpeg finish step, then verify final video preserves original audio.
	s.workflowRuns().Advance(&row)
	if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
		t.Fatal(err)
	}
	finishPendingRun, err := cw.RunFromRow(row)
	if err != nil || finishPendingRun.Steps[2].Replacement.FinishTaskID == "" {
		t.Fatalf("finish task not admitted: %+v %v", finishPendingRun, err)
	}
	finishTask, err := s.repo.TaskForUser("owner", finishPendingRun.Steps[2].Replacement.FinishTaskID)
	if err != nil {
		t.Fatal(err)
	}
	finishTask.Status = model.TaskStatusRunning
	db.Model(finishTask).Update("status", finishTask.Status)
	if err := s.taskWorker().processCanvasMedia(finishTask, context.Background()); err != nil {
		t.Fatal(err)
	}

	s.workflowRuns().Advance(&row)
	if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
		t.Fatal(err)
	}
	doneRun, err := cw.RunFromRow(row)
	if err != nil {
		t.Fatal(err)
	}
	if doneRun.Status != "succeeded" || doneRun.Steps[2].Status != "succeeded" || !doneRun.Steps[2].ReviewRequired || doneRun.Steps[2].ResourceID == "" {
		t.Fatalf("replacement workflow did not complete: %+v", doneRun)
	}
	_, finalBody, err := s.OpenResource("owner", doneRun.Steps[2].ResourceID)
	if err != nil {
		t.Fatal(err)
	}
	defer finalBody.Close()
	finalPath := filepath.Join(tmpDir, "final-check.mp4")
	finalBytes, err := io.ReadAll(finalBody)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(finalPath, finalBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	probed, err := mediatools.ProbeLocal(context.Background(), finalPath)
	if err != nil {
		t.Fatal(err)
	}
	if !probed.HasVideo || !probed.HasAudio || probed.Width != 640 || probed.Height != 360 {
		t.Fatalf("final replacement output missing video/audio/geometry: %+v", probed)
	}
}

func TestReplacementRetryRecoversAlreadyDeliveredRemoteSegmentWithoutResubmitting(t *testing.T) {
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip(err)
	}
	s, db, _ := workflowFixture(t)
	tmpDir := t.TempDir()
	replacedBytes := makeReplacementTestMP4(t, ffmpeg, filepath.Join(tmpDir, "replaced.mp4"), "4.0", false)
	mediaServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = w.Write(replacedBytes)
	}))
	defer mediaServer.Close()

	n := cw.Node{ID: "replace", Title: "单人物替换 1", Role: "operation", OperationID: cw.CharacterReplacementOperation, OperationVersion: 1, MediaType: "video", Config: map[string]any{"modelOption": "beeftv::happywan"}}
	d := cw.Definition{
		Version: 1,
		Nodes: []cw.Node{
			{ID: "source", Role: "input", Title: "原视频", MediaType: "video"},
			{ID: "character", Role: "input", Title: "参考图", MediaType: "image"},
			n,
		},
		OutputNodeIDs: []string{n.ID},
		Edges:         []cw.Edge{{From: "source", To: n.ID, ToPort: "video"}, {From: "character", To: n.ID, ToPort: "character"}},
	}
	rawDefinition, _ := json.Marshal(d)
	p, _ := cw.PlanCharacterReplacement(640, 360, 30, 30, nil, 12)
	p.SourceResourceID = "old-action"
	p.Segments[0].ResourceID = "new-depth"

	runID := "retry-delivered-remote"
	base := cw.StepOperation(runID, n.ID)
	remoteResultJSON, _ := json.Marshal(map[string]any{
		"mode":  "video",
		"video": map[string]any{"url": mediaServer.URL + "/replaced.mp4", "mimeType": "video/mp4"},
	})
	partTask := model.Task{
		ID:                "delivered-remote-part-0",
		UserID:            "owner",
		Type:              "canvas_video",
		Status:            model.TaskStatusSucceeded,
		Stage:             "任务完成",
		Progress:          100,
		ClientOperationID: replacementString(base + ":part:0"),
		ResultJSON:        string(remoteResultJSON),
	}
	finishTask := model.Task{
		ID:                "finish-after-retry",
		UserID:            "owner",
		Type:              model.TaskTypeCanvasMediaTransform,
		Status:            model.TaskStatusSucceeded,
		ClientOperationID: replacementString(base + ":finish"),
		ResultJSON:        `{"video":{"resourceId":"old-output"}}`,
	}
	for _, task := range []model.Task{partTask, finishTask} {
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := s.generationDeliverer().Deliver(partTask); err != nil {
		t.Fatalf("Deliver() error = %v", err)
	}

	p.Segments[0].TaskID = partTask.ID
	state, _ := json.Marshal(cw.Run{
		Status: "failed",
		Error:  "人物替换任务完成但结果未持久保存，请恢复任务结果",
		Steps: []cw.Step{
			{NodeID: "source", Status: "succeeded", ResourceID: "old-action"},
			{NodeID: "character", Status: "succeeded", ResourceID: "new-person"},
			{
				NodeID:      n.ID,
				Status:      "failed",
				Error:       "人物替换任务完成但结果未持久保存，请恢复任务结果",
				TaskID:      partTask.ID,
				Replacement: &cw.ReplacementProgress{PrepareTaskID: "prep-done", Plan: &p},
			},
		},
	})
	cipher, err := s.encryptSettingSecret("{}")
	if err != nil {
		t.Fatal(err)
	}
	row := model.CanvasWorkflowRun{ID: runID, UserID: "owner", ClientOperationID: "op-retry-delivered", Status: "failed", DefinitionJSON: string(rawDefinition), StateJSON: string(state), RecipeCipher: cipher}
	if err := db.Create(&row).Error; err != nil {
		t.Fatal(err)
	}

	retried, err := s.workflowRuns().Retry("owner", row.ID)
	if err != nil || retried.Status != "queued" || retried.Steps[2].TaskID != partTask.ID {
		t.Fatalf("Retry() = %+v %v", retried, err)
	}
	for i := 0; i < 2; i++ {
		if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
			t.Fatal(err)
		}
		s.workflowRuns().Advance(&row)
	}
	if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
		t.Fatal(err)
	}
	recovered, err := cw.RunFromRow(row)
	if err != nil {
		t.Fatal(err)
	}
	if recovered.Status != "succeeded" || recovered.Steps[2].Status != "succeeded" || recovered.Steps[2].ResourceID != "old-output" || recovered.Steps[2].Replacement.Plan.Segments[0].OutputResourceID == "" {
		t.Fatalf("retry did not recover delivered remote segment: %+v", recovered)
	}
	var partCount int64
	db.Model(&model.Task{}).Where("client_operation_id = ?", base+":part:0").Count(&partCount)
	if partCount != 1 {
		t.Fatalf("part:0 was resubmitted on retry: count=%d", partCount)
	}
}

func TestReplacementFailsWhenDeliveryPausedOrOutputUnusable(t *testing.T) {
	for _, tc := range []struct {
		name           string
		stage          string
		resultJSON     string
		runDeliver     bool
	}{
		{name: "delivery timed out", stage: model.TaskStageDeliveryTimedOut, resultJSON: `{"mode":"video","video":{"url":"https://example.invalid/out.mp4"}}`},
		{name: "delivery paused", stage: model.TaskStageDeliveryPaused, resultJSON: `{"mode":"video","video":{"url":"https://example.invalid/out.mp4"}}`},
		{name: "empty result json", stage: "任务完成", resultJSON: `{}`},
		{name: "unsupported blob url", stage: "任务完成", resultJSON: `{"mode":"video","video":{"url":"blob:local"}}`},
		{name: "recorded unsupported delivery", stage: "任务完成", resultJSON: `{"mode":"video","video":{"url":"blob:local"}}`, runDeliver: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, db, _ := workflowFixture(t)
			n := cw.Node{ID: "replace", Title: "Replace", Role: "operation", OperationID: cw.CharacterReplacementOperation, OperationVersion: 1, MediaType: "video", Config: map[string]any{"modelOption": "beeftv::happywan"}}
			d := cw.Definition{
				Version: 1,
				Nodes: []cw.Node{
					{ID: "source", Role: "input", Title: "原视频", MediaType: "video"},
					{ID: "character", Role: "input", Title: "参考图", MediaType: "image"},
					n,
				},
				OutputNodeIDs: []string{n.ID},
				Edges:         []cw.Edge{{From: "source", To: n.ID, ToPort: "video"}, {From: "character", To: n.ID, ToPort: "character"}},
			}
			rawDefinition, _ := json.Marshal(d)
			p, _ := cw.PlanCharacterReplacement(640, 360, 30, 30, nil, 12)
			p.SourceResourceID = "old-action"
			p.Segments[0].ResourceID = "new-depth"

			runID := "fail-" + tc.name
			base := cw.StepOperation(runID, n.ID)
			partTask := model.Task{
				ID:                "part-" + tc.name,
				UserID:            "owner",
				Type:              "canvas_video",
				Status:            model.TaskStatusSucceeded,
				Stage:             tc.stage,
				ClientOperationID: replacementString(base + ":part:0"),
				ResultJSON:        tc.resultJSON,
			}
			if err := db.Create(&partTask).Error; err != nil {
				t.Fatal(err)
			}
			if tc.runDeliver {
				_ = s.generationDeliverer().Deliver(partTask)
			}
			state, _ := json.Marshal(cw.Run{Status: "running", Steps: []cw.Step{
				{NodeID: "source", Status: "succeeded", ResourceID: "old-action"},
				{NodeID: "character", Status: "succeeded", ResourceID: "new-person"},
				{NodeID: n.ID, Status: "running", TaskID: partTask.ID, Replacement: &cw.ReplacementProgress{PrepareTaskID: "prep", Plan: &p}},
			}})
			cipher, err := s.encryptSettingSecret("{}")
			if err != nil {
				t.Fatal(err)
			}
			row := model.CanvasWorkflowRun{ID: runID, UserID: "owner", ClientOperationID: "op-" + tc.name, Status: "running", DefinitionJSON: string(rawDefinition), StateJSON: string(state), RecipeCipher: cipher}
			if err := db.Create(&row).Error; err != nil {
				t.Fatal(err)
			}
			s.workflowRuns().Advance(&row)
			if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
				t.Fatal(err)
			}
			got, err := cw.RunFromRow(row)
			if err != nil {
				t.Fatal(err)
			}
			if got.Status != "failed" || got.Steps[2].Status != "failed" {
				t.Fatalf("expected failed run for %s, got %+v", tc.name, got)
			}
		})
	}
}

func TestReplacementWaitsWhenRemoteVideoPendingAlongsideInlineAudio(t *testing.T) {
	s, db, _ := workflowFixture(t)
	if err := db.Create(&model.Resource{ID: "inline-audio-1", UserID: "owner", Kind: "audio", Status: model.ResourceStatusReady, MimeType: "audio/mpeg"}).Error; err != nil {
		t.Fatal(err)
	}
	n := cw.Node{ID: "replace", Title: "Replace", Role: "operation", OperationID: cw.CharacterReplacementOperation, OperationVersion: 1, MediaType: "video", Config: map[string]any{"modelOption": "beeftv::happywan"}}
	d := cw.Definition{
		Version: 1,
		Nodes: []cw.Node{
			{ID: "source", Role: "input", Title: "原视频", MediaType: "video"},
			{ID: "character", Role: "input", Title: "参考图", MediaType: "image"},
			n,
		},
		OutputNodeIDs: []string{n.ID},
		Edges:         []cw.Edge{{From: "source", To: n.ID, ToPort: "video"}, {From: "character", To: n.ID, ToPort: "character"}},
	}
	rawDefinition, _ := json.Marshal(d)
	p, _ := cw.PlanCharacterReplacement(640, 360, 30, 30, nil, 12)
	p.SourceResourceID = "old-action"
	p.Segments[0].ResourceID = "new-depth"

	runID := "wait-video-with-inline-audio"
	base := cw.StepOperation(runID, n.ID)
	partTask := model.Task{
		ID:                "part-video-and-audio",
		UserID:            "owner",
		Type:              "canvas_video",
		Status:            model.TaskStatusSucceeded,
		Stage:             "任务完成",
		ClientOperationID: replacementString(base + ":part:0"),
		ResultJSON:        `{"mode":"video","video":{"url":"https://example.invalid/out.mp4"},"audio":{"resourceId":"inline-audio-1"}}`,
	}
	if err := db.Create(&partTask).Error; err != nil {
		t.Fatal(err)
	}
	state, _ := json.Marshal(cw.Run{Status: "running", Steps: []cw.Step{
		{NodeID: "source", Status: "succeeded", ResourceID: "old-action"},
		{NodeID: "character", Status: "succeeded", ResourceID: "new-person"},
		{NodeID: n.ID, Status: "running", TaskID: partTask.ID, Replacement: &cw.ReplacementProgress{PrepareTaskID: "prep", Plan: &p}},
	}})
	cipher, err := s.encryptSettingSecret("{}")
	if err != nil {
		t.Fatal(err)
	}
	row := model.CanvasWorkflowRun{ID: runID, UserID: "owner", ClientOperationID: "op-video-audio", Status: "running", DefinitionJSON: string(rawDefinition), StateJSON: string(state), RecipeCipher: cipher}
	if err := db.Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	s.workflowRuns().Advance(&row)
	if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
		t.Fatal(err)
	}
	got, err := cw.RunFromRow(row)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != "running" || got.Steps[2].Status != "running" || got.Steps[2].Stage != "正在下载生成视频（1/1）" {
		t.Fatalf("inline audio side-output broke pending remote video wait: %+v", got)
	}
}

func TestWorkflowDoesNotResurrectDeletedAssetTombstoneOrSpinOnMissingResource(t *testing.T) {
	t.Run("replacement respects asset_deleted tombstone on inline and remote outputs", func(t *testing.T) {
		for _, tc := range []struct {
			name       string
			resultJSON string
		}{
			{"inline resourceId", `{"mode":"video","video":{"resourceId":"new-output"}}`},
			{"remote url", `{"mode":"video","video":{"url":"https://example.invalid/out.mp4"}}`},
		} {
			t.Run(tc.name, func(t *testing.T) {
				s, db, _ := workflowFixture(t)
				n := cw.Node{ID: "replace", Title: "Replace", Role: "operation", OperationID: cw.CharacterReplacementOperation, OperationVersion: 1, MediaType: "video", Config: map[string]any{"modelOption": "beeftv::happywan"}}
				d := cw.Definition{
					Version: 1,
					Nodes: []cw.Node{
						{ID: "source", Role: "input", Title: "原视频", MediaType: "video"},
						{ID: "character", Role: "input", Title: "参考图", MediaType: "image"},
						n,
					},
					OutputNodeIDs: []string{n.ID},
					Edges:         []cw.Edge{{From: "source", To: n.ID, ToPort: "video"}, {From: "character", To: n.ID, ToPort: "character"}},
				}
				rawDefinition, _ := json.Marshal(d)
				p, _ := cw.PlanCharacterReplacement(640, 360, 30, 30, nil, 12)
				p.SourceResourceID = "old-action"
				p.Segments[0].ResourceID = "new-depth"

				runID := "deleted-tombstone-" + tc.name
				base := cw.StepOperation(runID, n.ID)
				partTask := model.Task{
					ID:                "part-deleted-" + tc.name,
					UserID:            "owner",
					Type:              "canvas_video",
					Status:            model.TaskStatusSucceeded,
					Stage:             "任务完成",
					ClientOperationID: replacementString(base + ":part:0"),
					ResultJSON:        tc.resultJSON,
				}
				if err := db.Create(&partTask).Error; err != nil {
					t.Fatal(err)
				}
				payload, err := localtask.EncodeOutputPayload(localtask.CanonicalOutput{
					OutputIndex:              0,
					MediaType:                "video",
					ResourceID:               "new-output",
					MaterializationErrorCode: localtask.MaterializeErrorAssetDeleted,
				})
				if err != nil {
					t.Fatal(err)
				}
				if err := db.Create(&model.Result{ID: "tombstone-" + tc.name, UserID: "owner", TaskID: partTask.ID, Kind: "generation_output", Payload: payload}).Error; err != nil {
					t.Fatal(err)
				}
				state, _ := json.Marshal(cw.Run{Status: "running", Steps: []cw.Step{
					{NodeID: "source", Status: "succeeded", ResourceID: "old-action"},
					{NodeID: "character", Status: "succeeded", ResourceID: "new-person"},
					{NodeID: n.ID, Status: "running", TaskID: partTask.ID, Replacement: &cw.ReplacementProgress{PrepareTaskID: "prep", Plan: &p}},
				}})
				cipher, err := s.encryptSettingSecret("{}")
				if err != nil {
					t.Fatal(err)
				}
				row := model.CanvasWorkflowRun{ID: runID, UserID: "owner", ClientOperationID: "op-del-" + tc.name, Status: "running", DefinitionJSON: string(rawDefinition), StateJSON: string(state), RecipeCipher: cipher}
				if err := db.Create(&row).Error; err != nil {
					t.Fatal(err)
				}
				s.workflowRuns().Advance(&row)
				if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
					t.Fatal(err)
				}
				got, err := cw.RunFromRow(row)
				if err != nil {
					t.Fatal(err)
				}
				if got.Status != "failed" || got.Steps[2].Status != "failed" {
					t.Fatalf("deleted asset tombstone was resurrected for %s: %+v", tc.name, got)
				}
			})
		}
	})

	t.Run("ordinary workflow fails immediately when materialized resource is missing or wrong kind", func(t *testing.T) {
		for _, tc := range []struct {
			name       string
			resultJSON string
		}{
			{"missing resource", `{"mode":"video","video":{"resourceId":"does-not-exist"}}`},
			{"wrong kind resource", `{"mode":"video","video":{"resourceId":"old-person"}}`},
		} {
			t.Run(tc.name, func(t *testing.T) {
				s, db, definition := workflowFixture(t)
				template, err := s.workflowTemplates().Create("owner", cw.CreateRequest{Name: "Missing res " + tc.name, Definition: definition})
				if err != nil {
					t.Fatal(err)
				}
				run, err := s.workflowRuns().Start("owner", template.ID, cw.RunRequest{TemplateRevision: template.Revision, ClientOperationID: "missing-res-" + tc.name})
				if err != nil {
					t.Fatal(err)
				}
				depthOp, genOp := cw.StepOperation(run.ID, "depth"), cw.StepOperation(run.ID, "gen")
				for _, task := range []model.Task{
					{ID: "depth-" + tc.name, UserID: "owner", Type: model.TaskTypeDepthCapture, Status: model.TaskStatusSucceeded, ClientOperationID: &depthOp, ResultJSON: `{"video":{"resourceId":"new-depth"}}`},
					{ID: "gen-" + tc.name, UserID: "owner", Type: "canvas_video", Status: model.TaskStatusSucceeded, Stage: "任务完成", ClientOperationID: &genOp, ResultJSON: tc.resultJSON},
				} {
					if err := db.Create(&task).Error; err != nil {
						t.Fatal(err)
					}
				}
				s.workflowRuns().AdvanceAll(context.Background())
				got, err := s.workflowRuns().Get("owner", run.ID)
				if err != nil {
					t.Fatal(err)
				}
				if got.Status != "failed" {
					t.Fatalf("ordinary workflow spun instead of failing on %s: %+v", tc.name, got)
				}
			})
		}
	})

	t.Run("ordinary multi-image error without image.select is not overwritten", func(t *testing.T) {
		s, db, _ := workflowFixture(t)
		for _, id := range []string{"batch-img-1", "batch-img-2"} {
			if err := db.Create(&model.Resource{ID: id, UserID: "owner", Kind: "image", Status: model.ResourceStatusReady, MimeType: "image/png"}).Error; err != nil {
				t.Fatal(err)
			}
		}
		d := cw.Definition{
			Version: 1,
			Nodes: []cw.Node{
				{ID: "gen", Title: "生图", Role: "generation", MediaType: "image"},
				{ID: "desc", Title: "反推", Role: "operation", MediaType: "text", OperationID: "image.describe", OperationVersion: 1},
			},
			Edges:         []cw.Edge{{From: "gen", To: "desc"}},
			OutputNodeIDs: []string{"desc"},
		}
		rawDef, _ := json.Marshal(d)
		runID := "multi-image-no-select"
		genOp := cw.StepOperation(runID, "gen")
		task := model.Task{
			ID:                "gen-multi-img",
			UserID:            "owner",
			Type:              "canvas_image",
			Status:            model.TaskStatusSucceeded,
			Stage:             "任务完成",
			ClientOperationID: &genOp,
			ResultJSON:        `{"images":[{"resourceId":"batch-img-1"},{"resourceId":"batch-img-2"}]}`,
		}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}
		state, _ := json.Marshal(cw.Run{Status: "running", Steps: []cw.Step{{NodeID: "gen", Status: "running", TaskID: task.ID}, {NodeID: "desc", Status: "pending"}}})
		cipher, err := s.encryptSettingSecret("{}")
		if err != nil {
			t.Fatal(err)
		}
		row := model.CanvasWorkflowRun{ID: runID, UserID: "owner", ClientOperationID: "op-multi-img", Status: "running", DefinitionJSON: string(rawDef), StateJSON: string(state), RecipeCipher: cipher}
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
		s.workflowRuns().Advance(&row)
		if err := db.First(&row, "id = ?", row.ID).Error; err != nil {
			t.Fatal(err)
		}
		got, err := cw.RunFromRow(row)
		if err != nil {
			t.Fatal(err)
		}
		if got.Status != "failed" || got.Steps[0].Error != "多张图片需先经过选择图片结果" {
			t.Fatalf("multi-image error was overwritten: %+v", got)
		}
	})
}
