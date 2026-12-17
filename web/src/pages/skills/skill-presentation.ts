// These summaries are for the skill UI. Agent selection still uses the package description.
const builtinSummaries = new Map(Object.entries({
    "novel-to-manju-agent": "把小说改编成漫剧剧本，保留关键情节和原文对白，补齐角色设定与分镜。",
    "ai-drama-reference-art": "为短剧编写角色四视图和场景九宫格提示词，让后续镜头沿用同一套设定。",
    "seedance-clip-writer": "为 Seedance 写视频提示词，按秒安排分镜、人物表演与转场。",
    "14811816970252": "从创意或剧本出发，完成分镜、角色定妆、音视频生成和剪辑交付。",
    "beeftv-h3-prompt": "为 MiniMax H3 编写镜头、对白与音效提示词，让声音与画面同步生成。",
    "beeftv-climax-first": "先打磨短片的高潮镜头，再用首尾帧向前后衔接，保持动作和画面连贯。",
    "beeftv-media-review": "检查视频里的穿帮、画面漂移、黑场和音画错位，定位问题并局部修复。",
    "beeftv-timeline-deliver": "把现有镜头、配音和字幕编入时间线，导出成片或可编辑工程。",
    "beeftv-ecosystem": "接入第三方模型和联网搜索，配置插件与技能，排查接口和任务错误。",
    "viral-video-clone": "用参考视频更换主角、商品或画风，也可借鉴它的运镜和剪辑节奏。",
    "product-multilingual-ugc": "用商品照片制作真人口播带货短片，并输出可用于不同市场的多语言版本。",
    "talking-head-auto-edit": "剪掉口播里的停顿和重复，补上字幕与空镜，保留自然的说话节奏。",
    "beeftv-canvas-guide": "了解画布功能、操作入口和快捷键，解决节点编辑、同步和协作中的常见问题。",
    "beeftv-director-styles": "为短片挑选导演风格，确定镜头、光线和画面的统一方向。",
    "beeftv-drama-precheck": "开拍前检查分镜与首帧，上线前排查穿帮和合规风险，给出整改清单。",
    "beeftv-feishu-review": "连接飞书后，将审片意见对应到画布镜头，便于逐条改稿。",
    "beeftv-dcc-handoff": "将素材或时间线交给 Blender 或达芬奇做预演、剪辑和调色。",
    "beeftv-computer-use": "连接桌面控制后，可在剪映、AE、PS 等应用里协助查看和操作。",
    "beeftv-seed-audio-prompt": "用 Seed Audio 生成对白、拟音和配乐，也可做音轨分离和多语配音。",
    "beeftv-seedream-prompt": "用 Seedream 制作定妆图、局部改图、排版文字或拆分图层。",
    "beeftv-wan3-prompt": "为万相 Wan 3.0 编写音视频分镜，安排镜头时长、环境声和对白。",
    "beeftv-kling3-prompt": "为可灵 Kling 3.0 编写单镜音视频提示词，绑定角色参考和对白音色。",
    "beeftv-happywan-prompt": "为 HappyWan 编写长镜头和接镜提示词，也可按参考视频换角或换风格。",
    "beeftv-seedance25-prompt": "为 Seedance 2.5 编排音画分镜和多图参考，先做低清试样再升清。",
    "beeftv-kling4-prompt": "为可灵 Kling 4 编写高动态镜头和转场提示词，从试样推进到成片。",
    "beeftv-director-stage": "用场景模板或参考图搭建 3D 片场，预演角色走位和多镜头运镜。",
}));

export function skillSummary(description: string, builtinId?: string) {
    return (builtinId && builtinSummaries.get(builtinId)) || description.trim().replace(/\s+/g, " ");
}

export function skillDisplayAuthor(author?: string | null) {
    const name = author?.trim().replace(/^@+\s*/, "") || "";
    return name === "BeefTV 官方" ? "BeefTV" : name;
}
