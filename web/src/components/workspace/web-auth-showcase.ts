export type WebAuthShowcaseReel = {
    id: string;
    tabLabel: string;
    headline: string;
    caption: string;
    posterUrl: string;
    videoUrl?: string;
};

export type WebAuthPlanSpec = {
    code: string;
    name: string;
    price: string;
    period: string;
    storage: string;
    cloudMinutes: string;
    highlight?: string;
};

/**
 * 首版使用真实画布与成片高清截图作为舞台视觉；
 * 后续只需为对应条目填入 1080p 静音循环 `.mp4` `videoUrl`（建议单段 < 4MB），无需改组件结构。
 */
export const WEB_AUTH_SHOWCASE_REELS: readonly WebAuthShowcaseReel[] = [
    {
        id: "director-canvas",
        tabLabel: "AI 导演画布",
        headline: "和 BeefTV Agent 一起把创意落地成片",
        caption: "分镜拆解、角色定妆、多段视频联动生成与时间线入轨在同一张画布完成",
        posterUrl: "/web-showcase/canvas-agent.webp",
    },
    {
        id: "entity-cards",
        tabLabel: "主体锁定分镜",
        headline: "多剧集角色与场景跨镜头稳定一致",
        caption: "主体卡自动复用人设特征与音色样本，跨场次生成不走样",
        posterUrl: "/web-showcase/entity-cards.webp",
    },
    {
        id: "cloud-timeline",
        tabLabel: "云端多轨成片",
        headline: "浏览器直出带字幕与均衡音轨的高清成片",
        caption: "依托腾讯云端媒体引擎完成多轨混音、语音转字幕与 1080p/4K 渲染导出",
        posterUrl: "/web-showcase/timeline.webp",
    },
    {
        id: "cross-device",
        tabLabel: "跨端实时接力",
        headline: "云空间工程在浏览器与桌面客户端双向同步",
        caption: "公司网页起草分镜、回家打开客户端精修，进度与历史版本一秒衔接",
        posterUrl: "/web-showcase/video-upscale.webp",
    },
];

export const WEB_ELIGIBLE_PLAN_SPECS: readonly WebAuthPlanSpec[] = [
    {
        code: "pro",
        name: "Pro 个人版",
        price: "¥29",
        period: "/ 月",
        storage: "50 GB 个人云空间 · 历史版本 30 天",
        cloudMinutes: "每月赠送 60 分钟云端影音处理",
        highlight: "适合独立创作者",
    },
    {
        code: "studio",
        name: "Studio 团队版",
        price: "¥299",
        period: "/ 月",
        storage: "200 GB 团队共享云 · 含 5 席位",
        cloudMinutes: "每月赠送 300 分钟云端影音处理",
        highlight: "团队共享算力池",
    },
];

export const BEEFTV_ORIGIN_URL = "https://beeftv.cn";
export const BEEFTV_REGISTER_URL = "https://beeftv.cn/register";
export const BEEFTV_RESET_PASSWORD_URL = "https://beeftv.cn/reset";
export const BEEFTV_DOWNLOAD_URL = "https://beeftv.cn/#download";
export const BEEFTV_CONSOLE_MEMBERSHIP_URL = "https://beeftv.cn/console/membership";
export const WEB_PREVIEW_WORKFLOWS = ["爆款复刻", "多语种带货", "口播精剪", "短剧预检"] as const;
