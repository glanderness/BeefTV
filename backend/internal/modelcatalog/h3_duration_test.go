package modelcatalog

import "testing"

func TestH3ContinuousCatalogMatchesExactFractionalRequests(t *testing.T) {
	config := DefaultModelCapabilityConfigForModel("newapi-channel-2", "minimax-h3-max")
	config.Video.Duration = VideoDurationConfig{Selection: "range", Min: 1, FractionalMin: .92, Max: 15, Step: 1, Default: 5, Continuous: true}
	normalized, err := NormalizeModelCapabilityConfigForModel("video", "newapi-channel-2", "minimax-h3-max", config)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		seconds string
		allowed bool
	}{
		{"0.92", true}, {"0.925", true}, {"10.92", true}, {"15", true},
		{"0.919", false}, {"15.001", false}, {"NaN", false}, {"+Inf", false},
	} {
		t.Run(tc.seconds, func(t *testing.T) {
			err := validateVideoTaskParameters(normalized.Video, TaskInput{Prompt: "test", Config: TaskConfig{VideoSeconds: tc.seconds}})
			if (err == nil) != tc.allowed {
				t.Fatalf("duration %s allowed=%t, error=%v", tc.seconds, tc.allowed, err)
			}
		})
	}
	normalized.Video.Duration.Continuous = false
	normalized.Video.Duration.FractionalMin = 0
	if err := validateVideoTaskParameters(normalized.Video, TaskInput{Prompt: "test", Config: TaskConfig{VideoSeconds: "5.5"}}); err == nil {
		t.Fatal("integer-only model accepted fractional duration")
	}
}

func TestMiniMaxH3BeefTVLocalVideoContractPreservesRef2VAAndAudio(t *testing.T) {
	item := LocalChannelModel{
		ChannelID:  "beeftv",
		BaseURL:    "https://beeftv.app/v1",
		Capability: "video",
		Protocol:   "newapi-channel-2",
		Model:      "minimax-h3-beeftv",
	}
	base := DefaultModelCapabilityConfigForModel(item.Protocol, item.Model)
	got := ApplyLocalVideoContract(item, base)
	if got == nil || got.Video == nil {
		t.Fatal("ApplyLocalVideoContract returned nil video config")
	}
	if got.Video.References.MaxImages != 9 || got.Video.References.MaxVideos != 3 || got.Video.References.MaxAudios != 3 {
		t.Fatalf("references = %+v, want MaxImages=9 MaxVideos=3 MaxAudios=3", got.Video.References)
	}
	if !got.Video.GenerateAudio.Supported || !got.Video.GenerateAudio.Default {
		t.Fatalf("generateAudio = %+v, want Supported=true Default=true", got.Video.GenerateAudio)
	}
	if len(got.Video.Resolutions) != 3 || got.Video.Resolutions[0] != "480p" || got.Video.Resolutions[1] != "768p" || got.Video.Resolutions[2] != "1080p" {
		t.Fatalf("resolutions = %v, want [480p 768p 1080p]", got.Video.Resolutions)
	}
	nestedCap := map[string]any{"video": map[string]any{"operations": got.Video.Operations}}
	if !videoSupportsOp(nestedCap, "inpaint") || !videoSupportsOp(nestedCap, "replace_element") {
		t.Fatalf("operations = %v, want inpaint and replace_element included", got.Video.Operations)
	}
	guidance := BuildDirectorGuidance(PublicChannelModel{
		ModelKey:         item.Model,
		Capability:       item.Capability,
		CapabilityConfig: nestedCap,
	})
	foundEditTag := false
	for _, tag := range guidance.BestFor {
		if tag == "视频局部精修(擦除/改色/带图替换/移动)" {
			foundEditTag = true
			break
		}
	}
	if !foundEditTag {
		t.Fatalf("BuildDirectorGuidance BestFor = %v, want 视频局部精修(擦除/改色/带图替换/移动)", guidance.BestFor)
	}
	if got.Video.Duration.Min != 5 || got.Video.Duration.Max != 15 || got.Video.Duration.Default != 5 {
		t.Fatalf("duration = %+v, want 5..15 default 5", got.Video.Duration)
	}
}
