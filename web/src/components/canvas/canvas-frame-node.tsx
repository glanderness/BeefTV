import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronDown, Download, FolderOpen, Layers3, LoaderCircle, Pencil, Play, Video } from "lucide-react";

import { useGroupTitleEditor } from "./use-canvas-title-input";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { CanvasFolderPreview } from "@/components/canvas/canvas-folder-preview";
import { l, useI18n } from "@/i18n";
import { aceternityMotion } from "@/lib/aceternity-motion";
import { collectDownloadableMediaNodes, runCanvasBatchDownloadWithFeedback, useCanvasBatchDownloadPending } from "@/lib/canvas/canvas-batch-download";
import { FRAME_HEADER_HEIGHT, FRAME_PADDING, FRAME_TOP_PADDING, isCanvasFolderNode, isExpandableLocalRegion, resolveEffectiveFrameBounds } from "@/lib/canvas/canvas-frame";
import { blurActiveCanvasTextInput } from "@/lib/canvas/canvas-keyboard-scope";
import { canvasNodeVideoPreviewStorageKey, canvasNodeVideoPreviewUrl } from "@/lib/canvas/canvas-media-preview";
import { canvasThemes, type CanvasTheme } from "@/lib/canvas-theme";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { CanvasNodeType, type CanvasNodeData, type Position } from "@/types/canvas";
import { useFeedback } from "@/components/ui/product/feedback";

type ResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export const CanvasFrameNode = React.memo(function CanvasFrameNode({
    data,
    dragOffset,
    childNodes,
    scale,
    isSelected,
    isDropTarget,
    onMouseDown,
    onResize,
    onToggleCollapsed,
    onUnpackFolder,
    onFitToContents,
    onRunRegion,
    runnableCount = 0,
    runningRegion = false,
    renameSeq = 0,
    onTitleChange,
    onContextMenu,
    readOnly = false,
    onHoverStart,
    onHoverEnd,
}: {
    data: CanvasNodeData;
    dragOffset?: Position;
    childNodes: CanvasNodeData[];
    scale: number;
    isSelected: boolean;
    isDropTarget: boolean;
    onMouseDown: (event: ReactMouseEvent, nodeId: string) => void;
    onResize: (nodeId: string, width: number, height: number, position?: Position) => void;
    onToggleCollapsed: (nodeId: string) => void;
    onUnpackFolder?: (nodeId: string) => void;
    onFitToContents?: (nodeId: string) => void;
    onRunRegion?: (nodeId: string) => void;
    runnableCount?: number;
    runningRegion?: boolean;
    renameSeq?: number;
    onTitleChange: (nodeId: string, title: string) => void;
    onContextMenu: (event: ReactMouseEvent, nodeId: string) => void;
    readOnly?: boolean;
    onHoverStart?: (nodeId: string) => void;
    onHoverEnd?: (nodeId: string) => void;
}) {
    useI18n();
    const { message } = useFeedback();
    const reducedMotion = useReducedMotion();
    const batchDownloading = useCanvasBatchDownloadPending();
    const theme = canvasThemes[useActiveTheme()];
    const collapsed = Boolean(data.metadata?.frame?.collapsed);
    const folder = isCanvasFolderNode(data);
    const linkedFolder = Boolean(data.metadata?.folder?.assetFolderId);
    const { editing, startEditing, editorProps } = useGroupTitleEditor(data, renameSeq, readOnly || collapsed, onTitleChange);
    const [hovered, setHovered] = useState(false);
    const [resizing, setResizing] = useState(false);
    const resizeRef = useRef({
        active: false,
        corner: "bottom-right" as ResizeCorner,
        startX: 0,
        startY: 0,
        startLeft: 0,
        startTop: 0,
        startWidth: 0,
        startHeight: 0,
        nodeId: data.id,
        scale,
        childBounds: null as { left: number; top: number; right: number; bottom: number } | null,
        onResize,
    });

    const childBounds = useMemo(() => {
        if (!childNodes.length) return null;
        const left = Math.min(...childNodes.map((node) => node.position.x));
        const top = Math.min(...childNodes.map((node) => node.position.y));
        const right = Math.max(...childNodes.map((node) => node.position.x + node.width));
        const bottom = Math.max(...childNodes.map((node) => node.position.y + node.height));
        return { left, top, right, bottom };
    }, [childNodes]);

    const displayBounds = useMemo(
        () => resolveEffectiveFrameBounds(data, childNodes),
        [data, childNodes],
    );
    const canFitToContents = Boolean(onFitToContents && childNodes.length > 0 && isExpandableLocalRegion(data));
    const handleFitToContents = canFitToContents ? () => onFitToContents?.(data.id) : undefined;

    const handleResizeMove = useCallback(
        (event: MouseEvent) => {
            const state = resizeRef.current;
            if (!state.active) return;
            const dx = (event.clientX - state.startX) / state.scale;
            const dy = (event.clientY - state.startY) / state.scale;
            const fromLeft = state.corner.includes("left");
            const fromTop = state.corner.includes("top");
            const startRight = state.startLeft + state.startWidth;
            const startBottom = state.startTop + state.startHeight;
            let left = fromLeft ? Math.min(state.startLeft + dx, startRight - 360) : state.startLeft;
            let top = fromTop ? Math.min(state.startTop + dy, startBottom - 240) : state.startTop;
            let right = fromLeft ? startRight : Math.max(state.startLeft + 360, startRight + dx);
            let bottom = fromTop ? startBottom : Math.max(state.startTop + 240, startBottom + dy);

            if (state.childBounds) {
                if (fromLeft) left = Math.min(left, state.childBounds.left - FRAME_PADDING);
                else right = Math.max(right, state.childBounds.right + FRAME_PADDING);
                if (fromTop) top = Math.min(top, state.childBounds.top - FRAME_TOP_PADDING);
                else bottom = Math.max(bottom, state.childBounds.bottom + FRAME_PADDING);
            }
            state.onResize(state.nodeId, right - left, bottom - top, { x: left, y: top });
        },
        [],
    );

    const handleResizeUp = useCallback(() => {
        resizeRef.current.active = false;
        setResizing(false);
        window.removeEventListener("mousemove", handleResizeMove);
        window.removeEventListener("mouseup", handleResizeUp);
    }, [handleResizeMove]);

    useEffect(
        () => () => {
            window.removeEventListener("mousemove", handleResizeMove);
            window.removeEventListener("mouseup", handleResizeUp);
        },
        [handleResizeMove, handleResizeUp],
    );

    const startResize = (event: ReactMouseEvent, corner: ResizeCorner) => {
        blurActiveCanvasTextInput(event.target);
        event.preventDefault();
        event.stopPropagation();
        setResizing(true);
        resizeRef.current = {
            active: true,
            corner,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: displayBounds.x,
            startTop: displayBounds.y,
            startWidth: displayBounds.width,
            startHeight: displayBounds.height,
            nodeId: data.id,
            scale,
            childBounds,
            onResize,
        };
        window.addEventListener("mousemove", handleResizeMove);
        window.addEventListener("mouseup", handleResizeUp);
    };

    const active = isSelected || isDropTarget;
    const workflow = data.type === CanvasNodeType.Workflow;
    const collapsedCover = collapsed && !workflow;
    // 与普通节点外部标题栏（node-external-header.tsx）完全统一：
    // 挂 data-canvas-live-scale 并使用 --canvas-live-inverse-scale，保证滚轮缩放全程 60fps 同步不脱节。
    const inverseScale = 1 / Math.max(scale, 0.05);
    const liveInverseScale = `var(--canvas-live-inverse-scale, ${inverseScale})`;
    const downloadableFolderNodes = useMemo(
        () => (collapsedCover && !linkedFolder ? collectDownloadableMediaNodes(childNodes, childNodes.map((node) => node.id)) : []),
        [childNodes, collapsedCover, linkedFolder],
    );
    const compactFrameTitle = scale < 0.5 && (data.metadata?.fixture === "libtv-storyboard" || data.metadata?.workflowKind === "storyboard")
        ? data.title.split("｜", 1)[0]
        : data.title;
    const showHeaderRunAction = !workflow && !readOnly && !linkedFolder && runnableCount > 0 && Boolean(onRunRegion) && (active || hovered || runningRegion);

    // 对标 Figma Section / TapNow Group：分组标题栏始终浮在分组框上边外侧（bottom-full），
    // 默认只显示 [v] 标题，低频操作（重命名/解散/复制/删除）统一放进右键菜单；
    // 仅在选中或悬停且组内有可运行节点时，右侧浮出轻量「运行」按钮。
    const header = (
                <div
                    data-canvas-frame-header
                    data-canvas-live-scale
                    className="pointer-events-auto absolute bottom-full left-0 z-20"
                    style={{
                        paddingBottom: 10,
                        color: theme.node.text,
                        transform: `scale(${liveInverseScale})`,
                        transformOrigin: "left bottom",
                    }}
                >
                    <div className="flex items-center gap-2">
                        <div
                            className="flex h-9 items-center gap-1.5 rounded-full border px-2 shadow-sm transition-[background-color,border-color,box-shadow] duration-200 ease-out"
                            style={{
                                background: theme.spatial.elevated,
                                borderColor: active ? theme.frame.activeStroke : theme.frame.stroke,
                            }}
                        >
                            <button
                                type="button"
                                className="grid size-6 shrink-0 place-items-center rounded-full transition-colors hover:bg-black/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 dark:hover:bg-white/10"
                                style={{ outlineColor: theme.frame.activeStroke }}
                                aria-label={collapsed ? l("展开分组", "Expand group") : l("收起分组", "Collapse group")}
                                title={collapsed ? l("展开分组", "Expand group") : l("收起分组", "Collapse group")}
                                onMouseDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    onToggleCollapsed(data.id);
                                }}
                            >
                                <ChevronDown className={`size-4 transition-transform duration-200 ease-out${collapsed ? " -rotate-90" : ""}`} />
                            </button>
                            {editing ? (
                                <input
                                    {...editorProps}
                                    aria-label={linkedFolder ? l("文件夹名称", "Folder name") : l("分组名称", "Group name")}
                                    className="h-7 min-w-[120px] max-w-[280px] rounded border bg-transparent px-2 text-sm font-semibold outline-none"
                                    style={{ borderColor: theme.frame.activeStroke, color: theme.node.text }}
                                />
                            ) : readOnly ? (
                                <span
                                    className="max-w-[280px] truncate pr-1.5 text-left text-sm font-semibold"
                                    title={data.title}
                                >
                                    {compactFrameTitle}
                                </span>
                            ) : (
                                <button
                                    type="button"
                                    className="group flex max-w-[280px] items-center gap-1 rounded px-1 py-0.5 text-left text-sm font-semibold transition-colors hover:bg-black/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 dark:hover:bg-white/10"
                                    style={{ outlineColor: theme.frame.activeStroke }}
                                    aria-label={l(`重命名：${data.title}`, `Rename: ${data.title}`)}
                                    title={l(`${data.title}（点击修改名称）`, `${data.title} (click to rename)`)}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        startEditing();
                                    }}
                                >
                                    <span className="min-w-0 truncate">{compactFrameTitle}</span>
                                    <Pencil className="size-3 shrink-0 opacity-55 transition-opacity group-hover:opacity-100" aria-hidden="true" />
                                </button>
                            )}
                        </div>
                        <AnimatePresence>
                            {showHeaderRunAction && onRunRegion ? (
                                <motion.button
                                    key="group-header-run"
                                    type="button"
                                    disabled={runningRegion}
                                    initial={reducedMotion ? false : { opacity: 0, x: -6, scale: 0.95 }}
                                    animate={{ opacity: 1, x: 0, scale: 1 }}
                                    exit={reducedMotion ? undefined : { opacity: 0, x: -6, scale: 0.95 }}
                                    transition={{ duration: reducedMotion ? 0 : 0.16, ease: aceternityMotion.easing.enter }}
                                    className="flex h-9 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium shadow-sm backdrop-blur-md transition-[filter,transform] hover:brightness-110 active:scale-[0.97] disabled:opacity-50"
                                    style={{ borderColor: `${theme.frame.activeStroke}88`, color: theme.node.text, background: theme.spatial.elevated }}
                                    title={l("按连线顺序运行分组内的生成节点", "Run generation nodes in this group in pipeline order")}
                                    onMouseDown={(event) => event.stopPropagation()}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        onRunRegion(data.id);
                                    }}
                                >
                                    {runningRegion ? <LoaderCircle className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                                    <span>{runningRegion ? l("运行中...", "Running…") : runnableCount > 1 ? l(`运行 (${runnableCount})`, `Run (${runnableCount})`) : l("运行", "Run")}</span>
                                </motion.button>
                            ) : null}
                        </AnimatePresence>
                    </div>
                </div>
    );

    return (
        <div
            data-node-id={data.id}
            data-canvas-node-type={data.type}
            data-canvas-parent-id={data.parentId || undefined}
            data-canvas-frame-kind={linkedFolder ? "linked-folder" : folder ? "folder" : "frame"}
            data-canvas-frame-collapsed={collapsed ? "true" : "false"}
            data-canvas-child-count={String(childNodes.length)}
            role={collapsedCover ? "group" : undefined}
            tabIndex={collapsedCover ? 0 : undefined}
            aria-label={collapsedCover ? l(`${data.title}，可折叠分组，${childNodes.length} 项内容。按回车展开`, `${data.title}, collapsible group, ${childNodes.length} items. Press Enter to expand`) : undefined}
            className={`absolute z-0 select-none${collapsedCover ? " canvas-folder-node" : ""} ${dragOffset ? "cursor-grabbing" : "cursor-default"}`}
            style={{
                transform: `translate(${displayBounds.x + (dragOffset?.x || 0)}px, ${displayBounds.y + (dragOffset?.y || 0)}px)`,
                width: displayBounds.width,
                height: displayBounds.height,
                transition: dragOffset || resizing || reducedMotion
                    ? "none"
                    : "transform 240ms cubic-bezier(0.22, 1, 0.36, 1), width 240ms cubic-bezier(0.22, 1, 0.36, 1), height 240ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
            onMouseDown={(event) => onMouseDown(event, data.id)}
            onDoubleClick={(event) => {
                if (readOnly || !collapsed || (event.target instanceof Element && event.target.closest("button,input"))) return;
                event.stopPropagation();
                onToggleCollapsed(data.id);
            }}
            onContextMenu={(event) => onContextMenu(event, data.id)}
            onKeyDown={(event) => {
                if (readOnly || !collapsedCover || (event.target instanceof Element && event.target.closest("button,input"))) return;
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                onToggleCollapsed(data.id);
            }}
            onMouseEnter={() => {
                setHovered(true);
                onHoverStart?.(data.id);
            }}
            onMouseLeave={() => {
                setHovered(false);
                onHoverEnd?.(data.id);
            }}
        >
            {!collapsedCover && header}
            {collapsedCover && scale < 0.55 ? (
                <div
                    data-canvas-folder-low-zoom-title
                    data-canvas-live-scale
                    className="pointer-events-none absolute bottom-full left-0 z-10 mb-1.5 flex items-center gap-1 whitespace-nowrap text-xs font-medium"
                    style={{
                        color: isSelected ? theme.node.text : theme.node.label,
                        transform: `scale(${liveInverseScale})`,
                        transformOrigin: "left bottom",
                    }}
                >
                    <span className="max-w-[180px] truncate">{data.title}</span>
                    <span className="opacity-65">({childNodes.length})</span>
                </div>
            ) : null}
            <div
                data-canvas-live-scale
                className="pointer-events-none absolute bottom-full left-1/2 z-30"
                style={{
                    paddingBottom: 14,
                    transform: `translateX(-50%) scale(${liveInverseScale})`,
                    transformOrigin: "center bottom",
                }}
            >
                <AnimatePresence>
                    {collapsedCover && isSelected && !readOnly && !dragOffset ? (
                        <motion.div
                            key="collapsed-group-toolbar"
                            data-canvas-folder-toolbar
                            data-canvas-no-zoom
                            initial={reducedMotion ? false : { opacity: 0, y: 6, scale: 0.96 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={reducedMotion ? undefined : { opacity: 0, y: 4, scale: 0.96 }}
                            transition={{ duration: reducedMotion ? 0 : 0.16, ease: aceternityMotion.easing.enter }}
                            className="pointer-events-auto flex w-max whitespace-nowrap items-center gap-1 rounded-full border px-2 py-1 shadow-xl"
                            style={{
                                background: theme.spatial.elevated,
                                borderColor: theme.toolbar.border,
                                color: theme.node.text,
                            }}
                            onMouseDown={(event) => event.stopPropagation()}
                            onClick={(event) => event.stopPropagation()}
                        >
                    <button
                        type="button"
                        className="flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-full px-2.5 text-xs font-medium transition hover:bg-white/10"
                        title={linkedFolder ? l("打开素材文件夹浏览内容", "Open asset folder") : l("在画布原地展开分组", "Expand group in place")}
                        onClick={() => onToggleCollapsed(data.id)}
                    >
                        <FolderOpen className="size-3.5 shrink-0" />
                        <span>{linkedFolder ? l("打开", "Open") : l("展开", "Expand")}</span>
                    </button>
                    {!linkedFolder && runnableCount > 0 && onRunRegion ? (
                        <button
                            type="button"
                            disabled={runningRegion}
                            className="flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-full px-2.5 text-xs font-medium transition hover:bg-white/10 disabled:opacity-45"
                            title={l("按连线顺序运行分组内的生成节点", "Run generation nodes in this group in pipeline order")}
                            onClick={() => onRunRegion(data.id)}
                        >
                            {runningRegion ? <LoaderCircle className="size-3.5 shrink-0 animate-spin" /> : <Play className="size-3.5 shrink-0" />}
                            <span>{runningRegion ? l("运行中...", "Running…") : runnableCount > 1 ? l(`运行 (${runnableCount})`, `Run (${runnableCount})`) : l("运行", "Run")}</span>
                        </button>
                    ) : null}
                    {!linkedFolder && childNodes.length > 0 && onUnpackFolder ? (
                        <button
                            type="button"
                            className="flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-full px-2.5 text-xs font-medium transition hover:bg-white/10"
                            title={l("解散分组并将内部节点释放到画布", "Ungroup and release nodes to canvas")}
                            onClick={() => onUnpackFolder(data.id)}
                        >
                            <Layers3 className="size-3.5 shrink-0" />
                            <span>{l("解散", "Ungroup")}</span>
                        </button>
                    ) : null}
                    {!linkedFolder && downloadableFolderNodes.length > 0 ? (
                        <button
                            type="button"
                            disabled={batchDownloading}
                            className="flex h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-full px-2.5 text-xs font-medium transition hover:bg-white/10 disabled:opacity-45"
                            title={l("批量下载分组内媒体素材", "Download media in group")}
                            onClick={() => {
                                void runCanvasBatchDownloadWithFeedback(downloadableFolderNodes, message);
                            }}
                        >
                            <Download className="size-3.5 shrink-0" />
                            <span>{batchDownloading ? l("下载中...", "Downloading…") : l("下载", "Download")}</span>
                        </button>
                        ) : null}
                        </motion.div>
                    ) : null}
                </AnimatePresence>
            </div>
            {/* 分组框不使用 3D 指针倾斜，直接用轻容器渲染，避免每个分组挂载额外的 Framer Motion 弹簧与动画层 */}
            <div
                className={collapsedCover ? "canvas-folder-shell relative h-full w-full overflow-visible" : `canvas-frame-shell relative h-full w-full overflow-hidden rounded-[var(--dock-radius)] border${folder ? " canvas-folder-expanded" : ""}`}
                data-canvas-frame-hover-locked={!collapsed || editing || Boolean(dragOffset) || scale < 0.32 ? "true" : "false"}
                style={{
                    background: collapsedCover ? "transparent" : active ? theme.frame.activeFill : theme.frame.fill,
                    borderColor: collapsedCover ? "transparent" : active ? theme.frame.activeStroke : theme.frame.stroke,
                    borderWidth: collapsedCover ? 0 : 1 / Math.max(scale, 0.05),
                    transition: reducedMotion ? "none" : "background-color 180ms ease, border-color 180ms ease",
                    // 原版公开画布的分组更接近“空间分区”而不是浮起的卡片：
                    // 默认只保留很轻的环境阴影，选中时再用描边承担反馈，避免密集节点被大面积阴影吞掉。
                    boxShadow: collapsedCover ? "none" : undefined,
                    "--canvas-frame-shadow": collapsedCover ? "none" : isSelected ? `0 0 0 ${1 / Math.max(scale, 0.05)}px ${theme.frame.activeStroke}33, 0 10px 28px color-mix(in srgb, ${theme.spatial.shadow} 52%, transparent)` : `0 8px 24px color-mix(in srgb, ${theme.spatial.shadow} 40%, transparent)`,
                } as React.CSSProperties}
            >
                {collapsedCover ? (
                    // 素材库目录是单一事实源；本地分组折叠后统一以封面堆叠卡展示，双击/点击展开即可原地编辑内部节点。
                    <motion.div
                        key="collapsed-cover"
                        className="h-full w-full"
                        initial={reducedMotion ? false : { opacity: 0, scale: 0.94 }}
                        animate={{ opacity: 1, scale: 1 }}
                        transition={{ duration: reducedMotion ? 0 : 0.22, ease: aceternityMotion.easing.enter }}
                    >
                        <CanvasFolderPreview
                            data={data}
                            childNodes={childNodes}
                            active={active}
                            isDropTarget={isDropTarget}
                            readOnly={readOnly || linkedFolder}
                            canOpen={!readOnly}
                            onToggleCollapsed={onToggleCollapsed}
                            onTitleChange={onTitleChange}
                            renameSeq={collapsedCover ? renameSeq : 0}
                        />
                    </motion.div>
                ) : (
                    <>
                {collapsed ? <FramePreview nodes={childNodes} frame={data} theme={theme} /> : null}
                    </>
                )}
            </div>
            {!readOnly && !collapsed && isSelected && !data.metadata?.locked ? (
                <>
                    <ResizeHandle corner="top-left" scale={scale} theme={theme} onMouseDown={startResize} onDoubleClick={handleFitToContents} />
                    <ResizeHandle corner="top-right" scale={scale} theme={theme} onMouseDown={startResize} onDoubleClick={handleFitToContents} />
                    <ResizeHandle corner="bottom-left" scale={scale} theme={theme} onMouseDown={startResize} onDoubleClick={handleFitToContents} />
                    <ResizeHandle corner="bottom-right" scale={scale} theme={theme} onMouseDown={startResize} onDoubleClick={handleFitToContents} />
                </>
            ) : null}
        </div>
    );
});

function FramePreview({ nodes, frame, theme }: { nodes: CanvasNodeData[]; frame: CanvasNodeData; theme: CanvasTheme }) {
    useI18n();
    const layout = useMemo(() => {
        if (!nodes.length) return [];
        const previewNodes = nodes.slice(0, 24);
        const left = Math.min(...previewNodes.map((node) => node.position.x));
        const top = Math.min(...previewNodes.map((node) => node.position.y));
        const right = Math.max(...previewNodes.map((node) => node.position.x + node.width));
        const bottom = Math.max(...previewNodes.map((node) => node.position.y + node.height));
        const width = Math.max(right - left, 1);
        const height = Math.max(bottom - top, 1);
        const previewWidth = Math.max(frame.width - 16, 1);
        const previewHeight = Math.max(frame.height - FRAME_HEADER_HEIGHT - 8, 1);
        const scale = Math.min(previewWidth / width, previewHeight / height);
        const offsetX = (previewWidth - width * scale) / 2;
        const offsetY = (previewHeight - height * scale) / 2;
        return previewNodes.map((node) => ({
            node,
            left: offsetX + (node.position.x - left) * scale,
            top: offsetY + (node.position.y - top) * scale,
            width: Math.max(node.width * scale, 12),
            height: Math.max(node.height * scale, 10),
        }));
    }, [frame.height, frame.width, nodes]);

    return (
        <div className="pointer-events-none absolute inset-x-2 bottom-2 overflow-hidden rounded-md" style={{ top: FRAME_HEADER_HEIGHT, background: theme.frame.preview }}>
            {layout.length ? (
                layout.map(({ node, ...style }) => {
                    const videoPreview = canvasNodeVideoPreviewUrl(node);
                    const videoPreviewKey = canvasNodeVideoPreviewStorageKey(node);
                    return <div key={node.id} className="absolute overflow-hidden rounded-[var(--r-xs)] border" style={{ ...style, background: theme.node.fill, borderColor: theme.node.stroke }}>
                        {node.type === CanvasNodeType.Image && (node.metadata?.content || node.metadata?.storageKey) ? <CachedResourceImage storageKey={node.metadata?.storageKey} src={node.metadata?.content} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" draggable={false} /> : null}
                        {videoPreview || videoPreviewKey ? <CachedResourceImage storageKey={videoPreviewKey || undefined} src={videoPreview} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" draggable={false} fallback={<Video className="m-auto size-4 h-full opacity-40" />} loadingFallback={<Video className="m-auto size-4 h-full opacity-40" />} /> : null}
                        {node.type === CanvasNodeType.Video && !videoPreview && !videoPreviewKey ? <Video className="m-auto size-4 h-full opacity-40" /> : null}
                        {node.type === CanvasNodeType.Text ? <div className="line-clamp-3 p-1 text-[var(--fs-nano)] leading-[9px]" style={{ color: theme.node.text }}>{node.metadata?.content || node.title}</div> : null}
                        {node.type === CanvasNodeType.Script ? <div className="p-1 text-[var(--fs-nano)] leading-[9px]" style={{ color: theme.node.text }}>{l(`分镜脚本 · ${node.metadata?.storyboard?.rows.length || 0} 镜`, `Storyboard · ${node.metadata?.storyboard?.rows.length || 0} shots`)}</div> : null}
                    </div>;
                })
            ) : (
                <div className="grid h-full place-items-center text-[var(--fs-label)]" style={{ color: theme.node.faint }}>{l("空分组", "Empty group")}</div>
            )}
        </div>
    );
}

function ResizeHandle({ corner, scale, theme, onMouseDown, onDoubleClick }: { corner: ResizeCorner; scale: number; theme: CanvasTheme; onMouseDown: (event: ReactMouseEvent, corner: ResizeCorner) => void; onDoubleClick?: () => void }) {
    useI18n();
    const inverseScale = 1 / Math.max(scale, 0.05);
    const size = 14 * inverseScale;
    const offset = -size / 2;
    const fromTop = corner.includes("top");
    const fromLeft = corner.includes("left");
    const cursor = corner === "top-left" || corner === "bottom-right" ? "nwse-resize" : "nesw-resize";

    return (
        <button
            type="button"
            aria-label={l("调整分组尺寸", "Resize group")}
            title={onDoubleClick ? l("拖动调整尺寸，双击贴合内容", "Drag to resize; double-click to fit contents") : l("调整分组尺寸", "Resize group")}
            className="pointer-events-auto absolute z-20 rounded-sm shadow-sm"
            style={{
                top: fromTop ? offset : undefined,
                bottom: fromTop ? undefined : offset,
                left: fromLeft ? offset : undefined,
                right: fromLeft ? undefined : offset,
                width: size,
                height: size,
                cursor,
                background: theme.frame.activeStroke,
                border: `${2 * inverseScale}px solid ${theme.canvas.background}`,
            }}
            onMouseDown={(event) => onMouseDown(event, corner)}
            onDoubleClick={(event) => {
                if (!onDoubleClick) return;
                event.stopPropagation();
                onDoubleClick();
            }}
        />
    );
}
