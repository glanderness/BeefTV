import { useEffect, useRef, useState, type RefObject } from "react";
import {
    AlignHorizontalJustifyCenter,
    AlignHorizontalJustifyEnd,
    AlignHorizontalJustifyStart,
    AlignHorizontalSpaceAround,
    AlignHorizontalSpaceBetween,
    AlignVerticalJustifyCenter,
    AlignVerticalJustifyEnd,
    AlignVerticalJustifyStart,
    AlignVerticalSpaceBetween,
    ChevronDown,
    Film,
    FolderPlus,
    Grid3X3,
    Link2,
    LoaderCircle,
    Play,
    Sparkles,
    Workflow,
} from "lucide-react";

import { CanvasSelectionToolbar } from "@/components/canvas/canvas-workspace-overlays";
import { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasAlignmentMode } from "@/lib/canvas/canvas-layout";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import { useCanvasThemeStore } from "@/stores/canvas/use-canvas-theme-store";
import type { CanvasNodeData, ViewportTransform } from "@/types/canvas";

type CanvasProjectSelectionToolbarProps = {
    anchorRef: RefObject<HTMLDivElement | null>;
    containerRef: RefObject<HTMLDivElement | null>;
    bounds?: { left: number; top: number; width: number; height: number } | null;
    viewport?: ViewportTransform;
    count: number;
    selectedNodeIds?: string[];
    selectedNodes?: CanvasNodeData[];
    selectedVideoCount: number;
    mergingVideos: boolean;
    runnableSelectedCount?: number;
    runningSelection?: boolean;
    onAlign: (mode: CanvasAlignmentMode) => void;
    onArrange: (mode: "row" | "column" | "grid" | "flow") => void;
    onCreateStoryboard: () => void;
    onCreateReferenceGroup: () => void;
    onPackToFolder?: () => void;
    onRunSelected?: () => void;
    onBatchConnect: () => void;
    onMergeVideos: () => void;
    onAskAssistant?: () => void;
};

const ALIGN_ACTIONS: Array<{ mode: CanvasAlignmentMode; label: string; icon: typeof AlignHorizontalJustifyStart }> = [
    { mode: "left", label: "左对齐", icon: AlignHorizontalJustifyStart },
    { mode: "centerX", label: "水平居中", icon: AlignHorizontalJustifyCenter },
    { mode: "right", label: "右对齐", icon: AlignHorizontalJustifyEnd },
    { mode: "top", label: "顶对齐", icon: AlignVerticalJustifyStart },
    { mode: "centerY", label: "垂直居中", icon: AlignVerticalJustifyCenter },
    { mode: "bottom", label: "底对齐", icon: AlignVerticalJustifyEnd },
];

const DISTRIBUTE_ACTIONS: Array<{ mode: CanvasAlignmentMode; label: string; icon: typeof AlignHorizontalSpaceBetween }> = [
    { mode: "distributeX", label: "水平等距", icon: AlignHorizontalSpaceBetween },
    { mode: "distributeY", label: "垂直等距", icon: AlignVerticalSpaceBetween },
];

const ARRANGE_ACTIONS: Array<{ mode: "row" | "grid" | "flow"; label: string; icon: typeof AlignHorizontalSpaceAround }> = [
    { mode: "row", label: "横向排开", icon: AlignHorizontalSpaceAround },
    { mode: "grid", label: "宫格整理", icon: Grid3X3 },
    { mode: "flow", label: "按连线整理", icon: Workflow },
];

export function CanvasProjectSelectionToolbar({
    anchorRef,
    containerRef,
    bounds,
    viewport,
    count,
    selectedVideoCount,
    mergingVideos,
    runnableSelectedCount = 0,
    runningSelection = false,
    onAlign,
    onArrange,
    onPackToFolder,
    onRunSelected,
    onBatchConnect,
    onMergeVideos,
    onAskAssistant,
}: CanvasProjectSelectionToolbarProps) {
    usePluginSlot("canvas.toolbar.selection");
    const theme = canvasThemes[useCanvasThemeStore((state) => state.theme)];
    const [alignOpen, setAlignOpen] = useState(false);
    const alignMenuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!alignOpen) return;
        const handlePointerDown = (event: MouseEvent) => {
            if (alignMenuRef.current && !alignMenuRef.current.contains(event.target as Node)) {
                setAlignOpen(false);
            }
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setAlignOpen(false);
        };
        window.addEventListener("mousedown", handlePointerDown);
        window.addEventListener("keydown", handleKeyDown);
        return () => {
            window.removeEventListener("mousedown", handlePointerDown);
            window.removeEventListener("keydown", handleKeyDown);
        };
    }, [alignOpen]);

    const itemClass = "flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium transition-colors hover:bg-black/5 dark:hover:bg-white/10 disabled:pointer-events-none disabled:opacity-40";

    return (
        <CanvasSelectionToolbar anchorRef={anchorRef} containerRef={containerRef} bounds={bounds} viewport={viewport} count={count}>
            <div
                role="toolbar"
                aria-label="多选节点布局工具"
                className="relative flex h-9 items-center gap-0.5 rounded-full border px-1.5 shadow-lg"
                style={{
                    background: theme.spatial.elevated,
                    borderColor: theme.toolbar.border,
                    color: theme.node.text,
                }}
            >
                {runnableSelectedCount > 0 && onRunSelected ? (
                    <button
                        type="button"
                        disabled={runningSelection}
                        className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-semibold transition hover:brightness-110 disabled:opacity-50"
                        style={{ background: theme.node.text, color: theme.canvas.background }}
                        title="按连线顺序批量运行选中的生成节点"
                        onClick={onRunSelected}
                    >
                        {runningSelection ? <LoaderCircle className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                        <span>{runningSelection ? "运行中..." : runnableSelectedCount > 1 ? `运行 (${runnableSelectedCount})` : "运行"}</span>
                    </button>
                ) : null}

                {onPackToFolder ? (
                    <button
                        type="button"
                        className={itemClass}
                        title="将选中节点打包为可折叠分组"
                        onClick={onPackToFolder}
                    >
                        <FolderPlus className="size-3.5 shrink-0" />
                        <span>创建分组</span>
                    </button>
                ) : null}

                {selectedVideoCount >= 2 ? (
                    <button
                        type="button"
                        disabled={mergingVideos}
                        className={itemClass}
                        title="合并选中的视频节点"
                        onClick={onMergeVideos}
                    >
                        {mergingVideos ? <LoaderCircle className="size-3.5 animate-spin" /> : <Film className="size-3.5 shrink-0" />}
                        <span>{mergingVideos ? "合并中..." : "合并视频"}</span>
                    </button>
                ) : null}

                <div ref={alignMenuRef} className="relative">
                    <button
                        type="button"
                        aria-expanded={alignOpen}
                        aria-haspopup="menu"
                        className={itemClass}
                        style={alignOpen ? { background: "rgba(128,128,128,0.16)" } : undefined}
                        title="对齐、等距分布与整理排列"
                        onClick={() => setAlignOpen((prev) => !prev)}
                    >
                        <AlignHorizontalJustifyStart className="size-3.5 shrink-0" />
                        <span>对齐</span>
                        <ChevronDown className={`size-3 opacity-70 transition-transform duration-150${alignOpen ? " rotate-180" : ""}`} />
                    </button>

                    {alignOpen ? (
                        <div
                            role="menu"
                            aria-label="对齐与整理"
                            className="absolute left-1/2 top-[calc(100%+8px)] z-50 w-[236px] -translate-x-1/2 rounded-2xl border p-2.5 shadow-2xl"
                            style={{
                                background: theme.spatial.elevated,
                                borderColor: theme.toolbar.border,
                                color: theme.node.text,
                            }}
                        >
                            <div className="mb-1.5 px-1 text-[11px] font-medium opacity-60">对齐</div>
                            <div className="grid grid-cols-6 gap-1">
                                {ALIGN_ACTIONS.map(({ mode, label, icon: Icon }) => (
                                    <button
                                        key={mode}
                                        type="button"
                                        role="menuitem"
                                        title={label}
                                        aria-label={label}
                                        className="grid h-8 place-items-center rounded-lg transition-colors hover:bg-black/5 dark:hover:bg-white/10"
                                        onClick={() => {
                                            onAlign(mode);
                                            setAlignOpen(false);
                                        }}
                                    >
                                        <Icon className="size-4" />
                                    </button>
                                ))}
                            </div>

                            <div className="my-2 h-px opacity-15" style={{ background: theme.node.text }} />
                            <div className="mb-1.5 px-1 text-[11px] font-medium opacity-60">等距分布与整理</div>
                            <div className="grid grid-cols-2 gap-1">
                                {DISTRIBUTE_ACTIONS.map(({ mode, label, icon: Icon }) => (
                                    <button
                                        key={mode}
                                        type="button"
                                        role="menuitem"
                                        disabled={count < 3}
                                        className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs transition-colors hover:bg-black/5 dark:hover:bg-white/10 disabled:pointer-events-none disabled:opacity-35"
                                        onClick={() => {
                                            onAlign(mode);
                                            setAlignOpen(false);
                                        }}
                                    >
                                        <Icon className="size-3.5 shrink-0" />
                                        <span>{label}</span>
                                    </button>
                                ))}
                                {ARRANGE_ACTIONS.map(({ mode, label, icon: Icon }) => (
                                    <button
                                        key={mode}
                                        type="button"
                                        role="menuitem"
                                        className="flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs transition-colors hover:bg-black/5 dark:hover:bg-white/10"
                                        onClick={() => {
                                            onArrange(mode);
                                            setAlignOpen(false);
                                        }}
                                    >
                                        <Icon className="size-3.5 shrink-0" />
                                        <span>{label}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    ) : null}
                </div>

                {count >= 2 ? (
                    <button
                        type="button"
                        className={itemClass}
                        title="批量连接选中节点"
                        onClick={onBatchConnect}
                    >
                        <Link2 className="size-3.5 shrink-0" />
                        <span>连线</span>
                    </button>
                ) : null}

                {onAskAssistant ? (
                    <>
                        <span className="mx-0.5 h-4 w-px opacity-15" style={{ background: theme.node.text }} />
                        <button
                            type="button"
                            className={itemClass}
                            title="把选中节点发给创作助手"
                            onClick={onAskAssistant}
                        >
                            <Sparkles className="size-3.5 shrink-0" />
                            <span>问助手</span>
                        </button>
                    </>
                ) : null}
            </div>
        </CanvasSelectionToolbar>
    );
}
