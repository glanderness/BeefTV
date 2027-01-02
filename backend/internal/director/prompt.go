package director

import (
	"fmt"
	"strings"
)

type CompiledPrompts struct {
	HeroFramePrompt   string `json:"heroFramePrompt"`
	VideoMotionPrompt string `json:"videoMotionPrompt"`
}

var shotSizeLabels = map[string]string{
	"extreme_wide":     "大远景",
	"wide":             "全景",
	"full":             "全身景",
	"medium":           "中景",
	"medium_close":     "中近景",
	"close_up":         "特写",
	"extreme_close_up": "大特写",
}

var angleLabels = map[string]string{
	"eye_level":      "平视机位",
	"low_angle":      "低角度仰拍",
	"high_angle":     "高角度俯拍",
	"over_shoulder":  "过肩镜头",
	"dutch":          "荷兰倾斜构图",
	"bird_eye":       "顶视俯拍",
	"rear_chase":     "背后追焦",
	"low_side_track": "低角度侧跟",
}

var moveLabels = map[string]string{
	"static":          "固定机位稳拍",
	"dolly_in":        "镜头缓缓推近",
	"dolly_out":       "镜头缓缓拉远",
	"truck_left":      "镜头向左横移跟拍",
	"truck_right":     "镜头向右横移跟拍",
	"orbit_left":      "镜头向左环绕摇移",
	"orbit_right":     "镜头向右环绕摇移",
	"orbit_180":       "镜头 180 度环绕切换视角",
	"orbit_360":       "镜头 360 度完整环绕主体",
	"crane_up":        "镜头平稳升起揭示空间",
	"crane_down":      "镜头由高处缓缓降落聚焦主体",
	"handheld":        "轻度纪实手持呼吸感",
	"push_to_closeup": "从当前景别推近至人物特写",
	"rear_chase":      "背后贴身追逐跟拍",
	"low_side_track":  "低角度侧面平行跟跑",
	"dolly_zoom":      "希区柯克式滑动变焦（推拉与焦距反向锁定主体占比）",
	"whip_pan":        "高速甩镜横扫切入目标",
	"fpv_dive":        "高空俯冲贴近穿越运镜",
}

var poseLabels = map[string]string{
	"stand":        "自然站立",
	"walk":         "自然行走",
	"run":          "奔跑向前",
	"sit":          "坐姿",
	"squat":        "蹲下观察",
	"kneel":        "单膝或双膝跪地",
	"lean":         "微倚靠",
	"look_back":    "回头张望",
	"talk":         "面向对方交谈",
	"argue":        "情绪激动争执",
	"reach":        "伸手触碰或递物",
	"hold_cup":     "手持杯子",
	"phone":        "低头看手机或接听电话",
	"arms_crossed": "双臂交叉胸前",
	"hands_hips":   "双手叉腰",
	"bow":          "微微鞠躬致意",
	"wave":         "抬手挥手示意",
	"fight_guard":  "格斗戒备起手势",
	"punch":        "出拳动作",
	"kick":         "踢腿动作",
	"push":         "双手推开动作",
	"collapse":     "瘫倒或跌落地面",
}

var templateLabels = map[string]string{
	"empty_studio":   "简约摄影棚空间",
	"living_room":    "现代室内客厅",
	"street_alley":   "城市街巷空间",
	"cafe_interior":  "温馨咖啡馆室内",
	"corridor":       "纵深走廊通道",
	"rooftop_plaza":  "开阔天台广场",
	"city_crosswalk": "都市街头十字路口",
}

var colorTagLabels = map[string]string{
	"red":     "红色",
	"blue":    "蓝色",
	"amber":   "黄色",
	"emerald": "绿色",
	"violet":  "紫色",
	"slate":   "灰白色",
}

// BuildShotPrompts builds matched two-step prompts for a single shot.
func BuildShotPrompts(spec DirectorStageSpec, shotID string) CompiledPrompts {
	return buildPrompts(spec, shotID, false)
}

// BuildSequencePrompts builds matched two-step prompts covering all shots in a multi-shot sequence export.
func BuildSequencePrompts(spec DirectorStageSpec, shotID string) CompiledPrompts {
	return buildPrompts(spec, shotID, true)
}

func buildPrompts(raw DirectorStageSpec, shotID string, sequence bool) CompiledPrompts {
	spec := cloneSpecSlices(raw)
	spec.Normalize()
	shot := spec.FindShot(shotID)
	if shot == nil {
		return CompiledPrompts{}
	}

	shotSizeCN := shotSizeLabels[shot.ShotSize]
	if shotSizeCN == "" {
		shotSizeCN = "中景"
	}
	angleCN := angleLabels[shot.Angle]
	if angleCN == "" {
		angleCN = "平视机位"
	}
	moveCN := moveLabels[shot.CameraMove]
	if len(shot.CameraKeyframes) >= 2 {
		moveCN = "自定义多段关键帧复合运镜"
	} else if moveCN == "" {
		moveCN = "稳定运镜"
	}
	sceneDesc := templateLabels[spec.Stage.TemplateID]
	if spec.Stage.SourceImageTitle != "" {
		sceneDesc = "参考场景（" + spec.Stage.SourceImageTitle + "）"
	} else if sceneDesc == "" {
		sceneDesc = spec.Title
	}
	proxyNoun := "彩色白模人形"
	if spec.Stage.ActorStyle == ActorStyleCapsule {
		proxyNoun = "色块胶囊"
	}

	type colorGroup struct {
		tag     string
		names   []string
		poseCN  string
	}
	groupOrder := make([]string, 0, len(spec.Cast))
	groups := map[string]*colorGroup{}
	motionParts := make([]string, 0, len(spec.Cast))
	for _, c := range spec.Cast {
		poseCN := poseLabels[c.Pose]
		if poseCN == "" {
			poseCN = "自然站立"
		}
		colorCN := colorTagLabels[c.ColorTag]
		if colorCN == "" {
			colorCN = c.ColorTag
		}
		g, ok := groups[c.ColorTag]
		if !ok {
			g = &colorGroup{tag: c.ColorTag, poseCN: poseCN}
			groups[c.ColorTag] = g
			groupOrder = append(groupOrder, c.ColorTag)
		}
		g.names = append(g.names, c.Name)
		if len(c.Waypoints) > 0 {
			segDescs := make([]string, 0, len(c.Waypoints))
			for _, wp := range c.Waypoints {
				arc := ""
				if wp.PeakHeightM >= 0.2 {
					arc = fmt.Sprintf("腾空跃起约 %.1fm ", wp.PeakHeightM)
				}
				segDescs = append(segDescs, fmt.Sprintf("%.1f-%.1fs %s移向目标点", wp.StartSec, wp.EndSec, arc))
			}
			motionParts = append(motionParts, fmt.Sprintf("%s角色「%s」依次完成多段走位（%s）", colorCN, c.Name, strings.Join(segDescs, " → ")))
		} else if c.MoveTo != nil {
			arc := ""
			if c.MoveTo.PeakHeightM >= 0.2 {
				arc = fmt.Sprintf("并腾空跃起约 %.1fm ", c.MoveTo.PeakHeightM)
			}
			motionParts = append(motionParts, fmt.Sprintf("%s角色「%s」在 %.1f-%.1fs 保持%s%s向目标站位推进", colorCN, c.Name, c.MoveTo.StartSec, c.MoveTo.EndSec, poseCN, arc))
		} else {
			motionParts = append(motionParts, fmt.Sprintf("%s角色「%s」保持%s并呈现自然呼吸微动态", colorCN, c.Name, poseCN))
		}
	}
	castParts := make([]string, 0, len(groupOrder))
	for _, tag := range groupOrder {
		g := groups[tag]
		colorCN := colorTagLabels[tag]
		if colorCN == "" {
			colorCN = tag
		}
		joined := strings.Join(g.names, "、")
		if len(g.names) > 1 {
			castParts = append(castParts, fmt.Sprintf("%d 名%s%s替换为「%s」（%s）", len(g.names), colorCN, proxyNoun, joined, g.poseCN))
		} else {
			castParts = append(castParts, fmt.Sprintf("%s%s替换为「%s」（%s）", colorCN, proxyNoun, joined, g.poseCN))
		}
	}

	castSummary := "画面主体清晰居中"
	if len(castParts) > 0 {
		castSummary = strings.Join(castParts, "；")
	}
	actionSummary := "保持人物动作连贯自然"
	if len(motionParts) > 0 {
		actionSummary = strings.Join(motionParts, "；")
	}

	timelineNote := fmt.Sprintf("遵循白模运镜参考视频的镜头运动（%s，%s，时长 %.1f 秒）与空间站位", shotSizeCN, moveCN, shot.DurationSec)
	if sequence && len(spec.Shots) > 1 {
		beats := make([]string, 0, len(spec.Shots))
		cursor := 0.0
		for _, s := range spec.Shots {
			start := cursor
			cursor += s.DurationSec
			ss := shotSizeLabels[s.ShotSize]
			if ss == "" {
				ss = "中景"
			}
			an := angleLabels[s.Angle]
			if an == "" {
				an = "平视机位"
			}
			beats = append(beats, fmt.Sprintf("%.1fs-%.1fs %s（%s/%s）", start, cursor, s.Name, ss, an))
		}
		timelineNote = fmt.Sprintf("严格按白模参考视频切镜节奏（%s）对齐机位轨迹、景别切换与走位速度", strings.Join(beats, " → "))
	}

	extraNote := strings.TrimSpace(shot.Notes)
	if extraNote != "" {
		extraNote = "补充导演要求：" + extraNote + "。"
	}

	hero := fmt.Sprintf(
		"严格遵循白模首帧参考图的构图、透视、景别（%s，%s，%.0fmm 镜头）与站位关系；将%s与灰白块体完全转化为真实质感人物与环境（%s）：%s。%s自然电影布光，皮肤纹理与服装质感真实，严禁保留白模塑料感、胶囊几何体或网格线。",
		shotSizeCN, angleCN, shot.FocalLengthMm, proxyNoun, sceneDesc, castSummary, extraNote,
	)

	video := fmt.Sprintf(
		"以精修首帧锁定人物/主体外观、服装涂装与场景美术；%s。角色对应：%s；动态要求：%s。%s白模仅作机位切点、景别与空间站位参考，严禁继承白模的灰白/纯色塑料材质、胶囊外形或照抄僵硬站姿/垂臂不动；动作幅度按剧情充分演绎，呈现自然的肢体或机械动态、衣料物理与真实光影，无闪烁、无穿模、无字幕水印。",
		timelineNote, castSummary, actionSummary, extraNote,
	)

	return CompiledPrompts{
		HeroFramePrompt:   strings.TrimSpace(hero),
		VideoMotionPrompt: strings.TrimSpace(video),
	}
}
