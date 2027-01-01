import { expect, test } from "bun:test";
import { resolveCanvasNodeGenerationPreview, hydrateNodeGenerationContext, buildNodeGenerationContext } from "../src/components/canvas/canvas-node-generation";
import { deriveMutedVideoReferenceViaBackend, isSilentVideoSeparationError } from "../src/components/canvas/canvas-node-generation-hydrate";
import { migrateCanvasNodeReferenceMetadata } from "../src/lib/canvas/canvas-reference-replace";
import { resolveVideoReferenceModeState } from "../src/lib/canvas/video-reference-mode";
import { CanvasNodeType } from "../src/types/canvas";

const extractedCalls: Array<{ projectId: string; videoId: string; clientOperationId: string }> = [];
const mockExtractReferenceAudio = async (input: {
    videoRef: { id?: string; name?: string; url?: string; storageKey?: string; durationMs?: number };
    projectId: string;
    clientOperationId: string;
}) => {
    extractedCalls.push({
        projectId: input.projectId,
        videoId: input.videoRef.id || "",
        clientOperationId: input.clientOperationId,
    });
    return {
        id: input.videoRef.id || "v-ref",
        name: `${input.videoRef.name || "视频"} · 音轨`,
        type: "audio/mpeg",
        url: "https://example.test/extracted-audio.mp3",
        storageKey: "resource:audio-extracted-1",
        durationMs: input.videoRef.durationMs ?? 5000,
    };
};

test("connected video marked in videoAudioOnlyNodeIds routes to referenceAudios without video face reference", async () => {
    extractedCalls.length = 0;
    const refVideo = {
        id: "vid-src",
        type: CanvasNodeType.Video,
        title: "人声素材",
        position: { x: 0, y: 0 },
        width: 320,
        height: 180,
        metadata: {
            content: "https://example.test/ref.mp4",
            storageKey: "resource:vid-src-1",
            durationMs: 5000,
        },
    };
    const targetVideo = {
        id: "vid-target",
        type: CanvasNodeType.Video,
        title: "目标镜头",
        position: { x: 400, y: 0 },
        width: 320,
        height: 180,
        metadata: {
            prompt: "参考 @[node:vid-src] 的人声语调",
            videoAudioOnlyNodeIds: ["vid-src"],
        },
    };
    const connections = [{ id: "edge-1", fromNodeId: "vid-src", toNodeId: "vid-target" }];
    const nodes = [refVideo, targetVideo];

    const modeWithAudioOnly = resolveVideoReferenceModeState({
        metadata: targetVideo.metadata,
        references: [
            { nodeId: "img-1", kind: "image", label: "图片1", active: true },
            { nodeId: "vid-src", kind: "video", label: "视频1", active: true },
        ],
        referenceVideoSupported: true,
        maxFrameAudios: 1,
    });
    expect(modeWithAudioOnly.canSelectFrames).toBe(true);
    const modeWithFullVideo = resolveVideoReferenceModeState({
        metadata: { prompt: targetVideo.metadata.prompt },
        references: [
            { nodeId: "img-1", kind: "image", label: "图片1", active: true },
            { nodeId: "vid-src", kind: "video", label: "视频1", active: true },
        ],
        referenceVideoSupported: true,
        maxFrameAudios: 1,
    });
    expect(modeWithFullVideo.canSelectFrames).toBe(false);

    const preview = resolveCanvasNodeGenerationPreview(targetVideo, "video", targetVideo.metadata.prompt, nodes, connections, []);
    expect(preview.referenceVideos).toHaveLength(0);
    expect(preview.referenceAudios).toHaveLength(1);
    expect(preview.referenceAudios[0].extractFromVideo?.id).toBe("vid-src");
    expect(preview.inputSummary.videoCount).toBe(0);
    expect(preview.inputSummary.audioCount).toBe(1);

    const hydrated = await hydrateNodeGenerationContext(
        {
            prompt: targetVideo.metadata.prompt,
            referenceImages: [],
            referenceVideos: preview.referenceVideos,
            referenceAudios: preview.referenceAudios,
            characterReferences: [],
            resolvedCharacterVersions: [],
            resolvedCharacterVoices: [],
            textCount: 0,
            imageCount: 0,
            videoCount: 0,
            audioCount: 1,
        },
        "proj-1",
        undefined,
        "video",
        false,
        true,
        undefined,
        undefined,
        mockExtractReferenceAudio,
    );
    expect(extractedCalls).toHaveLength(1);
    expect(extractedCalls[0].projectId).toBe("proj-1");
    expect(extractedCalls[0].videoId).toBe("vid-src");
    expect(hydrated.referenceVideos).toHaveLength(0);
    expect(hydrated.referenceAudios).toHaveLength(1);
    expect(hydrated.referenceAudios[0].sourceNodeId).toBe("vid-src");
    expect(hydrated.referenceAudios[0].url).toBe("https://example.test/extracted-audio.mp3");
    expect(hydrated.referenceAudios[0].storageKey).toBe("resource:audio-extracted-1");
});

test("audio-only video preserves @视频N canvas slots in 2-video graphs without misbinding to the other video", () => {
    const vid1 = {
        id: "vid-voice",
        type: CanvasNodeType.Video,
        title: "人声视频",
        position: { x: 0, y: 0 },
        width: 320,
        height: 180,
        metadata: { content: "https://example.test/v1.mp4", storageKey: "resource:v1", durationMs: 4000 },
    };
    const vid2 = {
        id: "vid-motion",
        type: CanvasNodeType.Video,
        title: "动作视频",
        position: { x: 0, y: 240 },
        width: 320,
        height: 180,
        metadata: { content: "https://example.test/v2.mp4", storageKey: "resource:v2", durationMs: 4000 },
    };
    const target = {
        id: "vid-target",
        type: CanvasNodeType.Video,
        title: "输出镜头",
        position: { x: 400, y: 0 },
        width: 320,
        height: 180,
        metadata: {
            prompt: "只参考 @视频1 的声音节奏，画面动作跟随 @视频2",
            videoAudioOnlyNodeIds: ["vid-voice"],
        },
    };
    const connections = [
        { id: "e1", fromNodeId: "vid-voice", toNodeId: "vid-target" },
        { id: "e2", fromNodeId: "vid-motion", toNodeId: "vid-target" },
    ];
    const compiled = buildNodeGenerationContext(target.id, [vid1, vid2, target], connections, target.metadata.prompt, [], true, { preserveMediaBindings: true });
    expect(compiled.referenceAudios).toHaveLength(1);
    expect(compiled.referenceAudios[0].sourceNodeId).toBe("vid-voice");
    expect(compiled.referenceVideos).toHaveLength(1);
    expect(compiled.referenceVideos[0].id).toBe("vid-motion");
    expect(compiled.prompt).toContain("@音频1");
    expect(compiled.prompt).toContain("@视频1");

    // Single-video @视频1 mention must also resolve cleanly to referenceAudios without leaking face frames.
    const singleTarget = {
        ...target,
        metadata: { prompt: "参考 @视频1 的旁白语气", videoAudioOnlyNodeIds: ["vid-voice"] },
    };
    const singleCompiled = buildNodeGenerationContext(
        singleTarget.id,
        [vid1, singleTarget],
        [{ id: "e1", fromNodeId: "vid-voice", toNodeId: "vid-target" }],
        singleTarget.metadata.prompt,
        [],
        true,
        { preserveMediaBindings: true },
    );
    expect(singleCompiled.referenceAudios).toHaveLength(1);
    expect(singleCompiled.referenceAudios[0].sourceNodeId).toBe("vid-voice");
    expect(singleCompiled.referenceVideos).toHaveLength(0);
    expect(singleCompiled.prompt).toContain("@音频1");
});

test("migrateCanvasNodeReferenceMetadata remaps or drops videoAudioOnlyNodeIds on reference replacement or removal", () => {
    const baseMeta = {
        videoAudioOnlyNodeIds: ["vid-1", "vid-2"],
        videoReferenceOrder: ["vid-1", "vid-2"],
    };
    const remapped = migrateCanvasNodeReferenceMetadata(
        baseMeta,
        "vid-1",
        { nextNodeId: "vid-3", isImage: false, isVideo: true, isMediaOrCharacter: true },
        true,
    );
    expect(remapped?.videoAudioOnlyNodeIds).toEqual(["vid-3", "vid-2"]);

    const replacedWithImage = migrateCanvasNodeReferenceMetadata(
        baseMeta,
        "vid-1",
        { nextNodeId: "img-9", isImage: true, isVideo: false, isMediaOrCharacter: true },
        true,
    );
    expect(replacedWithImage?.videoAudioOnlyNodeIds).toEqual(["vid-2"]);

    const removedLast = migrateCanvasNodeReferenceMetadata(
        { videoAudioOnlyNodeIds: ["vid-1"] },
        "vid-1",
        null,
        true,
    );
    expect(removedLast?.videoAudioOnlyNodeIds).toBeUndefined();

    const mutedRemapped = migrateCanvasNodeReferenceMetadata(
        { videoMutedNodeIds: ["vid-1", "vid-2"] },
        "vid-1",
        { nextNodeId: "vid-3", isImage: false, isVideo: true, isMediaOrCharacter: true },
        true,
    );
    expect(mutedRemapped?.videoMutedNodeIds).toEqual(["vid-3", "vid-2"]);

    const mutedDropped = migrateCanvasNodeReferenceMetadata(
        { videoMutedNodeIds: ["vid-1"] },
        "vid-1",
        { nextNodeId: "img-9", isImage: true, isVideo: false, isMediaOrCharacter: true },
        true,
    );
    expect(mutedDropped?.videoMutedNodeIds).toBeUndefined();
});

test("connected video marked in videoMutedNodeIds keeps video reference count and strips audio before submission", async () => {
    const mutedCalls: Array<{ projectId: string; videoId: string; clientOperationId: string }> = [];
    const refVideo = {
        id: "vid-src",
        type: CanvasNodeType.Video,
        title: "口播带货原片",
        position: { x: 0, y: 0 },
        width: 320,
        height: 180,
        metadata: {
            content: "https://example.test/yanwo.mp4",
            storageKey: "resource:vid-yanwo-1",
            durationMs: 15000,
        },
    };
    const targetVideo = {
        id: "vid-target",
        type: CanvasNodeType.Video,
        title: "桂花蜂蜜复刻",
        position: { x: 400, y: 0 },
        width: 320,
        height: 180,
        metadata: {
            prompt: "参考 @[node:vid-src] 的运镜与剪辑节奏，改讲手作桂花蜂蜜",
            videoMutedNodeIds: ["vid-src"],
        },
    };
    const connections = [{ id: "edge-1", fromNodeId: "vid-src", toNodeId: "vid-target" }];
    const nodes = [refVideo, targetVideo];

    const preview = resolveCanvasNodeGenerationPreview(targetVideo, "video", targetVideo.metadata.prompt, nodes, connections, []);
    expect(preview.referenceVideos).toHaveLength(1);
    expect(preview.referenceVideos[0].stripAudioFromVideo).toBe(true);
    expect(preview.referenceAudios).toHaveLength(0);
    expect(preview.inputSummary.videoCount).toBe(1);
    expect(preview.inputSummary.audioCount).toBe(0);

    const hydrated = await hydrateNodeGenerationContext(
        {
            prompt: targetVideo.metadata.prompt,
            referenceImages: [],
            referenceVideos: preview.referenceVideos,
            referenceAudios: preview.referenceAudios,
            characterReferences: [],
            resolvedCharacterVersions: [],
            resolvedCharacterVoices: [],
            textCount: 0,
            imageCount: 0,
            videoCount: 1,
            audioCount: 0,
        },
        "proj-ecom",
        undefined,
        "video",
        false,
        true,
        undefined,
        undefined,
        undefined,
        {
            extractMutedVideo: async (input) => {
                mutedCalls.push({
                    projectId: input.projectId,
                    videoId: input.videoRef.id,
                    clientOperationId: input.clientOperationId,
                });
                return {
                    ...input.videoRef,
                    name: `${input.videoRef.name} · 仅画面`,
                    url: "https://example.test/yanwo-muted.mp4",
                    storageKey: "resource:vid-yanwo-muted-1",
                    stripAudioFromVideo: undefined,
                };
            },
        },
    );
    expect(mutedCalls).toHaveLength(1);
    expect(mutedCalls[0].projectId).toBe("proj-ecom");
    expect(mutedCalls[0].videoId).toBe("vid-src");
    expect(hydrated.referenceVideos).toHaveLength(1);
    expect(hydrated.referenceVideos[0].url).toBe("https://example.test/yanwo-muted.mp4");
    expect(hydrated.referenceVideos[0].storageKey).toBe("resource:vid-yanwo-muted-1");
    expect(hydrated.referenceVideos[0].stripAudioFromVideo).toBeUndefined();

    // Already-silent video (videoHasAudio: false) skips unnecessary backend stripping
    const silentRef = { ...refVideo, metadata: { ...refVideo.metadata, videoHasAudio: false } };
    const silentPreview = resolveCanvasNodeGenerationPreview(targetVideo, "video", targetVideo.metadata.prompt, [silentRef, targetVideo], connections, []);
    expect(silentPreview.referenceVideos).toHaveLength(1);
    expect(silentPreview.referenceVideos[0].stripAudioFromVideo).toBeUndefined();

    // audioOnly takes precedence over muted if persisted metadata ever contains both
    const bothTarget = { ...targetVideo, metadata: { ...targetVideo.metadata, videoAudioOnlyNodeIds: ["vid-src"], videoMutedNodeIds: ["vid-src"] } };
    const bothPreview = resolveCanvasNodeGenerationPreview(bothTarget, "video", bothTarget.metadata.prompt, [refVideo, bothTarget], connections, []);
    expect(bothPreview.referenceAudios).toHaveLength(1);
    expect(bothPreview.referenceVideos).toHaveLength(0);

    // Disjoint cleanup when replacement collides with existing audio-only entry
    const collided = migrateCanvasNodeReferenceMetadata(
        { videoAudioOnlyNodeIds: ["vid-2"], videoMutedNodeIds: ["vid-1"] },
        "vid-1",
        { nextNodeId: "vid-2", isImage: false, isVideo: true, isMediaOrCharacter: true },
        true,
    );
    expect(collided?.videoAudioOnlyNodeIds).toEqual(["vid-2"]);
    expect(collided?.videoMutedNodeIds).toBeUndefined();
});

test("deriveMutedVideoReferenceViaBackend supports non-owned URLs and treats 400 no-audio videos as already muted", async () => {
    const silentErr = Object.assign(new Error("原视频没有音轨，无法分离音频。"), { status: 400 });
    expect(isSilentVideoSeparationError(silentErr)).toBe(true);
    expect(isSilentVideoSeparationError(Object.assign(new Error("原视频没有音轨"), { status: 500 }))).toBe(false);

    const externalVideo = {
        id: "vid-ext",
        name: "外部无声参考",
        type: "video/mp4",
        url: "https://cdn.example.test/silent-clip.mp4",
        durationMs: 8000,
        stripAudioFromVideo: true,
    };
    const fellBack = await deriveMutedVideoReferenceViaBackend(
        { videoRef: externalVideo, projectId: "proj-web", clientOperationId: "op-1" },
        {
            canUseNativeTools: () => true,
            separateVideoAudio: async () => {
                throw silentErr;
            },
        },
    );
    expect(fellBack.url).toBe("https://cdn.example.test/silent-clip.mp4");
    expect(fellBack.stripAudioFromVideo).toBeUndefined();

    const derivedOk = await deriveMutedVideoReferenceViaBackend(
        { videoRef: externalVideo, projectId: "proj-web", clientOperationId: "op-2" },
        {
            canUseNativeTools: () => true,
            separateVideoAudio: async () => ({
                durationMs: 8000,
                audio: { id: "a1", name: "a.mp3", url: "https://cdn.example.test/a.mp3", storageKey: "resource:a1", mimeType: "audio/mpeg", bytes: 1000 },
                mutedVideo: { id: "m1", name: "m.mp4", url: "https://cdn.example.test/m.mp4", storageKey: "resource:m1", mimeType: "video/mp4", bytes: 4200, width: 720, height: 1280 },
            }),
        },
    );
    expect(derivedOk.url).toBe("https://cdn.example.test/m.mp4");
    expect(derivedOk.storageKey).toBe("resource:m1");
    expect(derivedOk.bytes).toBe(4200);
    expect(derivedOk.width).toBe(720);
    expect(derivedOk.height).toBe(1280);
    expect(derivedOk.stripAudioFromVideo).toBeUndefined();
});
