import assert from "node:assert/strict";
import test from "node:test";

import {
    DIRECTOR_STYLE_STARTERS,
    buildAnnotationReworkPrompt,
    buildVideoTimestampReworkPrompt,
    formatVideoTimestampLabel,
} from "./canvas-assistant-director-actions";

test("exposes 5 curated director style starters", () => {
    assert.equal(DIRECTOR_STYLE_STARTERS.length, 5);
    for (const item of DIRECTOR_STYLE_STARTERS) {
        assert.ok(item.label.length > 2);
        assert.ok(item.draft.includes("导演风格模板库"));
    }
});

test("builds readable annotation rework prompt referencing both source and annotated nodes without duplicating chip titles", () => {
    const prompt = buildAnnotationReworkPrompt({ id: "img-src" }, "img-ann");
    assert.ok(prompt.includes("@[node:img-src]"));
    assert.ok(prompt.includes("@[node:img-ann]"));
    assert.ok(!prompt.includes("（「"));
    const withInstruction = buildAnnotationReworkPrompt({ id: "img-src" }, "img-ann", "把杯子换成冰美式");
    assert.equal(withInstruction, `${prompt}把杯子换成冰美式`);
});

test("formats video timestamp and builds targeted rework prompt without duplicating chip titles", () => {
    assert.equal(formatVideoTimestampLabel(0), "00:00");
    assert.equal(formatVideoTimestampLabel(4.26), "00:04.3");
    assert.equal(formatVideoTimestampLabel(65), "01:05");
    const prompt = buildVideoTimestampReworkPrompt({ id: "vid-3" }, 3.4);
    assert.ok(prompt.includes("@[node:vid-3]"));
    assert.ok(prompt.includes("00:03.4"));
    assert.ok(prompt.includes("3400ms"));
    assert.ok(!prompt.includes("（「"));
    const withInstruction = buildVideoTimestampReworkPrompt({ id: "vid-3" }, 3.4, "转身速度放慢半拍");
    assert.equal(withInstruction, `${prompt}转身速度放慢半拍`);
});
