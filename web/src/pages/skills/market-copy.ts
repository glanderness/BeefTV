import { getActiveLocale, l as pickLocale } from "@/i18n";
import type { MarketItem, PublishPlan } from "@/services/api/skill-market";
import type { Skill } from "@/services/api/skills";
import { isWebWorkspaceMode } from "@/services/workspace-mode";

export type CapabilityOption = { value: string; label: string; labelEn: string };

export const capabilityOptions: readonly CapabilityOption[] = [
    { value: "beeftv.canvas", label: "BeefTV 画布工具", labelEn: "BeefTV Canvas Tools" },
    { value: "model.image", label: "图片理解模型", labelEn: "Image Understanding Model" },
    { value: "model.video", label: "视频理解模型", labelEn: "Video Understanding Model" },
    { value: "model.audio", label: "音频理解模型", labelEn: "Audio Understanding Model" },
    { value: "desktop.byok", label: "第三方 API / 自持 Key（仅桌面端）", labelEn: "Third-Party API / BYOK (Desktop only)" },
    { value: "desktop.mcp", label: "本机 MCP 扩展（仅桌面端）", labelEn: "Local MCP Integrations (Desktop only)" },
    { value: "desktop.local_control", label: "本机桌面软件控制（仅桌面端）", labelEn: "Local Desktop Control (Desktop only)" },
];

export function getCapabilityOptions(isEn = getActiveLocale() === "en") {
    return capabilityOptions.map((item) => ({ value: item.value, label: isEn ? item.labelEn : item.label }));
}

export function skillRequiresDesktop(requirements?: string[]): boolean {
    if (!Array.isArray(requirements)) return false;
    return requirements.some((req) => String(req || "").trim().toLowerCase().startsWith("desktop."));
}

export function skillMatchesWebEnvironment(
    skill: { requirements?: string[]; locales?: string[] },
    webMode = isWebWorkspaceMode(),
    locale = getActiveLocale(),
): boolean {
    if (!webMode) return true;
    if (skillRequiresDesktop(skill.requirements)) return false;
    const locales = skill.locales;
    if (Array.isArray(locales) && locales.length > 0 && locale) {
        const activeLang = locale.toLowerCase().split("-")[0];
        const matched = locales.some((item) => {
            const candidate = String(item || "").trim().toLowerCase();
            return candidate === locale.toLowerCase() || candidate.split("-")[0] === activeLang;
        });
        if (!matched) return false;
    }
    return true;
}

export function requirementLabel(value: string) {
    const found = capabilityOptions.find((item) => item.value === value);
    if (found) return pickLocale(found.label, found.labelEn);
    return pickLocale(`未确认的能力：${value}`, `Unrecognized capability: ${value}`);
}

export function unsupportedRequirements(values: string[]) {
    return values.filter((value) => !capabilityOptions.some((option) => option.value === value));
}

export function releaseUnsupportedReasons(
    release: { requirements?: string[]; compatibility?: { status: string; reasons: string[] } },
    itemCompatibility?: { status: string; reasons: string[] },
    webMode = isWebWorkspaceMode(),
): string[] {
    const reasons: string[] = [];
    const addReason = (value: string) => {
        const trimmed = value.trim();
        if (trimmed && !reasons.includes(trimmed)) reasons.push(trimmed);
    };
    for (const source of [release.compatibility, itemCompatibility]) {
        if (source?.status === "unsupported") {
            for (const item of source.reasons || []) addReason(item);
        }
    }
    if (webMode && skillRequiresDesktop(release.requirements)) {
        addReason(pickLocale("此技能需要桌面端专属能力，暂不支持网页版", "This skill requires desktop-only capabilities and is unavailable on Web."));
    }
    for (const req of unsupportedRequirements(release.requirements || [])) {
        const label = requirementLabel(req);
        if (!reasons.some((reason) => reason.includes(req))) addReason(label);
    }
    if ((release.compatibility?.status === "unsupported" || itemCompatibility?.status === "unsupported") && reasons.length === 0) {
        addReason(pickLocale("当前环境暂不支持此版本", "This version is not supported in your current environment."));
    }
    return reasons;
}

export function canInstallMarketRelease(options: {
    busy?: boolean;
    installedLoading: boolean;
    installedError?: string;
    installation: "install" | "update" | "installed";
    unsupportedReasons: string[];
}) {
    return !options.busy
        && !options.installedLoading
        && !options.installedError
        && options.installation !== "installed"
        && options.unsupportedReasons.length === 0;
}

export function publicationStatus(status: string) {
    return ({ draft: "草稿", ready_to_submit: "等待确认发布", awaiting_upload_confirmation: "等待确认上传", uploading: "上传结果待核对", needs_preview: "需要刷新预览", awaiting_submit_confirmation: "等待确认发布", rejected: "需要修改", withdrawn: "已撤回", published: "已发布" } as Record<string, string>)[status] || "状态待刷新";
}

export function canSubmitPublication(plan: { status: string; preview?: unknown }, confirmed: boolean) {
    return confirmed && plan.status === "awaiting_submit_confirmation" && Boolean(plan.preview);
}

export function marketInstallationState(release: Pick<MarketItem, "skillId" | "releaseId">, skills: Array<Pick<Skill, "sourceType" | "sourceRef" | "sourceCommit">>): "install" | "update" | "installed" {
    const installed = localMarketSkill(release.skillId, skills);
    if (!installed) return "install";
    return installed.sourceCommit === release.releaseId ? "installed" : "update";
}

// SkillHub also lists user submissions. Display names and artwork are not proof of origin.
const officialMarketIds = new Set(["official-storyboard-text", "official-interview-outline", "official-material-inventory"]);

export function isOfficialMarketId(id: string) {
    return officialMarketIds.has(id);
}

export function isOfficialMarketSkill(item: Pick<MarketItem, "skillId" | "sourceUrl" | "author">) {
    return isOfficialMarketId(item.skillId) && item.author === "BeefTV 官方" && item.sourceUrl === "https://beeftv.cn";
}

// A bundled skill can share an ID and version with a different published package.
export function localMarketSkill<T extends Pick<Skill, "sourceType" | "sourceRef">>(id: string, skills: T[]) {
    return skills.find((skill) => skill.sourceType === "market" && skill.sourceRef === id);
}

export function needsPublicationTargetCorrection(plan: Pick<PublishPlan, "submissionId" | "publicationTarget" | "marketSkillId" | "skillId" | "metadata">) {
    if (plan.submissionId) return false;
    if (plan.publicationTarget === "existing") return !plan.marketSkillId || plan.marketSkillId === plan.skillId || plan.metadata.skillId !== plan.marketSkillId;
    return Boolean(plan.metadata.skillId || plan.marketSkillId);
}
