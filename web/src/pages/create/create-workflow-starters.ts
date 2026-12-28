import type { AssistantPageStarter } from "@/pages/canvas/canvas-assistant-sidebar";

export const COMMERCIAL_WORKFLOW_STARTERS: readonly AssistantPageStarter[] = [
    {
        id: "viral-video-clone",
        skillId: "viral-video-clone",
        title: "爆款视频复刻",
        shortTitle: "爆款复刻",
        description: "保留参考短片的运镜与节奏，换主角、换商品或做整片画风迁移",
        prompt: "我想复刻一条参考视频的运镜与剪辑节奏：\n- 参考原片：【拖入或选中画布里的视频】\n- 复刻方式：【换主角 / 换商品 / 换画风或世界观 / 借节奏重拍】\n- 替换成：【填入新角色、商品或新世界观描述】\n- 速度与偏好：【快速出片选 Seedance 2.5 Flash / 整段高还原选 HappyWan；16:9 或 9:16；保留原声 / 改中文配音 / 不要背景音乐】\n请先帮我免费拆解镜头并准备好锚点图草稿与低成本 480p 试样，确认满意后再升清交付。",
    },
    {
        id: "short-drama-series",
        skillId: "14811816970252",
        title: "短剧连载创作",
        shortTitle: "短剧连载",
        description: "统一定妆角色与分镜剧情，串联首帧图、有声视频、配音与合规字幕成片",
        prompt: "请陪我一起共创一条带前 3 秒强冲突钩子的短剧项目：先帮我梳理本集剧情和主角/场景设定，画好主角定妆三视图锁定形象和声音，再在画布上按分镜接出首帧图、480p 试样视频与配音配乐，验收通过后升清并加好字幕交付。我的短剧想法如下：",
    },
    {
        id: "product-multilingual-ugc",
        skillId: "product-multilingual-ugc",
        title: "产品图多语种 UGC 带货",
        shortTitle: "多语种带货",
        description: "基于商品图做 3 个 5 秒开头钩子测试与多语原生口播种草片",
        prompt: "我想用商品图做高转化带货短片：先帮我设计 3 个不同吸睛开头的 5 秒钩子版本做对比，并适配目标市场的地道口播配音与字幕。",
    },
    {
        id: "talking-head-auto-edit",
        skillId: "talking-head-auto-edit",
        title: "口播视频自动精剪包装",
        shortTitle: "口播精剪",
        description: "免费去气口加高亮字幕，枯燥机位智能补齐氛围空镜",
        prompt: "请帮我把口播视频精剪包装成成片：先免费切除停顿气口与口误废话、生成对齐的高亮字幕，再挑出单调的讲话片段自动补齐氛围 B-Roll 空镜。",
    },
    {
        id: "beeftv-drama-precheck",
        skillId: "beeftv-drama-precheck",
        title: "微短剧过审与精品预检",
        shortTitle: "短剧预检",
        description: "查黑场静音、穿帮与合规红线，免费补加「AI生成」角标",
        prompt: "请帮我预检待发布的短片：自动排查黑场静音、违规红线、台词字幕错漏与画面穿帮，按需要免费补上「AI生成」角标，并整理出清楚的修改建议。",
    },
];

export const COMMERCIAL_WORKFLOW_STARTERS_EN: readonly AssistantPageStarter[] = [
    {
        id: "viral-video-clone",
        skillId: "viral-video-clone",
        title: "Viral Video Remix",
        shortTitle: "Viral Remix",
        description: "Keep the pacing and camera motion of a reference clip while swapping subjects, products, or visual style",
        prompt: "I want to remix a reference video's camera motion and editing rhythm:\n- Reference clip: [attach video node]\n- Mode: [swap subject / swap product / world & style swap / beat-structure remake]\n- Replace with: [describe new character, product, or setting]\n- Ratio & audio: [16:9 / 9:16; keep original / new voiceover / no BGM]\nStart by analyzing the shots, laying out anchor image drafts, and proposing a low-cost 480p preview before upscaling.",
    },
    {
        id: "short-drama-series",
        skillId: "14811816970252",
        title: "Short Drama & Film Series",
        shortTitle: "Short Drama",
        description: "Lock character turnarounds, build storyboards, and chain first frames, native-audio video, and subtitles",
        prompt: "Help me direct a serialized short film with a strong 3-second hook: first outline the scene and lock character/location lookdev sheets, then lay out storyboard frames, 480p motion previews, audio, and subtitles before final 1080p render. Here is my idea: ",
    },
    {
        id: "product-multilingual-ugc",
        skillId: "product-multilingual-ugc",
        title: "Multilingual Product UGC",
        shortTitle: "Product UGC",
        description: "Turn product photos into 3 A/B 5-second TikTok hooks with native-language voiceover and captions",
        prompt: "Turn my product photos into high-converting short ads: build 3 distinct 5-second hook variations for A/B testing with authentic native-language voiceover and captions.",
    },
    {
        id: "talking-head-auto-edit",
        skillId: "talking-head-auto-edit",
        title: "Talking-Head Auto Edit",
        shortTitle: "Auto Edit",
        description: "Trim silences, add highlighted captions, and fill slow stretches with matching B-roll",
        prompt: "Edit my talking-head footage automatically: cut dead air and stumbles, generate synced captions, and insert atmospheric B-roll over static stretches.",
    },
    {
        id: "beeftv-drama-precheck",
        skillId: "beeftv-drama-precheck",
        title: "Pre-Release QA & Polish",
        shortTitle: "Release QA",
        description: "Detect black frames, audio gaps, visual glitches, and subtitle errors before publishing",
        prompt: "Run a pre-release QA check on my video cut: detect black frames, audio drop-outs, visual continuity issues, and caption errors, and return an actionable fix list.",
    },
];

export function getCommercialWorkflowStarters(isEn: boolean, webMode: boolean): readonly AssistantPageStarter[] {
    if (isEn) return COMMERCIAL_WORKFLOW_STARTERS_EN;
    if (!webMode) return COMMERCIAL_WORKFLOW_STARTERS;
    return COMMERCIAL_WORKFLOW_STARTERS.map((item) => {
        if (item.id === "viral-video-clone") {
            return {
                ...item,
                prompt: item.prompt.replace("先帮我免费拆解镜头", "先帮我通过云端拆解镜头（按额度计费）"),
            };
        }
        if (item.id === "talking-head-auto-edit") {
            return {
                ...item,
                description: "云端去气口与智能字幕，标出枯燥段一键补 B-Roll",
                prompt: "请使用口播视频自动精剪包装工作流：基于云端媒体引擎去除口播素材里的静音气口与卡顿、自动转写高亮字幕，并标记出画面单调的枯燥段给出可一键补充的 B-Roll 方案。",
            };
        }
        if (item.id === "beeftv-drama-precheck") {
            return {
                ...item,
                description: "查红线、同质化与画面穿帮，云端转写台词并出整改报告",
                prompt: "请使用微短剧过审与精品预检工作流：先云端转写并体检我上传的视频黑场静音与台词，排查违规红线、低质同质化套路、字幕错别字与画面穿帮，并输出分级整改报告。",
            };
        }
        return item;
    });
}

const WEB_GUEST_PENDING_DRAFT_KEY = "beeftv.web.pendingGuestDraft";

export function savePendingWebGuestDraft(draft: string): void {
    if (typeof window === "undefined" || !window.sessionStorage) return;
    const trimmed = draft.trim();
    try {
        if (trimmed) {
            window.sessionStorage.setItem(WEB_GUEST_PENDING_DRAFT_KEY, trimmed);
        } else {
            window.sessionStorage.removeItem(WEB_GUEST_PENDING_DRAFT_KEY);
        }
    } catch {
        // Ignore storage errors in restricted contexts.
    }
}

export function consumePendingWebGuestDraft(): string {
    if (typeof window === "undefined" || !window.sessionStorage) return "";
    try {
        const value = window.sessionStorage.getItem(WEB_GUEST_PENDING_DRAFT_KEY)?.trim() ?? "";
        if (value) {
            window.sessionStorage.removeItem(WEB_GUEST_PENDING_DRAFT_KEY);
        }
        return value;
    } catch {
        return "";
    }
}
