export type ShowcaseCategory = "全部" | "爆款复刻" | "漫剧短剧" | "电商带货" | "口播剪辑";

export const SHOWCASE_CATEGORIES: readonly ShowcaseCategory[] = [
    "全部",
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
        return draft.replace(targetSegment, nextValue);
    }
    if (draft.includes(slotPlaceholder)) {
        return draft.replace(slotPlaceholder, nextValue);
    }
    return `${draft.trimEnd()}\n补充替换要求：${nextValue}`;
}

export function resolveShowcaseSourceVideoUrl(item: CreateShowcaseCase): string {
    return (item.referenceVideoUrl || item.previewVideoUrl || "").trim();
}

export function buildShowcaseUserDraft(
    item: CreateShowcaseCase,
    hint?: ShowcaseReplacementHint | null,
): string {
    if (hint) {
        if (hint.label.startsWith("换")) {
            return `复刻这个同款，帮我${hint.label}`;
        }
        return `按这个同款来制作：${hint.label}`;
    }
    if (item.id === "showcase-viral-character-swap") {
        return "复刻这个同款，帮我把主角换成参考图里的人物";
    }
    if (item.id === "showcase-viral-style-transfer") {
        return "复刻这个同款，把我的视频转成这种画风";
    }
    switch (item.category) {
        case "爆款复刻":
            return "复刻这个同款的运镜和节奏";
        case "漫剧短剧":
            return "按这个同款节奏拍一条短剧";
        case "电商带货":
            return "按这个同款结构拍一条带货视频";
        case "口播剪辑":
            return "按这个同款节奏帮我精剪口播";
    }
}

export function resolveShowcaseSlug(item: CreateShowcaseCase): string {
    return item.slug?.trim() || item.id;
}

export function showcaseSourceLabel(item: CreateShowcaseCase): string {
    return item.source === "community" ? "社区" : "官方";
}

export function buildShowcaseAgentSubmissionText(
    item: CreateShowcaseCase,
    userText: string,
    refNodeId?: string,
    appliedHint?: ShowcaseReplacementHint | null,
): string {
    const trimmed = userText.trim();
    const lines: string[] = [trimmed || buildShowcaseUserDraft(item, appliedHint)];
    if (appliedHint && !trimmed.includes(appliedHint.value)) {
        lines.push(`替换细节：${appliedHint.value}`);
    }
    if (refNodeId) {
        lines.push(`参考原片节点：@[node:${refNodeId}]`);
    }
    const sourceText = item.author?.handle
        ? `${showcaseSourceLabel(item)}（@${item.author.handle}）`
        : showcaseSourceLabel(item);
    const recipe = [
        `[同款案例配方]`,
        `案例ID：${item.id}`,
        `案例Slug：${resolveShowcaseSlug(item)}`,
        `来源：${sourceText}`,
        `案例标题：${item.title}`,
        `原片视频：${resolveShowcaseSourceVideoUrl(item)}`,
        item.templateBundleUrl ? `模板包：${item.templateBundleUrl}` : "",
        `规格：${item.aspect} · ${item.durationLabel}`,
        `模型参考：生图 ${item.defaultImageModel} / 视频 ${item.defaultVideoModel}`,
        item.promptTemplate ? `执行配方：${item.promptTemplate}` : "",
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
        text: buildShowcaseAgentSubmissionText(activeCase, text, seededNodeIds[0], appliedHint),
        nodeIds: seededNodeIds.length ? [...new Set([...attachedIds, ...seededNodeIds])] : attachedIds,
    };
}

const SHOWCASE_PREVIEW_CDN_BASE =
    "https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/static/showcase/v1";

export type ShowcaseMediaKind = "image" | "video" | "none";
export type ShowcaseSource = "official" | "community";
export type ShowcaseCaseKind = "video_clone" | "canvas_template";
export type ShowcaseAuthor = {
    handle: string;
    displayName: string;
    avatarUrl?: string;
};

export type CreateShowcaseCase = {
    id: string;
    slug?: string;
    source?: ShowcaseSource;
    author?: ShowcaseAuthor;
    kind?: ShowcaseCaseKind;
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
    skillId: string;
    slotPlaceholder: string;
    slotMediaKind?: ShowcaseMediaKind;
    slotLabel?: string;
    promptTemplate: string;
    replacementHints: readonly ShowcaseReplacementHint[];
};

export const CREATE_SHOWCASE_CASES: readonly CreateShowcaseCase[] = [
    {
        id: "showcase-viral-character-swap",
        category: "爆款复刻",
        title: "原片运镜不变 · 一键换主角",
        subtitle: "保留爆款切镜、光影与群演互动，仅将原主角替换为你的角色或达人参考图",
        badge: "HappyWan · 换主角",
        phaseTag: "一期已上线 · 短片元素替换",
        durationLabel: "15s",
        aspect: "9:16",
        coverVariant: "viral-swap",
        posterUrl: "/showcase/viral-character-swap.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/viral-character-swap.mp4`,
        defaultImageModel: "gpt-image-2.6",
        defaultVideoModel: "happywan",
        skillId: "viral-video-clone",
        slotPlaceholder: "【替换为你的主角形象或参考图】",
        promptTemplate: "请使用爆款视频复刻第一阶段（短视频元素替换）：保持 15–45 秒参考视频的夜街运镜、闪白转场和霓虹环境不变，调用 HappyWan replace_element 将原视频主角完整替换为【替换为你的主角形象或参考图】，跨语种配音前先分离原片人声并先跑 480p 试样验收。",
        replacementHints: [
            { id: "cyber-girl", label: "换成赛博机车少女", value: "身穿银黑短款机甲夹克的赛博朋克少女（请按我上传的 @图片1 锁脸）" },
            { id: "cat-mask", label: "换成拟人化橘猫主理人", value: "戴复古墨镜、穿工装夹克的拟人化橘猫主理人" },
            { id: "founder", label: "换成真人出镜主理人", value: "我上传参考图中的品牌主理人本尊，保留原片肢体动作与走位" },
        ],
    },
    {
        id: "showcase-viral-style-transfer",
        category: "爆款复刻",
        title: "实拍 Vlog 一键转高燃动画风",
        subtitle: "锁住原视频动作编排与剪辑节拍，整段迁移新海诚质感或赛璐璐动画画风",
        badge: "Seedance 2.5 Flash · 风格迁移",
        phaseTag: "一期已上线 · 短片风格迁移",
        durationLabel: "12s",
        aspect: "16:9",
        coverVariant: "viral-style",
        posterUrl: "/showcase/viral-style-transfer.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/viral-style-transfer.mp4`,
        defaultImageModel: "gpt-image-2.5",
        defaultVideoModel: "seedance-2.5-flash",
        skillId: "viral-video-clone",
        slotPlaceholder: "【替换为目标画风与主题】",
        promptTemplate: "请使用爆款视频复刻第一阶段（短片风格迁移）：保留 12–30 秒参考视频的全部动作与镜头调度节奏，调用 Seedance 2.5 Flash 将全片画面质感转换为【替换为目标画风与主题】，先做前 5 秒 480p 试样再升清。",
        replacementHints: [
            { id: "anime-summer", label: "高饱和日系夏日动画", value: "通透澄澈的高饱和日系夏日动画风格、积雨云逆光与胶片柔焦" },
            { id: "noir-comic", label: "美式硬核暗黑漫画", value: "高对比度美式硬核漫画网点阴影、霓虹冷暖双色打光" },
            { id: "clay-stop", label: "定格黏土治愈微缩风", value: "细腻指纹肌理的手工定格黏土微缩世界质感" },
        ],
    },
    {
        id: "showcase-drama-3s-hook",
        category: "漫剧短剧",
        title: "豪门反转短剧 · 前 3 秒黄金钩子",
        subtitle: "先锁角色三视图再铺分镜，前 3 秒冲突特写起手+低成本 480p 试样验收",
        badge: "Seedance 2.5 · 3秒钩子",
        durationLabel: "30s",
        aspect: "9:16",
        coverVariant: "drama-hook",
        posterUrl: "/showcase/drama-3s-hook.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/drama-3s-hook.mp4`,
        defaultImageModel: "gpt-image-2.5",
        defaultVideoModel: "seedance-2.5",
        skillId: "14811816970252",
        slotPlaceholder: "【替换为短剧题材与开场冲突】",
        promptTemplate: "请制作一条 30 秒竖屏漫剧/微短剧，前 3 秒必须用近景强情绪冲突起手：【替换为短剧题材与开场冲突】。先生成主角与场景锚点图过检，再跑 480p 多镜试样锁定连贯性，最后混音烧录字幕交付。",
        replacementHints: [
            { id: "heiress", label: "真千金宴会反杀", value: "宴会厅泼红酒瞬间，真千金抬眼冷笑亮出股权书，反手让假千金当场社死" },
            { id: "sci-time", label: "倒计时 10 秒重生救妻", value: "大雨夜车祸前最后 3 秒主角睁眼回到十年前婚礼现场" },
            { id: "ancient-court", label: "宫廷暗卫验毒反转", value: "银针黑毒落杯瞬间，看似卑微的小宫女露出九千岁令" },
        ],
    },
    {
        id: "showcase-drama-wuxia-action",
        category: "漫剧短剧",
        title: "高动态武侠对决 · 运镜与过审预检",
        subtitle: "多关键帧物理运镜 + 红线穿帮体检，一键补加「AI生成」合规角标",
        badge: "Kling 4.0 · 高动态",
        durationLabel: "15s",
        aspect: "16:9",
        coverVariant: "drama-wuxia",
        posterUrl: "/showcase/drama-wuxia-action.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/drama-wuxia-action.mp4`,
        defaultImageModel: "gpt-image-2.6",
        defaultVideoModel: "kling-4.0",
        skillId: "beeftv-drama-precheck",
        slotPlaceholder: "【替换为待制作或待过审片段】",
        promptTemplate: "请结合高动态电影运镜与微短剧过审预检要求处理本片：【替换为待制作或待过审片段】。检查合规红线、字幕错字、穿帮闪烁并自动补加规范「AI生成」角标。",
        replacementHints: [
            { id: "bamboo-duel", label: "竹林雨夜飞檐过招", value: "制作一场 5 秒竹林雨夜剑客飞檐对决（Kling 4.0 高动态跟随运镜+原声剑鸣）并做合规体检" },
            { id: "audit-only", label: "直接体检已成片素材", value: "对我即将上传的成片做全套黑场/静音/违规词/穿帮排查并免费加角标" },
        ],
    },
    {
        id: "showcase-ugc-tiktok-3beat",
        category: "电商带货",
        title: "TikTok 15 秒三拍爆品带货",
        subtitle: "0–3s 痛点停滑 -> 3–10s 手持实测质感 -> 10–15s 强种草 CTA，三版 480p AB 测",
        badge: "H3 · 3拍爆品",
        durationLabel: "15s",
        aspect: "9:16",
        coverVariant: "ugc-3beat",
        posterUrl: "/showcase/ugc-tiktok-3beat.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/ugc-tiktok-3beat.mp4`,
        defaultImageModel: "gpt-image-2.5",
        defaultVideoModel: "minimax-h3-beeftv",
        skillId: "product-multilingual-ugc",
        slotPlaceholder: "【替换为你的产品与核心卖点】",
        promptTemplate: "请按 15 秒 TikTok 3 拍带货公式为【替换为你的产品与核心卖点】制作多语种 UGC 视频：先把商品图与真人手持定妆图合成为防走形首帧，再并行跑 3 版 480p 开头钩子 AB 测。",
        replacementHints: [
            { id: "ice-coffee", label: "冷萃便携咖啡液", value: "便携 0 糖冷萃黑咖啡液（主打 3 秒冰水速溶、早八提神不苦涩）" },
            { id: "mini-cam", label: "拇指口袋运动相机", value: "拇指大小磁吸 Vlog 相机（主打 4K 防抖、无感佩戴第一视角）" },
            { id: "neck-pillow", label: "记忆棉护颈旅行枕", value: "可卷叠凉感记忆棉护颈枕（主打长途飞机 360° 承托不歪头）" },
        ],
    },
    {
        id: "showcase-ugc-multilang-matrix",
        category: "电商带货",
        title: "商品图直出英 / 日 / 西三语口播矩阵",
        subtitle: "锁住包装文字与瓶身不变形，一次扩产多国原生口型与本土化字幕",
        badge: "HappyWan · 出海矩阵",
        durationLabel: "10s×3",
        aspect: "9:16",
        coverVariant: "ugc-skincare",
        posterUrl: "/showcase/ugc-multilang-matrix.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/ugc-multilang-matrix.mp4`,
        defaultImageModel: "gpt-image-2.5",
        defaultVideoModel: "happywan",
        skillId: "product-multilingual-ugc",
        slotPlaceholder: "【替换为目标出海语种与产品】",
        promptTemplate: "请基于商品实拍图为【替换为目标出海语种与产品】建立多语种原生口播带货矩阵：先做高保真手持定妆首帧，再用同一组参考分别生成地道口型与对应双语/单语字幕成片。",
        replacementHints: [
            { id: "en-es-jp", label: "美白精华（英/西/日）", value: "烟酰胺透亮精华液，覆盖美区英语、拉美西语与日本日语 3 个版本" },
            { id: "de-fr-us", label: "无线筋膜枪（英/德/法）", value: "超轻静音口袋筋膜枪，覆盖英语、德语与法语 3 个欧洲投流版本" },
        ],
    },
    {
        id: "showcase-talk-broll-auto",
        category: "口播剪辑",
        title: "知识口播去气口 + 高能 B-Roll 自动补镜",
        subtitle: "免费本地秒级切除静音卡顿与废话，智能定位枯燥段并补齐氛围空镜",
        badge: "H3 · 语音拆轨",
        durationLabel: "45s",
        aspect: "9:16",
        coverVariant: "talk-broll",
        posterUrl: "/showcase/talk-broll-auto.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/talk-broll-auto.mp4`,
        defaultImageModel: "gpt-image-2.5",
        defaultVideoModel: "minimax-h3-beeftv",
        skillId: "talking-head-auto-edit",
        slotPlaceholder: "【替换为你的口播主题与风格】",
        promptTemplate: "请对我的口播视频做自动精剪包装：【替换为你的口播主题与风格】。先免费切除气口停顿与语气词、识别真实字幕毫秒对齐高亮关键词，再为超过 4 秒的单调机位段匹配并插入高质量 B-Roll。",
        replacementHints: [
            { id: "ai-news", label: "AI 科技资讯硬核风", value: "AI 前沿产品拆解口播，关键词用亮白/荧光绿高亮卡点，枯燥段补终端代码/芯片空镜" },
            { id: "founder-story", label: "创业复盘真诚访谈风", value: "创始人复盘日常口播，字幕柔和克制，干货处补办公室实景与数据卡片 B-Roll" },
        ],
    },
    {
        id: "showcase-talk-launch-cut",
        category: "口播剪辑",
        title: "产品发布会实录精华 60 秒精剪",
        subtitle: "自动提炼金句章节、重低音转场卡点与双语硬核字幕烧录",
        badge: "H3 · 精剪交付",
        durationLabel: "60s",
        aspect: "16:9",
        coverVariant: "talk-pitch",
        posterUrl: "/showcase/talk-launch-cut.webp",
        previewVideoUrl: `${SHOWCASE_PREVIEW_CDN_BASE}/talk-launch-cut.mp4`,
        defaultImageModel: "gpt-image-2.5",
        defaultVideoModel: "minimax-h3-beeftv",
        skillId: "talking-head-auto-edit",
        slotPlaceholder: "【替换为精剪目标与观众人群】",
        promptTemplate: "请将我的长口播/演示录像浓缩为 60 秒高留存精华短片，面向【替换为精剪目标与观众人群】：先开篇抛结论，保留最具冲击力的实操画面并统一响度到 -14 LUFS 交付成片。",
        replacementHints: [
            { id: "saas-launch", label: "海内外开发者 Launch Video", value: "独立开发者与 AI 团队（英文字幕对齐，快节奏产品 Demo 穿插）" },
            { id: "ecom-training", label: "品牌招商与卖点路演", value: "品牌方与投流操盘手（强调 ROI 与案例结果数据卡点）" },
        ],
    },
];
