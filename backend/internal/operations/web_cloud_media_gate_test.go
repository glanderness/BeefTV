package operations

import (
	"context"
	"encoding/json"
	"testing"

	localasset "infinite-canvas/backend/internal/asset"
	"infinite-canvas/backend/internal/editing"
	"infinite-canvas/backend/internal/mediatools"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/transcription"
)

type stubWebCloudMedia struct {
	localasset.CloudMediaBackend
	requestIDs []string
}

func (s *stubWebCloudMedia) TranscribeResource(_ context.Context, _, _, _, requestID, _ string, _ func(string) error, _ func(string, int) error) (transcription.Result, error) {
	s.requestIDs = append(s.requestIDs, requestID)
	return transcription.Result{
		Language: "zh",
		Segments: []transcription.Segment{{StartMs: 0, EndMs: 1000, Text: "ok"}},
		SRT:      "1\n00:00:00,000 --> 00:00:01,000\nok\n",
	}, nil
}

type stubWebCloudDeriver struct {
	*fakeMediaDeriver
	cloud localasset.CloudMediaBackend
}

func (d *stubWebCloudDeriver) CloudMedia() localasset.CloudMediaBackend {
	return d.cloud
}

func TestWebModePaidMediaPrecheckAndGate(t *testing.T) {
	db := openTranscribeTestDB(t)
	d := &mediaDomain{owner: "owner", data: []byte("fake"), mimeType: "video/mp4"}

	cases := []struct {
		toolName string
		opName   string
		params   string
		wantKind string
	}{
		{"media_transcribe", "media.transcribe", `{"canvasId":"c1","resourceId":"res-1"}`, model.MandateKindMediaTranscribe},
		{"canvas_video_separate_audio", "canvas.video.separate_audio", `{"canvasId":"c1","nodeId":"v1","expectedRevision":0}`, model.MandateKindCloudMedia},
		{"canvas_video_add_label", "canvas.video.add_label", `{"canvasId":"c1","nodeId":"v1","expectedRevision":0,"text":"AI生成"}`, model.MandateKindCloudMedia},
		{"canvas_video_split_shots", "canvas.video.split_shots", `{"canvasId":"c1","nodeId":"v1","expectedRevision":0,"cutsMs":[1000]}`, model.MandateKindCloudMedia},
		{"canvas_timeline_render", "canvas.timeline.render", `{"canvasId":"c1","expectedRevision":0}`, model.MandateKindCloudMedia},
		{"canvas_timeline_render_adhoc", "canvas.timeline.render_adhoc", `{"canvasId":"c1","timeline":{}}`, model.MandateKindCloudMedia},
		{"canvas_timeline_deliver", "canvas.timeline.deliver", `{"canvasId":"c1","expectedRevision":0}`, model.MandateKindCloudMedia},
	}

	// Desktop mode (SetWebMode(false)): all 7 return allow cleanly.
	SetWebMode(false)
	for _, tc := range cases {
		res, err := EvaluatePaidToolPrecheckInTx(db, d, "owner", ToolPrecheckRequest{
			CanvasID: "c1", TurnID: "t-desk", ToolName: tc.toolName, OpName: tc.opName, CallID: "call-desk-" + tc.opName,
			Params: json.RawMessage(tc.params),
		})
		if err != nil || res.Decision != "allow" {
			t.Fatalf("desktop precheck %s = (%+v, %v), want allow", tc.opName, res, err)
		}
	}

	// Web mode (SetWebMode(true)): all 7 require approval without active mandate.
	SetWebMode(true)
	t.Cleanup(func() { SetWebMode(false) })
	if err := db.Create(&model.AssistantTurn{
		TurnID: "t-web", UserID: "owner", CanvasID: "c1", DurableSessionID: "sess-w", State: "open",
	}).Error; err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		res, err := EvaluatePaidToolPrecheckInTx(db, d, "owner", ToolPrecheckRequest{
			CanvasID: "c1", SessionID: "sess-w", TurnID: "t-web",
			ToolName: tc.toolName, OpName: tc.opName, CallID: "call-web-" + tc.opName,
			Params: json.RawMessage(tc.params),
		})
		if err != nil || res.Decision != "approval_required" || len(res.Kinds) != 1 || res.Kinds[0] != tc.wantKind {
			t.Fatalf("web precheck %s = (%+v, %v), want approval_required/%s", tc.opName, res, err, tc.wantKind)
		}
	}

	// Direct execution of acquireWebCloudMediaPermit without mandate must fail closed.
	store := NewStore(db)
	execCtx := &Context{
		Context: context.Background(),
		UserID:  "owner",
		TurnID:  "t-web",
		Caller:  Caller{Kind: CallerAssistant},
		Domain:  d,
		Store:   store,
	}
	if _, err := acquireWebCloudMediaPermit(execCtx, "c1", "canvas.video.add_label", "v1:AI生成"); AsError(err) == nil || AsError(err).Reason != "approval_required" {
		t.Fatalf("expected approval_required from acquireWebCloudMediaPermit, got %v", err)
	}

	// With an active legacy mandate (MaxUnquotedCount: 0, AllowedKinds: ["image","video"]),
	// cloud_media ops are allowed automatically without consuming unquoted slots.
	legacyMandate, err := CreateProductionMandateInTx(db, "owner", CreateProductionMandateInput{
		CanvasID:         "c1",
		SessionID:        "sess-w",
		MaxAmountCNY:     10,
		MaxUnquotedCount: 0,
		AllowedKinds:     []string{model.MandateKindImage, model.MandateKindVideo},
		ApprovedBy:       "ui",
	})
	if err != nil {
		t.Fatal(err)
	}
	renderPrecheck, err := EvaluatePaidToolPrecheckInTx(db, d, "owner", ToolPrecheckRequest{
		CanvasID: "c1", SessionID: "sess-w", TurnID: "t-web",
		ToolName: "canvas_timeline_render", OpName: "canvas.timeline.render", CallID: "call-web-render-auto",
		Params: json.RawMessage(`{"canvasId":"c1","expectedRevision":0}`),
	})
	if err != nil || renderPrecheck.Decision != "allow" || renderPrecheck.UnquotedCount != 0 {
		t.Fatalf("expected active legacy mandate to auto-allow cloud_media with 0 unquoted, got (%+v, %v)", renderPrecheck, err)
	}
	permit, err := acquireWebCloudMediaPermit(execCtx, "c1", "canvas.timeline.render", "timeline")
	if err != nil || permit == nil || permit.mandateID != legacyMandate.ID {
		t.Fatalf("expected acquireWebCloudMediaPermit to succeed under legacy mandate, got (%+v, %v)", permit, err)
	}
	permit.Settle("")
	afterMandate, err := GetProductionMandateInTx(db, "owner", legacyMandate.ID)
	if err != nil || afterMandate.UsedUnquotedCount != 0 || afterMandate.SpentAmountCNY != 0 {
		t.Fatalf("expected cloud_media not to consume unquoted/budget slots, got (%+v, %v)", afterMandate, err)
	}
}

func TestWebCloudMediaDeterministicTranscribeAndSplitShotsRejectsKeyframes(t *testing.T) {
	SetWebMode(true)
	t.Cleanup(func() { SetWebMode(false) })

	// 1. media.transcribe with OperationID == "" derives identical request_id across calls for identical source & language.
	cloudStub := &stubWebCloudMedia{}
	d := &mediaDomain{owner: "owner", data: []byte("audio"), mimeType: "video/mp4"}
	ctx := &Context{
		Context:      context.Background(),
		UserID:       "owner",
		Caller:       Caller{Kind: CallerManual},
		Domain:       d,
		MediaDeriver: &stubWebCloudDeriver{cloud: cloudStub},
	}
	raw, _ := json.Marshal(mediaTranscribeArgs{CanvasID: "canvas", ResourceID: "resource", Language: "zh"})
	if _, err := runMediaTranscribe(ctx, raw); err != nil {
		t.Fatalf("first runMediaTranscribe: %v", err)
	}
	if _, err := runMediaTranscribe(ctx, raw); err != nil {
		t.Fatalf("second runMediaTranscribe: %v", err)
	}
	if len(cloudStub.requestIDs) != 2 || cloudStub.requestIDs[0] == "" || cloudStub.requestIDs[0] != cloudStub.requestIDs[1] {
		t.Fatalf("expected deterministic identical request_id, got %v", cloudStub.requestIDs)
	}

	// 2. canvas.video.split_shots explicitly passed createKeyframes=true in Web mode fails closed.
	if _, err := opCanvasVideoSplitShots(ctx, json.RawMessage(`{"canvasId":"c1","nodeId":"v1","expectedRevision":0,"cutsMs":[1000],"createKeyframes":true}`)); AsError(err) == nil || AsError(err).Reason != "web_browser_frames_only" {
		t.Fatalf("expected web_browser_frames_only when createKeyframes=true in Web mode, got %v", err)
	}
	_ = editing.Options{}
	_ = mediatools.VideoLabelOptions{}
}
