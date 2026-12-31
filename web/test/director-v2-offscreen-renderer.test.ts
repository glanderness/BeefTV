import { describe, expect, it } from "bun:test";
import {
    resolveDirectorClayRecordFps,
    selectDirectorClayMimeType,
} from "../src/components/canvas/director-v2/director-v2-offscreen-renderer";

describe("director-v2-offscreen-renderer", () => {
    it("prefers H.264 MP4 over WebM so upstream video models accept clay reference clips", () => {
        expect(selectDirectorClayMimeType(() => true)).toBe("video/mp4;codecs=avc1.42E01E");
        expect(
            selectDirectorClayMimeType((mime) => mime === "video/mp4" || mime === "video/webm;codecs=vp8"),
        ).toBe("video/mp4");
        expect(
            selectDirectorClayMimeType((mime) => mime.startsWith("video/webm")),
        ).toBe("video/webm;codecs=vp8");
        expect(selectDirectorClayMimeType(undefined)).toBe("video/webm");
    });

    it("floors MediaRecorder capture fps at 30fps to prevent <24fps rejection from frame jitter", () => {
        expect(resolveDirectorClayRecordFps(undefined)).toBe(30);
        expect(resolveDirectorClayRecordFps(24)).toBe(30);
        expect(resolveDirectorClayRecordFps(30)).toBe(30);
        expect(resolveDirectorClayRecordFps(48)).toBe(48);
        expect(resolveDirectorClayRecordFps(120)).toBe(30);
    });
});
