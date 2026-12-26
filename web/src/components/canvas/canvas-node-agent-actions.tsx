import { isFileUploadOverlayActive } from "@/lib/canvas/canvas-file-upload";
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
                    label: "让助手帮我生成画面…",
                    description: "打开右侧助手并自动带入当前图片节点",
                }];
            }
            return [
                {
                    id: "free",
                    label: "自由改图",
                    description: "带上此图，自由描述修改需求",
                },
                {
                    id: "image-to-video",
                    label: "图生视频",
                    description: "以此图为首帧或参考",
                    prompt: `${mention} 请以这张图为基础，帮我生成一段流畅的动态视频。`,
                },
                {
                    id: "replace-or-restyle",
                    label: "换人换画风",
                    description: "保留构图，替换主角或画风",
                    prompt: `${mention} 请保留原图构图，把画面里的主角或风格调整为：`,
                },
                {
                    id: "derive-angles",
                    label: "多角度分镜",
                    description: "生成不同景别和机位的画面",
                    prompt: `${mention} 请参考这张图的角色与风格，帮我延展一组不同景别的镜头画面。`,
                },
            ];
        case CanvasNodeType.Video:
            if (!hasMedia) {
                return [{
                    id: "free",
                    label: "让助手帮我生成视频…",
                    description: "打开右侧助手并自动带入当前视频节点",
                }];
            }
            return [
                {
                    id: "free",
                    label: "自由修改",
                    description: "带上视频，描述修改需求",
                },
                {
                    id: "replace-subject",
                    label: "替换元素",
                    description: "替换主角或商品，保留运镜",
                    prompt: `${mention} 请保留原视频运镜与节奏，把画面里的主角替换为：`,
                },
                {
                    id: "style-transfer",
                    label: "转换画风",
                    description: "保留动作和节奏，更换画风",
                    prompt: `${mention} 请保留这段视频的动作与节奏，把整体画风改为：`,
                },
                {
                    id: "edit-and-audio",
                    label: "剪辑配音",
                    description: "优化剪辑、配音和配乐",
                    prompt: `${mention} 请帮我检查这段视频的节奏与声音，并做剪辑或配音优化。`,
                },
            ];
        case CanvasNodeType.Audio:
            if (!hasMedia) {
                return [{
                    id: "free",
                    label: "让助手帮我生成音频…",
                    description: "打开右侧助手并自动带入当前音频节点",
                }];
            }
            return [
                {
                    id: "free",
                    label: "交给助手处理…",
                    description: "打开右侧助手并自动带入当前音频引用",
                },
                {
                    id: "audio-to-video",
                    label: "根据音频配画面 / 口播视频",
                    description: "请助手按音频台词与节奏设计分镜与配套画面",
                    prompt: `${mention} 请根据这段音频内容，帮我规划分镜并生成配套画面。`,
                },
            ];
        case CanvasNodeType.Text:
            return [
                {
                    id: "free",
                    label: "交给助手扩写 / 润色…",
                    description: "打开右侧助手并自动带入当前文案引用",
                },
                {
                    id: "text-to-storyboard",
                    label: "一键拆成分镜并开拍",
                    description: "请助手根据这段文案自动拆成可执行分镜与画面",
                    prompt: `${mention} 请根据这段文案内容，帮我拆成分镜脚本并准备开拍。`,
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
                ...setSection(input.imageAdjustmentTools, "画面调整"),
                ...setSection(input.processTools, "进阶工具"),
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
