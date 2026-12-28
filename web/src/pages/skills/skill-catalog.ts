import type { Skill, SkillCategory } from "@/services/api/skills";
import { l } from "@/i18n";

export const fallbackSkillCategories: SkillCategory[] = [
    { value: "drama", label: "短剧影视" },
    { value: "ecommerce", label: "电商营销" },
    { value: "creative", label: "创意设计" },
    { value: "social", label: "社媒内容" },
    { value: "workflow", label: "协作工作流" },
    { value: "others", label: "其他" },
];

const SKILL_CATEGORY_EN: Record<string, string> = {
    drama: "Film & Drama",
    ecommerce: "E-Commerce",
    creative: "Creative Design",
    social: "Social Media",
    workflow: "Workflows",
    others: "Other",
};

export function skillOrigin(skill: Pick<Skill, "sourceType" | "isOwner">) {
    if (skill.sourceType === "builtin" && !skill.isOwner) return { label: l("官方", "Official"), hint: l("官方维护的原版，创建私人副本后可编辑。", "Officially maintained. Fork a private copy to customize.") };
    if (skill.sourceType === "market") return { label: l("市场", "Market"), hint: l("通过技能市场安装，可检查更新、查看历史版本或创建私人副本。", "Installed from Marketplace. Check updates, inspect versions, or fork a copy.") };
    if (skill.sourceType === "plugin") return { label: l("插件", "Plugin"), hint: l("通过 BeefTV 插件安装的技能。", "Skill provided by a BeefTV plugin.") };
    if (skill.isOwner) return { label: l("我的", "Mine"), hint: l("当前本地副本由你管理，可编辑、投稿和删除。", "Local copy managed by you. Edit, publish, or delete.") };
    return { label: l("已安装", "Installed"), hint: l("通过 BeefTV 安装的技能。", "Installed in BeefTV.") };
}

export function skillCategoryLabel(value: string, categories: SkillCategory[] = fallbackSkillCategories) {
    if (l(false, true) && SKILL_CATEGORY_EN[value]) return SKILL_CATEGORY_EN[value];
    const list = categories.length ? categories : fallbackSkillCategories;
    return list.find((item) => item.value === value)?.label || l("其他", "Other");
}

export function groupSkills(skills: Skill[], categories: SkillCategory[]) {
    const ordered = categories.length ? categories : fallbackSkillCategories;
    return ordered
        .map((category) => ({ ...category, skills: skills.filter((skill) => skill.tag === category.value) }))
        .filter((group) => group.skills.length > 0);
}
