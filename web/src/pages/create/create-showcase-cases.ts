export type ShowcaseCategory = "全部" | "模型直出" | "爆款复刻" | "漫剧短剧" | "电商带货" | "口播剪辑";

export const SHOWCASE_CATEGORIES: readonly ShowcaseCategory[] = [
    "全部",
    "模型直出",
    "爆款复刻",
    "漫剧短剧",
    "电商带货",
    "口播剪辑",
];

export type ShowcaseCoverVariant =
    | "viral-swap"
    | "viral-style"
    | "drama-hook"
    | "drama-wuxia"
    | "ugc-3beat"
    | "ugc-skincare"
    | "talk-broll"
    | "talk-pitch";

export type ShowcaseReplacementHint = {
    id: string;
    label: string;
    value: string;
};

export type ShowcaseMediaKind = "image" | "video" | "audio" | "image_or_audio" | "none";
export type ShowcaseExecutionMode = "prompt_direct" | "reference_media" | "video_clone" | "multi_step";
export type ShowcaseSource = "official" | "community";
export type ShowcaseCaseKind = "video_clone" | "canvas_template";
export type ShowcaseAuthor = {
    handle: string;
    displayName: string;
    avatarUrl?: string;
};
export type ShowcaseStarterAsset = {
    kind: "image" | "video" | "audio";
    label: string;
    url: string;
    role?: string;
};

export type CreateShowcaseCase = {
    id: string;
    slug?: string;
    source?: ShowcaseSource;
    author?: ShowcaseAuthor;
    kind?: ShowcaseCaseKind;
    mode?: ShowcaseExecutionMode;
    templateBundleUrl?: string;
    category: Exclude<ShowcaseCategory, "全部">;
    title: string;
    subtitle: string;
    badge?: string;
    phaseTag?: string;
    durationLabel: string;
    aspect: "9:16" | "16:9" | "1:1";
    coverVariant: ShowcaseCoverVariant;
    posterUrl: string;
    previewVideoUrl: string;
    referenceVideoUrl?: string;
    defaultImageModel: string;
    defaultVideoModel: string;
    featuredModels?: readonly string[];
    seedReferenceVideo?: boolean;
    hasAudio?: boolean;
    workflowSummary?: string;
    starterAssets?: readonly ShowcaseStarterAsset[];
    skillId: string;
    slotPlaceholder: string;
    slotMediaKind?: ShowcaseMediaKind;
    slotLabel?: string;
    promptTemplate: string;
    replacementHints: readonly ShowcaseReplacementHint[];
};

const SHOWCASE_MODEL_LABELS: Record<string, string> = {
    "minimax-h3-beeftv": "自部署 MiniMax H3",
    "flashvsr-plus-beeftv": "FlashVSR+ 超分",
    "kling-4.5-preview": "Kling 4.5",
    "seedance-2.5": "Seedance 2.5",
    "seedance-2.5-flash": "Seedance 2.5 Flash",
    happywan: "HappyWan",
    "gpt-image-2.6": "GPT Image 2.6",
    "gpt-image-2.5": "GPT Image 2.5",
    "seed-audio-1.5": "Seed Audio 1.5",
    "wand-vega-previs-1.0-flash": "WAND Previs 1.0 Flash",
    "hy-3d-3.6-flash": "混元 3D 3.6 Flash",
    "nano-banana-3": "Nano Banana 3",
};

const SHOWCASE_MODEL_LABELS_EN: Record<string, string> = {
    "minimax-h3-beeftv": "MiniMax H3",
    "flashvsr-plus-beeftv": "FlashVSR+ Upscale",
    "kling-4.5-preview": "Kling 4.5",
    "seedance-2.5": "Seedance 2.5",
    "seedance-2.5-flash": "Seedance 2.5 Flash",
    happywan: "HappyWan",
    "gpt-image-2.6": "GPT Image 2.6",
    "gpt-image-2.5": "GPT Image 2.5",
    "seed-audio-1.5": "Seed Audio 1.5",
    "wand-vega-previs-1.0-flash": "WAND Previs 1.0 Flash",
    "hy-3d-3.6-flash": "Hunyuan 3D 3.6 Flash",
    "nano-banana-3": "Nano Banana 3",
};

export function formatShowcaseModelLabel(modelId: string, isEn = false): string {
    const trimmed = modelId.trim();
    if (isEn) {
        return SHOWCASE_MODEL_LABELS_EN[trimmed] || SHOWCASE_MODEL_LABELS[trimmed] || trimmed;
    }
    return SHOWCASE_MODEL_LABELS[trimmed] || trimmed;
}

export function getShowcaseModeBadge(item: CreateShowcaseCase, isEn = false): string {
    if (isEn) {
        switch (item.mode) {
            case "prompt_direct":
                return "Prompt Direct";
            case "video_clone":
                return "Video Remix";
            case "multi_step":
                return "Multi-Step";
            case "reference_media":
                return item.slotMediaKind === "image_or_audio"
                    ? "Image · Audio Ref"
                    : item.slotMediaKind === "video"
                        ? "Video Auto-Cut"
                        : "Reference Media";
            default:
                return item.slotMediaKind === "none" ? "Prompt Direct" : "Template";
        }
    }
    switch (item.mode) {
        case "prompt_direct":
            return "零素材直出";
        case "video_clone":
            return "原片复刻";
        case "multi_step":
            return "多模态进阶";
        case "reference_media":
            return item.slotMediaKind === "image_or_audio" ? "参考图 · 音频" : item.slotMediaKind === "video" ? "上传视频精剪" : "参考素材进阶";
        default:
            return item.slotMediaKind === "none" ? "零素材直出" : "同款模板";
    }
}

type ShowcaseCaseEnglishCopy = {
    title: string;
    subtitle: string;
    badge?: string;
    workflowSummary?: string;
    slotLabel?: string;
    hintLabels?: Record<string, string>;
};

const SHOWCASE_CASE_EN_COPY: Record<string, ShowcaseCaseEnglishCopy> = {
    "showcase-director3d-titan-45s": {
        title: "3D Director Stage · 45s 9-Cut Action Short",
        subtitle: "Lock 9 camera cuts and blocking in a 3D previs stage, then render a continuous 45s 1080p film with native audio",
        badge: "3D Previs · 45s 9 Cuts",
        workflowSummary: "3D Camera Blocking · Starts with a fast 8s 2-shot preview (local 3D stage or WAND Previs + 720p HappyWan), then scales to a 45s 1080p cut once approved.",
        slotLabel: "character or scene lookdev reference (optional)",
        hintLabels: {
            "titan-kaiju": "Deep-sea mech vs. lava kaiju",
            "cyber-moto": "Rainy neon alley cafe-racer standoff",
            "rooftop-blade": "Stormy rooftop aerial sword duel",
        },
    },
    "showcase-h3-t2va-cinema": {
        title: "One-Line Cinema Clip with Native Audio",
        subtitle: "No assets needed: describe one scene to generate dialogue, ambient sound, and score in a single pass",
        workflowSummary: "Zero-asset direct generation · Composes a 5-part cinematic audio-visual prompt for MiniMax H3 at 480p preview, then 2x upscales to 1080p.",
        hintLabels: {
            "ramen-rain": "Midnight rainy ramen shop monologue",
            "space-window": "Orbital station cupola over Earth",
            "tea-house": "Rainy riverside teahouse & guzheng",
        },
    },
    "showcase-kling45-one-take": {
        title: "High-Motion One-Take Action Shot",
        subtitle: "Prompt-only dynamic tracking shot with fluid physics and synchronized live sound effects",
        workflowSummary: "Zero-asset direct generation · Generates a 480p Kling 4.5 Preview action take with native audio to lock motion before 1080p render.",
        hintLabels: {
            "bamboo-duel": "Rainy bamboo forest sword chase",
            "neon-chase": "Midnight neon overpass supercar drift",
            "sunset-skate": "Sunset rooftop skateboard gap jump",
        },
    },
    "showcase-seedance25-drama-hook": {
        title: "3-Second High-Twist Short Drama Hook",
        subtitle: "Generate a dramatic hero keyframe first, then animate a voiced 3-second retention opener",
        workflowSummary: "Lookdev first, then motion · Generates a keyframe anchor with GPT Image 2.6, then renders a voiced 480p Seedance 2.5 preview.",
        hintLabels: {
            heiress: "Banquet wine-splash heiress reversal",
            "sci-time": "10-second time-loop wedding rescue",
            "ancient-court": "Palace poison-needle reveal",
        },
    },
    "showcase-h3-multimodal-ugc": {
        title: "Product + Voice Multimodal UGC Ad",
        subtitle: "Upload product photos, talent shots, or a voice reference to lock look and voice for short-form commerce",
        workflowSummary: "Multimodal references · Feeds product images and voice clips directly into MiniMax H3, or drafts a handheld product first frame automatically.",
        slotLabel: "product photos, talent image, or voice clip (optional)",
        hintLabels: {
            "ice-coffee": "Cold-brew portable coffee pour",
            "mini-cam": "Magnetic thumb-size vlog camera",
            "serum-bottle": "Brightening glass-dropper serum review",
        },
    },
    "showcase-viral-character-swap": {
        title: "Keep Viral Camera Motion, Swap the Lead",
        subtitle: "Preserve original camera movement, lighting, and crowd action while replacing the hero with your character",
        workflowSummary: "Auto-imports reference clip · Swaps the lead with HappyWan using your character sheet, or generates a turnaround anchor first.",
        slotLabel: "your replacement character reference (optional)",
        hintLabels: {
            "cyber-girl": "Cyberpunk biker heroine",
            "cat-mask": "Streetwear orange-cat creative director",
            "wuxia-lady": "Crimson-robed wuxia swordswoman",
        },
    },
    "showcase-talk-broll-auto": {
        title: "Talking-Head Auto-Cut + B-Roll Fill",
        subtitle: "Strip dead air, burn in highlighted captions, and insert matching cinematic B-roll over slow stretches",
        workflowSummary: "Upload your raw talking-head clip to trim silences and transcribe captions first, then generate matching MiniMax H3 B-roll tracks.",
        slotLabel: "your talking-head video clip",
        hintLabels: {
            "ai-news": "Hardcore AI tech breakdown",
            "founder-story": "Candid founder studio vlog",
        },
    },
};

export function localizeShowcaseCase(item: CreateShowcaseCase, isEn: boolean): CreateShowcaseCase {
    if (!isEn) return item;
    const copy = SHOWCASE_CASE_EN_COPY[item.id];
    if (!copy) return item;
    return {
        ...item,
        title: copy.title,
        subtitle: copy.subtitle,
        ...(copy.badge ? { badge: copy.badge } : {}),
        ...(copy.workflowSummary ? { workflowSummary: copy.workflowSummary } : {}),
        ...(copy.slotLabel ? { slotLabel: copy.slotLabel } : {}),
        replacementHints: copy.hintLabels
            ? item.replacementHints.map((hint) => ({
                ...hint,
                label: copy.hintLabels?.[hint.id] ?? hint.label,
            }))
            : item.replacementHints,
    };
}

export const SHOWCASE_CATEGORY_EN_LABELS: Record<ShowcaseCategory, string> = {
    全部: "All",
    模型直出: "Direct Gen",
    爆款复刻: "Viral Remix",
    漫剧短剧: "Short Drama",
    电商带货: "Commerce UGC",
    口播剪辑: "Talking Head",
};

export function formatShowcaseCategoryLabel(category: ShowcaseCategory, isEn: boolean): string {
    return isEn ? (SHOWCASE_CATEGORY_EN_LABELS[category] ?? category) : category;
}

export function getVisibleShowcaseCategories(cases: readonly CreateShowcaseCase[]): readonly ShowcaseCategory[] {
    const present = new Set(cases.map((item) => item.category));
    return SHOWCASE_CATEGORIES.filter((category) => category === "全部" || present.has(category));
}

export function filterShowcaseCases(
    cases: readonly CreateShowcaseCase[],
    category: ShowcaseCategory,
): readonly CreateShowcaseCase[] {
    return category === "全部" ? cases : cases.filter((item) => item.category === category);
}

export function applyShowcaseHintToDraft(
    draft: string,
    slotPlaceholder: string,
    previousAppliedValue: string | null,
    nextValue: string,
): string {
    const targetSegment = previousAppliedValue ?? slotPlaceholder;
    if (draft.includes(targetSegment)) {
        return draft.replaceAll(targetSegment, nextValue);
    }
    if (draft.includes(slotPlaceholder)) {
        return draft.replaceAll(slotPlaceholder, nextValue);
    }
    return `${draft.trimEnd()}\n补充替换要求：${nextValue}`;
}

export function resolveShowcaseSourceVideoUrl(item: CreateShowcaseCase): string {
    return (item.referenceVideoUrl || item.previewVideoUrl || "").trim();
}

export function shouldSeedShowcaseReferenceVideo(item: CreateShowcaseCase): boolean {
    if (item.seedReferenceVideo === true) return Boolean(resolveShowcaseSourceVideoUrl(item));
    if (item.seedReferenceVideo === false) return false;
    if (item.mode === "prompt_direct") return false;
    return Boolean(item.referenceVideoUrl?.trim());
}

export function buildShowcaseCanvasTitle(
    item: CreateShowcaseCase,
    hint?: ShowcaseReplacementHint | null,
): string {
    const rawCore = item.title
        .replace(/（进阶）/gu, "")
        .split("·")
        .pop()
        ?.trim() || item.title.trim();
    const candidate = hint?.label ? `${rawCore} · ${hint.label}` : rawCore;
    return candidate.length > 28 ? `${candidate.slice(0, 28)}…` : candidate;
}

export function buildShowcaseUserDraft(
    item: CreateShowcaseCase,
    hint?: ShowcaseReplacementHint | null,
    isEn = false,
): string {
    if (isEn) {
        if (hint) {
            if (item.mode === "prompt_direct") {
                return `Create a clip using "${item.title}": ${hint.label}`;
            }
            return `Use "${item.title}" as my template for: ${hint.label}`;
        }
        if (item.id === "showcase-viral-character-swap") {
            return "Keep this reference camera motion and swap the lead character with my own subject";
        }
        switch (item.category) {
            case "模型直出":
                return `Generate a cinema clip with native audio using "${item.title}"`;
            case "爆款复刻":
                return "Remix the camera motion and pacing of this reference clip";
            case "漫剧短剧":
                return "Create a 3-second high-twist short drama opener with this workflow";
            case "电商带货":
                return "Produce a high-converting multimodal product UGC video using this structure";
            case "口播剪辑":
                return "Auto-cut silences, burn in captions, and add matching B-roll to my talking-head clip";
        }
    }
    if (hint) {
        if (item.mode === "prompt_direct") {
            return `用「${item.title}」帮我生成：${hint.label}`;
        }
        if (hint.label.startsWith("换")) {
            return `复刻这个同款，帮我${hint.label}`;
        }
        return `按「${item.title}」这个同款来做：${hint.label}`;
    }
    if (item.id === "showcase-viral-character-swap") {
        return "复刻这个同款，帮我把主角换成我指定的人物";
    }
    switch (item.category) {
        case "模型直出":
            return `用「${item.title}」直接帮我创作一条有声样片`;
        case "爆款复刻":
            return "复刻这个同款的运镜和节奏";
        case "漫剧短剧":
            return "用这个模型能力拍一条前 3 秒强冲突短剧开场";
        case "电商带货":
            return "按这个同款多模态结构拍一条高转化带货视频";
        case "口播剪辑":
            return "用这个流程帮我给口播视频免费去气口、加字幕并补 B-Roll";
    }
}

export function resolveShowcaseSlug(item: CreateShowcaseCase): string {
    return item.slug?.trim() || item.id;
}

export function showcaseSourceLabel(item: CreateShowcaseCase): string {
    return item.source === "community" ? "社区" : "官方";
}

export function parseShowcaseUserMessageDisplay(rawText: string): {
    visibleText: string;
    templateTitle?: string;
    templateSlug?: string;
} {
    const markerIndex = rawText.indexOf("\n\n[同款案例配方]");
    if (markerIndex < 0) {
        const inlineIndex = rawText.indexOf("[同款案例配方]");
        if (inlineIndex < 0) {
            return { visibleText: rawText };
        }
        const block = rawText.slice(inlineIndex);
        const titleMatch = block.match(/^案例标题：(.+)$/m);
        const slugMatch = block.match(/^案例Slug：(.+)$/m);
        return {
            visibleText: rawText.slice(0, inlineIndex).trim(),
            templateTitle: titleMatch?.[1]?.trim() || undefined,
            templateSlug: slugMatch?.[1]?.trim() || undefined,
        };
    }
    const visibleText = rawText.slice(0, markerIndex).trim();
    const block = rawText.slice(markerIndex);
    const titleMatch = block.match(/^案例标题：(.+)$/m);
    const slugMatch = block.match(/^案例Slug：(.+)$/m);
    return {
        visibleText,
        templateTitle: titleMatch?.[1]?.trim() || undefined,
        templateSlug: slugMatch?.[1]?.trim() || undefined,
    };
}

export function buildShowcaseAgentSubmissionText(
    item: CreateShowcaseCase,
    userText: string,
    seededNodeIds?: string | ReadonlyArray<string>,
    appliedHint?: ShowcaseReplacementHint | null,
): string {
    const trimmed = userText.trim();
    const normalizedNodeIds = Array.isArray(seededNodeIds)
        ? seededNodeIds.filter(Boolean)
        : seededNodeIds
            ? [seededNodeIds]
            : [];
    const lines: string[] = [trimmed || buildShowcaseUserDraft(item, appliedHint)];
    if (appliedHint && !trimmed.includes(appliedHint.value)) {
        lines.push(`细节方向：${appliedHint.value}`);
    }
    if (normalizedNodeIds.length > 0) {
        lines.push(`画布预置参考节点：${normalizedNodeIds.map((id) => `@[node:${id}]`).join(" ")}`);
    }
    const resolvedPromptRecipe = item.promptTemplate
        ? (appliedHint
            ? applyShowcaseHintToDraft(item.promptTemplate, item.slotPlaceholder, null, appliedHint.value)
            : item.promptTemplate)
        : "";
    const sourceText = item.author?.handle
        ? `${showcaseSourceLabel(item)}（@${item.author.handle}）`
        : showcaseSourceLabel(item);
    const modelSummary = item.featuredModels?.length
        ? item.featuredModels.join(" / ")
        : `${item.defaultImageModel} / ${item.defaultVideoModel}`;
    const sourceVideoUrl = shouldSeedShowcaseReferenceVideo(item) ? resolveShowcaseSourceVideoUrl(item) : "";
    const recipe = [
        `[同款案例配方]`,
        `案例ID：${item.id}`,
        `案例Slug：${resolveShowcaseSlug(item)}`,
        `来源：${sourceText}`,
        `案例标题：${item.title}`,
        item.mode ? `执行模式：${item.mode}` : "",
        sourceVideoUrl ? `原片视频：${sourceVideoUrl}` : "",
        item.templateBundleUrl ? `模板包：${item.templateBundleUrl}` : "",
        `规格：${item.aspect} · ${item.durationLabel}`,
        `推荐模型：${modelSummary}（生图默认 ${item.defaultImageModel} / 视频默认 ${item.defaultVideoModel}）`,
        item.workflowSummary ? `流程目标：${item.workflowSummary}` : "",
        resolvedPromptRecipe ? `执行配方：${resolvedPromptRecipe}` : "",
    ].filter(Boolean);
    return `${lines.join("\n")}\n\n${recipe.join("\n")}`;
}

export type EnsuredCanvasResult = string | { id: string; seededNodeIds?: string[] };

export function normalizeEnsuredCanvasResult(ensured: EnsuredCanvasResult): { id: string; seededNodeIds: string[] } {
    return typeof ensured === "string"
        ? { id: ensured, seededNodeIds: [] }
        : { id: ensured.id, seededNodeIds: ensured.seededNodeIds ?? [] };
}

export function resolveShowcaseSubmission(
    activeCase: CreateShowcaseCase | null,
    appliedHint: ShowcaseReplacementHint | null | undefined,
    text: string,
    attachedIds: string[],
    seededNodeIds: string[],
): { text: string; nodeIds: string[] } {
    if (!activeCase) return { text, nodeIds: attachedIds };
    return {
        text: buildShowcaseAgentSubmissionText(activeCase, text, seededNodeIds, appliedHint),
        nodeIds: seededNodeIds.length ? [...new Set([...attachedIds, ...seededNodeIds])] : attachedIds,
    };
}

const SHOWCASE_PREVIEW_CDN_BASE =
    "https://cdn.beeftv.cn/static/showcase/v2";
export const SHOWCASE_LEGACY_CDN_BASE =
    "https://cdn.beeftv.cn/static/showcase/v1";
const SHOWCASE_TEMPLATE_CDN_BASE =
    "https://cdn.beeftv.cn/static/showcase/templates";

export const CREATE_SHOWCASE_CASES: readonly CreateShowcaseCase[] = [
    {
        id: "showcase-director3d-titan-45s",
        category: "漫剧短剧",
        mode: "multi_step",
        templateBundleUrl: `${SHOWCASE_TEMPLATE_CDN_BASE}/director3d-titan-45s.zip`,
        badge: "3D 白模锁运镜 · 45s 9 切镜",
        title: "3D 导演台 · 45 秒 9 切镜一镜大片",
        subtitle: "告别运镜抽卡：3D 白模锁死 9 个硬切机位与巨物走位，一次直出 45 秒 1080p 有声大片（点原片参考可看 3D 白模）",
        durationLabel: "45s",
        aspect: "16:9",
        coverVariant: "drama-wuxia",
        posterUrl: "/showcase/director3d-titan-45s.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/director3d-titan-45s.mp4`,
        referenceVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/director3d-titan-45s-previs.mp4`,
        defaultImageModel: "gpt-image-2.6",
        defaultVideoModel: "happywan",
        featuredModels: ["wand-vega-previs-1.0-flash", "gpt-image-2.6", "happywan"],
        seedReferenceVideo: false,
        hasAudio: true,
        workflowSummary: "3D 白模锁运镜 · 默认先跑 8 秒 2 镜低成本试样（本地免费 3D 白模或 WAND Previs + 720p HappyWan），满意后再一键扩至 45 秒 1080p 终片",
        skillId: "beeftv-director-stage",
        slotPlaceholder: "【替换为你的多镜大片题材、角色与镜头冲突】",
        slotMediaKind: "image",
        slotLabel: "主角或场景设定图（可选，不传可由助手先出首帧）",
        promptTemplate: "请使用 BeefTV 3D 导演片场工作流，为我制作一条多镜连贯电影动作短片：【替换为你的多镜大片题材、角色与镜头冲突】。为避免首次试错成本过高，请默认先按「8 秒 2 镜低成本试样」起步：1）普通走位/对峙优先搭免费本地 3D 白模片场，涉及巨型机甲、怪兽或高空腾跃时用 WAND Previs 1.0 Flash 生成 8 秒 2 镜动态白模；2）用 gpt-image-2.6 基于白模第 1 帧精修一张原创高清首帧锁定画风与光影；3）把精修首帧和白模视频一起连入 HappyWan（先用 720p 试样并开启原生音频），等我确认分镜与质感满意后，再由你帮我扩充至 45 秒 9 切镜 1080p 终片。",
        replacementHints: [
            {
                id: "titan-kaiju",
                label: "深海机甲大战熔岩巨兽",
                value: "暴雨暗夜港口，重工业哑光白橙涂装巨型机甲迎战黑曜石熔岩海兽，从低角仰拍对峙切至重拳交锋、熔岩吐息与 35 米火箭跃斩",
            },
            {
                id: "cyber-moto",
                label: "雨夜旧巷复古机车对峙",
                value: "雨夜港风霓虹旧巷，红衣女信使与复古咖啡赛车机车及远景追击者对峙，35mm 低角推镜接平视右环绕",
            },
            {
                id: "rooftop-blade",
                label: "暴雨天台双人凌空剑决",
                value: "暴雨香港高楼天台探照灯光柱下，红衣女武者与深蓝风衣对手隔空对峙，硬切高空俯拍凌空跃斩火星四溅",
            },
        ],
    },
    {
        id: "showcase-h3-t2va-cinema",
        category: "模型直出",
        mode: "prompt_direct",
        title: "一句话直出有声电影短片",
        subtitle: "零素材开拍：一句画面描述直出带对白、环境音与配乐的电影短片",
        durationLabel: "8s",
        aspect: "16:9",
        coverVariant: "viral-style",
        posterUrl: "/showcase/h3-t2va-ramen.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/h3-t2va-ramen.mp4`,
        defaultImageModel: "gpt-image-2.6",
        defaultVideoModel: "minimax-h3-beeftv",
        featuredModels: ["minimax-h3-beeftv", "flashvsr-plus-beeftv"],
        seedReferenceVideo: false,
        hasAudio: true,
        workflowSummary: "零素材直接出片 · 自动使用自部署 MiniMax H3 撰写五段式英文电影音画提示词并生成 480p 试样，满意再一键 2× 升清 1080p",
        skillId: "beeftv-h3-prompt",
        slotPlaceholder: "【替换为你要直出的电影场景、人物动作、对白与声音氛围】",
        slotMediaKind: "none",
        promptTemplate: "请使用自部署 MiniMax H3（model: minimax-h3-beeftv）走零素材文生有声视频（T2VA）流程，围绕【替换为你要直出的电影场景、人物动作、对白与声音氛围】直接创作一条 10 秒 16:9 有声短片：先查明可用模型规格，再严格按 H3 五段式结构把景别运镜、人物表演、精准对白、真实环境音效与氛围配乐写进单个配置齐全的 480p 视频节点并发起确认；不要额外索要参考图，也不要写入占位文案。",
        replacementHints: [
            {
                id: "ramen-rain",
                label: "雨夜深夜拉面馆独白",
                value: "深夜东京小巷暖黄灯笼下的拉面馆：中年店主擦拭热气腾腾的瓷碗，低声对镜头说一句英文对白“It’s still warm, stay a minute.”，门外雨水淅沥落瓦与门铃轻响交织，35mm 胶片推镜特写",
            },
            {
                id: "space-window",
                label: "空间站舷窗回望地球",
                value: "近地轨道空间站观察舱内：宇航员轻飘悬浮在蓝色地球微光前摘下头盔微笑，舱内低频仪器蜂鸣与呼吸声清晰可辨，缓慢环绕镜头拉出孤独与震撼感",
            },
            {
                id: "tea-house",
                label: "雨落古镇茶馆听琴",
                value: "江南古镇临河木窗茶馆：蒸汽从青瓷茶杯袅袅升起，远景细雨击打青石板与若有若无的古筝拨弦声，镜头从雨滴微距滑向凭栏望雨的旅人侧颜",
            },
        ],
    },
    {
        id: "showcase-kling45-one-take",
        category: "模型直出",
        mode: "prompt_direct",
        title: "高动态电影一镜到底",
        subtitle: "零素材开拍：一句描述拉通高燃动作跟拍长镜，动作流畅且自带原生现场音效",
        durationLabel: "6s",
        aspect: "16:9",
        coverVariant: "drama-wuxia",
        posterUrl: "/showcase/kling45-one-take.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/kling45-one-take.mp4`,
        defaultImageModel: "gpt-image-2.6",
        defaultVideoModel: "kling-4.5-preview",
        featuredModels: ["kling-4.5-preview"],
        seedReferenceVideo: false,
        hasAudio: true,
        workflowSummary: "零素材直接出片 · 调用 Kling 4.5 Preview 生成 480p 高动态原生有声一镜试样，验收动作物理感后再切 1080p 出终版",
        skillId: "beeftv-kling4-prompt",
        slotPlaceholder: "【替换为高动态动作与镜头轨迹】",
        slotMediaKind: "none",
        promptTemplate: "请使用 Kling 4.5 Preview（model: kling-4.5-preview）直接生成一条 10 秒 16:9 高动态一镜到底有声短片：【替换为高动态动作与镜头轨迹】。按物理动作轨迹、速度变化、布料与粒子惯性、现场原生音效清晰撰写提示词，先以 480p 试样锁动态，不要把内部术语或空占位文案留给用户。",
        replacementHints: [
            {
                id: "bamboo-duel",
                label: "竹林雨夜飞檐过招",
                value: "雨夜翠绿深竹林，青衫剑客足尖轻点弯竹凌空挥剑斩落雨幕，低机位高速无人机跟拍穿过竹叶，伴随清脆剑鸣与风竹碰撞声",
            },
            {
                id: "neon-chase",
                label: "霓虹立交桥极速追车",
                value: "湿滑反光的午夜高架桥上银色超跑贴弯漂移甩尾，紧贴轮毂与尾翼的低俯穿梭运镜，发动机轰鸣与轮胎抓地啸叫爆发力十足",
            },
            {
                id: "sunset-skate",
                label: "日落天台滑板穿跃",
                value: "金色夕阳逆光下少年踩滑板冲过城市楼顶斜坡纵身豚跳越过通风管，广角鱼眼低角度无缝跟拍，轮滑摩擦声与呼啸晚风同步收音",
            },
        ],
    },
    {
        id: "showcase-seedance25-drama-hook",
        category: "漫剧短剧",
        mode: "prompt_direct",
        title: "前 3 秒强反转短剧开场",
        subtitle: "零素材开拍：先出高颜值冲突首帧定妆图，再生成自带配音的黄金 3 秒高完播开场",
        durationLabel: "6s",
        aspect: "9:16",
        coverVariant: "drama-hook",
        posterUrl: "/showcase/seedance25-drama-hook.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/seedance25-drama-hook.mp4`,
        defaultImageModel: "gpt-image-2.6",
        defaultVideoModel: "seedance-2.5",
        featuredModels: ["gpt-image-2.6", "seedance-2.5"],
        seedReferenceVideo: false,
        hasAudio: true,
        workflowSummary: "先定妆再成片 · 先用 GPT Image 2.6 出主角冲突首帧锚点图，过目后由 Seedance 2.5（开启原生配音）跑 480p 黄金 3 秒试样",
        skillId: "14811816970252",
        slotPlaceholder: "【替换为短剧开场强冲突剧情】",
        slotMediaKind: "none",
        promptTemplate: "请制作一条 9:16 强钩子漫剧/短剧开场，主题为【替换为短剧开场强冲突剧情】。第一步先用 gpt-image-2.6 生成 1 张前 3 秒高冲击力主角近景首帧定妆图（先向用户确认发起），拿到满意首帧后再连线 Seedance 2.5（务必显式开启 generateAudio: true）生成 480p 试样，回复用自然大白话说明接下来准备做的画面。",
        replacementHints: [
            {
                id: "heiress",
                label: "真千金宴会反杀",
                value: "水晶吊灯宴会厅内红酒泼下瞬间，真千金抬眼冷笑亮出股权转让书，全场宾客哗然失色",
            },
            {
                id: "sci-time",
                label: "倒计时 10 秒重生救妻",
                value: "暴雨深夜车祸倒计时最后一秒，主角猛然睁眼回到十年前新婚礼堂门外",
            },
            {
                id: "ancient-court",
                label: "宫廷暗卫银针验毒",
                value: "烛火摇曳的金殿内银针触酒瞬间乌黑，原本低头奉茶的侍女冷眼亮出鎏金暗卫令",
            },
        ],
    },
    {
        id: "showcase-h3-multimodal-ugc",
        category: "电商带货",
        mode: "reference_media",
        title: "参考图 + 音色多模态带货",
        subtitle: "支持上传商品图、模特图或参考音频，锁定外观与声线，生成高转化真人种草成片",
        durationLabel: "8s",
        aspect: "9:16",
        coverVariant: "ugc-skincare",
        posterUrl: "/showcase/h3-multimodal-ugc.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/h3-multimodal-ugc.mp4`,
        defaultImageModel: "gpt-image-2.6",
        defaultVideoModel: "minimax-h3-beeftv",
        featuredModels: ["minimax-h3-beeftv", "gpt-image-2.6"],
        seedReferenceVideo: false,
        hasAudio: true,
        starterAssets: [
            {
                kind: "image",
                label: "冷萃咖啡瓶示例图",
                url: `${SHOWCASE_PREVIEW_CDN_BASE}/starter-coffee-product.webp`,
                role: "商品参考图",
            },
        ],
        workflowSummary: "多模态参考实战 · 已附带的商品图或参考音频会直接喂给自部署 H3 锁定外观与声线；若暂未传图，助手先为你生成手持商品首帧定妆图再出片",
        skillId: "product-multilingual-ugc",
        slotPlaceholder: "【替换为你的商品特点或带货场景】",
        slotMediaKind: "image_or_audio",
        slotLabel: "商品图 / 达人图或参考音频（支持多选，不传也可先文字生图）",
        promptTemplate: "请使用自部署 MiniMax H3 多模态参考（model: minimax-h3-beeftv，支持同时融合图片与参考音频）为【替换为你的商品特点或带货场景】制作 15 秒 9:16 真人种草带货短片。如果用户已经上传商品图/音频，直接把它们接入参考链出 480p 试样；如果暂未传图，先用 gpt-image-2.6 为该商品设计 1 张手持定妆首帧图并征得用户确认，再进入 H3 视频试样，严禁写空占位文案。",
        replacementHints: [
            {
                id: "ice-coffee",
                label: "冷萃便携黑咖啡液",
                value: "0 糖便携冷萃黑咖啡液（特写倒入冰杯瞬间翻涌融合，主打早八 3 秒提神、顺滑不酸涩）",
            },
            {
                id: "mini-cam",
                label: "拇指磁吸口袋相机",
                value: "拇指大小磁吸随身 Vlog 相机（第一视角吸在衣领出街夜景防抖实拍，对比直出通透画质）",
            },
            {
                id: "serum-bottle",
                label: "抗氧精华实测种草",
                value: "玻璃滴管亮肤精华液（自然窗光下达人手背涂抹水润光泽特写，口播语调亲切真诚）",
            },
        ],
    },
    {
        id: "showcase-viral-character-swap",
        category: "爆款复刻",
        mode: "video_clone",
        title: "原片运镜一键换主角",
        subtitle: "保留参考原片的高燃运镜、打光与群演互动，仅把主角换成你的人物图；原片自动导入素材库随时可复刻",
        durationLabel: "4s",
        aspect: "9:16",
        coverVariant: "viral-swap",
        posterUrl: "/showcase/happywan-character-swap.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/happywan-character-swap.mp4`,
        referenceVideoUrl: `${SHOWCASE_LEGACY_CDN_BASE}/viral-character-swap.mp4`,
        defaultImageModel: "gpt-image-2.6",
        defaultVideoModel: "happywan",
        featuredModels: ["happywan", "gpt-image-2.6"],
        seedReferenceVideo: true,
        hasAudio: true,
        workflowSummary: "自动导入参考原片 · 已传主角图时直接按原片运镜做换角 480p 试样；未传图时助手先按你选的造型生成主角定妆图，拒绝空节点卡壳",
        skillId: "viral-video-clone",
        slotPlaceholder: "【替换为你要换上去的新主角形象】",
        slotMediaKind: "image",
        slotLabel: "你的新主角参考图（不传可先由助手生成定妆图）",
        promptTemplate: "请帮用户做短视频原片换主角：画布左侧已导入并准备好本地参考原片节点，请直接用 media.overview / media.check 查看真实规格；如果用户已附带主角参考图，直接用 HappyWan（480p 试样）保留原片运镜、光影和群演将其主角完整替换为【替换为你要换上去的新主角形象】；如果用户还没有传主角图，先用 gpt-image-2.6 为【替换为你要换上去的新主角形象】生成 1 张清晰正面半身定妆锚点图给用户确认（不要提前建填满“等图就位”占位字样的扣费视频空壳，也不要对用户说“路线 C”“4 句替换公式”这类黑话）。",
        replacementHints: [
            {
                id: "cyber-girl",
                label: "换成赛博机车少女",
                value: "身穿银黑短款机甲夹克、冷冽短发的赛博朋克机车少女",
            },
            {
                id: "cat-mask",
                label: "换成拟人化橘猫主理人",
                value: "戴复古墨镜、穿工装夹克的拟人化橘猫潮牌主理人",
            },
            {
                id: "wuxia-lady",
                label: "换成国风红衣侠女",
                value: "身着飘逸赤红刺绣侠客服、腰佩长剑的冷艳国风女侠",
            },
        ],
    },
    {
        id: "showcase-talk-broll-auto",
        category: "口播剪辑",
        mode: "reference_media",
        title: "口播免费去气口 + 自动补空镜",
        subtitle: "本地免费切除静音停顿与语气废话、对齐高亮字幕，并为单调长段自动生成氛围空镜",
        durationLabel: "8s",
        aspect: "9:16",
        coverVariant: "talk-broll",
        posterUrl: "/showcase/h3-talk-broll.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/h3-talk-broll.mp4`,
        defaultImageModel: "gpt-image-2.6",
        defaultVideoModel: "minimax-h3-beeftv",
        featuredModels: ["minimax-h3-beeftv", "seed-audio-1.5"],
        seedReferenceVideo: false,
        hasAudio: true,
        workflowSummary: "不塞假原片 · 上传或拖入你的真实口播视频后，先免费本地去气口和识别字幕，再由自部署 H3 智能补齐氛围 B-Roll",
        skillId: "talking-head-auto-edit",
        slotPlaceholder: "【替换为你的口播主题与期望风格】",
        slotMediaKind: "video",
        slotLabel: "你的口播原片视频（也可进入画布后再上传或从资产库选择）",
        promptTemplate: "请按口播精剪与补镜流程处理用户的真实口播视频（风格方向：【替换为你的口播主题与期望风格】）：如果本轮用户尚未附带口播视频，先简明引导用户点击上传或从资产库选中口播素材；素材就位后免费做静音气口切除与真实字幕转写，再挑出单调片段用自部署 MiniMax H3 补出高匹配度 B-Roll 并排轨成片。",
        replacementHints: [
            {
                id: "ai-news",
                label: "AI 科技资讯硬核风",
                value: "AI 前沿产品拆解口播，关键词亮色卡点字幕，枯燥段补终端代码/算力实验室科技空镜",
            },
            {
                id: "founder-story",
                label: "创业复盘真诚访谈风",
                value: "创始人日常复盘口播，字幕清爽克制，干货段补暖调工作室与笔记本记录特写 B-Roll",
            },
        ],
    },
];
