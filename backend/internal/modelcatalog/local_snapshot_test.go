package modelcatalog

import (
	"encoding/json"
	"slices"
	"testing"
)

func TestParseLocalChannelModels(t *testing.T) {
	body := []byte(`{"channels":[{"id":"ch1","baseUrl":"https://example.com/v1","enabled":true,"models":["img","skip"],"modelProfiles":[{"model":"img","displayName":"Image","capability":"image","protocol":"openai-image"}]}]}`)
	items := ParseLocalChannelModels(body)
	if len(items) != 2 || items[0].Model != "img" || items[0].DisplayName != "Image" {
		t.Fatalf("parsed = %#v", items)
	}
}

func TestDedicatedCanvasMediaToolsProjectedAndResolved(t *testing.T) {
	body := []byte(`{
		"channels": [{
			"id": "beeftv",
			"name": "BeefTV",
			"baseUrl": "https://beeftv.cn/v1",
			"enabled": true,
			"models": [
				"seed-audio-1.5",
				"seed-audio-1.5-video-dubbing",
				"seed-audio-1.5-stem-separation",
				"seed-audio-1.5-video-translation",
				"video-subtitle-erase",
				"flashvsr-plus"
			],
			"modelProfiles": [
				{"model": "seed-audio-1.5", "displayName": "Seed Audio 1.5", "capability": "audio", "protocol": "openai-audio", "mediaCapabilitiesVersion": "v1", "mediaCapabilities": {"audio": {"operations": ["synthesize"]}}},
				{"model": "seed-audio-1.5-video-dubbing", "displayName": "Seed Audio 1.5 视频配音", "capability": "", "mediaCapabilitiesVersion": "v1", "mediaCapabilities": {"audio": {"operations": ["video_dubbing"], "reference_kinds": ["video", "audio"]}}},
				{"model": "seed-audio-1.5-stem-separation", "displayName": "Seed Audio 1.5 分轨", "capability": "", "mediaCapabilitiesVersion": "v1", "mediaCapabilities": {"audio": {"operations": ["stem_separation"], "reference_kinds": ["audio"]}}},
				{"model": "seed-audio-1.5-video-translation", "displayName": "Seed Audio 1.5 视频翻译", "capability": "", "mediaCapabilitiesVersion": "v1", "mediaCapabilities": {"video": {"operations": ["video_translation"], "controls": {"dialogue_enhancement": {"enum": ["off", "low", "medium", "high"]}}}}},
				{"model": "video-subtitle-erase", "displayName": "智能擦除", "capability": "", "mediaCapabilitiesVersion": "v1", "mediaCapabilities": {"video": {"operations": ["subtitle_erase", "watermark_erase"]}}},
				{"model": "flashvsr-plus", "displayName": "超分", "capability": "", "mediaCapabilitiesVersion": "v1", "mediaCapabilities": {"video": {"operations": ["upscale"]}}}
			]
		}]
	}`)

	catalog, err := PublicCatalogFromLocalSnapshot(body)
	if err != nil {
		t.Fatalf("PublicCatalogFromLocalSnapshot: %v", err)
	}
	if len(catalog.Channels) != 1 {
		t.Fatalf("expected 1 channel, got %d", len(catalog.Channels))
	}
	byKey := map[string]PublicChannelModel{}
	for _, m := range catalog.Channels[0].Models {
		byKey[m.ModelKey] = m
	}
	if byKey["seed-audio-1.5-video-dubbing"].Capability != "audio" {
		t.Fatalf("expected video-dubbing capability=audio, got %+v", byKey["seed-audio-1.5-video-dubbing"])
	}
	if byKey["seed-audio-1.5-stem-separation"].Capability != "audio" {
		t.Fatalf("expected stem-separation capability=audio, got %+v", byKey["seed-audio-1.5-stem-separation"])
	}
	vt, ok := byKey["seed-audio-1.5-video-translation"]
	if !ok || vt.Capability != "video" || vt.CapabilityConfig == nil {
		t.Fatalf("expected video-translation capability=video with CapabilityConfig, got %+v", vt)
	}
	if _, leaked := byKey["video-subtitle-erase"]; leaked {
		t.Fatal("video-subtitle-erase must stay hidden from generic video catalog")
	}
	if _, leaked := byKey["flashvsr-plus"]; leaked {
		t.Fatal("flashvsr-plus must stay hidden from generic video catalog")
	}

	var snap AssistantConfigSnapshot
	if err := json.Unmarshal(body, &snap); err != nil {
		t.Fatalf("unmarshal snapshot: %v", err)
	}
	if got := ResolveAssistantGenerationModel(snap, "video", "beeftv::seed-audio-1.5-video-translation"); got.ModelKey != "beeftv::seed-audio-1.5-video-translation" || got.KindMismatch {
		t.Fatalf("expected video-translation to resolve on video node, got %+v", got)
	}
	if got := ResolveAssistantGenerationModel(snap, "audio", "beeftv::seed-audio-1.5-video-translation"); !got.KindMismatch {
		t.Fatalf("expected video-translation on audio node to report KindMismatch, got %+v", got)
	}
	if got := ResolveAssistantGenerationModel(snap, "audio", "beeftv::seed-audio-1.5-video-dubbing"); got.ModelKey != "beeftv::seed-audio-1.5-video-dubbing" || got.KindMismatch {
		t.Fatalf("expected video-dubbing to resolve on audio node, got %+v", got)
	}
	if got := ResolveAssistantGenerationModel(snap, "audio", "beeftv::seed-audio-1.5-stem-separation"); got.ModelKey != "beeftv::seed-audio-1.5-stem-separation" || got.KindMismatch {
		t.Fatalf("expected stem-separation to resolve on audio node, got %+v", got)
	}
}

func TestPublicCatalogExposesReviewModalitiesAndSurvivesCompaction(t *testing.T) {
	body := []byte(`{
		"channels": [{
			"id": "beeftv",
			"name": "BeefTV",
			"baseUrl": "https://beeftv.cn/v1",
			"enabled": true,
			"models": [
				"qwen3.8-omni-flash",
				"custom-vl",
				"refs-only-vl",
				"deepseek-v4.1-flash",
				"responses-vl",
				"image-chat-edit"
			],
			"modelProfiles": [
				{"model": "qwen3.8-omni-flash", "displayName": "Qwen Omni", "capability": "text", "protocol": "chat-completion"},
				{"model": "custom-vl", "displayName": "Custom VL", "capability": "text", "protocol": "chat-completion", "inputModalities": ["text", "image", "video"]},
				{"model": "refs-only-vl", "displayName": "Refs Only VL", "capability": "text", "protocol": "chat-completion", "capabilityConfig": {"version": 1, "text": {"references": {"promptMaxChars": 32000, "maxImages": 2, "maxVideos": 1}}}},
				{"model": "deepseek-v4.1-flash", "displayName": "DeepSeek", "capability": "text", "protocol": "chat-completion"},
				{"model": "responses-vl", "displayName": "Responses VL", "capability": "text", "protocol": "responses", "inputModalities": ["text", "image", "video"]},
				{"model": "image-chat-edit", "displayName": "Image Chat Edit", "capability": "image", "protocol": "chat-completion", "inputModalities": ["text", "image"]}
			]
		}]
	}`)

	catalog, err := PublicCatalogFromLocalSnapshot(body)
	if err != nil {
		t.Fatalf("PublicCatalogFromLocalSnapshot: %v", err)
	}
	byKey := map[string]PublicChannelModel{}
	for _, m := range catalog.Channels[0].Models {
		byKey[m.ModelKey] = m
	}

	if got := byKey["qwen3.8-omni-flash"].ReviewModalities; !slices.Equal(got, []string{"image", "video", "audio"}) {
		t.Fatalf("qwen3.8-omni-flash reviewModalities = %v, want [image video audio]", got)
	}
	if got := byKey["custom-vl"].ReviewModalities; !slices.Equal(got, []string{"image", "video"}) {
		t.Fatalf("custom-vl reviewModalities = %v, want [image video]", got)
	}
	if got, ok := byKey["refs-only-vl"]; !ok || !slices.Equal(got.ReviewModalities, []string{"image", "video"}) {
		t.Fatalf("refs-only-vl present=%v reviewModalities = %v, want [image video]", ok, got.ReviewModalities)
	}
	if got := byKey["deepseek-v4.1-flash"].ReviewModalities; len(got) != 0 {
		t.Fatalf("deepseek-v4.1-flash reviewModalities = %v, want empty", got)
	}
	if got := byKey["responses-vl"].ReviewModalities; len(got) != 0 {
		t.Fatalf("responses-vl reviewModalities = %v, want empty", got)
	}
	if got := byKey["image-chat-edit"].ReviewModalities; len(got) != 0 {
		t.Fatalf("image-chat-edit reviewModalities = %v, want empty (non-text capability)", got)
	}

	// Force level-2 compaction (strips CapabilityConfig) and confirm ReviewModalities stays intact.
	compacted := CompactCatalogForList(catalog, 1)
	compactedByKey := map[string]PublicChannelModel{}
	for _, m := range compacted.Channels[0].Models {
		compactedByKey[m.ModelKey] = m
	}
	if got := compactedByKey["qwen3.8-omni-flash"].ReviewModalities; !slices.Equal(got, []string{"image", "video", "audio"}) {
		t.Fatalf("compacted qwen3.8-omni-flash reviewModalities = %v, want [image video audio]", got)
	}
	if got := compactedByKey["refs-only-vl"].ReviewModalities; !slices.Equal(got, []string{"image", "video"}) {
		t.Fatalf("compacted refs-only-vl reviewModalities = %v, want [image video]", got)
	}
	if compactedByKey["refs-only-vl"].CapabilityConfig != nil {
		t.Fatalf("expected level-2 compaction to strip CapabilityConfig, got %+v", compactedByKey["refs-only-vl"].CapabilityConfig)
	}
}
