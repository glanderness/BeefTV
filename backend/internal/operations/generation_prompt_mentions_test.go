package operations

import (
	"testing"

	"infinite-canvas/backend/internal/model"
)

func TestRewriteProductionPromptMentions(t *testing.T) {
	t.Run("rewrites canonical and missing-colon audio mentions to slots", func(t *testing.T) {
		input := map[string]any{
			"prompt": "参考 @[node-dnt25xhssfx4-99039231a2] 的音色，再结合 @[node:audio-2]suffix，以及 @[node:missing]。",
			"referenceAudios": []any{
				map[string]any{"id": "node-dnt25xhssfx4-99039231a2"},
				map[string]any{"id": "audio-2"},
			},
		}
		target := GenerationTarget{Kind: "audio", ReferenceNodeIDs: []string{"node-dnt25xhssfx4-99039231a2", "audio-2"}}
		rewriteProductionPromptMentions(input, target, nil)
		want := "参考 @音频1 的音色，再结合 @音频2 suffix，以及 @[node:missing]。"
		if got := input["prompt"]; got != want {
			t.Fatalf("prompt = %q, want %q", got, want)
		}
	})

	t.Run("rewrites image mentions with ASCII boundary spacing and leaves prose punctuation tight", func(t *testing.T) {
		input := map[string]any{
			"prompt": "把 @[node:img-1]suffix 放到 @[node:img-1]，旁边是 @[external:ext-1]。",
			"referenceImages": []any{
				map[string]any{"id": "img-1"},
				map[string]any{"id": "external:ext-1", "providerAsset": map[string]any{"uri": "asset://ext-1"}},
			},
		}
		target := GenerationTarget{Kind: "image", ReferenceNodeIDs: []string{"img-1"}}
		rewriteProductionPromptMentions(input, target, nil)
		want := "把 @图片1 suffix 放到 @图片1，旁边是 @图片2。"
		if got := input["prompt"]; got != want {
			t.Fatalf("prompt = %q, want %q", got, want)
		}
	})

	t.Run("keeps omni-reference video entity card mentions aligned with emitted role header", func(t *testing.T) {
		entityNode := map[string]any{
			"id":    "char-1",
			"type":  "text",
			"title": "林晚",
			"metadata": map[string]any{
				"workflowKind":     "character",
				"characterAssetId": "asset-char-1",
				"entityCategory":   "character",
			},
		}
		input := map[string]any{
			"prompt": "【角色与参考素材】\n@角色1 与「林晚」指同一角色。\n\n@[node:char-1] 推门走进雨夜当铺。",
			"referenceImages": []any{
				map[string]any{"id": "char-1"},
				map[string]any{"id": "char-1:rep-2"},
			},
		}
		target := GenerationTarget{Kind: "video", ReferenceNodeIDs: []string{"char-1"}}
		rewriteProductionPromptMentions(input, target, map[string]map[string]any{"char-1": entityNode})
		want := "【角色与参考素材】\n@角色1 与「林晚」指同一角色。\n\n@角色1 推门走进雨夜当铺。"
		if got := input["prompt"]; got != want {
			t.Fatalf("prompt = %q, want %q", got, want)
		}
	})

	t.Run("leaves non-node bracket text untouched", func(t *testing.T) {
		input := map[string]any{
			"prompt": "保持 @[not-a-node] 和 @[asset:abc] 不变。",
			"referenceAudios": []any{
				map[string]any{"id": "node-real"},
			},
		}
		target := GenerationTarget{Kind: "audio", ReferenceNodeIDs: []string{"node-real"}}
		rewriteProductionPromptMentions(input, target, nil)
		want := "保持 @[not-a-node] 和 @[asset:abc] 不变。"
		if got := input["prompt"]; got != want {
			t.Fatalf("prompt = %q, want %q", got, want)
		}
	})

	t.Run("maps entity voice suffix for audio targets", func(t *testing.T) {
		input := map[string]any{
			"prompt": "让 @[node:char-voice] 读这句。",
			"referenceAudios": []any{
				map[string]any{"id": "char-voice:voice", "storageKey": "resource:res-1"},
			},
		}
		target := GenerationTarget{Kind: "audio", ReferenceNodeIDs: []string{"char-voice"}}
		rewriteProductionPromptMentions(input, target, nil)
		want := "让 @音频1 读这句。"
		if got := input["prompt"]; got != want {
			t.Fatalf("prompt = %q, want %q", got, want)
		}
	})
}

func TestAppendProductionReferenceMediaRewritesMissingColonAudioMention(t *testing.T) {
	audioNodeID := "node-dnt25xhssfx4-99039231a2"
	input := map[string]any{"prompt": "参考 @[node-dnt25xhssfx4-99039231a2] 的音色说你好。"}
	nodes := map[string]map[string]any{
		audioNodeID: {
			"id":       audioNodeID,
			"type":     "audio",
			"metadata": map[string]any{"storageKey": "resource:res-audio-1"},
		},
	}
	target := GenerationTarget{Kind: "audio", ReferenceNodeIDs: []string{audioNodeID}}
	lookup := func(rid string) (*model.Resource, error) {
		return &model.Resource{ID: rid, UserID: "u1", Status: model.ResourceStatusReady, MimeType: "audio/wav", DurationMs: 10400}, nil
	}
	if err := AppendProductionReferenceMedia("c1", input, "u1", target, nodes, lookup, nil); err != nil {
		t.Fatalf("AppendProductionReferenceMedia failed: %v", err)
	}
	want := "参考 @音频1 的音色说你好。"
	if got := input["prompt"]; got != want {
		t.Fatalf("prompt = %q, want %q", got, want)
	}
}
