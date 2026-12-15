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
                    label: "自由告诉助手怎么改…",
                    description: "打开右侧助手并自动带入当前图片引用",
                },
                {
                    id: "image-to-video",
                    label: "以此图生成视频",
                    description: "让助手直接以这张图作为首帧或参考规划动态视频",
                    prompt: `${mention} 请以这张图为基础，帮我生成一段流畅的动态视频。`,
                },
                {
                    id: "replace-or-restyle",
                    label: "替换主角 / 改风格",
                    description: "保留当前构图，在输入框补充目标主角或目标画风即可",
                    prompt: `${mention} 请保留原图构图，把画面里的主角或风格调整为：`,
                },
                {
                    id: "derive-angles",
                    label: "生成多角度 / 衍生镜头",
                    description: "延展近景、特写、背面或不同机位的一组画面",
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
                    label: "自由告诉助手怎么改…",
                    description: "打开右侧助手并自动带入当前视频引用",
                },
                {
                    id: "replace-subject",
                    label: "替换视频主角 / 元素",
                    description: "保留原片运镜与动作节奏，在输入框补充替换角色或商品",
                    prompt: `${mention} 请保留原视频运镜与节奏，把画面里的主角替换为：`,
                },
                {
                    id: "style-transfer",
                    label: "一键换画风 / 转绘",
                    description: "保留动作编排与剪辑节拍，整段迁移到目标画风",
                    prompt: `${mention} 请保留这段视频的动作与节奏，把整体画风改为：`,
                },
                {
                    id: "edit-and-audio",
                    label: "剪辑 / 配音与配乐优化",
                    description: "请助手检查节奏、剪辑点并补充配音或背景音",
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
    developerMode: boolean;
    simpleMode: boolean;
    compact: boolean;
    isImage: boolean;
    isVideo: boolean;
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

function keepOrSetSection(tools: ToolbarTool[], fallbackSection: string): ToolbarTool[] {
    return tools.map((tool) => (tool.section?.trim() ? tool : { ...tool, section: fallbackSection }));
}

/**
 * 创作者模式下对高密度节点工具栏做渐进收纳，减少一级按钮数量但完整保留全部功能。
 */
export function foldCreatorToolbarTools(input: FoldedToolbarInput): FoldedToolbarResult {
    if (input.developerMode || input.simpleMode) {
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
        const foldedBasicEdit = input.compact
            ? input.imageBasicEditTools
            : [...input.imagePrimaryTools, ...input.imageBasicEditTools];
        const foldedProcess = input.compact
            ? [
                  ...setSection(input.imagePrimaryTools, "常用编辑"),
                  ...keepOrSetSection(input.imageAdjustmentTools, "画面调整"),
                  ...keepOrSetSection(input.processTools, "进阶工具"),
                  ...setSection(input.imageSettingsTools, "节点设置"),
              ]
            : [
                  ...setSection(input.imageAdjustmentTools, "画面调整"),
                  ...setSection(input.processTools, "进阶工具"),
                  ...setSection(input.imageSettingsTools, "节点设置"),
              ];
        return {
            imagePrimaryTools: [],
            imageBasicEditTools: foldedBasicEdit,
            imageAdjustmentTools: [],
            processTools: foldedProcess,
            imageSettingsTools: [],
            inlineKeyframeTools: input.inlineKeyframeTools,
            videoProcessingTools: input.videoProcessingTools,
            videoPostProductionTools: input.videoPostProductionTools,
            videoSettingsTools: input.videoSettingsTools,
        };
    }

    if (input.isVideo) {
        const mergedVideoTools = [
            ...setSection(input.inlineKeyframeTools, "关键帧截取"),
            ...keepOrSetSection(input.videoProcessingTools, "视频处理"),
            ...setSection(input.videoPostProductionTools, "视频后期"),
            ...setSection(input.videoSettingsTools, "视频设置"),
        ];
        return {
            imagePrimaryTools: input.imagePrimaryTools,
            imageBasicEditTools: input.imageBasicEditTools,
            imageAdjustmentTools: input.imageAdjustmentTools,
            processTools: input.processTools,
            imageSettingsTools: input.imageSettingsTools,
            inlineKeyframeTools: [],
            videoProcessingTools: mergedVideoTools,
            videoPostProductionTools: [],
            videoSettingsTools: [],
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
