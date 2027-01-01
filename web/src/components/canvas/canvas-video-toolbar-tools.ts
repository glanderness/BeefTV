import type { ReactNode } from "react";
import { l } from "@/i18n";
import type { NodeToolbarGroup } from "@/lib/canvas/tool-registry";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import type { CanvasNodeData } from "@/types/canvas";

export type ToolbarTool = {
    section?: string;
    description?: string;
    id: string;
    label: string;
    icon: ReactNode;
    onClick: () => void;
    group: NodeToolbarGroup;
    order: number;
    active?: boolean;
    danger?: boolean;
    disabled?: boolean;
};

export type VideoToolbarInput = {
    registryToolbarTools: ToolbarTool[];
    onExtractVideoFrames: (preset: "current" | "first" | "last") => void;
};

export type VideoToolbarSections = {
    videoProcessingTools: ToolbarTool[];
    videoSettingsTools: ToolbarTool[];
    inlineKeyframeTools: ToolbarTool[];
};

export const VIDEO_PROCESSING_LOCAL_SECTION = "本地处理";
export const VIDEO_PROCESSING_WEB_SECTION = "云端剪辑与拆解";
export const VIDEO_PROCESSING_POST_SECTION = "后期剪辑";
export const VIDEO_PROCESSING_CLOUD_SECTION = "云端处理";

const VIDEO_PROCESSING_LOCAL_IDS = new Set([
    "trimRegenerate",
    "splitVideoShots",
    "cropVideo",
    "extractAudio",
]);

const VIDEO_PROCESSING_POST_IDS = new Set([
    "subtitles",
    "timeline",
]);

const VIDEO_PROCESSING_CLOUD_IDS = new Set([
    "ai-upscale",
    "videoDubbing",
    "videoTranslation",
    "videoStemSeparation",
    "subtitleErase",
    "watermarkErase",
    "privacyProtect",
    "depthCapture",
]);

const VIDEO_PROCESSING_IDS = [
    "trimRegenerate",
    "splitVideoShots",
    "cropVideo",
    "extractAudio",
    "subtitles",
    "timeline",
    "ai-upscale",
    "videoDubbing",
    "videoTranslation",
    "videoStemSeparation",
    "subtitleErase",
    "watermarkErase",
    "privacyProtect",
    "depthCapture",
];

function assignVideoProcessingSection(tool: ToolbarTool): ToolbarTool {
    if (VIDEO_PROCESSING_LOCAL_IDS.has(tool.id)) {
        return { ...tool, section: isWebWorkspaceMode() ? l(VIDEO_PROCESSING_WEB_SECTION, "Cloud Edit & Split") : l(VIDEO_PROCESSING_LOCAL_SECTION, "Local Processing") };
    }
    if (VIDEO_PROCESSING_POST_IDS.has(tool.id)) {
        return { ...tool, section: l(VIDEO_PROCESSING_POST_SECTION, "Post-Production") };
    }
    if (VIDEO_PROCESSING_CLOUD_IDS.has(tool.id)) {
        return { ...tool, section: l(VIDEO_PROCESSING_CLOUD_SECTION, "Cloud Processing") };
    }
    return tool;
}

export function groupToolbarToolsBySection(tools: ToolbarTool[]): Array<{ section?: string; tools: ToolbarTool[] }> | null {
    const distinctSections = new Set<string>();
    for (const tool of tools) {
        if (tool.section?.trim()) distinctSections.add(tool.section.trim());
    }
    if (distinctSections.size < 2) return null;

    const groups: Array<{ section?: string; tools: ToolbarTool[] }> = [];
    const bySection = new Map<string, { section?: string; tools: ToolbarTool[] }>();
    for (const tool of tools) {
        const key = tool.section?.trim() || "";
        if (!key) {
            groups.push({ tools: [tool] });
            continue;
        }
        let bucket = bySection.get(key);
        if (!bucket) {
            bucket = { section: key, tools: [] };
            bySection.set(key, bucket);
            groups.push(bucket);
        }
        bucket.tools.push(tool);
    }
    return groups;
}

function selectTools(tools: ToolbarTool[], ids: string[]) {
    return ids.flatMap((id) => {
        const tool = tools.find((entry) => entry.id === id);
        return tool ? [tool] : [];
    });
}

export function resolveMediaNodeSettingsTools(
    tools: ToolbarTool[],
    media: "image" | "video",
    options?: { includeInfo?: boolean },
) {
    const [replace, aspectRatio] = media === "image" ? ["replace", "resize"] : ["uploadVideo", "video-aspect-ratio"];
    const includeInfo = options?.includeInfo ?? !tools.some((tool) => tool.id === "generationInfo");
    return selectTools(tools, includeInfo ? [replace, aspectRatio, "node-lock", "info"] : [replace, aspectRatio, "node-lock"]);
}

export function resolveVideoToolbarSections(input: VideoToolbarInput): VideoToolbarSections {
    const videoProcessingTools = selectTools(input.registryToolbarTools, VIDEO_PROCESSING_IDS).map(assignVideoProcessingSection);
    const videoSettingsTools = resolveMediaNodeSettingsTools(input.registryToolbarTools, "video");
    const videoKeyframeTool = input.registryToolbarTools.find((tool) => tool.id === "extractFrames");
    const keyframeTools: ToolbarTool[] = videoKeyframeTool
        ? [
              { ...videoKeyframeTool, id: "keyframe-current", label: l("截取当前帧", "Capture Current Frame"), onClick: () => input.onExtractVideoFrames("current") },
              { ...videoKeyframeTool, id: "keyframe-first", label: l("截取首帧", "Capture First Frame"), onClick: () => input.onExtractVideoFrames("first") },
              { ...videoKeyframeTool, id: "keyframe-last", label: l("截取尾帧", "Capture Last Frame"), onClick: () => input.onExtractVideoFrames("last") },
          ]
        : [];

    return {
        videoSettingsTools,
        videoProcessingTools,
        inlineKeyframeTools: keyframeTools,
    };
}

export type VideoRemixToolHandlers = {
    onAskAssistant?: (node: CanvasNodeData, prompt?: string, options?: { autoSend?: boolean }) => void;
    onOpenGroupTemplates?: () => void;
    onVideoEditOperation?: (node: CanvasNodeData, operation: "extend" | "inpaint" | "replace_element" | "style_transfer") => void;
    onVideoRetake?: (node: CanvasNodeData) => void;
    onReversePrompt: (node: CanvasNodeData) => void;
};

export function buildVideoRemixToolbarTools(node: CanvasNodeData, handlers: VideoRemixToolHandlers): ToolbarTool[] {
    return [
        ...(handlers.onAskAssistant
            ? [
                  {
                      id: "video-viral-clone-assistant",
                      label: l("爆款复刻（助手）", "Viral Clone (Assistant)"),
                      description: l("拆解镜头节奏，引导换主角、换世界观或低成本试样", "Break down pacing and swap subject, world, or style with low-cost drafts"),
                      icon: null,
                      group: "process" as const,
                      order: 0,
                      onClick: () =>
                          handlers.onAskAssistant?.(
                              node,
                              l(
                                  "请使用爆款视频复刻工作流帮我复刻这条视频：先拆解原片镜头与声音节奏；我想把【原主体或场景】替换为【填写新角色/新商品/新画风】，先给低成本 480p 试样方案再开跑。",
                                  "Please clone this video using the viral clone workflow: break down the shot pacing and audio first, then replace [original subject or scene] with [new character/product/style]. Start with a low-cost 480p draft plan before generating.",
                              ),
                              { autoSend: false },
                          ),
                  },
              ]
            : []),
        ...(handlers.onOpenGroupTemplates
            ? [
                  {
                      id: "video-apply-clone-template",
                      label: l("套用复刻分组模板", "Apply Clone Template"),
                      description: l("打开官方可填空模板，放入原片与新主角/画风图即跑", "Open an official fill-in template with the source clip and your new reference"),
                      icon: null,
                      group: "process" as const,
                      order: 0.5,
                      onClick: () => handlers.onOpenGroupTemplates?.(),
                  },
              ]
            : []),
        ...(handlers.onVideoEditOperation
            ? [
                  { id: "video-replace-element", label: l("元素替换", "Replace Element"), icon: null, group: "process" as const, order: 1, onClick: () => handlers.onVideoEditOperation?.(node, "replace_element") },
                  { id: "video-style-transfer", label: l("风格迁移", "Style Transfer"), description: l("画风重绘（720p 约 5–8 分钟，建议先选 480p 试跑确认画风）", "Restyle video (720p takes ~5–8 min; try a 480p draft first)"), icon: null, group: "process" as const, order: 2, onClick: () => handlers.onVideoEditOperation?.(node, "style_transfer") },
                  { id: "video-extend", label: l("视频续写", "Extend Video"), icon: null, group: "process" as const, order: 3, onClick: () => handlers.onVideoEditOperation?.(node, "extend") },
                  { id: "video-inpaint", label: l("视频局部修改", "Video Inpaint"), icon: null, group: "process" as const, order: 4, onClick: () => handlers.onVideoEditOperation?.(node, "inpaint") },
              ]
            : []),
        ...(handlers.onVideoRetake
            ? [{ id: "video-retake", label: l("片段重拍", "Retake Clip"), icon: null, group: "process" as const, order: 5, onClick: () => handlers.onVideoRetake?.(node) }]
            : []),
        { id: "video-reverse-prompt", label: l("反推提示词", "Reverse Prompt"), icon: null, group: "process" as const, order: 6, onClick: () => handlers.onReversePrompt(node) },
    ];
}
