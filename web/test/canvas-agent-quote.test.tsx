import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { normalizeStageDockedModalWidth } from "@/components/canvas/canvas-stage-portal";
import { MediaRegionToggleButton } from "@/components/canvas/image-viewer/canvas-media-region-selector";
import { CanvasAssistantQuoteChips } from "@/pages/canvas/canvas-assistant-quote-chips";
import {
    clampNormalizedRegion,
    computeContainedMediaRect,
    computeInlineCommentPopoverPosition,
    computeQuickQuotePillPosition,
    computeRectIntersectionArea,
    cropMediaRegionToPngFile,
    extractSelectedQuoteFromDocument,
    formatNormalizedRegionLabel,
    formatQuotesForAssistantPrompt,
    formatQuoteTimestamp,
    isQuoteExcludedTarget,
    mergeAssistantComposerQuotes,
    resolveCanvasActiveQuoteFallback,
    type AssistantComposerQuote,
} from "@/lib/canvas/canvas-agent-quote";
import {
    findShortcutConflict,
    formatShortcutKeys,
    formatShortcutLabel,
    matchesShortcutEvent,
    shortcutFromKeyboardEvent,
    useShortcutsStore,
} from "@/stores/use-shortcuts-store";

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
        expect(formatted).toContain('> [引用 · 精修首帧 · 局部框选 · @[node:node-img-1] · 区域 X 20%–60%, Y 15%–50% · maskRegion={"x":0.2,"y":0.15,"width":0.4,"height":0.35}]');
        expect(formatted).toContain('> [引用 · 电影成片 · 局部框选 · @[node:node-vid-1] · 时间 00:12.4 · 区域 X 10%–35%, Y 10%–35% · region={"x":0.1,"y":0.1,"width":0.25,"height":0.25}]');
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
                testId="canvas-image-region-quote"
                onClick={() => {}}
            />,
        );
        expect(idleHtml).toContain('aria-pressed="false"');
        expect(idleHtml).toContain("框选问助手");

        const activeHtml = renderToStaticMarkup(
            <MediaRegionToggleButton
                active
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

    test("formats paired inline comments per quote, updates duplicate comments, clamps popover, and renders comment chips", () => {
        const commentedQuotes: AssistantComposerQuote[] = [
            {
                id: "c1",
                kind: "text",
                sourceLabel: "助手历史回复",
                excerpt: "第 2 镜改用俯拍推镜",
                comment: "改成低机位仰拍跟镜",
            },
            {
                id: "c2",
                kind: "text",
                sourceLabel: "助手历史回复",
                excerpt: "配色偏冷蓝霓虹",
                comment: "保留暖金色自然光",
            },
        ];

        const formatted = formatQuotesForAssistantPrompt(commentedQuotes, "");
        expect(formatted).toBe(
            "> [引用 · 助手历史回复]\n> 第 2 镜改用俯拍推镜\n改成低机位仰拍跟镜\n\n> [引用 · 助手历史回复]\n> 配色偏冷蓝霓虹\n保留暖金色自然光",
        );

        const updated = mergeAssistantComposerQuotes(
            [{ id: "c1", kind: "text", sourceLabel: "助手历史回复", excerpt: "第 2 镜改用俯拍推镜" }],
            [{ id: "c1-new", kind: "text", sourceLabel: "助手历史回复", excerpt: "第 2 镜改用俯拍推镜", comment: "改近景" }],
        );
        expect(updated).toHaveLength(1);
        expect(updated[0]?.comment).toBe("改近景");

        const chipsHtml = renderToStaticMarkup(<CanvasAssistantQuoteChips quotes={commentedQuotes} onRemove={() => {}} />);
        expect(chipsHtml).toContain('data-quote-comment="true"');
        expect(chipsHtml).toContain("改成低机位仰拍跟镜");
        expect(chipsHtml).toContain("移除评论：助手历史回复");

        // Visual quote with comment preserves data-quote-visual="true" thumbnail layout
        const visualWithCommentHtml = renderToStaticMarkup(
            <CanvasAssistantQuoteChips
                quotes={[
                    {
                        id: "vc1",
                        kind: "image-region",
                        sourceLabel: "定妆首帧",
                        attachmentResourceId: "res-1",
                        comment: "把瓶盖改成金色",
                    },
                ]}
                onRemove={() => {}}
            />,
        );
        expect(visualWithCommentHtml).toContain('data-quote-visual="true"');
        expect(visualWithCommentHtml).toContain("把瓶盖改成金色");

        // Clamps inline popover inside right-side narrow sidebar near bottom edge & centers null-rect fallback
        const clamped = computeInlineCommentPopoverPosition({
            rect: { left: 1320, top: 760, width: 140, height: 22 },
            viewportWidth: 1440,
            viewportHeight: 820,
            minTop: 56,
        });
        expect(clamped.left + clamped.width).toBeLessThanOrEqual(1428);
        expect(clamped.placement).toBe("above");
        expect(clamped.top).toBeGreaterThanOrEqual(56);

        const centered = computeInlineCommentPopoverPosition({
            rect: null,
            viewportWidth: 1440,
            viewportHeight: 900,
        });
        expect(centered.left).toBe(Math.round((1440 - centered.width) / 2));

        // Selections inside the inline comment popover itself must be excluded from Cmd+L quoting
        const inlineCommentEl = {
            closest(selector: string) {
                return selector.includes("data-agent-inline-comment") ? this : null;
            },
        } as unknown as Element;
        expect(isQuoteExcludedTarget(inlineCommentEl, true)).toBe(true);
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

    test("excludes canvas chrome, rename headers, search/numeric inputs, and interactive buttons from quote extraction", () => {
        const makeNode = (opts: {
            tagName?: string;
            type?: string;
            inputMode?: string;
            matchedSelectors?: string[];
            value?: string;
        }) => ({
            nodeType: 1,
            tagName: opts.tagName ?? "INPUT",
            type: opts.type ?? "text",
            value: opts.value ?? "未命名画布",
            selectionStart: 0,
            selectionEnd: (opts.value ?? "未命名画布").length,
            dataset: {},
            getAttribute(name: string) {
                return name === "inputmode" ? (opts.inputMode ?? null) : null;
            },
            closest(selector: string) {
                const matched = opts.matchedSelectors ?? [];
                return matched.some((s) => selector.includes(s)) ? this : null;
            },
            getBoundingClientRect: () => ({ left: 80, top: 10, width: 120, height: 28 }),
        });

        // Topbar canvas title rename input (the exact bug where clicking "未命名画布" popped up "问助手 Ctrl+L")
        const topbarTitleInput = makeNode({ matchedSelectors: [".canvas-topbar"] });
        expect(isQuoteExcludedTarget(topbarTitleInput as unknown as Element, true)).toBe(true);
        expect(
            extractSelectedQuoteFromDocument(
                { activeElement: topbarTitleInput, defaultView: { getSelection: () => null } } as unknown as Document,
                undefined,
                2,
            ),
        ).toBeNull();

        // Node header, assistant header, outline dock, zoom menu, sidebar, explicit opt-out
        for (const selector of [
            ".canvas-node-external-header",
            ".canvas-assistant-header",
            ".canvas-outline-dock",
            ".canvas-zoom-menu",
            ".canvas-project-sidebar",
            "[data-agent-quick-quote='off']",
        ]) {
            expect(isQuoteExcludedTarget(makeNode({ matchedSelectors: [selector] }) as unknown as Element, true)).toBe(true);
        }

        // Search and numeric/decimal inputs (zoom %, inline video split/trim timecode)
        expect(isQuoteExcludedTarget(makeNode({ type: "search" }) as unknown as Element, true)).toBe(true);
        expect(isQuoteExcludedTarget(makeNode({ inputMode: "decimal" }) as unknown as Element, true)).toBe(true);
        expect(isQuoteExcludedTarget(makeNode({ inputMode: "numeric" }) as unknown as Element, true)).toBe(true);

        // DOM text selection inside buttons/menu items/tabs is ignored, while editable textarea stays quotable.
        expect(isQuoteExcludedTarget(makeNode({ tagName: "SPAN", matchedSelectors: ["button"] }) as unknown as Element, false)).toBe(true);
        expect(isQuoteExcludedTarget(makeNode({ tagName: "TEXTAREA", value: "雨夜霓虹" }) as unknown as Element, true)).toBe(false);
    });

    test("flips selection pill below top-edge selections, ignores stale pointer coordinates, and clamps edges", () => {
        const nearTop = computeQuickQuotePillPosition({
            rect: { left: 100, top: 20, width: 120, height: 28 },
            pointer: { x: 160, y: 34 },
            isEditableSelection: true,
            usePointerAnchor: true,
            viewportWidth: 1280,
            viewportHeight: 800,
            minTop: 56,
        });
        expect(nearTop.placement).toBe("below");
        expect(nearTop.top).toBeGreaterThanOrEqual(56);

        const keyboardWithStalePointer = computeQuickQuotePillPosition({
            rect: { left: 400, top: 300, width: 200, height: 80 },
            pointer: { x: 20, y: 20 },
            isEditableSelection: true,
            usePointerAnchor: false,
            viewportWidth: 1280,
            viewportHeight: 800,
            minTop: 56,
        });
        expect(keyboardWithStalePointer.placement).toBe("above");
        expect(keyboardWithStalePointer.left).toBe(500);
        expect(keyboardWithStalePointer.top).toBe(260);

        const pointerFarFromRect = computeQuickQuotePillPosition({
            rect: { left: 400, top: 300, width: 200, height: 80 },
            pointer: { x: 20, y: 20 },
            isEditableSelection: true,
            usePointerAnchor: true,
            viewportWidth: 1280,
            viewportHeight: 800,
            minTop: 56,
        });
        expect(pointerFarFromRect.left).toBe(500);
        expect(pointerFarFromRect.top).toBe(260);

        const leftClamped = computeQuickQuotePillPosition({
            rect: { left: 0, top: 200, width: 40, height: 24 },
            pointer: null,
            isEditableSelection: false,
            usePointerAnchor: false,
            viewportWidth: 1280,
            viewportHeight: 800,
        });
        expect(leftClamped.left).toBe(92);

        const rightClamped = computeQuickQuotePillPosition({
            rect: { left: 1260, top: 200, width: 20, height: 24 },
            pointer: null,
            isEditableSelection: false,
            usePointerAnchor: false,
            viewportWidth: 1280,
            viewportHeight: 800,
        });
        expect(rightClamped.left).toBe(1188);
    });

    test("formats multi-node canvas capture quotes and renders inline spinner on visual quote cards", () => {
        const multiNodeQuote: AssistantComposerQuote = {
            id: "q-stage-1",
            kind: "node",
            sourceLabel: "画布框选 · 2 个节点",
            nodeIds: ["n-script", "n-img"],
            excerpt: "第1场剧本 / 精修首帧",
        };
        const formatted = formatQuotesForAssistantPrompt([multiNodeQuote], "把这两张对齐风格");
        expect(formatted).toContain("@[node:n-script] · @[node:n-img]");
        expect(formatted).toContain("> 第1场剧本 / 精修首帧");

        const pendingFile = new File([new Uint8Array([1, 2, 3])], "crop.png", { type: "image/png" });
        const loadingHtml = renderToStaticMarkup(
            <CanvasAssistantQuoteChips
                quotes={[{ id: "q-vis", kind: "image-region", sourceLabel: "精修首帧 · 局部框选", region: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } }]}
                pendingUploads={[{ id: "u1", file: pendingFile, busy: true, quoteId: "q-vis", skipAssetLibrary: true }]}
                onRemove={() => {}}
            />,
        );
        expect(loadingHtml).toContain('data-quote-visual="true"');
        expect(loadingHtml).toContain('aria-label="正在保存框选截图"');
        expect(loadingHtml).toContain("区域 X 10%–40%, Y 20%–60%");

        expect(
            computeRectIntersectionArea({ left: 0, top: 0, width: 100, height: 100 }, { left: 50, top: 50, width: 100, height: 100 }),
        ).toBe(2500);
        expect(
            computeRectIntersectionArea({ left: 0, top: 0, width: 20, height: 20 }, { left: 40, top: 40, width: 20, height: 20 }),
        ).toBe(0);

        const imageRegionPrompt = formatQuotesForAssistantPrompt(
            [{ id: "q-img-mask", kind: "image-region", sourceLabel: "剧照 · 局部框选", nodeId: "img-1", region: { x: 0.08, y: 0.05, width: 0.44, height: 0.3 } }],
            "只改招牌文字",
        );
        expect(imageRegionPrompt).toContain("区域 X 8%–52%, Y 5%–35%");
        expect(imageRegionPrompt).toContain('maskRegion={"x":0.08,"y":0.05,"width":0.44,"height":0.3}');
    });
});

describe("customizable shortcuts store & event matching", () => {
    test("matches modifier, numpad, and Shift+key combinations accurately", () => {
        expect(matchesShortcutEvent({ key: "L", code: "KeyL", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, { key: "l", mod: true, shift: true })).toBe(true);
        expect(matchesShortcutEvent({ key: "l", code: "KeyL", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false }, { key: "l", mod: true, shift: true })).toBe(false);
        expect(matchesShortcutEvent({ key: "+", code: "Equal", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, { key: "=", mod: true })).toBe(true);
        expect(matchesShortcutEvent({ key: "ƒ", code: "KeyF", metaKey: false, ctrlKey: false, shiftKey: true, altKey: true }, { key: "f", alt: true, shift: true })).toBe(true);
    });

    test("records valid combos, rejects reserved system combos, detects conflicts, and persists overrides", () => {
        expect(shortcutFromKeyboardEvent({ key: "Meta", code: "MetaLeft", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false })).toBeNull();
        const reserved = shortcutFromKeyboardEvent({ key: "q", code: "KeyQ", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false });
        expect(reserved && "error" in reserved).toBe(true);
        const reservedCmdK = shortcutFromKeyboardEvent({ key: "k", code: "KeyK", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false });
        expect(reservedCmdK && "error" in reservedCmdK).toBe(true);
        const bareGlobal = shortcutFromKeyboardEvent({ key: "a", code: "KeyA", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }, { requiresModifier: true });
        expect(bareGlobal && "error" in bareGlobal).toBe(true);
        const disallowEnter = shortcutFromKeyboardEvent({ key: "Enter", code: "Enter", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false });
        expect(disallowEnter && "error" in disallowEnter).toBe(true);
        // IME composition Process key must never match physical KeyV.
        expect(matchesShortcutEvent({ key: "Process", code: "KeyV", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }, { key: "v" })).toBe(false);

        const valid = shortcutFromKeyboardEvent({ key: "k", code: "KeyK", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false }, { requiresModifier: true });
        expect(valid).toEqual({ combo: { key: "k", mod: true, shift: true } });

        useShortcutsStore.getState().resetAll();
        expect(findShortcutConflict("assistant-quote", { key: "j", mod: true }, {})?.id).toBe("assistant");
        expect(findShortcutConflict("timeline-trim-left", { key: "v" }, {})).toBeNull();

        useShortcutsStore.getState().setShortcut("assistant-region", { key: "k", mod: true, shift: true });
        expect(formatShortcutKeys(useShortcutsStore.getState().overrides["assistant-region"]!, true)).toEqual(["⌘", "⇧", "K"]);
        expect(formatShortcutLabel(useShortcutsStore.getState().overrides["assistant-region"]!, false)).toBe("Ctrl+Shift+K");

        useShortcutsStore.getState().resetAll();
        expect(useShortcutsStore.getState().overrides).toEqual({});
    });
});
