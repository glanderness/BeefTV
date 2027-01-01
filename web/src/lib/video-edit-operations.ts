import { l } from "@/i18n";
import { videoLocksFrameRatio } from "@/lib/model-capabilities";

export const VIDEO_EDIT_OPERATION_LABELS = [
    { value: "extend", get label() { return l("视频续写", "Extend video"); } },
    { value: "inpaint", get label() { return l("视频局部修改", "Inpaint video"); } },
    { value: "replace_element", get label() { return l("元素替换", "Replace element"); } },
    { value: "style_transfer", get label() { return l("风格迁移", "Style transfer"); } },
] as const;

export type VideoEditOperationLabel = (typeof VIDEO_EDIT_OPERATION_LABELS)[number];

export function supportedVideoEditOperations(operations: readonly string[] | undefined): VideoEditOperationLabel[] {
    if (!operations?.length) return [];
    return VIDEO_EDIT_OPERATION_LABELS.filter((item) => operations.includes(item.value));
}

/** 用与画布模式按钮相同的名称说明各模式的比例/时长跟随规则，只提当前模型支持的模式。 */
export function videoEditModeHelpText(
    profile: { operations: readonly string[]; frameRatioAdaptive?: boolean; taskTypeConstraints?: boolean } | undefined,
): string {
    if (!profile) return "";
    const supported = supportedVideoEditOperations(profile.operations);
    const clauses: string[] = [];
    if (videoLocksFrameRatio(profile)) clauses.push(l("「参考生成」指定首尾帧时比例跟随素材", "In Reference mode, aspect ratio follows the media when start/end frames are set"));
    if (supported.some((item) => item.value === "extend")) clauses.push(l("「视频续写」比例跟随素材", "Extend video follows the source aspect ratio"));
    const durationLocked = supported.filter((item) => item.value !== "extend").map((item) => l(`「${item.label}」`, `"${item.label}"`));
    if (durationLocked.length) clauses.push(l(`${durationLocked.join("")}还会跟随原视频时长`, `${durationLocked.join(", ")} also match the source duration`));
    if (!clauses.length) return "";
    const suffix = profile.operations.includes("reference_to_video") ? l("需要自由设置比例或时长时，请用「参考生成」。", "To set ratio or duration freely, use Reference mode.") : "";
    return l(`${clauses.join("；")}。${suffix}`, `${clauses.join("; ")}.${suffix ? ` ${suffix}` : ""}`);
}
