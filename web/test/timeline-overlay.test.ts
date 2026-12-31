import { describe, expect, test } from "bun:test";

import {
    computeOverlayPreviewStyle,
    DEFAULT_OVERLAY_TRACK_ID,
    isOverlayClip,
    normalizeOverlayLayout,
    OVERLAY_PRESETS,
    resolveActiveOverlayClips,
    toggleClipOverlayInProject,
} from "../src/lib/timeline/timeline-overlay";
import { resolveActiveVisualClip } from "../src/lib/timeline/timeline-view";
import type { TimelineProject } from "../src/types/timeline";

describe("timeline overlay helpers", () => {
    const baseProject: TimelineProject = {
        version: 2,
        durationMs: 6000,
        tracks: [
            { id: "video-1", kind: "video", label: "视频 1", order: 0 },
            { id: "audio-1", kind: "audio", label: "音频 1", order: 1 },
            { id: "subtitle-1", kind: "subtitle", label: "字幕 1", order: 2 },
        ],
        clips: [
            { id: "main-1", kind: "video", nodeId: "n-main", trackId: "video-1", startMs: 0, durationMs: 6000, volume: 1 },
            { id: "pip-1", kind: "video", nodeId: "n-pip", trackId: "video-1", startMs: 1000, durationMs: 4000, volume: 1 },
            { id: "card-1", kind: "image", nodeId: "n-card", trackId: "video-1", startMs: 1500, durationMs: 3000 },
        ],
    };

    test("toggleClipOverlayInProject moves clips to/from overlay-1 cleanly", () => {
        const withPiP = toggleClipOverlayInProject(baseProject, "pip-1");
        const ovTrack = withPiP.tracks.find((t) => t.kind === "overlay");
        expect(ovTrack?.id).toBe(DEFAULT_OVERLAY_TRACK_ID);
        const pip = withPiP.clips.find((c) => c.id === "pip-1")!;
        expect(pip.trackId).toBe(DEFAULT_OVERLAY_TRACK_ID);
        expect(pip.volume).toBe(0);
        expect(pip.overlay?.shape).toBe("circle");
        expect(isOverlayClip(pip, withPiP.tracks)).toBe(true);

        // Main visual resolver must ignore overlay clips so main video stays visible underneath.
        const mainAt2s = resolveActiveVisualClip(withPiP.clips, withPiP.tracks, 2000);
        expect(mainAt2s?.id).toBe("main-1");
        const overlaysAt2s = resolveActiveOverlayClips(withPiP.clips, withPiP.tracks, 2000);
        expect(overlaysAt2s.map((c) => c.id)).toEqual(["pip-1"]);

        // Toggling back restores to main video track and strips overlay layout.
        const restored = toggleClipOverlayInProject(withPiP, "pip-1");
        const restoredClip = restored.clips.find((c) => c.id === "pip-1")!;
        expect(restoredClip.trackId).toBe("video-1");
        expect(restoredClip.overlay).toBeUndefined();
        expect(isOverlayClip(restoredClip, restored.tracks)).toBe(false);
    });

    test("computeOverlayPreviewStyle keeps circles mathematically round on 16:9 canvas", () => {
        const circlePreset = OVERLAY_PRESETS.find((p) => p.id === "pip-circle-bl")!;
        const style = computeOverlayPreviewStyle(circlePreset.layout, 1920, 1080, 1);
        expect(style.borderRadius).toBe("50%");
        const wPct = Number.parseFloat(String(style.width));
        const hPct = Number.parseFloat(String(style.height));
        // Actual pixel width and pixel height must match for a true circle.
        const wPx = (wPct / 100) * 1920;
        const hPx = (hPct / 100) * 1080;
        expect(Math.abs(wPx - hPx)).toBeLessThan(1.5);
    });

    test("normalizeOverlayLayout clamps out-of-bounds geometry", () => {
        const normalized = normalizeOverlayLayout({ x: 0.95, y: 0.95, width: 0.3, height: 0.3, shape: "rounded", opacity: 2 }, "image");
        expect(normalized.x + normalized.width).toBeLessThanOrEqual(1.0001);
        expect(normalized.y + normalized.height).toBeLessThanOrEqual(1.0001);
        expect(normalized.opacity).toBe(1);
        expect(normalized.shape).toBe("rounded");
    });
});
