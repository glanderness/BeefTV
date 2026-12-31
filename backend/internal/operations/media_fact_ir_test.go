package operations

import (
	"encoding/json"
	"strings"
	"testing"

	"infinite-canvas/backend/internal/transcription"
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

	// 5) 120s and 180s clips fit within maxFactIRChunks=12 (<=15s each) without tail truncation.
	for _, total := range []int64{120000, 180000} {
		longChunks := planFactIRChunks(total, []int64{14200, 29000, 44500, 74000, 119000, 149500})
		if len(longChunks) == 0 || len(longChunks) > maxFactIRChunks {
			t.Fatalf("unexpected chunk count %d for %dms: %+v", len(longChunks), total, longChunks)
		}
		if longChunks[len(longChunks)-1].EndMs != total {
			t.Fatalf("%dms clip truncated at %dms", total, longChunks[len(longChunks)-1].EndMs)
		}
		for _, ch := range longChunks {
			if ch.EndMs-ch.StartMs > maxFactIRChunkMs {
				t.Fatalf("long chunk exceeds 15s limit: %+v", ch)
			}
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

func TestMergeChunkFactIRsReconcilesCrossChunkEntityIDCollisions(t *testing.T) {
	// Reproduces the exact 3-chunk collision observed on Blender CHARGE:
	// chunk 1 defines char_2=机械臂, char_3=人形机器人, char_4=小型无人机
	// chunk 2 defines char_2=人形机器人, char_3=小型无人机 (shifted IDs!)
	c1 := &MediaFactIR{
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "protagonist", ApparentGender: "male", Appearance: "络腮胡老年男性", CostumeAndProps: "黑色针织帽"},
			{ID: "char_2", Role: "supporting", ApparentGender: "non-human", Appearance: "白色多关节机械臂夹持式五指手", CostumeAndProps: "金属光泽机械爪"},
			{ID: "char_3", Role: "supporting", ApparentGender: "non-human", Appearance: "人形机器人白色浅灰外壳装甲单只红色发光眼", CostumeAndProps: "黑色机械关节管线"},
			{ID: "char_4", Role: "supporting", ApparentGender: "non-human", Appearance: "小型履带侦察无人机圆形镜面", CostumeAndProps: "金属底盘"},
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 5, Action: "char_1 操控 char_2 抓取能源"},
		},
	}
	c2 := &MediaFactIR{
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "protagonist", ApparentGender: "male", Appearance: "络腮胡老年男性", CostumeAndProps: "黑色针织帽"},
			{ID: "char_2", Role: "supporting", ApparentGender: "non-human", Appearance: "人形机器人白色浅灰外壳装甲单只红色发光眼", CostumeAndProps: "黑色机械关节管线"},
			{ID: "char_3", Role: "supporting", ApparentGender: "non-human", Appearance: "小型履带侦察无人机圆形镜面", CostumeAndProps: "金属底盘"},
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 5, Action: "人形机器人（char_2）现身逼近，远处可见 char_3 移动"},
		},
	}
	merged := mergeChunkFactIRs([]mergedChunkInput{
		{offsetSec: 0, lengthSec: 15, ir: c1},
		{offsetSec: 15, lengthSec: 15, ir: c2},
	}, MediaFactMeta{DurationSec: 30, AnalyzedSec: 30, HasAudio: true})

	if len(merged.Entities) != 4 {
		t.Fatalf("expected exactly 4 reconciled global entities, got %d: %+v", len(merged.Entities), merged.Entities)
	}
	// Chunk 2's shot must rewrite char_2 -> char_3 (robot) and char_3 -> char_4 (drone)!
	gotAction := merged.Shots[1].Action
	if !strings.Contains(gotAction, "char_3") || !strings.Contains(gotAction, "char_4") || strings.Contains(gotAction, "char_2") {
		t.Fatalf("expected chunk 2 shot IDs remapped char_2->char_3 and char_3->char_4, got %q", gotAction)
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
	// 3c) 60s clip on 15s model (MiniMax H3) compiles 1 part per shot (3 shots -> 3 parts, no merging)
	ir60 := ir
	ir60.MediaMeta.DurationSec = 60
	ir60.MediaMeta.AnalyzedSec = 60
	h3 := compileMediaFactIR(ir60, compileFactsOptions{
		OutputMode: FactOutputVideoPrompt, TargetModel: "beeftv::minimax-h3",
	})
	if h3.MaxClipSec != 15 || h3.PartCount != len(ir60.Shots) || len(h3.Parts) != len(ir60.Shots) {
		t.Fatalf("expected 1 part per shot (%d) for H3 clip, got max=%d parts=%d", len(ir60.Shots), h3.MaxClipSec, h3.PartCount)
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

	// 7) Run via op handler directly with JSON payload & natural aliases ("storyboard", "json")
	rawArgs, _ := json.Marshal(mediaCompileFactsArgs{FactIR: ir, OutputMode: "json"})
	res, err := runMediaCompileFacts(nil, rawArgs)
	if err != nil {
		t.Fatalf("runMediaCompileFacts failed: %v", err)
	}
	compiled := res.(CompileFactsResult)
	if compiled.OutputMode != FactOutputFactJSON || !strings.Contains(compiled.Text, `"visualStyle"`) {
		t.Fatalf("expected fact_json alias output, got mode=%s text=%s", compiled.OutputMode, compiled.Text)
	}
	sbAlias := compileMediaFactIR(ir, compileFactsOptions{OutputMode: "storyboard"})
	if sbAlias.OutputMode != FactOutputStoryboardTable || !strings.Contains(sbAlias.Text, "| 镜号 |") {
		t.Fatalf("expected storyboard alias to compile storyboard_table, got %+v", sbAlias)
	}

	// 8) Style DNA sequential numbering when audio DNA is empty (no jump from 3. to 5.)
	irSilent := ir
	irSilent.AudioFacts = MediaFactAudio{AudioObservable: false, BGM: "none"}
	dnaSilent := compileMediaFactIR(irSilent, compileFactsOptions{OutputMode: FactOutputStyleDNA, IncludeAudio: true, IncludeNegative: true})
	if strings.Contains(dnaSilent.Text, "5. 统一负向红线") || !strings.Contains(dnaSilent.Text, "4. 统一负向红线") {
		t.Fatalf("expected sequential 1..4 numbering when audio DNA is empty:\n%s", dnaSilent.Text)
	}

	// 9) Internal entity/location tokens (char_1, char_2, loc_1, antagonist_group) are humanized in non-JSON prompts without turning char_2 into 主角
	irWithTokens := ir
	irWithTokens.Entities = []MediaFactEntity{
		{ID: "char_1", Role: "protagonist", ApparentGender: "female", Appearance: "黑发道士"},
	}
	irWithTokens.Shots = []MediaFactShot{
		{Index: 1, StartSec: 0, EndSec: 5, ShotSize: "中景", CameraMovement: "环绕char_1跟拍", Action: "char_1在loc_1击退antagonist_group与char_2"},
	}
	fvClean := compileMediaFactIR(irWithTokens, compileFactsOptions{OutputMode: FactOutputFrameAndVideo, TargetModel: "beeftv::seedance-2.5"})
	if strings.Contains(fvClean.FramePrompt, "char_1") || strings.Contains(fvClean.FramePrompt, "char_2") || strings.Contains(fvClean.FramePrompt, "loc_1") || strings.Contains(fvClean.FramePrompt, "antagonist_group") {
		t.Fatalf("expected internal IR tokens humanized in framePrompt, got:\n%s", fvClean.FramePrompt)
	}
	if !strings.Contains(fvClean.FramePrompt, "主角在荒野草原与裂石台击退群像/对手与其他角色") {
		t.Fatalf("unexpected humanized action in framePrompt:\n%s", fvClean.FramePrompt)
	}
	if !strings.Contains(fvClean.VideoPrompt, "环绕主角跟拍") || strings.Contains(fvClean.VideoPrompt, "击退主角") {
		t.Fatalf("expected cameraMovement humanized and char_2 not mapped to 主角:\n%s", fvClean.VideoPrompt)
	}
}

func TestMergeChunkFactIRsDeduplicatesAndCapsBloat(t *testing.T) {
	ch1 := &MediaFactIR{
		StyleDNA: MediaFactStyleDNA{
			VisualStyle:    "3D玄幻动作",
			Lighting:       "阴天漫射光",
			CameraLanguage: "低角度跟拍",
		},
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "protagonist", ApparentGender: "unclear", Appearance: "道袍主角"},
			{ID: "antagonist_group", Role: "antagonist_group", ApparentGender: "non-human", Appearance: "暗色怪物群"},
		},
		AudioFacts: MediaFactAudio{
			AudioObservable: true,
			BGM:             "史诗管弦配乐",
			SFX:             []string{"低频轰鸣（0.0-1.0s）", "风声呼啸", "电弧噼啪", "撞击闷响", "碎石飞溅"},
		},
		Shots: []MediaFactShot{{Index: 1, StartSec: 0, EndSec: 10, Action: "开场滑铲"}},
	}
	ch2 := &MediaFactIR{
		StyleDNA: MediaFactStyleDNA{
			VisualStyle:    "3D玄幻动作，电影级CG写实渲染",
			Lighting:       "阴天漫射环境光配青蓝闪电与金色法阵自发光",
			CameraLanguage: "高速低角度环绕跟拍配合快速推拉",
		},
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "protagonist", ApparentGender: "female", Appearance: "黑发道袍女道士"},
			{ID: "char_2", Role: "antagonist_group", ApparentGender: "non-human", Appearance: "数十头暗色兽形怪物群"},
		},
		AudioFacts: MediaFactAudio{
			AudioObservable: true,
			BGM:             "史诗管弦配乐与铜管战鼓重音，营造紧张高潮",
			SFX:             []string{"低频轰鸣(0.0-1.0s)", "符纸翻飞", "法阵嗡鸣", "天雷劈落", "兽群嘶吼", "白光过载"},
		},
		Shots: []MediaFactShot{{Index: 1, StartSec: 0, EndSec: 10, Action: "召唤法阵"}},
	}
	merged := mergeChunkFactIRs([]mergedChunkInput{
		{offsetSec: 0, lengthSec: 10, ir: ch1},
		{offsetSec: 10, lengthSec: 10, ir: ch2},
	}, MediaFactMeta{DurationSec: 20, AnalyzedSec: 20, HasAudio: true})

	if len(merged.Entities) != 2 {
		t.Fatalf("expected 2 deduplicated entities (protagonist + antagonist_group), got %d: %+v", len(merged.Entities), merged.Entities)
	}
	if merged.Entities[0].ApparentGender != "female" {
		t.Fatalf("expected richer non-unclear gender promoted on merge, got %+v", merged.Entities[0])
	}
	if strings.Count(merged.AudioFacts.BGM, "史诗管弦") != 1 || strings.Contains(merged.StyleDNA.Lighting, "；阴天") {
		t.Fatalf("expected canonical non-concatenated BGM and Lighting, got bgm=%q lighting=%q", merged.AudioFacts.BGM, merged.StyleDNA.Lighting)
	}
	if len(merged.AudioFacts.SFX) > maxMergedFactSFX {
		t.Fatalf("expected SFX capped at %d, got %d: %v", maxMergedFactSFX, len(merged.AudioFacts.SFX), merged.AudioFacts.SFX)
	}
	for _, s := range merged.AudioFacts.SFX {
		if strings.Contains(s, "0.0-1.0s") {
			t.Fatalf("expected chunk-local timestamp stripped from SFX, got %q", s)
		}
	}
}

func TestMergeChunkFactIRsFourChunksPreservesProtagonistAndRemapsLocations(t *testing.T) {
	ch1 := &MediaFactIR{
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "protagonist", ApparentGender: "male", Appearance: "棕发年轻牙医，戴护目镜", CostumeAndProps: "白色牙医大褂与牙刷"},
			{ID: "char_2", Role: "antagonist_group", ApparentGender: "non-human", Appearance: "巨大棕色沙虫怪兽张开利齿巨口"},
		},
		Locations: []MediaFactLocation{
			{ID: "loc_1", Name: "荒漠峡谷（外景拍摄地）", Details: "黄色沙丘与岩石崖壁"},
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 10, LocationID: "loc_1", Action: "主角亮相"},
		},
	}
	ch2 := &MediaFactIR{
		Entities: []MediaFactEntity{
			// Later chunk wrongly downgrades protagonist to supporting and reuses char_1
			{ID: "char_1", Role: "supporting", ApparentGender: "male", Appearance: "棕发年轻牙医，戴透明护目镜", CostumeAndProps: "白色牙医大褂"},
			{ID: "char_2", Role: "antagonist_group", ApparentGender: "non-human", Appearance: "巨大棕色沙虫怪兽"},
		},
		Locations: []MediaFactLocation{
			{ID: "loc_1", Name: "荒漠峡谷", Details: "阳光照耀的黄色沙丘与岩石崖壁"},
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 10, LocationID: "loc_1", Action: "给巨兽刷牙"},
		},
	}
	ch3 := &MediaFactIR{
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "protagonist", ApparentGender: "male", Appearance: "none", CostumeAndProps: "白色牙医大褂与薄荷牙膏"},
			{ID: "char_3", Role: "supporting", ApparentGender: "female", Appearance: "黑发女助手手持托盘", CostumeAndProps: "蓝色护士服"},
		},
		Locations: []MediaFactLocation{
			{ID: "loc_2", Name: "牙科诊所室内", Details: "白色诊疗椅与冷光灯"},
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 10, LocationID: "loc_2", Action: "切回诊所"},
		},
	}
	ch4 := &MediaFactIR{
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "supporting", ApparentGender: "unclear", Appearance: "棕发年轻牙医，面带微笑", CostumeAndProps: "none"},
		},
		Locations: []MediaFactLocation{
			{ID: "loc_1", Name: "牙科诊所室内拍摄现场", Details: "明亮白色诊疗椅"},
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 10, LocationID: "loc_1", Action: "微笑结尾"},
		},
	}

	merged := mergeChunkFactIRs([]mergedChunkInput{
		{offsetSec: 0, lengthSec: 10, ir: ch1},
		{offsetSec: 10, lengthSec: 10, ir: ch2},
		{offsetSec: 20, lengthSec: 10, ir: ch3},
		{offsetSec: 30, lengthSec: 10, ir: ch4},
	}, MediaFactMeta{DurationSec: 40, AnalyzedSec: 40, HasAudio: true})

	if len(merged.Entities) != 3 {
		t.Fatalf("expected 3 unique entities (protagonist, sandworm, assistant), got %d: %+v", len(merged.Entities), merged.Entities)
	}
	if merged.Entities[0].ID != "char_1" || merged.Entities[0].Role != "protagonist" || merged.Entities[0].ApparentGender != "male" {
		t.Fatalf("expected protagonist protected with role=protagonist and gender=male, got %+v", merged.Entities[0])
	}
	if strings.EqualFold(merged.Entities[0].Appearance, "none") || strings.EqualFold(merged.Entities[0].CostumeAndProps, "none") {
		t.Fatalf("expected none tokens filtered, got %+v", merged.Entities[0])
	}
	if len(merged.Locations) != 2 {
		t.Fatalf("expected 2 deduplicated locations, got %d: %+v", len(merged.Locations), merged.Locations)
	}
	if merged.Locations[0].ID != "loc_1" || merged.Locations[1].ID != "loc_2" {
		t.Fatalf("expected canonical loc_1/loc_2 ids, got %+v", merged.Locations)
	}
	if merged.Shots[0].LocationID != "loc_1" || merged.Shots[1].LocationID != "loc_1" || merged.Shots[2].LocationID != "loc_2" || merged.Shots[3].LocationID != "loc_2" {
		t.Fatalf("expected shot locationIds remapped to canonical ids, got %+v", merged.Shots)
	}

	prompt := compileHappyWanReplacePrompt(merged, compileFactsOptions{ReplacementSubject: "@图片1"}, false)
	if !strings.Contains(prompt, "若目标图换装则同步替换，若保留同款穿搭则沿用原服装") {
		t.Fatalf("expected flexible costume wording in HappyWan replace prompt, got:\n%s", prompt)
	}
	if strings.Contains(prompt, "none") {
		t.Fatalf("expected no raw 'none' token in HappyWan replace prompt, got:\n%s", prompt)
	}
}

func TestMergeChunkFactIRsNegativeMergeGuards(t *testing.T) {
	ch1 := &MediaFactIR{
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "protagonist", ApparentGender: "male", Appearance: "棕发年轻牙医", CostumeAndProps: "白大褂"},
			{ID: "char_2", Role: "supporting", ApparentGender: "male", Appearance: "戴黑帽的摄影师", CostumeAndProps: "黑色冲锋衣"},
		},
		Locations: []MediaFactLocation{
			{ID: "loc_1", Name: "房间", Details: "木质地板与书桌"},
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 5, LocationID: "loc_1", Action: "室内准备"},
		},
	}
	ch2 := &MediaFactIR{
		Entities: []MediaFactEntity{
			// Conflicting gender on singular protagonist must still merge deterministically
			{ID: "char_1", Role: "protagonist", ApparentGender: "female", Appearance: "棕发年轻牙医特写", CostumeAndProps: "白大褂与护目镜"},
			// Distinct supporting character reusing chunk-local char_1 must NOT collapse into protagonist
			{ID: "char_1", Role: "supporting", ApparentGender: "male", Appearance: "红衣场记举场记板", CostumeAndProps: "黄色安全帽"},
		},
		Locations: []MediaFactLocation{
			// "房间外" must NOT merge into "房间" via naive substring match
			{ID: "loc_1", Name: "房间外", Details: "大雨中的街道"},
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 5, LocationID: "loc_99", Action: "未登记场景"},
		},
	}
	merged := mergeChunkFactIRs([]mergedChunkInput{
		{offsetSec: 0, lengthSec: 5, ir: ch1},
		{offsetSec: 5, lengthSec: 5, ir: ch2},
	}, MediaFactMeta{DurationSec: 10, AnalyzedSec: 10, HasAudio: true})

	if len(merged.Entities) != 3 {
		t.Fatalf("expected 3 entities (protagonist merged despite gender conflict, distinct supporting char_1 kept), got %d: %+v", len(merged.Entities), merged.Entities)
	}
	if len(merged.Locations) != 2 {
		t.Fatalf("expected 2 distinct locations (房间 vs 房间外), got %d: %+v", len(merged.Locations), merged.Locations)
	}
	if merged.Shots[1].LocationID != "" {
		t.Fatalf("expected unknown locationId loc_99 cleared instead of blind fallback to loc_1, got %q", merged.Shots[1].LocationID)
	}

	// humanizeFactIRShots must clean entities even when Shots is empty
	noShots := humanizeFactIRShots(MediaFactIR{
		Entities: []MediaFactEntity{{ID: "char_1", Role: "protagonist", Appearance: "char_1微笑", CostumeAndProps: "none"}},
	})
	if strings.Contains(noShots.Entities[0].Appearance, "char_1") || noShots.Entities[0].CostumeAndProps != "" {
		t.Fatalf("expected entity fields cleaned even with 0 shots, got %+v", noShots.Entities[0])
	}
}

func TestPhase2DialectsWhisperAlignmentAndMultiShotMerge(t *testing.T) {
	if got := maxSingleClipSecondsForFamily("minimax-h3"); got != 15 {
		t.Fatalf("minimax-h3 maxSingleClipSeconds = %d, want 15", got)
	}

	// Verify chunk-local char_N remapping and cleaning across the 5 new shot fields.
	ch1 := &MediaFactIR{
		Entities: []MediaFactEntity{{ID: "char_1", Role: "protagonist", ApparentGender: "female", Appearance: "黑发女侠", CostumeAndProps: "蓝袍"}},
		Shots: []MediaFactShot{{
			Index: 1, StartSec: 0, EndSec: 2, ShotSize: "中景",
			CameraAngle: "低机位仰拍广角", CameraMovement: "快推",
			Blocking: "char_1在画面左侧面向右", StartPose: "char_1半蹲蓄力",
			Action: "char_1冲向祭坛", EndPose: "char_1单手抓柱",
			Dialogue: "快退开！", VFX: "none", AudioCue: "脚步急停",
		}},
	}
	ch2 := &MediaFactIR{
		Entities: []MediaFactEntity{{ID: "char_1", Role: "protagonist", ApparentGender: "female", Appearance: "黑发女侠", CostumeAndProps: "蓝袍"}},
		Shots: []MediaFactShot{{
			Index: 1, StartSec: 0, EndSec: 3, ShotSize: "特写",
			CameraAngle: "平视长焦", CameraMovement: "固定",
			Blocking: "char_1居中面向镜头", StartPose: "char_1抬头",
			Action: "char_1拔出青玉核", EndPose: "char_1紧握青玉核",
			Dialogue: "none", VFX: "青光闪烁", AudioCue: "嗡鸣",
		}},
	}
	merged := mergeChunkFactIRs([]mergedChunkInput{
		{offsetSec: 0, lengthSec: 2, ir: ch1},
		{offsetSec: 2, lengthSec: 3, ir: ch2},
	}, MediaFactMeta{DurationSec: 5, AnalyzedSec: 5, HasAudio: true})

	if merged.Shots[1].Dialogue != "" {
		t.Fatalf("expected 'none' cleaned on Dialogue, got %q", merged.Shots[1].Dialogue)
	}
	// Apply timestamped Whisper segments (250ms–1800ms overlaps shot 1, 2300ms–4200ms overlaps shot 2,
	// 5500ms lies past maxEndMs=5000 and must be dropped).
	applyTranscriptSegmentsToFactIR([]transcription.Segment{
		{StartMs: 250, EndMs: 1800, Text: "快退开，机关开了！"},
		{StartMs: 2300, EndMs: 4200, Text: "拿到核心了。"},
		{StartMs: 5500, EndMs: 7000, Text: "这段超出窗口不能泄露！"},
	}, "zh", 5000, &merged)
	if merged.Shots[0].Dialogue != "快退开，机关开了！" || merged.Shots[1].Dialogue != "拿到核心了。" {
		t.Fatalf("unexpected Whisper shot alignment: s1=%q s2=%q", merged.Shots[0].Dialogue, merged.Shots[1].Dialogue)
	}
	if strings.Contains(merged.AudioFacts.VerbatimOrSummarySpeech, "超出窗口") {
		t.Fatalf("Whisper leaked post-window dialogue into AudioFacts: %q", merged.AudioFacts.VerbatimOrSummarySpeech)
	}

	// Merge both fast shots into one 0..5s storyboard window without losing shot 2.
	humanized := humanizeFactIRShots(merged)
	winShot, ok := mergeFactShotsForWindow(humanized.Shots, 0, 5)
	if !ok {
		t.Fatal("expected mergeFactShotsForWindow match")
	}
	if !strings.Contains(winShot.Action, "冲向祭坛") || !strings.Contains(winShot.Action, "拔出青玉核") {
		t.Fatalf("multi-shot merge dropped sub-beat: %q", winShot.Action)
	}
	if !strings.Contains(winShot.CameraAngle, "低机位仰拍广角") || !strings.Contains(winShot.CameraAngle, "平视长焦") {
		t.Fatalf("multi-shot merge dropped angle change: %q", winShot.CameraAngle)
	}
	if winShot.StartPose != "主角半蹲蓄力" || winShot.EndPose != "主角紧握青玉核" {
		t.Fatalf("expected humanized start/end poses, got start=%q end=%q", winShot.StartPose, winShot.EndPose)
	}

	// Jitter regression: row [2.0, 4.0] with 150ms overlap on shot 1 [0, 2.15] maps only to shot 2 [2.15, 4.0].
	jitterShots := []MediaFactShot{
		{Index: 1, StartSec: 0, EndSec: 2.15, ShotSize: "中景", CameraAngle: "仰拍", Action: "第一镜"},
		{Index: 2, StartSec: 2.15, EndSec: 4.0, ShotSize: "特写", CameraAngle: "平视", Action: "第二镜"},
	}
	jShot, jOk := mergeFactShotsForWindow(jitterShots, 2.0, 4.0)
	if !jOk || jShot.Index != 2 || strings.Contains(jShot.Action, "第一镜") {
		t.Fatalf("jitter boundary merged adjacent shot: ok=%v shot=%+v", jOk, jShot)
	}

	// Verify H3 5-part dialect compiles 1 part per shot (no multi-shot window merging),
	// and preserveComposition auto-upgrades default empty outputMode to frame_and_video.
	compiled := compileMediaFactIR(merged, compileFactsOptions{
		OutputMode:          "",
		TargetModel:         "beeftv::minimax-h3-beeftv",
		IncludeNegative:     true,
		IncludeAudio:        true,
		PreserveComposition: true,
		ReplacementSubject:  "青袍剑客",
	})
	if compiled.OutputMode != FactOutputFrameAndVideo {
		t.Fatalf("expected preserveComposition to upgrade outputMode to frame_and_video, got %q", compiled.OutputMode)
	}
	if compiled.MaxClipSec != 15 {
		t.Fatalf("expected compiled MaxClipSec=15 for minimax-h3, got %d", compiled.MaxClipSec)
	}
	if compiled.PartCount != 2 || len(compiled.Parts) != 2 {
		t.Fatalf("expected H3 single-shot output (2 parts), got %d", compiled.PartCount)
	}
	if strings.Contains(compiled.Parts[0].Prompt, "拔出青玉核") || strings.Contains(compiled.Parts[1].Prompt, "冲向祭坛") {
		t.Fatalf("H3 parts leaked cross-shot actions:\nP1=%s\nP2=%s", compiled.Parts[0].Prompt, compiled.Parts[1].Prompt)
	}
	for _, want := range []string{"图1严格复刻参考原片关键帧的机位角度", "若接入更多参考图（如母图首帧、角色卡或纯空景场景卡）", "低机位仰拍广角", "左右站位与朝向：", "起幅姿态：", "青袍剑客"} {
		if !strings.Contains(compiled.FramePrompt, want) {
			t.Fatalf("composition-locked frame prompt missing %q:\n%s", want, compiled.FramePrompt)
		}
	}
	for _, want := range []string{
		"For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.",
		"integrated_multimodal_description: [Shot 1]",
		"Continuity handoff:",
		"Speaker (S1) says: <d>[Chinese] 快退开，机关开了！</d>",
		"Speaker (S1) says: <d>[Chinese] 拿到核心了。</d>",
		"overall_soundscape:",
		"non_diegetic_music: N/A",
	} {
		if !strings.Contains(compiled.VideoPrompt, want) {
			t.Fatalf("H3 official base-en dialect prompt missing %q:\n%s", want, compiled.VideoPrompt)
		}
	}
	if strings.Contains(strings.ToLower(compiled.VideoPrompt), "no background music") {
		t.Fatalf("H3 prompt must NOT emit pink-elephant 'no background music' prose:\n%s", compiled.VideoPrompt)
	}
	if strings.Contains(compiled.Parts[0].Prompt, "Starting pose:") {
		t.Fatalf("H3 prompt duplicated StartPose in Subject & Staging:\n%s", compiled.Parts[0].Prompt)
	}

	// Empty replacementSubject with preserveComposition must NOT emit placeholder or erase-original negative.
	noReplace := compileMediaFactIR(merged, compileFactsOptions{
		OutputMode:          FactOutputFrameAndVideo,
		TargetModel:         "beeftv::minimax-h3-beeftv",
		IncludeNegative:     true,
		PreserveComposition: true,
	})
	if strings.Contains(noReplace.FramePrompt, "目标主角主体卡") || strings.Contains(noReplace.FramePrompt, "彻底清除原片旧人物外貌") {
		t.Fatalf("empty replacementSubject emitted placeholder/erase clause:\n%s", noReplace.FramePrompt)
	}

	// Single 20s long take on H3 (maxClipSec=15) splits into two <=15s sub-parts.
	longTake := compileMediaFactIR(MediaFactIR{
		MediaMeta: MediaFactMeta{DurationSec: 20, AnalyzedSec: 20},
		Shots:     []MediaFactShot{{Index: 1, StartSec: 0, EndSec: 20, Action: "长镜推进"}},
	}, compileFactsOptions{OutputMode: FactOutputVideoPrompt, TargetModel: "beeftv::minimax-h3-beeftv"})
	if len(longTake.Parts) != 2 || longTake.Parts[0].EndSec-longTake.Parts[0].StartSec > 15 || longTake.Parts[1].EndSec-longTake.Parts[1].StartSec > 15 {
		t.Fatalf("expected 20s H3 shot split into 2 <=15s sub-parts, got %+v", longTake.Parts)
	}

	// Verify resolveMediaCheckOptions accepts fast-cut threshold 0.08 (shared with mediatools.MinVideoShotThreshold).
	thresh08 := 0.08
	opts08, err := resolveMediaCheckOptions("media.check", mediaArgs{DetectScenes: true, SceneThreshold: &thresh08})
	if err != nil || opts08.sceneThreshold != 0.08 {
		t.Fatalf("expected media.check to accept sceneThreshold=0.08, got opts=%+v err=%v", opts08, err)
	}
}

func TestH3Ref2VAAndAudioHygiene(t *testing.T) {
	ir := MediaFactIR{
		MediaMeta: MediaFactMeta{DurationSec: 30, AnalyzedSec: 30, HasAudio: true},
		StyleDNA: MediaFactStyleDNA{
			VisualStyle:  "dark wuxia clockwork cinematography",
			ColorPalette: "crimson and emerald",
			Lighting:     "nighttime interior lantern glow",
		},
		Locations: []MediaFactLocation{
			{ID: "loc_1", Name: "玄铁古阁", Details: "wet stone floor, giant bronze gears, crimson hanging lanterns"},
		},
		AudioFacts: MediaFactAudio{
			BGM: "",
		},
		Shots: []MediaFactShot{
			{Index: 1, StartSec: 0, EndSec: 6, LocationID: "loc_1", ShotSize: "MCU", CameraAngle: "eye level", CameraMovement: "Push In", Blocking: "主角 center", Action: "主角 grips glowing emerald core", AudioCue: "metallic hum"},
			{Index: 2, StartSec: 6, EndSec: 15, LocationID: "loc_1", ShotSize: "WS", CameraAngle: "low angle", CameraMovement: "Tracking Shot", Blocking: "主角 left", Action: "主角 dodges bronze claw", AudioCue: "heavy clang"},
			{Index: 3, StartSec: 15, EndSec: 30, LocationID: "loc_1", ShotSize: "MS", CameraAngle: "eye level", CameraMovement: "Static Shot", Blocking: "主角 right", Action: "主角 draws blade", Dialogue: "Hold the line!", AudioCue: "steel ring"},
		},
	}

	// Ref2VA 6-section mode: video_prompt + preserveComposition=false + explicit replacementSubject.
	ref := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:          FactOutputVideoPrompt,
		TargetModel:         "beeftv::minimax-h3-beeftv",
		IncludeAudio:        true,
		IncludeNegative:     true,
		PreserveComposition: false,
		ReplacementSubject:  "玄衣女侠",
	})
	if ref.PartCount != 3 || len(ref.Parts) != 3 {
		t.Fatalf("expected 3 x <=14.8s Ref2VA windows for 30s video, got %d (%+v)", ref.PartCount, ref.Parts)
	}
	for _, want := range []string{
		"subject_definitions:",
		"<Subject 1> is 玄衣女侠 in <Picture 1>",
		"<Video 1>",
		"summary:\n[video editing + reference generation]",
		"retention_analysis:",
		"fully_preserved",
		"partially_preserved",
		"detailed_description:",
		"[Shot 1]",
		"[Shot 2] At 00:06.000, the camera cuts to",
		"overall_soundscape:",
		"No human voices, no speech, no whispering, no dialogue.",
		"non_diegetic_music:\nN/A",
	} {
		if !strings.Contains(ref.Parts[0].Prompt, want) {
			t.Fatalf("Ref2VA window 1 missing %q:\n%s", want, ref.Parts[0].Prompt)
		}
	}
	if strings.Contains(ref.Parts[0].Prompt, "<Picture 2>") {
		t.Fatalf("Ref2VA must NOT fabricate <Picture 2> from ir.Locations:\n%s", ref.Parts[0].Prompt)
	}
	lastPart := ref.Parts[len(ref.Parts)-1]
	if !strings.Contains(lastPart.Prompt, "<Subject 1> (S1) says: <d>[English] Hold the line!</d>") {
		t.Fatalf("Ref2VA final window missing verbatim dialogue:\n%s", lastPart.Prompt)
	}
	if strings.Contains(lastPart.Prompt, "No human voices, no speech") {
		t.Fatalf("Ref2VA window with dialogue must NOT ban human voices:\n%s", lastPart.Prompt)
	}
	if strings.Contains(strings.ToLower(ref.Text), "no background music") {
		t.Fatalf("Ref2VA prompt must NOT contain pink-elephant 'no background music':\n%s", ref.Text)
	}

	// Multi-part compiles force non_diegetic_music: N/A even when IR contains BGM,
	// while a single-clip single-shot H3 compile preserves concrete BGM.
	irBGM := ir
	irBGM.AudioFacts.BGM = "tense low taiko drums and bowed erhu"
	bgmMulti := compileMediaFactIR(irBGM, compileFactsOptions{
		OutputMode:      FactOutputVideoPrompt,
		TargetModel:     "beeftv::minimax-h3-beeftv",
		IncludeAudio:    true,
		IncludeNegative: true,
	})
	if !strings.Contains(bgmMulti.Parts[0].Prompt, "non_diegetic_music: N/A") {
		t.Fatalf("expected multi-shot H3 compile to force non_diegetic_music: N/A:\n%s", bgmMulti.Parts[0].Prompt)
	}
	irSingleBGM := MediaFactIR{
		MediaMeta:  MediaFactMeta{DurationSec: 8, AnalyzedSec: 8, HasAudio: true},
		AudioFacts: MediaFactAudio{BGM: "tense low taiko drums and bowed erhu"},
		Shots:      []MediaFactShot{{Index: 1, StartSec: 0, EndSec: 8, Action: "hero walks forward"}},
	}
	bgmRes := compileMediaFactIR(irSingleBGM, compileFactsOptions{
		OutputMode:      FactOutputVideoPrompt,
		TargetModel:     "beeftv::minimax-h3-beeftv",
		IncludeAudio:    true,
		IncludeNegative: true,
	})
	if !strings.Contains(bgmRes.Parts[0].Prompt, "non_diegetic_music: tense low taiko drums and bowed erhu") {
		t.Fatalf("expected explicit BGM on single-clip H3:\n%s", bgmRes.Parts[0].Prompt)
	}
	// Pure T2VA (video_prompt, no preserveComposition, no replacementSubject) omits Part One alignment line.
	if strings.Contains(bgmRes.Parts[0].Prompt, "For the target video, at 0.00 seconds") {
		t.Fatalf("T2VA prompt must omit I2VA Part One alignment line:\n%s", bgmRes.Parts[0].Prompt)
	}
	// Silent I2VA shot emits Fixed landmarks & setting, closed-lips guardrail, and voice ban in soundscape.
	silentI2VA := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:          FactOutputFrameAndVideo,
		TargetModel:         "beeftv::minimax-h3-beeftv",
		IncludeAudio:        true,
		IncludeNegative:     true,
		PreserveComposition: true,
		ReplacementSubject:  "玄衣女侠",
	})
	for _, want := range []string{
		"Fixed landmarks & setting:",
		"Lips remain closed; no words are spoken.",
		"No human voices, no speech, no whispering, no dialogue.",
		"non_diegetic_music: N/A",
	} {
		if !strings.Contains(silentI2VA.Parts[0].Prompt, want) {
			t.Fatalf("silent I2VA prompt missing %q:\n%s", want, silentI2VA.Parts[0].Prompt)
		}
	}
}
