package modelcatalog

import (
	"slices"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/assistant"
)

func BuildMediaReviewRequest(provider assistant.Provider, mimeType, base64Data, question string) (map[string]any, bool) {
	return BuildMultiMediaReviewRequest(provider, []MediaReviewItem{{MimeType: mimeType, Base64Data: base64Data}}, question)
}

func BuildMediaReviewURLRequest(provider assistant.Provider, mimeType, mediaURL, question string) (map[string]any, bool) {
	return BuildMultiMediaReviewRequest(provider, []MediaReviewItem{{MimeType: mimeType, URL: mediaURL}}, question)
}

func TestMediaReviewSelectionUsesCapabilityMetadataNotModelName(t *testing.T) {
	channel := AssistantChannel{
		ID: "beeftv", Pinned: true, Enabled: true, CredentialRef: "beeftv",
		BaseURL: "https://example.test", Models: []string{"custom-vl-pro", "text-only-chat"},
		ModelProfiles: []AssistantModelProfile{
			{
				Model:           "custom-vl-pro",
				Capability:      "text",
				Protocol:        "chat-completion",
				InputModalities: []string{"video", "audio", "image"},
			},
			{
				Model:      "text-only-chat",
				Capability: "text",
				Protocol:   "chat-completion",
			},
		},
	}
	snapshot := AssistantConfigSnapshot{MediaReviewModel: "beeftv::custom-vl-pro", Channels: []AssistantChannel{channel}}
	lookups := 0
	lookup := func(id, ref, url string) (string, string, bool) {
		lookups++
		if id != channel.ID || ref != channel.CredentialRef {
			t.Fatal("wrong selected credential")
		}
		return "synthetic-key", "https://selected.example.test/v1", true
	}
	provider, reason := ResolveMediaReviewProviderForModality(snapshot, "", lookup)
	if reason != "" || provider.Model != "custom-vl-pro" || provider.APIKey != "synthetic-key" || provider.BaseURL != "https://selected.example.test/v1" || lookups != 1 {
		t.Fatalf("capable media model did not resolve: reason=%q provider=%+v lookups=%d", reason, provider, lookups)
	}
	if !ProviderSupportsMediaModality(provider, "video") || !ProviderSupportsMediaModality(provider, "audio") || !ProviderSupportsMediaModality(provider, "image") {
		t.Fatalf("missing resolved modalities: %+v", provider.InputModalities)
	}
	if _, err := ResolveAssistantProvider(snapshot, lookup); err == nil {
		t.Fatal("media review selection must not supply the main assistant model")
	}
	for _, change := range []func(*AssistantConfigSnapshot){
		func(s *AssistantConfigSnapshot) { s.MediaReviewModel = "" },
		func(s *AssistantConfigSnapshot) { s.MediaReviewModel = "missing::custom-vl-pro" },
		func(s *AssistantConfigSnapshot) { s.Channels[0].Enabled = false },
		func(s *AssistantConfigSnapshot) { s.Channels[0].Models = []string{"other"} },
		func(s *AssistantConfigSnapshot) {
			s.Channels[0].ModelProfiles = []AssistantModelProfile{{Model: "custom-vl-pro", Capability: "text", Protocol: "responses", InputModalities: []string{"video"}}}
		},
		func(s *AssistantConfigSnapshot) { s.MediaReviewModel = "beeftv::text-only-chat" },
	} {
		s := snapshot
		s.Channels = []AssistantChannel{channel}
		change(&s)
		if got, reason := ResolveMediaReviewProviderForModality(s, "", lookup); reason == "" || got.APIKey != "" {
			t.Fatalf("invalid choice accepted or credential exposed: reason=%q got=%+v", reason, got)
		}
	}
	if lookups != 1 {
		t.Fatalf("invalid choices must not look up credentials: lookups=%d", lookups)
	}

	// Alias resolution with image-only inputModalities.
	snapshot.MediaReviewModel = "beeftv::vision-alias"
	snapshot.Channels[0].ModelAliases = map[string]string{"vision-alias": "catalog-vision-2"}
	snapshot.Channels[0].Models = []string{"catalog-vision-2"}
	snapshot.Channels[0].ModelProfiles = []AssistantModelProfile{{
		Model:           "catalog-vision-2",
		Capability:      "text",
		Protocol:        "chat-completion",
		InputModalities: []string{"image"},
	}}
	provider, reason = ResolveMediaReviewProviderForModality(snapshot, "image", lookup)
	if reason != "" || provider.Model != "catalog-vision-2" || !slices.Equal(provider.InputModalities, []string{"image"}) {
		t.Fatalf("image-capable alias did not resolve: reason=%q provider=%+v", reason, provider)
	}
	if _, reason := ResolveMediaReviewProviderForModality(snapshot, "video", lookup); reason == "" {
		t.Fatal("image-only model must not satisfy video modality")
	}

	// Text CapabilityConfig.References unlocks image/video/audio modalities.
	snapshot.MediaReviewModel = "beeftv::cap-ref-vl"
	snapshot.Channels[0].Models = []string{"cap-ref-vl"}
	snapshot.Channels[0].ModelProfiles = []AssistantModelProfile{{
		Model:      "cap-ref-vl",
		Capability: "text",
		Protocol:   "chat-completion",
		CapabilityConfig: &ModelCapabilityConfig{
			Version: 1,
			Text: &TextCapabilityConfig{
				References: TextReferenceConfig{MaxImages: 4, MaxVideos: 1, MaxAudios: 1},
			},
		},
	}}
	provider, reason = ResolveMediaReviewProviderForModality(snapshot, "audio", lookup)
	if reason != "" || provider.Model != "cap-ref-vl" {
		t.Fatalf("capabilityConfig text references did not unlock audio review: %q", reason)
	}
	body, ok := BuildMediaReviewRequest(provider, "image/png", "AAAA", "检查构图")
	if !ok {
		t.Fatal("expected image/png review payload")
	}
	if _, hasThinking := body["thinking_enabled"]; hasThinking {
		t.Fatal("must never send proprietary thinking_enabled field")
	}
	if _, hasReasoning := body["reasoning_effort"]; hasReasoning {
		t.Fatal("must never send proprietary reasoning_effort field")
	}

	// Legacy pre-refresh official review model without explicit inputModalities still resolves cleanly.
	legacySnapshot := AssistantConfigSnapshot{
		MediaReviewModel: "beeftv::wand-vega-vl-1.0-flash",
		Channels: []AssistantChannel{{
			ID: "beeftv", Pinned: true, Enabled: true, CredentialRef: "beeftv",
			BaseURL: "https://example.test", Models: []string{"wand-vega-vl-1.0-flash"},
			ModelProfiles: []AssistantModelProfile{{
				Model: "wand-vega-vl-1.0-flash", Capability: "text", Protocol: "chat-completion",
			}},
		}},
	}
	legacyProvider, legacyReason := ResolveMediaReviewProviderForModality(legacySnapshot, "video", lookup)
	if legacyReason != "" || legacyProvider.Model != "wand-vega-vl-1.0-flash" || !ProviderSupportsMediaModality(legacyProvider, "audio") {
		t.Fatalf("legacy official review model must stay compatible before catalog refresh: reason=%q provider=%+v", legacyReason, legacyProvider)
	}
}

func TestParseChannelModelCatalogPropagatesInputModalities(t *testing.T) {
	raw := []byte(`{"data":[
		{"id":"vl-omni","model_type":"text","supported_endpoint_types":["openai"],"input_modalities":["text","image","video","audio","image"]},
		{"id":"vision-camel","model_type":"text","supported_endpoint_types":["openai"],"inputModalities":["vision"]}
	]}`)
	items, err := ParseChannelModelCatalog(raw, "openai")
	if err != nil {
		t.Fatalf("ParseChannelModelCatalog: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("got %d items, want 2", len(items))
	}
	if items[0].ID != "vision-camel" || !slices.Equal(items[0].InputModalities, []string{"image"}) {
		t.Fatalf("unexpected camelCase modalities: %+v", items[0])
	}
	if items[1].ID != "vl-omni" || !slices.Equal(items[1].InputModalities, []string{"text", "image", "video", "audio"}) {
		t.Fatalf("unexpected snake_case modalities: %+v", items[1])
	}
}

func TestBuildMediaReviewURLRequest(t *testing.T) {
	provider := assistant.Provider{Model: "qwen3.8-omni-flash"}

	cases := []struct {
		name     string
		mime     string
		mediaURL string
		wantPart func(t *testing.T, part map[string]any)
	}{
		{
			name:     "video",
			mime:     " VIDEO/MP4 ",
			mediaURL: "https://cos.example.test/staged/clip.mp4?sig=1",
			wantPart: func(t *testing.T, part map[string]any) {
				if part["type"] != "video_url" || part["video_url"].(map[string]string)["url"] != "https://cos.example.test/staged/clip.mp4?sig=1" {
					t.Fatalf("unexpected video part: %#v", part)
				}
			},
		},
		{
			name:     "audio",
			mime:     "audio/wav",
			mediaURL: "https://cos.example.test/staged/clip.wav?sig=1",
			wantPart: func(t *testing.T, part map[string]any) {
				audio := part["input_audio"].(map[string]string)
				if part["type"] != "input_audio" || audio["data"] != "https://cos.example.test/staged/clip.wav?sig=1" || audio["format"] != "wav" {
					t.Fatalf("unexpected audio part: %#v", part)
				}
			},
		},
		{
			name:     "image",
			mime:     "image/png",
			mediaURL: "https://cos.example.test/staged/frame.png?sig=1",
			wantPart: func(t *testing.T, part map[string]any) {
				if part["type"] != "image_url" || part["image_url"].(map[string]string)["url"] != "https://cos.example.test/staged/frame.png?sig=1" {
					t.Fatalf("unexpected image part: %#v", part)
				}
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			body, ok := BuildMediaReviewURLRequest(provider, tc.mime, "  "+tc.mediaURL+"  ", "检查素材")
			if !ok {
				t.Fatalf("expected valid URL review payload for %s", tc.name)
			}
			if body["model"] != "qwen3.8-omni-flash" || body["stream"] != false {
				t.Fatalf("unexpected envelope: %#v", body)
			}
			if _, hasThinking := body["thinking_enabled"]; hasThinking {
				t.Fatal("must never send proprietary thinking_enabled field")
			}
			if _, hasReasoning := body["reasoning_effort"]; hasReasoning {
				t.Fatal("must never send proprietary reasoning_effort field")
			}
			messages := body["messages"].([]any)
			parts := messages[1].(map[string]any)["content"].([]any)
			tc.wantPart(t, parts[0].(map[string]any))
		})
	}

	for _, bad := range []struct {
		mime string
		url  string
	}{
		{mime: "video/mp4", url: ""},
		{mime: "video/mp4", url: "data:video/mp4;base64,AAAA"},
		{mime: "video/mp4", url: "file:///tmp/a.mp4"},
		{mime: "video/mp4", url: "https://user:pass@cos.example.test/a.mp4"},
		{mime: "video/mp4", url: "https:///missing-host.mp4"},
		{mime: "video/mp4", url: "https://:8080/empty-hostname.mp4"},
		{mime: "video/mp4", url: "https://cos.example.test/a.mp4#frag"},
		{mime: "application/pdf", url: "https://cos.example.test/a.pdf"},
	} {
		if body, ok := BuildMediaReviewURLRequest(provider, bad.mime, bad.url, "检查"); ok || body != nil {
			t.Fatalf("expected reject for mime=%q url=%q, got %#v", bad.mime, bad.url, body)
		}
	}
}

func TestBuildMediaReviewRequestQwenOmniThinkingBudgetAndAudioOnlyGuard(t *testing.T) {
	positiveModels := []string{
		"qwen3.8-omni-flash",
		" Qwen3.8-Omni-Flash ",
		"qwen/qwen3.8-omni-flash",
		"alibaba/qwen3.8-omni-flash-2026-03-01",
		"qwen3.5-omni-plus",
	}
	for _, modelID := range positiveModels {
		if !IsQwenHybridThinkingOmniModel(modelID) {
			t.Fatalf("expected IsQwenHybridThinkingOmniModel(%q)=true", modelID)
		}
		for _, mime := range []string{"video/mp4", "audio/wav", "image/png"} {
			inlinePayload, ok := BuildMediaReviewRequest(assistant.Provider{Model: modelID}, mime, "AAAA", "检查素材")
			if !ok {
				t.Fatalf("expected inline payload for %s (%s)", modelID, mime)
			}
			urlPayload, ok := BuildMediaReviewURLRequest(assistant.Provider{Model: modelID}, mime, "https://cos.example.test/clip", "检查素材")
			if !ok {
				t.Fatalf("expected URL payload for %s (%s)", modelID, mime)
			}
			for _, payload := range []map[string]any{inlinePayload, urlPayload} {
				if enableThinking, _ := payload["enable_thinking"].(bool); !enableThinking {
					t.Fatalf("model %s (%s): expected enable_thinking=true, got %#v", modelID, mime, payload["enable_thinking"])
				}
				if budget, _ := payload["thinking_budget"].(int); budget != 1024 {
					t.Fatalf("model %s (%s): expected thinking_budget=1024, got %#v", modelID, mime, payload["thinking_budget"])
				}
			}
		}
	}

	negativeModels := []string{
		"wand-vega-vl-1.0-flash",
		"minimax-m4",
		"gemini-3.8-flash",
		"qwen3-vl-plus",
		"omni-router/qwen3-vl-plus",
		"qwen-proxy/gemini-omni",
		"qwen-omni-turbo",
		"qwen-omni-turbo-latest",
		"qwen2.5-omni-7b",
		"qwen/qwen2.5-omni-7b",
		"qwen3-omni-30b-a3b-instruct",
		"qwen3-omni-30b-a3b-thinking",
		"qwen3-omni-captioner",
	}
	for _, modelID := range negativeModels {
		if IsQwenHybridThinkingOmniModel(modelID) {
			t.Fatalf("expected IsQwenHybridThinkingOmniModel(%q)=false", modelID)
		}
		inlinePayload, ok := BuildMediaReviewRequest(assistant.Provider{Model: modelID}, "video/mp4", "AAAA", "检查画面")
		if !ok {
			t.Fatalf("expected inline payload for %s", modelID)
		}
		urlPayload, ok := BuildMediaReviewURLRequest(assistant.Provider{Model: modelID}, "video/mp4", "https://cos.example.test/clip.mp4", "检查画面")
		if !ok {
			t.Fatalf("expected URL payload for %s", modelID)
		}
		for _, payload := range []map[string]any{inlinePayload, urlPayload} {
			if _, hasEnable := payload["enable_thinking"]; hasEnable {
				t.Fatalf("model %s must not receive enable_thinking", modelID)
			}
			if _, hasBudget := payload["thinking_budget"]; hasBudget {
				t.Fatalf("model %s must not receive thinking_budget", modelID)
			}
		}
	}

	// Pure-audio anti-hallucination guard applies to all audio review models without polluting video/image prompts.
	for _, modelID := range []string{"qwen3.8-omni-flash", "wand-vega-vl-1.0-flash"} {
		audioPayload, ok := BuildMediaReviewRequest(assistant.Provider{Model: modelID}, "audio/wav", "AAAA", "听写台词")
		if !ok {
			t.Fatalf("expected audio payload for %s", modelID)
		}
		sysPrompt, _ := audioPayload["messages"].([]any)[0].(map[string]any)["content"].(string)
		if !strings.Contains(sysPrompt, "没有任何视频或静态画面") || !strings.Contains(sysPrompt, "严禁编造或提及画面") {
			t.Fatalf("audio system prompt for %s missing anti-hallucination guard: %q", modelID, sysPrompt)
		}
	}
	for _, mime := range []string{"video/mp4", "image/png"} {
		payload, ok := BuildMediaReviewRequest(assistant.Provider{Model: "qwen3.8-omni-flash"}, mime, "AAAA", "检查画面")
		if !ok {
			t.Fatalf("expected payload for %s", mime)
		}
		sysPrompt, _ := payload["messages"].([]any)[0].(map[string]any)["content"].(string)
		if strings.Contains(sysPrompt, "没有任何视频或静态画面") {
			t.Fatalf("non-audio prompt (%s) must not carry pure-audio guard: %q", mime, sysPrompt)
		}
	}
}

func TestBuildMultiMediaReviewRequestComparisonAndAudioGuard(t *testing.T) {
	provider := assistant.Provider{Model: "qwen3.8-omni-flash"}

	// 1. Video + reference image URL comparison.
	payload, ok := BuildMultiMediaReviewRequest(provider, []MediaReviewItem{
		{Label: "镜头2", MimeType: "video/mp4", URL: "https://cos.example.test/shot2.mp4"},
		{Label: "主角定妆图", MimeType: "image/png", URL: "https://cos.example.test/hero.png"},
	}, "核对镜头2主角长相与服装是否和定妆图一致")
	if !ok {
		t.Fatal("expected multi-media comparison payload")
	}
	if payload["enable_thinking"] != true || payload["thinking_budget"] != qwenOmniReviewThinkingBudget {
		t.Fatalf("expected qwen omni thinking budget, got %#v", payload)
	}
	msgs := payload["messages"].([]any)
	sysPrompt := msgs[0].(map[string]any)["content"].(string)
	if !strings.Contains(sysPrompt, "多素材对照审片") {
		t.Fatalf("expected multi-media comparison system prompt, got %q", sysPrompt)
	}
	parts := msgs[1].(map[string]any)["content"].([]any)
	// [label1, video1, label2, image2, question]
	if len(parts) != 5 {
		t.Fatalf("expected 5 content parts, got %d: %#v", len(parts), parts)
	}
	if parts[0].(map[string]any)["text"] != "[附件1 · 镜头2]" {
		t.Fatalf("unexpected label 1: %#v", parts[0])
	}
	if parts[1].(map[string]any)["video_url"].(map[string]string)["url"] != "https://cos.example.test/shot2.mp4" {
		t.Fatalf("unexpected video part: %#v", parts[1])
	}
	if parts[2].(map[string]any)["text"] != "[附件2 · 主角定妆图]" {
		t.Fatalf("unexpected label 2: %#v", parts[2])
	}
	if parts[3].(map[string]any)["image_url"].(map[string]string)["url"] != "https://cos.example.test/hero.png" {
		t.Fatalf("unexpected image part: %#v", parts[3])
	}
	if parts[4].(map[string]any)["text"] != "核对镜头2主角长相与服装是否和定妆图一致" {
		t.Fatalf("unexpected question part: %#v", parts[4])
	}

	// 2. Audio-only comparison preserves strict anti-visual-hallucination guard.
	audioPayload, ok := BuildMultiMediaReviewRequest(provider, []MediaReviewItem{
		{MimeType: "audio/wav", Base64Data: "AAA="},
		{MimeType: "audio/wav", Base64Data: "BBB="},
	}, "对比两段配语音色是否一致")
	if !ok {
		t.Fatal("expected audio comparison payload")
	}
	audioSys := audioPayload["messages"].([]any)[0].(map[string]any)["content"].(string)
	if !strings.Contains(audioSys, "严禁编造或提及画面") {
		t.Fatalf("expected pure-audio comparison guard, got %q", audioSys)
	}
	audioParts := audioPayload["messages"].([]any)[1].(map[string]any)["content"].([]any)
	if audioParts[0].(map[string]any)["text"] != "[附件1 · 待审主体]" || audioParts[2].(map[string]any)["text"] != "[附件2 · 对照参考1]" {
		t.Fatalf("expected default labels for unlabeled comparison items, got %#v / %#v", audioParts[0], audioParts[2])
	}

	// 3. Single item with label keeps the single-item system prompt (not multi-material comparison prompt).
	labeledSingle, ok := BuildMultiMediaReviewRequest(provider, []MediaReviewItem{
		{Label: "镜头1", MimeType: "video/mp4", URL: "https://cos.example.test/shot1.mp4"},
	}, "检查动作")
	if !ok {
		t.Fatal("expected single labeled payload")
	}
	singleSys := labeledSingle["messages"].([]any)[0].(map[string]any)["content"].(string)
	if !strings.Contains(singleSys, "独立影音检查工具") || strings.Contains(singleSys, "多素材对照审片") {
		t.Fatalf("single labeled item must keep single-item system prompt, got %q", singleSys)
	}

	// 4. Invalid URL or empty list fails closed.
	if _, ok := BuildMultiMediaReviewRequest(provider, nil, "q"); ok {
		t.Fatal("empty item list must fail")
	}
	if _, ok := BuildMultiMediaReviewRequest(provider, []MediaReviewItem{
		{MimeType: "video/mp4", URL: "https://cos.example.test/a.mp4"},
		{MimeType: "image/png", URL: "ftp://bad.example.test/b.png"},
	}, "q"); ok {
		t.Fatal("invalid compare URL must fail")
	}
}

func TestMediaReviewUsesResponsesAPIAndBuildsArkPayload(t *testing.T) {
	if !MediaReviewUsesResponsesAPI("coze-2-2-turbo-261215") {
		t.Fatal("expected coze-2-2-turbo-261215 to use Responses API")
	}
	if !MediaReviewUsesResponsesAPI("volcengine/coze-2-2-turbo-261215") {
		t.Fatal("expected vendor-prefixed coze-2-2-turbo-261215 to use Responses API")
	}
	if !MediaReviewUsesResponsesAPI("coze-2-2-turbo") {
		t.Fatal("expected coze-2-2-turbo to use Responses API")
	}
	if MediaReviewUsesResponsesAPI("qwen3.8-omni-flash") {
		t.Fatal("expected qwen3.8-omni-flash to stay on chat/completions")
	}
	if !IsSupportedMediaReviewProtocol("openai-response", "coze-2-2-turbo-261215") ||
		!IsSupportedMediaReviewProtocol("responses", "volcengine/coze-2-2-turbo-261215") ||
		IsSupportedMediaReviewProtocol("openai-response", "gpt-5") {
		t.Fatal("unexpected IsSupportedMediaReviewProtocol result")
	}
	if got := ResolveModelReviewModalities("openai-response", "coze-2-2-turbo-261215", nil, nil, nil); len(got) != 3 {
		t.Fatalf("expected openai-response coze-2-2-turbo-261215 to resolve 3 review modalities, got %v", got)
	}
	modalities := OfficialDefaultReviewInputModalities("coze-2-2-turbo-261215")
	if len(modalities) != 3 {
		t.Fatalf("expected 3 default modalities for coze-2-2-turbo-261215, got %v", modalities)
	}

	provider := assistant.Provider{Model: "coze-2-2-turbo-261215"}
	payload, ok := BuildMultiMediaReviewResponsesRequest(provider, []MediaReviewItem{
		{Label: "镜头1", MimeType: "video/mp4", URL: "https://media.example.com/clip.mp4"},
		{Label: "参考音轨", MimeType: "audio/wav", Base64Data: "UklGRg=="},
		{Label: "定妆图", MimeType: "image/png", URL: "https://media.example.com/char.png"},
	}, "核对音画同步和人物一致性")
	if !ok {
		t.Fatal("expected BuildMultiMediaReviewResponsesRequest to succeed")
	}
	if payload["model"] != "coze-2-2-turbo-261215" {
		t.Fatalf("unexpected model: %v", payload["model"])
	}
	if instructions, _ := payload["instructions"].(string); strings.TrimSpace(instructions) == "" {
		t.Fatal("expected non-empty instructions")
	}
	reasoning, _ := payload["reasoning"].(map[string]any)
	if reasoning["effort"] != "minimal" {
		t.Fatalf("expected reasoning.effort=minimal, got %#v", payload["reasoning"])
	}
	if payload["max_output_tokens"] != 16384 {
		t.Fatalf("expected max_output_tokens=16384, got %#v", payload["max_output_tokens"])
	}
	inputList, _ := payload["input"].([]any)
	if len(inputList) != 1 {
		t.Fatalf("expected 1 input message, got %d", len(inputList))
	}
	msg := inputList[0].(map[string]any)
	parts := msg["content"].([]any)
	if len(parts) != 7 {
		t.Fatalf("expected 7 parts (3 labels + 3 media + question), got %d", len(parts))
	}
	vidPart := parts[1].(map[string]any)
	if vidPart["type"] != "input_video" || vidPart["video_url"] != "https://media.example.com/clip.mp4" || vidPart["fps"] != 2 {
		t.Fatalf("unexpected video part: %#v", vidPart)
	}
	audPart := parts[3].(map[string]any)
	if audPart["type"] != "input_audio" || audPart["audio_url"] != "data:audio/wav;base64,UklGRg==" {
		t.Fatalf("unexpected audio part: %#v", audPart)
	}
	imgPart := parts[5].(map[string]any)
	if imgPart["type"] != "input_image" || imgPart["image_url"] != "https://media.example.com/char.png" {
		t.Fatalf("unexpected image part: %#v", imgPart)
	}
}

func TestSupportsMediaReviewFalseExcludesReviewButKeepsAssistantModalities(t *testing.T) {
	raw := []byte(`{"data":[{"id":"kimi-k3.2-flash","model_type":"text","supported_endpoint_types":["openai"],"input_modalities":["text","image","video"],"supports_media_review":false},{"id":"qwen3.8-omni-flash","model_type":"text","supported_endpoint_types":["openai"],"input_modalities":["text","image","audio","video"]}]}`)
	parsed, err := ParseChannelModelCatalog(raw, "openai")
	if err != nil {
		t.Fatalf("ParseChannelModelCatalog: %v", err)
	}
	byID := map[string]ChannelModelCatalogItem{}
	for _, item := range parsed {
		byID[item.ID] = item
	}
	kimi := byID["kimi-k3.2-flash"]
	if kimi.SupportsMediaReview == nil || *kimi.SupportsMediaReview {
		t.Fatalf("expected kimi-k3.2-flash SupportsMediaReview=false, got %v", kimi.SupportsMediaReview)
	}
	if len(kimi.InputModalities) != 3 {
		t.Fatalf("expected kimi-k3.2-flash InputModalities preserved, got %v", kimi.InputModalities)
	}
	if byID["qwen3.8-omni-flash"].SupportsMediaReview != nil {
		t.Fatalf("expected qwen3.8-omni-flash SupportsMediaReview=nil, got %v", byID["qwen3.8-omni-flash"].SupportsMediaReview)
	}

	disabled := false
	snapshot := AssistantConfigSnapshot{
		AssistantModel:   "beeftv::kimi-k3.2-flash",
		MediaReviewModel: "beeftv::kimi-k3.2-flash",
		Channels: []AssistantChannel{
			{
				ID:        "beeftv",
				Name:      "BeefTV",
				BaseURL:   "https://beeftv.cn/v1",
				APIKey:    "sk-test",
				Enabled:   true,
				APIFormat: "openai",
				Models:    []string{"kimi-k3.2-flash"},
				ModelProfiles: []AssistantModelProfile{
					{
						Model:               "kimi-k3.2-flash",
						Capability:          "text",
						Protocol:            "chat-completion",
						InputModalities:     []string{"text", "image", "video"},
						SupportsMediaReview: &disabled,
					},
				},
			},
		},
	}

	if _, reason := ResolveMediaReviewProviderForModality(snapshot, "video", nil); reason != AssistantReasonProtocolUnsupported {
		t.Fatalf("expected media_review to reject supportsMediaReview=false with %q, got %q", AssistantReasonProtocolUnsupported, reason)
	}
	assistantProvider, reason := ResolveAssistantChannelModel(snapshot, "beeftv::kimi-k3.2-flash", nil)
	if reason != "" {
		t.Fatalf("expected assistant model to remain eligible, got reason=%q", reason)
	}
	if len(assistantProvider.InputModalities) != 3 {
		t.Fatalf("expected assistant InputModalities preserved, got %v", assistantProvider.InputModalities)
	}

	localSnapshot := []byte(`{"channels":[{"id":"beeftv","name":"BeefTV","enabled":true,"models":["kimi-k3.2-flash","qwen3.8-omni-flash"],"modelProfiles":[{"model":"kimi-k3.2-flash","capability":"text","protocol":"chat-completion","inputModalities":["text","image","video"],"supportsMediaReview":false},{"model":"qwen3.8-omni-flash","capability":"text","protocol":"chat-completion","inputModalities":["text","image","audio","video"]}]}]}`)
	localModels := ParseLocalChannelModels(localSnapshot)
	if len(localModels) != 2 || localModels[0].SupportsMediaReview == nil || *localModels[0].SupportsMediaReview {
		t.Fatalf("expected ParseLocalChannelModels to preserve supportsMediaReview=false, got %#v", localModels)
	}
	publicCatalog, err := PublicCatalogFromLocalSnapshot(localSnapshot)
	if err != nil {
		t.Fatalf("PublicCatalogFromLocalSnapshot: %v", err)
	}
	if len(publicCatalog.Channels) != 1 || len(publicCatalog.Channels[0].Models) != 2 {
		t.Fatalf("unexpected public catalog: %#v", publicCatalog)
	}
	for _, m := range publicCatalog.Channels[0].Models {
		if m.ModelKey == "kimi-k3.2-flash" && len(m.ReviewModalities) != 0 {
			t.Fatalf("expected kimi-k3.2-flash ReviewModalities empty, got %v", m.ReviewModalities)
		}
		if m.ModelKey == "qwen3.8-omni-flash" && len(m.ReviewModalities) != 3 {
			t.Fatalf("expected qwen3.8-omni-flash ReviewModalities=3, got %v", m.ReviewModalities)
		}
	}
}
