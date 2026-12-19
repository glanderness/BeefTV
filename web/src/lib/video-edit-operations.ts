import { videoLocksFrameRatio } from "@/lib/model-capabilities";

export const VIDEO_EDIT_OPERATION_LABELS = [
    { value: "extend", label: "视频续写" },
    { value: "inpaint", label: "视频局部修改" },
    { value: "replace_element", label: "元素替换" },
    { value: "style_transfer", label: "风格迁移" },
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
    if (videoLocksFrameRatio(profile)) clauses.push("「参考生成」指定首尾帧时比例跟随素材");
    if (supported.some((item) => item.value === "extend")) clauses.push("「视频续写」比例跟随素材");
    const durationLocked = supported.filter((item) => item.value !== "extend").map((item) => `「${item.label}」`);
    if (durationLocked.length) clauses.push(`${durationLocked.join("")}还会跟随原视频时长`);
    if (!clauses.length) return "";
    const suffix = profile.operations.includes("reference_to_video") ? "需要自由设置比例或时长时，请用「参考生成」。" : "";
    return `${clauses.join("；")}。${suffix}`;
}
