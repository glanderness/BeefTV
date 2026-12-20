package generation

import (
	"net/http"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/beeftv"
	"infinite-canvas/backend/internal/modelcatalog"
)

func TestManagedLegacyVideoInputProjectsStaleH3ParamsForSeedanceMini(t *testing.T) {
	version := "seedance-2.0-mini-v1"
	seedanceMiniCap := &modelcatalog.VideoCapabilityConfig{
		Operations:        []string{"text_to_video", "image_to_video", "reference_to_video"},
		Ratios:            []string{"16:9", "9:16"},
		DefaultRatio:      "16:9",
		Resolutions:       []string{"480p", "720p"},
		DefaultResolution: "480p",
		GenerateAudio:     modelcatalog.VideoBooleanConfig{Supported: true, Default: false},
		ReturnLastFrame:   modelcatalog.VideoBooleanConfig{Supported: true, Default: false},
		Draft:             modelcatalog.VideoBooleanConfig{Supported: false, Default: false},
		// Controls, MiddleFrame, ReferenceOrder are omitted (nil) just like live /v1/models JSON.
	}
	input := Input{
		Prompt:          "product launch scene",
		VideoCapability: seedanceMiniCap,
		Config: Config{
			Model:                    "seedance-2.0-mini",
			Size:                     "16:9",
			VideoSeconds:             "10",
			VQuality:                 "720p",
			VideoGenerateAudio:       "false",
			VideoCapabilitiesVersion: &version,
		},
		Metadata: map[string]any{
			"videoEditOperation":     "reference_to_video",
			"videoH3Options":         map[string]any{"prompt_expansion_mode": "quality", "seed": float64(42), "damage_level": "light"},
			"videoMiddleFrameNodeId": "img-2",
			"videoMiddleFrameTime":   2.5,
			"videoReferenceOrder":    []string{"img-1", "img-2"},
			"videoDraftTaskId":       "draft_stale_123",
		},
	}

	intent := managedLegacyVideoInput(input)
	if _, exists := intent.Metadata["videoH3Options"]; exists {
		t.Fatalf("seedance-2.0-mini leaked videoH3Options: %#v", intent.Metadata["videoH3Options"])
	}
	if _, exists := intent.Metadata["videoMiddleFrameNodeId"]; exists {
		t.Fatalf("seedance-2.0-mini leaked videoMiddleFrameNodeId: %#v", intent.Metadata["videoMiddleFrameNodeId"])
	}
	if _, exists := intent.Metadata["videoMiddleFrameTime"]; exists {
		t.Fatalf("seedance-2.0-mini leaked videoMiddleFrameTime: %#v", intent.Metadata["videoMiddleFrameTime"])
	}
	if _, exists := intent.Metadata["videoReferenceOrder"]; exists {
		t.Fatalf("seedance-2.0-mini leaked videoReferenceOrder: %#v", intent.Metadata["videoReferenceOrder"])
	}
	if intent.DraftTaskID != "" {
		t.Fatalf("seedance-2.0-mini leaked DraftTaskID: %q", intent.DraftTaskID)
	}
	op, err := resolveManagedVideoOperation(input, nil)
	if err != nil {
		t.Fatalf("resolveManagedVideoOperation failed after projecting stale draft task: %v", err)
	}
	if op != "reference_to_video" {
		t.Fatalf("resolveManagedVideoOperation = %q, want reference_to_video (must not degrade to draft_to_final)", op)
	}

	klingVersion := "kling-4.5-v1"
	klingCap := &modelcatalog.VideoCapabilityConfig{
		Operations:       []string{"text_to_video", "image_to_video", "draft_to_final"},
		DefaultOperation: "text_to_video",
		Draft:            modelcatalog.VideoBooleanConfig{Supported: true},
	}
	klingInput := Input{
		Prompt:          "switch to kling",
		VideoCapability: klingCap,
		Config:          Config{Model: "kling-4.5-preview", VideoCapabilitiesVersion: &klingVersion},
		Metadata:        map[string]any{"videoEditOperation": "reference_to_video"},
	}
	klingIntent := managedLegacyVideoInput(klingInput)
	if _, exists := klingIntent.Metadata["videoEditOperation"]; exists {
		t.Fatalf("kling-4.5-preview leaked unsupported videoEditOperation: %#v", klingIntent.Metadata["videoEditOperation"])
	}

	body, err := beeftv.LegacyVideoBody(intent)
	if err != nil {
		t.Fatalf("LegacyVideoBody failed: %v", err)
	}
	for _, forbidden := range []string{"prompt_expansion_mode", "seed", "damage_level", "middle_frame_time", "draft_task_id"} {
		if _, exists := body[forbidden]; exists {
			t.Fatalf("outbound body leaked %s: %#v", forbidden, body)
		}
	}
}

func TestClassifyHTTPUnsupportedVideoParameterCopy(t *testing.T) {
	raw := `{"code":"invalid_video_parameters","message":"unsupported video parameter prompt_expansion_mode (请求编号: 202612201038224875408018268d9d6DauK4Rmr)","data":null}`
	failure := ClassifyHTTP(http.StatusBadRequest, "400 Bad Request", raw)
	if failure.Category != CategoryInvalidParams {
		t.Fatalf("category = %s, want %s", failure.Category, CategoryInvalidParams)
	}
	if !strings.Contains(failure.Reason, "提示词增强") {
		t.Fatalf("reason = %q, want 提示词增强", failure.Reason)
	}
	if failure.RequestID != "202612201038224875408018268d9d6DauK4Rmr" {
		t.Fatalf("request id = %q, want 202612201038224875408018268d9d6DauK4Rmr", failure.RequestID)
	}
	if strings.Contains(failure.UserMessage(), "模型不接受当前参数") {
		t.Fatalf("user message fell back to generic copy: %q", failure.UserMessage())
	}

	// Unknown parameter still surfaces exact parameter name cleanly.
	unknownRaw := `{"code":"invalid_video_parameters","message":"unsupported video parameter motion_bucket_id"}`
	unknownFailure := ClassifyHTTP(http.StatusBadRequest, "400 Bad Request", unknownRaw)
	if !strings.Contains(unknownFailure.Reason, "motion_bucket_id") {
		t.Fatalf("unknown param reason = %q, want motion_bucket_id", unknownFailure.Reason)
	}
}
