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
