import { expect, test } from "bun:test";

import { defaultSmartEraseControlState } from "@/components/canvas/video-subtitle-erase-dialog";
import {
    buildVideoRemixToolbarTools,
    groupToolbarToolsBySection,
    resolveVideoToolbarSections,
    VIDEO_PROCESSING_CLOUD_SECTION,
    VIDEO_PROCESSING_LOCAL_SECTION,
    type ToolbarTool,
} from "@/components/canvas/canvas-video-toolbar-tools";
import {
    buildDownstreamVideoNodesFromReversePrompt,
    buildReverseCompileCacheKey,
    buildReverseDialectGroups,
    buildReversePromptResultTitle,
    buildReverseTargetModelOptions,
    defaultReverseTargetModel,
    inferTargetDialectFamily,
    isTemplateOnlyReverseCompile,
    mergeReverseCompileCache,
    targetModelBarSummary,
} from "@/lib/canvas/video-reverse-prompt";
import { resolveConfiguredVideoReviewModel, resolveReversePromptModel } from "@/lib/media-review-model";
import { defaultModelCapabilityConfig } from "@/lib/model-capabilities";
import { createModelChannel, defaultConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

const sampleFactIR = {
    version: 1,
    mediaMeta: { durationSec: 28, analyzedSec: 28, hasAudio: true, ffmpegSceneCutsSec: [14.2] },
    styleDNA: {
        visualStyle: "电影级玄幻写实",
        colorPalette: "青灰冷调配金色符光",
        lighting: "逆光冷雾",
        cameraLanguage: "低角度推进",
        pacingProfile: "前慢后快",
    },
    entities: [
        {
            id: "char_1",
            role: "protagonist",
            apparentGender: "男",
            appearance: "黑发道士",
            costumeAndProps: "藏青道袍，手持木剑",
        },
    ],
    locations: [{ id: "loc_1", name: "古庙广场", details: "雾气缭绕的青石板地" }],
    audioFacts: {
        audioObservable: true,
        hasSpeech: true,
        speechLanguage: "zh",
        verbatimOrSummarySpeech: "妖孽休走",
        voiceProfile: "低沉坚定男声",
        sfx: ["剑鸣", "雷声"],
        bgm: "紧张古风打击乐",
    },
    shots: [
        {
            index: 1,
            startSec: 0,
            endSec: 14.2,
            locationId: "loc_1",
            shotSize: "中景",
            cameraMovement: "缓推",
            action: "道士拔剑迎敌",
        },
        {
            index: 2,
            startSec: 14.2,
            endSec: 28,
            locationId: "loc_1",
            shotSize: "特写",
            cameraMovement: "环绕",
            action: "挥剑斩出金色符咒光弧",
        },
    ],
    textOverlays: { hasHardSubtitles: false, hasWatermark: false },
};

const happywanCapability = defaultModelCapabilityConfig("newapi", "happywan");
happywanCapability.video!.operations = ["text_to_video", "image_to_video", "replace_element", "style_transfer"];
happywanCapability.video!.duration = { selection: "enum", values: [-1, 5, 10, 15], min: 5, max: 15, step: 1, default: 5 };
happywanCapability.video!.ratios = ["adaptive", "16:9", "9:16"];
happywanCapability.video!.defaultRatio = "16:9";

const workspaceConfig = {
    ...defaultConfig,
    videoModel: "beeftv::seedance-2.5",
    mediaReviewModel: "beeftv::qwen3.8-omni-flash",
    channels: [
        createModelChannel({
            id: "beeftv",
            pinned: true,
            models: [
                "wand-vega-vl-1.0-flash",
                "qwen3.8-omni-flash",
                "seedance-2.5",
                "seedance-2.0-mini-fast",
                "happywan",
            ],
            modelProfiles: [
                { model: "wand-vega-vl-1.0-flash", capability: "text", protocol: "chat-completion" },
                { model: "qwen3.8-omni-flash", capability: "text", protocol: "chat-completion" },
                { model: "seedance-2.5", capability: "video", protocol: "newapi" },
                { model: "seedance-2.0-mini-fast", capability: "video", protocol: "newapi" },
                { model: "happywan", capability: "video", protocol: "newapi", capabilityConfig: happywanCapability },
            ],
        }),
    ],
};

test("prefers healthy Omni review models over legacy degraded flash fallback and enforces configured video review model", () => {
    const chosen = resolveReversePromptModel(
        { ...workspaceConfig, textModel: "beeftv::deepseek-v4", mediaReviewModel: "" },
        "video",
        "fallback",
    );
    expect(chosen).toBe("beeftv::qwen3.8-omni-flash");
    expect(resolveConfiguredVideoReviewModel(workspaceConfig)).toBe("beeftv::qwen3.8-omni-flash");
    expect(resolveConfiguredVideoReviewModel({ ...workspaceConfig, mediaReviewModel: "" })).toBe("");
    expect(inferTargetDialectFamily("beeftv::happy-wan")).toBe("happywan");
});

test("watermark erase defaults to custom box + basic model while subtitle keeps auto", () => {
    const watermark = defaultSmartEraseControlState("watermark");
    expect(watermark.eraseType).toBe("watermark");
    expect(watermark.eraseMethod).toBe("custom");
    expect(watermark.watermarkModel).toBe("basic");

    const subtitle = defaultSmartEraseControlState("subtitle");
    expect(subtitle.eraseType).toBe("subtitle");
    expect(subtitle.eraseMethod).toBe("auto");
    expect(subtitle.subtitleModel).toBe("standard");
});

test("video processing toolbar groups local free tools separately from cloud AI tools", () => {
    const makeTool = (id: string, label: string): ToolbarTool => ({
        id,
        label,
        icon: null,
        group: "process",
        order: 1,
        onClick: () => {},
    });
    const sections = resolveVideoToolbarSections({
        registryToolbarTools: [
            makeTool("trimRegenerate", "剪辑"),
            makeTool("splitVideoShots", "镜头拆解"),
            makeTool("extractAudio", "提取音频"),
            makeTool("videoDubbing", "视频配音"),
            makeTool("watermarkErase", "视频去水印"),
        ],
        onExtractVideoFrames: () => {},
    });
    const grouped = groupToolbarToolsBySection(sections.videoProcessingTools);
    expect(grouped).not.toBeNull();
    expect(grouped?.map((entry) => entry.section)).toEqual([
        VIDEO_PROCESSING_LOCAL_SECTION,
        VIDEO_PROCESSING_CLOUD_SECTION,
    ]);
    expect(grouped?.[0]?.tools.map((tool) => tool.id)).toEqual(["trimRegenerate", "splitVideoShots", "extractAudio"]);
    expect(grouped?.[1]?.tools.map((tool) => tool.id)).toEqual(["videoDubbing", "watermarkErase"]);
});

test("builds target model options and compiles pure prompt-to-video downstream nodes without auto-wiring source video", () => {
    const options = buildReverseTargetModelOptions(workspaceConfig);
    expect(options.some((opt) => opt.value === "beeftv::seedance-2.5" && opt.configured)).toBe(true);
    expect(options.some((opt) => opt.dialectFamily === "kling-4.5" && !opt.configured)).toBe(true);
    expect(options.some((opt) => opt.dialectFamily === "minimax-h3" && !opt.configured)).toBe(true);
    expect(inferTargetDialectFamily("beeftv::kling-4.5-preview")).toBe("kling-4.5");
    expect(defaultReverseTargetModel(workspaceConfig)).toBe("beeftv::seedance-2.5");
    expect(buildReversePromptResultTitle("测试原片", "video_prompt", "beeftv::seedance-2.5")).toBe(
        "测试原片 · 视频提示词 (Seedance 2.5)",
    );
    const customUpstreamConfig = {
        ...workspaceConfig,
        videoModel: "beeftv::dreamina-seedance-2-5-260628",
        channels: [
            createModelChannel({
                id: "beeftv",
                pinned: true,
                scope: "system",
                models: ["dreamina-seedance-2-5-260628", "qwen3.8-omni-flash"],
                modelProfiles: [
                    { model: "dreamina-seedance-2-5-260628", displayName: "Seedance 2.5", capability: "video", protocol: "newapi" },
                    { model: "qwen3.8-omni-flash", displayName: "Qwen 3.8 Omni Flash", capability: "text", protocol: "chat-completion" },
                ],
            }),
        ],
    };
    const friendlyOptions = buildReverseTargetModelOptions(customUpstreamConfig);
    expect(friendlyOptions.find((opt) => opt.value === "beeftv::dreamina-seedance-2-5-260628")?.label).toBe("Seedance 2.5");
    expect(buildReversePromptResultTitle("爆款参考原片", "video_prompt", "beeftv::dreamina-seedance-2-5-260628", customUpstreamConfig)).toBe(
        "爆款参考原片 · 视频提示词 (Seedance 2.5)",
    );
    // Stale/removed channel ID still resolves friendly display name via cross-channel scan & known official names
    expect(buildReversePromptResultTitle("历史节点", "video_prompt", "deleted-channel::dreamina-seedance-2-5-260628", customUpstreamConfig)).toBe(
        "历史节点 · 视频提示词 (Seedance 2.5)",
    );

    const multiPartTextNode: CanvasNodeData = {
        id: "text-reverse-1",
        type: CanvasNodeType.Text,
        title: "测试原片 · 视频提示词",
        position: { x: 100, y: 200 },
        width: 460,
        height: 440,
        metadata: {
            content: "Part 1 + Part 2",
            videoReversePrompt: {
                sourceNodeId: "source-video-1",
                factIR: sampleFactIR,
                outputMode: "video_prompt",
                targetModel: "beeftv::seedance-2.0-mini-fast",
                targetFamily: "seedance-2.0",
                includeNegative: true,
                includeAudio: true,
                separateLocks: true,
                compiled: {
                    outputMode: "video_prompt",
                    targetFamily: "seedance-2.0",
                    maxClipSec: 15,
                    partCount: 2,
                    text: "combined",
                    parts: [
                        { partIndex: 1, startSec: 0, endSec: 14.2, prompt: "第一段连贯画面提示词" },
                        { partIndex: 2, startSec: 14.2, endSec: 28, prompt: "第二段连贯画面提示词" },
                    ],
                },
            },
        },
    };
    const multiResult = buildDownstreamVideoNodesFromReversePrompt(multiPartTextNode, workspaceConfig);
    expect(multiResult?.nodes).toHaveLength(2);
    expect(multiResult?.nodes[0]?.metadata?.model).toBe("beeftv::seedance-2.0-mini-fast");
    expect(multiResult?.nodes[0]?.metadata?.prompt).toBe("第一段连贯画面提示词");
    expect(multiResult?.nodes[1]?.metadata?.prompt).toBe("第二段连贯画面提示词");
    expect(multiResult?.connections).toHaveLength(2);

    const happywanTextNode: CanvasNodeData = {
        ...multiPartTextNode,
        metadata: {
            content: "将 @视频1 中的主角完整替换为穿道袍的橘猫武士",
            videoReversePrompt: {
                sourceNodeId: "source-video-1",
                factIR: sampleFactIR,
                outputMode: "video_prompt",
                targetModel: "beeftv::happywan",
                targetFamily: "happywan",
                includeNegative: true,
                includeAudio: true,
                separateLocks: true,
                compiled: {
                    outputMode: "video_prompt",
                    targetFamily: "happywan",
                    maxClipSec: 15,
                    partCount: 1,
                    text: "将 @视频1 中的主角完整替换为穿道袍的橘猫武士",
                    parts: [{ partIndex: 1, startSec: 0, endSec: 14.2, prompt: "将 @视频1 中的主角完整替换为穿道袍的橘猫武士" }],
                },
            },
        },
    };
    const sourceVideoNode: CanvasNodeData = {
        id: "source-video-1",
        type: CanvasNodeType.Video,
        title: "原视频",
        position: { x: 0, y: 0 },
        width: 320,
        height: 200,
        metadata: { storageKey: "resource:src-1" },
    };
    const happywanResult = buildDownstreamVideoNodesFromReversePrompt(happywanTextNode, workspaceConfig, [sourceVideoNode, happywanTextNode]);
    expect(happywanResult?.nodes).toHaveLength(1);
    expect(happywanResult?.nodes[0]?.title).toBe("反推生片 · HappyWan");
    expect(happywanResult?.nodes[0]?.metadata?.videoEditOperation).toBeUndefined();
    expect(happywanResult?.nodes[0]?.metadata?.videoReferenceOrder).toBeUndefined();
    expect(happywanResult?.nodes[0]?.metadata?.videoMutedNodeIds).toBeUndefined();
    expect(happywanResult?.nodes[0]?.metadata?.seconds).toBe("15");
    expect(happywanResult?.nodes[0]?.metadata?.size).toBe("16:9");
    expect(happywanResult?.connections.map((edge) => edge.fromNodeId)).toEqual(["text-reverse-1"]);

    // H3: explicit aspect ratio (avoid adaptive bug), pure prompt-to-video (never auto-attach source video)
    const h3Cap = defaultModelCapabilityConfig("newapi", "minimax-h3-beeftv");
    h3Cap.video!.ratios = ["adaptive", "21:9", "16:9", "9:16"];
    h3Cap.video!.defaultRatio = "adaptive";
    const h3Config = {
        ...workspaceConfig,
        channels: [
            createModelChannel({
                id: "beeftv",
                pinned: true,
                models: ["minimax-h3-beeftv"],
                modelProfiles: [{ model: "minimax-h3-beeftv", capability: "video", protocol: "newapi", capabilityConfig: h3Cap }],
            }),
        ],
    };
    const wideShortSource: CanvasNodeData = {
        id: "src-wide-short",
        type: CanvasNodeType.Video,
        title: "宽银幕短片",
        position: { x: 0, y: 0 },
        width: 320,
        height: 140,
        metadata: { storageKey: "resource:wide", naturalWidth: 1920, naturalHeight: 804, durationMs: 12_000 },
    };
    const h3SingleNode: CanvasNodeData = {
        ...multiPartTextNode,
        metadata: {
            content: "T2VA 6-field prompt",
            videoReversePrompt: {
                sourceNodeId: "src-wide-short",
                factIR: { ...sampleFactIR, mediaMeta: { ...sampleFactIR.mediaMeta, durationSec: 12, analyzedSec: 12 } },
                outputMode: "video_prompt",
                targetModel: "beeftv::minimax-h3-beeftv",
                targetFamily: "minimax-h3",
                includeNegative: true,
                includeAudio: true,
                separateLocks: true,
                compiled: {
                    outputMode: "video_prompt",
                    targetFamily: "minimax-h3",
                    maxClipSec: 15,
                    partCount: 1,
                    text: "T2VA 6-field prompt",
                    parts: [{ partIndex: 1, startSec: 0, endSec: 12, prompt: "T2VA 6-field prompt" }],
                },
            },
        },
    };
    const h3SingleOut = buildDownstreamVideoNodesFromReversePrompt(h3SingleNode, h3Config, [wideShortSource, h3SingleNode]);
    expect(h3SingleOut?.nodes[0]?.metadata?.size).toBe("21:9");
    expect(h3SingleOut?.nodes[0]?.metadata?.sourceDurationMs).toBe(12_000);
    expect(h3SingleOut?.nodes[0]?.metadata?.videoReferenceOrder).toBeUndefined();
    expect(h3SingleOut?.connections.map((edge) => edge.fromNodeId)).toEqual(["text-reverse-1"]);

    const portraitLongSource: CanvasNodeData = {
        ...wideShortSource,
        id: "src-long-portrait",
        metadata: { storageKey: "resource:long", naturalWidth: 1080, naturalHeight: 1920, durationMs: 45_000 },
    };
    const h3MultiNode: CanvasNodeData = {
        ...h3SingleNode,
        metadata: {
            content: "3 parts",
            videoReversePrompt: {
                ...h3SingleNode.metadata!.videoReversePrompt!,
                sourceNodeId: "src-long-portrait",
                compiled: {
                    outputMode: "video_prompt",
                    targetFamily: "minimax-h3",
                    maxClipSec: 15,
                    partCount: 3,
                    text: "3 parts",
                    parts: [
                        { partIndex: 1, startSec: 0, endSec: 15, prompt: "p1" },
                        { partIndex: 2, startSec: 15, endSec: 30, prompt: "p2" },
                        { partIndex: 3, startSec: 30, endSec: 45, prompt: "p3" },
                    ],
                },
            },
        },
    };
    const h3MultiOut = buildDownstreamVideoNodesFromReversePrompt(h3MultiNode, h3Config, [portraitLongSource, h3MultiNode]);
    expect(h3MultiOut?.nodes).toHaveLength(3);
    expect(h3MultiOut?.nodes[0]?.metadata?.size).toBe("9:16");
    expect(h3MultiOut?.connections.some((edge) => edge.fromNodeId === "src-long-portrait")).toBe(false);
});

test("buildVideoRemixToolbarTools keeps viral clone assistant first, promotes reverse prompt second, and omits redundant template item", () => {
    const tools = buildVideoRemixToolbarTools(
        {
            id: "vid-1",
            type: CanvasNodeType.Video,
            title: "爆款带货原片",
            position: { x: 0, y: 0 },
            width: 240,
            height: 426,
            metadata: { status: "success", content: "https://example.com/v.mp4" },
        },
        {
            onAskAssistant: () => {},
            onVideoEditOperation: () => {},
            onVideoRetake: () => {},
            onReversePrompt: () => {},
        },
    );
    expect(tools.map((tool) => tool.id)).toEqual([
        "video-viral-clone-assistant",
        "video-reverse-prompt",
        "video-replace-element",
        "video-style-transfer",
        "video-extend",
        "video-inpaint",
        "video-retake",
    ]);
});

test("buildReverseDialectGroups exposes 4 primary tabs, overflow dialects, sub-variants, and context-aware summaries", () => {
    const channel = {
        ...createModelChannel({ id: "official", name: "BeefTV 官方算力", enabled: true }),
        models: [
            "dreamina-seedance-2-5-260628",
            "dreamina-seedance-2-5-flash",
            "happywan-prime",
            "happywan-lite",
            "minimax-h3-beeftv",
            "custom-video-x",
        ],
        modelProfiles: [
            { model: "dreamina-seedance-2-5-260628", displayName: "Seedance 2.5", capability: "video" as const },
            { model: "dreamina-seedance-2-5-flash", displayName: "Seedance 2.5 Flash", capability: "video" as const },
            { model: "happywan-prime", displayName: "HappyWan Prime", capability: "video" as const },
            { model: "happywan-lite", displayName: "HappyWan Lite", capability: "video" as const },
            { model: "minimax-h3-beeftv", displayName: "MiniMax H3", capability: "video" as const },
            { model: "custom-video-x", displayName: "Custom Video X", capability: "video" as const },
        ],
    };
    const config = {
        ...defaultConfig,
        videoModel: "official::dreamina-seedance-2-5-260628",
        channels: [channel],
    };

    const groups = buildReverseDialectGroups(config, "official::dreamina-seedance-2-5-flash");
    expect(groups.primaryTabs.map((item) => item.spec.family)).toEqual([
        "seedance-2.5",
        "happywan",
        "minimax-h3",
        "kling-4.5",
    ]);
    expect(groups.overflowGroups.map((item) => item.spec.family)).toEqual(["wan-3.0", "seedance-2.0"]);
    expect(groups.activeFamily).toBe("seedance-2.5");
    expect(groups.activeInPrimaryTabs).toBe(true);
    expect(groups.activeDisplayName).toBe("Seedance 2.5 Flash");
    expect(groups.primaryTabs[0]?.defaultValue).toBe("official::dreamina-seedance-2-5-260628");
    expect(groups.primaryTabs[0]?.variants.map((item) => item.label)).toEqual(["Seedance 2.5", "Seedance 2.5 Flash"]);
    expect(groups.primaryTabs[1]?.defaultValue).toBe("official::happywan-prime");
    expect(groups.primaryTabs[3]?.configured).toBe(false);
    expect(groups.primaryTabs[3]?.defaultValue).toBe("kling-4.5-preview");
    expect(groups.extraConfiguredOptions.map((item) => item.label)).toEqual(["Custom Video X"]);

    const overflowActive = buildReverseDialectGroups(config, "wan-3.0");
    expect(overflowActive.activeInPrimaryTabs).toBe(false);
    expect(overflowActive.activeDisplayName).toBe("Wan 3.0");

    expect(targetModelBarSummary("seedance-2.5")).toContain("30s");
    expect(targetModelBarSummary("happywan")).toContain("45s");
    expect(targetModelBarSummary("minimax-h3-beeftv")).toContain("15s");
    expect(targetModelBarSummary("kling-4.5-preview")).toContain("45s");
});

test("buildDownstreamVideoNodesFromReversePrompt preserves manual prompt edits and stays pure prompt-to-video", () => {
    const src15s: CanvasNodeData = {
        id: "src-15s",
        type: CanvasNodeType.Video,
        title: "带货原片",
        position: { x: 0, y: 0 },
        width: 240,
        height: 426,
        metadata: { status: "success", durationMs: 15_000, naturalWidth: 720, naturalHeight: 1280 },
    };
    const textNode: CanvasNodeData = {
        id: "rev-edit-1",
        type: CanvasNodeType.Text,
        title: "带货原片 · 视频提示词 (Seedance 2.5)",
        position: { x: 340, y: 0 },
        width: 480,
        height: 440,
        metadata: {
            status: "success",
            content: "用户手动改过的新提示词：0-5s 展示桂花蜂蜜礼盒，台词更自然。",
            videoReversePrompt: {
                sourceNodeId: "src-15s",
                factIR: { ...sampleFactIR, mediaMeta: { ...sampleFactIR.mediaMeta, durationSec: 15, analyzedSec: 15 } },
                outputMode: "video_prompt",
                targetModel: "beeftv::seedance-2.5",
                targetFamily: "seedance-2.5",
                includeNegative: true,
                includeAudio: true,
                separateLocks: true,
                compiled: {
                    outputMode: "video_prompt",
                    targetFamily: "seedance-2.5",
                    maxClipSec: 30,
                    partCount: 1,
                    text: "旧的自动编译提示词",
                    parts: [{ partIndex: 1, startSec: 0, endSec: 15, prompt: "旧的自动编译提示词" }],
                },
            },
        },
    };
    const built = buildDownstreamVideoNodesFromReversePrompt(textNode, workspaceConfig, [src15s, textNode]);
    expect(built).not.toBeNull();
    expect(built!.nodes).toHaveLength(1);
    expect(built!.nodes[0]!.metadata?.prompt).toBe("用户手动改过的新提示词：0-5s 展示桂花蜂蜜礼盒，台词更自然。");
    expect(built!.nodes[0]!.metadata?.size).toBe("9:16");
    expect(built!.nodes[0]!.metadata?.videoReferenceOrder).toBeUndefined();
    expect(built!.nodes[0]!.metadata?.videoMutedNodeIds).toBeUndefined();
    expect(built!.nodes[0]!.metadata?.videoEditOperation).toBeUndefined();
    expect(built!.connections.map((edge) => edge.fromNodeId)).toEqual(["rev-edit-1"]);

    // In frame_and_video mode, compiled.text includes both frame + video sections; keep parts[0].prompt intact.
    const dualNode: CanvasNodeData = {
        ...textNode,
        metadata: {
            ...textNode.metadata,
            content: "【首帧静态图提示词】\n自定义首帧图\n\n【动态视频提示词】\n手动改动后的全文",
            videoReversePrompt: {
                ...textNode.metadata!.videoReversePrompt!,
                outputMode: "frame_and_video",
                compiled: {
                    outputMode: "frame_and_video",
                    targetFamily: "seedance-2.5",
                    maxClipSec: 30,
                    partCount: 1,
                    text: "【首帧静态图提示词】\n旧首帧图\n\n【动态视频提示词】\n纯动态视频提示词",
                    framePrompt: "旧首帧图",
                    videoPrompt: "纯动态视频提示词",
                    parts: [{ partIndex: 1, startSec: 0, endSec: 15, prompt: "纯动态视频提示词" }],
                },
            },
        },
    };
    const dualBuilt = buildDownstreamVideoNodesFromReversePrompt(dualNode, workspaceConfig, [src15s, dualNode]);
    expect(dualBuilt).not.toBeNull();
    expect(dualBuilt!.nodes[0]!.metadata?.prompt).toBe("纯动态视频提示词");
});

test("buildReverseCompileCacheKey normalizes target family and mergeReverseCompileCache caps entries", () => {
    const base = {
        outputMode: "video_prompt" as const,
        targetModel: "beeftv::minimax-h3-beeftv",
        includeNegative: true,
        includeAudio: true,
        separateLocks: true,
        rewriteMode: "auto" as const,
    };
    const key1 = buildReverseCompileCacheKey(base);
    const key2 = buildReverseCompileCacheKey({ ...base, targetModel: "minimax-h3-beeftv" });
    const key3 = buildReverseCompileCacheKey({ ...base, rewriteMode: "template" });
    expect(key1).toBe(key2);
    expect(key1).not.toBe(key3);
    // preserveComposition auto-upgrades video_prompt -> frame_and_video, so both must share the same cache key.
    expect(buildReverseCompileCacheKey({ ...base, preserveComposition: true, outputMode: "video_prompt" })).toBe(
        buildReverseCompileCacheKey({ ...base, preserveComposition: true, outputMode: "frame_and_video" }),
    );
    // MiniMax H3 Ref2VA replacement stays template-only (¥0); pure T2V runs LLM contract rewrite.
    expect(
        isTemplateOnlyReverseCompile({
            outputMode: "video_prompt",
            targetModel: "beeftv::minimax-h3-beeftv",
            replacementSubject: "一只戴红围巾的橘猫",
        }),
    ).toBe(true);
    expect(isTemplateOnlyReverseCompile({ outputMode: "video_prompt", targetModel: "beeftv::minimax-h3-beeftv" })).toBe(false);
    // HappyWan pure T2V runs LLM contract rewrite; HappyWan replace_element stays template-only (¥0).
    expect(isTemplateOnlyReverseCompile({ outputMode: "video_prompt", targetModel: "beeftv::happywan" })).toBe(false);
    expect(
        isTemplateOnlyReverseCompile({
            outputMode: "video_prompt",
            targetModel: "beeftv::happywan",
            replacementSubject: "一只戴墨镜的橘猫",
        }),
    ).toBe(true);

    let cache: Record<string, any> | undefined;
    for (let i = 0; i < 20; i++) {
        cache = mergeReverseCompileCache(cache, `k-${i}`, {
            outputMode: "video_prompt",
            targetFamily: "minimax-h3",
            maxClipSec: 15,
            partCount: 1,
            text: `prompt-${i}`,
            rewriteMode: "llm",
        });
    }
    expect(Object.keys(cache!)).toHaveLength(16);
    expect(cache!["k-0"]).toBeUndefined();
    expect(cache!["k-19"]?.text).toBe("prompt-19");
});
