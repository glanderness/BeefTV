import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router";

import { assetFolderQueryKey, assetLibraryQueryKey, assetPickerQueryKey, mergeHistoryLibraryAssets } from "@/components/assets/asset-view-session";
import { useCopyText } from "@/hooks/use-copy-text";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { ASSET_CATEGORY_OPTIONS } from "@/lib/asset-category";
import { entityCardIsLocked, entityCardVersion, normalizeEntityCategory } from "@/lib/entity-card";
import { loadAssetLibraryPage, localSavedRemotePendingMessage } from "@/services/local-workspace-sync";
import { buildRemovedFromPersonalLibraryAsset, sortLibraryAssets, isWorkspaceGeneratedHistoryAsset, isWorkspacePersonalLibraryAsset, usesWorkspaceAssetLibraryApi, WORKSPACE_ASSET_UNLINKED_PROJECT, workspaceAssetAllProjectsCount, workspaceAssetCountSum, workspaceAssetProjectLabel, workspaceAssetProjectOptions, workspaceAssetTraversalTotal } from "@/services/workspace-asset-read";
import { deleteWorkspaceAsset, persistWorkspaceAssetChanges, persistWorkspaceAssetLink, saveUnifiedEntityCardAsset } from "@/services/workspace-asset-repository";
import {
    assignWorkspaceAssetsFolder,
    buildAssetFolderTree,
    createWorkspaceAssetFolder,
    deleteWorkspaceAssetFolder,
    expandFolderIdsWithChildren,
    formatIndentedFolderOptions,
    listWorkspaceAssetFolders,
    renameWorkspaceAssetFolder,
    usesWorkspaceAssetFolderApi,
} from "@/services/workspace-asset-folders";
import { uploadWorkspaceAssetFiles } from "@/services/workspace-asset-upload";
import { flushAssetStorePersistence, runAssetStoreProjection, useAssetStore, type Asset, type AssetCategory, type AssetKind, type EntityAsset, type EntityCategory } from "@/stores/use-asset-store";
import { useUserStore } from "@/stores/use-user-store";
import type { AssetFolder } from "@/services/api/workspace-data";
import {
    ASSET_HISTORY_PAGE_SIZE,
    assetCountMap,
    assetSearchText,
    kindOptions,
    type AssetFolderFilter,
    type AssetSortOrder,
    type GenerationHistoryKind,
    type LibraryAsset,
} from "./assets-shared";
import { assetUploadLoadingCopy, downloadLibraryAsset, downloadLibraryAssetsBatch, exportLibraryAssets, importAssetArchiveFile, saveUploadedModelFile } from "./assets-transfer-actions";
import { useFeedback } from "@/components/ui/product/feedback";

export function useAssetsPageController() {
    const { message } = useFeedback();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const rawTab = searchParams.get("tab");
    const activeMountId = (searchParams.get("mountId") || "").trim();
    const activeExternalSourceId = (searchParams.get("sourceId") || "").trim();
    const sourceTab: "history" | "personal" | "mount" | "external" =
        rawTab === "history"
            ? "history"
            : rawTab === "mount" && activeMountId
              ? "mount"
              : rawTab === "external" && activeExternalSourceId
                ? "external"
                : "personal";
    const queryClient = useQueryClient();
    const copyText = useCopyText();
    const assetUploadInputRef = useRef<HTMLInputElement>(null);
    const modelUploadInputRef = useRef<HTMLInputElement>(null);
    const assetArchiveInputRef = useRef<HTMLInputElement>(null);
    const assets = useAssetStore((state) => state.assets);
    const addAsset = useAssetStore((state) => state.addAsset);
    const updateAsset = useAssetStore((state) => state.updateAsset);
    const userId = useUserStore((state) => state.user?.id || "");
    const sessionHydrated = useUserStore((state) => state.hydrated);
    const canonicalReads = usesWorkspaceAssetLibraryApi();
    const folderApi = usesWorkspaceAssetFolderApi();
    const [keyword, setKeyword] = useState("");
    const [kindFilter, setKindFilter] = useState<AssetKind | "all">("all");
    const categoryFilter = "all";
    const [folderFilter, setFolderFilter] = useState<AssetFolderFilter>("all");
    const [projectFilter, setProjectFilter] = useState("all");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(40);
    const [historyKind, setHistoryKind] = useState<GenerationHistoryKind>("all");
    const [historyDescending, setHistoryDescending] = useState(true);
    const [historyPage, setHistoryPage] = useState(1);
    const [historyAssets, setHistoryAssets] = useState<LibraryAsset[]>([]);
    const [filtersOpen, setFiltersOpen] = useState(false);
    const [sortOrder, setSortOrder] = useState<AssetSortOrder>("updated_desc");
    const [previewAsset, setPreviewAsset] = useState<LibraryAsset | null>(null);
    const [entityModal, setEntityModal] = useState<{ mode: "create"; category: EntityCategory } | { mode: "edit"; asset: EntityAsset } | null>(null);
    const [deletingAsset, setDeletingAsset] = useState<LibraryAsset | null>(null);
    const [deletePending, setDeletePending] = useState(false);
    const deleteInFlight = useRef(false);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
    const [folderEditor, setFolderEditor] = useState<AssetFolder | "new" | null>(null);
    const [folderParentId, setFolderParentId] = useState("");
    const [folderName, setFolderName] = useState("");
    const [folderSaving, setFolderSaving] = useState(false);
    const [folderDeleteConfirmId, setFolderDeleteConfirmId] = useState<string | null>(null);
    const folderSaveInFlight = useRef(false);
    const skipFolderBlurSave = useRef(false);
    const [localFolders, setLocalFolders] = useState<AssetFolder[]>([]);

    const [removingFolder, setRemovingFolder] = useState(false);
    const debouncedKeyword = useDebouncedValue(keyword.trim(), 250);

    const foldersQuery = useQuery({
        queryKey: assetFolderQueryKey(),
        queryFn: () => listWorkspaceAssetFolders(),
        enabled: folderApi,
    });
    useEffect(() => {
        if (folderApi) return;
        let active = true;
        void listWorkspaceAssetFolders().then((folders) => {
            if (active) setLocalFolders(folders);
        }).catch(() => {
            // Ignore malformed local folder metadata; assets remain usable as uncategorized.
        });
        return () => { active = false; };
    }, [folderApi]);
    const folders = useMemo(() => folderApi ? foldersQuery.data || [] : localFolders, [folderApi, foldersQuery.data, localFolders]);
    const folderTree = useMemo(() => buildAssetFolderTree(folders), [folders]);
    const rootFolders = useMemo(() => folderTree.map((node) => node.folder), [folderTree]);

    const allLibraryAssets = useMemo(() => assets, [assets]);
    const activeAssets = useMemo(() => allLibraryAssets.filter((asset) => asset.status !== "archived"), [allLibraryAssets]);
    const localGenerationHistoryCount = useMemo(() => activeAssets.filter(isWorkspaceGeneratedHistoryAsset).length, [activeAssets]);
    const validAssets = useMemo(() => activeAssets.filter(isWorkspacePersonalLibraryAsset), [activeAssets]);
    const localProjectOptions = useMemo(() => {
        const names = new Set<string>();
        for (const asset of validAssets) {
            const label = workspaceAssetProjectLabel(asset);
            if (label !== WORKSPACE_ASSET_UNLINKED_PROJECT) names.add(label);
        }
        return Array.from(names).sort((left, right) => left.localeCompare(right, "zh-CN"));
    }, [validAssets]);
    const filteredAssets = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        const expandedFolderIds =
            folderFilter !== "all" && folderFilter !== "uncategorized" && !folderFilter.startsWith("builtin:")
                ? expandFolderIdsWithChildren(folders, folderFilter)
                : null;
        return validAssets.filter((asset) => {
            if (projectFilter !== "all" && workspaceAssetProjectLabel(asset) !== projectFilter) return false;
            if (kindFilter !== "all" && asset.kind !== kindFilter) return false;
            if (folderFilter.startsWith("builtin:") && asset.category !== folderFilter.slice(8)) return false;
            if (folderFilter === "uncategorized" && asset.folderId) return false;
            if (expandedFolderIds && (!asset.folderId || !expandedFolderIds.has(asset.folderId))) return false;
            if (!query) return true;
            return assetSearchText(asset).includes(query);
        });
    }, [validAssets, keyword, kindFilter, folderFilter, projectFilter, folders]);

    const assetPageQuery = useQuery({
        queryKey: assetLibraryQueryKey(page, pageSize, "library", kindFilter, categoryFilter, folderFilter, projectFilter, debouncedKeyword, sortOrder),
        queryFn: ({ signal }) => loadAssetLibraryPage({
            page,
            pageSize,
            sort: sortOrder,
            status: "active",
            personal: true,
            kind: kindFilter === "all" ? undefined : kindFilter,
            category: folderFilter.startsWith("builtin:") ? folderFilter.slice(8) as AssetCategory : undefined,
            folderId: folderFilter !== "all" && folderFilter !== "uncategorized" && !folderFilter.startsWith("builtin:") ? folderFilter : undefined,
            uncategorized: folderFilter === "uncategorized",
            query: debouncedKeyword || undefined,
            project: projectFilter === "all" ? undefined : projectFilter,
            signal,
        }),
        enabled: canonicalReads && sessionHydrated,
        placeholderData: (previousData) => previousData,
    });
    // 个人资产库侧栏把「全部 / 角色 / 场景 / 道具 / 自定义文件夹」放进同一互斥单选组；
    // 仅在切到单个文件夹或内置分类时拉一次不含 folderId/category 的轻量计数，避免同级计数相互归零。
    const sidebarFacetsQuery = useQuery({
        queryKey: assetLibraryQueryKey("library-sidebar-facets", kindFilter, projectFilter, debouncedKeyword),
        queryFn: ({ signal }) => loadAssetLibraryPage({
            page: 1,
            pageSize: 1,
            status: "active",
            personal: true,
            kind: kindFilter === "all" ? undefined : kindFilter,
            query: debouncedKeyword || undefined,
            project: projectFilter === "all" ? undefined : projectFilter,
            signal,
        }),
        enabled: canonicalReads && sessionHydrated && folderFilter !== "all",
        placeholderData: (previousData) =>
            previousData ?? queryClient.getQueryData<Awaited<ReturnType<typeof loadAssetLibraryPage>>>(
                assetLibraryQueryKey(1, pageSize, "library", kindFilter, categoryFilter, "all", projectFilter, debouncedKeyword, sortOrder),
            ),
    });
    const sidebarFacetData = folderFilter === "all" ? assetPageQuery.data : (sidebarFacetsQuery.data ?? assetPageQuery.data);
    const builtinFolderCounts = canonicalReads
        ? sidebarFacetData?.categoryCounts || {}
        : Object.fromEntries((["character", "environment", "prop"] as const).map((category) => [category, validAssets.filter((asset) => asset.category === category).length]));

    const historyQuery = useQuery({
        queryKey: assetLibraryQueryKey("history", historyPage, historyKind, historyDescending),
        queryFn: ({ signal }) => loadAssetLibraryPage({
            page: historyPage,
            pageSize: ASSET_HISTORY_PAGE_SIZE,
            status: "active",
            generated: true,
            sort: historyDescending ? "updated_desc" : "updated_asc",
            kind: historyKind === "all" ? undefined : historyKind,
            signal,
        }),
        enabled: canonicalReads && sessionHydrated && sourceTab === "history",
        placeholderData: (previousData) => previousData,
    });
    useEffect(() => {
        if (sourceTab !== "history") {
            setHistoryKind("all");
            setHistoryDescending(true);
            setHistoryPage(1);
            setHistoryAssets([]);
        }
    }, [sourceTab]);
    // Swap the previous results for the new page before the first frame of the fade.
    useLayoutEffect(() => {
        if (!canonicalReads || sourceTab !== "history" || !historyQuery.data || historyQuery.isPlaceholderData) return;
        const next = (historyQuery.data.assets || []).filter((asset): asset is LibraryAsset => asset.kind !== "entity" && asset.status !== "archived");
        setHistoryAssets((current) => mergeHistoryLibraryAssets(current, next, historyPage));
    }, [canonicalReads, historyPage, historyQuery.data, historyQuery.isPlaceholderData, sourceTab]);

    const localVisibleAssets = useMemo(() => {
        const start = (page - 1) * pageSize;
        return sortLibraryAssets([...filteredAssets], sortOrder).slice(start, start + pageSize);
    }, [filteredAssets, page, pageSize, sortOrder]);
    const remotePageAssets = useMemo(() => (assetPageQuery.data?.assets || []).filter((asset): asset is LibraryAsset => sourceTab !== "personal" || isWorkspacePersonalLibraryAsset(asset)), [assetPageQuery.data?.assets, sourceTab]);
    const remoteReady = canonicalReads && assetPageQuery.isSuccess && assetPageQuery.data !== undefined;
    const visibleAssets = useMemo(() => remoteReady ? remotePageAssets : localVisibleAssets, [remoteReady, remotePageAssets, localVisibleAssets]);
    const visibleAssetIds = useMemo(() => visibleAssets.map((asset) => asset.id), [visibleAssets]);
    const allFilteredSelected = visibleAssetIds.length > 0 && visibleAssetIds.every((id) => selectedIds.includes(id));
    const totalAssets = canonicalReads && assetPageQuery.isError ? 0 : remoteReady ? Math.max(0, assetPageQuery.data?.total ?? 0) : filteredAssets.length;
    const hasNarrowingFilters = kindFilter !== "all" || folderFilter !== "all" || Boolean(debouncedKeyword) || projectFilter !== "all";
    const hasSecondaryFilters = folderFilter !== "all" || projectFilter !== "all";
    const clearSecondaryFilters = () => {
        setFolderFilter("all");
        setProjectFilter("all");
        setPage(1);
    };
    const libraryEmpty = remoteReady
        ? totalAssets === 0 && visibleAssets.length === 0 && !hasNarrowingFilters
        : validAssets.length === 0 && totalAssets === 0;

    const kindCounts = useMemo(() => assetCountMap(kindOptions, remoteReady ? assetPageQuery.data?.kindCounts : undefined, validAssets, (asset) => asset.kind), [validAssets, assetPageQuery.data?.kindCounts, remoteReady]);
    const unfilteredEntityCount = remoteReady
        ? (sidebarFacetData?.kindCounts?.entity ?? kindCounts.get("entity") ?? 0)
        : validAssets.filter((asset) => asset.kind === "entity").length;
    const folderCounts = remoteReady
        ? sidebarFacetData?.folderCounts || {}
        : Object.fromEntries([...new Set(validAssets.map((asset) => asset.folderId).filter((id): id is string => Boolean(id)))].map((folderId) => [folderId, validAssets.filter((asset) => asset.folderId === folderId).length]));
    const allFoldersCount = remoteReady ? workspaceAssetCountSum(folderCounts) : validAssets.length;
    const generationHistoryCount = remoteReady ? assetPageQuery.data?.generatedTotal ?? 0 : localGenerationHistoryCount;
    const remoteProjectCounts = remoteReady ? assetPageQuery.data?.projectCounts : undefined;
    const projectOptions = remoteProjectCounts ? workspaceAssetProjectOptions(remoteProjectCounts) : localProjectOptions;
    const allProjectsCount = remoteProjectCounts ? workspaceAssetAllProjectsCount(remoteProjectCounts) : validAssets.length;
    const traversalTotal = remoteReady && assetPageQuery.data ? workspaceAssetTraversalTotal(assetPageQuery.data) : filteredAssets.length;

    useEffect(() => {
        if (canonicalReads && (!assetPageQuery.isSuccess || assetPageQuery.isPlaceholderData)) return;
        const maxPage = Math.max(1, Math.ceil(traversalTotal / pageSize));
        setPage((value) => Math.min(value, maxPage));
    }, [assetPageQuery.isPlaceholderData, assetPageQuery.isSuccess, canonicalReads, pageSize, traversalTotal]);

    // Never submit hidden rows or placeholder data to a batch operation.
    const selectionReady = sourceTab === "personal" && (!canonicalReads || (remoteReady && !assetPageQuery.isPlaceholderData && keyword.trim() === debouncedKeyword));
    const selectedAssets = useMemo(() => selectionReady ? visibleAssets.filter((asset) => selectedIds.includes(asset.id)) : [], [selectionReady, selectedIds, visibleAssets]);
    useEffect(() => {
        const allowed = new Set(selectionReady ? visibleAssetIds : []);
        setSelectedIds((current) => current.every((id) => allowed.has(id)) ? current : current.filter((id) => allowed.has(id)));
    }, [selectionReady, visibleAssetIds]);
    useEffect(() => {
        if (batchDeleteOpen && !deletePending && selectedAssets.length === 0) setBatchDeleteOpen(false);
    }, [batchDeleteOpen, deletePending, selectedAssets.length]);

    const folderSelectOptions = useMemo(() => [
        { label: "不指定分类", value: "" },
        ...ASSET_CATEGORY_OPTIONS.filter((item) => ["character", "environment", "prop"].includes(item.value)).map((item) => ({ label: item.label, value: `builtin:${item.value}` })),
        ...formatIndentedFolderOptions(folders),
    ], [folders]);

    const folderCountFor = (folderId: string) => {
        const ids = expandFolderIdsWithChildren(folders, folderId);
        let sum = 0;
        for (const id of ids) {
            sum += remoteReady ? (folderCounts[id] ?? 0) : validAssets.filter((asset) => asset.folderId === id).length;
        }
        return sum;
    };

    const invalidateAssetLibrary = async () => {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: assetLibraryQueryKey() }),
            queryClient.invalidateQueries({ queryKey: assetFolderQueryKey() }),
        ]);
    };

    const reflectDeletedAssets = (ids: string[]) => {
        const deletedIds = new Set(ids);
        queryClient.setQueriesData<Awaited<ReturnType<typeof loadAssetLibraryPage>>>(
            { queryKey: assetLibraryQueryKey() },
            (current) => {
                if (!current || !Array.isArray(current.assets)) return current;
                const remaining = current.assets.filter((asset) => !deletedIds.has(asset.id));
                const removed = current.assets.length - remaining.length;
                if (!removed) return current;
                return { ...current, assets: remaining, total: Math.max(0, current.total - removed), canonicalTotal: Math.max(0, current.canonicalTotal - removed) };
            },
        );
        setHistoryAssets((current) => current.filter((asset) => !deletedIds.has(asset.id)));
        setSelectedIds((current) => current.filter((id) => !deletedIds.has(id)));
    };

    const refreshDeletedAssets = async () => {
        await Promise.all([
            invalidateAssetLibrary(),
            queryClient.invalidateQueries({ queryKey: assetPickerQueryKey() }),
            queryClient.invalidateQueries({ queryKey: ["canvas-generation-history"] }),
        ]);
    };

    const uploadFiles = async (files: File[], folderId: string) => {
        const hideLoading = message.loading(assetUploadLoadingCopy(), 0);
        try {
            const result = await uploadWorkspaceAssetFiles(files, folderId);
            if (result.persistenceError) message.warning(localSavedRemotePendingMessage("部分素材已保存在本地", result.persistenceError));
            else if (result.completed) message.success(`已上传 ${result.completed} 个素材`);
            if (result.failed) message.error(`${result.failed} 个素材上传失败`);
            await invalidateAssetLibrary();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "上传失败");
        } finally {
            hideLoading();
        }
    };

    const uploadModelFile = (file?: File) =>
        saveUploadedModelFile(file, {
            addAsset,
            invalidateAssetLibrary,
            message,
        });

    const importAssetArchive = async (file?: File) => {
        const ok = await importAssetArchiveFile(file, {
            addAsset,
            message,
            resetInput: () => {
                if (assetArchiveInputRef.current) assetArchiveInputRef.current.value = "";
            },
        });
        if (ok) {
            await invalidateAssetLibrary();
        }
        return ok;
    };

    const saveFolder = async () => {
        const name = folderName.trim();
        if (!folderEditor || folderSaveInFlight.current) return;
        const creating = folderEditor === "new";
        if (!name) {
            if (!creating) {
                setFolderEditor(null);
                setFolderName("");
            }
            return;
        }
        if (folderEditor !== "new" && name === folderEditor.name) {
            setFolderEditor(null);
            setFolderName("");
            return;
        }
        const folderId = folderEditor === "new" ? "" : folderEditor.id;
        folderSaveInFlight.current = true;
        setFolderSaving(true);
        try {
            const created = creating ? await createWorkspaceAssetFolder(name, folderParentId) : undefined;
            if (!creating) await renameWorkspaceAssetFolder(folderId, name);
            if (!folderApi) setLocalFolders(await listWorkspaceAssetFolders());
            await invalidateAssetLibrary();
            const saved = creating ? { mode: "created" as const, folder: created } : { mode: "renamed" as const, folder: undefined };
            setFolderEditor(null);
            setFolderName("");
            setFolderParentId("");
            if (saved.mode === "created") {
                setFiltersOpen(true);
                if (saved.folder?.id) {
                    setFolderFilter(saved.folder.id);
                    setPage(1);
                }
            }
            message.success(saved.mode === "created" ? "素材分类已创建" : "素材分类已重命名");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材分类保存失败");
        } finally {
            folderSaveInFlight.current = false;
            setFolderSaving(false);
        }
    };

    const removeFolder = async (folder: AssetFolder) => {
        if (removingFolder) return;
        setRemovingFolder(true);
        try {
            const removedIds = expandFolderIdsWithChildren(folders, folder.id);
            await deleteWorkspaceAssetFolder(folder.id);
            if (!folderApi) setLocalFolders(await listWorkspaceAssetFolders());
            await flushAssetStorePersistence();
            await invalidateAssetLibrary();
            setFolderDeleteConfirmId(null);
            if (removedIds.has(folderFilter)) setFolderFilter("all");
            setPage(1);
            message.success(`已删除分类「${folder.name}」，其中素材已移至未分类`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材分类删除失败");
        } finally {
            setRemovingFolder(false);
        }
    };

    const moveSelectedAssetsToFolder = async (assetIds: string[], folderId: string) => {
        if (!assetIds.length) return;
        try {
            if (folderId.startsWith("builtin:")) {
                const nextCategory = folderId.slice(8) as AssetCategory;
                for (const id of assetIds) {
                    const asset = validAssets.find((item) => item.id === id);
                    if (!asset) throw new Error("素材信息已变化，请刷新后重试");
                    if (asset.kind === "entity") {
                        await saveUnifiedEntityCardAsset(
                            { ...asset, folderId: undefined, category: normalizeEntityCategory(nextCategory) },
                            { expectedVersion: entityCardVersion(asset) },
                        );
                        continue;
                    }
                    updateAsset(id, { category: nextCategory, folderId: undefined });
                    await persistWorkspaceAssetLink({ asset: { ...asset, folderId: undefined, category: nextCategory } as Asset, category: nextCategory, folderId: "" });
                }
            } else {
                await assignWorkspaceAssetsFolder(assetIds, folderId);
            }
            if (!folderApi) await persistWorkspaceAssetChanges();
            await flushAssetStorePersistence();
            const movedIds = new Set(assetIds);
            const builtin = folderId.startsWith("builtin:");
            const remainsVisible = folderFilter === "all" || folderFilter === folderId || (folderFilter === "uncategorized" && !folderId);
            queryClient.setQueryData<Awaited<ReturnType<typeof loadAssetLibraryPage>>>(assetLibraryQueryKey(page, pageSize, "library", kindFilter, categoryFilter, folderFilter, projectFilter, debouncedKeyword, sortOrder), (current) => {
                if (!current) return current;
                const nextAssets = current.assets.flatMap((item) => !movedIds.has(item.id) ? [item] : remainsVisible ? [{ ...item, folderId: builtin ? undefined : folderId || undefined, category: builtin ? folderId.slice(8) as AssetCategory : item.category }] : []);
                return { ...current, assets: nextAssets, total: Math.max(0, current.total - (current.assets.length - nextAssets.length)) };
            });
            await invalidateAssetLibrary();
            setSelectedIds([]);
            message.success(`已移动 ${assetIds.length} 个素材`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "移动素材失败");
        }
    };

    const renameAsset = async (asset: LibraryAsset, nextTitle: string) => {
        const trimmed = nextTitle.trim();
        if (!trimmed || trimmed === asset.title) return;
        try {
            if (asset.kind === "entity") {
                await saveUnifiedEntityCardAsset(
                    { ...asset, title: trimmed },
                    { expectedVersion: entityCardVersion(asset) },
                );
            } else {
                updateAsset(asset.id, { title: trimmed });
                await persistWorkspaceAssetLink({ asset: { ...asset, title: trimmed } as Asset });
            }
            queryClient.setQueriesData<Awaited<ReturnType<typeof loadAssetLibraryPage>>>({ queryKey: assetLibraryQueryKey() }, (current) => current && Array.isArray(current.assets) ? { ...current, assets: current.assets.map((item) => item.id === asset.id ? { ...item, title: trimmed } : item) } : current);
            await invalidateAssetLibrary();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "重命名失败");
            throw error;
        }
    };

    const copyAssetText = async (asset: LibraryAsset) => {
        if (asset.kind !== "text") return;
        copyText(asset.data.content, "文本已复制");
    };

    const downloadImage = (asset: LibraryAsset) => downloadLibraryAsset(asset, message);
    const downloadImagesBatch = (items: LibraryAsset[]) => {
        void downloadLibraryAssetsBatch(items, message);
    };

    const savingHistory = useRef(false);
    const [historySaving, setHistorySaving] = useState(false);
    const saveHistoryAssetToLibrary = async (items: LibraryAsset[]) => {
        const pending = items.filter((item) => !isWorkspacePersonalLibraryAsset(item));
        if (savingHistory.current || !pending.length) return;
        savingHistory.current = true;
        setHistorySaving(true);
        const saved = new Set<string>();
        const failures: string[] = [];
        try {
            for (const asset of pending) {
                try {
                    const metadata = { ...asset.metadata, savedToLibrary: true };
                    if (asset.kind === "entity") {
                        await saveUnifiedEntityCardAsset({ ...asset, metadata }, { expectedVersion: entityCardVersion(asset) });
                    } else {
                        updateAsset(asset.id, { metadata });
                        await persistWorkspaceAssetLink({ asset: { ...asset, metadata } });
                    }
                    saved.add(asset.id);
                } catch (error) {
                    failures.push(error instanceof Error ? error.message : "存入个人资产库失败");
                }
            }
            if (saved.size) {
                const markSaved = (item: Asset) => saved.has(item.id) ? { ...item, metadata: { ...item.metadata, savedToLibrary: true } } : item;
                setHistoryAssets((current) => current.map(markSaved));
                queryClient.setQueriesData<Awaited<ReturnType<typeof loadAssetLibraryPage>>>({ queryKey: assetLibraryQueryKey() }, (current) =>
                    current && Array.isArray(current.assets) ? { ...current, assets: current.assets.map(markSaved) } : current);
                await Promise.all([invalidateAssetLibrary(), queryClient.invalidateQueries({ queryKey: assetPickerQueryKey() })]);
            }
            if (failures.length) message.error(`已存入 ${saved.size} 个，${failures.length} 个未完成。${failures[0]}`);
            else message.success(saved.size === 1 ? "已存入个人资产库" : `已存入 ${saved.size} 个素材`);
        } finally {
            savingHistory.current = false;
            setHistorySaving(false);
        }
    };

    const removeHistoryAssetsFromLibrary = async (items: LibraryAsset[]) => {
        const pending = items.filter((item) => isWorkspaceGeneratedHistoryAsset(item) && isWorkspacePersonalLibraryAsset(item));
        if (savingHistory.current || !pending.length) return;
        savingHistory.current = true;
        setHistorySaving(true);
        const removed = new Map<string, LibraryAsset>();
        const failures: string[] = [];
        try {
            for (const asset of pending) {
                const next = buildRemovedFromPersonalLibraryAsset(asset);
                try {
                    // 先持久化成功再投影内存状态，避免请求失败留下脏本地草稿。
                    await persistWorkspaceAssetLink({ asset: next, folderId: "" });
                    if (useAssetStore.getState().assets.some((item) => item.id === asset.id)) {
                        runAssetStoreProjection(() => {
                            useAssetStore.setState((state) => ({
                                assets: state.assets.map((item) =>
                                    item.id === asset.id ? { ...item, folderId: undefined, metadata: next.metadata } : item,
                                ),
                            }));
                        });
                    }
                    removed.set(asset.id, next);
                } catch (error) {
                    failures.push(error instanceof Error ? error.message : "移出个人资产库失败");
                }
            }
            if (removed.size) {
                const removedIds = new Set(removed.keys());
                setHistoryAssets((current) => current.map((item) => (removed.get(item.id) as LibraryAsset | undefined) ?? item));
                setSelectedIds((current) => current.filter((id) => !removedIds.has(id)));
                if (sourceTab === "personal") {
                    setPreviewAsset((current) => (current && removedIds.has(current.id) ? null : current));
                }
                for (const [queryKey] of queryClient.getQueriesData<Awaited<ReturnType<typeof loadAssetLibraryPage>>>({ queryKey: assetLibraryQueryKey() })) {
                    const isPersonalQuery = Array.isArray(queryKey) && queryKey.includes("library");
                    queryClient.setQueryData<Awaited<ReturnType<typeof loadAssetLibraryPage>>>(queryKey, (current) => {
                        if (!current || !Array.isArray(current.assets)) return current;
                        if (isPersonalQuery) {
                            const remaining = current.assets.filter((item) => !removedIds.has(item.id));
                            const delta = current.assets.length - remaining.length;
                            return {
                                ...current,
                                assets: remaining,
                                total: Math.max(0, current.total - delta),
                                canonicalTotal: Math.max(0, current.canonicalTotal - delta),
                            };
                        }
                        return { ...current, assets: current.assets.map((item) => removed.get(item.id) ?? item) };
                    });
                }
                await Promise.all([invalidateAssetLibrary(), queryClient.invalidateQueries({ queryKey: assetPickerQueryKey() })]);
            }
            if (failures.length) message.error(`已移出 ${removed.size} 个，${failures.length} 个未完成。${failures[0]}`);
            else message.success(removed.size === 1 ? "已移出个人资产库（生成历史已保留）" : `已移出 ${removed.size} 个素材（生成历史已保留）`);
        } finally {
            savingHistory.current = false;
            setHistorySaving(false);
        }
    };

    const deleteHistoryAsset = async (asset: LibraryAsset) => {
        try {
            await deleteWorkspaceAsset(asset.id);
            reflectDeletedAssets([asset.id]);
            await refreshDeletedAssets();
            return true;
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材删除失败");
            return false;
        }
    };

    const confirmDelete = async () => {
        if (!deletingAsset || deleteInFlight.current) return;
        deleteInFlight.current = true;
        setDeletePending(true);
        try {
            await deleteWorkspaceAsset(deletingAsset.id);
            reflectDeletedAssets([deletingAsset.id]);
            await refreshDeletedAssets();
            message.success("素材已彻底删除");
            setDeletingAsset(null);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材删除失败");
        } finally {
            deleteInFlight.current = false;
            setDeletePending(false);
        }
    };

    const exportSelectedAssets = () => exportLibraryAssets(selectedAssets, message);

    const confirmBatchDelete = async () => {
        if (!selectedAssets.length || deleteInFlight.current) return;
        deleteInFlight.current = true;
        setDeletePending(true);
        const deleting = [...selectedAssets];
        const deletedIds: string[] = [];
        const failures: string[] = [];
        try {
            for (const asset of deleting) {
                try {
                    await deleteWorkspaceAsset(asset.id);
                    deletedIds.push(asset.id);
                } catch (error) {
                    failures.push(`${asset.title || "未命名素材"}：${error instanceof Error ? error.message : "删除失败"}`);
                }
            }
            if (deletedIds.length) reflectDeletedAssets(deletedIds);
            setBatchDeleteOpen(false);
            if (failures.length) {
                message.error(`已删除 ${deletedIds.length} 个，${failures.length} 个未删除。${failures.join("；")}`);
            } else {
                message.success(`已彻底删除 ${deletedIds.length} 个素材`);
            }
            // Refresh failure must not turn completed deletions into failed commands.
            try { await refreshDeletedAssets(); }
            catch { message.warning("删除结果已保存，列表刷新失败，请重新打开素材库"); }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "批量删除失败");
        } finally {
            deleteInFlight.current = false;
            setDeletePending(false);
        }
    };

    return {
        navigate,
        sourceTab,
        activeMountId,
        activeExternalSourceId,
        assetUploadInputRef,
        modelUploadInputRef,
        assetArchiveInputRef,
        canonicalReads,
        keyword,
        setKeyword,
        kindFilter,
        setKindFilter,
        folderFilter,
        setFolderFilter,
        projectFilter,
        setProjectFilter,
        page,
        setPage,
        pageSize,
        setPageSize,
        historyKind,
        setHistoryKind,
        historyDescending,
        setHistoryDescending,
        historyPage,
        setHistoryPage,
        historyAssets,
        filtersOpen,
        setFiltersOpen,
        hasSecondaryFilters,
        clearSecondaryFilters,
        sortOrder,
        setSortOrder,
        previewAsset,
        setPreviewAsset,
        entityModal,
        setEntityModal,
        openCreateEntity: (category: EntityCategory) => setEntityModal({ mode: "create", category }),
        openAssetDetail: (asset: LibraryAsset) => {
            if (asset.kind === "entity") {
                setEntityModal({ mode: "edit", asset });
            } else {
                setPreviewAsset(asset);
            }
        },
        deletingAsset,
        setDeletingAsset,
        deletePending,
        deleteInFlight,
        selectedIds,
        setSelectedIds,
        batchDeleteOpen,
        setBatchDeleteOpen,
        folderEditor,
        setFolderEditor,
        folderParentId,
        setFolderParentId,
        folderName,
        setFolderName,
        folderSaving,
        folderToDelete: folders.find((folder) => folder.id === folderDeleteConfirmId),
        removingFolder,
        setFolderDeleteConfirmId,
        skipFolderBlurSave,
        folders,
        folderTree,
        rootFolders,
        folderCountFor,
        activeAssets,
        selectedAssets,
        assetPageQuery,
        builtinFolderCounts,
        historyQuery,
        remoteReady,
        visibleAssets,
        visibleAssetIds,
        allFilteredSelected,
        totalAssets,
        libraryEmpty,
        kindCounts,
        unfilteredEntityCount,
        folderCounts,
        allFoldersCount,
        generationHistoryCount,
        remoteProjectCounts,
        projectOptions,
        allProjectsCount,
        traversalTotal,
        folderSelectOptions,
        uploadFiles,
        uploadModelFile,
        importAssetArchive,
        saveFolder,
        removeFolder,
        moveSelectedAssetsToFolder,
        renameAsset,
        copyAssetText,
        downloadImage,
        downloadImagesBatch,
        saveHistoryAssetToLibrary,
        removeHistoryAssetsFromLibrary,
        historySaving,
        deleteHistoryAsset,
        confirmDelete,
        exportSelectedAssets,
        confirmBatchDelete,
    };
}
