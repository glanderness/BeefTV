import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
    CREATE_SHOWCASE_CASES,
    SHOWCASE_CATEGORIES,
    applyShowcaseHintToDraft,
    buildShowcaseAgentSubmissionText,
    buildShowcaseCanvasTitle,
    buildShowcaseUserDraft,
    filterShowcaseCases,
    getVisibleShowcaseCategories,
    parseShowcaseUserMessageDisplay,
    resolveShowcaseSourceVideoUrl,
    resolveShowcaseSubmission,
    shouldSeedShowcaseReferenceVideo,
} from "@/pages/create/create-showcase-cases";
import { CanvasAssistantTemplatePicker } from "@/pages/canvas/canvas-assistant-template-picker";
import { CreateShowcaseWall } from "@/pages/create/create-showcase-wall";
import { buildShowcaseReferenceNode } from "@/pages/create/showcase-canvas-seed";
import { prepareShowcaseSeedNodes } from "@/pages/create/showcase-resource-import";
import { importShowcaseTemplateBundle, resolveTemplateBundleOpenRequest } from "@/pages/create/showcase-template-import";
import { ShowcaseTheaterContent } from "@/pages/create/showcase-theater-modal";
import { resolveDirectorNodePreviewUrl } from "@/lib/director-v2/preview-url";
import { ApiError, apiClient, http } from "@/services/api/request";
import { AxiosError, AxiosHeaders } from "axios";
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
    test("includes self-hosted minimax-h3-beeftv, latest models, and non-empty categories", () => {
        const videoModels = CREATE_SHOWCASE_CASES.map((item) => item.defaultVideoModel);
        expect(videoModels).toContain("minimax-h3-beeftv");
        expect(videoModels).toContain("kling-4.5-preview");
        expect(videoModels).toContain("seedance-2.5");
        expect(videoModels).toContain("happywan");

        expect(filterShowcaseCases(CREATE_SHOWCASE_CASES, "全部")).toHaveLength(CREATE_SHOWCASE_CASES.length);
        const visibleCategories = getVisibleShowcaseCategories(CREATE_SHOWCASE_CASES);
        expect(visibleCategories).toEqual(SHOWCASE_CATEGORIES);
        for (const category of visibleCategories) {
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
        expect(markup).not.toContain("一期已上线");
        expect(markup).not.toContain("飞入工作台");
    });

    test("renders prompt-direct showcase theater modal cleanly with sound toggle when hasAudio=true and hides toggle when silent", () => {
        const h3DirectCase = CREATE_SHOWCASE_CASES.find((item) => item.id === "showcase-h3-t2va-cinema")!;
        const markup = renderToStaticMarkup(
            <ShowcaseTheaterContent
                item={h3DirectCase}
                canNext
                onNext={() => {}}
                onClose={() => {}}
                onTrySameStyle={() => {}}
                onFillComposer={() => {}}
            />,
        );

        expect(markup).toContain("showcase-theater-modal");
        expect(markup).toContain("零素材直出");
        expect(markup).toContain("自部署 MiniMax H3");
        expect(markup).toContain("点开后会怎么做");
        expect(markup).toContain("有声播放");
        expect(markup).toContain("立即直出试拍");
        expect(markup).not.toContain("type=\"file\"");

        const silentMarkup = renderToStaticMarkup(
            <ShowcaseTheaterContent
                item={{ ...h3DirectCase, hasAudio: false }}
                onClose={() => {}}
                onTrySameStyle={() => {}}
                onFillComposer={() => {}}
            />,
        );
        expect(silentMarkup).toContain("画面预览");
        expect(silentMarkup).not.toContain("有声播放");
    });

    test("renders Watch-First Theater Modal content for video_clone & multi-modal cases with distinct reference, upload dropzone, and sound toggle", () => {
        const baseSwapCase = CREATE_SHOWCASE_CASES.find((item) => item.id === "showcase-viral-character-swap")!;
        const sampleCase = {
            ...baseSwapCase,
            hasAudio: true,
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
        expect(markup).toContain("有声播放");
        const visibleText = markup.replace(/<video[^>]*>/g, "");
        expect(visibleText).not.toContain(sampleCase.defaultVideoModel);
        expect(markup).toContain(sampleCase.replacementHints[0]!.label);
        expect(markup).toContain("主角参考图");
        expect(markup).toContain("试拍同款");
        expect(markup).toContain("填入对话台微调");

        const multiModalCase = CREATE_SHOWCASE_CASES.find((item) => item.id === "showcase-h3-multimodal-ugc")!;
        const multiMarkup = renderToStaticMarkup(
            <ShowcaseTheaterContent
                item={multiModalCase}
                onClose={() => {}}
                onTrySameStyle={() => {}}
                onFillComposer={() => {}}
            />,
        );
        expect(multiMarkup).toContain('accept="image/*,audio/*"');
        expect(multiMarkup).toContain("multiple");
    });

    test("only seeds reference nodes when explicit seedReferenceVideo applies and imports remote media into local resources", async () => {
        const h3Direct = CREATE_SHOWCASE_CASES.find((item) => item.id === "showcase-h3-t2va-cinema")!;
        const talkCase = CREATE_SHOWCASE_CASES.find((item) => item.id === "showcase-talk-broll-auto")!;
        const cloneCase = CREATE_SHOWCASE_CASES.find((item) => item.id === "showcase-viral-character-swap")!;

        expect(shouldSeedShowcaseReferenceVideo(h3Direct)).toBe(false);
        expect(shouldSeedShowcaseReferenceVideo(talkCase)).toBe(false);
        expect(shouldSeedShowcaseReferenceVideo(cloneCase)).toBe(true);

        let importCalls = 0;
        const mockImporter = async (url: string, kind: "image" | "video" | "audio" | "file") => {
            importCalls += 1;
            return {
                id: "res-showcase-ref-1",
                userId: "u1",
                kind,
                status: "ready",
                provider: "local",
                endpoint: "",
                bucket: "",
                objectKey: "k",
                publicUrl: url,
                mimeType: "video/mp4",
                size: 123456,
                width: 720,
                height: 1280,
                durationMs: 4000,
                createdAt: "",
                updatedAt: "",
            };
        };

        expect(await prepareShowcaseSeedNodes(h3Direct, mockImporter)).toEqual([]);
        expect(await prepareShowcaseSeedNodes(talkCase, mockImporter)).toEqual([]);
        expect(importCalls).toBe(0);

        const seeded = await prepareShowcaseSeedNodes(cloneCase, mockImporter);
        expect(importCalls).toBe(1);
        expect(seeded).toHaveLength(1);
        expect(seeded[0]!.metadata?.storageKey).toBe("resource:res-showcase-ref-1");
        expect(seeded[0]!.metadata?.content).toContain("/resources/res-showcase-ref-1/file");
        expect(seeded[0]!.metadata?.duration).toBe(4);

        const offlineSeeded = await prepareShowcaseSeedNodes(cloneCase, async () => {
            throw new Error("offline");
        });
        expect(offlineSeeded).toHaveLength(1);
        expect(offlineSeeded[0]!.metadata?.content).toBe(resolveShowcaseSourceVideoUrl(cloneCase));
    });

    test("normalizes server showcase catalog cases with new fields, filters unsafe URLs, and falls back offline", () => {
        const normalized = normalizeShowcaseCatalogCases([
            {
                id: "server-case-1",
                slug: "h3-cinema-v1",
                source: "community",
                kind: "canvas_template",
                mode: "prompt_direct",
                author: {
                    handle: "lucky加一",
                    displayName: "Lucky 加一",
                    avatarUrl: "https://cdn.beeftv.cn/avatar.webp",
                },
                templateBundleUrl: "https://cdn.beeftv.cn/templates/cyber.zip",
                category: "模型直出",
                title: "动态上新 H3 案例",
                subtitle: "服务端下发",
                durationLabel: "10s",
                aspect: "16:9",
                coverVariant: "viral-swap",
                posterUrl: "https://cdn.beeftv.cn/poster.webp",
                previewVideoUrl: "https://cdn.beeftv.cn/preview.mp4",
                defaultImageModel: "gpt-image-2.6",
                defaultVideoModel: "minimax-h3-beeftv",
                featuredModels: ["minimax-h3-beeftv", "flashvsr-plus-beeftv"],
                seedReferenceVideo: false,
                hasAudio: true,
                workflowSummary: "零素材直出",
                starterAssets: [
                    { kind: "image", label: "参考图", url: "https://cdn.beeftv.cn/ref.png", role: "主角" },
                    { kind: "image", label: "坏链接", url: "javascript:alert(1)" },
                ],
                skillId: "beeftv-h3-prompt",
                slotPlaceholder: "【主题】",
                slotMediaKind: "image_or_audio",
                promptTemplate: "直出【主题】",
                replacementHints: [{ id: "h1", label: "方向1", value: "雨夜茶馆" }],
            },
            {
                id: "unsafe-xss",
                category: "爆款复刻",
                title: "Bad URL",
                previewVideoUrl: "javascript:alert(1)",
            },
        ]);
        expect(normalized).toHaveLength(1);
        expect(normalized[0]!.mode).toBe("prompt_direct");
        expect(normalized[0]!.seedReferenceVideo).toBe(false);
        expect(normalized[0]!.hasAudio).toBe(true);
        expect(normalized[0]!.featuredModels).toEqual(["minimax-h3-beeftv", "flashvsr-plus-beeftv"]);
        expect(normalized[0]!.starterAssets).toEqual([
            { kind: "image", label: "参考图", url: "https://cdn.beeftv.cn/ref.png", role: "主角" },
        ]);

        expect(resolveShowcaseCatalogWithFallback({ source: "offline", cases: [] })).toEqual(CREATE_SHOWCASE_CASES);
        expect(resolveShowcaseCatalogWithFallback({ source: "server", cases: normalized })).toEqual(normalized);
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

    test("renders minimal reference thumbnail card cleanly for prompt_direct and video_clone cases", () => {
        const swapCase = CREATE_SHOWCASE_CASES.find((item) => item.id === "showcase-viral-character-swap")!;
        const firstHint = swapCase.replacementHints[0]!;
        const markup = renderToStaticMarkup(
            <LaunchpadShowcaseRefCard
                activeCase={swapCase}
                appliedHint={firstHint}
                onReopenPreview={() => {}}
                onClear={() => {}}
            />,
        );

        expect(markup).toContain('data-testid="launchpad-showcase-ref-card"');
        expect(markup).toContain(`同款原片 · ${firstHint.label}`);

        const titanCase = CREATE_SHOWCASE_CASES[0]!;
        expect(titanCase.id).toBe("showcase-director3d-titan-45s");
        const titanMarkup = renderToStaticMarkup(
            <LaunchpadShowcaseRefCard
                activeCase={titanCase}
                onReopenPreview={() => {}}
                onClear={() => {}}
            />,
        );
        expect(titanMarkup).toContain(`同款参考配方 · ${titanCase.durationLabel}`);

        const h3Case = CREATE_SHOWCASE_CASES.find((entry) => entry.id === "showcase-h3-t2va-cinema")!;
        const h3Markup = renderToStaticMarkup(
            <LaunchpadShowcaseRefCard
                activeCase={h3Case}
                onReopenPreview={() => {}}
                onClear={() => {}}
            />,
        );
        expect(h3Markup).toContain(`模型直出配方 · ${h3Case.durationLabel}`);
    });

    test("substitutes placeholder in hidden recipe, derives meaningful canvas titles, and parses user bubble display", () => {
        const swapCase = CREATE_SHOWCASE_CASES.find((item) => item.id === "showcase-viral-character-swap")!;
        const firstHint = swapCase.replacementHints[0]!;
        const plainDraft = buildShowcaseUserDraft(swapCase, firstHint);
        expect(plainDraft).toBe("复刻这个同款，帮我换成赛博机车少女");
        expect(buildShowcaseCanvasTitle(swapCase, firstHint)).toBe("原片运镜一键换主角 · 换成赛博机车少女");

        const refNode = buildShowcaseReferenceNode(swapCase);
        expect(refNode.type).toBe(CanvasNodeType.Video);

        const submission = buildShowcaseAgentSubmissionText(swapCase, plainDraft, [refNode.id], firstHint);
        expect(submission).not.toContain(swapCase.slotPlaceholder);
        expect(submission).toContain(firstHint.value);
        expect(submission).toContain(`@[node:${refNode.id}]`);

        const parsed = parseShowcaseUserMessageDisplay(submission);
        expect(parsed.visibleText).not.toContain("[同款案例配方]");
        expect(parsed.visibleText).toContain(plainDraft);
        expect(parsed.templateTitle).toBe(swapCase.title);
    });

    test("resolves submission attachment & node ids and swaps replacement choices cleanly", () => {
        const titanCase = CREATE_SHOWCASE_CASES[0]!;
        expect(titanCase.id).toBe("showcase-director3d-titan-45s");
        const titanPayload = resolveShowcaseSubmission(titanCase, titanCase.replacementHints[0], "做个同款大片", [], []);
        expect(titanPayload.nodeIds).toEqual([]);
        expect(titanPayload.text).toContain("执行模式：multi_step");

        const item = CREATE_SHOWCASE_CASES.find((entry) => entry.id === "showcase-h3-t2va-cinema")!;
        const [firstHint, secondHint] = item.replacementHints;
        const payload = resolveShowcaseSubmission(item, firstHint, "直出短片", [], []);
        expect(payload.nodeIds).toEqual([]);
        expect(payload.text).toContain("执行模式：prompt_direct");
        expect(payload.text).not.toContain("原片视频：");

        const afterFirst = applyShowcaseHintToDraft(item.promptTemplate, item.slotPlaceholder, null, firstHint!.value);
        expect(afterFirst).not.toContain(item.slotPlaceholder);
        expect(afterFirst).toContain(firstHint!.value);

        const afterSecond = applyShowcaseHintToDraft(afterFirst, item.slotPlaceholder, firstHint!.value, secondHint!.value);
        expect(afterSecond).not.toContain(firstHint!.value);
        expect(afterSecond).toContain(secondHint!.value);
    });

    test("skips WAAPI fly-in cleanly when reduced motion is active", () => {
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

    test("renders one-click canvas template import CTA when templateBundleUrl is present and imports via restoreCanvasArchive", async () => {
        const directorCase = CREATE_SHOWCASE_CASES.find((item) => item.id === "showcase-director3d-titan-45s")!;
        expect(directorCase.templateBundleUrl).toBe("https://cdn.beeftv.cn/static/showcase/templates/director3d-titan-45s.zip");

        const markupWithBundle = renderToStaticMarkup(
            <ShowcaseTheaterContent
                item={directorCase}
                onClose={() => {}}
                onTrySameStyle={() => {}}
                onFillComposer={() => {}}
                onImportTemplateBundle={() => {}}
            />,
        );
        expect(markupWithBundle).toContain("含同款画布");
        expect(markupWithBundle).toContain("导入同款完整画布");

        const markupWithoutBundle = renderToStaticMarkup(
            <ShowcaseTheaterContent
                item={{ ...directorCase, templateBundleUrl: undefined }}
                onClose={() => {}}
                onTrySameStyle={() => {}}
                onFillComposer={() => {}}
                onImportTemplateBundle={() => {}}
            />,
        );
        expect(markupWithoutBundle).not.toContain("导入同款完整画布");

        const fetchedUrls: string[] = [];
        const fakeZip = new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], { type: "application/zip" });
        const imported = await importShowcaseTemplateBundle(directorCase, {
            deps: {
                fetchBundle: async (url) => {
                    fetchedUrls.push(url);
                    return fakeZip;
                },
                restoreArchive: async (input) => {
                    expect(input).toBe(fakeZip);
                    return {
                        count: 1,
                        projectIds: ["canvas-restored-1"],
                        folderIds: [],
                        resourceIds: ["res-1"],
                        storage: "backend",
                    };
                },
            },
        });
        expect(fetchedUrls).toEqual(["https://cdn.beeftv.cn/static/showcase/templates/director3d-titan-45s.zip"]);
        expect(imported.projectId).toBe("canvas-restored-1");

        // Server catalog missing templateBundleUrl inherits built-in fallback for matching official ID.
        const merged = resolveShowcaseCatalogWithFallback({
            source: "server",
            cases: [{ ...directorCase, templateBundleUrl: "" }],
        });
        expect(merged[0]?.templateBundleUrl).toBe("https://cdn.beeftv.cn/static/showcase/templates/director3d-titan-45s.zip");

        // Aborting before restore skips restoreCanvasArchive cleanly with AbortError.
        const abortController = new AbortController();
        let restoreCalls = 0;
        await expect(
            importShowcaseTemplateBundle(directorCase, {
                signal: abortController.signal,
                deps: {
                    fetchBundle: async () => {
                        abortController.abort();
                        return fakeZip;
                    },
                    restoreArchive: async () => {
                        restoreCalls += 1;
                        return { count: 1, projectIds: ["should-not-run"], folderIds: [], resourceIds: [], storage: "backend" };
                    },
                },
            }),
        ).rejects.toMatchObject({ name: "AbortError" });
        expect(restoreCalls).toBe(0);
    });

    test("resolveDirectorNodePreviewUrl skips stale sourceImageNodeId and falls back to exported first frame", () => {
        const directorNode = {
            id: "n-director",
            type: CanvasNodeType.Director,
            title: "3D 导演片场",
            position: { x: 0, y: 0 },
            width: 360,
            height: 240,
            metadata: {},
        };
        const spec = {
            version: 2 as const,
            title: "雨夜旧巷",
            activeShotId: "shot-1",
            stage: {
                kind: "template" as const,
                templateId: "street_alley",
                sourceImageNodeId: "n-deleted-source",
            },
            cast: [],
            props: [],
            shots: [
                {
                    id: "shot-1",
                    name: "镜 1",
                    durationSec: 4,
                    shotSize: "wide",
                    angle: "low_angle",
                    cameraMove: "dolly_in",
                    exported: {
                        firstFrameNodeId: "n-first-frame",
                    },
                },
            ],
        };
        const nodes = [
            directorNode,
            {
                id: "n-first-frame",
                type: CanvasNodeType.Image,
                title: "3D 首帧",
                position: { x: 400, y: 0 },
                width: 280,
                height: 158,
                metadata: { storageKey: "resource:res-first-123" },
            },
        ];
        expect(resolveDirectorNodePreviewUrl(directorNode, spec, nodes)).toContain("/resources/res-first-123/file");
    });

    test("http.raw unwraps JSON error envelopes returned inside Blob responses", async () => {
        const originalAdapter = apiClient.defaults.adapter;
        try {
            for (const [status, reason, msg] of [
                [400, "invalid_bundle", "同款画布包体积超出限制"],
                [429, "rate_limited", "请求过于频繁，请稍后重试"],
            ] as const) {
                apiClient.defaults.adapter = async (config) => {
                    const blob = new Blob([JSON.stringify({ code: status, reason, msg })], { type: "application/json" });
                    throw new AxiosError(
                        `Request failed with status code ${status}`,
                        AxiosError.ERR_BAD_REQUEST,
                        config,
                        undefined,
                        {
                            status,
                            statusText: "Error",
                            headers: new AxiosHeaders({ "content-type": "application/json" }),
                            config,
                            data: blob,
                        },
                    );
                };
                try {
                    await http.raw<Blob>({ method: "POST", url: "/beeftv/showcase/fetch-bundle", responseType: "blob" });
                    throw new Error("expected ApiError");
                } catch (err) {
                    expect(err).toBeInstanceOf(ApiError);
                    const apiErr = err as ApiError;
                    expect(apiErr.status).toBe(status);
                    expect(apiErr.reason).toBe(reason);
                    expect(apiErr.message).toBe(msg);
                }
            }
        } finally {
            apiClient.defaults.adapter = originalAdapter;
        }
    });

    test("resolveTemplateBundleOpenRequest validates slugs and resolves official template CDN URLs", () => {
        const titan = resolveTemplateBundleOpenRequest("director3d-titan-45s", CREATE_SHOWCASE_CASES);
        expect(titan).not.toBeNull();
        expect(titan!.templateBundleUrl).toBe("https://cdn.beeftv.cn/static/showcase/templates/director3d-titan-45s.zip");
        expect(titan!.nodesLabel).toBe("6 个节点");

        const moto = resolveTemplateBundleOpenRequest("director3d-moto-8s", CREATE_SHOWCASE_CASES);
        expect(moto).not.toBeNull();
        expect(moto!.templateBundleUrl).toBe("https://cdn.beeftv.cn/static/showcase/templates/director3d-moto-8s.zip");
        expect(moto!.sizeLabel).toBe("7.6 MB");

        const future = resolveTemplateBundleOpenRequest("custom-tutorial-2026", CREATE_SHOWCASE_CASES);
        expect(future).not.toBeNull();
        expect(future!.templateBundleUrl).toBe("https://cdn.beeftv.cn/static/showcase/templates/custom-tutorial-2026.zip");

        for (const bad of ["", "a", "BadSlug", "../secret", "a/b", "https://evil.test/a.zip", "slug with space"]) {
            expect(resolveTemplateBundleOpenRequest(bad, CREATE_SHOWCASE_CASES)).toBeNull();
        }
    });
});
