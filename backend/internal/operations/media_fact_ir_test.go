package operations

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestPlanFactIRChunksRespectsSceneCutsAndCap(t *testing.T) {
	// 1) <= 15s stays a single chunk
	single := planFactIRChunks(12500, []int64{4000, 9000})
	if len(single) != 1 || single[0].StartMs != 0 || single[0].EndMs != 12500 {
		t.Fatalf("expected single chunk [0,12500], got %+v", single)
	}

	// 2) 30.06s with a real FFmpeg scene cut at 14.99s snaps to real scene cuts while strictly obeying <=15s per chunk
	multi := planFactIRChunks(30060, []int64{9780, 14990, 20980, 23480})
	if len(multi) != 3 {
		t.Fatalf("expected 3 <=15s chunks for 30060ms, got %+v", multi)
	}
	if multi[0].StartMs != 0 || multi[0].EndMs != 14990 || multi[1].EndMs != 23480 || multi[2].EndMs != 30060 {
		t.Fatalf("expected chunks snapped to real cuts [0..14990, 14990..23480, 23480..30060], got %+v", multi)
	}
	for _, ch := range multi {
		if ch.EndMs-ch.StartMs > maxFactIRChunkMs {
			t.Fatalf("chunk exceeds 15s limit: %+v", ch)
		}
	}

	// 2b) 29.8s with cut at 14.99s fits cleanly into 2 chunks
	two := planFactIRChunks(29800, []int64{9780, 14990, 23480})
	if len(two) != 2 || two[0].EndMs != 14990 || two[1].EndMs != 29800 {
		t.Fatalf("expected 2 chunks for 29800ms, got %+v", two)
	}

	// 3) No cuts still splits evenly within 15s windows up to maxFactIRChunks
	even := planFactIRChunks(45000, nil)
	if len(even) != 3 || even[0].EndMs != 15000 || even[1].EndMs != 30000 || even[2].EndMs != 45000 {
		t.Fatalf("unexpected uniform chunks: %+v", even)
	}

	// 4) 50s clip with early cuts never drops trailing seconds due to chunk budget exhaustion
	fifty := planFactIRChunks(50000, []int64{8000, 18000, 28000})
	if len(fifty) == 0 || fifty[len(fifty)-1].EndMs != 50000 {
		t.Fatalf("50s clip must cover full 50000ms without dropping tail, got %+v", fifty)
	}
	for _, ch := range fifty {
		if ch.EndMs-ch.StartMs > maxFactIRChunkMs {
			t.Fatalf("50s chunk exceeds 15s limit: %+v", ch)
		}
	}
}

func TestMergeChunkFactIRsOffsetsShotsAndDeduplicates(t *testing.T) {
	c1 := &MediaFactIR{
		StyleDNA: MediaFactStyleDNA{VisualStyle: "写实电影3D", ColorPalette: "青灰冷调", Lighting: "阴天漫射光", CameraLanguage: "低角度高速跟拍"},
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "protagonist", ApparentGender: "female", Appearance: "苍白长黑发", CostumeAndProps: "清代官袍与黄符"},
			{ID: "char_2", Role: "antagonist_group", ApparentGender: "non-human", Appearance: "灰黑四足魔兽群"},
		},
		Locations: []MediaFactLocation{{ID: "loc_1", Name: "阴云草原", Details: "青灰远山与石柱"}},
		AudioFacts: MediaFactAudio{
			AudioObservable: true, HasSpeech: true, SpeechLanguage: "韩语",
			VerbatimOrSummarySpeech: "비켜라!", VoiceProfile: "女声高亢",
			SFX: []string{"雷鸣", "电流噼啪"}, BGM: "史诗管弦乐",
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 5, ShotSize: "全景", CameraMovement: "低机位跟拍", Action: "女主草地滑行躲避群魔", VFX: "蓝色电弧", AudioCue: "비켜라!"},
			{Index: 2, StartSec: 5, EndSec: 15, ShotSize: "俯拍", CameraMovement: "拉升", Action: "天空展开金色八卦阵", VFX: "金色法阵"},
		},
	}
	c2 := &MediaFactIR{
		StyleDNA: MediaFactStyleDNA{VisualStyle: "写实电影3D", CameraLanguage: "仰摇天空"},
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "protagonist", ApparentGender: "female", Appearance: "苍白长黑发", CostumeAndProps: "清代官袍"},
		},
		Locations: []MediaFactLocation{{ID: "loc_1", Name: "阴云草原", Details: "重复场景"}},
		AudioFacts: MediaFactAudio{
			AudioObservable: true, HasSpeech: true, SpeechLanguage: "韩语",
			VerbatimOrSummarySpeech: "구천의 벼락이 네 놈을 멸하리라!", SFX: []string{"雷鸣", "爆炸轰鸣"}, BGM: "史诗管弦乐",
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 10, ShotSize: "中景", CameraMovement: "快切", Action: "阵内疾冲举符召雷", VFX: "青色八卦阵", AudioCue: "九天雷咒"},
		},
	}

	merged := mergeChunkFactIRs([]mergedChunkInput{
		{offsetSec: 0, lengthSec: 15, ir: c1},
		{offsetSec: 15, lengthSec: 15, ir: c2},
	}, MediaFactMeta{DurationSec: 30, AnalyzedSec: 30, HasAudio: true, FFmpegSceneCutsSec: []float64{15.0}})

	if len(merged.Entities) != 2 {
		t.Fatalf("expected 2 deduplicated entities, got %d", len(merged.Entities))
	}
	if len(merged.Locations) != 1 {
		t.Fatalf("expected 1 deduplicated location, got %d", len(merged.Locations))
	}
	if len(merged.Shots) != 3 {
		t.Fatalf("expected 3 merged shots, got %d", len(merged.Shots))
	}
	if merged.Shots[2].StartSec != 15 || merged.Shots[2].EndSec != 25 || merged.Shots[2].Index != 3 {
		t.Fatalf("expected chunk 2 shot offset to 15..25s index 3, got %+v", merged.Shots[2])
	}
	if !strings.Contains(merged.AudioFacts.VerbatimOrSummarySpeech, "비켜라!") || !strings.Contains(merged.AudioFacts.VerbatimOrSummarySpeech, "구천의 벼락이") {
		t.Fatalf("expected combined speech lines, got %q", merged.AudioFacts.VerbatimOrSummarySpeech)
	}
	if len(merged.AudioFacts.SFX) != 3 {
		t.Fatalf("expected 3 deduplicated SFX, got %+v", merged.AudioFacts.SFX)
	}

	// Empty merge must serialize empty JSON arrays (never null)
	empty := mergeChunkFactIRs(nil, MediaFactMeta{DurationSec: 5, AnalyzedSec: 5})
	rawEmpty, err := json.Marshal(empty)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rawEmpty), `"shots":null`) || strings.Contains(string(rawEmpty), `"entities":null`) || strings.Contains(string(rawEmpty), `"sfx":null`) {
		t.Fatalf("empty MediaFactIR must serialize [] not null: %s", string(rawEmpty))
	}
}

func TestCompileMediaFactIRModesAndModelDialects(t *testing.T) {
	ir := MediaFactIR{
		Version:   1,
		MediaMeta: MediaFactMeta{DurationSec: 30, AnalyzedSec: 30, HasAudio: true},
		StyleDNA: MediaFactStyleDNA{
			VisualStyle: "写实暗黑东方奇幻电影", ColorPalette: "冷青灰主调配金黄电蓝",
			Lighting: "阴天漫射光+法阵自发光", CameraLanguage: "高速低机位跟拍与航拍俯视", PacingProfile: "2-4s高燃快剪",
		},
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "protagonist", ApparentGender: "female", Appearance: "长黑直发苍白面容红唇", CostumeAndProps: "清代官帽官袍与额前黄符"},
			{ID: "char_2", Role: "antagonist_group", ApparentGender: "non-human", Appearance: "数十头黑角魔兽群"},
		},
		Locations: []MediaFactLocation{{ID: "loc_1", Name: "荒野草原与裂石台", Details: "远处青灰山峦与古塔"}},
		AudioFacts: MediaFactAudio{
			AudioObservable: true, HasSpeech: true, SpeechLanguage: "韩语",
			VerbatimOrSummarySpeech: "비켜라! / 천뢰를 받아라!", VoiceProfile: "女声激昂",
			SFX: []string{"雷鸣", "电流噼啪"}, BGM: "史诗战鼓管弦",
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 5, ShotSize: "低角度全景", CameraMovement: "高速跟拍", Action: "主角草地滑行躲避群魔", VFX: "蓝电火花", AudioCue: "韩语高喊"},
			{Index: 2, StartSec: 5, EndSec: 15, ShotSize: "航拍俯视", CameraMovement: "急升", Action: "天空展开金色八卦阵劈落闪电", VFX: "金色法阵"},
			{Index: 3, StartSec: 15, EndSec: 30, ShotSize: "中近景仰拍", CameraMovement: "仰摇", Action: "高举黄符召唤青绿天雷法阵", VFX: "青绿旋涡"},
		},
	}

	// 1) Seedance 2.5 supports 30s single clip with integer-second timestamps & global locks
	sd25 := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode: FactOutputVideoPrompt, TargetModel: "beeftv::seedance-2.5",
		IncludeNegative: true, IncludeAudio: true, SeparateLocks: true,
	})
	if sd25.TargetFamily != "seedance-2.5" || sd25.MaxClipSec != 30 || sd25.PartCount != 1 || len(sd25.Parts) != 1 {
		t.Fatalf("expected 1 Seedance 2.5 30s part, got %+v", sd25)
	}
	if !strings.Contains(sd25.Parts[0].Prompt, "0-5s：") || !strings.Contains(sd25.Parts[0].Prompt, "15-30s：") {
		t.Fatalf("expected integer-second timestamps across 30s clip:\n%s", sd25.Parts[0].Prompt)
	}
	if !strings.Contains(sd25.Parts[0].Prompt, "【主角锁定】") {
		t.Fatalf("expected global subject lock in Seedance 2.5 prompt")
	}

	// 2) Seedance 2.0 Fast omits timestamps (official taboo) and uses shot numbering
	sd20 := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode: FactOutputVideoPrompt, TargetModel: "beeftv::seedance-2.0-fast",
		IncludeNegative: true, IncludeAudio: true, SeparateLocks: true,
	})
	if sd20.TargetFamily != "seedance-2.0-fast" || strings.Contains(sd20.Text, "0-5s：") || !strings.Contains(sd20.Text, "镜头 1：") {
		t.Fatalf("expected timestamp-free shot sequence for seedance-2.0-fast, got:\n%s", sd20.Text)
	}
	// 2b) Frame-rounding overshoot (30.06s) stays 2 × 15s parts rather than spilling into a tiny 3rd part
	ir3006 := ir
	ir3006.MediaMeta.DurationSec = 30.06
	ir3006.MediaMeta.AnalyzedSec = 30.06
	sd20Overshoot := compileMediaFactIR(ir3006, compileFactsOptions{
		OutputMode: FactOutputVideoPrompt, TargetModel: "beeftv::seedance-2.0-fast",
	})
	if sd20Overshoot.PartCount != 2 || len(sd20Overshoot.Parts) != 2 {
		t.Fatalf("expected 30.06s clip to split into 2 parts, got %d", sd20Overshoot.PartCount)
	}

	// 3) HappyWan compiles 4-part replace_element prompt purging original protagonist features
	hw := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode: FactOutputVideoPrompt, TargetModel: "beeftv::happywan",
		IncludeNegative: true, IncludeAudio: true, SeparateLocks: true, ReplacementSubject: "@图片1 橘猫道长阿橘",
	})
	if hw.TargetFamily != "happywan" || hw.PartCount != 1 {
		t.Fatalf("expected single 30s HappyWan prompt, got %+v", hw)
	}
	if !strings.Contains(hw.Text, "替换主体与清除原特征") || !strings.Contains(hw.Text, "长黑直发苍白面容红唇") || !strings.Contains(hw.Text, "@图片1 橘猫道长阿橘") {
		t.Fatalf("unexpected HappyWan prompt:\n%s", hw.Text)
	}
	// 3b) HappyWan fallback protagonist (when Omni omits role=protagonist) must not duplicate itself in "others"
	irNoProtag := ir
	irNoProtag.Entities = []MediaFactEntity{
		{ID: "char_1", Role: "supporting", ApparentGender: "male", Appearance: "黑发少年", CostumeAndProps: "黑色皮夹克"},
		{ID: "char_2", Role: "antagonist_group", ApparentGender: "non-human", Appearance: "数十头黑角魔兽群"},
	}
	hwFallback := compileMediaFactIR(irNoProtag, compileFactsOptions{
		OutputMode: FactOutputVideoPrompt, TargetModel: "beeftv::happywan", ReplacementSubject: "@图片1 橘猫道长",
	})
	if strings.Contains(hwFallback.Text, "背景群像与配角：黑发少年") || !strings.Contains(hwFallback.Text, "背景群像与配角：数十头黑角魔兽群") {
		t.Fatalf("fallback protagonist must not also appear in preserved others:\n%s", hwFallback.Text)
	}
	// 3c) 60s clip on 10s model (MiniMax H3) splits into 6 clean 10s parts rather than cramming 30s into Part 4
	ir60 := ir
	ir60.MediaMeta.DurationSec = 60
	ir60.MediaMeta.AnalyzedSec = 60
	h3 := compileMediaFactIR(ir60, compileFactsOptions{
		OutputMode: FactOutputVideoPrompt, TargetModel: "beeftv::minimax-h3",
	})
	if h3.MaxClipSec != 10 || h3.PartCount != 6 || len(h3.Parts) != 6 {
		t.Fatalf("expected 6 x 10s parts for 60s H3 clip, got max=%d parts=%d", h3.MaxClipSec, h3.PartCount)
	}

	// 4) Style DNA strips protagonist appearance & specific lines for Creative Bible reuse
	dna := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode: FactOutputStyleDNA, TargetModel: "beeftv::seedance-2.5",
		IncludeNegative: true, IncludeAudio: true,
	})
	if strings.Contains(dna.Text, "长黑直发") || strings.Contains(dna.Text, "비켜라") {
		t.Fatalf("style_dna must strip protagonist identity and specific speech:\n%s", dna.Text)
	}
	if !strings.Contains(dna.Text, "写实暗黑东方奇幻电影") || !strings.Contains(dna.Text, "史诗战鼓管弦") {
		t.Fatalf("style_dna missing visual/audio DNA:\n%s", dna.Text)
	}

	// 5) Storyboard Table returns structured rows + Markdown table
	sb := compileMediaFactIR(ir, compileFactsOptions{OutputMode: FactOutputStoryboardTable})
	if len(sb.StoryboardRows) != 3 || !strings.Contains(sb.Text, "| 镜号 |") {
		t.Fatalf("expected 3 storyboard rows + markdown table, got %+v", sb)
	}

	// 6) Frame + Video dual prompt returns both framePrompt and videoPrompt
	fv := compileMediaFactIR(ir, compileFactsOptions{OutputMode: FactOutputFrameAndVideo, TargetModel: "beeftv::kling-video-v3", IncludeNegative: true})
	if fv.FramePrompt == "" || fv.VideoPrompt == "" || fv.MaxClipSec != 15 {
		t.Fatalf("expected dual prompt with Kling 3.0 15s clip cap, got %+v", fv)
	}

	// 7) Run via op handler directly with JSON payload
	rawArgs, _ := json.Marshal(mediaCompileFactsArgs{FactIR: ir, OutputMode: FactOutputFactJSON})
	res, err := runMediaCompileFacts(nil, rawArgs)
	if err != nil {
		t.Fatalf("runMediaCompileFacts failed: %v", err)
	}
	compiled := res.(CompileFactsResult)
	if !strings.Contains(compiled.Text, `"visualStyle"`) {
		t.Fatalf("expected JSON text output, got %s", compiled.Text)
	}
}
