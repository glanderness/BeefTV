import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { CornerDownRight, FolderPlus, MoreHorizontal, Plus, SlidersHorizontal, X } from "lucide-react";

import { Fragment, useEffect } from "react";

import { AppModal } from "@/components/ui/product/app-modal";
import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { l as pickLocale, useI18n } from "@/i18n";
import { AssetDrawer, AssetVideoPreview } from "@/components/assets/asset-detail-drawer";
import { CollectionHeader } from "@/components/layout/collection-header";
import { CollectionGrid, PaginationBar, WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceErrorState, WorkspaceLoadingState, WorkspaceState } from "@/components/layout/workspace-state";
import { ASSET_CATEGORY_OPTIONS } from "@/lib/asset-category";
import { cn } from "@/lib/utils";
import type { AssetFolder } from "@/services/api/workspace-data";
import { isWorkspaceGeneratedHistoryAsset, workspaceAssetProjectLabel } from "@/services/workspace-asset-read";
import type { AssetKind, EntityCategory } from "@/stores/use-asset-store";
import { historyDay, kindOptions } from "./assets-shared";
import { AssetCard, AssetsBatchBar, AssetsEmptyState } from "./assets-grid-cards";
import { AssetsSortMenu } from "./assets-sort-menu";
import { GenerationHistorySurface } from "./assets-generation-history";
import { AssetsLibraryModals } from "./assets-modals";
import { AssetsSourceSwitcher } from "./assets-source-switcher";
import { ExternalAssetSourceView } from "./external-asset-source-view";
import { LocalMountAssetsView } from "./local-mount-assets-view";
import { useAssetsPageController } from "./use-assets-page-controller";
import "@/styles/assets-reference-baseline.css";
import { Button } from "@/components/ui/base/buttons";
import { Input } from "@/components/ui/base/input";

export { AssetDrawer, AssetVideoPreview };

const BUILTIN_ASSET_CATEGORY_EN: Record<string, string> = {
    character: "Characters",
    environment: "Scenes",
    prop: "Props",
};

export function buildAssetsCreateMenuItems(
    onUpload: () => void,
    onNewFolder: () => void,
    onUploadModel: () => void = () => undefined,
    onImportArchive: () => void = () => undefined,
    onCreateEntity?: (category: EntityCategory) => void,
) {
    return [
        ...(onCreateEntity
            ? [
                  { key: "entity-character", label: pickLocale("新建角色卡", "New Character Card"), onClick: () => onCreateEntity("character") },
                  { key: "entity-environment", label: pickLocale("新建场景卡", "New Scene Card"), onClick: () => onCreateEntity("environment") },
                  { key: "entity-prop", label: pickLocale("新建道具卡", "New Prop Card"), onClick: () => onCreateEntity("prop") },
                  { type: "divider" as const },
              ]
            : []),
        { key: "image", label: pickLocale("上传资产", "Upload Media"), onClick: onUpload },
        { key: "model", label: pickLocale("上传 3D 模型", "Upload 3D Model"), onClick: onUploadModel },
        { key: "import", label: pickLocale("导入素材包", "Import Asset Pack"), onClick: onImportArchive },
        { key: "folder", label: pickLocale("新建分类", "New Category"), onClick: onNewFolder },
    ];
}

export default function AssetsPage() {
    const { isEn, l } = useI18n();
    const c = useAssetsPageController();
    const pendingResults = c.canonicalReads && c.assetPageQuery.isPlaceholderData;
    const results = useWorkspaceSwitchFade(
        `${c.sourceTab}:${c.kindFilter}:${c.folderFilter}:${c.projectFilter}:${c.sortOrder}:${c.page}`,
        { pending: pendingResults },
    );
    const groupByDay = c.sortOrder !== "name_asc";

    useEffect(() => {
        if (!import.meta.env?.DEV) return;
        // An ignored file can opt the shared local preview into an asset sample set.
        const loadPreview = import.meta.glob<{ loadAssetPreview: () => Promise<void> }>("/.local/asset-preview.ts")["/.local/asset-preview.ts"];
        void loadPreview?.().then(({ loadAssetPreview }) => loadAssetPreview()).catch((error) => {
            console.warn("本地资产样例加载失败", error);
        });
    }, []);

    const startCreateWithAsset = (asset: (typeof c.visibleAssets)[number]) => {
        const token = `@[asset:${asset.id}]`;
        const prompt =
            asset.kind === "entity"
                ? `请使用主体 ${token} 来创作：`
                : `请基于素材 ${token} 来创作：`;
        void c.navigate(`/?prompt=${encodeURIComponent(prompt)}`);
    };

    const startOrganizeWithAgent = () => {
        const ids = c.selectedAssets.map((asset) => asset.id);
        const prompt = `请使用 asset.organize 整理选中的 ${ids.length} 个素材，按内容归类到合适的文件夹，补充业务分类和标签。每批最多 50 个，仅处理以下素材 ID：${JSON.stringify(ids)}`;
        c.navigate(`/?prompt=${encodeURIComponent(prompt)}`);
    };

    const isEntityBuiltinFilter = c.kindFilter === "entity" && c.folderFilter.startsWith("builtin:") && c.projectFilter === "all";
    const activeSecondaryFilterLabel = (() => {
        const parts: string[] = [];
        if (c.folderFilter !== "all" && !isEntityBuiltinFilter) {
            if (c.folderFilter.startsWith("builtin:")) {
                const match = ASSET_CATEGORY_OPTIONS.find((item) => `builtin:${item.value}` === c.folderFilter);
                parts.push(match?.label || c.folderFilter.slice(8));
            } else if (c.folderFilter === "uncategorized") {
                parts.push("未分类");
            } else {
                const match = c.folders.find((folder) => folder.id === c.folderFilter);
                parts.push(match?.name || "文件夹筛选");
            }
        }
        if (c.projectFilter !== "all") {
            parts.push(`项目：${c.projectFilter}`);
        }
        return parts.join(" · ");
    })();
    const emptyFolder = !c.keyword.trim() && c.kindFilter === "all" && c.projectFilter === "all"
        ? c.folders.find((folder) => folder.id === c.folderFilter) : undefined;
    const navigateToMount = (mountId: string) => c.navigate(`/assets?tab=mount&mountId=${encodeURIComponent(mountId)}`);
    const navigateToExternalSource = (sourceId: string) => c.navigate(`/assets?tab=external&sourceId=${encodeURIComponent(sourceId)}`);

    if (c.sourceTab === "external" && c.activeExternalSourceId) {
        return (
            <ExternalAssetSourceView
                sourceId={c.activeExternalSourceId}
                generationHistoryCount={c.generationHistoryCount}
                libraryTotal={c.totalAssets}
                onSelectHistory={() => c.navigate("/assets?tab=history")}
                onSelectPersonal={() => c.navigate("/assets?tab=personal")}
                onSelectMount={navigateToMount}
                onSelectExternalSource={navigateToExternalSource}
            />
        );
    }

    if (c.sourceTab === "mount" && c.activeMountId) {
        return (
            <LocalMountAssetsView
                mountId={c.activeMountId}
                generationHistoryCount={c.generationHistoryCount}
                libraryTotal={c.totalAssets}
                onSelectHistory={() => c.navigate("/assets?tab=history")}
                onSelectPersonal={() => c.navigate("/assets?tab=personal")}
                onSelectMount={navigateToMount}
                onSelectExternalSource={navigateToExternalSource}
            />
        );
    }

    if (c.sourceTab === "history") {
        const localHistoryAssets = c.activeAssets;
        const localGenerated = localHistoryAssets.filter(isWorkspaceGeneratedHistoryAsset);
        const visibleHistoryAssets = c.canonicalReads ? c.historyAssets : localHistoryAssets;
        const generatedKindCounts = c.canonicalReads
            ? c.historyQuery.data?.generatedKindCounts || {}
            : localGenerated.reduce<Record<string, number>>((counts, asset) => {
                counts[asset.kind] = (counts[asset.kind] || 0) + 1;
                return counts;
            }, {});
        const generatedTotal = c.canonicalReads ? c.historyQuery.data?.generatedTotal ?? 0 : localGenerated.length;
        const firstPagePending = c.canonicalReads && c.historyPage === 1 && !c.historyQuery.data;
        return (
            <GenerationHistorySurface
                assets={firstPagePending ? [] : visibleHistoryAssets}
                initialState={firstPagePending && (c.historyQuery.isError
                    ? <WorkspaceErrorState compact title={l("生成历史读取失败", "Failed to load generation history")} description={l("请稍后重试。", "Please try again.")} actionLabel={l("重试", "Retry")} onRetry={() => void c.historyQuery.refetch()} />
                    : <WorkspaceLoadingState label={l("正在读取生成历史", "Loading generation history")} detail={l("按页读取已保存的素材。", "Fetching saved generations.")} />)}
                descending={c.historyDescending}
                onDescendingChange={(next) => { c.setHistoryDescending(next); c.setHistoryPage(1); }}
                generatedTotal={generatedTotal}
                generatedKindCounts={generatedKindCounts}
                libraryTotal={c.totalAssets}
                kind={c.canonicalReads ? c.historyKind : undefined}
                hasMore={c.canonicalReads ? Boolean(c.historyQuery.data?.canonicalHasMore ?? c.historyQuery.data?.hasMore ?? c.historyPage > 1) : false}
                loadingMore={c.canonicalReads && c.historyQuery.isFetching}
                loadMoreError={Boolean(c.canonicalReads && c.historyQuery.isError && c.historyPage > 1)}
                switchingKind={c.canonicalReads && c.historyPage === 1 && c.historyQuery.isPlaceholderData}
                onKindChange={c.canonicalReads ? (next) => {
                    c.setHistoryKind(next);
                    c.setHistoryPage(1);
                } : undefined}
                onLoadMore={c.canonicalReads ? () => {
                    if (c.historyQuery.isFetching) return;
                    if (c.historyQuery.isError) {
                        void c.historyQuery.refetch();
                        return;
                    }
                    if (c.historyQuery.isPlaceholderData) return;
                    c.setHistoryPage((current) => current + 1);
                } : undefined}
                onSelectPersonal={() => c.navigate("/assets?tab=personal")}
                onSelectMount={navigateToMount}
                onSelectExternalSource={navigateToExternalSource}
                saving={c.historySaving}
                onSaveToLibrary={c.saveHistoryAssetToLibrary}
                onRemoveFromLibrary={c.removeHistoryAssetsFromLibrary}
                onDownload={c.downloadImage}
                onDownloadBatch={c.downloadImagesBatch}
                onDelete={c.deleteHistoryAsset}
            />
        );
    }

    return (
        <>
            <input
                ref={c.assetUploadInputRef}
                type="file"
                accept="image/*,video/*,audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg"
                multiple
                className="hidden"
                onChange={(event) => {
                    const files = Array.from(event.currentTarget.files || []);
                    event.currentTarget.value = "";
                    if (!files.length) return;
                    void c.uploadFiles(files, c.folderFilter !== "all" && c.folderFilter !== "uncategorized" ? c.folderFilter : "");
                }}
            />
            <input
                ref={c.modelUploadInputRef}
                data-testid="assets-model-upload-input"
                type="file"
                accept=".glb,.gltf,model/gltf-binary,model/gltf+json"
                className="hidden"
                onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    void c.uploadModelFile(file);
                }}
            />
            <input
                ref={c.assetArchiveInputRef}
                data-testid="assets-archive-import-input"
                type="file"
                accept="application/zip,.zip"
                className="hidden"
                onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    void c.importAssetArchive(file);
                }}
            />
            <WorkspacePage grid className="library-page assets-library-page canvas-library-page collection-page">
                <CollectionHeader
                    className="assets-library-hero"
                    title={l("资产", "Assets")}
                    headerNavigation={
                        <AssetsSourceSwitcher
                            activeTab="personal"
                            generationHistoryCount={c.generationHistoryCount}
                            libraryTotal={c.totalAssets}
                            onSelectHistory={() => c.navigate("/assets?tab=history")}
                            onSelectPersonal={() => c.navigate("/assets?tab=personal")}
                            onSelectMount={navigateToMount}
                            onSelectExternalSource={navigateToExternalSource}
                        />
                    }
                    search={{ value: c.keyword, placeholder: l("搜索资产", "Search assets"), onChange: (value) => { c.setPage(1); c.setKeyword(value); } }}
                    actions={<>
                        <button
                            type="button"
                            className={cn("assets-header-compact-button assets-filter-toggle-button", (c.filtersOpen || c.hasSecondaryFilters) && "is-active")}
                            aria-label={l("筛选资产", "Filter assets")}
                            title={l("筛选资产", "Filter assets")}
                            aria-pressed={c.filtersOpen}
                            onClick={() => c.setFiltersOpen((open) => !open)}
                        >
                            <SlidersHorizontal className="size-4" />
                            {c.hasSecondaryFilters && !c.filtersOpen ? <span className="assets-filter-toggle-dot" aria-hidden="true" /> : null}
                        </button>
                        <AssetsSortMenu sort={c.sortOrder} onSortChange={(next) => { c.setSortOrder(next); c.setPage(1); }} />
                    </>}
                    createItems={buildAssetsCreateMenuItems(
                        () => c.assetUploadInputRef.current?.click(),
                        () => { c.setFolderParentId(""); c.setFolderName(""); c.setFolderEditor("new"); },
                        () => c.modelUploadInputRef.current?.click(),
                        () => c.assetArchiveInputRef.current?.click(),
                        (category) => c.openCreateEntity(category),
                    )}
                    navigationLabel={l("资产类型", "Asset types")}
                    tabs={kindOptions.map((option) => ({
                        ...option,
                        label: isEn
                            ? ({ all: "All", entity: "Subjects", image: "Images", video: "Videos", audio: "Audio", text: "Text" }[option.value] ?? option.label)
                            : option.label,
                        count: c.kindCounts.get(option.value) ?? 0,
                    }))}
                    value={c.kindFilter}
                    onChange={(value) => { c.setKindFilter(value as AssetKind | "all"); c.setPage(1); }}
                />

                <div className="collection-content assets-collection-content">
                    <div className={cn("assets-collection-layout", c.filtersOpen && "is-filters-open")}>
                        <aside className="assets-collection-filters" aria-label={l("素材分类", "Categories")} aria-hidden={!c.filtersOpen} inert={!c.filtersOpen}>
                            <div className="assets-collection-filter-scroll">
                                <section className="collection-filter-group assets-folder-filter">
                                    <div className="collection-folder-heading">
                                        <span className="collection-filter-label">{l("分类", "Categories")}</span>
                                        <button type="button" className="assets-folder-add" title={l("新建分类", "New Category")} aria-label={l("新建分类", "New Category")} onClick={() => { c.setFolderParentId(""); c.setFolderName(""); c.setFolderEditor("new"); }}><FolderPlus className="size-3.5" /></button>
                                    </div>
                                    <div className="collection-folder-list">
                                        <button type="button" aria-pressed={c.folderFilter === "all"} className={`assets-filter-item ${c.folderFilter === "all" ? "is-active" : ""}`} onClick={() => { c.setFolderFilter("all"); c.setPage(1); }}>
                                            <span className="assets-filter-item-label">{l("全部", "All")}</span><span className="assets-filter-count">{c.allFoldersCount}</span>
                                        </button>
                                        {ASSET_CATEGORY_OPTIONS.filter((item) => ["character", "environment", "prop"].includes(item.value)).map((item) => (
                                            <button key={item.value} type="button" aria-pressed={c.folderFilter === `builtin:${item.value}`} className={`assets-filter-item ${c.folderFilter === `builtin:${item.value}` ? "is-active" : ""}`} onClick={() => { c.setFolderFilter(`builtin:${item.value}`); c.setPage(1); }}>
                                                <span className="assets-filter-item-label">{isEn ? (BUILTIN_ASSET_CATEGORY_EN[item.value] ?? item.label) : item.label}</span><span className="assets-filter-count">{c.builtinFolderCounts[item.value] ?? 0}</span>
                                            </button>
                                        ))}
                                        {c.folderTree.map(({ folder, children }) => {
                                            return (
                                                <div key={folder.id} className="space-y-0.5">
                                                    <AssetFolderRow c={c} item={folder} />
                                                    {children.map((child) => <AssetFolderRow key={child.id} c={c} item={child} isChild />)}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </section>
                                {c.projectOptions.length ? (
                                    <section className="collection-filter-group assets-project-filter" aria-label={l("项目来源", "By Project")}>
                                        <span className="collection-filter-label">{l("项目来源", "By Project")}</span>
                                        <div className="collection-filter-options">
                                            <button type="button" aria-pressed={c.projectFilter === "all"} className={`assets-filter-item ${c.projectFilter === "all" ? "is-active" : ""}`} onClick={() => { c.setProjectFilter("all"); c.setPage(1); }}>
                                                <span className="assets-filter-item-label">{l("全部项目", "All Projects")}</span><span className="assets-filter-count">{c.allProjectsCount}</span>
                                            </button>
                                            {c.projectOptions.map((project) => {
                                                const count = c.remoteProjectCounts ? c.remoteProjectCounts[project] ?? 0 : c.activeAssets.filter((asset) => workspaceAssetProjectLabel(asset) === project).length;
                                                return <button key={project} type="button" aria-pressed={c.projectFilter === project} className={`assets-filter-item ${c.projectFilter === project ? "is-active" : ""}`} onClick={() => { c.setProjectFilter(project); c.setPage(1); }}><span className="assets-filter-item-label truncate">{project}</span><span className="assets-filter-count">{count}</span></button>;
                                            })}
                                        </div>
                                    </section>
                                ) : null}
                            </div>
                        </aside>
                        <section className="min-w-0">
                            {c.kindFilter === "entity" ? (
                                <div className="assets-entity-subfilters" role="group" aria-label={l("主体类型细分", "Subject categories")}>
                                    <button
                                        type="button"
                                        className={cn("assets-entity-subfilter-pill", c.folderFilter === "all" && "is-active")}
                                        aria-pressed={c.folderFilter === "all"}
                                        onClick={() => { c.setFolderFilter("all"); c.setPage(1); }}
                                    >
                                        <span>{l("全部主体", "All Subjects")}</span>
                                        <span className="assets-filter-count">{c.unfilteredEntityCount}</span>
                                    </button>
                                    {ASSET_CATEGORY_OPTIONS.filter((item) => ["character", "environment", "prop"].includes(item.value)).map((item) => {
                                        const filterKey = `builtin:${item.value}`;
                                        const active = c.folderFilter === filterKey;
                                        return (
                                            <button
                                                key={item.value}
                                                type="button"
                                                className={cn("assets-entity-subfilter-pill", active && "is-active")}
                                                aria-pressed={active}
                                                onClick={() => { c.setFolderFilter(filterKey); c.setPage(1); }}
                                            >
                                                <span>{isEn ? (BUILTIN_ASSET_CATEGORY_EN[item.value] ?? item.label) : item.label}</span>
                                                <span className="assets-filter-count">{c.builtinFolderCounts[item.value] ?? 0}</span>
                                            </button>
                                        );
                                    })}
                                    <button
                                        type="button"
                                        className="assets-entity-subfilter-create"
                                        onClick={() => c.openCreateEntity(c.folderFilter === "builtin:environment" ? "environment" : c.folderFilter === "builtin:prop" ? "prop" : "character")}
                                    >
                                        <Plus className="size-3.5" />
                                        <span>{c.folderFilter === "builtin:environment" ? l("新建场景卡", "New Scene") : c.folderFilter === "builtin:prop" ? l("新建道具卡", "New Prop") : l("新建角色卡", "New Character")}</span>
                                    </button>
                                </div>
                            ) : null}
                            {activeSecondaryFilterLabel && !c.filtersOpen ? (
                                <div className="assets-active-filter-row">
                                    <span className="assets-active-filter-chip">
                                        <span>{l(`已筛选：${activeSecondaryFilterLabel}`, `Filter: ${activeSecondaryFilterLabel}`)}</span>
                                        <button type="button" aria-label={l("清除筛选", "Clear filters")} onClick={c.clearSecondaryFilters}>
                                            <X className="size-3" />
                                            <span>{l("清除筛选", "Clear")}</span>
                                        </button>
                                    </span>
                                </div>
                            ) : null}
                            {c.selectedAssets.length ? (
                                <AssetsBatchBar
                                    count={c.selectedAssets.length}
                                    allSelected={c.allFilteredSelected}
                                    generatedSelectedCount={c.selectedAssets.filter(isWorkspaceGeneratedHistoryAsset).length}
                                    removingFromLibrary={c.historySaving}
                                    onSelectAll={() => c.setSelectedIds((current) => Array.from(new Set([...current, ...c.visibleAssetIds])))}
                                    onClear={() => c.setSelectedIds([])}
                                    onOrganizeWithAgent={startOrganizeWithAgent}
                                    onRemoveFromLibrary={() => void c.removeHistoryAssetsFromLibrary(c.selectedAssets)}
                                    onExport={() => void c.exportSelectedAssets()}
                                    onDelete={() => c.setBatchDeleteOpen(true)}
                                    folderOptions={c.folderSelectOptions}
                                    onMoveToFolder={(folderId) => void c.moveSelectedAssetsToFolder(c.selectedAssets.map((asset) => asset.id), folderId)}
                                />
                            ) : null}
                            <div ref={results} className="assets-category-results" aria-busy={pendingResults} inert={pendingResults}>
                                {c.canonicalReads && c.assetPageQuery.isError ? (
                                    <WorkspaceErrorState compact title={l("素材读取失败", "Failed to load assets")} description={l("请稍后重试。", "Please try again.")} actionLabel={l("重试", "Retry")} onRetry={() => void c.assetPageQuery.refetch()} />
                                ) : c.canonicalReads && !c.remoteReady ? (
                                    <WorkspaceLoadingState label={l("正在读取素材", "Loading assets")} detail={l("正在加载已保存的素材。", "Fetching saved media assets.")} />
                                ) : c.libraryEmpty ? (
                                    <AssetsEmptyState
                                        onImport={() => c.assetUploadInputRef.current?.click()}
                                        onCreateEntity={() => c.openCreateEntity("character")}
                                    />
                                ) : (
                                    <>
                                        {c.visibleAssets.length === 0 ? (
                                            <WorkspaceState icon={null} compact title={emptyFolder ? l("这个分类还没有素材", "No assets in this category yet") : l("没有匹配的素材", "No matching assets")}
                                                description={emptyFolder ? l("可直接上传素材，或从全部素材中选择并移动到这里。", "Upload files here or move existing assets into this category.") : l("试试其他关键词或分类。", "Try another keyword or category.")}
                                                action={<Button onClick={() => { c.setKeyword(""); c.setKindFilter("all"); c.clearSecondaryFilters(); }}>{l("查看全部素材", "Show All Assets")}</Button>}
                                            />
                                        ) : (
                                            <CollectionGrid className={cn("assets-personal-grid", !groupByDay && "show-names")}>
                                                {c.visibleAssets.map((asset, index, assets) => {
                                                    const day = groupByDay && historyDay(asset.updatedAt);
                                                    return (
                                                        <Fragment key={asset.id}>
                                                            {day && (!index || day !== historyDay(assets[index - 1].updatedAt)) && <h2 className="assets-personal-day">{day}</h2>}
                                                            <AssetCard
                                                                asset={asset}
                                                                selected={c.selectedIds.includes(asset.id)}
                                                                deleting={c.deletingAsset?.id === asset.id}
                                                                deletePending={c.deletePending}
                                                                onSelect={(selected) => c.setSelectedIds((current) => (selected ? [...new Set([...current, asset.id])] : current.filter((id) => id !== asset.id)))}
                                                                onOpen={() => c.openAssetDetail(asset)}
                                                                onCreateWithAsset={startCreateWithAsset}
                                                                onRename={(title) => c.renameAsset(asset, title)}
                                                                onCopy={c.copyAssetText}
                                                                onDownload={c.downloadImage}
                                                                onDelete={() => c.setDeletingAsset(asset)}
                                                                onRemoveFromLibrary={(target) => void c.removeHistoryAssetsFromLibrary([target])}
                                                                onConfirmDelete={c.confirmDelete}
                                                                onCancelDelete={() => c.setDeletingAsset(null)}
                                                                folderOptions={c.folderSelectOptions}
                                                                onMoveToFolder={(folderId) => void c.moveSelectedAssetsToFolder([asset.id], folderId)}
                                                            />
                                                        </Fragment>
                                                    );
                                                })}
                                            </CollectionGrid>
                                        )}
                                        <PaginationBar
                                            current={c.page}
                                            pageSize={c.pageSize}
                                            total={c.traversalTotal}
                                            pageSizeOptions={[40, 80, 120]}
                                            onChange={(nextPage, nextPageSize) => {
                                                c.setPage(nextPageSize !== c.pageSize ? 1 : nextPage);
                                                c.setPageSize(nextPageSize);
                                            }}
                                        />
                                    </>
                                )}
                            </div>
                        </section>
                    </div>
                </div>
            </WorkspacePage>

            <AppModal
                variant="confirm"
                title="删除分类"
                open={Boolean(c.folderToDelete)}
                confirmLoading={c.removingFolder}
                cancelButtonProps={{ disabled: c.removingFolder }}
                okButtonProps={{ danger: true }}
                okText="删除分类"
                cancelText="取消"
                onCancel={() => { if (!c.removingFolder) c.setFolderDeleteConfirmId(null); }}
                onOk={() => { if (c.folderToDelete) void c.removeFolder(c.folderToDelete); }}
            >
                确认删除「{c.folderToDelete?.name}」{c.folderToDelete && c.folders.some((folder) => folder.parentId === c.folderToDelete?.id) && "及其子分类"}？其中的素材会移至未分类。
            </AppModal>
            <AssetsLibraryModals
                previewAsset={c.previewAsset}
                onClosePreview={() => c.setPreviewAsset(null)}
                onDownloadAsset={c.downloadImage}
                onCreateWithAsset={startCreateWithAsset}
                entityModal={c.entityModal}
                initialFolderId={c.folderFilter}
                onCloseEntityModal={() => c.setEntityModal(null)}
                folderEditor={c.folderEditor}
                folderSaving={c.folderSaving}
                folderName={c.folderName}
                folderParentId={c.folderParentId}
                rootFolders={c.rootFolders}
                onFolderNameChange={c.setFolderName}
                onFolderParentIdChange={c.setFolderParentId}
                onCancelFolder={() => { c.setFolderEditor(null); c.setFolderName(""); c.setFolderParentId(""); }}
                onSaveFolder={c.saveFolder}
                batchDeleteOpen={c.batchDeleteOpen}
                deletePending={c.deletePending}
                deleteInFlight={c.deleteInFlight}
                selectedAssetsCount={c.selectedAssets.length}
                includesHistory={c.selectedAssets.some(isWorkspaceGeneratedHistoryAsset)}
                onCancelBatchDelete={() => c.setBatchDeleteOpen(false)}
                onConfirmBatchDelete={c.confirmBatchDelete}
                singleDeleteAsset={c.deletingAsset && isWorkspaceGeneratedHistoryAsset(c.deletingAsset) ? c.deletingAsset : null}
                onCancelSingleDelete={() => c.setDeletingAsset(null)}
                onConfirmSingleDelete={c.confirmDelete}
            />
        </>
    );
}

function AssetFolderRow({ c, item, isChild = false }: {
    c: ReturnType<typeof useAssetsPageController>;
    item: AssetFolder;
    isChild?: boolean;
}) {
    const menu: MenuProps = {
        items: [
            ...(!isChild ? [{ key: "new-child", label: "新建子分类" }] : []),
            { key: "rename", label: "重命名" },
            { type: "divider" },
            { key: "delete", label: "删除", danger: true },
        ],
        onClick: ({ key }) => {
            if (key === "new-child") {
                c.setFolderParentId(item.id);
                c.setFolderName("");
                c.setFolderEditor("new");
                return;
            }
            if (key === "rename") {
                c.setFolderName(item.name);
                c.setFolderEditor(item);
                return;
            }
            c.setFolderEditor(null);
            c.setFolderDeleteConfirmId(item.id);
        },
    };
    const editing = c.folderEditor !== "new" && c.folderEditor?.id === item.id;
    return (
        <div className={cn("assets-folder-row", isChild && "pl-4")}>
            {editing ? (
                <Input
                    autoFocus
                    size="sm"
                    className="assets-folder-inline-input"
                    value={c.folderName}
                    maxLength={40}
                    disabled={c.folderSaving}
                    aria-label={`重命名分类 ${item.name}`}
                    onChange={(event) => c.setFolderName(event.target.value)}
                    onPressEnter={(event) => { if (!event.nativeEvent.isComposing) void c.saveFolder(); }}
                    onBlur={() => {
                        if (c.skipFolderBlurSave.current) {
                            c.skipFolderBlurSave.current = false;
                            return;
                        }
                        void c.saveFolder();
                    }}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") {
                            c.skipFolderBlurSave.current = true;
                            c.setFolderEditor(null);
                            c.setFolderName("");
                            window.setTimeout(() => { c.skipFolderBlurSave.current = false; }, 0);
                        }
                    }}
                />
            ) : (
                <>
                    <Dropdown trigger={["contextMenu"]} menu={menu}>
                        <button type="button" aria-pressed={c.folderFilter === item.id} className={`assets-filter-item min-w-0 flex-1 ${c.folderFilter === item.id ? "is-active" : ""}`} onClick={() => { c.setFolderFilter(item.id); c.setPage(1); }}>
                            <span className="assets-filter-item-label inline-flex min-w-0 items-center gap-1 truncate">
                                {isChild ? <CornerDownRight className="size-3 shrink-0 opacity-50" aria-hidden="true" /> : null}
                                <span className="truncate">{item.name}</span>
                            </span>
                            <span className="assets-filter-count">{c.folderCountFor(item.id)}</span>
                        </button>
                    </Dropdown>
                    <Dropdown trigger={["click"]} menu={menu} autoFocus>
                        <button type="button" className="assets-folder-more" aria-label={`管理分类 ${item.name}`} aria-haspopup="menu">
                            <MoreHorizontal className="size-4" />
                        </button>
                    </Dropdown>
                </>
            )}
        </div>
    );
}
