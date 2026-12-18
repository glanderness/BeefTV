import { featuredSkillExamples } from "./skill-stories";

export const scenes = ["全部", "完整工作流", "剧本创作", "角色/场景", "分镜与提示词", "剪辑音频", "工具集成"] as const;
export type Scene = (typeof scenes)[number];

const art = new Map<string, [Scene, string?]>(
    Object.entries<[Scene, string?]>({
        "novel-to-manju-agent": ["剧本创作", "comic-script"],
        "ai-drama-reference-art": ["角色/场景", "character-sheet"],
        "seedance-clip-writer": ["分镜与提示词", "shot-script"],
        "14811816970252": ["完整工作流"],
        "beeftv-h3-prompt": ["分镜与提示词", "dialogue-sync"],
        "beeftv-climax-first": ["分镜与提示词", "action-climax"],
        "beeftv-media-review": ["剪辑音频"],
        "beeftv-timeline-deliver": ["剪辑音频"],
        "beeftv-ecosystem": ["工具集成"],
        "viral-video-clone": ["完整工作流"],
        "product-multilingual-ugc": ["完整工作流"],
        "talking-head-auto-edit": ["剪辑音频"],
        "beeftv-canvas-guide": ["工具集成"],
        "beeftv-director-styles": ["角色/场景", "cinematography"],
        "beeftv-drama-precheck": ["剪辑音频"],
        "beeftv-feishu-review": ["工具集成"],
        "beeftv-seed-audio-prompt": ["剪辑音频", "studio-audio"],
        "beeftv-seedream-prompt": ["角色/场景", "image-layers"],
        "beeftv-wan3-prompt": ["分镜与提示词", "audio-storyboard"],
        "beeftv-kling3-prompt": ["分镜与提示词", "dialogue-shot"],
        "beeftv-happywan-prompt": ["分镜与提示词", "long-take"],
        "beeftv-seedance25-prompt": ["分镜与提示词", "upscale"],
        "beeftv-kling4-prompt": ["分镜与提示词", "camera-motion"],
        "beeftv-director-stage": ["角色/场景", "virtual-set"],
    }),
);

// Keep the editorial order independent of when a workspace installed or used a skill.
export function marketBuiltins<T extends { skillId: string; sourceType: string; isOwner: boolean; isPrivate: boolean }>(skills: T[]) {
    const available = new Map(skills.filter(skill => skill.sourceType === "builtin" && !skill.isOwner && !skill.isPrivate)
        .map(skill => [skill.skillId, skill]));
    const result = new Map<string, T>();
    for (const id of art.keys()) {
        const skill = available.get(id);
        if (skill) result.set(id, skill);
    }
    return result;
}

export function discoveryArt(id: string) {
    const [scene, artwork] = art.get(id) ?? ["工具集成"];
    // Published releases have their own source checks and must stay out of marketBuiltins.
    const image = id === "official-storyboard-text" ? "two-shots" : artwork;
    const example = featuredSkillExamples.find((item) => item.skillId === id);
    const cover = example?.posterUrl ?? (image ? `/skill-covers/${image}.webp` : undefined);
    return { scene, cover, example };
}

export function inferScene(name: string): Scene {
    if (/工作流|一条龙|workflow/i.test(name)) return "完整工作流";
    if (/剧本|提纲|小说|scriptwriting/i.test(name)) return "剧本创作";
    if (/分镜|镜头|运镜|提示词|storyboard|prompt/i.test(name)) return "分镜与提示词";
    if (/角色|场景|画面|图像|image/i.test(name)) return "角色/场景";
    if (/剪辑|审片|媒体转换|音频|配音|audio/i.test(name)) return "剪辑音频";
    return "工具集成";
}
