import { Dropdown } from "@/components/ui/base/dropdown";
import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getCanvasHydrationHealth, subscribeCanvasHydrationHealth } from "@/services/canvas-hydration-health";
import { useNavigate, useSearchParams } from "react-router";

import { AppNameModal } from "@/components/ui/product/app-modal";
import { Archive, ArrowUpDown, Check, CheckSquare, Cloud, Download, FolderClock, FolderInput, FolderMinus, FolderPlus, MoreHorizontal, Plus, Trash2, Upload } from "lucide-react";

import { CollectionGrid, PageHeader, WorkspacePage } from "@/components/layout/workspace-page";
import { archiveWorkspaceProjectWithToast } from "@/components/layout/workspace-archive-toast";
import { ExpandableSearch } from "@/components/layout/expandable-search";
import { WorkspaceLoadingState, WorkspaceState } from "@/components/layout/workspace-state";

import { LibraryClock } from "@/components/canvas/library-card-shell";
import { CanvasFolderCard } from "@/components/canvas/canvas-folder-card";
import { CanvasDeleteConfirmation } from "@/components/canvas/canvas-delete-confirmation";
import { collapseCanvasSidebarForNewCanvas } from "@/components/layout/workspace-sidebar-state";
import { CanvasLibraryFolderTile } from "@/components/canvas/canvas-library-folder-tile";
import { ImportExistingCanvasesModal } from "@/components/canvas/import-existing-canvases-modal";
import { RecycleBinDialog } from "@/components/canvas/recycle-bin-dialog";
import { CloudSyncModal, useCloudSyncAvailable } from "@/components/cloud-sync/CloudSyncModal";
import { resolveCloudSyncAvailability, useCloudSyncAccountKey } from "@/components/cloud-sync/use-cloud-sync-available";
import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { useI18n } from "@/i18n";
import { navigateToSettings } from "@/lib/settings-navigation";
import { CreationConversationArchiveDrawer } from "@/pages/create/creation-conversation-archive-drawer";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";
import { canvasExportProgressLabel, exportCanvasProjectsByIds, type CanvasExportProgress } from "@/lib/canvas/canvas-export";
import { downloadCanvasProjectsMediaByIds } from "@/lib/canvas/canvas-batch-download";
import { restoreCanvasArchive } from "@/lib/canvas/canvas-archive-restore";
import {
    projectCanvasSortModeLabel,
    sortCanvasesInProject,
    useProjectCanvasSortModes,
    writeProjectSortMode,
    type ProjectCanvasSortMode,
} from "@/lib/canvas/canvas-project-groups";
import { createCanvasLibraryFolder, hydrateCanvasLibraryFolders, persistCanvasFolderCover, renameCanvasLibraryFolder } from "@/lib/canvas/canvas-folder-storage";
import { isWailsNativeShell } from "@/services/desktop-media-save";
import { openWorkspaceWindowWithFeedback } from "@/services/desktop-window";
import { loadCanvasProjectForEditing } from "@/services/local-workspace-sync";
import { beginLocalCanvasProject, hydrateLocalCanvasProjectsFromBackend } from "@/services/local-workspace-repository";
import {
    createCanvasInProjectFolder,
    deleteWorkspaceProjectFolder,
    duplicateWorkspaceCanvasProject,
    moveWorkspaceCanvasesToFolder,
} from "@/services/workspace-project-repository";
import {
    summarizeWorkspaceProjectActivity,
    useWorkspaceMultiProjectStore,
} from "@/stores/use-workspace-multi-project-store";
import type { CanvasLibrarySummary } from "@/services/api/workspace-data";
import { loadCanvasProjectPage } from "@/lib/workspace-route-modules";
import { useSyncProgressStore } from "@/stores/use-sync-progress-store";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { recordDiagnosticEvent } from "@/services/diagnostics/client-diagnostics";
import { previewNodesForWorkspaceProject, resolveCanvasProjectDisplayTitle } from "@/lib/canvas/canvas-workspace-project";
import { Callout } from "@/components/ui/product/callout";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";

const CanvasDeleteProjectsDialog = lazy(() => import("@/components/canvas/canvas-delete-projects-dialog").then((module) => ({ default: module.CanvasDeleteProjectsDialog })));

export function canAutoOpenCanvasEntry(input: {
    hydrated: boolean;
    alreadyOpened: boolean;
    mode: string | null;
    canvasHealth: { loading: boolean; error: string };
}) {
    if (!input.hydrated || input.alreadyOpened) return false;
    if (input.mode !== "new" && input.mode !== "recent" && input.mode !== "handoff") return false;
    // A new local canvas can be created while older projects are still
    // hydrating. Waiting for every historical canvas leaves this route on
    // the loading screen when one large project or cache write is slow.
    if (input.mode !== "new" && (input.canvasHealth.loading || input.canvasHealth.error)) return false;
    return true;
}

export default function CanvasPage() {
    const { l } = useI18n();
    const canvasHealth = useSyncExternalStore(subscribeCanvasHydrationHealth, getCanvasHydrationHealth);
    const { message } = useFeedback();
    const brandName = useAppearanceStore((state) => state.appearance.brandName);
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const inputRef = useRef<HTMLInputElement>(null);
    const autoOpenRef = useRef(false);
    const [keyword, setKeyword] = useState("");
    const [folderFilter, setFolderFilter] = useState("all");
    const archivedView = searchParams.get("archived") === "1";
    const setArchivedView = useCallback((next: boolean) => {
        setSearchParams((prev) => {
            const updated = new URLSearchParams(prev);
            if (next) updated.set("archived", "1");
            else updated.delete("archived");
            return updated;
        }, { replace: true });
    }, [setSearchParams]);
    const [folderDialogOpen, setFolderDialogOpen] = useState(false);
    const [folderName, setFolderName] = useState("");
    const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
    const [deletingFolder, setDeletingFolder] = useState<{ id: string; name: string } | null>(null);
    const sortModesByFolder = useProjectCanvasSortModes();
    const [batchMoving, setBatchMoving] = useState(false);
    const [organizeMode, setOrganizeMode] = useState(false);
    const [importExistingOpen, setImportExistingOpen] = useState(false);
    const loadMoreRef = useRef<HTMLDivElement>(null);
    const [loadedProjectCount, setLoadedProjectCount] = useState(50);
    const [creationError, setCreationError] = useState(false);
    const [coverError, setCoverError] = useState("");
    const exportController = useRef<AbortController | null>(null);
    const [exportProgress, setExportProgress] = useState<CanvasExportProgress | null>(null);
    const [exportError, setExportError] = useState("");
    useEffect(() => () => exportController.current?.abort(), []);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const localProjects = useCanvasStore((state) => state.projects);
    const folders = useCanvasStore((state) => state.folders);
    useEffect(() => {
        if (!hydrated) return;
        void hydrateLocalCanvasProjectsFromBackend();
        void hydrateCanvasLibraryFolders().catch((error) => {
            message.error(error instanceof Error ? error.message : "项目列表读取失败");
        });
    }, [hydrated, message]);
    const projects = useMemo<CanvasLibrarySummary[]>(() => (
        localProjects.map((project) => ({
            ...project,
            title: resolveCanvasProjectDisplayTitle(project, localProjects),
            nodeCount: project.summaryNodeCount ?? project.nodes.length,
            previewNodes: previewNodesForWorkspaceProject(localProjects, project.id),
        }))
    ), [localProjects]);
    const activeProjects = useMemo(() => projects.filter((project) => !project.archivedAt), [projects]);
    const archivedProjects = useMemo(() => projects.filter((project) => Boolean(project.archivedAt)), [projects]);
    const sessionsByCanvas = useWorkspaceMultiProjectStore((state) => state.sessionsByCanvas);
    const activeTasksByCanvas = useWorkspaceMultiProjectStore((state) => state.activeTasksByCanvas);
    const unreadCompletedIds = useWorkspaceMultiProjectStore((state) => state.unreadCompletedIds);
    const liveProjectIds = useMemo(() => {
        const unreadSet = new Set(unreadCompletedIds);
        const ids = new Set<string>();
        for (const project of projects) {
            const activity = summarizeWorkspaceProjectActivity({
                projectId: project.id,
                memberCanvasIds: [project.id],
                sessionsByCanvas,
                activeTasksByCanvas,
                unreadSet,
            });
            if (activity.isLive) ids.add(project.id);
        }
        return ids;
    }, [activeTasksByCanvas, projects, sessionsByCanvas, unreadCompletedIds]);
    const selectedIds = useCanvasUiStore((state) => state.selectedProjectIds);
    const setSelectedIds = useCanvasUiStore((state) => state.setSelectedProjectIds);
    const clearSelectedIds = useCanvasUiStore((state) => state.clearSelectedProjectIds);
    const deleteDialogOpen = useCanvasUiStore((state) => state.deleteProjectIds.length > 0);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);
    const selectedCanvasIds = useMemo(() => {
        const known = new Set(localProjects.map((project) => project.id));
        return [...new Set(selectedIds.filter((id) => known.has(id)))];
    }, [localProjects, selectedIds]);
    const deleteSelectedProjects = () => {
        setDeleteIds(selectedCanvasIds);
    };
    const [historyOpen, setHistoryOpen] = useState(() => searchParams.get("history") === "all" || searchParams.get("history") === "deleted");
    const [legacyArchiveOpen, setLegacyArchiveOpen] = useState(false);
    const [cloudSyncOpen, setCloudSyncOpen] = useState(false);
    const beeftvConn = useOptionalBeefTVConnection();
    const cloudSyncAccountKey = useCloudSyncAccountKey();
    const cloudSyncAvailable = useCloudSyncAvailable();

    useEffect(() => {
        if (!hydrated || searchParams.get("panel") !== "cloud-sync") return;
        if (beeftvConn?.loading) return;
        const clearPanelParam = () => {
            setSearchParams((prev) => {
                if (prev.get("panel") !== "cloud-sync") return prev;
                const next = new URLSearchParams(prev);
                next.delete("panel");
                return next;
            }, { replace: true });
        };
        if (!cloudSyncAccountKey) {
            clearPanelParam();
            navigateToSettings({ section: "account" });
            message.info("登录 BeefTV 账号即可免费启用画布云同步");
            return;
        }
        let cancelled = false;
        void resolveCloudSyncAvailability(cloudSyncAccountKey).then((enabled) => {
            if (cancelled) return;
            clearPanelParam();
            if (enabled) {
                setCloudSyncOpen(true);
            } else {
                message.info("当前账号暂未开通画布云同步");
            }
        });
        return () => {
            cancelled = true;
        };
    }, [beeftvConn?.loading, cloudSyncAccountKey, hydrated, message, searchParams, setSearchParams]);

    const mode = searchParams.get("mode");
    const agentMode = mode === "new" || mode === "recent" || mode === "choose";
    const handoffMode = mode === "handoff";
    const forwardedQuery = agentMode || handoffMode || searchParams.get("agent") === "1" ? `?${searchParams.toString()}` : "";
    const preloadProject = useCallback(() => {
        void loadCanvasProjectPage();
    }, []);
    const enterProject = useCallback(
        (id: string, replace = false) => {
            preloadProject();
            navigate(`/canvas/${id}${forwardedQuery}`, { replace });
        },
        [forwardedQuery, navigate, preloadProject],
    );
    const activeFolder = archivedView || folderFilter === "all" ? undefined : folders.find((folder) => folder.id === folderFilter);
    const effectiveFolderFilter = activeFolder ? activeFolder.id : "all";
    const activeFolderSortMode: ProjectCanvasSortMode = activeFolder ? (sortModesByFolder[activeFolder.id] ?? "name") : "updated";
    const switchRef = useWorkspaceSwitchFade(`${archivedView}:${effectiveFolderFilter}:${activeFolderSortMode}`);
    useEffect(() => {
        if (!hydrated || archivedView || folderFilter === "all" || activeFolder) return;
        setFolderFilter("all");
    }, [activeFolder, archivedView, folderFilter, hydrated]);
    const createAndEnter = () => {
        setCreationError(false);
        if (activeFolder) {
            void createCanvasInProjectFolder(activeFolder.id)
                .then((created) => {
                    if (searchParams.get("stay") !== "1") {
                        collapseCanvasSidebarForNewCanvas();
                        enterProject(created.id, searchParams.get("assetPicker") === "1");
                    }
                })
                .catch((error) => {
                    setCreationError(true);
                    message.error(error instanceof Error ? error.message : "创建画布失败，请重试");
                });
            return;
        }
        const { id, saved } = beginLocalCanvasProject(l("未命名画布", "Untitled Canvas"));
        void saved.then(() => {
            // Only enter after the desktop repository has accepted the new canvas.
            if (searchParams.get("stay") !== "1") {
                collapseCanvasSidebarForNewCanvas();
                enterProject(id, searchParams.get("assetPicker") === "1");
            }
        }).catch((error) => {
            setCreationError(true);
            message.error(error instanceof Error ? error.message : l("创建项目失败，请重试", "Failed to create project. Please try again."));
        });
    };
    const duplicateCanvasProject = useCallback(async (project: CanvasLibrarySummary) => {
        try {
            const { workspaceProjectId } = await duplicateWorkspaceCanvasProject(localProjects, project);
            message.success("项目副本已创建");
            enterProject(workspaceProjectId);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "复制项目失败，请重试");
        }
    }, [enterProject, localProjects, message]);
    const toggleProjectArchive = useCallback(async (project: Pick<CanvasLibrarySummary, "id" | "title" | "archivedAt">, forceNext?: boolean) => {
        const nextArchived = forceNext ?? !project.archivedAt;
        await archiveWorkspaceProjectWithToast({
            id: project.id,
            title: project.title,
            archived: nextArchived,
            isLive: liveProjectIds.has(project.id),
        });
    }, [liveProjectIds]);
    const query = keyword.trim().toLowerCase();
    const filteredProjects = useMemo(() => {
        if (archivedView) {
            const values = query
                ? archivedProjects.filter((project) => project.title.toLowerCase().includes(query))
                : [...archivedProjects];
            values.sort((a, b) => new Date(b.archivedAt || b.updatedAt).getTime() - new Date(a.archivedAt || a.updatedAt).getTime());
            return values;
        }
        // The root library represents uncategorized work alongside folder tiles.
        // Categorized projects must disappear from the root after being moved and
        // only reappear when their folder is opened.
        const scoped = activeProjects.filter((project) => (effectiveFolderFilter === "all" ? !project.folderId : project.folderId === effectiveFolderFilter));
        const values = query ? scoped.filter((project) => project.title.toLowerCase().includes(query)) : [...scoped];
        if (activeFolder) {
            return sortCanvasesInProject(values, activeFolderSortMode, localProjects);
        }
        values.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
        return values;
    }, [activeFolder, activeFolderSortMode, activeProjects, archivedProjects, archivedView, effectiveFolderFilter, query, localProjects]);
    const visibleProjects = filteredProjects.slice(0, loadedProjectCount);
    const hasMore = visibleProjects.length < filteredProjects.length;
    // Folder tiles belong to the root library only. Once a folder is opened,
    // the grid represents that folder's contents; rendering the active folder
    // tile again makes an empty folder look like it contains itself.
    const visibleFolders = !archivedView && effectiveFolderFilter === "all" ? folders : [];
    const searching = query.length > 0;
    const matchingFolders = searching ? visibleFolders.filter((folder) => folder.name.toLowerCase().includes(query)) : visibleFolders;
    const itemCount = filteredProjects.length + matchingFolders.length;
    const showGrid = itemCount > 0 || (!archivedView && !searching);
    const ungroupedActiveProjects = useMemo(
        () => activeProjects.filter((project) => !project.folderId),
        [activeProjects],
    );
    const batchMoveTargetFolders = useMemo(
        () => (activeFolder ? folders.filter((folder) => folder.id !== activeFolder.id) : folders),
        [activeFolder, folders],
    );
    const folderCanvasCount = useMemo(() => {
        const counts = new Map<string, number>();
        for (const project of activeProjects) {
            if (!project.folderId) continue;
            counts.set(project.folderId, (counts.get(project.folderId) ?? 0) + 1);
        }
        return counts;
    }, [activeProjects]);
    const moveCanvasIdsIntoFolder = useCallback(async (canvasIds: string[], targetFolderId?: string, createNewProject?: boolean): Promise<boolean> => {
        const uniqueIds = [...new Set(canvasIds.filter(Boolean))];
        if (!uniqueIds.length || batchMoving) return false;
        setBatchMoving(true);
        try {
            let resolvedFolderId = targetFolderId;
            if (createNewProject) {
                resolvedFolderId = await createCanvasLibraryFolder("未命名项目");
            }
            const moved = await moveWorkspaceCanvasesToFolder(uniqueIds, resolvedFolderId);
            if (moved.length === 0 && !createNewProject) {
                return false;
            }
            clearSelectedIds();
            setOrganizeMode(false);
            if (resolvedFolderId) {
                const folderTitle = useCanvasStore.getState().folders.find((item) => item.id === resolvedFolderId)?.name;
                if (moved.length > 0) {
                    message.success(`已将 ${moved.length} 张画布移入${folderTitle ? `「${folderTitle}」` : "项目"}`);
                }
                if (createNewProject) {
                    setFolderName("未命名项目");
                    setEditingFolderId(resolvedFolderId);
                    setFolderDialogOpen(true);
                }
            } else if (moved.length > 0) {
                message.success(`已将 ${moved.length} 张画布移出项目`);
            }
            return true;
        } catch (error) {
            message.error(error instanceof Error ? error.message : "移动画布失败");
            return false;
        } finally {
            setBatchMoving(false);
        }
    }, [batchMoving, clearSelectedIds, message]);
    const batchMoveSelected = useCallback(
        (targetFolderId?: string, createNewProject?: boolean) =>
            moveCanvasIdsIntoFolder(selectedCanvasIds, targetFolderId, createNewProject),
        [moveCanvasIdsIntoFolder, selectedCanvasIds],
    );
    const saveFolderRename = () => {
        const nextName = folderName.trim() || "未命名项目";
        const id = editingFolderId;
        setFolderName("");
        setEditingFolderId(null);
        setFolderDialogOpen(false);
        if (!id) return;
        void renameCanvasLibraryFolder(id, nextName).catch((error) => {
            message.error(error instanceof Error ? error.message : "项目没有保存成功");
        });
    };
    useEffect(() => {
        setLoadedProjectCount(50);
    }, [archivedView, folderFilter, keyword]);
    useEffect(() => {
        clearSelectedIds();
        setOrganizeMode(false);
        setImportExistingOpen(false);
    }, [archivedView, clearSelectedIds, folderFilter]);
    useEffect(() => {
        const node = loadMoreRef.current;
        if (!node || !hasMore) return;
        const observer = new IntersectionObserver(
            ([entry]) => {
                if (!entry?.isIntersecting) return;
                setLoadedProjectCount((count) => Math.min(count + 50, filteredProjects.length));
            },
            { rootMargin: "600px" },
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, [filteredProjects.length, visibleProjects.length, hasMore]);
    const exportCanvasByIds = async (canvasIds: readonly string[], archiveTitle?: string) => {
        if (exportController.current || !canvasIds.length) return;
        const controller = new AbortController();
        exportController.current = controller;
        setExportError("");
        setExportProgress({ phase: "loading" });
        try {
            let skippedCount = 0;
            const saved = await exportCanvasProjectsByIds(
                canvasIds,
                (id) => loadCanvasProjectForEditing(id),
                {
                    archiveTitle: archiveTitle || `${brandName}画布-${canvasIds.length}个画布`,
                    folders,
                    allowMissingMedia: true,
                    signal: controller.signal,
                    onProgress: setExportProgress,
                    onSkipped: (count) => { skippedCount = count; },
                },
            );
            if (saved !== "cancelled") {
                if (skippedCount > 0) message.warning(`已导出备份，已自动跳过 ${skippedCount} 个缺失或无法读取的素材`);
                else if (saved === "saved" && isWailsNativeShell()) message.success("已保存到所选位置");
            }
        } catch (error) {
            if (controller.signal.aborted) {
                recordDiagnosticEvent({ category: "action", level: "info", code: "canvas_export_cancelled", message: "已取消画布导出" });
            } else {
                setExportError(error instanceof Error ? error.message : "导出失败，请重试");
                recordDiagnosticEvent({ category: "action", level: "error", code: "canvas_export_failed", message: "画布导出失败" });
            }
        } finally {
            exportController.current = null;
            setExportProgress(null);
        }
    };
    const exportSelected = () => exportCanvasByIds([...new Set(selectedIds.filter(Boolean))]);
    const exportWorkspaceProject = (project: CanvasLibrarySummary) => {
        return exportCanvasByIds([project.id], `${project.title || brandName}-项目备份`);
    };
    const downloadWorkspaceProjectMedia = (project: CanvasLibrarySummary) => {
        return downloadCanvasProjectsMediaByIds(
            [project.id],
            async (id) => {
                const cached = useCanvasStore.getState().openProject(id);
                return cached && !cached.summaryOnly ? cached : loadCanvasProjectForEditing(id);
            },
            message,
        );
    };
    const exportFolderProjects = (folder: { id: string; name: string }) => {
        const ids = [...new Set(activeProjects.filter((project) => project.folderId === folder.id).map((project) => project.id))];
        if (!ids.length) {
            message.info("当前项目暂无可导出的画布");
            return Promise.resolve();
        }
        return exportCanvasByIds(ids, `${folder.name}-${ids.length}张画布`);
    };
    const importCanvas = async (file?: File) => {
        if (!file) return;
        const hideLoading = message.loading({ content: "正在解压并准备导入画布...", duration: 0 });
        try {
            const result = await restoreCanvasArchive(file, {
                onProjectProgress: (projectId, progress) => {
                    useSyncProgressStore.getState().setProjectProgress(projectId, progress);
                },
            });
            hideLoading();
            if (result.skippedFiles?.length) {
                message.warning(`已导入 ${result.count} 个画布，跳过 ${result.skippedFiles.length} 项缺失内容`);
            } else {
                message.success(result.storage === "backend"
                    ? `已导入 ${result.count} 个画布`
                    : `已导入 ${result.count} 个画布并保存到本地`);
            }
        } catch (error) {
            hideLoading();
            console.error("导入画布失败", error);
            message.error(error instanceof Error ? `导入失败：${error.message}` : "导入失败，请选择有效的画布压缩包");
        } finally {
            if (inputRef.current) inputRef.current.value = "";
        }
    };

    useEffect(() => {
        if (!canAutoOpenCanvasEntry({ hydrated, alreadyOpened: autoOpenRef.current, mode, canvasHealth })) return;
        autoOpenRef.current = true;
        const recentTarget = activeProjects[0]?.id || projects[0]?.id;
        if (mode === "recent" && recentTarget) {
            enterProject(recentTarget);
            return;
        }
        const { id, saved } = beginLocalCanvasProject(l("未命名画布", "Untitled Canvas"));
        void saved.then(() => {
            collapseCanvasSidebarForNewCanvas();
            enterProject(id, searchParams.get("assetPicker") === "1");
        }).catch((error) => {
            setCreationError(true);
            message.error(error instanceof Error ? error.message : l("创建项目失败，请重试", "Failed to create project. Please try again."));
        });
    }, [activeProjects, hydrated, message, mode, projects, canvasHealth, enterProject, searchParams]);

    if (!creationError && !canvasHealth.error && (mode === "new" || mode === "recent" || mode === "handoff")) return <main className="flex h-full items-center justify-center bg-background text-sm text-stone-500">{l("正在打开画布...", "Opening canvas…")}</main>;

    return (
        <WorkspacePage className="studio-collection-page lib-tv-project-page">
            <PageHeader
                title={archivedView ? l("已归档", "Archived") : activeFolder?.name || l("全部项目", "All Projects")}
                meta={hydrated && !canvasHealth.error ? (
                    <span className="libtv-project-count" title={searching ? l("当前层级的搜索结果", "Matching items") : l("当前层级的项目和画布", "Projects and canvases")}>{itemCount}</span>
                ) : undefined}
                leading={archivedView ? (
                    <button type="button" className="libtv-project-breadcrumb-button" onClick={() => setArchivedView(false)}>{l("全部项目 /", "All Projects /")}</button>
                ) : activeFolder ? (
                    <button type="button" className="libtv-project-breadcrumb-button" onClick={() => setFolderFilter("all")}>{l("全部项目 /", "All Projects /")}</button>
                ) : undefined}
                actions={(
                    <div className="libtv-project-actions">
                    {!archivedView && !activeFolder ? (
                        <Button
                            variant={organizeMode ? "default" : "primary"}
                            className="libtv-project-new"
                            aria-label={l("新建项目", "New Folder")}
                            disabled={!hydrated}
                            onMouseDown={(event) => {
                                // Keep the search input from collapsing between pointer down and click.
                                if (event.currentTarget.parentElement?.querySelector(".workspace-expandable-search:focus-within")) event.preventDefault();
                            }}
                            onClick={() => {
                                const defaultName = l("未命名项目", "Untitled Project");
                                void createCanvasLibraryFolder(defaultName).then((newId) => {
                                    setFolderName(defaultName);
                                    setEditingFolderId(newId);
                                    setFolderDialogOpen(true);
                                }).catch((error) => {
                                    message.error(error instanceof Error ? error.message : l("项目没有保存成功", "Failed to save project"));
                                });
                            }}
                        >
                            <span className="libtv-project-new-content">
                                <FolderPlus size={16} aria-hidden="true" />
                                <span className="libtv-project-new-label">{l("新建项目", "New Project")}</span>
                            </span>
                        </Button>
                    ) : null}
                    <ExpandableSearch value={keyword} placeholder={archivedView ? l("搜索已归档项目", "Search archived projects") : l("搜索项目", "Search projects")} onChange={setKeyword} />
                    {archivedView ? (
                        <Button
                            icon={<Archive />}
                            variant="primary"
                            aria-pressed
                            onClick={() => setArchivedView(false)}
                        >
                            {l("返回全部项目", "Back to All Projects")}
                        </Button>
                    ) : null}
                    {!archivedView && organizeMode ? (
                        <Button
                            className="libtv-project-done"
                            icon={<CheckSquare className="size-3.5" />}
                            variant="primary"
                            disabled={!hydrated}
                            onClick={() => {
                                setOrganizeMode(false);
                                clearSelectedIds();
                            }}
                        >
                            {l("完成整理", "Done")}
                        </Button>
                    ) : null}
                    {!archivedView && activeFolder && ungroupedActiveProjects.length > 0 ? (
                        <Button
                            icon={<FolderInput className="size-3.5" />}
                            disabled={!hydrated}
                            onClick={() => setImportExistingOpen(true)}
                        >
                            {l("移入已有画布", "Add Existing Canvases")}
                        </Button>
                    ) : null}
                    {!archivedView && activeFolder ? (
                        <Dropdown
                            trigger={["click"]}
                            placement="bottomRight"
                            menu={{
                                items: (["name", "updated", "created"] as const).map((sortKey) => ({
                                    key: sortKey,
                                    label: (
                                        <span className="workspace-group-menu-row">
                                            <span>{projectCanvasSortModeLabel(sortKey)}</span>
                                            {activeFolderSortMode === sortKey ? <Check size={13} aria-hidden="true" /> : null}
                                        </span>
                                    ),
                                    onClick: () => { writeProjectSortMode(activeFolder.id, sortKey); },
                                })),
                            }}
                        >
                            <Button icon={<ArrowUpDown />}>{projectCanvasSortModeLabel(activeFolderSortMode)}</Button>
                        </Dropdown>
                    ) : null}
                    <Dropdown
                        trigger={["click"]}
                        placement="bottomRight"
                        classNames={{ root: "project-library-menu" }}
                        menu={{
                            items: [
                                ...(!archivedView && !organizeMode && visibleProjects.length > 0
                                    ? [{
                                        key: "organize",
                                        icon: <CheckSquare className="size-3.5" />,
                                        label: l("整理画布", "Organize Canvases"),
                                        disabled: !hydrated,
                                        onClick: () => setOrganizeMode(true),
                                    }]
                                    : []),
                                {
                                    key: "archived",
                                    icon: <Archive className="size-3.5" />,
                                    label: archivedView ? l("退出已归档", "Exit Archive") : archivedProjects.length > 0 ? l(`已归档 (${archivedProjects.length})`, `Archived (${archivedProjects.length})`) : l("已归档", "Archived"),
                                    onClick: () => {
                                        if (archivedView) {
                                            setArchivedView(false);
                                        } else {
                                            setFolderFilter("all");
                                            setArchivedView(true);
                                        }
                                    },
                                },
                                ...(cloudSyncAvailable
                                    ? [{
                                        key: "cloud-sync",
                                        icon: <Cloud className="size-3.5" />,
                                        label: l("云同步", "Cloud Sync"),
                                        disabled: !hydrated,
                                        onClick: () => setCloudSyncOpen(true),
                                    }]
                                    : []),
                                {
                                    key: "import",
                                    icon: <Upload className="size-3.5" />,
                                    label: l("导入画布", "Import Canvas"),
                                    disabled: !hydrated,
                                    onClick: () => inputRef.current?.click(),
                                },
                                { type: "divider" },
                                {
                                    key: "legacy",
                                    icon: <FolderClock className="size-3.5" />,
                                    label: l("旧创作对话", "Legacy Chats"),
                                    onClick: () => setLegacyArchiveOpen(true),
                                },
                                {
                                    key: "recycle",
                                    icon: <Trash2 className="size-3.5" />,
                                    label: l("回收站", "Trash"),
                                    onClick: () => setHistoryOpen(true),
                                },
                            ],
                        }}
                    >
                        <Button icon={<MoreHorizontal className="size-4" />} aria-label={l("更多项目操作", "More project actions")} title={l("更多操作", "More actions")} />
                    </Dropdown>
                    </div>
                )}
            />

            <div ref={switchRef} className="collection-content">
                {organizeMode || selectedIds.length || exportProgress ? (
                    <div className="collection-selection-bar">
                        <strong className="mr-auto font-medium">
                            {exportProgress
                                ? l("正在导出画布", "Exporting canvases")
                                : selectedCanvasIds.length > 0
                                    ? l(`已选 ${selectedCanvasIds.length} 张画布`, `${selectedCanvasIds.length} selected`)
                                    : activeFolder
                                        ? l("点选画布可批量移至其他项目、移出项目或导出", "Select canvases to move, remove from folder, or export")
                                        : l("点选画布可批量归入项目，也可直接拖到项目卡片上", "Select canvases to organize, or drag them onto a project card")}
                        </strong>
                        {!archivedView && !exportProgress && visibleProjects.length > 0 ? (
                            <Button
                                size="sm"
                                disabled={!hydrated || batchMoving}
                                onClick={() => {
                                    const visibleIds = visibleProjects.map((item) => item.id);
                                    const allSelected = visibleIds.every((id) => selectedIds.includes(id));
                                    if (allSelected) clearSelectedIds();
                                    else setSelectedIds(visibleIds);
                                }}
                            >
                                {visibleProjects.every((item) => selectedIds.includes(item.id)) ? l("取消全选", "Deselect All") : l("全选本页", "Select All")}
                            </Button>
                        ) : null}
                        {!archivedView && !exportProgress ? (
                            <Dropdown
                                trigger={["click"]}
                                placement="bottomRight"
                                disabled={!hydrated || selectedCanvasIds.length === 0}
                                menu={{
                                    items: [
                                        ...batchMoveTargetFolders.map((folder) => ({
                                            key: `batch-move:${folder.id}`,
                                            label: folder.name,
                                            onClick: () => { void batchMoveSelected(folder.id); },
                                        })),
                                        ...(activeFolder
                                            ? [
                                                  ...(batchMoveTargetFolders.length > 0 ? [{ type: "divider" as const }] : []),
                                                  {
                                                      key: "batch-move:root",
                                                      icon: <FolderMinus size={14} />,
                                                      label: l("移出项目（设为散画布）", "Remove from project"),
                                                      onClick: () => { void batchMoveSelected(undefined); },
                                                  },
                                              ]
                                            : []),
                                        ...(batchMoveTargetFolders.length > 0 || activeFolder ? [{ type: "divider" as const }] : []),
                                        {
                                            key: "batch-move:new",
                                            icon: <FolderPlus size={14} />,
                                            label: l("新建项目并移入", "New project & move"),
                                            onClick: () => { void batchMoveSelected(undefined, true); },
                                        },
                                    ],
                                }}
                            >
                                <Button size="sm" variant={selectedCanvasIds.length > 0 ? "primary" : "default"} disabled={!hydrated || selectedCanvasIds.length === 0} loading={batchMoving} icon={<FolderInput className="size-3.5" />}>
                                    {l("移入项目", "Move to Project")}
                                </Button>
                            </Dropdown>
                        ) : null}
                        <Button size="sm" aria-label={l("导出", "Export")} disabled={!hydrated || batchMoving || selectedCanvasIds.length === 0} loading={Boolean(exportProgress)} icon={<Download className="size-3.5" />} onClick={() => void exportSelected()}>
                            {l("导出", "Export")}
                        </Button>
                        {exportProgress ? <>
                            <span className="text-sm text-foreground/65" role="status" aria-live="polite">{canvasExportProgressLabel(exportProgress)}</span>
                            <Button size="sm" disabled={exportProgress.phase === "saving"} onClick={() => exportController.current?.abort()}>{l("取消导出", "Cancel Export")}</Button>
                        </> : null}
                        <Button size="sm" danger disabled={!hydrated || batchMoving || Boolean(exportProgress) || selectedCanvasIds.length === 0} onClick={deleteSelectedProjects}>
                            {l("删除", "Delete")}
                        </Button>
                    </div>
                ) : null}

                {exportError ? <p role="alert" className="mb-4 whitespace-pre-wrap break-words text-sm text-destructive">{exportError}</p> : null}
                {coverError ? (
                    <div className="sticky top-2 z-10 mb-4">
                        <Callout tone="error" title={coverError} onClose={() => setCoverError("")} />
                    </div>
                ) : null}

                {canvasHealth.error && (showGrid || !hydrated) ? <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 text-sm"><span>{canvasHealth.error}</span><Button loading={canvasHealth.loading} onClick={() => void hydrateLocalCanvasProjectsFromBackend()}>{l("重试加载", "Retry")}</Button></div> : null}
                {!hydrated ? (
                    <WorkspaceLoadingState label={l("正在恢复画布", "Loading canvases")} detail={l("读取本地工作区画布", "Reading workspace canvases")} />
                ) : showGrid ? (
                    <LibraryClock>
                        <CollectionGrid className="canvas-collection-grid">
                            {!archivedView && !searching ? (
                                <button type="button" className="libtv-create-project-card" onClick={createAndEnter}>
                                    <Plus aria-hidden="true" />
                                    <strong>{l("新建画布", "New Canvas")}</strong>
                                </button>
                            ) : null}
                            {matchingFolders.map((folder) => (
                                <CanvasLibraryFolderTile
                                    key={folder.id}
                                    folder={folder}
                                    canvasCount={folderCanvasCount.get(folder.id) ?? 0}
                                    onOpen={() => { setKeyword(""); setFolderFilter(folder.id); }}
                                    onRename={() => { setFolderName(folder.name); setEditingFolderId(folder.id); setFolderDialogOpen(true); }}
                                    onExport={() => void exportFolderProjects(folder)}
                                    onDelete={() => setDeletingFolder({ id: folder.id, name: folder.name })}
                                    onDropCanvases={(ids) => { void moveCanvasIdsIntoFolder(ids, folder.id); }}
                                    onCoverError={(error) => setCoverError(error && `「${folder.name}」：${error}`)}
                                    onCoverChange={(dataUrl) => {
                                        void persistCanvasFolderCover(folder.id, dataUrl).then(() => {
                                            message.success("项目封面已更新");
                                        }).catch((error) => {
                                            message.error(error instanceof Error ? error.message : "封面没有保存成功");
                                        });
                                    }}
                                />
                            ))}
                            {visibleProjects.map((project) => (
                                <CanvasFolderCard
                                    key={project.id}
                                    project={project}
                                    organizeMode={organizeMode}
                                    onCoverError={(error) => setCoverError(error && `「${project.title}」：${error}`)}
                                    folders={folders}
                                    onMoveToFolder={(folderId) => {
                                        void moveCanvasIdsIntoFolder([project.id], folderId);
                                    }}
                                    onDuplicate={() => duplicateCanvasProject(project)}
                                    onDownloadMedia={() => { void downloadWorkspaceProjectMedia(project); }}
                                    onExport={() => exportWorkspaceProject(project)}
                                    onToggleArchive={() => toggleProjectArchive(project)}
                                    onDelete={() => {
                                        setDeleteIds([project.id]);
                                    }}
                                    onOpenInNewWindow={() => {
                                        void openWorkspaceWindowWithFeedback(
                                            { path: `/canvas/${encodeURIComponent(project.id)}`, title: project.title },
                                            message,
                                        );
                                    }}
                                    onClick={() => enterProject(project.id)}
                                    onPrefetch={preloadProject}
                                />
                            ))}
                        </CollectionGrid>
                    </LibraryClock>
                ) : (
                    <WorkspaceState
                        className="project-library-empty"
                        icon="canvas"
                        title={
                            canvasHealth.error
                                ? l("项目暂时无法加载", "Unable to load projects")
                                : archivedView
                                    ? (searching ? l("没有匹配的已归档项目", "No matching archived projects") : l("暂无已归档项目", "No archived projects"))
                                    : (searching ? (activeFolder ? l("没有匹配的画布", "No matching canvases") : l("没有匹配的项目或画布", "No matching projects or canvases")) : l("让第一个想法落在画布上", "Bring your first idea onto the canvas"))
                        }
                        description={
                            canvasHealth.error
                                || (archivedView
                                    ? (searching ? l("换一个名称试试。", "Try another search keyword.") : l("归档后，画布与对话记录都会保留。", "Archived canvases and chat histories stay safely preserved."))
                                    : (searching ? l("换一个名称或重置筛选条件。", "Try another keyword or clear filters.") : l("图片、分镜和灵感，都可以在这里自由组织。", "Organize shots, visual references, and storyboards freely.")))
                        }
                        action={
                            canvasHealth.error
                                ? <Button loading={canvasHealth.loading} onClick={() => void hydrateLocalCanvasProjectsFromBackend()}>{l("重试加载", "Retry")}</Button>
                                : searching
                                    ? <Button onClick={() => setKeyword("")}>{l("清空搜索", "Clear Search")}</Button>
                                    : archivedView
                                        ? <Button onClick={() => setArchivedView(false)}>{l("返回全部项目", "Back to All Projects")}</Button>
                                        : (effectiveFolderFilter === "all" ? <Button variant="primary" icon={<Plus />} disabled={!hydrated} onClick={createAndEnter}>{l("开始创作", "New Canvas")}</Button> : undefined)
                        }
                    />
                )}
                {hydrated && visibleProjects.length > 0 && hasMore ? (
                    <div ref={loadMoreRef} className="library-load-more" aria-live="polite">
                        {l("继续下滑加载更多", "Scroll down to load more")}
                    </div>
                ) : null}
            </div>

            <input ref={inputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importCanvas(event.target.files?.[0])} />
            <AppNameModal
                title={l("命名项目", "Name Project")}
                label={l("项目名称", "Project Name")}
                open={folderDialogOpen}
                value={folderName}
                onChange={setFolderName}
                onCancel={() => { setFolderDialogOpen(false); setEditingFolderId(null); setFolderName(""); }}
                onSave={saveFolderRename}
            />
            <RecycleBinDialog open={historyOpen} onClose={() => setHistoryOpen(false)} />
            <CloudSyncModal
                open={cloudSyncOpen}
                onClose={() => setCloudSyncOpen(false)}
            />
            {activeFolder ? (
                <ImportExistingCanvasesModal
                    open={importExistingOpen}
                    folderName={activeFolder.name}
                    canvases={ungroupedActiveProjects}
                    moving={batchMoving}
                    onCancel={() => setImportExistingOpen(false)}
                    onConfirm={async (ids) => {
                        const ok = await moveCanvasIdsIntoFolder(ids, activeFolder.id);
                        if (ok) setImportExistingOpen(false);
                    }}
                />
            ) : null}
            {legacyArchiveOpen ? <CreationConversationArchiveDrawer onClose={() => setLegacyArchiveOpen(false)} /> : null}
            {deletingFolder ? <CanvasDeleteConfirmation title={l(`删除项目「${deletingFolder.name}」？`, `Delete project "${deletingFolder.name}"?`)}
                description={l(
                    `将删除此项目及其中 ${localProjects.filter((project) => project.folderId === deletingFolder.id && !project.archivedAt).length} 张活跃画布，画布里的节点和连线也会一起移除（已归档画布不受影响，会自动转为未分组）。`,
                    `This deletes the project and ${localProjects.filter((project) => project.folderId === deletingFolder.id && !project.archivedAt).length} active canvases inside it. Archived canvases will be ungrouped.`,
                )}
                onCancel={() => setDeletingFolder(null)} onConfirm={async () => {
                    const folderId = deletingFolder.id;
                    const { deletedCanvasIds } = await deleteWorkspaceProjectFolder(folderId);
                    message.success(deletedCanvasIds.length ? l(`已删除项目及其中 ${deletedCanvasIds.length} 张画布`, `Deleted project and ${deletedCanvasIds.length} canvases`) : l("项目已删除", "Project deleted"));
                }} /> : null}
            {deleteDialogOpen ? <Suspense fallback={null}><CanvasDeleteProjectsDialog /></Suspense> : null}
        </WorkspacePage>
    );
}
