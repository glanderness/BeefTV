import { localMarketSkill, marketInstallationState } from "./market-copy";
import { skillOrigin } from "./skill-catalog";
import type { MarketItem, MarketRelease } from "@/services/api/skill-market";
import type { Skill } from "@/services/api/skills";

export type SkillStatusTone = "active" | "muted" | "update";

export function localSkillStatusLabel(skill: Pick<Skill, "sourceType" | "isOwner" | "isAdded">): {
    label: string;
    tone: SkillStatusTone;
} {
    const origin = skillOrigin(skill).label;
    const enabled = Boolean(skill.isAdded);
    return {
        label: `${origin} · ${enabled ? "已启用" : "未启用"}`,
        tone: enabled ? "active" : "muted",
    };
}

export function marketSkillStatusLabel(
    item: Pick<MarketItem | MarketRelease, "skillId" | "releaseId">,
    installed: Array<Pick<Skill, "sourceType" | "sourceRef" | "sourceCommit" | "isAdded">>,
): {
    label: string;
    tone: SkillStatusTone;
} | undefined {
    const current = localMarketSkill(item.skillId, installed);
    if (!current) return undefined;
    const state = marketInstallationState(item, installed);
    const enabledLabel = current.isAdded ? "已启用" : "未启用";
    if (state === "update") {
        return { label: `已安装 · ${enabledLabel} · 可更新`, tone: "update" };
    }
    return {
        label: `已安装 · ${enabledLabel}`,
        tone: current.isAdded ? "active" : "muted",
    };
}

export function builtinMarketStatusLabel(skill: Pick<Skill, "isAdded">): {
    label: string;
    tone: SkillStatusTone;
} {
    return skill.isAdded ? { label: "官方 · 已启用", tone: "active" } : { label: "官方 · 未启用", tone: "muted" };
}
