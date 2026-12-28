package operations

import "strings"

const builtinTemplateTimestamp = "2026-12-28T00:00:00Z"

// BuiltinCanvasGroupTemplates returns the official built-in fillable viral-video-clone
// group templates. Channel prefixes are intentionally omitted so the client resolves bare
// model family names against the user's currently configured video channels on insert.
func BuiltinCanvasGroupTemplates() []CanvasGroupTemplate {
	return []CanvasGroupTemplate{
		builtinHappyWanSwapTemplate(),
		builtinSeedanceSwapTemplate(),
		builtinStyleTransferTemplate(),
	}
}

// FindBuiltinCanvasGroupTemplate returns a copy of a built-in group template by ID, or nil.
func FindBuiltinCanvasGroupTemplate(id string) *CanvasGroupTemplate {
	target := strings.TrimSpace(id)
	if target == "" {
		return nil
	}
	for _, tpl := range BuiltinCanvasGroupTemplates() {
		if tpl.ID == target {
			copyTpl := tpl
			return &copyTpl
		}
	}
	return nil
}

func builtinTemplateGroup(id, title string, width, height float64) map[string]any {
	return map[string]any{
		"id":       id,
		"type":     "frame",
		"title":    title,
		"position": map[string]any{"x": 0.0, "y": 0.0},
		"width":    width,
		"height":   height,
		"metadata": map[string]any{
			"workflowKind": "viral-clone",
			"frame": map[string]any{
				"collapsed":      false,
				"expandedWidth":  width,
				"expandedHeight": height,
			},
		},
	}
}

func builtinHappyWanSwapTemplate() CanvasGroupTemplate {
	const (
		tplID    = "builtin-clone-happywan-swap"
		groupID  = "tpl_group_happywan_swap"
		videoID  = "tpl_node_happywan_swap_video"
		slotRef  = "slot_ref_video"
		slotHero = "slot_hero_image"
	)
	prompt := strings.Join([]string{
		"1. 替换主体与清除原特征：将 @[node:" + slotRef + "] 中的原主角替换为 @[node:" + slotHero + "]；只换角色或商品不换动作，严格保留原视频全部走位、肢体动作、表情节奏与镜头轨迹；彻底清除原主角身份、五官与旧特征。",
		"2. 锁定环境、背景群像与特效：严格保留 @[node:" + slotRef + "] 的原场景、机位构图、光影层次与前景/背景动态元素不变。",
		"3. 声音与节奏落点：保留原视频动作剪辑节奏与音画同步；换语种或声线请先做音视频分离。",
		"4. 负向兜底：不出现原主角残留，不丢失背景环境与特效，不新增字幕、水印或台标。",
	}, "\n\n")
	return CanvasGroupTemplate{
		ID:              tplID,
		BuiltIn:         true,
		Title:           "爆款换主角/商品（HappyWan 45s）",
		Description:     "45 秒内保留原场景与动作，替换主角或商品，先出 480p 试样",
		Tags:            []string{"官方", "爆款复刻", "45s直出"},
		NodeCount:       1,
		ConnectionCount: 2,
		RunnableCount:   1,
		InputSlotCount:  2,
		InputSlots: []CanvasGroupTemplateSlot{
			{
				SlotID:   slotRef,
				Title:    "原参考视频（≤45s）",
				NodeType: "video",
				RoleHint: "替换参考视频",
				OffsetX:  -416,
				OffsetY:  0,
				Width:    320,
				Height:   210,
			},
			{
				SlotID:   slotHero,
				Title:    "新主角/商品图",
				NodeType: "image",
				RoleHint: "替换主角图",
				OffsetX:  -336,
				OffsetY:  252,
				Width:    240,
				Height:   240,
			},
		},
		CreatedAt: builtinTemplateTimestamp,
		UpdatedAt: builtinTemplateTimestamp,
		Group:     builtinTemplateGroup(groupID, "爆款换主角/商品（HappyWan 45s）", 480, 380),
		Nodes: []map[string]any{
			{
				"id":       videoID,
				"type":     "video",
				"parentId": groupID,
				"title":    "换皮试样 · HappyWan",
				"position": map[string]any{"x": 40.0, "y": 80.0},
				"width":    400.0,
				"height":   250.0,
				"metadata": map[string]any{
					"status":              "idle",
					"model":               "happywan",
					"videoEditOperation":  "replace_element",
					"vquality":            "480p",
					"seconds":             "-1",
					"size":                "adaptive",
					"generateAudio":       "true",
					"watermark":           "false",
					"draft":               "false",
					"prompt":              prompt,
					"composerContent":     prompt,
					"videoReferenceOrder": []string{slotRef, slotHero},
				},
			},
		},
		Connections: []map[string]any{
			{"id": "conn_hw_ref", "fromNodeId": slotRef, "toNodeId": videoID},
			{"id": "conn_hw_hero", "fromNodeId": slotHero, "toNodeId": videoID},
		},
	}
}

func builtinSeedanceSwapTemplate() CanvasGroupTemplate {
	const (
		tplID    = "builtin-clone-seedance-swap"
		groupID  = "tpl_group_seedance_swap"
		videoID  = "tpl_node_seedance_swap_video"
		slotRef  = "slot_ref_video"
		slotHero = "slot_hero_image"
	)
	prompt := strings.Join([]string{
		"【全能参考替换指令】参考 @[node:" + slotRef + "] 的全部运镜、景别切换、剪辑节拍与肢体走位，将原主体替换为 @[node:" + slotHero + "]；彻底清除原片角色五官与旧特征，按新参考图保持跨镜头造型稳定。",
		"【保留摄影与节奏】保持原片机位角度、景别推进速度、运动幅度与光影对比；若需更换背景或世界观，可在此处直接补充新场景描述。",
		"【声音设计】保留自然动作音效与节奏同步（默认已开启「有声」；换语种请先做音视频分离）。",
		"负向与合规约束：无文字、无字幕、无水印、无台标；保持主体外貌与服装稳定不漂移。",
	}, "\n\n")
	return CanvasGroupTemplate{
		ID:              tplID,
		BuiltIn:         true,
		Title:           "快速换角/换世界观（Seedance 2.5）",
		Description:     "30 秒内快速复刻运镜与节拍，换主角、商品或整体画风，默认 480p 试样",
		Tags:            []string{"官方", "爆款复刻", "30s快速"},
		NodeCount:       1,
		ConnectionCount: 2,
		RunnableCount:   1,
		InputSlotCount:  2,
		InputSlots: []CanvasGroupTemplateSlot{
			{
				SlotID:   slotRef,
				Title:    "原参考视频（≤30s）",
				NodeType: "video",
				RoleHint: "替换参考视频",
				OffsetX:  -416,
				OffsetY:  0,
				Width:    320,
				Height:   210,
			},
			{
				SlotID:   slotHero,
				Title:    "新主角/场景锚点图",
				NodeType: "image",
				RoleHint: "替换主角图",
				OffsetX:  -336,
				OffsetY:  252,
				Width:    240,
				Height:   240,
			},
		},
		CreatedAt: builtinTemplateTimestamp,
		UpdatedAt: builtinTemplateTimestamp,
		Group:     builtinTemplateGroup(groupID, "快速换角/换世界观（Seedance 2.5）", 480, 380),
		Nodes: []map[string]any{
			{
				"id":       videoID,
				"type":     "video",
				"parentId": groupID,
				"title":    "全能参考试样 · Seedance 2.5",
				"position": map[string]any{"x": 40.0, "y": 80.0},
				"width":    400.0,
				"height":   250.0,
				"metadata": map[string]any{
					"status":              "idle",
					"model":               "seedance-2.5",
					"vquality":            "480p",
					"seconds":             "10",
					"size":                "16:9",
					"generateAudio":       "true",
					"watermark":           "false",
					"draft":               "false",
					"prompt":              prompt,
					"composerContent":     prompt,
					"videoReferenceOrder": []string{slotRef, slotHero},
				},
			},
		},
		Connections: []map[string]any{
			{"id": "conn_sd_ref", "fromNodeId": slotRef, "toNodeId": videoID},
			{"id": "conn_sd_hero", "fromNodeId": slotHero, "toNodeId": videoID},
		},
	}
}

func builtinStyleTransferTemplate() CanvasGroupTemplate {
	const (
		tplID     = "builtin-clone-style-transfer"
		groupID   = "tpl_group_style_transfer"
		videoID   = "tpl_node_style_transfer_video"
		slotRef   = "slot_ref_video"
		slotStyle = "slot_style_image"
	)
	prompt := strings.Join([]string{
		"1. 风格迁移：以 @[node:" + slotStyle + "] 为唯一视觉画风参考，将 @[node:" + slotRef + "] 整片重绘为该参考图的笔触、材质、色彩与光影质感。",
		"2. 严格保留结构：保留原视频 @[node:" + slotRef + "] 的全部构图、景别、运镜轨迹、人物动作与剪辑节拍，不增删主体与剧情。",
		"3. 负向兜底：不残留原片写实/旧画风贴图，无文字、无字幕、无水印、无闪烁穿帮。",
	}, "\n\n")
	return CanvasGroupTemplate{
		ID:              tplID,
		BuiltIn:         true,
		Title:           "爆款画风迁移（480p 试样）",
		Description:     "保留原片构图、人物动作与剪辑，整片迁移为参考图画风，先跑 480p 验证",
		Tags:            []string{"官方", "爆款复刻", "画风迁移"},
		NodeCount:       1,
		ConnectionCount: 2,
		RunnableCount:   1,
		InputSlotCount:  2,
		InputSlots: []CanvasGroupTemplateSlot{
			{
				SlotID:   slotRef,
				Title:    "原参考视频（≤45s）",
				NodeType: "video",
				RoleHint: "替换参考视频",
				OffsetX:  -416,
				OffsetY:  0,
				Width:    320,
				Height:   210,
			},
			{
				SlotID:   slotStyle,
				Title:    "目标画风参考图",
				NodeType: "image",
				RoleHint: "替换参考图",
				OffsetX:  -336,
				OffsetY:  252,
				Width:    240,
				Height:   240,
			},
		},
		CreatedAt: builtinTemplateTimestamp,
		UpdatedAt: builtinTemplateTimestamp,
		Group:     builtinTemplateGroup(groupID, "爆款画风迁移（480p 试样）", 480, 380),
		Nodes: []map[string]any{
			{
				"id":       videoID,
				"type":     "video",
				"parentId": groupID,
				"title":    "画风迁移试样 · HappyWan",
				"position": map[string]any{"x": 40.0, "y": 80.0},
				"width":    400.0,
				"height":   250.0,
				"metadata": map[string]any{
					"status":              "idle",
					"model":               "happywan",
					"videoEditOperation":  "style_transfer",
					"vquality":            "480p",
					"seconds":             "-1",
					"size":                "adaptive",
					"generateAudio":       "true",
					"watermark":           "false",
					"draft":               "false",
					"prompt":              prompt,
					"composerContent":     prompt,
					"videoReferenceOrder": []string{slotRef, slotStyle},
				},
			},
		},
		Connections: []map[string]any{
			{"id": "conn_st_ref", "fromNodeId": slotRef, "toNodeId": videoID},
			{"id": "conn_st_style", "fromNodeId": slotStyle, "toNodeId": videoID},
		},
	}
}
