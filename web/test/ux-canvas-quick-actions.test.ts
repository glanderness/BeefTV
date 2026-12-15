import { describe, expect, test } from "bun:test";
import { buildNodeAgentQuickActions, foldCreatorToolbarTools } from "../src/components/canvas/canvas-node-agent-actions";
import type { ToolbarTool } from "../src/components/canvas/canvas-video-toolbar-tools";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";

function makeNode(id: string, type: CanvasNodeType, metadata: Record<string, unknown> = {}): CanvasNodeData {
    return {
        id,
        type,
        title: `节点 ${id}`,
        position: { x: 0, y: 0 },
        width: 320,
        height: 240,
        metadata,
    };
}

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

describe("Slice 2: buildNodeAgentQuickActions", () => {
    test("returns tailored presets with canonical @[node:id] mentions across populated media and text nodes", () => {
        const imgActions = buildNodeAgentQuickActions(makeNode("img-1", CanvasNodeType.Image, { content: "/img.png" }));
        expect(imgActions.map((item) => item.id)).toEqual(["free", "image-to-video", "replace-or-restyle", "derive-angles"]);
        expect(imgActions[0]?.prompt).toBeUndefined();
        expect(imgActions[1]?.prompt).toContain("@[node:img-1]");

        const videoActions = buildNodeAgentQuickActions(makeNode("vid-2", CanvasNodeType.Video, { storageKey: "resource:v2" }));
        expect(videoActions.map((item) => item.id)).toEqual(["free", "replace-subject", "style-transfer", "edit-and-audio"]);
        expect(videoActions[1]?.prompt).toContain("@[node:vid-2]");

        const audioActions = buildNodeAgentQuickActions(makeNode("aud-3", CanvasNodeType.Audio, { content: "/audio.mp3" }));
        expect(audioActions.map((item) => item.id)).toEqual(["free", "audio-to-video"]);
        expect(audioActions[1]?.prompt).toContain("@[node:aud-3]");

        const textActions = buildNodeAgentQuickActions(makeNode("txt-4", CanvasNodeType.Text));
        expect(textActions.map((item) => item.id)).toEqual(["free", "text-to-storyboard"]);
        expect(textActions[1]?.prompt).toContain("@[node:txt-4]");
    });

    test("shows only the free prompt starter for empty placeholder media nodes without content or storageKey", () => {
        for (const [id, type] of [["img-empty", CanvasNodeType.Image], ["vid-empty", CanvasNodeType.Video], ["aud-empty", CanvasNodeType.Audio]] as const) {
            const actions = buildNodeAgentQuickActions(makeNode(id, type));
            expect(actions).toHaveLength(1);
            expect(actions[0]?.id).toBe("free");
            expect(actions[0]?.prompt).toBeUndefined();
        }
    });

    test("returns empty quick actions during file upload overlay or for non-media structural nodes", () => {
        expect(buildNodeAgentQuickActions(makeNode("img-up", CanvasNodeType.Image, { fileUpload: "uploading" }))).toEqual([]);
        expect(buildNodeAgentQuickActions(makeNode("cmp-1", CanvasNodeType.Compare))).toEqual([]);
    });
});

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
        const folded = foldCreatorToolbarTools({ ...sampleTools, developerMode: false, isImage: true, isVideo: false });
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
            developerMode: false,
            isImage: true,
            isVideo: false,
        });
        expect(foldedCompact.imagePrimaryTools).toEqual([]);
        expect(foldedCompact.processTools.some((tool) => tool.id === "maskEdit")).toBe(true);
    });

    test("consolidates video keyframes, post-production, and settings into 视频处理 in creator mode", () => {
        const folded = foldCreatorToolbarTools({ ...sampleTools, developerMode: false, isImage: false, isVideo: true });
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

    test("preserves expanded developer toolbar untouched when developerMode is true", () => {
        const imgDev = foldCreatorToolbarTools({ ...sampleTools, developerMode: true, isImage: true, isVideo: false });
        expect(imgDev.imagePrimaryTools).toHaveLength(1);
        expect(imgDev.imageAdjustmentTools).toHaveLength(2);
        expect(imgDev.imageSettingsTools).toHaveLength(2);

        const vidDev = foldCreatorToolbarTools({ ...sampleTools, developerMode: true, isImage: false, isVideo: true });
        expect(vidDev.inlineKeyframeTools).toHaveLength(2);
        expect(vidDev.videoPostProductionTools).toHaveLength(2);
        expect(vidDev.videoSettingsTools).toHaveLength(2);
    });
});
