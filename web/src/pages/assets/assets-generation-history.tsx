import { useRef, useState } from "react";
import { AppModal } from "@/components/ui/product/app-modal";
import { Check, CheckCheck, Download, FolderMinus, FolderPlus } from "lucide-react";

import { AssetMediaPreview } from "@/components/asset-media-preview";
import { AssetMediaDialog, formatAssetClock } from "@/components/assets/asset-detail-drawer";
import { CollectionHeader } from "@/components/layout/collection-header";
import { WorkspacePage } from "@/components/layout/workspace-page";
import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { AssetAudioCover } from "./asset-audio-cover";
import { AssetEmptyLayout } from "./assets-grid-cards";
import { useCanvasBatchDownloadPending } from "@/lib/canvas/canvas-batch-download";
import { cn } from "@/lib/utils";
import { isWorkspaceGeneratedHistoryAsset, isWorkspacePersonalLibraryAsset } from "@/services/workspace-asset-read";
import { AssetsSourceSwitcher } from "./assets-source-switcher";
import { AssetCardAction, AssetCardDelete, AssetCardSelect } from "./asset-card-controls";
import { AssetsSortMenu } from "./assets-sort-menu";
import { AssetsSelectionToolbar } from "./assets-selection-toolbar";
import { historyDay, type GenerationHistoryKind, type LibraryAsset } from "./assets-shared";

const deleteNote = "仍被画布或任务引用的文件会保留，其余文件将同步清理。";

export function GenerationHistorySurface({
    assets,
    initialState,
    descending,
    onDescendingChange,
    generatedTotal,
    generatedKindCounts,
    libraryTotal,
    kind,
    hasMore = false,
    loadingMore = false,
    switchingKind = false,
    loadMoreError = false,
    onKindChange,
    onLoadMore,
    onSelectPersonal,
    onSelectMount,
    onSelectExternalSource,
    onSaveToLibrary,
    onRemoveFromLibrary,
    saving = false,
    onDownload,
    onDownloadBatch,
    onDelete,
}: {
    assets: LibraryAsset[];
    initialState?: React.ReactNode;
    descending?: boolean;
    onDescendingChange?: (next: boolean) => void;
    generatedTotal: number;
    generatedKindCounts: Record<string, number>;
    libraryTotal: number;
    kind?: GenerationHistoryKind;
    hasMore?: boolean;
    loadingMore?: boolean;
    switchingKind?: boolean;
    loadMoreError?: boolean;
    onKindChange?: (kind: GenerationHistoryKind) => void;
    onLoadMore?: () => void;
    onSelectPersonal: () => void;
    onSelectMount?: (mountId: string) => void;
    onSelectExternalSource?: (sourceId: string) => void;
    saving?: boolean;
    onSaveToLibrary: (assets: LibraryAsset[]) => Promise<void> | void;
    onRemoveFromLibrary?: (assets: LibraryAsset[]) => Promise<void> | void;
    onDownload: (asset: LibraryAsset) => void;
    onDownloadBatch?: (assets: LibraryAsset[]) => void;
    onDelete: (asset: LibraryAsset) => Promise<boolean | undefined>;
}) {
    const [localKind, setLocalKind] = useState<GenerationHistoryKind>("all");
    const [localDescending, setLocalDescending] = useState(true);
    const sortDescending = descending ?? localDescending;
    const setSortDescending = onDescendingChange ?? setLocalDescending;
    const [previewAsset, setPreviewAsset] = useState<LibraryAsset | null>(null);
    const [selectedHistoryIds, setSelectedHistoryIds] = useState<Set<string>>(new Set());
    const [deleteTarget, setDeleteTarget] = useState<{ mode: "single" | "batch"; assets: LibraryAsset[] } | null>(null);
    const pendingDelete = deleteTarget?.assets ?? [];
    const singleDeleteId = deleteTarget?.mode === "single" ? pendingDelete[0]?.id : undefined;
    const [deleting, setDeleting] = useState(false);
    const batchDownloading = useCanvasBatchDownloadPending();
    const deleteInFlight = useRef(false);
    const confirmHistoryDelete = async () => {
        if (deleteInFlight.current || !pendingDelete.length) return;
        deleteInFlight.current = true;
        setDeleting(true);
        try {
            for (const asset of pendingDelete) {
                if (!await onDelete(asset)) continue;
                setDeleteTarget((current) => {
                    if (!current) return null;
                    const remaining = current.assets.filter((item) => item.id !== asset.id);
                    return remaining.length ? { ...current, assets: remaining } : null;
                });
                setSelectedHistoryIds((current) => {
                    const next = new Set(current);
                    next.delete(asset.id);
                    return next;
                });
                setPreviewAsset((current) => current?.id === asset.id ? null : current);
            }
        } finally {
            deleteInFlight.current = false;
            setDeleting(false);
        }
    };
    const activeType = kind ?? localKind;
    const results = useWorkspaceSwitchFade(`${activeType}:${sortDescending}`, { pending: switchingKind, enter: true });
    const setActiveType = onKindChange ?? setLocalKind;
    const historyAssets = assets
        .filter(isWorkspaceGeneratedHistoryAsset)
        .sort((left, right) => {
            const delta = new Date(left.updatedAt).getTime() - new Date(right.updatedAt).getTime();
            return sortDescending ? -delta : delta;
        });
    const counts = {
        all: generatedTotal,
        image: generatedKindCounts.image || 0,
        video: generatedKindCounts.video || 0,
        audio: generatedKindCounts.audio || 0,
    };
    const typeTabs: Array<[GenerationHistoryKind, string, number]> = [["all", "全部", counts.all], ["image", "图片", counts.image], ["video", "视频", counts.video], ["audio", "音频", counts.audio]];
    const typeFilteredHistory = kind != null ? historyAssets : (activeType === "all" ? historyAssets : historyAssets.filter((asset) => asset.kind === activeType));
    const visibleHistoryAssets = typeFilteredHistory;
    const visibleGroups = [...new Set(visibleHistoryAssets.map((asset) => historyDay(asset.updatedAt)))];
    const preview = visibleHistoryAssets.find((item) => item.id === previewAsset?.id) ?? previewAsset;
    const savedPreview = preview && isWorkspacePersonalLibraryAsset(preview);
    const selectedHistoryAssets = visibleHistoryAssets.filter((asset) => selectedHistoryIds.has(asset.id));
    const allHistorySelected = visibleHistoryAssets.length > 0 && selectedHistoryAssets.length === visibleHistoryAssets.length;
    const toggleHistorySelection = (assetId: string) => setSelectedHistoryIds((current) => {
        const next = new Set(current);
        if (next.has(assetId)) next.delete(assetId); else next.add(assetId);
        return next;
    });
    const selectAllHistory = () => setSelectedHistoryIds(new Set(visibleHistoryAssets.map((asset) => asset.id)));
    const clearHistorySelection = () => setSelectedHistoryIds(new Set());
    return (
        <>
            <WorkspacePage grid className="library-page assets-library-page canvas-library-page collection-page generation-history-page">
                <CollectionHeader<GenerationHistoryKind>
                    className="assets-library-hero"
                    title="资产"
                    headerNavigation={
                        <AssetsSourceSwitcher
                            activeTab="history"
                            generationHistoryCount={counts.all}
                            libraryTotal={libraryTotal}
                            onSelectHistory={() => undefined}
                            onSelectPersonal={onSelectPersonal}
                            onSelectMount={(mountId) => onSelectMount?.(mountId)}
                            onSelectExternalSource={onSelectExternalSource}
                        />
                    }
                    actions={
                        <AssetsSortMenu
                            timeOnly
                            sort={sortDescending ? "updated_desc" : "updated_asc"}
                            onSortChange={(sort) => {
                                if (sortDescending === (sort === "updated_desc")) return;
                                clearHistorySelection();
                                setSortDescending(sort === "updated_desc");
                            }}
                        />
                    }
                    tabs={typeTabs.map(([value, label, count]) => ({ value, label, count }))}
                    value={activeType}
                    onChange={(next) => { if (next !== activeType) { clearHistorySelection(); setActiveType(next); } }}
                    navigationLabel="生成类型"
                />
                <div
                    ref={results}
                    className={visibleGroups.length ? "generation-history-content" : "collection-content assets-collection-content"}
                    aria-busy={switchingKind}
                    inert={switchingKind}
                >
                    {selectedHistoryAssets.length ? (
                        <GenerationHistoryBatchBar
                            count={selectedHistoryAssets.length}
                            allSelected={allHistorySelected}
                            hasMore={hasMore}
                            saving={saving}
                            downloading={batchDownloading}
                            allSaved={selectedHistoryAssets.every(isWorkspacePersonalLibraryAsset)}
                            onSelectAll={selectAllHistory}
                            onSaveAll={() => void onSaveToLibrary(selectedHistoryAssets)}
                            onRemoveAll={onRemoveFromLibrary ? () => void onRemoveFromLibrary(selectedHistoryAssets) : undefined}
                            onDownloadAll={() => {
                                if (batchDownloading) return;
                                if (onDownloadBatch) {
                                    onDownloadBatch(selectedHistoryAssets);
                                    return;
                                }
                                if (selectedHistoryAssets.length === 1) {
                                    onDownload(selectedHistoryAssets[0]);
                                }
                            }}
                            onDeleteAll={() => !deleteInFlight.current && setDeleteTarget({ mode: "batch", assets: selectedHistoryAssets })}
                            onClear={clearHistorySelection}
                        />
                    ) : null}
                    {initialState || (visibleGroups.length ? visibleGroups.map((date) => (
                        <section key={date} className="generation-history-group">
                            <h2>{date}</h2>
                            <div className="generation-history-grid">
                                {visibleHistoryAssets.filter((asset) => historyDay(asset.updatedAt) === date).map((asset) => {
                                    const savedToLibrary = isWorkspacePersonalLibraryAsset(asset);
                                    const clock = asset.kind === "video" || asset.kind === "audio" ? formatAssetClock(asset.data.durationMs) : null;
                                    return (
                                        <article
                                            key={asset.id}
                                            className={cn("generation-history-card", singleDeleteId === asset.id && "has-open-menu")}
                                            title={asset.kind === "video" ? undefined : asset.title}
                                            aria-label={`查看生成结果：${asset.title}`}
                                            role="button"
                                            tabIndex={0}
                                            onClick={() => setPreviewAsset(asset)}
                                            onKeyDown={(event) => {
                                                if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
                                                event.preventDefault();
                                                setPreviewAsset(asset);
                                            }}
                                        >
                                            <div className="generation-history-thumb">
                                                {asset.kind === "audio" && (asset.data.url || asset.data.storageKey) ? (
                                                    <AssetAudioCover asset={asset} />
                                                ) : (
                                                    <AssetMediaPreview asset={asset} alt={asset.title} className="size-full object-cover" hoverPlayDelayMs={250} fallback={<GenerationHistoryFallback asset={asset} />} />
                                                )}
                                                {clock && <span className="asset-duration-badge is-top-left">{clock}</span>}
                                                <AssetCardSelect title={asset.title} selected={selectedHistoryIds.has(asset.id)} onSelect={() => toggleHistorySelection(asset.id)} />
                                                <div className="asset-hover-actions" role="group" aria-label="生成结果操作" onClick={(event) => event.stopPropagation()}>
                                                    <AssetCardAction
                                                        className={savedToLibrary ? "is-saved" : undefined}
                                                        disabled={saving || (savedToLibrary && !onRemoveFromLibrary)}
                                                        aria-pressed={savedToLibrary}
                                                        aria-label={`${savedToLibrary ? (onRemoveFromLibrary ? "移出资产库" : "已存资产库") : "存入资产库"} ${asset.title}`}
                                                        hint={savedToLibrary ? (onRemoveFromLibrary ? "已存资产库（点击移出）" : "已存资产库") : "存入资产库"}
                                                        onClick={() => void (savedToLibrary ? onRemoveFromLibrary?.([asset]) : onSaveToLibrary([asset]))}
                                                    >
                                                        {savedToLibrary ? <Check className="size-4" /> : <FolderPlus className="size-4" />}
                                                        <span className="sr-only">{savedToLibrary ? (onRemoveFromLibrary ? "移出资产库" : "已存资产库") : "存入资产库"}</span>
                                                    </AssetCardAction>
                                                    <AssetCardAction aria-label={`下载 ${asset.title}`} hint="下载" onClick={() => onDownload(asset)}><Download className="size-4" /></AssetCardAction>
                                                    <AssetCardDelete
                                                        title={asset.title}
                                                        note={savedToLibrary ? "个人资产库中的同一素材也会被删除。" + deleteNote : deleteNote}
                                                        open={singleDeleteId === asset.id}
                                                        pending={deleting}
                                                        onOpenChange={(open) => {
                                                            if (open) setDeleteTarget({ mode: "single", assets: [asset] });
                                                            else if (singleDeleteId === asset.id) setDeleteTarget(null);
                                                        }}
                                                        onConfirm={confirmHistoryDelete}
                                                    />
                                                </div>
                                            </div>
                                        </article>
                                    );
                                })}
                            </div>
                        </section>
                    )) : (
                        <AssetEmptyLayout title={generatedTotal ? "没有匹配的生成结果" : "暂无生成历史"}>
                            <span className="assets-empty-secondary text-center">
                                {generatedTotal ? "切换类型后再试。" : "本地生成结果会自动出现在这里。"}
                            </span>
                        </AssetEmptyLayout>
                    ))}
                    {visibleGroups.length ? (
                        hasMore ? (
                            <div className="generation-history-more">
                                <button type="button" onClick={onLoadMore} disabled={loadingMore || !onLoadMore}>
                                    {loadingMore ? "正在加载" : loadMoreError ? "加载失败，点击重试" : "加载更多"}
                                </button>
                            </div>
                        ) : (
                            <p className="generation-history-end">没有更多了</p>
                        )
                    ) : null}
                </div>
            </WorkspacePage>
            <AppModal
                variant="confirm"
                title="永久删除生成素材"
                open={deleteTarget?.mode === "batch"}
                onCancel={() => { if (!deleteInFlight.current) setDeleteTarget(null); }}
                onOk={() => void confirmHistoryDelete()}
                confirmLoading={deleting}
                closable={!deleting}
                cancelButtonProps={{ disabled: deleting }}
                okButtonProps={{ danger: true }}
                okText="永久删除"
                cancelText="取消"
            >
                {pendingDelete.length === 1 ? `删除「${pendingDelete[0].title}」后将无法恢复。` : `删除已选择的 ${pendingDelete.length} 个素材后将无法恢复。`}{pendingDelete.some(isWorkspacePersonalLibraryAsset) && "已存入个人资产库的素材也会同步删除。"}{deleteNote}
            </AppModal>
            <AssetMediaDialog asset={preview} onClose={() => setPreviewAsset(null)} onDownload={onDownload}>
                {preview && <button
                    type="button"
                    className={savedPreview && onRemoveFromLibrary ? "is-secondary" : undefined}
                    title={savedPreview && onRemoveFromLibrary ? "移出后仍保留在生成历史，不会删除原图" : undefined}
                    disabled={saving || (Boolean(savedPreview) && !onRemoveFromLibrary)}
                    onClick={() => void (savedPreview ? onRemoveFromLibrary?.([preview]) : onSaveToLibrary([preview]))}
                >
                    {savedPreview ? (onRemoveFromLibrary ? "移出资产库" : "已存入资产库") : "存入资产库"}
                    {savedPreview ? (onRemoveFromLibrary ? <FolderMinus size={16} /> : <Check size={16} />) : <FolderPlus size={16} />}
                </button>}
            </AssetMediaDialog>
        </>
    );
}

export function GenerationHistoryBatchBar({
    count,
    allSelected,
    hasMore = false,
    onSelectAll,
    onSaveAll,
    onRemoveAll,
    saving = false,
    downloading = false,
    allSaved = false,
    onDownloadAll,
    onDeleteAll,
    onClear,
}: {
    count: number;
    allSelected: boolean;
    hasMore?: boolean;
    onSelectAll: () => void;
    onSaveAll: () => void;
    onRemoveAll?: () => void;
    saving?: boolean;
    downloading?: boolean;
    allSaved?: boolean;
    onDownloadAll: () => void;
    onDeleteAll: () => void;
    onClear: () => void;
}) {
    const canRemoveAll = allSaved && Boolean(onRemoveAll);
    const selectAllLabel = hasMore ? "全选已加载" : "全选";
    const selectAllTitle = hasMore ? "仅选中当前已加载的生成记录，不含尚未加载的条目" : "选中当前全部生成记录";
    return (
        <AssetsSelectionToolbar
            label="生成历史批量操作"
            count={count}
            onClear={onClear}
            onDelete={onDeleteAll}
            selectionAction={
                <button type="button" disabled={allSelected} title={selectAllTitle} onClick={onSelectAll}>
                    <CheckCheck size={14} aria-hidden="true" />
                    {selectAllLabel}
                </button>
            }
        >
            <button
                type="button"
                className="assets-batch-primary"
                disabled={saving || (allSaved && !canRemoveAll)}
                onClick={canRemoveAll ? onRemoveAll : onSaveAll}
            >
                {canRemoveAll ? <FolderMinus size={14} aria-hidden="true" /> : <FolderPlus size={14} aria-hidden="true" />}
                {saving ? (canRemoveAll ? "正在移出…" : "正在存入…") : canRemoveAll ? "移出资产库" : allSaved ? "已存入资产库" : "存入资产库"}
            </button>
            <button type="button" disabled={downloading} onClick={onDownloadAll}>
                <Download size={14} aria-hidden="true" />
                {downloading ? "正在下载…" : "下载"}
            </button>
        </AssetsSelectionToolbar>
    );
}

function GenerationHistoryFallback({ asset }: { asset: LibraryAsset }) {
    const kind = asset.kind === "video" ? "视频" : asset.kind === "audio" ? "音频" : "图片";
    const taskId = typeof asset.metadata?.taskId === "string" ? asset.metadata.taskId : "任务记录存在";
    return <div className="generation-history-missing-preview"><strong>生成{kind}暂不可用</strong><span>{taskId}</span><small>原始生成资源未找到或已失效</small></div>;
}
