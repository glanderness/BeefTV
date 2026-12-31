import { FeedbackProvider } from "@/components/ui/product/feedback";
import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";

import { setActiveUserScope } from "@/lib/user-scope";
import { GenerationHistoryBatchBar, GenerationHistorySurface } from "@/pages/assets/assets-generation-history";
import { AssetCard, buildAssetCardMenuItems } from "@/pages/assets/assets-grid-cards";
import AssetsPage, { buildAssetsCreateMenuItems } from "@/pages/assets/index";
import { isWorkspaceGeneratedHistoryAsset, isWorkspacePersonalLibraryAsset } from "@/services/workspace-asset-read";
import { useAssetStore } from "@/stores/use-asset-store";
import { useUserStore } from "@/stores/use-user-store";
import { readStyleSheet } from "./helpers/app-styles";

describe("asset library category sidebar", () => {
    test("keeps type, business and folder filters in the product asset workspace", () => {
        const css = readStyleSheet("../src/styles/workspace-product.css");
        const prevUser = useUserStore.getState();
        setActiveUserScope("assets-sidebar-spec");
        useUserStore.setState({ hydrated: true, storageMode: "local", user: null });
        let html = "";
        try {
            html = renderToStaticMarkup(
                createElement(
                    QueryClientProvider,
                    { client: new QueryClient() },
                    createElement(MemoryRouter, { initialEntries: ["/assets"] }, createElement(FeedbackProvider, null, createElement(AssetsPage))),
                ),
            );
        } finally {
            useUserStore.setState(prevUser);
        }
        expect(html).toContain("assets-collection-layout");
        expect(html).not.toContain("assets-collection-layout is-filters-open");
        expect(html).toContain("assets-source-switcher");
        expect(html).toContain("个人资产库");
        expect(html).toContain("生成历史");
        expect(html).not.toContain("assets-source-pill-count");
        expect(html).not.toContain("assets-library-source-rail");
        expect(html).toContain("角色与主体");
        expect(html).toContain('aria-label="素材分类"');
        expect(html).toContain('aria-label="新建分类"');
        expect(html).not.toContain("默认标签");
        expect(html).not.toContain("标签与分类");
        expect(html).toContain('<span class="collection-filter-label">分类</span>');
        expect(html).toContain("角色");
        expect(html).toContain("场景");
        expect(html).toContain("道具");
        expect(html).not.toContain("全部自定义分类");
        expect(html).not.toContain("新增素材");
        expect(css).toContain(".assets-library-source-rail");
    });
});

describe("asset upload entry points", () => {
    test("empty state opens the native image/video/audio picker and uploads without an intermediate modal", () => {
        const handler = readFileSync(resolve(import.meta.dir, "../src/services/workspace-asset-upload.ts"), "utf8");
        const prevUser = useUserStore.getState();
        const prevAssets = useAssetStore.getState().assets;
        setActiveUserScope("assets-empty-spec");
        useUserStore.setState({ hydrated: true, storageMode: "local", user: null });
        useAssetStore.setState({ assets: [] });
        let html = "";
        try {
            html = renderToStaticMarkup(
                createElement(
                    QueryClientProvider,
                    { client: new QueryClient() },
                    createElement(MemoryRouter, { initialEntries: ["/assets"] }, createElement(FeedbackProvider, null, createElement(AssetsPage))),
                ),
            );
        } finally {
            useAssetStore.setState({ assets: prevAssets });
            useUserStore.setState(prevUser);
        }
        expect(html).toContain("assets-empty assets-empty-workspace");
        expect(html).toContain("上传资产");
        expect(html).toContain('accept="image/*,video/*,audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg"');
        expect(handler).toContain('uploadMediaFile(file, "video"');
        expect(handler).toContain('uploadMediaFile(file, "audio"');
        expect(handler).toContain("请选择图片、视频或音频文件");
    });

    test("matches LibTV personal-library new menu", () => {
        const labels = buildAssetsCreateMenuItems(() => undefined, () => undefined).map((item) => item.label);
        expect(labels).toContain("上传资产");
        expect(labels).toContain("上传 3D 模型");
        expect(labels).toContain("导入素材包");
        expect(labels).toContain("新建分类");
        expect(labels).not.toContain("新建文本素材");
    });
});

describe("project card actions", () => {
    test("project cards expose the LibTV-style overflow actions", () => {
        const canvasCard = readFileSync(resolve(import.meta.dir, "../src/components/canvas/canvas-folder-card.tsx"), "utf8");
        expect(canvasCard).toContain('label: l("打开", "Open")');
        expect(canvasCard).toContain('label: l("重命名", "Rename")');
        expect(canvasCard).toContain('label: project.folderId ? l("移至其他项目", "Move to another project") : l("移入项目", "Move to project")');
        expect(canvasCard).toContain("<LibraryCardShell");
        expect(canvasCard).toContain('label: l("创建副本", "Duplicate")');
        expect(canvasCard).toContain('label: l("修改封面", "Change cover")');
        expect(canvasCard).toContain("beeftv-project-cover:");
        expect(canvasCard).toContain("onDuplicate");
        expect(canvasCard).not.toContain("summarizePreviewNodeTypes");
        expect(canvasCard).not.toContain("canvas-collection-node-types");
        const previewCard = readFileSync(resolve(import.meta.dir, "../src/components/canvas/canvas-project-card.tsx"), "utf8");
        expect(previewCard).toContain('preload="auto"');
        expect(previewCard).toContain("projectPreviewMediaCandidates(project.nodes, preferLatestImage).find");
        const folderTile = readFileSync(resolve(import.meta.dir, "../src/components/canvas/canvas-library-folder-tile.tsx"), "utf8");
        expect(folderTile).toContain("<LibraryCardShell");
        expect(folderTile).toContain('label: "更换封面"');
        expect(folderTile).not.toContain('icon: <ImageIcon className="size-3.5" />');
        expect(folderTile).toContain('label: "删除项目"');
        expect(folderTile).not.toContain('icon: <Pencil className="size-3.5" />');
        const recycleBin = readFileSync(resolve(import.meta.dir, "../src/components/canvas/recycle-bin-dialog.tsx"), "utf8");
        expect(recycleBin).toContain("恢复到项目列表");
        expect(recycleBin).toContain("彻底删除");
        expect(recycleBin).toContain("删除后无法恢复");
        expect(recycleBin).toContain("createPortal");
        expect(recycleBin).not.toContain("<Modal");
        expect(recycleBin).toContain('role="dialog"');
        expect(recycleBin).toContain('aria-modal="true"');
        expect(recycleBin).toContain('aria-label="全选回收站项目"');
        expect(recycleBin).toContain("setSelectedDeleted(event.target.checked ? allDeletedProjectIds : [])");
        expect(recycleBin).toContain('document.body.style.overflow = "hidden"');
        expect(recycleBin).not.toContain("Popconfirm");
        expect(recycleBin).toContain("setDeleteConfirmationOpen(true)");
        expect(recycleBin).toContain('variant="confirm"');
        expect(recycleBin).toContain('okButtonProps={{ danger: true }}');
        expect(recycleBin).toContain("permanentlyDeleteProjects(selectedDeleted)");
        expect(recycleBin).toContain("setDeleteConfirmationOpen(false)");
        const styles = readStyleSheet("../src/styles/workspace-product.css");
        expect(styles).toContain(".recycle-bin-overlay { position: fixed; inset: 0;");
        expect(styles).toContain(".recycle-bin-dialog {");
        expect(styles).toContain("display: grid;");
        expect(styles).toContain("grid-template-rows: 72px minmax(0, 1fr) 68px");
        expect(styles).toContain(".recycle-bin-viewport { height: calc(var(--recycle-card-height) * 2 + var(--recycle-row-gap)); min-height: 0; overflow-y: auto;");
        expect(styles).toContain(".recycle-bin-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));");
        expect(styles).toContain("grid-auto-rows: var(--recycle-card-height)");
        expect(styles).toContain("height: calc(var(--recycle-card-height) * 2 + var(--recycle-row-gap))");
        expect(styles).toContain("appearance: none;");
        expect(styles).toContain(".recycle-bin-checkbox input:checked, .recycle-bin-select-all input:checked");
        expect(styles).toContain('.recycle-bin-footer [data-slot="button"] { height: 36px; min-width: 104px;');
        expect(styles).not.toContain(".recycle-bin-checkbox input, .recycle-bin-select-all input { width: 16px; height: 16px; accent-color: var(--user-accent);");
        expect(styles).not.toContain(".recycle-bin-card.is-selected { border-color: var(--user-accent)");
        expect(styles).not.toContain(".libtv-recycle-modal-wrap");
        expect(canvasCard).not.toContain("canvas-collection-rename");
        expect(styles).toContain(".canvas-collection-card:focus-within .canvas-collection-select { opacity: 1; }");
        expect(styles).not.toContain(".app-user-workspace .lib-tv-project-page .canvas-collection-select { display: none; }");
        expect(styles).toContain("canvas-collection-preview");
    });
});

describe("asset card actions", () => {
    const sampleImageAsset = {
        id: "img-card-1",
        kind: "image" as const,
        title: "示例图片",
        coverUrl: "/demo.png",
        tags: [],
        category: "material" as const,
        status: "confirmed" as const,
        source: "manual",
        createdAt: "2026-08-14T00:00:00.000Z",
        updatedAt: "2026-08-14T00:00:00.000Z",
        data: { dataUrl: "/demo.png", width: 100, height: 100, bytes: 10, mimeType: "image/png" },
        metadata: { favorite: true },
    };

    test("asset overflow keeps secondary actions without duplicating direct controls", () => {
        const labels = (buildAssetCardMenuItems({
            asset: sampleImageAsset,
            folderOptions: [{ label: "未分类", value: "" }],
            pluginItemActions: [],
            onStartRename: () => undefined,
            onCopy: () => undefined,
            onDownload: () => undefined,
            onMoveToFolder: () => undefined,
        }) || []).map((item) => (item && "label" in item ? String(item.label) : ""));
        expect(labels).not.toContain("用它去创作");
        expect(labels).toContain("重命名");
        expect(labels).toContain("移动到分类");
        expect(labels).toContain("下载");
        expect(labels).not.toContain("永久删除");
        expect(labels).not.toContain("编辑标签");
        expect(labels).not.toContain("取消收藏");
        expect(labels).not.toContain("收藏");
    });

    test("asset overflow trigger behaves as an isolated menu control", () => {
        const html = renderToStaticMarkup(
            createElement(AssetCard, {
                asset: sampleImageAsset,
                selected: false,
                deleting: false,
                deletePending: false,
                onSelect: () => undefined,
                onOpen: () => undefined,
                onCreateWithAsset: () => undefined,
                onRename: async () => undefined,
                onCopy: () => undefined,
                onDownload: () => undefined,
                onDelete: () => undefined,
                onConfirmDelete: async () => undefined,
                onCancelDelete: () => undefined,
                folderOptions: [{ label: "未分类", value: "" }],
                onMoveToFolder: () => undefined,
            }),
        );
        expect(html).toContain('aria-haspopup="menu"');
        expect(html).toContain('aria-label="去创作 示例图片"');
        expect(html).toContain('aria-label="永久删除 示例图片"');
        expect(html).toContain('aria-label="更多素材操作"');
    });
});

describe("generation history card actions", () => {
    const unsavedHistoryAsset = {
        id: "hist-card-1",
        kind: "image" as const,
        title: "镜头一帧",
        coverUrl: "/hist.png",
        tags: [],
        category: "material" as const,
        status: "confirmed" as const,
        source: "生成任务",
        createdAt: "2026-08-14T00:00:00.000Z",
        updatedAt: "2026-08-14T00:00:00.000Z",
        data: { dataUrl: "/hist.png", width: 100, height: 100, bytes: 10, mimeType: "image/png" },
        metadata: { generationEffectKey: "eff-1" },
    };
    const savedHistoryAsset = {
        ...unsavedHistoryAsset,
        id: "hist-card-2",
        title: "已存镜头",
        metadata: { generationEffectKey: "eff-2", savedToLibrary: true },
    };

    test("history shares the library empty layout and distinguishes filtered results", () => {
        for (const generatedTotal of [0, 1]) {
            const html = renderToStaticMarkup(createElement(GenerationHistorySurface, {
                assets: [], generatedTotal, generatedKindCounts: {}, libraryTotal: 0, kind: "audio",
                onSelectPersonal: () => undefined,
                onSaveToLibrary: () => undefined,
                onDownload: () => undefined,
                onDelete: async () => true,
            }));
            expect(html).toContain("collection-content assets-collection-content");
            expect(html).toContain("assets-empty-workspace");
            expect(html).toContain(generatedTotal ? "没有匹配的生成结果" : "暂无生成历史");
            expect(html).not.toContain("上传资产");
        }
    });

    test("history shows video duration without the AI label, title or prompt overlay", () => {
        const video = {
            ...unsavedHistoryAsset,
            kind: "video" as const,
            title: "雨夜追车横版试样",
            data: { url: "/clip.mp4", width: 480, height: 270, bytes: 10, mimeType: "video/mp4" },
        };
        const html = renderToStaticMarkup(createElement(GenerationHistorySurface, {
            assets: [
                { ...video, data: { ...video.data, durationMs: 4000 } },
                { ...video, id: "default", title: "生成视频", data: { ...video.data, durationMs: 72000 }, metadata: { generationEffectKey: "eff-2", prompt: "沿海公路跟拍" } },
                { ...video, id: "missing", title: "生成视频" },
                savedHistoryAsset,
            ],
            generatedTotal: 4, generatedKindCounts: { video: 3, image: 1 }, libraryTotal: 1,
            onSelectPersonal: () => undefined,
            onSaveToLibrary: () => undefined,
            onDownload: () => undefined,
            onDelete: async () => true,
        }));
        expect(html).not.toContain("AI生成");
        expect(html).toContain(">0:04</span>");
        expect(html).toContain(">1:12</span>");
        expect(html).not.toContain(">雨夜追车横版试样</span>");
        expect(html).not.toContain("沿海公路跟拍");
        expect(html).not.toContain(">0:00</span>");
        expect(html).not.toContain(">生成视频</span>");
        expect(html).not.toContain(">已存镜头</span>");
    });

    test("matches LibTV hover controls for download and permanent deletion", () => {
        const css = readFileSync(resolve(import.meta.dir, "../src/styles/assets-reference-baseline.css"), "utf8");
        const html = renderToStaticMarkup(
            createElement(GenerationHistorySurface, {
                assets: [unsavedHistoryAsset],
                generatedTotal: 1,
                generatedKindCounts: { image: 1 },
                libraryTotal: 0,
                onSelectPersonal: () => undefined,
                onSaveToLibrary: () => undefined,
                onDownload: () => undefined,
                onDelete: async () => true,
            }),
        );
        expect(html).toContain("collection-header assets-library-hero");
        expect(html).toContain('aria-label="生成类型"');
        expect(css).not.toContain(".generation-history-page .assets-library-hero");
        expect(html).toContain('aria-label="生成结果操作"');
        expect(html).toContain('aria-label="下载 镜头一帧"');
        expect(html).toContain('aria-label="永久删除 镜头一帧"');
        expect(html).not.toContain('aria-label="移入回收站 镜头一帧"');
    });

    test("supports selecting history cards for batch actions", () => {
        const surfaceHtml = renderToStaticMarkup(
            createElement(GenerationHistorySurface, {
                assets: [unsavedHistoryAsset],
                generatedTotal: 1,
                generatedKindCounts: { image: 1 },
                libraryTotal: 0,
                onSelectPersonal: () => undefined,
                onSaveToLibrary: () => undefined,
                onDownload: () => undefined,
                onDelete: async () => true,
            }),
        );
        const batchHtml = renderToStaticMarkup(
            createElement(GenerationHistoryBatchBar, {
                count: 1,
                allSelected: false,
                onSelectAll: () => undefined,
                onSaveAll: () => undefined,
                onDownloadAll: () => undefined,
                onDeleteAll: () => undefined,
                onClear: () => undefined,
            }),
        );
        const batchAllSelectedMoreHtml = renderToStaticMarkup(
            createElement(GenerationHistoryBatchBar, {
                count: 2,
                allSelected: true,
                hasMore: true,
                onSelectAll: () => undefined,
                onSaveAll: () => undefined,
                onDownloadAll: () => undefined,
                onDeleteAll: () => undefined,
                onClear: () => undefined,
            }),
        );
        expect(surfaceHtml).toContain('aria-label="选择 镜头一帧"');
        expect(batchHtml).toContain('aria-label="生成历史批量操作"');
        expect(batchHtml).toContain("已选择 <strong>1</strong> 个素材");
        const selectAllIndex = batchHtml.indexOf("全选");
        const clearIndex = batchHtml.indexOf("取消选择");
        expect(selectAllIndex).toBeGreaterThanOrEqual(0);
        expect(selectAllIndex).toBeLessThan(clearIndex);
        expect(batchHtml).not.toContain("全选已加载");
        expect(batchAllSelectedMoreHtml).toMatch(/<button[^>]*disabled=""[^>]*>.*?全选已加载<\/button>/);
        expect(surfaceHtml).toContain('type="checkbox"');
    });

    test("supports saving generation history items into personal asset library", () => {
        const html = renderToStaticMarkup(
            createElement(GenerationHistorySurface, {
                assets: [unsavedHistoryAsset, savedHistoryAsset],
                generatedTotal: 2,
                generatedKindCounts: { image: 2 },
                libraryTotal: 1,
                onSelectPersonal: () => undefined,
                onSaveToLibrary: () => undefined,
                onDownload: () => undefined,
                onDelete: async () => true,
            }),
        );
        expect(html).toContain("存入资产库 镜头一帧");
        expect(html).toContain("已存资产库 已存镜头");
        expect(isWorkspaceGeneratedHistoryAsset({ kind: "image", source: "生成任务", metadata: { generationEffectKey: "eff-1" } })).toBe(true);
        expect(isWorkspacePersonalLibraryAsset({ kind: "image", source: "生成任务", metadata: { generationEffectKey: "eff-1" } })).toBe(false);
        expect(isWorkspacePersonalLibraryAsset({ kind: "image", source: "生成任务", metadata: { generationEffectKey: "eff-1", savedToLibrary: true } })).toBe(true);
    });
});
