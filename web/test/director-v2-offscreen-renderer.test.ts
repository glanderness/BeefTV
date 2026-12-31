import { describe, expect, it } from "bun:test";
import {
    listSupportedDirectorClayMimeTypes,
    normalizeDirectorClayContainerMime,
    resolveDirectorClayRecordFps,
    selectDirectorClayMimeType,
} from "../src/components/canvas/director-v2/director-v2-offscreen-renderer";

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
});
