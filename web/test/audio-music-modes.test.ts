import { describe, expect, test } from "bun:test";

import { buildNodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import {
    buildAudioTaskMetadata,
    connectedTextNodesForNode,
    musicModeDisabledReason,
    musicTextNodeContent,
    resolveEffectiveMusicLyrics,
    resolveEffectiveMusicMode,
    resolveMusicModeCapabilities,
    resolveMusicModeMeta,
} from "@/lib/audio-music-modes";
import { resolveEffectiveAudioNodeState } from "@/lib/audio-mode-bundle";
import { isMediaControlRequired, sanitizeMediaCapabilities } from "@/lib/media-capabilities";
import { createModelChannel, defaultConfig, type AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";

const opaqueMusicCap = sanitizeMediaCapabilities({
    audio: {
        operations: ["generate"],
        options: ["lyrics", "is_instrumental", "gender", "styles", "duration", "audio_start", "audio_end"],
        reference_kinds: ["audio", "image", "video"],
        max_outputs: 1,
        prompt_max_chars: 2000,
        output_formats: ["mp3"],
        controls: {
            lyrics: { type: "string", max_chars: 5000, required_when: { reference_kind: "audio" } },
            is_instrumental: { type: "boolean", default: false },
            gender: { type: "string", enum: ["female", "male"], labels: { female: "女声", male: "男声" }, visible_when: { is_instrumental: false } },
            styles: { type: "array", enum: ["pop", "lo-fi"], visible_when: { is_instrumental: false } },
            duration: { type: "number", min: 120, max: 300 },
            audio_start: { type: "number", min: 0, max: 2147483647 },
            audio_end: { type: "number", min: 1, max: 2147483647 },
            audio_urls: { type: "array", max: 1 },
            image_urls: { type: "array", max: 1 },
            video_urls: { type: "array", max: 1 },
        },
    },
})!;

function makeMusicConfig(): AiConfig {
    const channel = createModelChannel({
        id: "beeftv",
        name: "BeefTV",
        apiFormat: "openai",
        enabled: true,
        baseUrl: "https://beeftv.cn/v1",
        models: ["opaque-music-v9"],
        modelProfiles: [
            {
                model: "opaque-music-v9",
                displayName: "Opaque Music V9",
                capability: "audio",
                protocol: "openai-audio",
                enabled: true,
                mediaCapabilitiesVersion: "v1",
                mediaCapabilities: opaqueMusicCap,
            },
        ],
    });
    return {
        ...defaultConfig,
        audioModel: "beeftv::opaque-music-v9",
        audioModels: ["beeftv::opaque-music-v9"],
        channels: [channel],
    };
}

describe("capability-driven music modes and lyrics binding", () => {
    test("sanitizes and evaluates required_when strictly from declared capabilities", () => {
        const lyricsCtrl = opaqueMusicCap.audio!.controls!.lyrics;
        expect(lyricsCtrl.required_when).toEqual({ reference_kind: "audio" });
        expect(isMediaControlRequired(lyricsCtrl, { reference_kind: "audio" })).toBe(true);
        expect(isMediaControlRequired(lyricsCtrl, { reference_kind: "AUDIO" })).toBe(true);
        expect(isMediaControlRequired(lyricsCtrl, { reference_kind: "" })).toBe(false);
        expect(isMediaControlRequired(lyricsCtrl, { reference_kind: "image" })).toBe(false);

        const flagCtrl = { type: "string", required_when: { is_instrumental: false } };
        expect(isMediaControlRequired(flagCtrl, { is_instrumental: "false" })).toBe(true);
        expect(isMediaControlRequired(flagCtrl, { is_instrumental: "0" })).toBe(true);
        expect(isMediaControlRequired(flagCtrl, { is_instrumental: true })).toBe(false);
    });

    test("derives all 5 modes and per-mode control visibility without hardcoded model names", () => {
        const caps = resolveMusicModeCapabilities(opaqueMusicCap.audio)!;
        expect(caps.availableModes).toEqual(["prompt", "lyrics", "instrumental", "remix", "soundtrack"]);

        expect(resolveEffectiveMusicMode({ caps, audioCount: 1, imageCount: 0, videoCount: 0 })).toBe("remix");
        expect(resolveEffectiveMusicMode({ caps, audioCount: 0, imageCount: 1, videoCount: 0 })).toBe("soundtrack");
        expect(resolveEffectiveMusicMode({ caps, explicitMode: "instrumental", audioCount: 0, imageCount: 0, videoCount: 0 })).toBe("instrumental");
        expect(resolveEffectiveMusicMode({ caps, hasLyrics: true, audioCount: 0, imageCount: 0, videoCount: 0 })).toBe("lyrics");
        expect(resolveEffectiveMusicMode({ caps, audioCount: 0, imageCount: 0, videoCount: 0 })).toBe("prompt");

        const remixMeta = resolveMusicModeMeta("remix", caps);
        expect(remixMeta.lyricsVisible).toBe(true);
        expect(remixMeta.lyricsRequired).toBe(true);
        expect(remixMeta.lyricsLabel).toBe("新歌词（必填）");
        expect(remixMeta.helperNote).toContain("3.9s");
        expect(remixMeta.helperNote).toContain("扩编为整首");
        expect(remixMeta.showGender).toBe(false);
        expect(remixMeta.showDuration).toBe(false);
        expect(remixMeta.showStyles).toBe(false);
        expect(remixMeta.showAudioWindow).toBe(false);

        const promptMeta = resolveMusicModeMeta("prompt", caps);
        expect(promptMeta.promptPlaceholder).toContain("连入音频可改词翻唱");
        expect(promptMeta.promptPlaceholder).toContain("连入图片/视频可画面配乐");

        const lyricsMeta = resolveMusicModeMeta("lyrics", caps);
        expect(lyricsMeta.lyricsVisible).toBe(true);
        expect(lyricsMeta.lyricsRequired).toBe(false);
        expect(lyricsMeta.showGender).toBe(true);
        expect(lyricsMeta.showDuration).toBe(true);

        const soundtrackMeta = resolveMusicModeMeta("soundtrack", caps);
        expect(soundtrackMeta.lyricsVisible).toBe(false);
        expect(soundtrackMeta.showAudioWindow).toBe(true);
    });

    test("bound text node supplies lyrics and is excluded from style prompt assembly", () => {
        const nodes: CanvasNodeData[] = [
            {
                id: "src-audio",
                type: CanvasNodeType.Audio,
                title: "原曲",
                position: { x: 0, y: 0 },
                width: 240,
                height: 120,
                metadata: { content: "/demo/src.mp3", storageKey: "resource:a1", status: "success" },
            },
            {
                id: "src-lyrics",
                type: CanvasNodeType.Text,
                title: "新歌词草稿",
                position: { x: 0, y: 160 },
                width: 240,
                height: 120,
                metadata: { content: "[Verse]\n晚风吹过旧巷", status: "success" },
            },
            {
                id: "target-audio",
                type: CanvasNodeType.Audio,
                title: "改词节点",
                position: { x: 320, y: 60 },
                width: 300,
                height: 140,
                metadata: {
                    model: "beeftv::opaque-music-v9",
                    prompt: "华语流行抒情，温暖男声",
                    composerContent: "华语流行抒情，温暖男声",
                    audioLyricsNodeId: "src-lyrics",
                },
            },
        ];
        const conns: CanvasConnection[] = [
            { id: "c1", fromNodeId: "src-audio", toNodeId: "target-audio" },
            { id: "c2", fromNodeId: "src-lyrics", toNodeId: "target-audio" },
        ];
        const resolved = resolveEffectiveMusicLyrics(nodes[2], nodes, "", conns);
        expect(resolved.text).toBe("[Verse]\n晚风吹过旧巷");
        expect(resolved.boundNodeId).toBe("src-lyrics");

        const ctx = buildNodeGenerationContext("target-audio", nodes, conns, "华语流行抒情，温暖男声", []);
        expect(ctx.prompt).toBe("华语流行抒情，温暖男声");
        expect(ctx.prompt).not.toContain("晚风吹过旧巷");

        const explicitMentionCtx = buildNodeGenerationContext("target-audio", nodes, conns, "华语流行抒情 @[新歌词草稿]", []);
        expect(explicitMentionCtx.prompt).not.toContain("晚风吹过旧巷");

        const state = resolveEffectiveAudioNodeState({
            config: makeMusicConfig(),
            modelOption: "beeftv::opaque-music-v9",
            node: nodes[2],
            inputSummary: { imageCount: 0, videoCount: 0, audioCount: 1, characterCount: 0 },
            referenceNodes: nodes,
            referenceConnections: conns,
        });
        expect(state.musicMode).toBe("remix");
        expect(state.musicMeta?.lyricsRequired).toBe(true);
        expect(state.compatibilityError).toBe("");
    });

    test("disconnected, deleted, or empty bound text nodes do not leak stale lyrics or trigger lyrics mode", () => {
        const audioNode: CanvasNodeData = {
            id: "target-audio",
            type: CanvasNodeType.Audio,
            title: "音乐节点",
            position: { x: 200, y: 0 },
            width: 300,
            height: 140,
            metadata: { model: "beeftv::opaque-music-v9", audioLyricsNodeId: "unrelated-text" },
        };
        const unrelatedText: CanvasNodeData = {
            id: "unrelated-text",
            type: CanvasNodeType.Text,
            title: "无关笔记",
            position: { x: 0, y: 0 },
            width: 240,
            height: 120,
            metadata: { content: "不应被读取的文本" },
        };
        const emptyFallbackText: CanvasNodeData = {
            id: "fallback-text",
            type: CanvasNodeType.Text,
            title: "草稿",
            position: { x: 0, y: 160 },
            width: 240,
            height: 120,
            metadata: { content: "", composerContent: "回退歌词内容" },
        };
        expect(connectedTextNodesForNode(audioNode.id, [audioNode, unrelatedText], [])).toEqual([]);
        expect(musicTextNodeContent(emptyFallbackText)).toBe("回退歌词内容");

        const disconnected = resolveEffectiveMusicLyrics(audioNode, [audioNode, unrelatedText], "", []);
        expect(disconnected.boundNode).toBeUndefined();
        expect(disconnected.staleBoundNodeId).toBe("unrelated-text");
        expect(disconnected.text).toBe("");

        const state = resolveEffectiveAudioNodeState({
            config: makeMusicConfig(),
            modelOption: "beeftv::opaque-music-v9",
            node: audioNode,
            inputSummary: { imageCount: 0, videoCount: 0, audioCount: 0, characterCount: 0 },
            referenceNodes: [audioNode, unrelatedText],
            referenceConnections: [],
        });
        expect(state.musicMode).toBe("prompt");
        expect(state.requiresPrompt).toBe(true);
    });

    test("disables incompatible tabs when media refs are connected and builds identical normal/retry task metadata from snapshot", () => {
        expect(musicModeDisabledReason("instrumental", { audioCount: 1, imageCount: 0, videoCount: 0 })).toContain("参考音频");
        expect(musicModeDisabledReason("remix", { audioCount: 1, imageCount: 0, videoCount: 0 })).toBeUndefined();
        expect(musicModeDisabledReason("lyrics", { audioCount: 0, imageCount: 1, videoCount: 0 })).toContain("画面素材");

        const frozenText: CanvasNodeData = {
            id: "lyrics-1",
            type: CanvasNodeType.Text,
            title: "歌词节点",
            position: { x: 0, y: 0 },
            width: 200,
            height: 100,
            metadata: { content: "[Chorus]\n冻结版本歌词" },
        };
        const sourceNode: CanvasNodeData = {
            id: "audio-1",
            type: CanvasNodeType.Audio,
            title: "改词任务",
            position: { x: 240, y: 0 },
            width: 280,
            height: 120,
            metadata: {
                model: "beeftv::opaque-music-v9",
                audioLyricsNodeId: "lyrics-1",
                audioLyrics: "旧内联歌词",
                audioMusicMode: "remix",
            },
        };
        const conns: CanvasConnection[] = [{ id: "e1", fromNodeId: "lyrics-1", toNodeId: "audio-1" }];
        const cfg: AiConfig = {
            ...makeMusicConfig(),
            model: "beeftv::opaque-music-v9",
            audioModel: "beeftv::opaque-music-v9",
            audioIsInstrumental: "true",
            audioGender: "male",
            audioDuration: "180",
            audioStyles: "pop,rock",
        };
        const plan = buildAudioTaskMetadata({
            sourceNode,
            sourceNodeId: sourceNode.id,
            generationConfig: cfg,
            audioOperation: "generate",
            referenceCounts: { audioCount: 1, imageCount: 0, videoCount: 0 },
            snapshotNodes: [frozenText, sourceNode],
            snapshotConnections: conns,
            retry: true,
        });
        expect(plan.musicMode).toBe("remix");
        expect(plan.resolvedLyrics).toBe("[Chorus]\n冻结版本歌词");
        expect(plan.metadata.retry).toBe(true);
        expect(plan.metadata.audioMusicMode).toBe("remix");
        expect(plan.metadata.audioLyrics).toBe("[Chorus]\n冻结版本歌词");
        expect(plan.metadata.audioIsInstrumental).toBeUndefined();
        expect(plan.metadata.audioGender).toBeUndefined();
        expect(plan.metadata.audioDuration).toBeUndefined();
        expect(plan.metadata.audioStyles).toBeUndefined();
    });

    test("remix mode selected without reference audio reports clear missing-reference guidance", () => {
        const node: CanvasNodeData = {
            id: "target-audio",
            type: CanvasNodeType.Audio,
            title: "改词节点",
            position: { x: 0, y: 0 },
            width: 300,
            height: 140,
            metadata: { model: "beeftv::opaque-music-v9", audioMusicMode: "remix" },
        };
        const state = resolveEffectiveAudioNodeState({
            config: makeMusicConfig(),
            modelOption: "beeftv::opaque-music-v9",
            node,
            inputSummary: { imageCount: 0, videoCount: 0, audioCount: 0, characterCount: 0 },
        });
        expect(state.musicMode).toBe("remix");
        expect(state.compatibilityError).toContain("请先连接 1 段参考音频");
    });
});
