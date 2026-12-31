import type { RefObject } from "react";
import { Box, Camera, ChevronDown, Clapperboard, Eye, HelpCircle, Layers, Loader2, Sparkles, X } from "lucide-react";

import type { DirectorViewMode } from "@/lib/director-v2/depth-scene";
import type { CameraViewMode } from "./director-v2-viewport";

type DirectorV2TopHudProps = {
    title: string;
    sceneTriggerLabel: string;
    cameraView: CameraViewMode;
    viewMode: DirectorViewMode;
    hasReconstructedScene?: boolean;
    openPopover: string | null;
    readOnly: boolean;
    exporting: boolean;
    inStageRenderStage?: string;
    generatingProp: boolean;
    customPropCount: number;
    sceneTriggerRef: RefObject<HTMLButtonElement | null>;
    cloudTriggerRef: RefObject<HTMLButtonElement | null>;
    exportTriggerRef: RefObject<HTMLButtonElement | null>;
    onChangeTitle: (nextTitle: string) => void;
    onCameraViewChange: (mode: CameraViewMode) => void;
    onCycleViewMode: () => void;
    onTogglePopover: (name: "scene" | "cloud" | "export") => void;
    onStartTour?: () => void;
    onClose: () => void;
};

const VIEW_MODES: ReadonlyArray<[CameraViewMode, string]> = [
    ["camera", "机位"],
    ["free", "环绕"],
    ["topdown", "俯视"],
];

export function DirectorV2TopHud({
    title,
    sceneTriggerLabel,
    cameraView,
    viewMode,
    hasReconstructedScene = false,
    openPopover,
    readOnly,
    exporting,
    inStageRenderStage = "idle",
    generatingProp,
    customPropCount,
    sceneTriggerRef,
    cloudTriggerRef,
    exportTriggerRef,
    onChangeTitle,
    onCameraViewChange,
    onCycleViewMode,
    onTogglePopover,
    onStartTour,
    onClose,
}: DirectorV2TopHudProps) {
    const activeViewIdx = Math.max(0, VIEW_MODES.findIndex(([m]) => m === cameraView));

    return (
        <div
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-pill director-top-hud-bar relative z-[var(--z-popover)] flex flex-wrap items-center justify-between gap-2 rounded-2xl px-2.5 py-1.5 text-[12px]"
        >
            {/* Left: Cinema Slate Title + Scene & 3D Reconstruction Trigger */}
            <div className="flex min-w-0 items-center gap-1.5">
                <span
                    className="grid size-7 shrink-0 place-items-center rounded-xl"
                    style={{ background: "var(--director-chip-bg)" }}
                >
                    <Clapperboard className="size-3.5" />
                </span>
                <input
                    value={title}
                    disabled={readOnly}
                    onChange={(e) => onChangeTitle(e.target.value)}
                    aria-label="片场名称"
                    className="h-7 w-28 rounded-lg border border-transparent bg-transparent px-2 text-[12px] font-semibold outline-none transition-colors hover:bg-[var(--director-chip-bg)] focus:border-[var(--director-glass-border-strong)] focus:bg-[var(--director-chip-bg)] disabled:opacity-50 sm:w-36"
                />

                <button
                    ref={sceneTriggerRef}
                    type="button"
                    aria-expanded={openPopover === "scene"}
                    onClick={() => onTogglePopover("scene")}
                    className="director-btn-spring inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 text-[12px] font-medium"
                    style={{
                        borderColor: openPopover === "scene" ? "var(--director-glass-border-strong)" : "transparent",
                        background: openPopover === "scene" ? "var(--director-chip-hover)" : "var(--director-chip-bg)",
                    }}
                >
                    <Layers className="size-3 opacity-70" />
                    <span>场景：{sceneTriggerLabel}</span>
                    <ChevronDown className="size-3 opacity-70" />
                </button>
            </div>

            {/* Center: Spring Sliding View Switcher + Clay/Depth Mode */}
            <div
                data-tour-id="director-view-switcher"
                className="flex items-center gap-1 rounded-xl p-0.5 text-[12px]"
                style={{ background: "var(--director-chip-bg)" }}
            >
                <div className="relative grid grid-cols-3">
                    <span
                        aria-hidden="true"
                        className="director-segment-thumb pointer-events-none absolute inset-y-0 left-0 w-1/3 rounded-[9px]"
                        style={{
                            background: "var(--director-primary-bg)",
                            transform: `translateX(${activeViewIdx * 100}%)`,
                        }}
                    />
                    {VIEW_MODES.map(([mode, label]) => {
                        const active = cameraView === mode;
                        return (
                            <button
                                key={mode}
                                type="button"
                                aria-pressed={active}
                                onClick={() => onCameraViewChange(mode)}
                                className="relative z-[1] inline-flex h-6 min-w-[54px] items-center justify-center gap-1 whitespace-nowrap rounded-[9px] px-2 font-medium transition-colors"
                                style={{
                                    color: active ? "var(--director-primary-fg)" : "var(--director-hud-muted)",
                                }}
                            >
                                {mode === "camera" ? <Camera className="size-3" /> : null}
                                <span>{label}</span>
                            </button>
                        );
                    })}
                </div>

                {hasReconstructedScene ? (
                    <>
                        <span className="h-3.5 w-px opacity-20" style={{ background: "currentColor" }} />

                        <button
                            type="button"
                            onClick={onCycleViewMode}
                            className="director-btn-spring inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-[9px] px-2 font-medium"
                            style={{ color: "var(--director-hud-muted)" }}
                            title="切换画面显示模式（实景 / 白模 / 深度）"
                        >
                            <Eye className="size-3" />
                            <span>{viewMode === "scene_plus_clay" ? "实景" : viewMode === "clay_only" ? "白模" : "深度"}</span>
                        </button>
                    </>
                ) : null}
            </div>

            {/* Right: 3D Props (Objects) + Export / Previs (Video Drafts) + Close */}
            <div className="flex items-center gap-1.5">
                <button
                    ref={cloudTriggerRef}
                    type="button"
                    aria-expanded={openPopover === "cloud"}
                    onClick={() => onTogglePopover("cloud")}
                    title="生成单件 3D 立体道具放进片场（豆包 Seed3D / 混元 3D）"
                    className="director-btn-spring inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 text-[12px] font-medium"
                    style={{
                        borderColor: openPopover === "cloud" || generatingProp ? "var(--director-glass-border-strong)" : "transparent",
                        background: openPopover === "cloud" ? "var(--director-chip-hover)" : "var(--director-chip-bg)",
                    }}
                >
                    {generatingProp ? <Loader2 className="size-3.5 animate-spin" /> : <Box className="size-3.5" />}
                    <span>
                        {generatingProp
                            ? "道具生成中…"
                            : customPropCount > 0
                              ? `3D 道具(${customPropCount})`
                              : "3D 道具"}
                    </span>
                    <ChevronDown className="size-3 opacity-70" />
                </button>

                <button
                    ref={exportTriggerRef}
                    type="button"
                    data-tour-id="director-cinema-render"
                    aria-expanded={openPopover === "export"}
                    disabled={readOnly}
                    onClick={() => onTogglePopover("export")}
                    title="原地一键出电影成片，或免费导出 3D 白模 / 云端预演"
                    className="director-btn-spring inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full px-3 text-[12px] font-semibold disabled:opacity-50"
                    style={{ background: "var(--director-primary-bg)", color: "var(--director-primary-fg)" }}
                >
                    {exporting ||
                    inStageRenderStage === "exporting_clay" ||
                    inStageRenderStage === "generating_hero" ||
                    inStageRenderStage === "generating_video" ? (
                        <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                        <Sparkles className="size-3" />
                    )}
                    <span>
                        {readOnly
                            ? "只读预览"
                            : inStageRenderStage === "generating_hero"
                              ? "精修首帧中…"
                              : inStageRenderStage === "generating_video"
                                ? "成片生成中…"
                                : inStageRenderStage === "done"
                                  ? "成片已就绪"
                                  : exporting || inStageRenderStage === "exporting_clay"
                                    ? "白模渲染中…"
                                    : "一键出片"}
                    </span>
                    {!readOnly ? <ChevronDown className="size-3 opacity-75" /> : null}
                </button>

                {onStartTour ? (
                    <button
                        type="button"
                        data-testid="director-top-hud-tour"
                        aria-label="播放 3D 片场动画教程"
                        title="播放 3D 片场互动动画教程"
                        onClick={onStartTour}
                        className="director-btn-spring grid size-7 shrink-0 place-items-center rounded-full"
                        style={{ background: "var(--director-chip-bg)" }}
                    >
                        <HelpCircle className="size-3.5" />
                    </button>
                ) : null}

                <button
                    type="button"
                    aria-label="关闭 3D 导演片场"
                    title="关闭 3D 导演片场"
                    onClick={onClose}
                    className="director-btn-spring grid size-7 shrink-0 place-items-center rounded-full"
                    style={{ background: "var(--director-chip-bg)" }}
                >
                    <X className="size-4" />
                </button>
            </div>
        </div>
    );
}
