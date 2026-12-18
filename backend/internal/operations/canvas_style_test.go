package operations_test

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/creativebible"
	"infinite-canvas/backend/internal/generation"
	"infinite-canvas/backend/internal/model"
	"infinite-canvas/backend/internal/operations"
	"infinite-canvas/backend/internal/repository"
)

func TestCanvasStyleSetAndGenerationStyleInheritance(t *testing.T) {
	h := newHarness(t)
	db := h.service.Database()
	domain := h.service.BindDomain(nil)
	lookupRes := func(rid string) (*model.Resource, error) {
		return domain.OwnedReadyResource(h.userID, rid)
	}

	// 1. Agent sets canvas styleboard via canvas.style.set
	res, err := h.execute(t, operations.ManualCaller(false), "canvas.style.set", "style-set-1", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": h.revision,
		"title":            "水墨叙事",
		"prompt":           "中国传统水墨叙事动画质感，宣纸纤维留白，焦墨勾线与少量朱砂点色",
		"description":      "宣纸留白与朱砂点色",
	})
	if err != nil {
		t.Fatalf("canvas.style.set failed: %v", err)
	}
	resMap := res.Result.(map[string]any)
	if resMap["created"] != true || resMap["title"] != "水墨叙事" {
		t.Fatalf("unexpected canvas.style.set result: %#v", resMap)
	}
	rev2 := res.Revision

	// 2. Verify canvas document carries the styleboard node and AppendProductionReferenceMedia attaches it for BOTH image & video
	rawDoc, err := domain.UserCanvasProject(h.userID, h.canvasID)
	if err != nil {
		t.Fatalf("UserCanvasProject failed: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(rawDoc, &doc); err != nil {
		t.Fatalf("unmarshal doc: %v", err)
	}
	nodeMap := map[string]map[string]any{}
	for _, item := range doc["nodes"].([]any) {
		m := item.(map[string]any)
		nodeMap[m["id"].(string)] = m
	}

	for _, kind := range []string{"image", "video"} {
		input := map[string]any{
			"mode":     kind,
			"prompt":   "剑客雨夜立于竹林",
			"metadata": map[string]any{},
		}
		target := operations.GenerationTarget{NodeID: "gen-1", Kind: kind, Prompt: "剑客雨夜立于竹林"}
		if err := operations.AppendProductionReferenceMedia("", input, h.userID, target, nodeMap, lookupRes, domain); err != nil {
			t.Fatalf("AppendProductionReferenceMedia(%s) failed: %v", kind, err)
		}
		meta := input["metadata"].(map[string]any)
		styleJSON, _ := meta["styleProfileJson"].(string)
		if !strings.Contains(styleJSON, "宣纸纤维留白") {
			t.Fatalf("expected styleProfileJson attached for %s target, got %q", kind, styleJSON)
		}
		genInput := generation.Input{
			Mode:     kind,
			Prompt:   input["prompt"].(string),
			Metadata: meta,
		}
		if err := generation.ApplyGenerationStyleProfile(repository.New(db), h.userID, h.canvasID, &genInput); err != nil {
			t.Fatalf("ApplyGenerationStyleProfile(%s) failed: %v", kind, err)
		}
		if !strings.Contains(genInput.Prompt, "【项目画风】\n中国传统水墨叙事动画质感") {
			t.Fatalf("expected style injected into %s prompt, got %q", kind, genInput.Prompt)
		}
		if strings.Contains(genInput.Prompt, "负面") {
			t.Fatalf("did not expect negative prompt header in positive prompt: %q", genInput.Prompt)
		}
	}

	// 3. Agent clears styleboard via canvas.style.set(clear=true)
	clearRes, err := h.execute(t, operations.ManualCaller(false), "canvas.style.set", "style-clear-1", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": rev2,
		"clear":            true,
	})
	if err != nil {
		t.Fatalf("canvas.style.set(clear) failed: %v", err)
	}
	if clearRes.Result.(map[string]any)["cleared"] != true {
		t.Fatalf("expected cleared=true, got %#v", clearRes.Result)
	}

	// 4. With no styleboard, CreativeBible visualStyle + colorPalette automatically applies to BOTH image & video!
	// Also verify CreativeBible props & 1800-rune digest budget don't truncate characters/locations/props.
	_, err = h.execute(t, operations.ManualCaller(false), "project.bible.update", "bible-update-1", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": 0,
		"title":            "霓虹雨夜",
		"visualStyle":      "35mm 胶片电影质感，潮湿反光街道",
		"colorPalette":     "青蓝阴影 + 琥珀暖光",
		"characters":       []map[string]any{{"name": "林晚", "appearance": "黑色短发，银框眼镜", "voice": "清冷低语"}},
		"locations":        []map[string]any{{"name": "雨夜便利店", "description": "街角玻璃橱窗", "lighting": "冷白灯管"}},
		"props":            []map[string]any{{"name": "做旧黄铜怀表", "description": "裂纹表盖，铜链磨损"}},
	})
	if err != nil {
		t.Fatalf("project.bible.update failed: %v", err)
	}
	bible, err := creativebible.GetForCanvas(db, h.userID, h.canvasID)
	if err != nil {
		t.Fatalf("GetForCanvas failed: %v", err)
	}
	if len(bible.Props) != 1 || bible.Props[0].Name != "做旧黄铜怀表" {
		t.Fatalf("expected saved prop in CreativeBible, got %#v", bible.Props)
	}
	digest := creativebible.FormatDigest(bible)
	if !strings.Contains(digest, "做旧黄铜怀表") || !strings.Contains(digest, "雨夜便利店") || !strings.Contains(digest, "林晚") {
		t.Fatalf("expected characters/locations/props preserved in digest, got:\n%s", digest)
	}

	for _, kind := range []string{"image", "video"} {
		genInput := generation.Input{
			Mode:     kind,
			Prompt:   "特写镜头，林晚推门走进便利店",
			Metadata: map[string]any{},
		}
		if err := generation.ApplyGenerationStyleProfile(repository.New(db), h.userID, h.canvasID, &genInput); err != nil {
			t.Fatalf("ApplyGenerationStyleProfile bible fallback(%s) failed: %v", kind, err)
		}
		if !strings.Contains(genInput.Prompt, "【画风基线】") || !strings.Contains(genInput.Prompt, "35mm 胶片电影质感") || !strings.Contains(genInput.Prompt, "青蓝阴影 + 琥珀暖光") {
			t.Fatalf("expected CreativeBible visual style fallback in %s prompt, got %q", kind, genInput.Prompt)
		}
	}

	// 5. Clearing when no styleboard exists still enforces expectedRevision CAS and rejects stale revisions.
	if _, err := h.execute(t, operations.ManualCaller(false), "canvas.style.set", "style-clear-stale", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": rev2, // stale after clearRes bumped revision
		"clear":            true,
	}); err == nil {
		t.Fatalf("expected revision conflict when clearing empty canvas with stale revision")
	}

	// 6. Title > 80 runes or description > 500 runes is rejected by canvas.style.set.
	if _, err := h.execute(t, operations.ManualCaller(false), "canvas.style.set", "style-too-long-title", map[string]any{
		"canvasId":         h.canvasID,
		"expectedRevision": clearRes.Revision,
		"title":            strings.Repeat("画", 81),
		"prompt":           "水墨动画质感",
	}); err == nil {
		t.Fatalf("expected error for >80 rune title")
	}

	// 7. Empty-prompt matting & video tool operations (draft_to_final, video_translation, depth_capture) must NOT receive style injection;
	// ReconcileGenerationStylePrompt deduplicates both single-newline and double-newline headings.
	exemptCases := []generation.Input{
		{Mode: "image", Prompt: "", Metadata: map[string]any{}},
		{Mode: "video", Prompt: "升清", Metadata: map[string]any{"videoEditOperation": "draft_to_final"}},
		{Mode: "video", Prompt: "升清", Metadata: map[string]any{"videoDraftTaskId": "task-123"}},
		{Mode: "video", Prompt: "翻译", Metadata: map[string]any{"videoOperation": "video_translation"}},
		{Mode: "video", Prompt: "深度", Metadata: map[string]any{"videoOperation": "depth_capture"}},
	}
	for _, tc := range exemptCases {
		before := tc.Prompt
		if err := generation.ApplyGenerationStyleProfile(repository.New(db), h.userID, h.canvasID, &tc); err != nil {
			t.Fatalf("exempt style apply returned error: %v", err)
		}
		if tc.Prompt != before {
			t.Fatalf("expected exempt generation prompt unchanged (%q), got %q", before, tc.Prompt)
		}
	}
	reconciled := generation.ReconcileGenerationStylePrompt("旧场景\n\n【项目画风】\n\n旧水墨", "旧水墨", "新胶片")
	if strings.Contains(reconciled, "旧水墨") || !strings.Contains(reconciled, "【项目画风】\n新胶片") {
		t.Fatalf("expected double-newline style heading cleanly replaced, got %q", reconciled)
	}
}
