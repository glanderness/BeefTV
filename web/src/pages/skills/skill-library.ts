import { scopedLocalStorage } from "@/lib/user-scope";
import type { SkillMutationInput } from "@/services/api/skills";

export const kinds = ["Skill", "提示词", "图片素材", "视频素材"];
export type Draft = { id: string; updatedAt: string; values: SkillMutationInput; idea: string };
const key = "skills.editor.drafts.v1";

export function drafts(): Draft[] {
    try {
        const value = JSON.parse(scopedLocalStorage.getItem(key) || "[]");
        return Array.isArray(value) ? value.filter((row) => row?.values && typeof row.id === "string") : [];
    } catch {
        return [];
    }
}

export function writeDraft(id: string, draft?: Draft) {
    const next = drafts().filter((row) => row.id !== id);
    if (draft) next.unshift(draft);
    const value = JSON.stringify(next);
    scopedLocalStorage.setItem(key, value);
    if (scopedLocalStorage.getItem(key) !== value) throw new Error("本机存储空间不足，未能保存草稿");
    return next;
}

// Keep the user-written notes intact on packages without a type marker.
export function skillType(notes = "") {
    const prefix = kinds.slice(1).find((kind) => notes === "类型：" + kind || notes?.startsWith("类型：" + kind + "\n"));
    return { kind: prefix || "Skill", notes: prefix ? notes.slice(prefix.length + 4) : notes };
}

export function readIds(key: string): string[] {
    let value: unknown;
    try {
        value = JSON.parse(scopedLocalStorage.getItem(key) || "[]");
    } catch {
        return [];
    }
    return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}
