import assert from "node:assert/strict";
import test, { describe } from "node:test";

import { audioDurationPresetOptions } from "./audio-generation";

describe("audioDurationPresetOptions", () => {
    test("returns ascending 120s and 180s presets for Mureka 120-300 range", () => {
        assert.deepEqual(audioDurationPresetOptions(120, 300), ["", "120", "180"]);
    });

    test("returns ascending presets for wider and narrow ranges", () => {
        assert.deepEqual(audioDurationPresetOptions(15, 300), ["", "60", "120"]);
        assert.deepEqual(audioDurationPresetOptions(15, 90), ["", "30", "60"]);
    });

    test("normalizes float, inverted, and fallback bounds cleanly", () => {
        assert.deepEqual(audioDurationPresetOptions(15, 45), ["", "30"]);
        assert.deepEqual(audioDurationPresetOptions(15.2, 45.9), ["", "30"]);
        assert.deepEqual(audioDurationPresetOptions(5, 25), ["", "5", "25"]);
        assert.deepEqual(audioDurationPresetOptions(90, 90), ["", "90"]);
        assert.deepEqual(audioDurationPresetOptions(100, 50), [""]);
    });
});
