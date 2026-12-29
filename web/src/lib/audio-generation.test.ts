import assert from "node:assert/strict";
import test, { describe } from "node:test";

import { audioDurationPresetOptions } from "./audio-generation";

describe("audioDurationPresetOptions", () => {
    test("returns 120s and 180s presets for Mureka 120-300 range", () => {
        assert.deepEqual(audioDurationPresetOptions(120, 300), ["", "120", "180"]);
    });

    test("returns 60s and 120s presets for wider 15-300 range", () => {
        assert.deepEqual(audioDurationPresetOptions(15, 300), ["", "60", "120"]);
    });

    test("returns single matching preset or bounds when few candidates fit", () => {
        assert.deepEqual(audioDurationPresetOptions(15, 45), ["", "30"]);
        assert.deepEqual(audioDurationPresetOptions(5, 25), ["", "5", "25"]);
        assert.deepEqual(audioDurationPresetOptions(90, 90), ["", "90"]);
    });
});
