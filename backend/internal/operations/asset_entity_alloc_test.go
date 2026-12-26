package operations

import (
	"reflect"
	"testing"
)

func TestAllocateEntityImageBudgetsRoundRobin(t *testing.T) {
	// Entity A has 5 views, Entity B has 2 views, budget 4 -> [2, 2], never starves Entity B.
	got := allocateEntityImageBudgets([]int{5, 2}, 4, true)
	want := []int{2, 2}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("allocateEntityImageBudgets([5,2], 4, true) = %v, want %v", got, want)
	}
	// Budget 2 with 3 entities -> first two get 1 each.
	got = allocateEntityImageBudgets([]int{4, 3, 2}, 2, true)
	want = []int{1, 1, 0}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("allocateEntityImageBudgets([4,3,2], 2, true) = %v, want %v", got, want)
	}
	// Undeclared cap -> 1 cover per entity with candidates.
	got = allocateEntityImageBudgets([]int{4, 0, 2}, 0, false)
	want = []int{1, 0, 1}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("allocateEntityImageBudgets undeclared = %v, want %v", got, want)
	}
	// CountReferenceModalities counts entityRepresentationCount (int/float64) and custom_sample voice sample.
	owned := map[string]map[string]any{
		"ent-1": {"type": "text", "metadata": map[string]any{
			"workflowKind":              "character",
			"characterAssetId":          "a1",
			"entityRepresentationCount": 4,
			"characterVoiceStatus":      "ready",
			"characterVoiceProfile":     map[string]any{"provider": "custom_sample", "name": "样本"},
		}},
		"ent-2": {"type": "text", "metadata": map[string]any{
			"workflowKind":              "character",
			"characterAssetId":          "a2",
			"entityRepresentationCount": float64(2),
			"characterVoiceStatus":      "ready",
			"characterVoiceProfile":     map[string]any{"provider": "openai_compatible", "name": "预置音色"},
		}},
	}
	imgs, _, auds := countReferenceModalities([]string{"ent-1", "ent-2"}, nil, owned)
	if imgs != 6 || auds != 1 {
		t.Fatalf("countReferenceModalities = (%d images, %d audios), want (6, 1)", imgs, auds)
	}
	// Dependency mention aliases normalize cleanly.
	if normalizeDependencyMentionAlias("@Image2") != "@图片2" || normalizeDependencyMentionAlias("@图3") != "@图片3" || normalizeDependencyMentionAlias("@Video1") != "@视频1" || normalizeDependencyMentionAlias("@Audio1") != "@音频1" {
		t.Fatalf("unexpected alias normalization")
	}
	// Dependency graph resolves @场景1 and @道具1 on entity cards.
	nodes := map[string]map[string]any{
		"ent-env":  {"id": "ent-env", "type": "text", "metadata": map[string]any{"workflowKind": "character", "entityCategory": "environment", "characterAssetId": "e1"}},
		"ent-prop": {"id": "ent-prop", "type": "text", "metadata": map[string]any{"workflowKind": "character", "entityCategory": "prop", "characterAssetId": "e2"}},
		"img-1":    {"id": "img-1", "type": "image", "metadata": map[string]any{"prompt": "在 @场景1 里特写 @道具1"}},
	}
	doc := map[string]any{
		"connections": []any{
			map[string]any{"fromNodeId": "ent-env", "toNodeId": "img-1"},
			map[string]any{"fromNodeId": "ent-prop", "toNodeId": "img-1"},
		},
	}
	graph := newGenerationDependencyGraph(doc, nodes)
	if graph.label("ent-env") != "场景" || graph.label("ent-prop") != "道具" {
		t.Fatalf("unexpected labels: env=%q prop=%q", graph.label("ent-env"), graph.label("ent-prop"))
	}
	refs := graph.references("img-1", "image")
	if !reflect.DeepEqual(refs, []string{"ent-env", "ent-prop"}) {
		t.Fatalf("expected [@场景1, @道具1] -> [ent-env, ent-prop], got %v", refs)
	}
}
