import { describe, expect, it } from "bun:test";

import { base64ToFloat32Pcm, downsampleToPcm16, pcm16ToBase64 } from "../src/services/voice-director/session";

describe("voice-director PCM helpers", () => {
    it("downsamples 48kHz audio to 16kHz PCM16 and clamps out-of-range samples", () => {
        const input = new Float32Array([1.5, 1.5, 1.5, -1.5, -1.5, -1.5, 0, 0, 0]);
        const pcm = downsampleToPcm16(input, 48_000, 16_000);
        expect(pcm.length).toBe(3);
        expect(pcm[0]).toBe(32767);
        expect(pcm[1]).toBe(-32768);
        expect(pcm[2]).toBe(0);
    });

    it("round-trips PCM16 base64 encoding cleanly", () => {
        const pcm = new Int16Array([0, 16384, -16384, 32767, -32768]);
        const encoded = pcm16ToBase64(pcm);
        const decoded = base64ToFloat32Pcm(encoded);
        expect(decoded.length).toBe(5);
        expect(decoded[0]).toBeCloseTo(0, 4);
        expect(decoded[1]).toBeCloseTo(0.5, 4);
        expect(decoded[2]).toBeCloseTo(-0.5, 4);
        expect(decoded[3]).toBeCloseTo(1, 3);
        expect(decoded[4]).toBeCloseTo(-1, 4);
    });
});
