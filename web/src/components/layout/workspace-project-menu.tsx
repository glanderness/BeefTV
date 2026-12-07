import { App, Dropdown, type MenuProps } from "antd";
import { Copy, Download, ExternalLink, Pencil, Trash2 } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";

import { canvasIdsForWorkspaceProjects, canvasWorkspaceProjectId } from "@/lib/canvas/canvas-workspace-project";
import { useAssetStore } from "@/stores/use-asset-store";
import { useCanvasUiStore } from "@/stores/canvas/use-canvas-ui-store";
import { useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";

type Project = Pick<CanvasProject, "id" | "title" | "workspaceProjectId">;

export function openProjectMenuFromKeyboard(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    const { left, bottom } = event.currentTarget.getBoundingClientRect();
    event.currentTarget.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: left + 10, clientY: bottom,
    }));
}

export function WorkspaceProjectContextMenu({ children, items, disabled }: {
    children: ReactElement;
    items: MenuProps["items"];
    disabled: boolean;
}) {
    const [open, setOpen] = useState(false);
    return <Dropdown trigger={["contextMenu"]} placement="bottomLeft" autoFocus disabled={disabled}
        open={open && !disabled} onOpenChange={setOpen} destroyOnHidden transitionName=""
        popupRender={menu => open && !disabled ? menu : <div />}
        menu={{ items, triggerSubMenuAction: "click", motion: { motionName: "" }, style: { minWidth: 140 }, "aria-label": "项目操作" }}>
        {children}
    </Dropdown>;
}

export function useWorkspaceProjectMenu(
    projects: readonly CanvasProject[],
    activeCanvasId: string,
    onActiveProjectDeleted: () => void,
    onOpenInNewWindow?: (project: Project) => void,
) {
    const { message } = App.useApp();
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [actionError, setActionError] = useState("");
    const running = useRef(false);
    const active = useRef(activeCanvasId);
    active.current = activeCanvasId;
    const canvasCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const project of projects) {
            const id = canvasWorkspaceProjectId(project);
            counts.set(id, (counts.get(id) ?? 0) + 1);
        }
        return counts;
    }, [projects]);

    const run = async (action: () => Promise<void>, fallbackError: string) => {
        if (running.current) return;
        running.current = true;
        setBusy(true);
        setActionError("");
        try {
            await action();
        } catch (error) {
            setActionError(error instanceof Error ? error.message : fallbackError);
        } finally {
            running.current = false;
            setBusy(false);
        }
    };

    const finishRename = (id: string, title: string | null) => {
        setRenamingId(current => current === id ? null : current);
        if (!title) return;
        void run(async () => {
            const { renameWorkspaceCanvasProject } = await import("@/services/workspace-project-repository");
            await renameWorkspaceCanvasProject(id, title);
        }, "重命名失败，请重试");
    };

    const deleteProject = (id: string) => void run(async () => {
        const ids = canvasIdsForWorkspaceProjects(useCanvasStore.getState().projects, [id]);
        if (!ids.length) return;
        const { deleteWorkspaceCanvasProjects, PartialCanvasDeleteError } = await import("@/services/workspace-project-repository");
        let deletedIds = ids;
        try {
            await deleteWorkspaceCanvasProjects(ids);
        } catch (error) {
            deletedIds = error instanceof PartialCanvasDeleteError ? error.deletedIds : [];
            throw error;
        } finally {
            if (deletedIds.length) {
                void useAssetStore.getState().cleanupImages().catch((error) => {
                    console.warn("画布删除后的本地媒体清理已跳过", error);
                });
                useCanvasUiStore.getState().removeSelectedProjectIds(deletedIds);
                if (deletedIds.includes(active.current)) onActiveProjectDeleted();
            }
        }
        message.success("项目已删除");
    }, "删除失败，请重试");

    const itemsFor = (project: Project): MenuProps["items"] => {
        const canvasCount = canvasCounts.get(canvasWorkspaceProjectId(project)) ?? 0;
        return [
            ...(onOpenInNewWindow ? [{
                key: "open-new-window",
                label: "在新窗口打开",
                icon: <ExternalLink size={15} aria-hidden="true" />,
                disabled: busy,
                onClick: () => onOpenInNewWindow(project),
            }] : []),
            {
                key: "rename", label: "重命名", icon: <Pencil size={15} aria-hidden="true" />, disabled: busy,
                onClick: () => setRenamingId(project.id),
            },
            {
                key: "duplicate", label: "创建副本", icon: <Copy size={15} aria-hidden="true" />, disabled: busy,
                onClick: () => void run(async () => {
                    const { duplicateWorkspaceCanvasProject } = await import("@/services/workspace-project-repository");
                    const { count } = await duplicateWorkspaceCanvasProject(useCanvasStore.getState().projects, project);
                    message.success(`项目副本已创建，共 ${count} 张画布`);
                }, "创建副本失败，请重试"),
            },
            {
                key: "delete", label: "删除", icon: <Trash2 size={15} aria-hidden="true" />, disabled: busy || canvasCount === 0,
                children: [{
                    key: "confirm-delete",
                    label: "确认删除",
                    extra: `${canvasCount} 张画布`,
                    danger: true,
                    onClick: () => deleteProject(project.id),
                }],
            },
            {
                key: "export", label: "导出", icon: <Download size={15} aria-hidden="true" />, disabled: busy,
                onClick: () => void run(async () => {
                    const { projects, folders } = useCanvasStore.getState();
                    const ids = canvasIdsForWorkspaceProjects(projects, [project.id]);
                    const [{ exportCanvasProjectsByIds }, { loadCanvasProjectForEditing }] = await Promise.all([
                        import("@/lib/canvas/canvas-export"),
                        import("@/services/local-workspace-sync"),
                    ]);
                    await exportCanvasProjectsByIds(ids, loadCanvasProjectForEditing, {
                        folders,
                        allowMissingMedia: true,
                        onSkipped: count => message.warning(`已导出备份，已自动跳过 ${count} 个缺失或无法读取的素材`),
                    });
                }, "导出失败，请重试"),
            },
        ];
    };

    return { itemsFor, renamingId, finishRename, actionError, dismissError: () => setActionError("") };
}

export function WorkspaceProjectNameInput({ title, onFinish }: { title: string; onFinish: (title: string | null) => void }) {
    const finished = useRef(false);
    const finish = (value: string | null) => {
        if (finished.current) return;
        finished.current = true;
        const next = value?.trim();
        onFinish(next && next !== title ? next : null);
    };

    return (
        <input type="text" className="workspace-active-project-name-input" aria-label="项目名称"
            defaultValue={title} autoFocus onFocus={event => event.currentTarget.select()}
            onBlur={event => finish(event.currentTarget.value)}
            onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key !== "Enter" && event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                finish(event.key === "Enter" ? event.currentTarget.value : null);
            }}
        />
    );
}
