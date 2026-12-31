package operations

import "strings"

// Namespace 描述一组相关能力的统一命名空间，同时供给内置 Pi 扩展命名空间与外部 MCP 分类发现。
type Namespace struct {
	Name         string   `json:"name"`
	Aliases      []string `json:"aliases,omitempty"`
	Description  string   `json:"description"`
	Instructions string   `json:"instructions,omitempty"`
}

// DefaultNamespaces 返回 BeefTV 统一操作层的 7 个稳定能力命名空间（单一真相来源）。
func DefaultNamespaces() []Namespace {
	return []Namespace{
		{
			Name:         "canvas",
			Aliases:      []string{"画布", "画风", "节点", "分组", "连线", "视图", "聚焦", "3D片场", "导演台"},
			Description:  "画布摘要、分组管理、画风卡、节点连线、视图控制、3D片场与素材绑定",
			Instructions: "先读 canvas.digest 或已知节点 canvas.nodes.get，仅在需要长正文/完整结构时读 canvas.get；查询官方精选案例模板用 canvas.showcase.catalog，导入同款案例或工程 ZIP 为新画布用 canvas.project.import；多节点创建简短职责名放最前（项目/镜头名写分组标题）、按阶段分列竖排（列距≥96px、行距≥56px），3 个及以上相关节点优先用 canvas.nodes.create 顶层 groupTitle 或 canvas.region.manage 套分组框；管理可折叠画布分组（创建、收纳/移出节点、折叠/展开、解散分组）用 canvas.region.manage；将分组存为跨项目模板、列出模板、插入到任意画布或删除模板用 canvas.group_template.manage；设置、更新或清除当前画布统一项目画风卡（对图片与视频同时生效）用 canvas.style.set；批量连线、删线与排布移位优先用 canvas.edges.create / canvas.edges.delete / canvas.nodes.move（单次推进版本）；需引导用户看特定节点、跳转时间线播放头或打开面板时用 canvas.ui.control；3D 导演片场 V2 用 director.stage.create / director.cast.block / director.camera.direct / director.stage.inspect / director.export.pack（可选付费混元 3D 道具用 director.prop.generate_3d）；每次写操作携带预期 revision，外部客户端必须提供稳定 operationId。",
		},
		{
			Name:         "storyboard",
			Aliases:      []string{"分镜", "剧本"},
			Description:  "分镜表准备、首帧/视频草稿与按行增删改",
			Instructions: "新短片优先一次调用 canvas.script.prepare 提交 script 与可选首帧/视频草稿模板；爆款拆镜后用 canvas.script.apply_facts 把 MediaFactIR 回填进分镜表（保留原片动态与关键帧绑定）；单镜改动用 canvas.script.row.update 自动同步未手改草稿。",
		},
		{
			Name:         "generate",
			Aliases:      []string{"生成", "模型", "任务", "首尾帧"},
			Description:  "模型目录、参数/首尾帧配置、提案提交与任务管理",
			Instructions: "生成前先用 model.catalog 查可用能力与参数范围；改节点参数前先用 canvas.get 或 canvas.nodes.get 拿当前 expectedRevision，再用 canvas.node.configure / canvas.nodes.configure 按目录里的 ratios/resolutions/scenePresets 写参数（支持 videoStartFrameNodeId/videoEndFrameNodeId/videoMiddleFrameNodeId 显式绑定首尾帧或单尾帧 L2V），最后调用 canvas.generation.submit 生成新节点，已有结束结果的节点原地重做调用 canvas.generation.regenerate（外部客户端需预先冻结报价或等待人工审批时先用 canvas.generation.propose）。",
		},
		{
			Name:         "media",
			Aliases:      []string{"媒体", "审片", "拉片", "反推", "抽帧", "拆图", "拆镜", "分镜拆解", "宫格", "音画分离", "合规标识", "AI标识", "过程证明", "超分", "去字幕", "去水印", "擦除", "转写", "字幕"},
			Description:  "事实提取、拆镜/抽帧/拆图/分音/合规/证明片/超分/擦除与审片",
			Instructions: "事实提取用 media.analyze_facts / media.compile_facts；视频派生处理用 canvas.video.split_shots / extract_frames / separate_audio / add_label / proof_reel 与 canvas.image.split_grid；云端加工用 canvas.media.upscale / canvas.video.smart_erase，网页版云端额度用 media.quota；审片先查 media.overview，客观黑场/静音/响度体检用 media.check，音画细审用 media.review，台词转写字幕用 media.transcribe。",
		},
		{
			Name:         "timeline",
			Aliases:      []string{"时间线", "剪辑", "导出", "成片", "剪映", "CapCut", "草稿"},
			Description:  "时间线编排、局部刷新、本地渲染、一键成片交付与桌面草稿导出",
			Instructions: "优先一次 canvas.timeline.deliver 保存时间线、发起免费本地渲染并建好自动绑定的成片节点；只重做了单镜且剪辑不变时用 refreshNodeIds 局部刷新。桌面端导出剪映专业版 / CapCut 可编辑草稿时先调 canvas.timeline.draft_targets 检测安装与默认目录，再调 canvas.timeline.export_draft（网页版不可用）。",
		},
		{
			Name:         "library",
			Aliases:      []string{"素材库", "资产整理", "项目", "角色", "定妆", "主体卡", "场景卡", "道具卡", "设定集", "风格", "本地目录", "NAS", "文件"},
			Description:  "主体卡、素材整理、设定集、项目检索、本地挂载与文档导出",
			Instructions: "角色/场景/道具设定优先用 asset.entity.upsert（支持 placeOnCanvas）；整理素材文件夹/标签/入库用 asset.organize，查询用 asset.list / asset.get；项目创作设定集用 project.bible.get / project.bible.update，项目内检索用 project.media.search / project.canvas.search；已挂载本地目录/NAS 浏览入库用 localmount.list / localmount.items / localmount.materialize；长文档用 file.read，导出下载卡用 file.export。",
		},
		{
			Name:         "workspace",
			Aliases:      []string{"工作区", "设置", "偏好", "诊断", "排查", "报错", "云同步", "同步", "团队空间", "个人空间", "会员", "自动下载", "声音", "提示音", "铃声", "外观", "主题", "代理", "存储", "清理", "缓存", "技能", "插件", "渠道", "联网搜索", "网页", "工作流", "底层接口"},
			Description:  "工作区设置、诊断、存储清理、云同步、联网、渠道/协议插件与技能",
			Instructions: "设置与偏好用 workspace.settings.get / workspace.settings.update；只读查询账号余额、消费扣费、预扣退差、充值订单与积分有效期批次用 workspace.account.activity；故障排查用 workspace.diagnose；扫描与清理本地缓存与未引用媒体用 workspace.storage.inspect / workspace.storage.cleanup；画布云同步查 workspace.cloud_sync.status（未登录开 account，已登录用 workspace.cloud_sync.set_space 切空间与算力池，或用 list / push / pull / revisions / restore / remove / purge_trash / preferences 同步画布与偏好，或开 cloud_sync 面板）；联网检索与配置用 web.search / web.fetch / workspace.web_search.configure；第三方渠道用 workspace.channel.list / workspace.channel.probe / workspace.channel.upsert；协议插件先 plugin.protocol.inspect / plugin.protocol.validate / plugin.protocol.try 再 plugin.protocol.install，已装插件查 plugin.catalog，安装用 plugin.install；技能管理与投稿用 skill.catalog / skill.draft / skill.publish.prepare / skill.market.install / skill.github.install。",
		},
	}
}

// CategoryForOp 按操作 ID 归入 7 个能力命名空间之一。
func CategoryForOp(id string) string {
	switch {
	case id == "canvas.script.prepare" || strings.HasPrefix(id, "canvas.script."):
		return "storyboard"
	case id == "canvas.node.configure" || id == "canvas.nodes.configure" ||
		id == "model.catalog" || id == "generation.estimate" ||
		strings.HasPrefix(id, "canvas.generation.") || strings.HasPrefix(id, "task."):
		return "generate"
	case id == "canvas.video.extract_frames" || id == "canvas.video.separate_audio" ||
		id == "canvas.video.add_label" || id == "canvas.video.proof_reel" || id == "canvas.video.split_shots" ||
		id == "canvas.image.split_grid" ||
		id == "canvas.media.upscale" || id == "canvas.video.smart_erase" ||
		strings.HasPrefix(id, "media."):
		return "media"
	case strings.HasPrefix(id, "canvas.timeline.") || id == "canvas.project.export":
		return "timeline"
	case strings.HasPrefix(id, "asset.") || strings.HasPrefix(id, "project.") ||
		strings.HasPrefix(id, "file.") || strings.HasPrefix(id, "localmount."):
		return "library"
	case strings.HasPrefix(id, "skill.") || strings.HasPrefix(id, "business.") ||
		strings.HasPrefix(id, "conversation.") || strings.HasPrefix(id, "web.") ||
		strings.HasPrefix(id, "workspace.") || strings.HasPrefix(id, "plugin."):
		return "workspace"
	case strings.HasPrefix(id, "canvas.") || strings.HasPrefix(id, "director.") || id == "agent.guide":
		return "canvas"
	default:
		return "workspace"
	}
}

// CategoryForBusinessPath 按底层业务 REST 路径归入 7 个能力命名空间之一（唯一分类来源）。
func CategoryForBusinessPath(p string) string {
	switch {
	case p == "/resources/merge" || (strings.HasPrefix(p, "/resources/") && (strings.HasSuffix(p, "/frames") || strings.HasSuffix(p, "/separate-audio") || strings.HasSuffix(p, "/crop") || strings.HasSuffix(p, "/trim"))):
		return "media"
	case strings.HasPrefix(p, "/media-upscale") || strings.HasPrefix(p, "/video-subtitle-erase") || strings.HasPrefix(p, "/depth-captures"):
		return "media"
	case strings.HasPrefix(p, "/timeline"):
		return "timeline"
	case strings.HasPrefix(p, "/tasks") || strings.HasPrefix(p, "/creation-runs") || p == "/ai/models":
		return "generate"
	case strings.HasPrefix(p, "/canvas-projects") || strings.HasPrefix(p, "/canvas-folders"):
		return "canvas"
	case strings.HasPrefix(p, "/assets") || strings.HasPrefix(p, "/asset-folders") || strings.HasPrefix(p, "/resources") ||
		strings.HasPrefix(p, "/local-mounts") ||
		strings.HasPrefix(p, "/projects") || strings.HasPrefix(p, "/project-folders") ||
		strings.HasPrefix(p, "/voice-profiles") ||
		strings.HasPrefix(p, "/creation-conversations"):
		return "library"
	default:
		return "workspace"
	}
}

// IsCoreDirectMCPOp 标出外部 MCP 默认直接暴露的高频核心工具；其余操作与底层业务接口统一经分类发现网关按需调用。
func IsCoreDirectMCPOp(id string) bool {
	switch id {
	case "canvas.digest",
		"canvas.get",
		"canvas.nodes.get",
		"canvas.nodes.create",
		"canvas.node.update",
		"canvas.nodes.configure",
		"canvas.edge.create",
		"canvas.script.prepare",
		"model.catalog",
		"canvas.generation.propose",
		"canvas.generation.submit",
		"task.wait",
		"media.overview",
		"media.inspect",
		"media.check",
		"media.review",
		"agent.guide":
		return true
	default:
		return false
	}
}
