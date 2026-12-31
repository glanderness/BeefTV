import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import {
    Archive,
    ArrowUpRight,
    Check,
    Copy,
    Download,
    ExternalLink,
    FolderInput,
    FolderMinus,
    FolderPlus,
    ImageDown,
    MessageSquare,
    MoreVertical,
    Pencil,
    Trash2,
} from "lucide-react";

import { writeDraggedCanvasIds } from "@/lib/canvas/canvas-drag-move";
import { resolveCanvasProjectDisplayTitle } from "@/lib/canvas/canvas-workspace-project";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import type { CanvasFolder, CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { WorkspaceProjectActivity } from "@/stores/use-workspace-multi-project-store";
import { Tooltip } from "@/components/ui/base/tooltip";
import { useI18n } from "@/i18n";

export type WorkspaceProjectRowProps = {
    project: CanvasProject;
    allProjects: readonly CanvasProject[];
    folders: readonly CanvasFolder[];
    activity?: WorkspaceProjectActivity;
    isCurrent: boolean;
    indented?: boolean;
    projectBadge?: string;
    onCanvasRoute: boolean;
    isMenuOpen: boolean;
    isEditing: boolean;
    editingTitle: string;
    isArchiving: boolean;
    isBusy: boolean;
    onOpenMenuChange: (open: boolean) => void;
    onEditingTitleChange: (value: string) => void;
    onStartRename: () => void;
    onCommitRename: () => void;
    onCancelRename: () => void;
    onOpen: (targetCanvasId: string, destination?: "default" | "canvas" | "studio") => void;
    onOpenInNewWindow: (targetCanvasId: string, title: string) => void;
    onDuplicate: () => void;
    onDownloadMedia: () => void;
    onExport: () => void;
    onArchive: () => void;
    onDelete: () => void;
    onMoveToFolder: (folderId?: string) => void;
    onCreateFolderAndMove: () => void;
};

export function WorkspaceProjectRow({
    project,
    allProjects,
    folders,
    activity,
    isCurrent,
    indented = false,
    projectBadge,
    onCanvasRoute,
    isMenuOpen,
    isEditing,
    editingTitle,
    isArchiving,
    isBusy,
    onOpenMenuChange,
    onEditingTitleChange,
    onStartRename,
    onCommitRename,
    onCancelRename,
    onOpen,
    onOpenInNewWindow,
    onDuplicate,
    onDownloadMedia,
    onExport,
    onArchive,
    onDelete,
    onMoveToFolder,
    onCreateFolderAndMove,
}: WorkspaceProjectRowProps) {
    const { l } = useI18n();
    const dotPhase = activity?.phase ?? "idle";
    const hasLiveState = dotPhase !== "idle";
    const isLive = Boolean(activity?.isLive);
    const subtitle = activity?.subtitle ?? "";
    const targetCanvasId = activity?.targetCanvasId ?? project.id;
    const label = resolveCanvasProjectDisplayTitle(project, allProjects);
    const inProject = Boolean(project.folderId && folders.some((folder) => folder.id === project.folderId));
    const unitNoun = l("画布", "canvas");

    const moveMenuChildren: NonNullable<MenuProps["items"]> = [
        ...folders.map((folder) => ({
            key: `move:${folder.id}`,
            label: (
                <span className="workspace-group-menu-row">
                    <span className="truncate max-w-[150px]">{folder.name}</span>
                    {project.folderId === folder.id ? <Check size={13} aria-hidden="true" /> : null}
                </span>
            ),
            onClick: () => {
                if (project.folderId !== folder.id) onMoveToFolder(folder.id);
            },
        })),
        ...(inProject
            ? [
                  ...(folders.length > 0 ? [{ type: "divider" as const }] : []),
                  {
                      key: "move:root",
                      icon: <FolderMinus size={13.5} strokeWidth={1.8} />,
                      label: l("移出项目（设为散画布）", "Remove from project"),
                      onClick: () => onMoveToFolder(undefined),
                  },
              ]
            : []),
        ...(folders.length > 0 || inProject ? [{ type: "divider" as const }] : []),
        {
            key: "move:new-project",
            icon: <FolderPlus size={13.5} strokeWidth={1.8} />,
            label: l("新建项目并移入", "New project & move"),
            onClick: onCreateFolderAndMove,
        },
    ];

    const rowMenuItems: MenuProps["items"] = [
        {
            key: "new-window",
            icon: <ExternalLink size={14} strokeWidth={1.8} />,
            label: l("在新窗口打开", "Open in new window"),
            onClick: () => onOpenInNewWindow(targetCanvasId, label),
        },
        ...(!(isEmbeddedRuntime() && onCanvasRoute)
            ? [{
                key: "switch-view",
                icon: onCanvasRoute
                    ? <MessageSquare size={14} strokeWidth={1.8} />
                    : <ArrowUpRight size={14} strokeWidth={1.8} />,
                label: onCanvasRoute ? l("切到 Agent 对话", "Switch to Agent chat") : l("在画布中打开", "Open in canvas"),
                onClick: () => onOpen(targetCanvasId, onCanvasRoute ? "studio" : "canvas"),
            }]
            : []),
        {
            key: "move-to-project",
            icon: <FolderInput size={14} strokeWidth={1.8} />,
            label: inProject ? l("移至其他项目", "Move to another project") : l("移入项目", "Move to project"),
            children: moveMenuChildren,
        },
        { type: "divider" },
        {
            key: "rename",
            icon: <Pencil size={14} strokeWidth={1.8} />,
            label: l("重命名", "Rename"),
            onClick: onStartRename,
        },
        {
            key: "duplicate",
            icon: <Copy size={14} strokeWidth={1.8} />,
            label: l("创建副本", "Duplicate"),
            onClick: onDuplicate,
        },
        {
            key: "download-media",
            icon: <ImageDown size={14} strokeWidth={1.8} />,
            label: l("下载全部素材", "Download all media"),
            disabled: isBusy,
            onClick: onDownloadMedia,
        },
        {
            key: "export",
            icon: <Download size={14} strokeWidth={1.8} />,
            label: l(`导出${unitNoun}`, `Export ${unitNoun}`),
            disabled: isBusy,
            onClick: onExport,
        },
        {
            key: "archive",
            icon: <Archive size={14} strokeWidth={1.8} />,
            label: isLive
                ? l(`归档${unitNoun}（运行中不可归档）`, `Archive ${unitNoun} (running)`)
                : l(`归档${unitNoun}`, `Archive ${unitNoun}`),
            disabled: isLive || isArchiving,
            onClick: onArchive,
        },
        { type: "divider" },
        {
            key: "delete",
            icon: <Trash2 size={14} strokeWidth={1.8} />,
            danger: true,
            label: l(`删除${unitNoun}`, `Delete ${unitNoun}`),
            onClick: onDelete,
        },
    ];

    const tooltipParts = [label, projectBadge, subtitle].filter(Boolean);

    return (
        <Dropdown
            trigger={["click"]}
            placement="rightTop"
            align={{ overflow: { adjustX: true, shiftX: true, shiftY: true } }}
            disabled={isEditing}
            open={isMenuOpen && !isEditing}
            onOpenChange={(open) => {
                if (!open) onOpenMenuChange(false);
            }}
            destroyOnHidden
            classNames={{ root: "workspace-project-row-dropdown" }}
            menu={{
                items: rowMenuItems,
                onClick: ({ domEvent }) => domEvent.stopPropagation(),
                "aria-label": l(`${unitNoun}操作`, "Canvas actions"),
            }}
        >
            <div
                className="workspace-active-project-row"
                draggable={!isEditing && !isBusy}
                onDragStart={(event) => {
                    if (isEditing || isBusy) {
                        event.preventDefault();
                        return;
                    }
                    writeDraggedCanvasIds(event.dataTransfer, [project.id]);
                }}
                data-current={isCurrent ? "true" : "false"}
                data-indented={indented ? "true" : "false"}
                data-menu-open={isMenuOpen ? "true" : "false"}
                data-editing={isEditing ? "true" : "false"}
                onContextMenu={(event) => {
                    if (isEditing) return;
                    event.preventDefault();
                    onOpenMenuChange(true);
                }}
            >
                {isEditing ? (
                    <input
                        type="text"
                        className="workspace-active-project-rename-input"
                        aria-label={l(`重命名${unitNoun} ${label}`, `Rename ${unitNoun} ${label}`)}
                        value={editingTitle}
                        autoFocus
                        onFocus={(event) => event.currentTarget.select()}
                        onChange={(event) => onEditingTitleChange(event.target.value)}
                        onBlur={onCommitRename}
                        onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                            if (event.key === "Enter") {
                                event.preventDefault();
                                event.stopPropagation();
                                onCommitRename();
                            } else if (event.key === "Escape") {
                                event.preventDefault();
                                event.stopPropagation();
                                onCancelRename();
                            }
                        }}
                    />
                ) : (
                    <>
                        <button
                            type="button"
                            className="workspace-active-project-main"
                            title={tooltipParts.join(" · ")}
                            onClick={() => onOpen(targetCanvasId)}
                            onKeyDown={(event) => {
                                if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
                                event.preventDefault();
                                onOpenMenuChange(true);
                            }}
                        >
                            <span className="workspace-active-project-title">{label}</span>
                            {projectBadge ? (
                                <span className="workspace-active-project-parent-tag">{projectBadge}</span>
                            ) : null}
                        </button>
                        <div className="workspace-active-project-trail">
                            {hasLiveState ? (
                                <span className="workspace-active-project-dot-slot" aria-hidden="true">
                                    <span
                                        className="workspace-project-status-dot"
                                        data-phase={dotPhase}
                                        title={subtitle || undefined}
                                    />
                                </span>
                            ) : null}
                            <div className="workspace-active-project-actions">
                                <Tooltip
                                    title={isLive ? l("运行中，完成后可归档", "Running — archive once complete") : l("归档", "Archive")}
                                    delay={350}
                                    placement="top"
                                >
                                    <button
                                        type="button"
                                        className="workspace-active-project-action-btn"
                                        aria-label={l(`归档${unitNoun} ${label}`, `Archive ${unitNoun} ${label}`)}
                                        disabled={isLive || isArchiving}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            onArchive();
                                        }}
                                    >
                                        <Archive size={14.5} strokeWidth={1.75} aria-hidden="true" />
                                    </button>
                                </Tooltip>
                                <Tooltip
                                    title={isMenuOpen ? "" : l("更多选项", "More options")}
                                    delay={350}
                                    placement="top"
                                >
                                    <button
                                        type="button"
                                        className="workspace-active-project-more-btn"
                                        aria-label={l(`更多选项 ${label}`, `More options ${label}`)}
                                        aria-haspopup="menu"
                                        aria-expanded={isMenuOpen}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            onOpenMenuChange(!isMenuOpen);
                                        }}
                                    >
                                        <MoreVertical size={14} strokeWidth={1.9} aria-hidden="true" />
                                    </button>
                                </Tooltip>
                            </div>
                        </div>
                    </>
                )}
            </div>
        </Dropdown>
    );
}
