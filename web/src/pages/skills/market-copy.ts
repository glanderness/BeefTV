export const capabilityOptions = [{ value: "beeftv.canvas", label: "BeefTV 画布工具" }, { value: "model.image", label: "图片理解模型" }, { value: "model.video", label: "视频理解模型" }, { value: "model.audio", label: "音频理解模型" }];
export function requirementLabel(value: string) {
    return capabilityOptions.find(item => item.value === value)?.label || `未确认的能力：${value}`;
}
export function unsupportedRequirements(values: string[]) {
    return values.filter(value => !capabilityOptions.some(option => option.value === value));
}
export function releaseUnsupportedReasons(
    release: { requirements?: string[]; compatibility?: { status: string; reasons: string[] } },
    itemCompatibility?: { status: string; reasons: string[] },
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
    for (const req of unsupportedRequirements(release.requirements || [])) {
        const label = requirementLabel(req);
        if (!reasons.some(reason => reason.includes(req))) addReason(label);
    }
    if ((release.compatibility?.status === "unsupported" || itemCompatibility?.status === "unsupported") && reasons.length === 0) {
        addReason("当前环境暂不支持此版本");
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
import type { MarketItem, PublishPlan } from "@/services/api/skill-market";
import type { Skill } from "@/services/api/skills";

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
    return skills.find(skill => skill.sourceType === "market" && skill.sourceRef === id);
}

export function needsPublicationTargetCorrection(plan: Pick<PublishPlan, "submissionId" | "publicationTarget" | "marketSkillId" | "skillId" | "metadata">) {
    if (plan.submissionId) return false;
    if (plan.publicationTarget === "existing") return !plan.marketSkillId || plan.marketSkillId === plan.skillId || plan.metadata.skillId !== plan.marketSkillId;
    return Boolean(plan.metadata.skillId || plan.marketSkillId);
}
