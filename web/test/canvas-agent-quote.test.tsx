import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { normalizeStageDockedModalWidth } from "@/components/canvas/canvas-stage-portal";
import { MediaRegionToggleButton } from "@/components/canvas/image-viewer/canvas-media-region-selector";
import { CanvasAssistantQuoteChips } from "@/pages/canvas/canvas-assistant-quote-chips";
import {
    clampNormalizedRegion,
    computeContainedMediaRect,
    cropMediaRegionToPngFile,
    extractSelectedQuoteFromDocument,
    formatNormalizedRegionLabel,
    formatQuotesForAssistantPrompt,
    formatQuoteTimestamp,
    mergeAssistantComposerQuotes,
    resolveCanvasActiveQuoteFallback,
    type AssistantComposerQuote,
} from "@/lib/canvas/canvas-agent-quote";

describe("canvas stage modal docking helpers", () => {
    test("rewrites viewport-relative modal widths to left-stage percentages", () => {
        expect(normalizeStageDockedModalWidth("100vw")).toBe("calc(100% - 16px)");
        expect(normalizeStageDockedModalWidth("min(1120px, calc(100vw - 32px))")).toBe("min(1120px, calc(100% - 32px))");
        expect(normalizeStageDockedModalWidth("min(1480px, calc(100vw - 40px))")).toBe("min(1480px, calc(100% - 40px))");
        expect(normalizeStageDockedModalWidth(760)).toBe(760);
        expect(normalizeStageDockedModalWidth(undefined)).toBeUndefined();
    });
});

describe("canvas agent quote formatting, chips & media region math", () => {
    test("formats text, entity, video timestamp, and media region quotes into clean markdown context", () => {
        const quotes: AssistantComposerQuote[] = [
            {
                id: "q1",
                kind: "entity",
                sourceLabel: "角色卡「林夏」· 外观设定",
                excerpt: "酒红色短皮夹克\n利落短发",
                entityId: "ent-1",
            },
            {
                id: "q2",
                kind: "image-region",
                sourceLabel: "精修首帧 · 局部框选",
                nodeId: "node-img-1",
                region: { x: 0.2, y: 0.15, width: 0.4, height: 0.35 },
            },
            {
                id: "q3",
                kind: "video-frame",
                sourceLabel: "电影成片 · 局部框选",
                nodeId: "node-vid-1",
                timestampSec: 12.4,
                region: { x: 0.1, y: 0.1, width: 0.25, height: 0.25 },
            },
        ];

        const formatted = formatQuotesForAssistantPrompt(quotes, "把框里的招牌改成中文霓虹灯");
        expect(formatted).toContain("> [引用 · 角色卡「林夏」· 外观设定 · 主体卡ID:ent-1]");
        expect(formatted).toContain("> 酒红色短皮夹克\n> 利落短发");
        expect(formatted).toContain("> [引用 · 精修首帧 · 局部框选 · @[node:node-img-1] · 区域 X 20%–60%, Y 15%–50%]");
        expect(formatted).toContain("> [引用 · 电影成片 · 局部框选 · @[node:node-vid-1] · 时间 00:12.4 · 区域 X 10%–35%, Y 10%–35%]");
        expect(formatted.endsWith("把框里的招牌改成中文霓虹灯")).toBe(true);

        const chipsHtml = renderToStaticMarkup(<CanvasAssistantQuoteChips quotes={quotes} onRemove={() => {}} />);
        expect(chipsHtml).toContain("角色卡「林夏」· 外观设定");
        expect(chipsHtml).toContain("区域 X 20%–60%, Y 15%–50%");
        expect(chipsHtml).toContain("移除引用：精修首帧 · 局部框选");
    });

    test("renders MediaRegionToggleButton with accessible pressed state", () => {
        const idleHtml = renderToStaticMarkup(
            <MediaRegionToggleButton
                active={false}
                borderColor="#333"
                activeBg="#111"
                hoverBg="#222"
                textColor="#fff"
                testId="canvas-image-region-quote"
                onClick={() => {}}
            />,
        );
        expect(idleHtml).toContain('aria-pressed="false"');
        expect(idleHtml).toContain("框选问助手");

        const activeHtml = renderToStaticMarkup(
            <MediaRegionToggleButton
                active
                borderColor="#333"
                activeBg="#111"
                hoverBg="#222"
                textColor="#fff"
                testId="canvas-image-region-quote"
                onClick={() => {}}
            />,
        );
        expect(activeHtml).toContain('aria-pressed="true"');
        expect(activeHtml).toContain("取消框选");
    });

    test("deduplicates identical quotes and caps queue length", () => {
        const q1: AssistantComposerQuote = { id: "1", kind: "text", sourceLabel: "剧本", excerpt: "雨夜巷口" };
        const q1Dup: AssistantComposerQuote = { id: "2", kind: "text", sourceLabel: "剧本", excerpt: "雨夜巷口" };
        const q2: AssistantComposerQuote = { id: "3", kind: "text", sourceLabel: "剧本", excerpt: "机车引擎声" };

        const merged = mergeAssistantComposerQuotes([q1], [q1Dup, q2], 2);
        expect(merged.map((q) => q.excerpt)).toEqual(["雨夜巷口", "机车引擎声"]);

        const capped = mergeAssistantComposerQuotes(merged, [{ id: "4", kind: "text", sourceLabel: "剧本", excerpt: "第三段" }], 2);
        expect(capped.map((q) => q.excerpt)).toEqual(["机车引擎声", "第三段"]);
    });

    test("clamps region bounds including far right/bottom edges and formats region/timestamp labels accurately", async () => {
        expect(clampNormalizedRegion({ x: -0.2, y: 0.8, width: 0.5, height: 0.5 })).toEqual({
            x: 0,
            y: 0.8,
            width: 0.5,
            height: 0.2,
        });
        const farEdge = clampNormalizedRegion({ x: 0.998, y: 0.999, width: 0.2, height: 0.2 });
        expect(farEdge.x + farEdge.width).toBeLessThanOrEqual(1);
        expect(farEdge.y + farEdge.height).toBeLessThanOrEqual(1);
        expect(formatNormalizedRegionLabel({ x: 0.25, y: 0.1, width: 0.5, height: 0.4 })).toBe("区域 X 25%–75%, Y 10%–50%");
        expect(formatQuoteTimestamp(65.35)).toBe("01:05.3");

        // Video with metadata loaded but readyState < 2 (HAVE_CURRENT_DATA) must not export a blank PNG.
        const unloadedVideo = {
            tagName: "VIDEO",
            readyState: 1,
            videoWidth: 1280,
            videoHeight: 720,
        } as unknown as HTMLVideoElement;
        expect(await cropMediaRegionToPngFile(unloadedVideo, { x: 0.1, y: 0.1, width: 0.5, height: 0.5 })).toBeNull();
    });

    test("computes exact contained media rect removing object-contain letterbox bars", () => {
        const wideInSquare = computeContainedMediaRect({ left: 100, top: 50, width: 800, height: 800 }, 1600, 900);
        expect(wideInSquare.left).toBe(100);
        expect(wideInSquare.top).toBe(225);
        expect(wideInSquare.width).toBe(800);
        expect(wideInSquare.height).toBe(450);

        const tallInWide = computeContainedMediaRect({ left: 0, top: 0, width: 1000, height: 800 }, 900, 1600);
        expect(tallInWide.left).toBe(275);
        expect(tallInWide.top).toBe(0);
        expect(tallInWide.width).toBe(450);
        expect(tallInWide.height).toBe(800);
    });
});

describe("canvas active quote fallback & DOM text selection extraction", () => {
    test("resolves fallback context in strict workbench priority order", () => {
        const directorCtx = resolveCanvasActiveQuoteFallback({
            directorNode: { id: "d1", title: "雨夜片场", activeShotName: "镜 1 · 推镜" },
            characterNode: { id: "c1", title: "林夏", characterAssetId: "ent-1" },
            selectedNodeIds: ["n1"],
        });
        expect(directorCtx).toEqual({
            sourceLabel: "3D 导演台「雨夜片场」",
            kind: "director",
            nodeId: "d1",
            summary: "当前镜头：镜 1 · 推镜",
        });

        const entityCtx = resolveCanvasActiveQuoteFallback({
            characterNode: { id: "c1", title: "林夏", characterAssetId: "ent-1" },
            selectedNodeIds: ["n1"],
        });
        expect(entityCtx).toEqual({
            sourceLabel: "主体卡「林夏」",
            kind: "entity",
            nodeId: "c1",
            entityId: "ent-1",
        });

        const drawingCtx = resolveCanvasActiveQuoteFallback({
            drawingNode: { id: "draw-1", title: "分镜草图" },
            selectedNodeIds: ["n1"],
        });
        expect(drawingCtx).toEqual({
            sourceLabel: "绘图画板「分镜草图」",
            kind: "node",
            nodeId: "draw-1",
        });

        const selectionCtx = resolveCanvasActiveQuoteFallback({
            selectedNodeIds: ["n1", "n2"],
        });
        expect(selectionCtx).toEqual({
            sourceLabel: "已选 2 个节点",
            kind: "node",
            selectedNodeIds: ["n1", "n2"],
        });
    });

    test("extracts DOM selection with data-agent-quote-source and ignores selections inside Agent composer", () => {
        const makeEl = (insideComposer: boolean, dataset?: Record<string, string>) => ({
            nodeType: 1,
            dataset: dataset || {},
            closest(selector: string) {
                if (selector.includes("data-assistant-composer-root")) return insideComposer ? this : null;
                if (selector.includes("data-agent-quote-source") && dataset?.agentQuoteSource) return this;
                return null;
            },
        });

        const entityEl = makeEl(false, {
            agentQuoteSource: "角色卡「林夏」",
            agentQuoteKind: "entity",
            agentQuoteEntityId: "ent-9",
        });
        const mockDoc = {
            activeElement: null,
            defaultView: {
                getSelection: () => ({
                    isCollapsed: false,
                    rangeCount: 1,
                    toString: () => "  酒红色短皮夹克  ",
                    getRangeAt: () => ({
                        commonAncestorContainer: entityEl,
                        getBoundingClientRect: () => ({ left: 120, top: 200, width: 90, height: 22 }),
                    }),
                }),
            },
        } as unknown as Document;

        const extracted = extractSelectedQuoteFromDocument(mockDoc, undefined, 2);
        expect(extracted).not.toBeNull();
        expect(extracted?.quote.sourceLabel).toBe("角色卡「林夏」");
        expect(extracted?.quote.kind).toBe("entity");
        expect(extracted?.quote.entityId).toBe("ent-9");
        expect(extracted?.quote.excerpt).toBe("酒红色短皮夹克");
        expect(extracted?.rect).toEqual({ left: 120, top: 200, width: 90, height: 22 });

        const composerEl = makeEl(true);
        const composerDoc = {
            activeElement: null,
            defaultView: {
                getSelection: () => ({
                    isCollapsed: false,
                    rangeCount: 1,
                    toString: () => "不要引用助手输入框",
                    getRangeAt: () => ({
                        commonAncestorContainer: composerEl,
                        getBoundingClientRect: () => ({ left: 10, top: 10, width: 50, height: 18 }),
                    }),
                }),
            },
        } as unknown as Document;
        expect(extractSelectedQuoteFromDocument(composerDoc, undefined, 1)).toBeNull();
    });

    test("skips generic editor aria-labels on textarea selections while preserving semantic field names", () => {
        const makeTextarea = (ariaLabel: string, source: string) => ({
            nodeType: 1,
            tagName: "TEXTAREA",
            value: "雨夜旧巷霓虹倒影",
            selectionStart: 0,
            selectionEnd: 8,
            dataset: { agentQuoteSource: source },
            getAttribute(name: string) {
                return name === "aria-label" ? ariaLabel : null;
            },
            closest(selector: string) {
                if (selector.includes("data-assistant-composer-root")) return null;
                if (selector.includes("data-agent-quote-source")) return this;
                return null;
            },
            getBoundingClientRect: () => ({ left: 40, top: 80, width: 320, height: 120 }),
        });

        const genericDoc = {
            activeElement: makeTextarea("文本节点编辑区", "文本「第1场剧本」"),
            defaultView: { getSelection: () => null },
        } as unknown as Document;
        expect(extractSelectedQuoteFromDocument(genericDoc, undefined, 2)?.quote.sourceLabel).toBe("文本「第1场剧本」");

        const semanticDoc = {
            activeElement: makeTextarea("外貌特征", "角色卡「林夏」"),
            defaultView: { getSelection: () => null },
        } as unknown as Document;
        expect(extractSelectedQuoteFromDocument(semanticDoc, undefined, 2)?.quote.sourceLabel).toBe("角色卡「林夏」 · 外貌特征");
    });
});
