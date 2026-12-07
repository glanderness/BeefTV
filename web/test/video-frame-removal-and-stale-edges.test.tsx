import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ConnectedReferenceShelf } from "@/components/canvas/canvas-node-reference-shelf";
import { canvasThemes } from "@/lib/canvas-theme";
import { canvasVideoOperationPreference } from "@/lib/canvas/canvas-generation-config";
import { buildVideoGenerationMetadata } from "@/lib/canvas/canvas-project-generation-metadata";
import { cleanupRemovedConnectionsReferenceMetadata } from "@/lib/canvas/canvas-reference-replace";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { buildVideoFrameChangePatch, hasConnectedExplicitVideoFrame, resolveVideoReferenceModeState } from "@/lib/canvas/video-reference-mode";
import { createModelChannel, defaultConfig, normalizeConfigSnapshot } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import { managedVideoCatalogItem } from "./managed-video-fixture";

const makeImageRefs = (ids: string[]): CanvasResourceReference[] =>
    ids.map((id, index) => ({
        id,
        nodeId: id,
        kind: "image",
        label: `图片${index + 1}`,
        title: `镜头${index + 1}`,
        active: true,
        previewUrl: `https://example.com/${id}.png`,
    }));

describe("Bug 6: first/last frame removal & stale edge cleanup", () => {
    test("cleanupRemovedConnectionsReferenceMetadata cleans stale frame and reference-order metadata on direct and config-backed edge deletion", () => {
        const img1: CanvasNodeData = { id: "img-1", type: CanvasNodeType.Image, title: "图1", position: { x: 0, y: 0 }, width: 200, height: 150, metadata: { content: "/r1" } };
        const img2: CanvasNodeData = { id: "img-2", type: CanvasNodeType.Image, title: "图2", position: { x: 0, y: 200 }, width: 200, height: 150, metadata: { content: "/r2" } };
        const video: CanvasNodeData = {
            id: "vid-1",
            type: CanvasNodeType.Video,
            title: "视频1",
            position: { x: 300, y: 0 },
            width: 300,
            height: 200,
            metadata: {
                videoStartFrameNodeId: "img-1",
                videoEndFrameNodeId: "img-2",
                videoReferenceOrder: ["img-1", "img-2"],
            },
        };
        const previousConnections: CanvasConnection[] = [
            { id: "e1", fromNodeId: "img-1", toNodeId: "vid-1" },
            { id: "e2", fromNodeId: "img-2", toNodeId: "vid-1" },
        ];
        const nextConnections = previousConnections.filter((edge) => edge.id !== "e2");

        const cleaned = cleanupRemovedConnectionsReferenceMetadata([img1, img2, video], previousConnections, nextConnections);
        const updatedVideo = cleaned.find((item) => item.id === "vid-1");
        expect(updatedVideo?.metadata?.videoStartFrameNodeId).toBe("img-1");
        expect(updatedVideo?.metadata?.videoEndFrameNodeId).toBeUndefined();
        expect(updatedVideo?.metadata?.videoReferenceOrder).toEqual(["img-1"]);
    });

    test("stale disconnected frame IDs are ignored in hasConnectedExplicitVideoFrame, resolveVideoReferenceModeState, and canvasVideoOperationPreference", () => {
        expect(hasConnectedExplicitVideoFrame({ videoStartFrameNodeId: "stale-img" }, ["img-1"])).toBe(false);
        expect(hasConnectedExplicitVideoFrame({ videoStartFrameNodeId: "img-1" }, ["img-1"])).toBe(true);

        const state = resolveVideoReferenceModeState({
            metadata: { videoStartFrameNodeId: "stale-img" },
            preferredMode: "all",
            references: makeImageRefs(["img-1", "img-2"]),
            endFrameSupported: true,
            referenceVideoSupported: true,
        });
        expect(state.mode).toBe("all");
        expect(state.startFrameNodeId).toBeUndefined();
        expect(state.endFrameNodeId).toBeUndefined();

        const channel = createModelChannel({ id: "beeftv", name: "BeefTV", baseUrl: "https://beeftv.cn/v1", models: ["wan3.0-video"] });
        channel.modelProfiles = [
            {
                model: "wan3.0-video",
                capability: "video",
                protocol: "beeftv-managed",
                capabilityConfig: { video: managedVideoCatalogItem("wan3.0-video").videoCapabilities },
            },
        ];
        const config = normalizeConfigSnapshot({
            config: { ...defaultConfig, channels: [channel], model: "beeftv::wan3.0-video", videoModel: "beeftv::wan3.0-video" },
        }).config;
        const vidNode: CanvasNodeData = {
            id: "vid-stale",
            type: CanvasNodeType.Video,
            title: "Video",
            position: { x: 0, y: 0 },
            width: 300,
            height: 200,
            metadata: { model: "beeftv::wan3.0-video", videoStartFrameNodeId: "stale-img" },
        };
        const op = canvasVideoOperationPreference(
            config,
            vidNode,
            { textCount: 1, imageCount: 2, videoCount: 0, audioCount: 0, characterCount: 0 },
            "all",
            "beeftv::wan3.0-video",
            ["img-1", "img-2"],
        );
        expect(op).toBe("reference_to_video");
    });

    test("clearing end frame keeps start frame without snapping back, and clearing both frames switches cleanly to reference_to_video when supported", () => {
        const refs = makeImageRefs(["img-1", "img-2"]);
        const channel = createModelChannel({ id: "beeftv", name: "BeefTV", baseUrl: "https://beeftv.cn/v1", models: ["wan3.0-video"] });
        channel.modelProfiles = [
            {
                model: "wan3.0-video",
                capability: "video",
                protocol: "beeftv-managed",
                capabilityConfig: { video: managedVideoCatalogItem("wan3.0-video").videoCapabilities },
            },
        ];
        const config = normalizeConfigSnapshot({
            config: { ...defaultConfig, channels: [channel], model: "beeftv::wan3.0-video", videoModel: "beeftv::wan3.0-video" },
        }).config;

        // 1) Clear end frame while start frame is assigned: start stays img-1, end stays unset (no snap-back).
        const afterClearEnd = buildVideoFrameChangePatch({
            slot: "end",
            nextNodeId: undefined,
            currentStartFrameNodeId: "img-1",
            currentEndFrameNodeId: "img-2",
            canSelectAll: true,
        });
        expect(afterClearEnd).toEqual({
            videoEditOperation: "image_to_video",
            videoStartFrameNodeId: "img-1",
            videoEndFrameNodeId: undefined,
        });

        const stateAfterClearEnd = resolveVideoReferenceModeState({
            metadata: afterClearEnd,
            references: refs,
            endFrameSupported: true,
            referenceVideoSupported: true,
        });
        expect(stateAfterClearEnd.mode).toBe("frames");
        expect(stateAfterClearEnd.startFrameNodeId).toBe("img-1");
        expect(stateAfterClearEnd.endFrameNodeId).toBeUndefined();

        const genMeta = buildVideoGenerationMetadata(
            {
                id: "vid-1",
                type: CanvasNodeType.Video,
                title: "Video",
                position: { x: 0, y: 0 },
                width: 300,
                height: 200,
                metadata: { model: "beeftv::wan3.0-video", ...afterClearEnd },
            },
            {
                referenceImages: [
                    { id: "img-1", name: "1.png", type: "image/png", dataUrl: "/r1" },
                    { id: "img-2", name: "2.png", type: "image/png", dataUrl: "/r2" },
                ],
                referenceVideos: [],
                referenceAudios: [],
            },
            config,
        );
        expect(genMeta.videoStartFrameNodeId).toBe("img-1");
        expect(genMeta.videoEndFrameNodeId).toBeUndefined();

        // 2) Clear remaining start frame on a model supporting reference_to_video -> switches cleanly to "all".
        const afterClearBoth = buildVideoFrameChangePatch({
            slot: "start",
            nextNodeId: undefined,
            currentStartFrameNodeId: "img-1",
            currentEndFrameNodeId: undefined,
            canSelectAll: true,
        });
        expect(afterClearBoth).toEqual({
            videoEditOperation: "reference_to_video",
            videoStartFrameNodeId: undefined,
            videoEndFrameNodeId: undefined,
        });
        const stateAfterClearBoth = resolveVideoReferenceModeState({
            metadata: afterClearBoth,
            references: refs,
            endFrameSupported: true,
            referenceVideoSupported: true,
        });
        expect(stateAfterClearBoth.mode).toBe("all");
        expect(stateAfterClearBoth.startFrameNodeId).toBeUndefined();
        expect(stateAfterClearBoth.endFrameNodeId).toBeUndefined();

        // 3) Clear both frames on a frames-only model (canSelectAll=false): stays explicitly cleared without snapping back or leaking "".
        const clearedFramesOnly = buildVideoFrameChangePatch({
            slot: "start",
            nextNodeId: undefined,
            currentStartFrameNodeId: "img-1",
            currentEndFrameNodeId: undefined,
            canSelectAll: false,
        });
        const stateFramesOnlyCleared = resolveVideoReferenceModeState({
            metadata: clearedFramesOnly,
            references: refs,
            endFrameSupported: true,
            referenceVideoSupported: false,
        });
        expect(stateFramesOnlyCleared.startFrameNodeId).toBeUndefined();
        expect(stateFramesOnlyCleared.endFrameNodeId).toBeUndefined();

        const framesOnlyGenMeta = buildVideoGenerationMetadata(
            {
                id: "vid-frames-only",
                type: CanvasNodeType.Video,
                title: "Video",
                position: { x: 0, y: 0 },
                width: 300,
                height: 200,
                metadata: { model: "beeftv::wan3.0-video", ...clearedFramesOnly },
            },
            {
                referenceImages: [
                    { id: "img-1", name: "1.png", type: "image/png", dataUrl: "/r1" },
                    { id: "img-2", name: "2.png", type: "image/png", dataUrl: "/r2" },
                ],
                referenceVideos: [],
                referenceAudios: [],
            },
            config,
        );
        expect(framesOnlyGenMeta.videoStartFrameNodeId).toBeUndefined();
        expect(framesOnlyGenMeta.videoEndFrameNodeId).toBeUndefined();
    });

    test("ConnectedReferenceShelf exposes clear actions for start/end frames and shows assign-end action after clearing end frame", () => {
        const refs = makeImageRefs(["img-1", "img-2"]);
        const twoFrameState = resolveVideoReferenceModeState({ references: refs, endFrameSupported: true, referenceVideoSupported: true });
        const twoFrameHtml = renderToStaticMarkup(
            <ConnectedReferenceShelf references={refs} theme={canvasThemes.dark} videoModeState={twoFrameState} onInsert={() => {}} onVideoMetadataChange={() => {}} />,
        );
        expect(twoFrameHtml).toContain('data-reference-frame-clear="first_frame"');
        expect(twoFrameHtml).toContain('data-reference-frame-clear="last_frame"');
        expect(twoFrameHtml).toContain("互换首尾帧");

        const onlyStartState = resolveVideoReferenceModeState({
            metadata: { videoEditOperation: "image_to_video", videoStartFrameNodeId: "img-1", videoEndFrameNodeId: undefined },
            references: refs,
            endFrameSupported: true,
            referenceVideoSupported: true,
        });
        const onlyStartHtml = renderToStaticMarkup(
            <ConnectedReferenceShelf references={refs} theme={canvasThemes.dark} videoModeState={onlyStartState} onInsert={() => {}} onVideoMetadataChange={() => {}} />,
        );
        expect(onlyStartHtml).toContain('data-reference-frame-clear="first_frame"');
        expect(onlyStartHtml).toContain("设为尾帧");
        expect(onlyStartHtml).not.toContain("互换首尾帧");
    });
});
