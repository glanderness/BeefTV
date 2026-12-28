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
        headline: "和 BeefTV Agent 一起把创意落地成片",
        caption: "分镜拆解、角色定妆、多段视频联动生成与时间线入轨在同一张画布完成",
        posterUrl: "/showcase/director3d-titan-45s.webp",
    },
    {
        id: "entity-cards",
        tabLabel: "主体锁定分镜",
        headline: "多剧集角色与场景跨镜头稳定一致",
        caption: "主体卡自动复用人设特征与音色样本，跨场次生成不走样",
        posterUrl: "/showcase/seedance25-drama-hook.webp",
    },
    {
        id: "cloud-timeline",
        tabLabel: "云端多轨成片",
        headline: "浏览器直出带字幕与均衡音轨的高清成片",
        caption: "依托云端媒体引擎完成多轨混音、语音转字幕与 1080p/4K 渲染导出",
        posterUrl: "/showcase/h3-t2va-ramen.webp",
    },
    {
        id: "cross-device",
        tabLabel: "爆款运镜复刻",
        headline: "云空间工程在浏览器与桌面客户端双向同步",
        caption: "公司网页起草分镜、回家打开客户端精修，进度与历史版本一秒衔接",
        posterUrl: "/showcase/happywan-character-swap.webp",
    },
];

const WEB_AUTH_SHOWCASE_REELS_EN: readonly WebAuthShowcaseReel[] = [
    {
        id: "director-canvas",
        tabLabel: "3D Director Stage",
        headline: "Turn ideas into edited films with BeefTV Agent",
        caption: "Storyboard shots, lock characters, generate linked video clips, and assemble timelines on one infinite canvas",
        posterUrl: "/showcase/director3d-titan-45s.webp",
    },
    {
        id: "entity-cards",
        tabLabel: "Consistent Characters",
        headline: "Keep subjects and worlds coherent across every cut",
        caption: "Subject cards reuse visual anchors and voice references automatically so scenes stay on-model",
        posterUrl: "/showcase/seedance25-drama-hook.webp",
    },
    {
        id: "cloud-timeline",
        tabLabel: "Cloud Timeline Export",
        headline: "Render crisp multi-track MP4s right in your browser",
        caption: "Mix audio tracks, burn in timed subtitles, and export 1080p/4K deliverables without local setup",
        posterUrl: "/showcase/h3-t2va-ramen.webp",
    },
    {
        id: "cross-device",
        tabLabel: "Viral Motion Remix",
        headline: "Pick up projects between Web Studio and Desktop",
        caption: "Draft storyboards in your browser and refine locally on desktop with synced revisions",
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
