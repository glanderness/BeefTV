import { describe, expect, test } from "bun:test";
import { foldCreatorToolbarTools } from "../src/components/canvas/canvas-node-agent-actions";
import type { ToolbarTool } from "../src/components/canvas/canvas-video-toolbar-tools";

function makeTool(id: string, label: string, group: ToolbarTool["group"] = "process", section?: string): ToolbarTool {
    return {
        id,
        label,
        icon: null,
        group,
        order: 1,
        section,
        onClick: () => undefined,
    };
}

describe("Slice 2: foldCreatorToolbarTools", () => {
    const sampleTools = {
        simpleMode: false,
        compact: false,
        imagePrimaryTools: [makeTool("maskEdit", "局部重绘", "primary")],
        imageBasicEditTools: [makeTool("crop", "裁切"), makeTool("annotation", "标注"), makeTool("colorGrade", "调色")],
        imageAdjustmentTools: [makeTool("emotion", "表情调整", "portrait", "人像调整"), makeTool("angle", "角度调整", "viewpoint", "视角")],
        processTools: [makeTool("matting", "智能抠图", "process", "拆分与标记"), makeTool("split", "拆分图片", "process", "拆分与标记")],
        imageSettingsTools: [makeTool("replace", "替换图片", "utility", "素材"), makeTool("info", "节点信息", "utility", "节点管理")],
        inlineKeyframeTools: [makeTool("keyframe-current", "截取当前帧", "process", "提取素材"), makeTool("keyframe-first", "截取首帧", "process", "提取素材")],
        videoProcessingTools: [makeTool("trimRegenerate", "视频裁剪", "process", "本地剪辑与拆解（免费）"), makeTool("videoDubbing", "AI 配音", "process", "云端 AI 加工")],
        videoPostProductionTools: [makeTool("subtitles", "字幕", "primary"), makeTool("timeline", "剪辑", "workspace", "项目剪辑")],
        videoSettingsTools: [makeTool("uploadVideo", "替换视频", "utility", "素材"), makeTool("info", "节点信息", "utility", "节点管理")],
    };

    test("consolidates image sections cleanly in creator mode while keeping 基础编辑 separate", () => {
        const folded = foldCreatorToolbarTools({ ...sampleTools, isImage: true, isVideo: false });
        expect(folded.imagePrimaryTools).toEqual([]);
        expect(folded.imageAdjustmentTools).toEqual([]);
        expect(folded.imageSettingsTools).toEqual([]);
        expect(folded.imageBasicEditTools.map((tool) => tool.id)).toEqual(["maskEdit", "crop", "annotation", "colorGrade"]);
        expect(folded.processTools.map((tool) => tool.id)).toEqual(["emotion", "angle", "matting", "split", "replace", "info"]);
        expect(folded.processTools.some((tool) => tool.id === "crop" || tool.id === "annotation")).toBe(false);
        expect(folded.processTools.find((tool) => tool.id === "emotion")?.section).toBe("画面调整");
        expect(folded.processTools.find((tool) => tool.id === "angle")?.section).toBe("画面调整");
        expect(folded.processTools.find((tool) => tool.id === "matting")?.section).toBe("进阶工具");
        expect(folded.processTools.find((tool) => tool.id === "replace")?.section).toBe("节点设置");
        expect(folded.processTools.find((tool) => tool.id === "info")?.section).toBe("节点设置");
    });

    test("preserves 局部重绘 (maskEdit) inside processTools when compact is true in creator mode", () => {
        const foldedCompact = foldCreatorToolbarTools({
            ...sampleTools,
            compact: true,
            isImage: true,
            isVideo: false,
        });
        expect(foldedCompact.imagePrimaryTools).toEqual([]);
        expect(foldedCompact.processTools.some((tool) => tool.id === "maskEdit")).toBe(true);
    });

    test("consolidates video keyframes, post-production, and settings into 视频处理 in creator mode", () => {
        const folded = foldCreatorToolbarTools({ ...sampleTools, isImage: false, isVideo: true });
        expect(folded.inlineKeyframeTools).toEqual([]);
        expect(folded.videoPostProductionTools).toEqual([]);
        expect(folded.videoSettingsTools).toEqual([]);
        expect(folded.videoProcessingTools.map((tool) => tool.id)).toEqual([
            "keyframe-current", "keyframe-first", "trimRegenerate", "videoDubbing", "subtitles", "timeline", "uploadVideo", "info",
        ]);
        expect(folded.videoProcessingTools.find((tool) => tool.id === "keyframe-current")?.section).toBe("关键帧截取");
        expect(folded.videoProcessingTools.find((tool) => tool.id === "trimRegenerate")?.section).toBe("本地剪辑与拆解（免费）");
        expect(folded.videoProcessingTools.find((tool) => tool.id === "videoDubbing")?.section).toBe("云端 AI 加工");
        expect(folded.videoProcessingTools.find((tool) => tool.id === "subtitles")?.section).toBe("视频后期");
        expect(folded.videoProcessingTools.find((tool) => tool.id === "timeline")?.section).toBe("视频后期");
        expect(folded.videoProcessingTools.find((tool) => tool.id === "uploadVideo")?.section).toBe("视频设置");
        expect(folded.videoProcessingTools.find((tool) => tool.id === "info")?.section).toBe("视频设置");
    });

    test("keeps the tools untouched in a simple toolbar", () => {
        const imgDev = foldCreatorToolbarTools({ ...sampleTools, simpleMode: true, isImage: true, isVideo: false });
        expect(imgDev.imagePrimaryTools).toHaveLength(1);
        expect(imgDev.imageAdjustmentTools).toHaveLength(2);
        expect(imgDev.imageSettingsTools).toHaveLength(2);

        const vidDev = foldCreatorToolbarTools({ ...sampleTools, simpleMode: true, isImage: false, isVideo: true });
        expect(vidDev.inlineKeyframeTools).toHaveLength(2);
        expect(vidDev.videoPostProductionTools).toHaveLength(2);
        expect(vidDev.videoSettingsTools).toHaveLength(2);
    });
});
