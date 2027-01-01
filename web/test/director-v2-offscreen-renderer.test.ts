import { describe, expect, it } from "bun:test";
import {
    DIRECTOR_MAX_ENCODE_FRAMES,
    listSupportedDirectorClayMimeTypes,
    normalizeDirectorClayContainerMime,
    resolveDirectorClayRecordFps,
    resolveDirectorFrameCapturePlan,
    resolveDirectorOffscreenStageOptions,
    selectDirectorClayMimeType,
} from "../src/components/canvas/director-v2/director-v2-offscreen-renderer";
import type { DirectorStageSpec } from "../src/lib/director-v2/types";

describe("director-v2-offscreen-renderer", () => {
    it("prefers H.264 Level 3.1 MP4 over WebM and lists fallback candidates in order", () => {
        expect(selectDirectorClayMimeType(() => true)).toBe("video/mp4;codecs=avc1.42E01F");
        expect(listSupportedDirectorClayMimeTypes(() => true)).toEqual([
            "video/mp4;codecs=avc1.42E01F",
            "video/mp4;codecs=avc1.42E01E",
            "video/mp4;codecs=avc1",
            "video/mp4",
            "video/webm;codecs=vp8",
            "video/webm",
        ]);
        expect(
            selectDirectorClayMimeType((mime) => mime === "video/mp4" || mime === "video/webm;codecs=vp8"),
        ).toBe("video/mp4");
        expect(
            selectDirectorClayMimeType((mime) => mime.startsWith("video/webm")),
        ).toBe("video/webm;codecs=vp8");
        expect(selectDirectorClayMimeType(() => false)).toBeUndefined();
        expect(selectDirectorClayMimeType(undefined)).toBe("video/webm");
    });

    it("strips codec parameters from emitted container MIME types", () => {
        expect(normalizeDirectorClayContainerMime("video/mp4;codecs=avc1.42E01F")).toBe("video/mp4");
        expect(normalizeDirectorClayContainerMime("VIDEO/WEBM; codecs=vp8")).toBe("video/webm");
        expect(normalizeDirectorClayContainerMime("")).toBe("video/webm");
        expect(normalizeDirectorClayContainerMime(undefined)).toBe("video/webm");
    });

    it("floors MediaRecorder capture fps at 30fps and clamps invalid values", () => {
        expect(resolveDirectorClayRecordFps(undefined)).toBe(30);
        expect(resolveDirectorClayRecordFps(0)).toBe(30);
        expect(resolveDirectorClayRecordFps(-5)).toBe(30);
        expect(resolveDirectorClayRecordFps(Number.NaN)).toBe(30);
        expect(resolveDirectorClayRecordFps(24)).toBe(30);
        expect(resolveDirectorClayRecordFps(30)).toBe(30);
        expect(resolveDirectorClayRecordFps(48)).toBe(48);
        expect(resolveDirectorClayRecordFps(60)).toBe(60);
        expect(resolveDirectorClayRecordFps(120)).toBe(30);
    });

    it("keeps reconstructed 3D depth mesh for inspect while exporting clean matte clay for video models", () => {
        const baseSpec = (kind: "template" | "metric_3d" | "depth_mesh"): DirectorStageSpec => ({
            version: 2,
            title: "Test Stage",
            stage: { kind },
            cast: [],
            props: [],
            shots: [{ id: "s1", name: "S1", durationSec: 5, shotSize: "wide", angle: "eye_level", cameraMove: "dolly_in" }],
        });

        // Default ("inspect") keeps reconstructed photo/depth mesh for human & agent spatial preview.
        expect(resolveDirectorOffscreenStageOptions(baseSpec("template"), "/api/resources/src/file", "/api/resources/dep/file")).toEqual({
            viewMode: "clay_only",
            includeDepthMesh: false,
            backgroundHex: 0xd6dde6,
        });
        expect(resolveDirectorOffscreenStageOptions(baseSpec("metric_3d"), "/api/resources/src/file", "/api/resources/dep/file")).toEqual({
            viewMode: "scene_plus_clay",
            includeDepthMesh: true,
            backgroundHex: 0x111827,
        });
        expect(resolveDirectorOffscreenStageOptions(baseSpec("depth_mesh"), undefined, "/api/resources/dep/file", "inspect")).toEqual({
            viewMode: "clay_only",
            includeDepthMesh: true,
            backgroundHex: 0xd6dde6,
        });
        expect(resolveDirectorOffscreenStageOptions(baseSpec("metric_3d"), "/api/resources/src/file", undefined, "inspect")).toEqual({
            viewMode: "clay_only",
            includeDepthMesh: false,
            backgroundHex: 0xd6dde6,
        });

        // Export ("export") always emits pure matte clay so single-view depth-mesh voids/shards never leak into AI video models.
        expect(resolveDirectorOffscreenStageOptions(baseSpec("metric_3d"), "/api/resources/src/file", "/api/resources/dep/file", "export")).toEqual({
            viewMode: "clay_only",
            includeDepthMesh: false,
            backgroundHex: 0xd6dde6,
        });
        expect(resolveDirectorOffscreenStageOptions(baseSpec("depth_mesh"), "/api/resources/src/file", "/api/resources/dep/file", "export")).toEqual({
            viewMode: "clay_only",
            includeDepthMesh: false,
            backgroundHex: 0xd6dde6,
        });
    });

    it("plans deterministic frame capture within backend limits with exact duration ratio", () => {
        const shortPlan = resolveDirectorFrameCapturePlan(8);
        expect(shortPlan.captureFps).toBe(12);
        expect(shortPlan.totalFrames).toBe(96);
        expect(shortPlan.totalFrames / shortPlan.effectiveFps).toBeCloseTo(8, 5);

        const longPlan = resolveDirectorFrameCapturePlan(45);
        expect(longPlan.captureFps).toBe(10);
        expect(longPlan.totalFrames).toBe(450);
        expect(longPlan.totalFrames).toBeLessThanOrEqual(DIRECTOR_MAX_ENCODE_FRAMES);
        expect(longPlan.totalFrames / longPlan.effectiveFps).toBeCloseTo(45, 5);

        const clamped = resolveDirectorFrameCapturePlan(999);
        expect(clamped.durationSec).toBe(45);
        expect(clamped.totalFrames).toBeLessThanOrEqual(DIRECTOR_MAX_ENCODE_FRAMES);

        // Heavy GLB prop on slow GPU adapts frame count within render budget while keeping exact duration ratio.
        const slowGpu = resolveDirectorFrameCapturePlan(30, 600);
        expect(slowGpu.totalFrames).toBe(45);
        expect(slowGpu.totalFrames / slowGpu.effectiveFps).toBeCloseTo(30, 5);

        // Fast GPU keeps full target frame count.
        const fastGpu = resolveDirectorFrameCapturePlan(30, 15);
        expect(fastGpu.totalFrames).toBe(300);
    });
});
