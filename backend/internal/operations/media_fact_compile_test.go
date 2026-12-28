package operations

import (
	"strings"
	"testing"
)

func sampleFactIRForCompileTests() MediaFactIR {
	return MediaFactIR{
		Version: 1,
		MediaMeta: MediaFactMeta{
			DurationSec: 22,
			AnalyzedSec: 22,
			HasAudio:    true,
		},
		StyleDNA: MediaFactStyleDNA{
			VisualStyle:    "Pixar-style 3D animation, 皮克斯风格细腻光影",
			ColorPalette:   "Disney warm golden tones",
			Lighting:       "软逆光与侧轮廓光",
			CameraLanguage: "低角度缓推，跟随运动",
			PacingProfile:  "前慢后快",
		},
		Entities: []MediaFactEntity{
			{
				ID:              "char_1",
				Role:            "protagonist",
				ApparentGender:  "male",
				Appearance:      "毛绒白色羊驼",
				CostumeAndProps: "无服饰，带 DreamWorks 风格夸张表情",
			},
			{
				ID:              "char_2",
				Role:            "supporting",
				ApparentGender:  "female",
				Appearance:      "穿红裙的旅人",
				CostumeAndProps: "手提吉卜力风旧皮箱",
			},
		},
		Locations: []MediaFactLocation{
			{
				ID:      "loc_1",
				Name:    "高原铁丝网草地",
				Details: "Studio Ghibli 风格蓝天白云与木桩围栏",
			},
		},
		AudioFacts: MediaFactAudio{
			AudioObservable:         true,
			HasSpeech:               true,
			SpeechLanguage:          "en",
			VerbatimOrSummarySpeech: "Watch out for the fence!",
			VoiceProfile:            "急促男声",
			SFX:                     []string{"脚步声", "电流滋啦声"},
			BGM:                     "无",
		},
		Shots: []MediaFactShot{
			{
				Index:          1,
				StartSec:       0,
				EndSec:         8.4,
				LocationID:     "loc_1",
				ShotSize:       "中景",
				CameraMovement: "缓推",
				Action:         "主角沿着围栏谨慎靠近浆果",
				AudioCue:       "轻缓脚步声",
			},
			{
				Index:          2,
				StartSec:       8.4,
				EndSec:         22,
				LocationID:     "loc_1",
				ShotSize:       "全景",
				CameraMovement: "横摇跟拍",
				Action:         "主角伸嘴碰到铁丝网被弹飞",
				AudioCue:       "电流滋啦声与喜剧滑落音",
			},
		},
	}
}

func TestCompileMediaFactIRSanitizesStudioTrademarksOnlyInCompiledOutputs(t *testing.T) {
	ir := sampleFactIRForCompileTests()

	rawJSON := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:  FactOutputFactJSON,
		TargetModel: "seedance-2.5",
	})
	if !strings.Contains(rawJSON.Text, "Pixar") || !strings.Contains(rawJSON.Text, "皮克斯") {
		t.Fatalf("fact_json output must preserve raw source facts without sanitizing, got: %s", rawJSON.Text)
	}

	for _, mode := range []string{FactOutputVideoPrompt, FactOutputStyleDNA, FactOutputStoryboardTable, FactOutputFrameAndVideo} {
		res := compileMediaFactIR(ir, compileFactsOptions{
			OutputMode:         mode,
			TargetModel:        "seedance-2.5",
			IncludeAudio:       true,
			IncludeNegative:    true,
			SeparateLocks:      true,
			ReplacementSubject: "吉卜力风格小狐狸，带 Pixar 质感",
		})
		for _, forbidden := range []string{"Pixar", "Disney", "DreamWorks", "Studio Ghibli", "皮克斯", "迪士尼", "梦工厂", "吉卜力"} {
			if strings.Contains(strings.ToLower(res.Text), strings.ToLower(forbidden)) {
				t.Fatalf("mode=%s leaked studio trademark %q in output:\n%s", mode, forbidden, res.Text)
			}
		}
	}
}

func TestCompileMediaFactIRSeedance25ReplacementKeepsIntegerSeconds(t *testing.T) {
	ir := sampleFactIRForCompileTests()
	res := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "beeftv::seedance-2.5-flash",
		IncludeAudio:       true,
		IncludeNegative:    true,
		SeparateLocks:      true,
		ReplacementSubject: "穿玄铁甲的赛博朋克猫武士，置身霓虹雨夜古巷",
	})
	if res.TargetFamily != "seedance-2.5" {
		t.Fatalf("expected targetFamily=seedance-2.5, got %q", res.TargetFamily)
	}
	if res.PartCount != 1 || len(res.Parts) != 1 {
		t.Fatalf("expected single 22s part for seedance-2.5, got partCount=%d", res.PartCount)
	}
	prompt := res.Parts[0].Prompt
	if !strings.Contains(prompt, "【全能参考替换指令】") || !strings.Contains(prompt, "@视频1") {
		t.Fatalf("expected Seedance 2.5 replacement header referencing @视频1, got:\n%s", prompt)
	}
	if strings.Contains(prompt, "【主角锁定】毛绒白色羊驼") || strings.Contains(prompt, "【场景锁定】高原铁丝网草地") {
		t.Fatalf("replacement header must not lock original entities/locations verbatim, got:\n%s", prompt)
	}
	if !strings.Contains(prompt, "穿玄铁甲的赛博朋克猫武士") {
		t.Fatalf("expected replacement subject injected into shots/header, got:\n%s", prompt)
	}
	if !strings.Contains(prompt, "0-8s：") || !strings.Contains(prompt, "8-22s：") {
		t.Fatalf("expected integer-second shot beats, got:\n%s", prompt)
	}
	if hasDecimalTimelineMarker(prompt) {
		t.Fatalf("Seedance 2.5 compiled prompt must not contain decimal timeline markers:\n%s", prompt)
	}
}

func TestCompileMediaFactIRHappyWanWorldSwapVsElementSwap(t *testing.T) {
	ir := sampleFactIRForCompileTests()

	elementSwap := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "beeftv::happywan",
		IncludeAudio:       true,
		IncludeNegative:    true,
		ReplacementSubject: "一只穿道袍的橘猫武士",
	})
	if !strings.Contains(elementSwap.Text, "只换角色不换动作") || !strings.Contains(elementSwap.Text, "锁定环境、背景群像与特效") {
		t.Fatalf("single-hero replacement must keep 4-part replace_element prompt, got:\n%s", elementSwap.Text)
	}

	worldSwap := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "beeftv::happywan",
		IncludeAudio:       true,
		IncludeNegative:    true,
		ReplacementSubject: "把主角和场景整体替换为赛博雨夜古风机关阁世界观",
	})
	if !strings.Contains(worldSwap.Text, "reference_to_video") || !strings.Contains(worldSwap.Text, "彻底清除原片视觉残留") || !strings.Contains(worldSwap.Text, "高原铁丝网草地") {
		t.Fatalf("world/scene replacement must emit world-swap reference_to_video prompt purging original landmarks, got:\n%s", worldSwap.Text)
	}
	if strings.Contains(worldSwap.Text, "锁定环境、背景群像与特效") {
		t.Fatalf("world-swap prompt must not instruct locking original background, got:\n%s", worldSwap.Text)
	}

	// False-positive regression guards: retention phrasing and costume adjectives stay replace_element.
	for _, subj := range []string{
		"保留原场景不变，只把主角换成穿古风汉服的少女",
		"戴赛博墨镜的橘猫",
		"穿民国旗袍的歌手",
	} {
		out := compileMediaFactIR(ir, compileFactsOptions{
			OutputMode:         FactOutputVideoPrompt,
			TargetModel:        "beeftv::happywan",
			ReplacementSubject: subj,
		})
		if !strings.Contains(out.Text, "只换角色不换动作") {
			t.Fatalf("expected replace_element for %q, got:\n%s", subj, out.Text)
		}
	}

	// PreserveComposition / frame_and_video mode must NOT emit @视频1 header for Seedance 2.5.
	firstFrame := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:          FactOutputVideoPrompt,
		TargetModel:         "beeftv::seedance-2.5",
		PreserveComposition: true,
		ReplacementSubject:  "玄衣女侠与雨夜古阁",
	})
	if strings.Contains(firstFrame.VideoPrompt, "参考 @视频1") {
		t.Fatalf("preserveComposition mode must not claim @视频1 reference in Seedance 2.5 output, got:\n%s", firstFrame.VideoPrompt)
	}
}

func TestReplacementSubjectSettingSplitAndLandmarkScrub(t *testing.T) {
	ir := MediaFactIR{
		MediaMeta: MediaFactMeta{DurationSec: 23, AnalyzedSec: 23},
		StyleDNA: MediaFactStyleDNA{
			VisualStyle:    "电影实拍",
			Lighting:       "黄昏阴云柔和天光",
			CameraLanguage: "手持近景对切",
		},
		Entities: []MediaFactEntity{
			{ID: "char_1", Role: "protagonist", ApparentGender: "male", Appearance: "短发年轻男子", CostumeAndProps: "深色夹克"},
		},
		Locations: []MediaFactLocation{
			{ID: "loc_1", Name: "天台铁桥", Details: "湿润金属护栏"},
		},
		Shots: []MediaFactShot{
			{StartSec: 0, EndSec: 11, ShotSize: "中景", CameraMovement: "固定机位微晃", Action: "主角在天台铁桥上面对年轻女性低声解释"},
			{StartSec: 11, EndSec: 23, ShotSize: "特写", CameraMovement: "缓推", Action: "主角垂眼片刻后抬头凝视对方"},
		},
	}

	// 1. Single combined string: hero is cleanly separated from setting, and old landmark is scrubbed.
	combinedSeedance := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "beeftv::seedance-2.5",
		IncludeAudio:       true,
		IncludeNegative:    true,
		ReplacementSubject: "穿玄铁甲的赛博侠客与雨夜古阁场景",
	})
	if !strings.Contains(combinedSeedance.Text, "穿玄铁甲的赛博侠客在雨夜古阁面对年轻女性低声解释") {
		t.Fatalf("expected clean hero+setting rewrite without grammar clash, got:\n%s", combinedSeedance.Text)
	}
	if strings.Contains(combinedSeedance.Text, "与雨夜古阁场景在天台铁桥") || strings.Contains(combinedSeedance.Text, "天台铁桥") {
		t.Fatalf("old landmark or raw combined string leaked into shot line:\n%s", combinedSeedance.Text)
	}

	// 2. Explicit separate replacementSubject + replacementSetting.
	explicit := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "beeftv::happywan",
		IncludeAudio:       true,
		IncludeNegative:    true,
		ReplacementSubject: "穿玄铁甲的赛博侠客",
		ReplacementSetting: "雨夜古阁",
	})
	if !strings.Contains(explicit.Text, "reference_to_video") || !strings.Contains(explicit.Text, "天台铁桥") {
		t.Fatalf("explicit replacementSetting must trigger HappyWan world-swap and name old landmark to purge, got:\n%s", explicit.Text)
	}

	explicitSeedance := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "beeftv::seedance-2.5",
		IncludeAudio:       true,
		IncludeNegative:    true,
		ReplacementSubject: "穿玄铁甲的赛博侠客",
		ReplacementSetting: "雨夜古阁",
	})
	if !strings.Contains(explicitSeedance.Text, "穿玄铁甲的赛博侠客在雨夜古阁面对年轻女性低声解释") {
		t.Fatalf("expected explicit split to rewrite shot cleanly, got:\n%s", explicitSeedance.Text)
	}

	// 3. Retention phrasing keeps worldSwap=false and preserves old landmark.
	retained := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "beeftv::seedance-2.5",
		ReplacementSubject: "橘猫武士，保留原场景不变",
	})
	if !strings.Contains(retained.Text, "天台铁桥") {
		t.Fatalf("retention phrasing must preserve original landmark, got:\n%s", retained.Text)
	}

	// 4. Style-only replacementSetting must NOT overwrite physical landmark words in shots.
	styleOnly := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "beeftv::seedance-2.5",
		ReplacementSubject: "穿玄铁甲的赛博侠客",
		ReplacementSetting: "水彩画风",
	})
	if strings.Contains(styleOnly.Text, "在水彩画风面对") {
		t.Fatalf("style-only setting must not replace physical landmark phrase, got:\n%s", styleOnly.Text)
	}
	if !strings.Contains(styleOnly.Text, "天台铁桥") {
		t.Fatalf("style-only setting must preserve original physical landmark in shot prose, got:\n%s", styleOnly.Text)
	}

	// 5. H3 explicit replacementSetting enters Ref2VA even when replacementSubject is empty.
	h3SettingOnly := compileMediaFactIR(ir, compileFactsOptions{
		OutputMode:         FactOutputVideoPrompt,
		TargetModel:        "beeftv::minimax-h3-beeftv",
		IncludeAudio:       true,
		IncludeNegative:    true,
		ReplacementSetting: "雨夜古阁",
	})
	if !strings.Contains(h3SettingOnly.Text, "<Video 1>") {
		t.Fatalf("H3 explicit replacementSetting must enter Ref2VA mode, got:\n%s", h3SettingOnly.Text)
	}
}
