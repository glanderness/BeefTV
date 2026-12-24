import { beforeEach, describe, expect, test } from "bun:test";
import { recordCanvasVideoDiagnostic } from "@/services/diagnostics/canvas-media-diagnostics";
import { getClientDiagnosticEvents, setDiagnosticUserScope } from "@/services/diagnostics/client-diagnostics";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

let scopeSeq = 0;

beforeEach(() => {
    setDiagnosticUserScope(`video-diag-test-${++scopeSeq}`);
});

function makeVideoNode(): CanvasNodeData {
    return {
        id: "video-diag-1",
        type: CanvasNodeType.Video,
        title: "镜头一",
        position: { x: 0, y: 0 },
        width: 480,
        height: 270,
        metadata: {
            content: "/api/resources/res-1/file",
            storageKey: "resource:res-1",
            taskId: "task-1",
        },
    };
}

describe("canvas video diagnostics playback quality", () => {
    test("emits playback_degraded warning with clamped droppedFrames and totalFrames", () => {
        const video = {
            readyState: 4,
            networkState: 1,
            videoWidth: 1280,
            videoHeight: 720,
            error: null,
            getVideoPlaybackQuality: () => ({
                droppedVideoFrames: 18,
                totalVideoFrames: 60,
            }),
        } as unknown as HTMLVideoElement;

        recordCanvasVideoDiagnostic(makeVideoNode(), "playback_degraded", video);

        const [event] = getClientDiagnosticEvents();
        expect(event.code).toBe("canvas_video_playback_degraded");
        expect(event.level).toBe("warning");
        expect(event.media).toMatchObject({
            phase: "playback_degraded",
            width: 1280,
            height: 720,
            droppedFrames: 18,
            totalFrames: 60,
        });
    });

    test("clamps oversized frame counters safely", () => {
        const video = {
            readyState: 4,
            networkState: 1,
            videoWidth: 720,
            videoHeight: 1280,
            error: null,
            getVideoPlaybackQuality: () => ({
                droppedVideoFrames: 99_999_999,
                totalVideoFrames: 99_999_999,
            }),
        } as unknown as HTMLVideoElement;

        recordCanvasVideoDiagnostic(makeVideoNode(), "playback_degraded", video);

        const [event] = getClientDiagnosticEvents();
        expect(event.media?.droppedFrames).toBe(10_000_000);
        expect(event.media?.totalFrames).toBe(10_000_000);
    });
});
