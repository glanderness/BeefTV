import { localMarketSkill, marketInstallationState } from "./market-copy";
import { skillOrigin } from "./skill-catalog";
import type { MarketItem, MarketRelease } from "@/services/api/skill-market";
import type { Skill } from "@/services/api/skills";
import { l } from "@/i18n";

export type SkillStatusTone = "active" | "muted" | "update";

export function localSkillStatusLabel(skill: Pick<Skill, "sourceType" | "isOwner" | "isAdded">): {
    label: string;
    tone: SkillStatusTone;
} {
    const origin = skillOrigin(skill).label;
    const enabled = Boolean(skill.isAdded);
    return {
        label: `${origin} · ${enabled ? l("已启用", "Enabled") : l("未启用", "Disabled")}`,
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
    const enabledLabel = current.isAdded ? l("已启用", "Enabled") : l("未启用", "Disabled");
    if (state === "update") {
        return { label: `${l("已安装", "Installed")} · ${enabledLabel} · ${l("可更新", "Update available")}`, tone: "update" };
    }
    return {
        label: `${l("已安装", "Installed")} · ${enabledLabel}`,
        tone: current.isAdded ? "active" : "muted",
    };
}

export function builtinMarketStatusLabel(skill: Pick<Skill, "isAdded">): {
    label: string;
    tone: SkillStatusTone;
} {
    return skill.isAdded
        ? { label: l("官方 · 已启用", "Official · Enabled"), tone: "active" }
        : { label: l("官方 · 未启用", "Official · Disabled"), tone: "muted" };
}
