package capability

import "sync"

const (
	maxAgentNodeTitleRunes   = 240
	maxAgentNodeContentRunes = 16000
)

var (
	sharedRegistryOnce sync.Once
	sharedRegistry     *Registry
)

func BuiltinRegistry() *Registry {
	sharedRegistryOnce.Do(func() {
		sharedRegistry = newBuiltinRegistry()
	})
	return sharedRegistry
}

func SharedRegistry() *Registry {
	return BuiltinRegistry()
}

func newBuiltinRegistry() *Registry {
	registry, err := NewRegistry([]Descriptor{
		{
			Type: "text", Version: "1", Label: "文本", DefaultWidth: 340, DefaultHeight: 240,
			Purpose:     "承载普通说明、创意草稿和单段提示词。",
			GoodFor:     []string{"单个创意", "一次性提示词", "临时备注", "快速试验"},
			NotIdealFor: []string{"多镜头脚本", "需要逐镜修改的内容", "需要镜头级资产关系的内容"},
			Tradeoffs:   []string{"创建和编辑最轻量", "没有镜头级字段和逐镜维护能力"},
			InputKind:   "text", Connection: ConnectionPolicy{CanSource: true}, CanUpdate: true,
			SummaryFields: []string{"content"}, DetailFields: []string{"content"},
			PatchFields: editableNodeFields("metadata.content", "正文", "节点正文"),
			CreateMetadata: func(content string) map[string]any {
				return map[string]any{"content": content, "status": "idle", "fontSize": float64(14)}
			},
		},
		{
			Type: "markdown", Version: "1", Label: "Markdown", DefaultWidth: 420, DefaultHeight: 320,
			Purpose:     "承载面向人阅读的方案、脚本草稿和格式化文档。",
			GoodFor:     []string{"创意方案", "脚本草稿", "交付文档", "需要排版的长文本"},
			NotIdealFor: []string{"需要逐镜生成或审核的多镜头内容", "需要绑定媒体资产的结构化流程"},
			Tradeoffs:   []string{"适合阅读和导出", "结构化程度低，不能替代可维护的分镜表"},
			InputKind:   "text", Connection: ConnectionPolicy{CanSource: true}, CanUpdate: true,
			SummaryFields: []string{"content"}, DetailFields: []string{"content"},
			PatchFields: editableNodeFields("metadata.content", "Markdown 正文", "Markdown 正文"),
		},
		generatedMediaDescriptor("image", "3", "图片", 720, 405, "image", ConnectionPolicy{
			CanSource: true, CanTarget: true, CanReference: true, AcceptedInputKinds: []string{"text", "image", "upscale-result", "director"},
		}),
		generatedMediaDescriptor("video", "3", "视频", 720, 405, "video", ConnectionPolicy{
			CanSource: true, CanTarget: true, CanReference: true, AcceptedInputKinds: []string{"text", "image", "video", "audio", "upscale-result", "director"},
		}),
		{
			Type: "upscale", Version: "1", Label: "AI超分", DefaultWidth: 720, DefaultHeight: 224,
			Purpose:   "批量处理左侧图片与视频，在右侧独立媒体节点交付结果。",
			InputKind: "upscale-result", Connection: ConnectionPolicy{CanSource: true, CanTarget: true, AcceptedInputKinds: []string{"image", "video"}},
			CanUpdate: true, SummaryFields: []string{"upscale", "upscaleBatch"}, DetailFields: []string{"upscale", "upscaleBatch"},
			PatchFields:    map[string]PatchField{"title": {Path: "title", Kind: patchKindString, Label: "节点名称", Order: 10, Description: "超分处理节点名称", MaxRunes: maxAgentNodeTitleRunes}},
			CreateMetadata: func(string) map[string]any { return map[string]any{"status": "idle"} },
		},
		generatedMediaDescriptor("audio", "3", "音频", 340, 120, "audio", ConnectionPolicy{
			CanSource: true, CanTarget: true, CanReference: true, AcceptedInputKinds: []string{"text", "image", "video", "audio"},
		}),
		{
			Type: "frame", Version: "1", Label: "分组", DefaultWidth: 760, DefaultHeight: 520,
			Purpose:       "组织一组相关节点的画布可折叠分组。",
			GoodFor:       []string{"按场景或剧集整理节点", "将可复用节点链路打成分组"},
			NotIdealFor:   []string{"承载结构化镜头数据", "替代具体业务节点"},
			Tradeoffs:     []string{"改善空间组织但不增加内容结构或生成能力"},
			SummaryFields: []string{"label"}, DetailFields: []string{"label"},
			CreateMetadata: func(string) map[string]any {
				return map[string]any{"frame": map[string]any{"collapsed": false, "expandedWidth": float64(760), "expandedHeight": float64(520)}}
			},
		},
		{
			Type: "batch-table", Version: "1", Label: "批量创作表", DefaultWidth: 1280, DefaultHeight: 560,
			Purpose:     "面向电商批量换装和创意生图的结构化任务表；每行绑定最多六组画布图片、可用 @参考图1 等位置引用编写独立提示词，也可设置全局提示词覆盖各行，并追踪生成结果。",
			GoodFor:     []string{"商品与模特批量换装", "同一商品多场景创意图", "多组参考图组合生成", "批量结果追踪与失败重试"},
			NotIdealFor: []string{"通用数据库或库存管理", "单张图片快速试验", "多镜头叙事连续性"},
			Tradeoffs:   []string{"参考图必须先作为图片节点进入画布", "批量提交会产生多项生成任务，执行前必须确认模型、数量和费用"},
			Actions:     []string{"read_rows", "append_row", "update_row", "remove_row", "set_operation", "set_concurrency", "add_reference_column", "remove_reference_column", "set_global_prompt", "preview_batch_generation"},
			InputKind:   "text",
			Connection:  ConnectionPolicy{CanSource: true, CanTarget: true, AcceptedInputKinds: []string{"image"}},
			CanUpdate:   true, SummaryFields: []string{"batchTable"}, DetailFields: []string{"batchTable"}, ProjectionKind: "batch_table", ProjectionField: "batchTable",
			PatchFields: map[string]PatchField{
				"title": {Path: "title", Kind: patchKindString, Label: "节点名称", Order: 10, Description: "批量创作表标题", MaxRunes: maxAgentNodeTitleRunes},
			},
			CreateMetadata: func(string) map[string]any {
				return map[string]any{
					"status": "idle",
					"batchTable": map[string]any{
						"operation": "try_on", "concurrency": float64(10),
						"referenceColumns": []any{
							map[string]any{"id": "reference-1", "label": "参考图 1"},
							map[string]any{"id": "reference-2", "label": "参考图 2"},
							map[string]any{"id": "reference-3", "label": "参考图 3"},
						},
						"rows": []any{},
					},
				}
			},
		},
		{
			Type: "script", Version: "1", Label: "分镜脚本", DefaultWidth: 920, DefaultHeight: 360,
			Purpose:       "维护结构化的多镜头脚本，支持镜头级审查、修改和媒体关联。",
			GoodFor:       []string{"多镜头规划", "镜头连续性", "逐镜审查和微调", "逐镜生成图片或视频", "需要他人接手维护的内容"},
			NotIdealFor:   []string{"只有一个画面的快速试验", "一次性临时提示词", "仅需要阅读排版的普通文档"},
			Tradeoffs:     []string{"前期录入成本高于文本节点", "但能保留镜头级结构、资产关系和后续维护能力"},
			Actions:       []string{"read_rows", "append_row", "update_row", "remove_row", "generate_storyboard"},
			SummaryFields: []string{"storyboard"}, DetailFields: []string{"storyboard"}, ProjectionKind: "storyboard", ProjectionField: "storyboard",
			CreateMetadata: func(string) map[string]any {
				return map[string]any{"status": "idle", "workflowKind": "script", "storyboard": map[string]any{"rows": []any{}, "visibleColumns": []any{"shotNumber", "durationSeconds", "videoMotionPrompt", "dialogue", "assets"}, "referenceNodeIds": []any{}}}
			},
		},
		{
			Type: "drawing", Version: "1", Label: "画板", DefaultWidth: 640, DefaultHeight: 420,
			Purpose:       "手绘草图与构图标注画板，保存预览图后可直接连线作为生图/视频的构图参考。",
			InputKind:     "image",
			Connection:    ConnectionPolicy{CanSource: true, CanReference: true},
			CanUpdate:     true,
			SummaryFields: []string{"drawingId", "drawingEngine", "drawingShapeCount"},
			DetailFields:  []string{"drawingId", "drawingEngine", "drawingShapeCount"},
			PatchFields: map[string]PatchField{
				"title": {Path: "title", Kind: patchKindString, Label: "画板名称", Order: 10, Description: "画板节点标题", MaxRunes: maxAgentNodeTitleRunes},
			},
			CreateMetadata: func(string) map[string]any {
				return map[string]any{"status": "idle", "drawingEngine": "sketch"}
			},
		},
		{
			Type: "colorgrade", Version: "1", Label: "调色", DefaultWidth: 520, DefaultHeight: 360,
			Purpose:       "对图片或视频节点实时调色；烘焙保存静态图后可作为下游生图/视频参考。",
			InputKind:     "image",
			Connection:    ConnectionPolicy{CanSource: true, CanTarget: true, AcceptedInputKinds: []string{"image", "video"}},
			CanUpdate:     true,
			SummaryFields: []string{"colorGrade"},
			DetailFields:  []string{"colorGrade"},
			PatchFields: map[string]PatchField{
				"title": {Path: "title", Kind: patchKindString, Label: "调色节点名称", Order: 10, Description: "调色节点标题", MaxRunes: maxAgentNodeTitleRunes},
			},
			CreateMetadata: func(string) map[string]any { return map[string]any{"status": "idle"} },
		},
		{
			Type: "media-conversion", Version: "1", Label: "媒体转换", DefaultWidth: 460, DefaultHeight: 340,
			Purpose:       "执行线稿提取、深度图、局部转换等媒体处理，完成后可连线供下游生成参考。",
			InputKind:     "image",
			Connection:    ConnectionPolicy{CanSource: true, CanTarget: true, AcceptedInputKinds: []string{"image", "video"}, MaxInputCount: 1},
			CanUpdate:     true,
			SummaryFields: []string{"mediaConversion"},
			DetailFields:  []string{"mediaConversion"},
			PatchFields: map[string]PatchField{
				"title": {Path: "title", Kind: patchKindString, Label: "媒体转换名称", Order: 10, Description: "媒体转换节点标题", MaxRunes: maxAgentNodeTitleRunes},
			},
			CreateMetadata: func(string) map[string]any { return map[string]any{"status": "idle"} },
		},
		{
			Type: "director", Version: "2", Label: "3D 导演片场", DefaultWidth: 340, DefaultHeight: 280,
			Purpose:       "声明式 3D 导演片场：导入单图自动重建 3D 空间并完成多机位、多角色走位预演，一键生成精修首帧与电影感运镜视频草稿。",
			GoodFor:       []string{"多机位视角切换（含 180°/环绕/过肩）", "多角色站位与走位关系锁定", "固定景别与运镜构图", "两步法出图与成片视频"},
			NotIdealFor:   []string{"纯文本记录", "无需空间走位控制的单人头像生成"},
			Tradeoffs:     []string{"需先定片场或传入参考图建立 3D 空间，但能稳定锁住景别、机位与角色位置"},
			Actions:       []string{"create_stage", "block_cast", "direct_camera", "inspect_stage", "export_pack"},
			InputKind:     "director",
			Connection:    ConnectionPolicy{CanSource: true, CanTarget: true, AcceptedInputKinds: []string{"text", "image"}},
			CanUpdate:     true,
			SummaryFields: []string{"directorStage"}, DetailFields: []string{"directorStage"},
			ProjectionKind: "director_stage", ProjectionField: "directorStage",
			PatchFields: map[string]PatchField{
				"title": {Path: "title", Kind: patchKindString, Label: "片场名称", Order: 10, Description: "3D 导演片场标题", MaxRunes: maxAgentNodeTitleRunes},
			},
			CreateMetadata: func(title string) map[string]any {
				return map[string]any{
					"status": "idle",
					"directorStage": map[string]any{
						"version":      2,
						"title":        title,
						"aspectRatio":  "16:9",
						"activeShotId": "shot-1",
						"stage":        map[string]any{"kind": "template", "templateId": "empty_studio", "reconstructionMode": "cloud", "actorStyle": "capsule", "fovDeg": 55},
						"cast":         []any{},
						"props":        []any{},
						"shots": []any{
							map[string]any{"id": "shot-1", "name": "镜 1", "durationSec": 5, "fps": 24, "shotSize": "medium", "angle": "eye_level", "focalLengthMm": 35, "cameraMove": "static"},
						},
					},
				}
			},
		},
	})
	if err != nil {
		panic(err)
	}
	return registry
}

func generatedMediaDescriptor(nodeType, version, label string, width, height float64, generationMode string, connection ConnectionPolicy) Descriptor {
	semantics := generatedMediaSemantics(nodeType)
	return Descriptor{
		Type: nodeType, Version: version, Label: label, DefaultWidth: width, DefaultHeight: height,
		Purpose: semantics.Purpose, GoodFor: semantics.GoodFor, NotIdealFor: semantics.NotIdealFor,
		Tradeoffs: semantics.Tradeoffs, Actions: semantics.Actions,
		InputKind: nodeType, GenerationMode: generationMode, Connection: connection, CanUpdate: true,
		SummaryFields:  []string{"prompt", "composerContent", "assetTags", "referenceNodeIds"},
		DetailFields:   []string{"prompt", "composerContent", "assetTags", "referenceNodeIds"},
		PatchFields:    generatedDraftFields(nodeType),
		CreateMetadata: generatedMetadata,
	}
}

func generatedDraftFields(kind string) map[string]PatchField {
	fields := editableNodeFields("metadata.composerContent", "下一版提示词", "下次生成提示词草稿，不覆盖现有成品")
	fields["prompt"] = PatchField{
		Path: "metadata.composerContent", Kind: patchKindString, Label: "生成提示词草稿", Order: 25,
		Description: "下次生成提示词草稿，不覆盖现有成品", MaxRunes: maxAgentNodeContentRunes,
	}
	names := []string{"model"}
	switch kind {
	case "image":
		names = append(names, "size", "quality", "outputFormat", "transparentBackground", "seedreamMode", "seedreamOptimize", "seedreamOutputFormat", "seedreamWatermark", "mjRaw", "mjQuality", "mjStylize", "mjChaos", "mjNo", "mjStyleCode")
		fields["count"] = PatchField{
			Path: "metadata.count", Kind: patchKindNumber, Label: "生成数量", Order: 30,
			Description: "生成数量（普通模型 1..8 整数且单节点建议 1；固定多图模型如 midjourney-v8.2 单节点固定 1 批 4 张，请传 4 或省略，传 1/8 会拒绝）", IntegerOnly: true,
			Minimum: NumberBound(1), Maximum: NumberBound(8),
		}
		fields["maskRegion"] = PatchField{
			Path: "metadata.maskRegion", Kind: patchKindObject, Label: "局部重绘区域", Order: 78,
			Description: "局部重绘选区（0..1，需 1 张原图）", Clearable: true,
		}
		fields["imageControls"] = PatchField{
			Path: "metadata.imageControls", Kind: patchKindObject, Label: "模型高级参数", Order: 79,
			Description: "模型声明的扩展参数键值对象（如 thinking_level、complexity、prompt_extend、prompt_extend_mode、enable_thinking、consistent_edit、negative_prompt、seed；null 清除）", Clearable: true,
		}
	case "video":
		names = append(names, "size", "seconds", "vquality", "generateAudio", "draft", "videoDraftTaskId", "watermark", "returnLastFrame", "videoWebSearch", "videoScenePreset", "videoDynamicRange", "videoEditOperation", "videoStartFrameNodeId", "videoEndFrameNodeId", "videoMiddleFrameNodeId")
		fields["count"] = PatchField{
			Path: "metadata.count", Kind: patchKindNumber, Label: "生成数量", Order: 30,
			Description: "生成数量（1..8 整数）", IntegerOnly: true,
			Minimum: NumberBound(1), Maximum: NumberBound(8),
		}
		fields["promptExpansionMode"] = PatchField{
			Path: "metadata.videoH3Options.prompt_expansion_mode", Kind: patchKindString, Label: "提示词增强", Order: 70,
			Description: "提示词增强（null 清除）", MaxRunes: 32, Clearable: true, ClearOnEmpty: true,
			Enum: []string{"balanced", "quality", "fast", "disabled"},
		}
		fields["damageLevel"] = PatchField{
			Path: "metadata.videoH3Options.damage_level", Kind: patchKindString, Label: "磁带磨损", Order: 71,
			Description: "磁带磨损（null 清除）", MaxRunes: 32, Clearable: true, ClearOnEmpty: true,
			Enum: []string{"light", "medium", "heavy"},
		}
		fields["seed"] = PatchField{
			Path: "metadata.videoH3Options.seed", Kind: patchKindNumber, Label: "随机种子", Order: 72,
			Description: "随机种子（null 恢复随机）", Clearable: true, IntegerOnly: true,
		}
		fields["videoMiddleFrameTime"] = PatchField{
			Path: "metadata.videoMiddleFrameTime", Kind: patchKindNumber, Label: "中间帧时间", Order: 73,
			Description: "中间帧时间（秒，null 清除）", Clearable: true,
			Minimum: NumberBound(0), Maximum: NumberBound(600),
		}
		fields["videoTranslationTargetLanguage"] = PatchField{
			Path: "metadata.videoTranslationTargetLanguage", Kind: patchKindString, Label: "翻译目标语言", Order: 74,
			Description: "翻译目标语种（null 清除）", MaxRunes: 32, Clearable: true, ClearOnEmpty: true,
		}
		fields["videoTranslationDialogueEnhancement"] = PatchField{
			Path: "metadata.videoTranslationDialogueEnhancement", Kind: patchKindString, Label: "对白增强", Order: 75,
			Description: "对白增强（null 清除）", MaxRunes: 32, Clearable: true, ClearOnEmpty: true,
			Enum: []string{"off", "low", "medium", "high"},
		}
		fields["videoTranslationSubtitleText"] = PatchField{
			Path: "metadata.videoTranslationSubtitleText", Kind: patchKindString, Label: "目标字幕 SRT", Order: 76,
			Description: "外挂 SRT 字幕（与术语表互斥）", MaxRunes: 65536, Clearable: true, ClearOnEmpty: true,
		}
		fields["videoTranslationGlossaries"] = PatchField{
			Path: "metadata.videoTranslationGlossaries", Kind: patchKindArray, Label: "翻译术语表", Order: 77,
			Description: "术语表（最多 20 组，与字幕互斥）", Clearable: true,
		}
	case "audio":
		names = append(names, "audioVoice", "audioEmotion", "audioFormat", "audioSampleRate", "audioSpeed", "audioPitch", "audioVolume", "audioInstructions", "audioRefText", "audioLanguage", "audioOperation", "audioMusicMode", "audioLyrics", "audioLyricsNodeId", "audioIsInstrumental", "audioLyricsOptimizer", "audioGender", "audioDuration", "audioStyles", "audioStart", "audioEnd")
	}
	for index, name := range names {
		maxRunes := 256
		if name == "audioInstructions" {
			maxRunes = 4096
		} else if name == "audioLyrics" {
			maxRunes = 5000
		} else if name == "audioRefText" || name == "mjNo" || name == "mjStyleCode" {
			maxRunes = 500
		}
		field := PatchField{
			Path: "metadata." + name, Kind: patchKindString, Label: name, Order: 40 + index,
			Description: draftFieldDescription(name), MaxRunes: maxRunes,
		}
		switch name {
		case "generateAudio", "draft", "watermark", "transparentBackground", "returnLastFrame", "videoWebSearch", "seedreamWatermark":
			field.Enum = []string{"true", "false"}
		case "outputFormat":
			field.Enum = []string{"png", "jpeg", "webp", "gif", "svg"}
			field.CaseInsensitive = true
			field.Clearable = true
			field.ClearOnEmpty = true
		case "mjRaw":
			field.Enum = []string{"true", "false"}
			field.Clearable = true
			field.ClearOnEmpty = true
		case "mjQuality":
			field.Enum = []string{"1", "2", "4"}
			field.Clearable = true
			field.ClearOnEmpty = true
		case "mjStylize", "mjChaos", "mjNo", "mjStyleCode":
			field.Clearable = true
			field.ClearOnEmpty = true
		case "videoDraftTaskId":
			field.Clearable = true
			field.ClearOnEmpty = true
		case "videoDynamicRange":
			field.Enum = []string{"sdr", "hdr"}
			field.CaseInsensitive = true
		case "videoEditOperation":
			field.Enum = []string{"text_to_video", "image_to_video", "reference_to_video", "extend", "inpaint", "replace_element", "camera_motion", "style_transfer", "audio_to_video", "compare_versions", "concat", "draft_to_final", "video_translation"}
		case "audioFormat":
			field.Enum = []string{"mp3", "wav", "pcm", "flac", "aac", "opus", "ogg", "ogg_opus", "m4a"}
		case "audioOperation":
			field.Enum = []string{"synthesize", "generate", "video_dubbing", "stem_separation"}
		case "audioMusicMode":
			field.Enum = []string{"prompt", "lyrics", "instrumental", "remix", "soundtrack"}
			field.Clearable = true
			field.ClearOnEmpty = true
		case "audioLyricsNodeId":
			field.Clearable = true
			field.ClearOnEmpty = true
		case "audioIsInstrumental", "audioLyricsOptimizer":
			field.Enum = []string{"true", "false"}
		case "audioGender":
			field.Enum = []string{"female", "male"}
		case "seedreamMode":
			field.Enum = []string{"image", "layers"}
		case "seedreamOptimize":
			field.Enum = []string{"standard", "fast"}
		case "seedreamOutputFormat":
			field.Enum = []string{"png", "jpeg", "webp"}
		}
		fields[name] = field
	}
	return fields
}

func draftFieldDescription(name string) string {
	switch name {
	case "model":
		return "模型键 channelId::modelKey"
	case "size":
		return "图片尺寸或视频画幅比例"
	case "quality":
		return "图片画质档位"
	case "vquality":
		return "视频分辨率"
	case "seconds":
		return "视频时长（秒，字符串）"
	case "videoScenePreset":
		return "场景预设 ID（none 为原味）"
	case "videoDynamicRange":
		return "动态范围（sdr/hdr，不区分大小写）"
	case "videoEditOperation":
		return "生成或编辑模式"
	case "videoStartFrameNodeId":
		return "首帧图片节点 ID（空串清除）"
	case "videoEndFrameNodeId":
		return "尾帧图片节点 ID（空串清除）"
	case "videoMiddleFrameNodeId":
		return "中帧图片节点 ID（空串清除）"
	case "transparentBackground":
		return "透明背景图片"
	case "outputFormat":
		return "图片输出格式（按所选模型支持项填写，如 png/jpeg/gif/svg；空串清除）"
	case "mjRaw":
		return "Midjourney Raw 原片模式（true/false，空串清除）"
	case "mjQuality":
		return "Midjourney 精细度 --q（1/2/4，空串清除）"
	case "mjStylize":
		return "Midjourney 风格化强度 --s（0..1000 整数字符串，默认 100，空串清除）"
	case "mjChaos":
		return "Midjourney 构图多样性 --c（0..100 整数字符串，默认 0，空串清除）"
	case "mjNo":
		return "Midjourney 排除元素 --no（逗号分隔关键词，空串清除）"
	case "mjStyleCode":
		return "Midjourney 风格参考码 --sref 或个性化代码 --p（空串清除）"
	case "seedreamMode":
		return "Seedream 输出模式"
	case "seedreamOptimize":
		return "Seedream 提示词优化"
	case "seedreamOutputFormat":
		return "Seedream 图片格式"
	case "seedreamWatermark":
		return "Seedream 水印"
	case "generateAudio":
		return "生成视频音频"
	case "draft":
		return "先生成低价试样（支持草稿模式的视频模型生效）"
	case "videoDraftTaskId":
		return "源样片任务 ID（用于 draft_to_final 升清正片，空串清除）"
	case "watermark":
		return "添加水印"
	case "returnLastFrame":
		return "返回无损尾帧"
	case "videoWebSearch":
		return "视频联网搜索"
	case "audioEmotion":
		return "配音情绪（空串自动）"
	case "audioFormat":
		return "音频输出格式"
	case "audioSampleRate":
		return "音频采样率（Hz）"
	case "audioOperation":
		return "音频模型工作模式"
	case "audioMusicMode":
		return "音乐创作模式（prompt 灵感写歌 / lyrics 歌词写歌 / instrumental 纯音乐 / remix 改词翻唱 / soundtrack 画面配乐）"
	case "audioLyricsNodeId":
		return "绑定为歌词来源的相连文本节点 ID（避免混入风格提示词）"
	case "audioLyrics":
		return "歌曲歌词（支持 [Intro]/[Verse]/[Chorus] 标签，最长 5000 字；改词翻唱模式必填）"
	case "audioIsInstrumental":
		return "是否生成纯音乐（true/false）"
	case "audioLyricsOptimizer":
		return "自动优化歌词（true/false，仅支持歌词优化的音乐模型生效）"
	case "audioGender":
		return "人声性别倾向（female/male，仅歌词生曲支持）"
	case "audioDuration":
		return "音乐时长（秒，整数 120–300；仅无参考写歌/纯音乐生效，改词翻唱不支持）"
	case "audioStyles":
		return "曲风标签（逗号分隔，如 pop,lo-fi；仅提示词生曲支持）"
	case "audioStart":
		return "画面配乐截取参考素材起始时间（毫秒）"
	case "audioEnd":
		return "画面配乐截取参考素材结束时间（毫秒）"
	case "audioRefText":
		return "克隆参考音频原文"
	case "audioLanguage":
		return "语音合成目标语种"
	case "audioSpeed":
		return "音频语速倍率"
	case "audioPitch":
		return "音频音调偏移"
	case "audioVolume":
		return "音频音量"
	default:
		return "草稿参数"
	}
}

type generatedMediaCapabilitySemantics struct {
	Purpose     string
	GoodFor     []string
	NotIdealFor []string
	Tradeoffs   []string
	Actions     []string
}

func generatedMediaSemantics(nodeType string) generatedMediaCapabilitySemantics {
	switch nodeType {
	case "image":
		return generatedMediaCapabilitySemantics{
			Purpose:     "生成或承载一个静态画面，并作为后续图片或视频生成的真实参考素材。",
			GoodFor:     []string{"单张图片生成", "有参考图的图片生成", "分镜首帧和关键帧", "需要复用的视觉素材"},
			NotIdealFor: []string{"承载多镜头脚本结构", "表达镜头运动或时间变化", "代替分镜表维护镜头连续性"},
			Tradeoffs:   []string{"一个节点对应一个静态媒体目标", "参考图数量和生成方式必须再由模型目录能力匹配"},
			Actions:     []string{"generate_media", "update_prompt", "use_as_reference"},
		}
	case "video":
		return generatedMediaCapabilitySemantics{
			Purpose:     "生成或承载一个连续视频片段；可按实际参考素材执行文生视频、图生视频或多图生视频。",
			GoodFor:     []string{"单镜头文生视频", "单图生视频", "多图参考视频", "已有视频或音频参与的视频生成"},
			NotIdealFor: []string{"承载整部多镜头脚本", "用一个节点代替逐镜审查和维护", "未查询模型能力就假定支持任意参考数量"},
			Tradeoffs:   []string{"一个节点通常对应一个可独立生成和审核的视频片段", "参考类型、数量、时长、画幅、音频和价格受当前模型目录约束"},
			Actions:     []string{"generate_media", "update_prompt", "use_as_reference"},
		}
	case "audio":
		return generatedMediaCapabilitySemantics{
			Purpose:     "生成或承载一个音频素材，用于配音、音色克隆、音乐、音效或视频参考输入。",
			GoodFor:     []string{"文本转语音", "参考音频克隆配音", "参考图生音色", "音乐或音效素材", "为视频提供音频参考"},
			NotIdealFor: []string{"承载分镜结构", "表达画面构图或镜头运动", "代替视频节点"},
			Tradeoffs:   []string{"一个节点对应一个音频目标，可连接文本以及受模型目录支持的参考音频或参考图", "音频类型、参考支持、时长和价格仍以模型目录及任务准入为准"},
			Actions:     []string{"generate_media", "update_prompt", "use_as_reference"},
		}
	default:
		return generatedMediaCapabilitySemantics{}
	}
}

func editableNodeFields(contentPath, contentLabel, contentDescription string) map[string]PatchField {
	return map[string]PatchField{
		"title": {
			Path: "title", Kind: patchKindString, Label: "节点名称", Order: 10, Description: "节点标题", MaxRunes: maxAgentNodeTitleRunes,
		},
		"content": {
			Path: contentPath, Kind: patchKindString, Label: contentLabel, Order: 20, Description: contentDescription, MaxRunes: maxAgentNodeContentRunes,
		},
	}
}

func generatedMetadata(prompt string) map[string]any {
	return map[string]any{"content": "", "prompt": prompt, "composerContent": prompt, "status": "idle"}
}
