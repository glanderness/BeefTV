import { isFileUploadOverlayActive } from "@/lib/canvas/canvas-file-upload";
import { l } from "@/i18n";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { ToolbarTool } from "./canvas-video-toolbar-tools";

export type NodeAgentQuickAction = {
    id: string;
    label: string;
    description: string;
    prompt?: string;
};

/**
 * 为画布单节点悬浮工具栏生成按节点类型定制的 1 步问助手动作列表。
 * 所有预设都带入规范 `@[node:<id>]` 引用且不自动扣费发送，先让用户预览确认。
 */
export function buildNodeAgentQuickActions(node: CanvasNodeData): NodeAgentQuickAction[] {
    if (isFileUploadOverlayActive(node.metadata)) return [];
    const mention = `@[node:${node.id}]`;
    const hasMedia = Boolean(node.metadata?.content || node.metadata?.storageKey);

    switch (node.type) {
        case CanvasNodeType.Image:
            if (!hasMedia) {
                return [{
                    id: "free",
                    label: l("让助手帮我生成画面…", "Ask Assistant to generate an image…"),
                    description: l("打开右侧助手并自动带入当前图片节点", "Open the assistant with this image node attached"),
                }];
            }
            return [
                {
                    id: "free",
                    label: l("自由改图", "Edit Image"),
                    description: l("带上此图，自由描述修改需求", "Attach this image and describe any changes"),
                },
                {
                    id: "image-to-video",
                    label: l("图生视频", "Image to Video"),
                    description: l("以此图为首帧或参考", "Use this image as a first frame or reference"),
                    prompt: l(
                        `${mention} 请以这张图为基础，帮我生成一段流畅的动态视频。`,
                        `${mention} Using this image as a base, please generate a smooth animated video.`,
                    ),
                },
                {
                    id: "replace-or-restyle",
                    label: l("换人换画风", "Swap Subject or Style"),
                    description: l("保留构图，替换主角或画风", "Keep composition and replace the subject or style"),
                    prompt: l(
                        `${mention} 请保留原图构图，把画面里的主角或风格调整为：`,
                        `${mention} Keep the original composition and change the subject or style to: `,
                    ),
                },
                {
                    id: "derive-angles",
                    label: l("多角度分镜", "Multi-Angle Shots"),
                    description: l("生成不同景别和机位的画面", "Generate shots from different angles and framing"),
                    prompt: l(
                        `${mention} 请参考这张图的角色与风格，帮我延展一组不同景别的镜头画面。`,
                        `${mention} Using the character and style from this image, generate a set of shots with different framing and camera angles.`,
                    ),
                },
            ];
        case CanvasNodeType.Video:
            if (!hasMedia) {
                return [{
                    id: "free",
                    label: l("让助手帮我生成视频…", "Ask Assistant to generate a video…"),
                    description: l("打开右侧助手并自动带入当前视频节点", "Open the assistant with this video node attached"),
                }];
            }
            return [
                {
                    id: "free",
                    label: l("自由修改", "Edit Video"),
                    description: l("带上视频，描述修改需求", "Attach this video and describe any changes"),
                },
                {
                    id: "replace-subject",
                    label: l("替换元素", "Replace Element"),
                    description: l("替换主角或商品，保留运镜", "Replace a subject or product while keeping camera motion"),
                    prompt: l(
                        `${mention} 请保留原视频运镜与节奏，把画面里的主角替换为：`,
                        `${mention} Keep the original camera motion and pacing, and replace the main subject with: `,
                    ),
                },
                {
                    id: "style-transfer",
                    label: l("转换画风", "Style Transfer"),
                    description: l("保留动作和节奏，更换画风", "Keep motion and pacing while changing visual style"),
                    prompt: l(
                        `${mention} 请保留这段视频的动作与节奏，把整体画风改为：`,
                        `${mention} Keep the motion and pacing of this video, and change the overall style to: `,
                    ),
                },
                {
                    id: "edit-and-audio",
                    label: l("剪辑配音", "Edit & Audio"),
                    description: l("优化剪辑、配音和配乐", "Improve pacing, voiceover, and music"),
                    prompt: l(
                        `${mention} 请帮我检查这段视频的节奏与声音，并做剪辑或配音优化。`,
                        `${mention} Please review the pacing and audio of this video and suggest or apply editing and voiceover improvements.`,
                    ),
                },
            ];
        case CanvasNodeType.Audio:
            if (!hasMedia) {
                return [{
                    id: "free",
                    label: l("让助手帮我生成音频…", "Ask Assistant to generate audio…"),
                    description: l("打开右侧助手并自动带入当前音频节点", "Open the assistant with this audio node attached"),
                }];
            }
            return [
                {
                    id: "free",
                    label: l("交给助手处理…", "Ask Assistant to edit…"),
                    description: l("打开右侧助手并自动带入当前音频引用", "Open the assistant with this audio attached"),
                },
                {
                    id: "audio-to-video",
                    label: l("根据音频配画面 / 口播视频", "Create Visuals from Audio"),
                    description: l("请助手按音频台词与节奏设计分镜与配套画面", "Plan shots and visuals to match the audio script and pacing"),
                    prompt: l(
                        `${mention} 请根据这段音频内容，帮我规划分镜并生成配套画面。`,
                        `${mention} Based on this audio, please plan a storyboard and generate matching visuals.`,
                    ),
                },
            ];
        case CanvasNodeType.Text:
            return [
                {
                    id: "free",
                    label: l("交给助手扩写 / 润色…", "Expand / Polish with Assistant…"),
                    description: l("打开右侧助手并自动带入当前文案引用", "Open the assistant with this text node attached"),
                },
                {
                    id: "text-to-storyboard",
                    label: l("一键拆成分镜并开拍", "Break into Storyboard"),
                    description: l("请助手根据这段文案自动拆成可执行分镜与画面", "Turn this text into actionable shots and visuals"),
                    prompt: l(
                        `${mention} 请根据这段文案内容，帮我拆成分镜脚本并准备开拍。`,
                        `${mention} Based on this text, please break it into a storyboard script ready for generation.`,
                    ),
                },
            ];
        default:
            return [];
    }
}

export function buildNodeAgentToolbarTools(
    node: CanvasNodeData,
    onAskAssistant: (node: CanvasNodeData, prompt?: string, options?: { autoSend?: boolean }) => void,
): ToolbarTool[] {
    return buildNodeAgentQuickActions(node).map((action, index) => ({
        id: `agent-ask-${action.id}`,
        label: action.label,
        description: action.description,
        icon: null,
        group: "primary" as const,
        order: index,
        onClick: () => onAskAssistant(node, action.prompt, { autoSend: false }),
    }));
}

export type FoldedToolbarInput = {
    simpleMode: boolean;
    isImage: boolean;
    imagePrimaryTools: ToolbarTool[];
    imageBasicEditTools: ToolbarTool[];
    imageAdjustmentTools: ToolbarTool[];
    processTools: ToolbarTool[];
    imageSettingsTools: ToolbarTool[];
    inlineKeyframeTools: ToolbarTool[];
    videoProcessingTools: ToolbarTool[];
    videoPostProductionTools: ToolbarTool[];
    videoSettingsTools: ToolbarTool[];
};

export type FoldedToolbarResult = {
    imagePrimaryTools: ToolbarTool[];
    imageBasicEditTools: ToolbarTool[];
    imageAdjustmentTools: ToolbarTool[];
    processTools: ToolbarTool[];
    imageSettingsTools: ToolbarTool[];
    inlineKeyframeTools: ToolbarTool[];
    videoProcessingTools: ToolbarTool[];
    videoPostProductionTools: ToolbarTool[];
    videoSettingsTools: ToolbarTool[];
};

function setSection(tools: ToolbarTool[], section: string): ToolbarTool[] {
    return tools.map((tool) => ({ ...tool, section }));
}

/**
 * 创作者模式下对高密度节点工具栏做渐进收纳，减少一级按钮数量但完整保留全部功能。
 */
export function foldCreatorToolbarTools(input: FoldedToolbarInput): FoldedToolbarResult {
    if (input.simpleMode) {
        return {
            imagePrimaryTools: input.imagePrimaryTools,
            imageBasicEditTools: input.imageBasicEditTools,
            imageAdjustmentTools: input.imageAdjustmentTools,
            processTools: input.processTools,
            imageSettingsTools: input.imageSettingsTools,
            inlineKeyframeTools: input.inlineKeyframeTools,
            videoProcessingTools: input.videoProcessingTools,
            videoPostProductionTools: input.videoPostProductionTools,
            videoSettingsTools: input.videoSettingsTools,
        };
    }

    if (input.isImage) {
        return {
            imagePrimaryTools: [],
            imageBasicEditTools: [...input.imagePrimaryTools, ...input.imageBasicEditTools],
            imageAdjustmentTools: [],
            processTools: [
                ...setSection(input.imageAdjustmentTools, l("画面调整", "Adjustments")),
                ...setSection(input.processTools, l("进阶工具", "Advanced Tools")),
            ],
            imageSettingsTools: input.imageSettingsTools,
            inlineKeyframeTools: input.inlineKeyframeTools,
            videoProcessingTools: input.videoProcessingTools,
            videoPostProductionTools: input.videoPostProductionTools,
            videoSettingsTools: input.videoSettingsTools,
        };
    }

    return {
        imagePrimaryTools: input.imagePrimaryTools,
        imageBasicEditTools: input.imageBasicEditTools,
        imageAdjustmentTools: input.imageAdjustmentTools,
        processTools: input.processTools,
        imageSettingsTools: input.imageSettingsTools,
        inlineKeyframeTools: input.inlineKeyframeTools,
        videoProcessingTools: input.videoProcessingTools,
        videoPostProductionTools: input.videoPostProductionTools,
        videoSettingsTools: input.videoSettingsTools,
    };
}
