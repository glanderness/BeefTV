export const SHORT_DRAMA_SAMPLE_TITLE = "雨夜假面反杀（0 元示例）";

export const SHORT_DRAMA_SAMPLE_SCRIPT = `第1镜【开场钩子·特写】：暴雨砸在落地窗上，沈清一把扯下珍珠项链砸在股权转让书上，冷笑质问：“顾沉，你以为换掉我的体检报告就能独吞沈氏？”
第2镜【身份反转·近景】：顾沉刚想抢过文件，大屏幕突然亮起沈清提前录好的监控原声，全场宾客瞬间哗然。
第3镜【冲突升级·中景】：沈清转身面向镜头，黑色风衣下摆随步伐扬起，保镖推门拦住试图逃跑的顾沉。
第4镜【悬念收尾·特写】：沈清抬眼直视镜头，指尖点亮手机倒计时：“真正的底牌，明早九点准时公开。”`;

export type DramaModelRole =
    | "routine_keyframe"
    | "hero_turnaround"
    | "transparent_layer"
    | "dialogue_lipsync"
    | "trial_480p"
    | "upscale_2x"
    | "replace_element"
    | "style_transfer"
    | "climax_action";

export type DramaModelRecommendation = {
    role: DramaModelRole;
    stageLabel: string;
    primaryModel: string;
    fallbackModel?: string;
    costRationale: string;
};

const MODEL_RECOMMENDATION_TABLE: Record<DramaModelRole, DramaModelRecommendation> = {
    routine_keyframe: {
        role: "routine_keyframe",
        stageLabel: "常规首帧 / 场景母图",
        primaryModel: "gpt-image-2.5",
        fallbackModel: "gpt-image-2.6",
        costRationale: "日产首帧成本更优，文字与商业质感稳定；仅需精细人脸或局部改妆时升档 gpt-image-2.6。",
    },
    hero_turnaround: {
        role: "hero_turnaround",
        stageLabel: "主角定妆 / 三视图锁脸",
        primaryModel: "gpt-image-2.6",
        costRationale: "主角定妆与三视图优先用 gpt-image-2.6 锁定面部特征与服装锚点，避免跨集走形。",
    },
    transparent_layer: {
        role: "transparent_layer",
        stageLabel: "透明底贴片 / 图层拆分",
        primaryModel: "seedream-5.5",
        costRationale: "仅在需要真 Alpha 透明通道或图层拆分时选用；普通不透明首帧走 gpt-image-2.5。",
    },
    dialogue_lipsync: {
        role: "dialogue_lipsync",
        stageLabel: "对白口型 / 剧情口播",
        primaryModel: "minimax-h3-beeftv",
        fallbackModel: "minimax-h3 / seedance-2.5",
        costRationale: "单镜音画同出性价比高，适合高频对白与多版 AB 测；多镜连贯运镜可切 seedance-2.5。",
    },
    trial_480p: {
        role: "trial_480p",
        stageLabel: "480p 低成本试样",
        primaryModel: "seedance-2.5",
        fallbackModel: "minimax-h3-beeftv",
        costRationale: "先用 480p 验证动作与口型连贯性，把试错费用拦截在低清阶段。",
    },
    upscale_2x: {
        role: "upscale_2x",
        stageLabel: "2× 超分升清至 1080p",
        primaryModel: "flashvsr-plus-beeftv",
        costRationale: "试样演戏过关后再批量 2× 超分到 1080p，避免全量高分辨率盲抽重拍。",
    },
    replace_element: {
        role: "replace_element",
        stageLabel: "实拍换角 / 元素替换（≤45s）",
        primaryModel: "happywan",
        fallbackModel: "seedance-2.5-flash",
        costRationale: "一期已上线 45 秒内实拍片段换角走 happywan（replace_element），稳住成功率。",
    },
    style_transfer: {
        role: "style_transfer",
        stageLabel: "风格迁移 / 轻量复刻（≤30s）",
        primaryModel: "seedance-2.5-flash",
        costRationale: "30 秒内短片风格迁移与轻量复刻优先用 seedance-2.5-flash 控本。",
    },
    climax_action: {
        role: "climax_action",
        stageLabel: "高潮打斗 / 高动态运镜",
        primaryModel: "kling-4.0",
        costRationale: "高算力模型集中用在前 3 秒黄金钩子或核心高潮动作镜，不全片无差别启用。",
    },
};

export type ShotModelHintInput = {
    role?: DramaModelRole;
    title?: string;
    action?: string;
    dialogue?: string;
    plotDescription?: string;
};

export function recommendModelForShot(input: DramaModelRole | ShotModelHintInput): DramaModelRecommendation {
    if (typeof input === "string") {
        return MODEL_RECOMMENDATION_TABLE[input];
    }
    if (input.role && input.role in MODEL_RECOMMENDATION_TABLE) {
        return MODEL_RECOMMENDATION_TABLE[input.role];
    }
    const combined = `${input.title ?? ""} ${input.action ?? ""} ${input.dialogue ?? ""} ${input.plotDescription ?? ""}`;
    if (/(透明|贴片|抠图|alpha|图层拆分)/i.test(combined)) {
        return MODEL_RECOMMENDATION_TABLE.transparent_layer;
    }
    if (/(换角|替换人物|replace_element|实拍替换)/i.test(combined)) {
        return MODEL_RECOMMENDATION_TABLE.replace_element;
    }
    if (/(打斗|格斗|爆破|追车|飙车|飞跃|劈砍|摔倒|高潮|武侠|翻滚|撞开)/i.test(combined)) {
        return MODEL_RECOMMENDATION_TABLE.climax_action;
    }
    if ((input.dialogue ?? "").trim().length > 0 || /[“"「『].+[”"」』]/.test(combined) || /(质问|口播|对白|冷笑说|说道)/.test(combined)) {
        return MODEL_RECOMMENDATION_TABLE.dialogue_lipsync;
    }
    if (/(三视图|定妆|角色卡|锁脸)/i.test(combined)) {
        return MODEL_RECOMMENDATION_TABLE.hero_turnaround;
    }
    return MODEL_RECOMMENDATION_TABLE.trial_480p;
}

export type PreflightComplianceItem = {
    id: string;
    title: string;
    toolHint: string;
    costLabel: string;
    description: string;
};

export const PREFLIGHT_COMPLIANCE_ITEMS: PreflightComplianceItem[] = [
    {
        id: "black-freeze-mute",
        title: "黑场（≥3s）/ 冻帧 / 静音故障扫描",
        toolHint: "media.check（0 元本地检测）",
        costLabel: "0 元免费",
        description: "自动识别连续黑屏、画面冻结、无声轨及时间线响度偏移（目标 -14 LUFS）。",
    },
    {
        id: "whisper-redline",
        title: "whisper.cpp 本地台词转写与红线词核查",
        toolHint: "whisper.cpp 本地转写",
        costLabel: "0 元免费",
        description: "本地逐句核查台词错别字、敏感违规词与极端绝对化带货用语，不上传云端。",
    },
    {
        id: "ai-label-pill",
        title: "「AI生成」四角胶囊合规角标",
        toolHint: "canvas.video.add_label",
        costLabel: "0 元免费",
        description: "一键为成片四角叠加规范「AI生成」半透明胶囊角标，满足抖音/红果/视频号标识要求。",
    },
    {
        id: "wechat-1201-proof",
        title: "微信短剧 12-01 AI 制作证明视频与 13 项投稿表",
        toolHint: "beeftv-drama-delivery",
        costLabel: "0 元本地打包",
        description: "导出 30–45s AI 制作过程证明视频（MP4）并预填 13 项微短剧备案投稿表。",
    },
];

export const WECHAT_13_SUBMISSION_FIELDS = [
    "1. 剧集名称（短剧项目名）",
    "2. 集数与单集时长（秒）",
    "3. 题材分类（悬疑反转 / 都市 / 古装 / 剧情带货）",
    "4. 出品方 / 制作主体名称",
    "5. 核心梗概（200 字内）",
    "6. 主要人物小传与关系表",
    "7. AI 生成工具及模型清单（如 gpt-image-2.6 / seedance-2.5 / minimax-h3）",
    "8. 提示词与分镜制作过程留痕（12-01 证明视频 30–45s）",
    "9. 角色音色与配音合规声明（无未经授权真人克隆）",
    "10. 画面「AI生成」显著标识位置与样式说明",
    "11. 台词字幕错别字与敏感词本地核验结论",
    "12. 响度标准确认（-14 LUFS 手机端短剧均衡）",
    "13. 原创版权与素材合法来源承诺书",
] as const;
