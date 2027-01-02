package operations

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

type stubFactRewriter struct {
	Domain
	calls    int
	lastUser string
	model    string
	text     string
	err      error
}

func (s *stubFactRewriter) RewriteFactPrompt(_ context.Context, _, userPrompt string) (string, string, error) {
	s.calls++
	s.lastUser = userPrompt
	return s.model, s.text, s.err
}

func sampleBenchFactIR() MediaFactIR {
	return MediaFactIR{
		Version: 1,
		MediaMeta: MediaFactMeta{
			DurationSec: 10,
			AnalyzedSec: 10,
			HasAudio:    true,
		},
		StyleDNA: MediaFactStyleDNA{
			VisualStyle:    "实拍厨房与2D卡通水豚合成",
			ColorPalette:   "明亮白色瓷砖与暖橙水豚",
			Lighting:       "自然室内光",
			CameraLanguage: "第一人称手持近景",
		},
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "主角", Appearance: "圆滚滚橙色2D水豚"},
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 5, ShotSize: "近景", CameraMovement: "轻推", Action: "水豚倒盐进锅"},
			{Index: 2, StartSec: 5, EndSec: 10, ShotSize: "近景", CameraMovement: "稳定", Action: "水豚变白倒地转星星"},
		},
	}
}

func TestApplyFactPromptRewriteContractsCachingAndFallback(t *testing.T) {
	// Reset cache before test for deterministic hit counts.
	sharedFactRewriteCache.mu.Lock()
	sharedFactRewriteCache.entries = make(map[string]factRewriteCacheEntry)
	sharedFactRewriteCache.order = nil
	sharedFactRewriteCache.mu.Unlock()

	ir := sampleBenchFactIR()

	// 1. MiniMax H3 pure T2V runs LLM contract rewrite, validates 3 sections, and caches repeat call.
	h3Valid := "integrated_multimodal_description: [Shot 1] Bright sunlit live-action kitchen with a flat 2D orange capybara pouring salt into a sizzling wok before turning pale with X eyes and collapsing.\n\noverall_soundscape: Wok sizzle, pouring salt, comical boing.\n\nnon_diegetic_music: Playful marimba loop."
	rewriter := &stubFactRewriter{model: "deepseek-v4.1-flash", text: "```text\n" + h3Valid + "\n```"}
	ctx := &Context{Context: context.Background(), Domain: rewriter}
	raw, _ := json.Marshal(mediaCompileFactsArgs{
		FactIR:      ir,
		OutputMode:  FactOutputVideoPrompt,
		TargetModel: "beeftv::minimax-h3-beeftv",
	})
	firstVal, err := runMediaCompileFacts(ctx, raw)
	if err != nil {
		t.Fatalf("first compile err: %v", err)
	}
	first := firstVal.(CompileFactsResult)
	if first.RewriteMode != FactRewriteModeLLM || first.RewriteModel != "deepseek-v4.1-flash" || first.PartCount != 1 {
		t.Fatalf("unexpected first result: mode=%q model=%q parts=%d", first.RewriteMode, first.RewriteModel, first.PartCount)
	}
	if !strings.Contains(first.Text, "integrated_multimodal_description:") || strings.Contains(first.Text, "```") {
		t.Fatalf("unexpected cleaned H3 prompt: %q", first.Text)
	}
	if rewriter.calls != 1 {
		t.Fatalf("expected 1 LLM call, got %d", rewriter.calls)
	}

	// Second identical call must hit cache (0 additional LLM calls).
	secondVal, err := runMediaCompileFacts(ctx, raw)
	if err != nil {
		t.Fatalf("second compile err: %v", err)
	}
	if secondVal.(CompileFactsResult).Text != first.Text || rewriter.calls != 1 {
		t.Fatalf("expected cache hit with calls=1, got calls=%d", rewriter.calls)
	}

	// 2. Seedance 2.5 with @视频1 ref-swap stays 0-yuan deterministic template under auto mode.
	swapRaw, _ := json.Marshal(mediaCompileFactsArgs{
		FactIR:             ir,
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "beeftv::seedance-2.5",
		ReplacementSubject: "一只头顶蓝色小鱼干的2D橘猫",
	})
	swapVal, err := runMediaCompileFacts(ctx, swapRaw)
	if err != nil {
		t.Fatalf("swap compile err: %v", err)
	}
	if swapVal.(CompileFactsResult).RewriteMode != FactRewriteModeTemplate || rewriter.calls != 1 {
		t.Fatalf("expected ref-swap to skip LLM, mode=%q calls=%d", swapVal.(CompileFactsResult).RewriteMode, rewriter.calls)
	}

	// 3. Explicit template mode skips LLM even for pure T2V.
	tplRaw, _ := json.Marshal(mediaCompileFactsArgs{
		FactIR:      ir,
		OutputMode:  FactOutputVideoPrompt,
		TargetModel: "beeftv::kling-4.5-preview",
		RewriteMode: FactRewriteModeTemplate,
	})
	tplVal, err := runMediaCompileFacts(ctx, tplRaw)
	if err != nil {
		t.Fatalf("template compile err: %v", err)
	}
	if tplVal.(CompileFactsResult).RewriteMode != FactRewriteModeTemplate || rewriter.calls != 1 {
		t.Fatalf("expected explicit template mode to skip LLM")
	}

	// 4. Failed or invalid-contract LLM response gracefully falls back to deterministic template.
	failing := &stubFactRewriter{model: "deepseek-v4.1-flash", err: errors.New("upstream 503")}
	klingRaw, _ := json.Marshal(mediaCompileFactsArgs{
		FactIR:      ir,
		OutputMode:  FactOutputVideoPrompt,
		TargetModel: "beeftv::kling-4.5-preview",
	})
	fbVal, err := runMediaCompileFacts(&Context{Context: context.Background(), Domain: failing}, klingRaw)
	if err != nil {
		t.Fatalf("fallback compile err: %v", err)
	}
	fb := fbVal.(CompileFactsResult)
	if fb.RewriteMode != FactRewriteModeTemplate || strings.TrimSpace(fb.Text) == "" {
		t.Fatalf("expected clean fallback to template, got mode=%q len=%d", fb.RewriteMode, len(fb.Text))
	}

	// 5. MiniMax H3 Ref2VA (video_prompt + replacementSubject + !preserveComposition) must keep 0-yuan 6-section template.
	h3RefRaw, _ := json.Marshal(mediaCompileFactsArgs{
		FactIR:             ir,
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "beeftv::minimax-h3-beeftv",
		ReplacementSubject: "一只戴红围巾的2D橘猫",
	})
	h3RefRewriter := &stubFactRewriter{model: "deepseek-v4.1-flash", text: h3Valid}
	h3RefVal, err := runMediaCompileFacts(&Context{Context: context.Background(), Domain: h3RefRewriter}, h3RefRaw)
	if err != nil {
		t.Fatalf("h3 ref2va err: %v", err)
	}
	h3Ref := h3RefVal.(CompileFactsResult)
	if h3Ref.RewriteMode != FactRewriteModeTemplate || h3RefRewriter.calls != 0 || !strings.Contains(h3Ref.Text, "<Video 1>") {
		t.Fatalf("expected H3 Ref2VA to keep 0-yuan <Video 1> template, mode=%q calls=%d", h3Ref.RewriteMode, h3RefRewriter.calls)
	}

	// 6. Sanitization & humanization must strip studio trademarks and internal IDs before LLM input.
	dirtyIR := sampleBenchFactIR()
	dirtyIR.StyleDNA.VisualStyle = "Pixar 3D动画风格"
	dirtyIR.Shots[0].Action = "char_1 在 loc_1 里倒盐"
	sanRewriter := &stubFactRewriter{model: "deepseek-v4.1-flash", text: "这是一段完整的中文电影化可灵四点五重拍提示词，画面干净流畅。"}
	sanRaw, _ := json.Marshal(mediaCompileFactsArgs{
		FactIR:      dirtyIR,
		OutputMode:  FactOutputVideoPrompt,
		TargetModel: "beeftv::kling-4.5-preview",
	})
	if _, err := runMediaCompileFacts(&Context{Context: context.Background(), Domain: sanRewriter}, sanRaw); err != nil {
		t.Fatalf("sanitize rewrite err: %v", err)
	}
	if strings.Contains(sanRewriter.lastUser, "Pixar") || strings.Contains(sanRewriter.lastUser, "char_1") || strings.Contains(sanRewriter.lastUser, "loc_1") {
		t.Fatalf("expected sanitized/humanized FactIR passed to LLM, got: %s", sanRewriter.lastUser)
	}
}

func TestHappyWanPureT2VAndWan3ContractRewrites(t *testing.T) {
	sharedFactRewriteCache.mu.Lock()
	sharedFactRewriteCache.entries = make(map[string]factRewriteCacheEntry)
	sharedFactRewriteCache.order = nil
	sharedFactRewriteCache.mu.Unlock()

	ir := sampleBenchFactIR()

	// 1. HappyWan pure T2V (no replacementSubject) must NOT emit @视频1 boilerplate and MUST run LLM rewrite.
	hwCompiled := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:      FactOutputVideoPrompt,
		TargetModel:     "beeftv::happywan",
		IncludeAudio:    true,
		IncludeNegative: true,
		SeparateLocks:   true,
	})
	if strings.Contains(hwCompiled.Text, "@视频1") {
		t.Fatalf("pure T2V HappyWan deterministic compile must not contain @视频1, got: %s", hwCompiled.Text)
	}
	hwRewriter := &stubFactRewriter{
		model: "deepseek-v4.1-flash",
		text:  "明亮自然光下的实拍厨房里，一只圆滚滚的橙色2D水豚站在灶台前，镜头轻推近景，它把整罐盐倒进嘶嘶作响的铁锅，随后脸色发白倒地冒出旋转星星，伴随炒锅滋啦声与诙谐音效。",
	}
	hwRaw, _ := json.Marshal(mediaCompileFactsArgs{
		FactIR:      ir,
		OutputMode:  FactOutputVideoPrompt,
		TargetModel: "beeftv::happywan",
	})
	hwVal, err := runMediaCompileFacts(&Context{Context: context.Background(), Domain: hwRewriter}, hwRaw)
	if err != nil {
		t.Fatalf("happywan pure T2V compile err: %v", err)
	}
	hwRes := hwVal.(CompileFactsResult)
	if hwRes.RewriteMode != FactRewriteModeLLM || hwRewriter.calls != 1 || strings.Contains(hwRes.Text, "@视频1") {
		t.Fatalf("expected HappyWan pure T2V LLM rewrite, mode=%q calls=%d text=%q", hwRes.RewriteMode, hwRewriter.calls, hwRes.Text)
	}

	// 2. HappyWan with replacementSubject stays 0-yuan @视频1 template.
	hwSwapRaw, _ := json.Marshal(mediaCompileFactsArgs{
		FactIR:             ir,
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "beeftv::happywan",
		ReplacementSubject: "一只戴墨镜的2D橘猫",
	})
	hwSwapRewriter := &stubFactRewriter{model: "deepseek-v4.1-flash", text: "should not be called"}
	hwSwapVal, err := runMediaCompileFacts(&Context{Context: context.Background(), Domain: hwSwapRewriter}, hwSwapRaw)
	if err != nil {
		t.Fatalf("happywan replace_element compile err: %v", err)
	}
	hwSwap := hwSwapVal.(CompileFactsResult)
	if hwSwap.RewriteMode != FactRewriteModeTemplate || hwSwapRewriter.calls != 0 || !strings.Contains(hwSwap.Text, "@视频1") {
		t.Fatalf("expected HappyWan replace_element to keep 0-yuan @视频1 template, mode=%q calls=%d", hwSwap.RewriteMode, hwSwapRewriter.calls)
	}

	// 3. Wan 3.0 pure T2V runs LLM contract rewrite and preserves Wan 3.0 format.
	wanRewriter := &stubFactRewriter{
		model: "deepseek-v4.1-flash",
		text:  "0-5秒：实拍明亮厨房近景轻推，圆滚滚的橙色2D水豚把整罐盐倒进热锅，锅里滋啦作响。\n5-10秒：近景稳定，水豚瞬间变白倒地，头顶冒出旋转星星，无台词，无背景音乐（无 BGM）。\n负向：画面闪烁、多余文字、水印。",
	}
	wanRaw, _ := json.Marshal(mediaCompileFactsArgs{
		FactIR:      ir,
		OutputMode:  FactOutputVideoPrompt,
		TargetModel: "beeftv::wan3.0-video",
	})
	wanVal, err := runMediaCompileFacts(&Context{Context: context.Background(), Domain: wanRewriter}, wanRaw)
	if err != nil {
		t.Fatalf("wan3 compile err: %v", err)
	}
	wanRes := wanVal.(CompileFactsResult)
	if wanRes.RewriteMode != FactRewriteModeLLM || wanRewriter.calls != 1 || !strings.Contains(wanRes.Text, "0-5秒") {
		t.Fatalf("expected Wan 3.0 LLM rewrite, mode=%q calls=%d text=%q", wanRes.RewriteMode, wanRewriter.calls, wanRes.Text)
	}
}

func TestPlanFactIRChunksAvoidsMicroTail(t *testing.T) {
	// 15.116s single-shot clip (typical 15s AI/social video with 116ms AAC padding) must split evenly
	// into two balanced ~7.56s chunks rather than stranding a 116ms tail that crashes VLM endpoints.
	chunks := planFactIRChunks(15116, nil)
	if len(chunks) != 2 || chunks[0].StartMs != 0 || chunks[0].EndMs != 7558 || chunks[1].StartMs != 7558 || chunks[1].EndMs != 15116 {
		t.Fatalf("expected balanced [0..7558, 7558..15116] for 15116ms, got %+v", chunks)
	}

	// 16.5s clip with a cut at 14.8s (leaving 1.7s < 2s) and an earlier cut at 8.0s must pick 8.0s.
	cutChunks := planFactIRChunks(16500, []int64{8000, 14800})
	if len(cutChunks) != 2 || cutChunks[0].EndMs != 8000 || cutChunks[1].EndMs != 16500 {
		t.Fatalf("expected safe cut at 8000ms avoiding 1.7s tail, got %+v", cutChunks)
	}

	// 30.116s clip with no cuts must produce [0..15000, 15000..22558, 22558..30116].
	longTail := planFactIRChunks(30116, nil)
	if len(longTail) != 3 || longTail[0].EndMs != 15000 || longTail[1].EndMs != 22558 || longTail[2].EndMs != 30116 {
		t.Fatalf("unexpected chunks for 30116ms: %+v", longTail)
	}
	for _, ch := range longTail {
		dur := ch.EndMs - ch.StartMs
		if dur < minFactIRTailMs || dur > maxFactIRChunkMs {
			t.Fatalf("chunk out of bounds [%d,%d]: %+v", minFactIRTailMs, maxFactIRChunkMs, ch)
		}
	}
}
