import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { useRef, useState, type ReactNode } from "react";

import { Box, CheckCheck, ChevronDown, Copy, Download, FileText, FileX2, FolderMinus, FolderOpen, FolderX, Lock, MapPin, MoreHorizontal, Package, PencilLine, ShieldCheck, Sparkles, Trash2, UserRound, Volume2 } from "lucide-react";

import { AssetMediaPreview } from "@/components/asset-media-preview";
import { AssetLibraryCard, AssetLibraryCardMedia } from "@/components/assets/asset-library-card";
import { formatAssetClock } from "@/components/assets/asset-detail-drawer";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { entityCardCover, entityCardHasVoice, entityCardIsLocked, entityCardIsProjectExclusive, entityCardRepresentations, entityCategoryLabel, normalizeEntityCategory } from "@/lib/entity-card";
import { assetSupportsTransparency } from "@/lib/media-transparency";
import { preloadWorkspaceRoute } from "@/lib/workspace-route-modules";
import { isWorkspaceGeneratedHistoryAsset } from "@/services/workspace-asset-read";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import type { Asset, AssetKind } from "@/stores/use-asset-store";
import { AssetAudioCover } from "./asset-audio-cover";
import { AssetCardAction, AssetCardDelete, AssetCardSelect } from "./asset-card-controls";
import { AssetsSelectionToolbar } from "./assets-selection-toolbar";
import { assetKindIcons, formatAssetTime, type LibraryAsset } from "./assets-shared";
import { l as pickLocale, useI18n } from "@/i18n";

export function buildAssetCardMenuItems({
    asset,
    folderOptions,
    pluginItemActions,
    onEditEntity,
    onStartRename,
    onCopy,
    onDownload,
    onMoveToFolder,
    onHardDelete,
}: {
    asset: LibraryAsset;
    folderOptions: Array<{ label: string; value: string }>;
    pluginItemActions: Array<{ entryId: string; payload: { icon?: React.ReactNode; label: string; onSelect: (asset: Asset) => unknown } }>;
    onEditEntity?: () => void;
    onStartRename: () => void;
    onCopy: (asset: LibraryAsset) => void;
    onDownload: (asset: LibraryAsset) => void;
    onMoveToFolder: (folderId: string) => void;
    onHardDelete?: () => void;
}): NonNullable<MenuProps["items"]> {
    return [
        ...(asset.kind === "entity" && onEditEntity ? [{ key: "edit-entity", icon: <UserRound className="size-3.5" />, label: pickLocale("编辑主体卡", "Edit Entity Card"), onClick: onEditEntity }] : []),
        { key: "rename", icon: <PencilLine className="size-3.5" />, label: pickLocale("重命名", "Rename"), onClick: onStartRename },
        ...(asset.kind === "text" ? [{ key: "copy", icon: <Copy className="size-3.5" />, label: pickLocale("复制文本", "Copy Text"), onClick: () => void onCopy(asset) }] : []),
        ...(asset.kind === "image" || asset.kind === "video" || asset.kind === "audio" || asset.kind === "model" ? [{ key: "download", icon: <Download className="size-3.5" />, label: pickLocale("下载", "Download"), onClick: () => onDownload(asset) }] : []),
        { key: "move", icon: <FolderOpen className="size-3.5" />, label: pickLocale("移动到分类", "Move to Category"), children: folderOptions.map((folder) => ({ key: folder.value || "uncategorized", label: folder.label, onClick: () => onMoveToFolder(folder.value) })) },
        ...pluginItemActions.map((entry) => ({ key: `plugin:${entry.entryId}`, icon: entry.payload.icon, label: entry.payload.label, onClick: () => void entry.payload.onSelect(asset as Asset) })),
        ...(onHardDelete ? [
            { type: "divider" as const },
            { key: "hard-delete", icon: <Trash2 className="size-3.5" />, label: pickLocale("彻底删除（含生成历史）", "Delete Permanently (with history)"), danger: true, onClick: onHardDelete },
        ] : []),
    ];
}

export function AssetCard({
    asset,
    selected,
    deleting,
    deletePending,
    onSelect,
    onOpen,
    onCreateWithAsset,
    onRename,
    onCopy,
    onDownload,
    onDelete,
    onRemoveFromLibrary,
    onConfirmDelete,
    onCancelDelete,
    folderOptions,
    onMoveToFolder,
}: {
    asset: LibraryAsset;
    selected: boolean;
    deleting: boolean;
    deletePending: boolean;
    onSelect: (selected: boolean) => void;
    onOpen: () => void;
    onCreateWithAsset: (asset: LibraryAsset) => void;
    onRename: (title: string) => Promise<void>;
    onCopy: (asset: LibraryAsset) => void;
    onDownload: (asset: LibraryAsset) => void;
    onDelete: () => void;
    onRemoveFromLibrary?: (asset: LibraryAsset) => void;
    onConfirmDelete: () => Promise<void>;
    onCancelDelete: () => void;
    folderOptions: Array<{ label: string; value: string }>;
    onMoveToFolder: (folderId: string) => void;
}) {
    const [menuOpen, setMenuOpen] = useState(false);
    const [renaming, setRenaming] = useState(false);
    const [renameDraft, setRenameDraft] = useState(asset.title);
    const renameInFlight = useRef(false);
    const finishRename = async () => {
        if (renameInFlight.current) return;
        if (!renameDraft.trim()) { setRenameDraft(asset.title); setRenaming(false); return; }
        renameInFlight.current = true;
        try { await onRename(renameDraft); setRenaming(false); }
        catch { setRenameDraft(asset.title); }
        finally { renameInFlight.current = false; }
    };
    const pluginItemActions = usePluginSlot("assets.itemActions").filter((entry) => {
        if (typeof entry.payload.applicable === "function") return entry.payload.applicable(asset as Asset);
        if (typeof entry.payload.when === "function") return entry.payload.when({ asset: asset as Asset });
        return true;
    });
    const isGeneratedAsset = isWorkspaceGeneratedHistoryAsset(asset);
    const canRemoveOnly = isGeneratedAsset && Boolean(onRemoveFromLibrary);
    const menuItems: MenuProps["items"] = buildAssetCardMenuItems({
        asset,
        folderOptions,
        pluginItemActions,
        onEditEntity: asset.kind === "entity" ? onOpen : undefined,
        onStartRename: () => { setRenameDraft(asset.title); setRenaming(true); },
        onCopy,
        onDownload,
        onMoveToFolder,
        onHardDelete: canRemoveOnly ? onDelete : undefined,
    });
    return (
        <AssetLibraryCard selected={selected} className={menuOpen || deleting ? "has-open-menu" : undefined}>
            <AssetCover asset={asset} selected={selected} onSelect={onSelect} onOpen={onOpen}>
                {!renaming && (
                    <div className="asset-hover-actions" role="group" aria-label="素材操作">
                        <AssetCardAction
                            aria-label={`去创作 ${asset.title}`}
                            hint="去创作"
                            onPointerEnter={() => preloadWorkspaceRoute("/")}
                            onFocus={() => preloadWorkspaceRoute("/")}
                            onClick={() => onCreateWithAsset(asset)}
                        >
                            <Sparkles className="size-4" />
                        </AssetCardAction>
                        {canRemoveOnly ? (
                            <AssetCardAction
                                className="is-remove"
                                aria-label={`移出资产库 ${asset.title}`}
                                hint="移出资产库（保留生成历史）"
                                disabled={deletePending}
                                onClick={() => onRemoveFromLibrary?.(asset)}
                            >
                                <FolderX className="size-4" />
                            </AssetCardAction>
                        ) : (
                            <AssetCardDelete
                                title={asset.title}
                                note={isGeneratedAsset ? "对应的生成历史也会被删除。" : undefined}
                                open={deleting}
                                pending={deletePending}
                                onOpenChange={(open) => open ? onDelete() : onCancelDelete()}
                                onConfirm={onConfirmDelete}
                            />
                        )}
                        <Dropdown classNames={{ root: "asset-actions-menu" }} trigger={["click"]} open={menuOpen} onOpenChange={setMenuOpen} menu={{ items: menuItems, onClick: () => setMenuOpen(false) }}>
                            <AssetCardAction aria-label="更多素材操作" aria-haspopup="menu" hint={menuOpen ? null : "更多操作"}>
                                <MoreHorizontal className="size-4" />
                            </AssetCardAction>
                        </Dropdown>
                    </div>
                )}
            </AssetCover>
            <div role="button" tabIndex={0} onKeyDown={(event) => { if (!renaming && (event.key === "Enter" || event.key === " ")) onOpen(); }} className="asset-collection-body is-compact block w-full px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--workspace-accent)]" onClick={() => { if (!renaming) onOpen(); }}>
                <div className="asset-card-meta">
                    {renaming ? <input autoFocus aria-label="素材名称" className="asset-inline-title" value={renameDraft} onFocus={(event) => event.target.select()} onClick={(event) => event.stopPropagation()} onChange={(event) => setRenameDraft(event.target.value)} onBlur={() => void finishRename()} onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Enter") { event.preventDefault(); void finishRename(); } if (event.key === "Escape") { event.preventDefault(); setRenameDraft(asset.title); setRenaming(false); } }} /> : <h2>{asset.title}</h2>}
                    <span className="asset-collection-date tabular-nums">{formatAssetTime(asset.updatedAt)}</span>
                </div>
            </div>
        </AssetLibraryCard>
    );
}

function isKnownAssetKind(kind: unknown): kind is AssetKind {
    return kind === "image" || kind === "video" || kind === "audio" || kind === "model" || kind === "text" || kind === "entity";
}

function AssetCover({
    asset,
    selected,
    onSelect,
    onOpen,
    children,
}: {
    asset: LibraryAsset;
    selected: boolean;
    onSelect: (selected: boolean) => void;
    onOpen: () => void;
    children: ReactNode;
}) {
    const kind = isKnownAssetKind(asset.kind) ? asset.kind : undefined;
    const KindIcon = kind ? assetKindIcons[kind] : FileText;
    const clock = asset.kind === "video" || asset.kind === "audio" ? formatAssetClock(asset.data.durationMs) : null;
    const isLight = asset.kind === "audio" || asset.kind === "text" || asset.kind === "model";
    const transparentImage = assetSupportsTransparency(asset);
    return (
        <AssetLibraryCardMedia className={isLight ? "assets-cover is-light" : "assets-cover"}>
            <button type="button" className="assets-cover-link" onClick={onOpen} aria-label={`查看素材：${asset.title}`}>
                {asset.kind === "entity" ? (
                    <EntityCardCover asset={asset} />
                ) : asset.kind === "audio" ? (
                    <AssetAudioCover asset={asset} />
                ) : asset.kind === "text" ? (
                    <TextCover asset={asset} />
                ) : asset.kind === "model" ? (
                    <ModelCover asset={asset} />
                ) : (
                    <AssetMediaPreview
                        asset={asset}
                        alt={asset.title}
                        hoverPlayDelayMs={250}
                        className={transparentImage ? "assets-cover-media media-alpha-checker" : "assets-cover-media"}
                        fallback={
                            <div className="assets-cover-fallback">
                                <KindIcon className="size-7" />
                            </div>
                        }
                    />
                )}
            </button>
            {clock && <span className="asset-duration-badge is-top-left">{clock}</span>}
            <AssetCardSelect title={asset.title} selected={selected} onSelect={onSelect} />
            {children}
        </AssetLibraryCardMedia>
    );
}

function TextCover({ asset }: { asset: LibraryAsset & { kind: "text" } }) {
    return (
        <div className="assets-cover-text">
            <p>{asset.data.content || "空白文本素材"}</p>
        </div>
    );
}

function ModelCover({ asset }: { asset: LibraryAsset & { kind: "model" } }) {
    return (
        <div className="assets-cover-model">
            <Box />
            <span>{asset.data.fileName}</span>
        </div>
    );
}

function EntityCardCover({ asset }: { asset: LibraryAsset & { kind: "entity" } }) {
    const { l } = useI18n();
    const category = normalizeEntityCategory(asset.category);
    const cover = entityCardCover(asset);
    const repCount = entityCardRepresentations(asset).length;
    const hasVoice = entityCardHasVoice(asset);
    const FallbackIcon = category === "environment" ? MapPin : category === "prop" ? Package : UserRound;
    return (
        <div className="relative h-full w-full bg-foreground/[.05]">
            {cover?.url || cover?.storageKey ? (
                <CachedResourceImage
                    storageKey={cover.storageKey}
                    src={cover.url}
                    alt={asset.title}
                    className="assets-cover-media"
                    fallback={
                        <div className="assets-cover-fallback">
                            <FallbackIcon className="size-8" />
                        </div>
                    }
                />
            ) : (
                <div className="assets-cover-fallback">
                    <FallbackIcon className="size-8" />
                </div>
            )}
            <div className="assets-entity-badges pointer-events-none absolute bottom-2 left-2 right-2 z-10 flex flex-wrap items-center gap-1">
                <span className="inline-flex items-center gap-1 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-medium text-white">
                    <FallbackIcon className="size-3" />
                    <span>{entityCategoryLabel(category)}</span>
                </span>
                {entityCardIsLocked(asset) ? (
                    <span className="inline-flex items-center gap-0.5 rounded bg-amber-600/95 px-1.5 py-0.5 text-[11px] font-medium text-white">
                        <Lock className="size-3" />
                        <span>{l("已锁", "Locked")}</span>
                    </span>
                ) : null}
                {entityCardIsProjectExclusive(asset) ? (
                    <span className="inline-flex items-center gap-0.5 rounded bg-sky-600/95 px-1.5 py-0.5 text-[11px] font-medium text-white">
                        <ShieldCheck className="size-3" />
                        <span>{l("专属", "Exclusive")}</span>
                    </span>
                ) : null}
                {repCount > 1 ? (
                    <span className="rounded bg-black/78 px-1.5 py-0.5 text-[11px] text-white/95 tabular-nums">
                        {l(`${repCount} 图`, `${repCount} imgs`)}
                    </span>
                ) : null}
                {hasVoice ? (
                    <span className="inline-flex items-center gap-0.5 rounded bg-emerald-600/95 px-1.5 py-0.5 text-[11px] font-medium text-white">
                        <Volume2 className="size-3" />
                        <span>{l("音色", "Voice")}</span>
                    </span>
                ) : null}
            </div>
        </div>
    );
}

export function AssetsBatchBar({
    count,
    allSelected,
    generatedSelectedCount = 0,
    removingFromLibrary = false,
    onSelectAll,
    onClear,
    onOrganizeWithAgent,
    onRemoveFromLibrary,
    onExport,
    onDelete,
    folderOptions,
    onMoveToFolder,
}: {
    count: number;
    allSelected: boolean;
    generatedSelectedCount?: number;
    removingFromLibrary?: boolean;
    onSelectAll: () => void;
    onClear: () => void;
    onOrganizeWithAgent?: () => void;
    onRemoveFromLibrary?: () => void;
    onExport: () => void;
    onDelete: () => void;
    folderOptions: Array<{ label: string; value: string }>;
    onMoveToFolder: (folderId: string) => void;
}) {
    return (
        <AssetsSelectionToolbar label="批量操作" count={count} onClear={onClear} onDelete={onDelete}
            selectionAction={
                <button type="button" disabled={allSelected} onClick={onSelectAll}>
                    <CheckCheck size={14} aria-hidden="true" />
                    全选
                </button>
            }
        >
            {onRemoveFromLibrary && generatedSelectedCount > 0 ? (
                <button type="button" disabled={removingFromLibrary} onClick={onRemoveFromLibrary}>
                    <FolderMinus size={14} aria-hidden="true" />
                    {removingFromLibrary ? "正在移出…" : generatedSelectedCount < count ? `移出生成图 (${generatedSelectedCount})` : "移出资产库"}
                </button>
            ) : null}
            <Dropdown
                trigger={["click"]}
                menu={{ items: folderOptions.map((folder) => ({ key: folder.value || "uncategorized", label: folder.label, onClick: () => onMoveToFolder(folder.value) })) }}
            >
                <button type="button" aria-label="移动到分类" aria-haspopup="menu">
                    <FolderOpen size={14} aria-hidden="true" />
                    移动到
                    <ChevronDown size={12} aria-hidden="true" />
                </button>
            </Dropdown>
            <button type="button" onClick={onExport}>
                <Download size={14} aria-hidden="true" />
                导出
            </button>
            {onOrganizeWithAgent && (
                <button type="button" className="assets-batch-primary" onClick={onOrganizeWithAgent}>
                    <Sparkles size={14} aria-hidden="true" />
                    让 Agent 整理
                </button>
            )}
        </AssetsSelectionToolbar>
    );
}

export function AssetEmptyLayout({ title, children }: { title: string; children: ReactNode }) {
    return (
        <div className="assets-empty assets-empty-workspace">
            <div className="assets-empty-copy">
                <span className="assets-empty-icon"><FileX2 /></span>
                <strong>{title}</strong>
            </div>
            <div className="assets-empty-actions min-h-9 flex flex-wrap items-center justify-center gap-3">
                {children}
            </div>
        </div>
    );
}

export function AssetsEmptyState({ onImport, onCreateEntity }: { onImport: () => void; onCreateEntity?: () => void }) {
    const { l } = useI18n();
    return (
        <AssetEmptyLayout title={l("当前暂无资产", "No assets yet")}>
            <button type="button" className="assets-empty-primary whitespace-nowrap" onClick={onImport}>
                <span>{l("上传资产", "Upload")}</span>
            </button>
            {onCreateEntity ? (
                <span className="assets-empty-secondary">
                    <button type="button" className="whitespace-nowrap" onClick={onCreateEntity}>
                        {l("新建角色卡", "New Character Card")}
                    </button>
                </span>
            ) : null}
        </AssetEmptyLayout>
    );
}
