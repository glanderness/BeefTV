import type { ToolbarTool } from "./canvas-video-toolbar-tools";

export type FoldedToolbarInput = {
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
