package generation

import (
	"context"
	"testing"
)

type stubStagePort struct {
	stages []string
}

func (s *stubStagePort) SetStage(_ context.Context, stage string) error {
	s.stages = append(s.stages, stage)
	return nil
}

func TestCloudQueuedStageHelpersAndTransitions(t *testing.T) {
	if got := CloudQueuedStage(0); got != "云端正常排队中" {
		t.Fatalf("expected plain stage, got %q", got)
	}
	if got := CloudQueuedStage(2); got != "云端正常排队中（排队第 2 位）" {
		t.Fatalf("expected ranked stage, got %q", got)
	}
	if !IsCloudQueuedStage("云端正常排队中") || !IsCloudQueuedStage("云端正常排队中（排队第 2 位）") {
		t.Fatal("expected IsCloudQueuedStage to match prefix")
	}
	if IsCloudQueuedStage("视频生成中") {
		t.Fatal("unexpected match on active stage")
	}

	port := &stubStagePort{}
	ctx := WithRuntime(context.Background(), Runtime{Stages: port})
	updateCloudPollStage(ctx, "queued", 3, "超分处理中")
	updateCloudPollStage(ctx, "submitted", 0, "超分处理中")
	updateCloudPollStage(ctx, "in_progress", 0, "超分处理中")
	want := []string{"云端正常排队中（排队第 3 位）", "云端正常排队中", "超分处理中"}
	if len(port.stages) != len(want) {
		t.Fatalf("got %v, want %v", port.stages, want)
	}
	for i := range want {
		if port.stages[i] != want[i] {
			t.Fatalf("stage[%d] = %q, want %q", i, port.stages[i], want[i])
		}
	}
}
