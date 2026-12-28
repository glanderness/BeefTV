import { isEnglishLocale, type AppLocale } from "@/i18n";
import {
    officialDownloadUrl,
    officialMembershipUrl,
    officialRegisterUrl,
    officialResetPasswordUrl,
    resolveOfficialSiteOrigin,
} from "@/lib/official-site-urls";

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

const WEB_AUTH_SHOWCASE_REELS_ZH: readonly WebAuthShowcaseReel[] = [
    {
        id: "director-canvas",
        tabLabel: "3D 导演片场",
        headline: "3D 白模锁死机位与走位，一次直出 45 秒大片",
        caption: "先在 3D 片场排好 9 切镜机位与角色走位，再交由画布 Agent 一键直出 1080p 有声成片",
        posterUrl: "/showcase/director3d-titan-45s.webp",
    },
    {
        id: "entity-cards",
        tabLabel: "主体锁定分镜",
        headline: "多剧集角色与场景跨镜头稳定一致",
        caption: "主体卡自动复用人设特征与音色样本，前 3 秒强反转开场到全剧成片不走样",
        posterUrl: "/showcase/seedance25-drama-hook.webp",
    },
    {
        id: "cloud-timeline",
        tabLabel: "有声电影直出",
        headline: "零素材一句话直出带对白、环境音与配乐的短片",
        caption: "在云端画布完成原生音画同步、多轨混音、智能字幕与 1080p/4K 渲染导出",
        posterUrl: "/showcase/h3-t2va-ramen.webp",
    },
    {
        id: "cross-device",
        tabLabel: "爆款运镜复刻",
        headline: "锁死原片爆款运镜与光影，一键换上你的主角",
        caption: "云端与桌面端画布双向同步，网页快速出样、桌面精修一秒衔接",
        posterUrl: "/showcase/happywan-character-swap.webp",
    },
];

const WEB_AUTH_SHOWCASE_REELS_EN: readonly WebAuthShowcaseReel[] = [
    {
        id: "director-canvas",
        tabLabel: "3D Director Stage",
        headline: "Block 9 camera cuts in 3D, render a 45s film in one pass",
        caption: "Lock camera framing and character blocking on the 3D stage, then let BeefTV Agent render 1080p footage with native audio",
        posterUrl: "/showcase/director3d-titan-45s.webp",
    },
    {
        id: "entity-cards",
        tabLabel: "Consistent Characters",
        headline: "Keep subjects and worlds coherent across every cut",
        caption: "Subject cards reuse visual anchors and voice references automatically from the 3-second hook to the finale",
        posterUrl: "/showcase/seedance25-drama-hook.webp",
    },
    {
        id: "cloud-timeline",
        tabLabel: "Cinema Native Audio",
        headline: "Describe one scene for synced dialogue, ambience, and score",
        caption: "Generate native audio-visual takes, mix tracks, burn in subtitles, and export 1080p/4K right in your browser",
        posterUrl: "/showcase/h3-t2va-ramen.webp",
    },
    {
        id: "cross-device",
        tabLabel: "Viral Motion Remix",
        headline: "Keep viral camera motion and lighting, swap the lead",
        caption: "Draft remixes in Web Studio and pick up the exact same cloud canvas on Desktop anytime",
        posterUrl: "/showcase/happywan-character-swap.webp",
    },
];

export const WEB_AUTH_SHOWCASE_REELS: readonly WebAuthShowcaseReel[] = WEB_AUTH_SHOWCASE_REELS_ZH;

export function getWebAuthShowcaseReels(locale?: AppLocale): readonly WebAuthShowcaseReel[] {
    return isEnglishLocale(locale) ? WEB_AUTH_SHOWCASE_REELS_EN : WEB_AUTH_SHOWCASE_REELS_ZH;
}

const WEB_ELIGIBLE_PLAN_SPECS_ZH: readonly WebAuthPlanSpec[] = [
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

const WEB_ELIGIBLE_PLAN_SPECS_EN: readonly WebAuthPlanSpec[] = [
    {
        code: "pro",
        name: "Pro",
        price: "$29",
        period: "/ mo",
        storage: "50 GB Cloud Space · 30-day version history",
        cloudMinutes: "60 cloud media processing minutes / mo",
        highlight: "For solo creators",
    },
    {
        code: "studio",
        name: "Studio Team",
        price: "$89",
        period: "/ mo",
        storage: "200 GB shared cloud · 5 seats included",
        cloudMinutes: "300 cloud media processing minutes / mo",
        highlight: "Shared team compute pool",
    },
];

export const WEB_ELIGIBLE_PLAN_SPECS: readonly WebAuthPlanSpec[] = WEB_ELIGIBLE_PLAN_SPECS_ZH;

export function getWebEligiblePlanSpecs(locale?: AppLocale): readonly WebAuthPlanSpec[] {
    return isEnglishLocale(locale) ? WEB_ELIGIBLE_PLAN_SPECS_EN : WEB_ELIGIBLE_PLAN_SPECS_ZH;
}

export const BEEFTV_ORIGIN_URL = resolveOfficialSiteOrigin();
export const BEEFTV_REGISTER_URL = officialRegisterUrl();
export const BEEFTV_RESET_PASSWORD_URL = officialResetPasswordUrl();
export const BEEFTV_DOWNLOAD_URL = officialDownloadUrl();
export const BEEFTV_CONSOLE_MEMBERSHIP_URL = officialMembershipUrl();
export const WEB_PREVIEW_WORKFLOWS = ["爆款复刻", "多语种带货", "口播精剪", "短剧预检"] as const;

export function getWebPreviewWorkflows(locale?: AppLocale): readonly string[] {
    return isEnglishLocale(locale)
        ? ["Viral Remix", "Multilingual UGC", "Talking-Head Cut", "Pre-Release QA"]
        : WEB_PREVIEW_WORKFLOWS;
}
