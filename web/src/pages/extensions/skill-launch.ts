import { scopedLocalStorage } from "@/lib/user-scope";
import type { Skill } from "@/services/api/skills";

const recentKey = "extensions.recentSkills.v1";

export function recentSkills(skills: Skill[]) {
    return recentIds().flatMap(id => skills.filter(skill => skill.skillId === id && skill.isAdded)).slice(0, 4);
}

function recentIds(): string[] {
    try {
        const ids = JSON.parse(scopedLocalStorage.getItem(recentKey) ?? "[]");
        return Array.isArray(ids) ? ids.filter(id => typeof id === "string") : [];
    } catch {
        return [];
    }
}

export function rememberSkill(id: string) {
    scopedLocalStorage.setItem(recentKey, JSON.stringify([id, ...recentIds().filter(value => value !== id)].slice(0, 12)));
}

export function creationPath(skill: Pick<Skill, "skillId">, prompt?: string, canvasId?: string) {
    const params = new URLSearchParams({ skill: skill.skillId });
    if (prompt) params.set("prompt", prompt);
    if (canvasId) params.set("canvasId", canvasId);
    return "/?" + params.toString();
}

const relevantSkills: Record<string, string[]> = {
    video: ["viral-video-clone", "talking-head-auto-edit", "beeftv-drama-precheck"],
    image: ["product-multilingual-ugc", "viral-video-clone"],
    text: ["14811816970252", "beeftv-drama-precheck"],
};

// Only reorder existing choices. Selection, permission and version checks stay in the composer.
export function prioritizeSkills<T extends Pick<Skill, "skillId" | "isAdded">>(skills: T[], kind?: string) {
    const ids = kind && relevantSkills[kind];
    if (!Array.isArray(ids)) return { skills };
    const matches = ids.flatMap(id => skills.filter(skill => skill.isAdded && skill.skillId === id));
    if (!matches.length) return { skills };
    return { skills: [...matches, ...skills.filter(skill => !matches.includes(skill))], suggestedId: matches[0].skillId };
}
