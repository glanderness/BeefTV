import { describe, expect, test } from "bun:test";

import { formatQuotesForAssistantPrompt, type AssistantComposerQuote } from "../src/lib/canvas/canvas-agent-quote";

describe("timeline & video region quote formatting", () => {
    test("includes structured region JSON for timeline and video-frame quotes", () => {
        const quote: AssistantComposerQuote = {
            id: "q-tl-1",
            kind: "timeline",
            sourceLabel: "多轨时间线 · 口播精剪 · 预览框选",
            nodeId: "node-video-1",
            timestampSec: 6.2,
            region: { x: 0.12, y: 0.2, width: 0.36, height: 0.45 },
            excerpt: "主画面：韩国地图 (clip-1)；叠画层：数字卡 (ov-1)",
        };
        const formatted = formatQuotesForAssistantPrompt([quote], "这里的地图把韩国挡住了，往右挪一点");
        expect(formatted).toContain("时间 00:06.2");
        expect(formatted).toContain("区域 X 12%–48%, Y 20%–65%");
        expect(formatted).toContain('region={"x":0.12,"y":0.2,"width":0.36,"height":0.45}');
        expect(formatted).toContain("主画面：韩国地图 (clip-1)；叠画层：数字卡 (ov-1)");
        expect(formatted).toContain("这里的地图把韩国挡住了，往右挪一点");
    });

    test("keeps maskRegion for image-region quotes", () => {
        const quote: AssistantComposerQuote = {
            id: "q-img-1",
            kind: "image-region",
            sourceLabel: "人物定妆 · 局部框选",
            nodeId: "node-img-1",
            region: { x: 0.2, y: 0.1, width: 0.4, height: 0.5 },
        };
        const formatted = formatQuotesForAssistantPrompt([quote], "把帽子换成黑色");
        expect(formatted).toContain('maskRegion={"x":0.2,"y":0.1,"width":0.4,"height":0.5}');
    });
});
