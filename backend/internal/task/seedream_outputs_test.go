package task

import (
	"infinite-canvas/backend/internal/model"
	"testing"
)

func TestSeedreamOutputIdentitiesStayTaskScoped(t *testing.T) {
	task := model.Task{ID: "task", Type: "canvas_image", Model: "channel::dola-seedream-5-0-pro-260628", InputJSON: `{"metadata":{"nodeId":"root"}}`}
	if OutputBinding(task, 0).NodeID != "root" || OutputBinding(task, 1).NodeID != "image-output-task-1" || SeedreamOutputNodeID(task, 29) != "image-output-task-29" || SeedreamOutputNodeID(task, 99) != "image-output-task-99" || SeedreamOutputNodeID(task, 100) != "" {
		t.Fatal("wrong destinations")
	}
	task.ID = "other"
	if OutputBinding(task, 1).NodeID != "image-output-other-1" {
		t.Fatal("not scoped to task")
	}
	task.InputJSON = `{"metadata":{"nodeId":"root","outputNodeIds":["a","b"]}}`
	if SeedreamOutputRoot(task) != "" {
		t.Fatal("fixed destinations changed")
	}
	// Any single-root canvas_image model (e.g. nano-banana-3 autonomous multi-image or SVG+PNG) derives task-scoped sibling node IDs.
	task.Model = "beeftv::nano-banana-3"
	task.InputJSON = `{"metadata":{"nodeId":"root"}}`
	if OutputBinding(task, 0).NodeID != "root" || OutputBinding(task, 1).NodeID != "image-output-other-1" || OutputBinding(task, 4).NodeID != "image-output-other-4" {
		t.Fatal("single-root non-seedream image model did not derive task-scoped sibling outputs")
	}
	task.Type = "canvas_video"
	if SeedreamOutputRoot(task) != "" {
		t.Fatal("non-image task must not derive image output siblings")
	}
}

func TestVariableOutputIdentitiesCoverAudioAndVideoTranslation(t *testing.T) {
	stemTask := model.Task{
		ID:        "stem-1",
		Type:      "canvas_audio",
		Operation: "stem_separation",
		InputJSON: `{"metadata":{"nodeId":"audio-root","audioOperation":"stem_separation"}}`,
	}
	if VariableOutputRoot(stemTask) != "audio-root" {
		t.Fatalf("expected stem root audio-root, got %q", VariableOutputRoot(stemTask))
	}
	if VariableOutputNodeID(stemTask, 0, "audio", "") != "audio-root" ||
		VariableOutputNodeID(stemTask, 1, "audio", "") != "audio-output-stem-1-1" ||
		VariableOutputNodeID(stemTask, 2, "audio", "") != "audio-output-stem-1-2" {
		t.Fatalf("unexpected stem sibling IDs")
	}
	if !IsSecondaryMediaToolOutput(stemTask, 1) || IsSecondaryMediaToolOutput(stemTask, 0) {
		t.Fatal("IsSecondaryMediaToolOutput mismatch for stem_separation")
	}

	transTask := model.Task{
		ID:        "trans-1",
		Type:      "canvas_video",
		Operation: "video_translation",
		InputJSON: `{"metadata":{"nodeId":"video-root","videoOperation":"video_translation","companionNodeId":"audio-orig"}}`,
	}
	if VariableOutputRoot(transTask) != "video-root" {
		t.Fatalf("expected translation root video-root, got %q", VariableOutputRoot(transTask))
	}
	if VariableOutputNodeID(transTask, 0, "video", "audio-orig") != "video-root" ||
		VariableOutputNodeID(transTask, 1, "audio", "audio-orig") != "audio-orig" ||
		VariableOutputNodeID(transTask, 2, "audio", "audio-orig") != "audio-output-trans-1-2" ||
		VariableOutputNodeID(transTask, 1, "audio", "") != "audio-output-trans-1-1" {
		t.Fatal("unexpected video_translation node IDs")
	}
	if VariableOutputNodeID(transTask, 1, "video", "") != "" {
		t.Fatal("secondary video output on video_translation must not derive a sibling")
	}

	plainVideo := model.Task{
		ID:        "vid-1",
		Type:      "canvas_video",
		Operation: "text_to_video",
		InputJSON: `{"metadata":{"nodeId":"vid-root"}}`,
	}
	if VariableOutputRoot(plainVideo) != "" {
		t.Fatal("plain video task must not expose VariableOutputRoot")
	}
}
