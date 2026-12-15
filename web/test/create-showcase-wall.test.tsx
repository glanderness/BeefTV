import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
    CREATE_SHOWCASE_CASES,
    SHOWCASE_CATEGORIES,
    applyShowcaseHintToDraft,
    buildShowcaseUserDraft,
    filterShowcaseCases,
    resolveShowcaseSourceVideoUrl,
    resolveShowcaseSubmission,
} from "@/pages/create/create-showcase-cases";
import { CanvasAssistantTemplatePicker } from "@/pages/canvas/canvas-assistant-template-picker";
import { CreateShowcaseWall } from "@/pages/create/create-showcase-wall";
import { buildShowcaseReferenceNode } from "@/pages/create/showcase-canvas-seed";
import { ShowcaseTheaterContent } from "@/pages/create/showcase-theater-modal";
import {
    LaunchpadShowcaseRefCard,
    animateShowcaseFlyToComposer,
} from "@/pages/create/use-launchpad-showcase";
import { CanvasNodeType } from "@/types/canvas";
import {
    normalizeShowcaseCatalogCases,
    resolveShowcaseCatalogWithFallback,
} from "@/services/api/showcase";

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalHtmlElement = globalThis.HTMLElement;

afterEach(() => {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
    globalThis.HTMLElement = originalHtmlElement;
});

describe("create launchpad showcase wall & theater modal", () => {
    test("filters showcase cases by category and restores all under 全部", () => {
        expect(filterShowcaseCases(CREATE_SHOWCASE_CASES, "全部")).toHaveLength(CREATE_SHOWCASE_CASES.length);
        for (const category of SHOWCASE_CATEGORIES) {
            if (category === "全部") continue;
            const filtered = filterShowcaseCases(CREATE_SHOWCASE_CASES, category);
            expect(filtered.length).toBeGreaterThan(0);
            expect(filtered.every((item) => item.category === category)).toBe(true);
        }
    });

    test("renders minimal showcase cards without deleted header copy, model badge, phase tag, or fly-in action copy", () => {
        const activeCase = CREATE_SHOWCASE_CASES[0]!;
        const markup = renderToStaticMarkup(
            <CreateShowcaseWall
                cases={CREATE_SHOWCASE_CASES}
                activeCaseId={activeCase.id}
                onSelectCase={() => {}}
            />,
        );

        expect(markup).toContain(activeCase.title);
        expect(markup).toContain(activeCase.subtitle);
        expect(markup).toContain(activeCase.posterUrl);
        expect(markup).toContain("launchpad-showcase-play-dot");
        expect(markup).toContain('data-active="true"');
        expect(markup).toContain('role="tab"');
        expect(markup).not.toContain("<video");

        expect(markup).not.toContain("一秒做同款案例墙");
        expect(markup).not.toContain("悬停实机成片预览动效");
        expect(markup).not.toContain("HappyWan · 换主角");
        expect(markup).not.toContain("一期已上线 · 短片元素替换");
        expect(markup).not.toContain("飞入工作台");
    });

    test("renders Watch-First Theater Modal content with video stage, specs, hints, upload dropzone, and dual CTAs", () => {
        const sampleCase = {
            ...CREATE_SHOWCASE_CASES[0]!,
            referenceVideoUrl: "https://beeftv-prod-1467940581.cos.ap-guangzhou.myqcloud.com/static/showcase/v1/ref-source.mp4",
            slotLabel: "主角参考图",
        };
        const markup = renderToStaticMarkup(
            <ShowcaseTheaterContent
                item={sampleCase}
                canPrev
                canNext
                onPrev={() => {}}
                onNext={() => {}}
                onClose={() => {}}
                onTrySameStyle={() => {}}
                onFillComposer={() => {}}
            />,
        );

        expect(markup).toContain("showcase-theater-modal");
        expect(markup).toContain("<video");
        expect(markup).toContain(sampleCase.previewVideoUrl);
        expect(markup).toContain("成片效果");
        expect(markup).toContain("原片参考");
        expect(markup).not.toContain(sampleCase.defaultVideoModel);
        expect(markup).toContain(sampleCase.replacementHints[0]!.label);
        expect(markup).toContain("主角参考图");
        expect(markup).toContain("试拍同款");
        expect(markup).toContain("填入对话台微调");
    });

    test("normalizes server showcase catalog cases, filters unsafe URLs, and falls back to seed offline", () => {
        const normalized = normalizeShowcaseCatalogCases([
            {
                id: "server-case-1",
                slug: "cyber-girl-swap-v1",
                source: "community",
                kind: "canvas_template",
                author: {
                    handle: "lucky加一",
                    displayName: "Lucky 加一",
                    avatarUrl: "https://cdn.beeftv.cn/avatar.webp",
                },
                templateBundleUrl: "https://cdn.beeftv.cn/templates/cyber.zip",
                category: "爆款复刻",
                title: "动态上新案例",
                subtitle: "服务端下发",
                durationLabel: "15s",
                aspect: "9:16",
                coverVariant: "viral-swap",
                posterUrl: "https://cdn.beeftv.cn/poster.webp",
                previewVideoUrl: "https://cdn.beeftv.cn/preview.mp4",
                defaultImageModel: "gpt-image-2.6",
                defaultVideoModel: "happywan",
                skillId: "viral-video-clone",
                slotPlaceholder: "【主角】",
                promptTemplate: "替换【主角】",
                replacementHints: [{ id: "h1", label: "角色1", value: "少女" }],
            },
            {
                id: "community-unsafe-bundle",
                category: "爆款复刻",
                title: "校验不安全外链",
                source: "community",
                author: { handle: "creator", displayName: "Creator", avatarUrl: "http://insecure.example/a.png" },
                templateBundleUrl: "javascript:alert(1)",
                posterUrl: "https://cdn.beeftv.cn/poster2.webp",
                previewVideoUrl: "https://cdn.beeftv.cn/preview2.mp4",
            },
            {
                id: "unsafe-xss",
                category: "爆款复刻",
                title: "Bad URL",
                previewVideoUrl: "javascript:alert(1)",
            },
        ]);
        expect(normalized).toHaveLength(2);
        expect(normalized[0]!.id).toBe("server-case-1");
        expect(normalized[0]!.slug).toBe("cyber-girl-swap-v1");
        expect(normalized[0]!.source).toBe("community");
        expect(normalized[0]!.kind).toBe("canvas_template");
        expect(normalized[0]!.author).toEqual({
            handle: "lucky加一",
            displayName: "Lucky 加一",
            avatarUrl: "https://cdn.beeftv.cn/avatar.webp",
        });
        expect(normalized[0]!.templateBundleUrl).toBe("https://cdn.beeftv.cn/templates/cyber.zip");
        expect(normalized[1]!.templateBundleUrl).toBeUndefined();
        expect(normalized[1]!.author?.avatarUrl).toBeUndefined();

        expect(resolveShowcaseCatalogWithFallback({ source: "offline", cases: [] })).toEqual(CREATE_SHOWCASE_CASES);
        expect(resolveShowcaseCatalogWithFallback({ source: "server", cases: normalized })).toEqual(normalized);

        const communitySubmission = resolveShowcaseSubmission(normalized[0]!, null, "做一个同款", [], []);
        expect(communitySubmission.text).toContain("案例Slug：cyber-girl-swap-v1");
        expect(communitySubmission.text).toContain("来源：社区（@lucky加一）");
        expect(communitySubmission.text).toContain("模板包：https://cdn.beeftv.cn/templates/cyber.zip");
    });

    test("renders Template Picker inside + menu with search, source/category filters, thumbnails, and preview trigger", () => {
        const communityCase = {
            ...CREATE_SHOWCASE_CASES[0]!,
            id: "community-demo-1",
            slug: "community-demo-1",
            source: "community" as const,
            author: { handle: "creator_demo", displayName: "Demo Creator" },
        };
        const markup = renderToStaticMarkup(
            <CanvasAssistantTemplatePicker
                templates={[communityCase, CREATE_SHOWCASE_CASES[1]!]}
                activeId={communityCase.id}
                onSelect={() => {}}
                onPreview={() => {}}
            />,
        );

        expect(markup).toContain('placeholder="搜索模版"');
        expect(markup).toContain('aria-label="按来源筛选模版"');
        expect(markup).toContain('aria-label="按分类筛选模版"');
        expect(markup).toContain("官方");
        expect(markup).toContain("社区");
        expect(markup).toContain("@creator_demo");
        expect(markup).toContain(communityCase.posterUrl);
        expect(markup).toContain(`aria-label="预览模版 ${communityCase.title}"`);
        expect(markup).toContain('aria-pressed="true"');
    });

    test("renders minimal reference thumbnail card without redundant active banner or model badges", () => {
        const activeCase = CREATE_SHOWCASE_CASES[0]!;
        const firstHint = activeCase.replacementHints[0]!;
        const secondHint = activeCase.replacementHints[1]!;
        const markup = renderToStaticMarkup(
            <LaunchpadShowcaseRefCard
                activeCase={activeCase}
                appliedHint={firstHint}
                onReopenPreview={() => {}}
                onClear={() => {}}
            />,
        );

        expect(markup).toContain('data-testid="launchpad-showcase-ref-card"');
        expect(markup).toContain(activeCase.posterUrl);
        expect(markup).toContain(activeCase.title);
        expect(markup).toContain(`同款原片 · ${firstHint.label}`);
        expect(markup).toContain('aria-label="移除参考案例"');
        expect(markup).not.toContain("参考案例：");
        expect(markup).not.toContain("点选直接替换");
        expect(markup).not.toContain("HappyWan");
        expect(markup).not.toContain(secondHint.label);
    });

    test("builds plain-language user draft, ready reference video node, and hidden agent recipe submission", () => {
        const activeCase = CREATE_SHOWCASE_CASES[0]!;
        const firstHint = activeCase.replacementHints[0]!;
        const plainDraft = buildShowcaseUserDraft(activeCase, firstHint);
        expect(plainDraft).toBe("复刻这个同款，帮我换成赛博机车少女");
        for (const jargon of ["replace_element", "HappyWan", "Seedance", "480p", "【"]) {
            expect(plainDraft).not.toContain(jargon);
        }

        const refNode = buildShowcaseReferenceNode(activeCase);
        expect(refNode.type).toBe(CanvasNodeType.Video);
        expect(refNode.metadata?.content).toBe(resolveShowcaseSourceVideoUrl(activeCase));
        expect(refNode.metadata?.previewContent).toBe(activeCase.posterUrl);
        expect(refNode.metadata?.status).toBe("success");

        const payload = resolveShowcaseSubmission(activeCase, firstHint, plainDraft, [], [refNode.id]);
        expect(payload.nodeIds).toContain(refNode.id);
        expect(payload.text).toContain(`@[node:${refNode.id}]`);
        expect(payload.text).toContain(`案例ID：${activeCase.id}`);
        expect(payload.text).toContain(activeCase.promptTemplate);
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

        ghostListeners.finish?.();
        expect(ghostRemoved).toBe(1);
        expect(targetCancelled).toBe(0);

        cleanupActive();
        expect(targetCancelled).toBe(1);
    });
});
