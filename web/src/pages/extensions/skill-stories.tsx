import { SHOWCASE_LEGACY_CDN_BASE } from "../create/create-showcase-cases";

const featuredPrompts = {
    "showcase-viral-style-transfer": { skillId: "viral-video-clone", prompt: "把这段实拍转成赛璐璐动画，保留原片的运镜和节奏，先做一版试样。" },
    "showcase-drama-wuxia-action": { skillId: "beeftv-drama-precheck", prompt: "对这段武侠短剧做过审预检，检查动作衔接、人物一致性和合规风险，列出需要修改的片段。" },
    "showcase-ugc-multilang-matrix": { skillId: "product-multilingual-ugc", prompt: "用这张商品图制作一条 15 秒英文口播，突出使用场景，保持包装文字不变。" },
    "showcase-drama-3s-hook": { skillId: "14811816970252", prompt: "把这个故事改编为反转短剧，先设计开场冲突和角色，再给出分镜。" },
    "showcase-talk-broll-auto": { skillId: "talking-head-auto-edit", prompt: "剪掉口播中的长停顿和重复语句，给关键段落补上空镜，保留自然语气。" },
};

export type SkillExample = {
    id: string;
    skillId: string;
    posterUrl: string;
    previewVideoUrl: string;
    prompt: string;
};

export const featuredSkillExamples: SkillExample[] = Object.entries(featuredPrompts).map(([id, story]) => {
    // Skill stories have their own release cycle, independent of the home feed.
    const slug = id.slice("showcase-".length);
    return { id, ...story, posterUrl: `/showcase/${slug}.webp`, previewVideoUrl: `${SHOWCASE_LEGACY_CDN_BASE}/${slug}.mp4` };
});

export function findSkillExample(skillId: string, caseId: string | null) {
    return featuredSkillExamples.find((entry) => entry.skillId === skillId && entry.id === caseId);
}

const prompts = new Map(Object.entries({
    "novel-to-manju-agent": "把小说第一章改成 90 秒漫剧剧本，保留关键对白。",
    "ai-drama-reference-art": "为女主写一套四视图提示词，统一发型、服装和配色。",
    "seedance-clip-writer": "用 Seedance 写一段 10 秒雨夜追逐戏的分镜提示词。",
    "beeftv-h3-prompt": "把这段对白拆成两个 H3 镜头，标明口型和环境声。",
    "beeftv-climax-first": "以最后的爆炸为高潮，向前补两个能顺接的镜头。",
    "beeftv-media-review": "检查这段视频里的穿帮和闪烁，按时间列出修复建议。",
    "beeftv-timeline-deliver": "按分镜整理时间线，把字幕和配音逐句对齐。",
    "beeftv-ecosystem": "帮我检查模型渠道配置，排查连接失败的原因。",
    "beeftv-canvas-guide": "怎样在画布上用首尾帧生成一段视频？",
    "beeftv-director-styles": "为这个故事推荐两种摄影风格，对比光线和构图。",
    "beeftv-feishu-review": "把飞书里的审片意见按镜头编号整理成修改清单。",
    "beeftv-seed-audio-prompt": "给这段旁白设计一版语速平缓的纪录片配音。",
    "beeftv-seedream-prompt": "保留商品的外形和材质，将背景换成晨光下的厨房。",
    "beeftv-wan3-prompt": "写一段万相 3.0 的车站告别分镜，标明对白和汽笛声。",
    "beeftv-kling3-prompt": "给这场双人对话设计可灵 3.0 的正反打镜头。",
    "beeftv-happywan-prompt": "设计一个穿过街市进入茶楼的连续长镜头。",
    "beeftv-seedance25-prompt": "用两张参考图写一段 Seedance 2.5 的试样提示词。",
    "beeftv-kling4-prompt": "写一段从航拍俯冲到贴地跟拍的可灵运镜提示词。",
    "beeftv-director-stage": "在 3D 片场预演两人擦肩而过的走位，给出三个机位。",
}));

export function builtinPrompt(id?: string) {
    return id && (featuredSkillExamples.find(item => item.skillId === id)?.prompt ?? prompts.get(id));
}
