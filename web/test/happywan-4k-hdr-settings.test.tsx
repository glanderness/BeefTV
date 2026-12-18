import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { VideoSettingsPanel } from "../src/components/video-settings-panel";
import { buildGenerationConfig } from "../src/lib/canvas/canvas-generation-config";
import { nodeSizeFromRatio } from "../src/lib/canvas/canvas-node-size";
import { canvasThemes } from "../src/lib/canvas-theme";
import { canvasNodeCostTarget } from "../src/lib/generation-cost-estimate";
import { CanvasNodeType, type CanvasNodeData } from "../src/types/canvas";
import {
    defaultModelCapabilityConfig,
    resolveVideoDynamicRange,
    sanitizeServerVideoCapability,
    videoEffectiveRatios,
    videoSupportsAdvancedControls,
    videoSupportsHDR,
} from "../src/lib/model-capabilities";
import { videoSettingsConstraints } from "../src/lib/video-settings-constraints";
import { createModelChannel, defaultConfig, type AiConfig } from "../src/stores/use-config-store";

function makeHappyWanChannel(): AiConfig {
    const primeVideo = sanitizeServerVideoCapability({
        references: {
            promptMaxChars: 25000,
            minImages: 0,
            maxImages: 50,
            maxImageBytes: 30_000_000,
            maxVideos: 10,
            maxVideoBytes: 200_000_000,
            maxVideoDurationSeconds: 45,
            maxAudios: 10,
            maxAudioBytes: 15_000_000,
            maxAudioDurationSeconds: 45,
        },
        duration: { selection: "enum", values: [-1, 2, 5, 10, 45], default: 5 },
        ratios: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
        defaultRatio: "16:9",
        resolutions: ["480p", "720p", "1080p", "4k"],
        defaultResolution: "720p",
        generateAudio: { supported: true, default: true },
        watermark: { supported: true, default: false },
        returnLastFrame: { supported: true, default: false },
        operations: ["text_to_video", "image_to_video", "reference_to_video", "extend", "inpaint", "replace_element", "style_transfer"],
        defaultOperation: "text_to_video",
        taskTypeConstraints: true,
        frameRatioAdaptive: false,
        lastFrameOnly: true,
        controls: {
            dynamicRange: ["sdr", "hdr"],
            dynamicRangeResolutions: ["4k"],
            fourKRatios: ["UHD", "DCI"],
        },
    });
    expect(primeVideo).not.toBeNull();

    const stdVideo = sanitizeServerVideoCapability({
        ...primeVideo!,
        resolutions: ["480p", "720p", "1080p"],
        controls: undefined,
    });
    expect(stdVideo).not.toBeNull();

    const channel = createModelChannel({
        id: "beeftv",
        scope: "system",
        interfaceType: "newapi",
        models: ["happywan-prime", "happywan"],
    });
    channel.modelProfiles = [
        {
            model: "happywan-prime",
            displayName: "HappyWan Prime",
            capability: "video",
            protocol: "newapi",
            videoCapabilitiesVersion: "v1",
            capabilityConfig: { ...defaultModelCapabilityConfig("newapi", "happywan-prime"), video: primeVideo! },
        },
        {
            model: "happywan",
            displayName: "HappyWan",
            capability: "video",
            protocol: "newapi",
            videoCapabilitiesVersion: "v1",
            capabilityConfig: { ...defaultModelCapabilityConfig("newapi", "happywan"), video: stdVideo! },
        },
    ];
    return {
        ...defaultConfig,
        channels: [channel],
        model: "beeftv::happywan-prime",
        videoModel: "beeftv::happywan-prime",
        vquality: "4k",
        size: "UHD",
        videoSeconds: "5",
        videoDynamicRange: "hdr",
    };
}

describe("HappyWan Prime 4K / HDR capability & settings UI", () => {
    test("sanitizes dynamicRange / dynamicRangeResolutions / fourKRatios without triggering H3 panel", () => {
        const config = makeHappyWanChannel();
        const primeVideo = config.channels[0]!.modelProfiles![0]!.capabilityConfig!.video!;
        expect(videoSupportsAdvancedControls(primeVideo)).toBe(false);
        expect(videoSupportsHDR(primeVideo, "4k")).toBe(true);
        expect(videoSupportsHDR(primeVideo, "1080p")).toBe(false);
        expect(resolveVideoDynamicRange(primeVideo, "4k", "HDR")).toBe("hdr");
        expect(resolveVideoDynamicRange(primeVideo, "720p", "hdr")).toBe("sdr");
        expect(videoEffectiveRatios(primeVideo, "4k")).toContain("UHD");
        expect(videoEffectiveRatios(primeVideo, "4k")).toContain("DCI");
        expect(videoEffectiveRatios(primeVideo, "1080p")).not.toContain("UHD");
        expect(videoEffectiveRatios(primeVideo, "4k", { allowFourKRatios: false })).not.toContain("UHD");
    });

    test("VideoSettingsPanel renders 4-column resolutions, HDR toggle, and 4K-only UHD/DCI ratios gated by operation", () => {
        const config = makeHappyWanChannel();
        const html4K = renderToStaticMarkup(<VideoSettingsPanel config={config} theme={canvasThemes.dark} onConfigChange={() => {}} />);
        expect(html4K).toContain("grid-cols-4");
        expect(html4K).toContain(">4K<");
        expect(html4K).toContain("HDR (4K)");
        expect(html4K).toContain(">UHD<");
        expect(html4K).toContain(">DCI<");

        // I2V disallows UHD/DCI ratios on HappyWan Prime.
        const i2vConstraints = videoSettingsConstraints(config, { imageCount: 1 }, { videoEditOperation: "image_to_video" });
        expect(i2vConstraints.disallowFourKRatios).toBe(true);
        const htmlI2V = renderToStaticMarkup(
            <VideoSettingsPanel config={config} taskConstraints={i2vConstraints} theme={canvasThemes.dark} onConfigChange={() => {}} />,
        );
        expect(htmlI2V).not.toContain(">UHD<");
        expect(htmlI2V).not.toContain(">DCI<");

        // Standard happywan has no 4K, no HDR toggle, and no UHD/DCI.
        const stdHtml = renderToStaticMarkup(
            <VideoSettingsPanel
                config={{ ...config, model: "beeftv::happywan", vquality: "1080p", size: "16:9", videoDynamicRange: "hdr" }}
                theme={canvasThemes.dark}
                onConfigChange={() => {}}
            />,
        );
        expect(stdHtml).not.toContain(">4K<");
        expect(stdHtml).not.toContain("HDR (");
        expect(stdHtml).not.toContain("HDR 画质");
        expect(stdHtml).not.toContain(">UHD<");
    });

    test("canvasNodeCostTarget forwards videoDynamicRange when HDR is enabled", () => {
        const config = makeHappyWanChannel();
        const hdrTarget = canvasNodeCostTarget({
            mode: "video",
            config,
            referenceImages: 0,
            referenceVideos: 0,
        });
        expect(hdrTarget?.parameters).toEqual({
            vquality: "4k",
            seconds: "5",
            count: "1",
            videoDynamicRange: "hdr",
        });

        const sdrTarget = canvasNodeCostTarget({
            mode: "video",
            config: { ...config, videoDynamicRange: "sdr" },
            referenceImages: 0,
            referenceVideos: 0,
        });
        expect(sdrTarget?.parameters).toEqual({
            vquality: "4k",
            seconds: "5",
            count: "1",
        });

        // Stale HDR on unsupported resolution or model is filtered out by canvasNodeCostTarget.
        const staleTarget = canvasNodeCostTarget({
            mode: "video",
            config: { ...config, vquality: "1080p", videoDynamicRange: "hdr" },
            referenceImages: 0,
            referenceVideos: 0,
        });
        expect(staleTarget?.parameters).toEqual({
            vquality: "1080p",
            seconds: "5",
            count: "1",
        });
    });

    test("buildGenerationConfig sanitizes UHD/DCI ratios for I2V, edit ops, and non-4K resolutions; nodeSizeFromRatio handles UHD/DCI", () => {
        const config = makeHappyWanChannel();
        const baseNode: CanvasNodeData = {
            id: "v1",
            type: CanvasNodeType.Video,
            x: 0,
            y: 0,
            width: 320,
            height: 180,
            title: "镜头",
            metadata: {
                model: "beeftv::happywan-prime",
                vquality: "4k",
                size: "DCI",
                videoDynamicRange: "hdr",
            },
        };

        // Pure text-to-video keeps DCI + HDR.
        const t2vCfg = buildGenerationConfig(config, baseNode, "video", {
            capability: "video",
            input: { textCount: 0, imageCount: 0, videoCount: 0, audioCount: 0, characterCount: 0 },
        });
        expect(t2vCfg.size).toBe("DCI");
        expect(t2vCfg.videoDynamicRange).toBe("hdr");

        // Connected 1 image enters image_to_video -> DCI must normalize to 16:9 to match UI.
        const i2vCfg = buildGenerationConfig(config, baseNode, "video", {
            capability: "video",
            input: { textCount: 0, imageCount: 1, videoCount: 0, audioCount: 0, characterCount: 0 },
        });
        expect(i2vCfg.size).toBe("16:9");

        // Video edit operation extend -> DCI must normalize to 16:9.
        const extendCfg = buildGenerationConfig(config, { ...baseNode, metadata: { ...baseNode.metadata, videoEditOperation: "extend" } }, "video");
        expect(extendCfg.size).toBe("16:9");

        // Resolution downgraded to 1080p -> DCI normalizes to 16:9 and HDR resets to sdr.
        const downCfg = buildGenerationConfig(config, { ...baseNode, metadata: { ...baseNode.metadata, vquality: "1080p" } }, "video");
        expect(downCfg.size).toBe("16:9");
        expect(downCfg.videoDynamicRange).toBe("sdr");

        // nodeSizeFromRatio recognizes UHD (16:9) and DCI (256:135).
        const uhdBox = nodeSizeFromRatio("UHD", 400, 400);
        const dciBox = nodeSizeFromRatio("DCI", 400, 400);
        expect(uhdBox).not.toBeNull();
        expect(dciBox).not.toBeNull();
        expect(dciBox!.width / dciBox!.height).toBeGreaterThan(uhdBox!.width / uhdBox!.height);

        // sanitizeServerVideoCapability uppercases & deduplicates fourKRatios.
        const normalized = sanitizeServerVideoCapability({
            ...config.channels[0]!.modelProfiles![0]!.capabilityConfig!.video!,
            controls: { dynamicRange: ["sdr", "hdr"], dynamicRangeResolutions: ["4k"], fourKRatios: ["uhd", "UHD", "dci"] },
        });
        expect(normalized?.controls?.fourKRatios).toEqual(["UHD", "DCI"]);
    });
});
