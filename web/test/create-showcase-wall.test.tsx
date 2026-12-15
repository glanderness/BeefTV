import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
    CREATE_SHOWCASE_CASES,
    SHOWCASE_CATEGORIES,
    applyShowcaseHintToDraft,
    filterShowcaseCases,
} from "@/pages/create/create-showcase-cases";
import { CreateShowcaseWall } from "@/pages/create/create-showcase-wall";
import {
    LaunchpadShowcaseActiveBar,
    animateShowcaseFlyToComposer,
} from "@/pages/create/use-launchpad-showcase";

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalHtmlElement = globalThis.HTMLElement;

afterEach(() => {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
    globalThis.HTMLElement = originalHtmlElement;
});

describe("create launchpad showcase wall & spring fly-in", () => {
    test("filters showcase cases by category and restores all under 全部", () => {
        expect(filterShowcaseCases(CREATE_SHOWCASE_CASES, "全部")).toHaveLength(CREATE_SHOWCASE_CASES.length);
        for (const category of SHOWCASE_CATEGORIES) {
            if (category === "全部") continue;
            const filtered = filterShowcaseCases(CREATE_SHOWCASE_CASES, category);
            expect(filtered.length).toBeGreaterThan(0);
            expect(filtered.every((item) => item.category === category)).toBe(true);
        }
    });

    test("renders showcase cards cleanly with real poster URLs, Phase 1 tags, and active card state", () => {
        const activeCase = CREATE_SHOWCASE_CASES[0]!;
        const markup = renderToStaticMarkup(
            <CreateShowcaseWall
                cases={CREATE_SHOWCASE_CASES}
                activeCaseId={activeCase.id}
                onSelectCase={() => {}}
            />,
        );

        expect(markup).toContain("一秒做同款案例墙");
        expect(markup).toContain(activeCase.title);
        expect(markup).toContain(activeCase.posterUrl);
        expect(markup).toContain("一期已上线 · 短片元素替换");
        expect(markup).toContain('data-active="true"');
        expect(markup).toContain('role="tab"');
        expect(markup).not.toContain("<video");
    });

    test("assigns HTTPS COS preview video URLs and default model pairs to every showcase case", () => {
        for (const item of CREATE_SHOWCASE_CASES) {
            expect(item.posterUrl).toStartWith("/showcase/");
            expect(item.posterUrl).toEndWith(".webp");
            expect(item.previewVideoUrl).toStartWith("https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/static/showcase/v1/");
            expect(item.previewVideoUrl).toEndWith(".mp4");
            expect(item.defaultImageModel.length).toBeGreaterThan(0);
            expect(item.defaultVideoModel.length).toBeGreaterThan(0);
        }
    });

    test("renders active showcase chip bar with dismiss control and replacement hints", () => {
        const activeCase = CREATE_SHOWCASE_CASES[0]!;
        const firstHint = activeCase.replacementHints[0]!;
        const markup = renderToStaticMarkup(
            <LaunchpadShowcaseActiveBar
                activeCase={activeCase}
                appliedHintId={firstHint.id}
                onApplyHint={() => {}}
                onClear={() => {}}
            />,
        );

        expect(markup).toContain(`参考案例：${activeCase.title}`);
        expect(markup).toContain('aria-label="移除参考案例"');
        expect(markup).toContain(firstHint.label);
        expect(markup).toContain('aria-pressed="true"');
    });

    test("swaps placeholder slot and subsequent replacement choices cleanly in draft", () => {
        const item = CREATE_SHOWCASE_CASES[0]!;
        const [firstHint, secondHint] = item.replacementHints;
        expect(firstHint).toBeDefined();
        expect(secondHint).toBeDefined();

        const afterFirst = applyShowcaseHintToDraft(
            item.promptTemplate,
            item.slotPlaceholder,
            null,
            firstHint!.value,
        );
        expect(afterFirst).not.toContain(item.slotPlaceholder);
        expect(afterFirst).toContain(firstHint!.value);

        const afterSecond = applyShowcaseHintToDraft(
            afterFirst,
            item.slotPlaceholder,
            firstHint!.value,
            secondHint!.value,
        );
        expect(afterSecond).not.toContain(firstHint!.value);
        expect(afterSecond).toContain(secondHint!.value);
    });

    test("skips WAAPI fly-in cleanly when reduced motion is active, and keeps target spring pulse alive after ghost finishes", () => {
        let animateCalled = 0;
        let appendedNodes = 0;
        let targetCancelled = 0;
        let ghostRemoved = 0;
        const ghostListeners: Record<string, () => void> = {};

        class MockElement {}
        globalThis.HTMLElement = MockElement as unknown as typeof HTMLElement;
        globalThis.window = {
            matchMedia: () => ({ matches: true }) as MediaQueryList,
        } as unknown as Window & typeof globalThis;
        globalThis.document = {
            documentElement: { classList: { contains: () => false } },
            querySelector: () => ({
                getBoundingClientRect: () => ({ left: 100, top: 40, width: 400, height: 120 }),
                animate: () => {
                    animateCalled += 1;
                    return { addEventListener: () => {}, cancel: () => { targetCancelled += 1; } };
                },
            }),
            createElement: () => ({
                style: {},
                setAttribute: () => {},
                animate: () => {
                    animateCalled += 1;
                    return {
                        addEventListener: (event: string, cb: () => void) => { ghostListeners[event] = cb; },
                        cancel: () => {},
                    };
                },
                remove: () => { ghostRemoved += 1; },
            }),
            body: {
                appendChild: () => { appendedNodes += 1; },
            },
        } as unknown as Document;

        const sourceEl = {
            getBoundingClientRect: () => ({ left: 20, top: 200, width: 220, height: 180 }),
        } as unknown as HTMLElement;

        const cleanupReduced = animateShowcaseFlyToComposer(sourceEl);
        cleanupReduced();
        expect(animateCalled).toBe(0);
        expect(appendedNodes).toBe(0);

        globalThis.window = {
            matchMedia: () => ({ matches: false }) as MediaQueryList,
        } as unknown as Window & typeof globalThis;

        const cleanupActive = animateShowcaseFlyToComposer(sourceEl);
        expect(appendedNodes).toBe(1);
        expect(animateCalled).toBe(2);

        // When ghost finishes at 360ms, ghost is removed WITHOUT cancelling target pulse (still running until 460ms).
        ghostListeners.finish?.();
        expect(ghostRemoved).toBe(1);
        expect(targetCancelled).toBe(0);

        // Explicit interruption cancels target pulse as well.
        cleanupActive();
        expect(targetCancelled).toBe(1);
    });
});
