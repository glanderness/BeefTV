import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
    AlertTriangle,
    Box,
    Camera,
    ChevronDown,
    Clapperboard,
    Eye,
    Layers,
    Loader2,
    Pause,
    Play,
    Plus,
    Sparkles,
    Trash2,
    Users,
    X,
} from "lucide-react";

import { compileDirectorStage } from "@/lib/director-v2/compiler";
import type { DirectorViewMode } from "@/lib/director-v2/depth-scene";
import {
    BODY_PRESETS,
    CAMERA_ANGLES,
    CAMERA_MOVES,
    COLOR_TAG_HEX,
    DIRECTOR_POSES,
    SHOT_SIZES,
    templateLabel,
} from "@/lib/director-v2/presets";
import { hasHigherOverlay } from "@/lib/canvas/canvas-keyboard-scope";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { resourceFileUrl } from "@/services/api/resources";
import type { DirectorShot, DirectorStageSpec, ReconstructionMode, StageProp, Vec3 } from "@/lib/director-v2/types";
import type { CanvasTheme } from "@/lib/canvas-theme";
import {
    applyMultiCutPreset,
    MULTI_CUT_PRESETS,
    type CloudPrevisModelId,
    type MultiCutPresetId,
} from "@/services/api/director-cloud";
import type { CameraViewMode, DirectorKeyframeThumbs } from "./director-v2-viewport";
import {
    DirectorV2CloudPopover,
    DirectorV2ScenePopover,
    useDirectorCloudProp,
} from "./director-v2-cloud-panels";
import { DirectorV2ShotPreview } from "./director-v2-shot-preview";

const LazyViewport = lazy(() => import("./director-v2-viewport").then((m) => ({ default: m.DirectorV2Viewport })));

const ACTOR_COLOR_ORDER = ["red", "blue", "amber", "emerald", "violet", "slate"] as const;

export type DirectorImageOption = {
    nodeId: string;
    title: string;
    resourceId?: string;
    url?: string;
};

export type DirectorWorkbenchPopover = "scene" | "cloud" | null;

export function resolveDirectorEscapeAction(input: {
    defaultPrevented: boolean;
    isComposing: boolean;
    hasHigherOverlay: boolean;
    focusOutsideWorkbench: boolean;
    openPopover: DirectorWorkbenchPopover;
}): "ignore" | "close_popover" | "close_workbench" {
    if (input.defaultPrevented || input.isComposing || input.hasHigherOverlay || input.focusOutsideWorkbench) {
        return "ignore";
    }
    return input.openPopover ? "close_popover" : "close_workbench";
}

export function syncExportSequenceForShotCount(current: boolean, prevShotCount: number, nextShotCount: number): boolean {
    if (nextShotCount <= 1) return false;
    if (prevShotCount <= 1 && nextShotCount > 1) return true;
    return current;
}

type DirectorV2WorkbenchProps = {
    open: boolean;
    nodeId?: string;
    projectId?: string;
    spec: DirectorStageSpec;
    theme: CanvasTheme;
    imageOptions: DirectorImageOption[];
    reconstructing?: boolean;
    reconstructError?: string | null;
    exporting?: boolean;
    readOnly?: boolean;
    allowLocalEngine?: boolean;
    assistantOpen?: boolean;
    onClose: () => void;
    onChangeSpec: (next: DirectorStageSpec) => void;
    onAppendProp?: (prop: StageProp) => void;
    onReconstruct: (mode: ReconstructionMode, sourceNodeId?: string) => void;
    onExportDrafts: (sequence?: boolean) => void;
    onCreateCloudPrevisDraft?: (model: CloudPrevisModelId) => void;
    onToggleAssistant?: () => void;
};

export function DirectorV2Workbench({
    open,
    nodeId,
    projectId = "",
    spec,
    theme,
    imageOptions,
    reconstructing = false,
    reconstructError = null,
    exporting = false,
    readOnly = false,
    allowLocalEngine = !isWebWorkspaceMode(),
    assistantOpen = false,
    onClose,
    onChangeSpec,
    onAppendProp,
    onReconstruct,
    onExportDrafts,
    onCreateCloudPrevisDraft,
    onToggleAssistant,
}: DirectorV2WorkbenchProps) {
    const [cameraView, setCameraView] = useState<CameraViewMode>("camera");
    const [viewMode, setViewMode] = useState<DirectorViewMode>("scene_plus_clay");
    const [selectedActorId, setSelectedActorId] = useState<string | null>(spec.cast[0]?.id || null);
    const [readOnlyShotId, setReadOnlyShotId] = useState<string | null>(null);
    const [playing, setPlaying] = useState(false);
    const [playheadSec, setPlayheadSec] = useState(0);
    const [keyframeThumbs, setKeyframeThumbs] = useState<DirectorKeyframeThumbs>({});
    const [exportSequence, setExportSequence] = useState(spec.shots.length > 1);
    const [openPopover, setOpenPopover] = useState<DirectorWorkbenchPopover>(null);

    const rootRef = useRef<HTMLDivElement | null>(null);
    const sceneTriggerRef = useRef<HTMLButtonElement | null>(null);
    const cloudTriggerRef = useRef<HTMLButtonElement | null>(null);
    const popoverPanelRef = useRef<HTMLDivElement | null>(null);
    const prevShotCountRef = useRef(spec.shots.length);

    const cloudProp = useDirectorCloudProp({
        projectId,
        spec,
        imageOptions,
        readOnly,
        onChangeSpec,
        onAppendProp,
    });

    const effectiveActiveShotId = readOnly && readOnlyShotId && spec.shots.some((s) => s.id === readOnlyShotId)
        ? readOnlyShotId
        : spec.activeShotId;
    const compiled = useMemo(() => compileDirectorStage(spec, effectiveActiveShotId), [spec, effectiveActiveShotId]);
    const activeShot = spec.shots.find((s) => s.id === effectiveActiveShotId) || spec.shots[0];
    const engineMode: ReconstructionMode = allowLocalEngine && spec.stage.reconstructionMode === "local" ? "local" : "cloud";

    const boundSource = useMemo(
        () => imageOptions.find((img) => img.nodeId === spec.stage.sourceImageNodeId) || null,
        [imageOptions, spec.stage.sourceImageNodeId],
    );
    const characterImageUrls = useMemo(() => {
        const urls: Record<string, string> = {};
        for (const actor of spec.cast) {
            if (!actor.characterNodeId) continue;
            const match = imageOptions.find((img) => img.nodeId === actor.characterNodeId);
            if (match?.url) urls[actor.id] = match.url;
        }
        return urls;
    }, [imageOptions, spec.cast]);
    const depthMapUrl = spec.stage.depthMapResourceId ? resourceFileUrl(spec.stage.depthMapResourceId) : undefined;
    const selectedActor = compiled.cast.find((c) => c.id === selectedActorId) || compiled.cast[0] || null;

    useEffect(() => {
        const prevCount = prevShotCountRef.current;
        const nextCount = spec.shots.length;
        if (prevCount !== nextCount) {
            prevShotCountRef.current = nextCount;
            setExportSequence((current) => syncExportSequenceForShotCount(current, prevCount, nextCount));
        }
    }, [spec.shots.length]);

    useEffect(() => {
        if (!activeShot) return;
        setPlayheadSec((prev) => (prev > activeShot.durationSec ? 0 : prev));
    }, [activeShot?.id, activeShot?.durationSec]);

    useEffect(() => {
        if (!playing || !activeShot) return;
        let raf = 0;
        let last = performance.now();
        const step = (now: number) => {
            const dt = (now - last) / 1000;
            last = now;
            setPlayheadSec((prev) => {
                const next = prev + dt;
                return next >= activeShot.durationSec ? 0 : next;
            });
            raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
        return () => cancelAnimationFrame(raf);
    }, [playing, activeShot]);

    useEffect(() => {
        if (!openPopover) return;
        const onPointerDown = (e: PointerEvent) => {
            const target = e.target as Node | null;
            if (!target) return;
            if (
                sceneTriggerRef.current?.contains(target) ||
                cloudTriggerRef.current?.contains(target) ||
                popoverPanelRef.current?.contains(target)
            ) {
                return;
            }
            setOpenPopover(null);
        };
        window.addEventListener("pointerdown", onPointerDown);
        return () => window.removeEventListener("pointerdown", onPointerDown);
    }, [openPopover]);

    useEffect(() => {
        if (!open) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            const activeEl = document.activeElement;
            const focusOutsideWorkbench = Boolean(activeEl && activeEl !== document.body && !rootRef.current?.contains(activeEl));
            const action = resolveDirectorEscapeAction({
                defaultPrevented: e.defaultPrevented,
                isComposing: e.isComposing || e.keyCode === 229,
                hasHigherOverlay: hasHigherOverlay(),
                focusOutsideWorkbench,
                openPopover,
            });
            if (action === "ignore") return;
            e.stopPropagation();
            if (action === "close_popover") {
                setOpenPopover(null);
                return;
            }
            onClose();
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [open, openPopover, onClose]);

    if (!open) return null;

    const updateShot = (patch: Partial<DirectorShot>) => {
        if (readOnly || !activeShot) return;
        onChangeSpec({
            ...spec,
            shots: spec.shots.map((s) => (s.id === activeShot.id ? { ...s, ...patch } : s)),
        });
    };

    const handleApplyPreset = (presetId: MultiCutPresetId) => {
        if (readOnly) return;
        onChangeSpec(applyMultiCutPreset(spec, presetId));
        if (!exportSequence) setExportSequence(true);
    };

    const addActor = () => {
        if (readOnly) return;
        const idx = spec.cast.length;
        const id = `actor-${Date.now().toString(36).slice(-4)}`;
        const offsetX = idx === 0 ? 0 : idx % 2 === 1 ? -0.9 : 0.9;
        const nextSpec: DirectorStageSpec = {
            ...spec,
            cast: [
                ...spec.cast,
                {
                    id,
                    name: `角色 ${idx + 1}`,
                    colorTag: ACTOR_COLOR_ORDER[idx % ACTOR_COLOR_ORDER.length],
                    bodyPreset: "standard_male",
                    position: [offsetX, 0, 0],
                    facing: "camera",
                    pose: "stand",
                },
            ],
        };
        setSelectedActorId(id);
        onChangeSpec(nextSpec);
    };

    const updateSelectedActor = (patch: Partial<DirectorStageSpec["cast"][number]>) => {
        if (readOnly || !selectedActor) return;
        onChangeSpec({
            ...spec,
            cast: spec.cast.map((c) => (c.id === selectedActor.id ? { ...c, ...patch } : c)),
        });
    };

    const moveActor = (actorId: string, pos: Vec3) => {
        if (readOnly) return;
        onChangeSpec({
            ...spec,
            cast: spec.cast.map((c) => (c.id === actorId ? { ...c, position: [pos[0], 0, pos[2]] } : c)),
        });
    };

    const sceneTriggerLabel =
        spec.stage.kind === "metric_3d"
            ? engineMode === "local"
                ? "本地 3D 空间"
                : "单图 3D 空间"
            : templateLabel(spec.stage.templateId);
    const customPropCount = spec.props.filter((p) => Boolean(p.glbResourceId)).length;

    return (
        <div
            ref={rootRef}
            role="region"
            aria-label="3D 导演台工作台"
            data-director-workbench="true"
            data-canvas-keyboard-scope="director-workbench"
            data-agent-quote-source={`3D 导演台「${spec.title || "3D 导演片场"}」`}
            data-agent-quote-kind="director"
            data-agent-quote-node-id={nodeId}
            onKeyDown={(e) => e.stopPropagation()}
            className="absolute inset-0 z-[var(--z-popover)] flex flex-col p-2.5 md:p-3"
            style={{ background: theme.canvas.background, color: theme.node.text }}
        >
            {/* Single Sleek Top Bar (anchors both popovers to full bar width to avoid clipping on wrap) */}
            <div
                className="relative flex flex-wrap items-center justify-between gap-1.5 rounded-[var(--r-lg)] border px-2.5 py-1.5 text-[12px]"
                style={{ background: theme.node.fill, borderColor: theme.node.stroke }}
            >
                <div className="flex min-w-0 items-center gap-1.5">
                    <Clapperboard className="size-4 shrink-0 text-[var(--director-accent)]" />
                    <input
                        value={spec.title}
                        disabled={readOnly}
                        onChange={(e) => {
                            if (readOnly) return;
                            onChangeSpec({ ...spec, title: e.target.value });
                        }}
                        aria-label="片场名称"
                        className="h-7 w-28 rounded-[var(--r-sm)] border bg-transparent px-2 text-[12px] font-semibold outline-none focus:border-[var(--director-accent)] disabled:opacity-50"
                        style={{ borderColor: theme.node.stroke }}
                    />

                    {/* Scene & Reconstruction Popover Trigger */}
                    <button
                        ref={sceneTriggerRef}
                        type="button"
                        aria-expanded={openPopover === "scene"}
                        onClick={() => setOpenPopover(openPopover === "scene" ? null : "scene")}
                        className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-[var(--r-sm)] border px-2 text-[12px] font-medium transition-colors hover:border-[var(--director-accent)]"
                        style={{
                            borderColor: openPopover === "scene" ? "var(--director-accent)" : theme.node.stroke,
                            background: openPopover === "scene" ? "color-mix(in srgb, var(--director-accent) 12%, transparent)" : "transparent",
                        }}
                    >
                        <span>{sceneTriggerLabel}</span>
                        <ChevronDown className="size-3 opacity-65" />
                    </button>
                </div>

                {/* Center: Minimal View Switcher */}
                <div className="flex items-center gap-0.5 rounded-[var(--r-md)] border p-0.5 text-[12px]" style={{ borderColor: theme.node.stroke }}>
                    {(
                        [
                            ["camera", "机位"],
                            ["free", "环绕"],
                            ["topdown", "俯视"],
                        ] as const
                    ).map(([mode, label]) => (
                        <button
                            key={mode}
                            type="button"
                            aria-pressed={cameraView === mode}
                            onClick={() => setCameraView(mode)}
                            className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-[var(--r-sm)] px-2 font-medium transition-colors"
                            style={{
                                background: cameraView === mode ? "var(--director-accent)" : "transparent",
                                color: cameraView === mode ? "var(--director-on-accent)" : theme.node.text,
                            }}
                        >
                            {mode === "camera" ? <Camera className="size-3" /> : null}
                            <span>{label}</span>
                        </button>
                    ))}
                    <button
                        type="button"
                        onClick={() =>
                            setViewMode(
                                viewMode === "scene_plus_clay" ? "clay_only" : viewMode === "clay_only" ? "depth_view" : "scene_plus_clay",
                            )
                        }
                        className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-[var(--r-sm)] px-2 opacity-80 hover:opacity-100"
                        title="切换白模显示模式"
                    >
                        <Eye className="size-3" />
                        <span>{viewMode === "scene_plus_clay" ? "实景" : viewMode === "clay_only" ? "白模" : "深度"}</span>
                    </button>
                </div>

                {/* Right: Props/Previs Popover + Side-by-Side AI Agent + Export + Close */}
                <div className="flex items-center gap-1.5">
                    <button
                        ref={cloudTriggerRef}
                        type="button"
                        aria-expanded={openPopover === "cloud"}
                        onClick={() => setOpenPopover(openPopover === "cloud" ? null : "cloud")}
                        className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-[var(--r-sm)] border px-2 text-[12px] font-medium transition-colors hover:border-[var(--director-accent)]"
                        style={{
                            borderColor: openPopover === "cloud" || cloudProp.generatingProp ? "var(--director-accent)" : theme.node.stroke,
                            background: openPopover === "cloud" ? "color-mix(in srgb, var(--director-accent) 12%, transparent)" : "transparent",
                        }}
                    >
                        {cloudProp.generatingProp ? (
                            <Loader2 className="size-3.5 animate-spin text-[var(--director-accent)]" />
                        ) : (
                            <Box className="size-3.5 text-[var(--director-accent)]" />
                        )}
                        <span>
                            {cloudProp.generatingProp
                                ? "道具生成中…"
                                : customPropCount > 0
                                  ? `道具/预演(${customPropCount})`
                                  : "道具/预演"}
                        </span>
                        <ChevronDown className="size-3 opacity-65" />
                    </button>

                    {onToggleAssistant ? (
                        <button
                            type="button"
                            aria-pressed={assistantOpen}
                            onClick={onToggleAssistant}
                            className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-[var(--r-sm)] border px-2 text-[12px] font-medium transition-colors hover:border-[var(--director-accent)]"
                            style={{
                                borderColor: assistantOpen ? "var(--director-accent)" : theme.node.stroke,
                                background: assistantOpen ? "color-mix(in srgb, var(--director-accent) 14%, transparent)" : "transparent",
                            }}
                            title="在右侧同屏展开 BeefTV Agent，边看 3D 视口边对话调整"
                        >
                            <Sparkles className="size-3.5 text-[var(--director-accent)]" />
                            <span>{assistantOpen ? "助手同屏" : "AI 助手"}</span>
                        </button>
                    ) : null}

                    <button
                        type="button"
                        disabled={readOnly || exporting}
                        onClick={() => onExportDrafts(exportSequence)}
                        title="导出 3D 白模与精修首帧+视频草稿"
                        className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-[var(--r-sm)] px-2.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                        style={{ background: "var(--director-accent)", color: "var(--director-on-accent)" }}
                    >
                        <span>{readOnly ? "只读预览" : exporting ? "导出中…" : "导出草稿"}</span>
                    </button>

                    <button
                        type="button"
                        aria-label="关闭 3D 导演台"
                        onClick={onClose}
                        className="grid size-7 shrink-0 place-items-center rounded-[var(--r-sm)] border hover:bg-black/5 dark:hover:bg-white/5"
                        style={{ borderColor: theme.node.stroke }}
                    >
                        <X className="size-4" />
                    </button>
                </div>

                {openPopover ? (
                    <div ref={popoverPanelRef} className="contents">
                        {openPopover === "scene" ? (
                            <DirectorV2ScenePopover
                                spec={spec}
                                theme={theme}
                                imageOptions={imageOptions}
                                allowLocalEngine={allowLocalEngine}
                                engineMode={engineMode}
                                reconstructing={reconstructing}
                                readOnly={readOnly}
                                onChangeSpec={onChangeSpec}
                                onReconstruct={onReconstruct}
                            />
                        ) : (
                            <DirectorV2CloudPopover
                                theme={theme}
                                imageOptions={imageOptions}
                                readOnly={readOnly}
                                propController={cloudProp}
                                onCreateCloudPrevisDraft={onCreateCloudPrevisDraft}
                            />
                        )}
                    </div>
                ) : null}
            </div>

            {reconstructError ? (
                <div className="mt-2 flex items-center justify-between gap-2 rounded-[var(--r-md)] border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[12px]">
                    <div className="flex items-center gap-2">
                        <AlertTriangle className="size-4 shrink-0 text-amber-500" />
                        <span>{reconstructError}</span>
                    </div>
                    {!readOnly && allowLocalEngine && engineMode === "cloud" && spec.stage.sourceImageNodeId ? (
                        <button
                            type="button"
                            onClick={() => {
                                onChangeSpec({ ...spec, stage: { ...spec.stage, reconstructionMode: "local" } });
                                onReconstruct("local", spec.stage.sourceImageNodeId);
                            }}
                            className="shrink-0 rounded-[var(--r-sm)] bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white"
                        >
                            一键改用本地免费深度
                        </button>
                    ) : null}
                </div>
            ) : null}

            {/* Breathing 3D Viewport */}
            <div className="relative my-2 min-h-[280px] flex-1 overflow-hidden rounded-[var(--r-lg)] border" style={{ borderColor: theme.node.stroke }}>
                <Suspense
                    fallback={
                        <div className="grid h-full w-full place-items-center text-[12px] opacity-75">正在加载 3D 导演视口…</div>
                    }
                >
                    <LazyViewport
                        compiled={compiled}
                        cameraView={cameraView}
                        viewMode={viewMode}
                        playheadSec={playheadSec}
                        selectedActorId={selectedActor?.id || null}
                        readOnly={readOnly}
                        sourceImageUrl={boundSource?.url}
                        depthMapUrl={depthMapUrl}
                        characterImageUrls={characterImageUrls}
                        onSelectActor={setSelectedActorId}
                        onMoveActor={moveActor}
                        onKeyframesCaptured={setKeyframeThumbs}
                    />
                </Suspense>

                {activeShot ? (
                    <DirectorV2ShotPreview
                        thumbs={keyframeThumbs}
                        playheadSec={playheadSec}
                        durationSec={activeShot.durationSec}
                        onJumpToTime={(t) => {
                            setPlaying(false);
                            setPlayheadSec(t);
                        }}
                    />
                ) : null}

                {compiled.warnings.length > 0 ? (
                    <div className="pointer-events-none absolute top-3 left-3 flex flex-col gap-1">
                        {compiled.warnings.slice(0, 2).map((w, idx) => (
                            <span key={idx} className="rounded bg-black/70 px-2.5 py-1 text-[11px] text-amber-200">
                                {w.message}
                            </span>
                        ))}
                    </div>
                ) : null}

                {activeShot ? (
                    <div className="absolute inset-x-4 bottom-3 flex items-center gap-3 rounded-full bg-black/70 px-3.5 py-1.5 text-white backdrop-blur-xs">
                        <button
                            type="button"
                            aria-label={playing ? "暂停预演" : "播放 24fps 运镜预演"}
                            onClick={() => setPlaying((p) => !p)}
                            className="grid size-6 shrink-0 place-items-center rounded-full bg-white/15 hover:bg-white/25"
                        >
                            {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                        </button>
                        <input
                            type="range"
                            min={0}
                            max={activeShot.durationSec}
                            step={1 / 24}
                            value={playheadSec}
                            onChange={(e) => {
                                setPlaying(false);
                                setPlayheadSec(Number(e.target.value));
                            }}
                            aria-label="运镜时间轴"
                            className="h-1.5 flex-1 accent-[var(--director-accent)]"
                        />
                        <span className="w-20 text-right font-mono text-[11px]">
                            {playheadSec.toFixed(1)}s / {activeShot.durationSec.toFixed(1)}s
                        </span>
                    </div>
                ) : null}
            </div>

            {/* Bottom Compact 2-Row Dock: Shots + Cast */}
            <div
                className="flex flex-col gap-1.5 rounded-[var(--r-lg)] border px-3 py-2 text-[12px]"
                style={{ background: theme.node.fill, borderColor: theme.node.stroke }}
            >
                {/* Row 1: Shots + Multi-cut Preset + Camera */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 font-medium opacity-65">
                            <Layers className="size-3.5" /> 镜头
                        </span>
                        {spec.shots.map((shot, idx) => {
                            const active = effectiveActiveShotId === shot.id;
                            return (
                                <button
                                    key={shot.id}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => {
                                        if (readOnly) {
                                            setReadOnlyShotId(shot.id);
                                            return;
                                        }
                                        onChangeSpec({ ...spec, activeShotId: shot.id });
                                    }}
                                    className="inline-flex h-7 items-center rounded-[var(--r-sm)] border px-2 text-[12px] font-medium transition-colors"
                                    style={{
                                        borderColor: active ? "var(--director-accent)" : theme.node.stroke,
                                        background: active ? "var(--director-accent)" : "transparent",
                                        color: active ? "var(--director-on-accent)" : theme.node.text,
                                    }}
                                >
                                    {shot.name || `镜 ${idx + 1}`} · {shot.durationSec}s
                                </button>
                            );
                        })}
                        <select
                            aria-label="套用多镜模板"
                            disabled={readOnly}
                            value=""
                            onChange={(e) => {
                                if (e.target.value) handleApplyPreset(e.target.value as MultiCutPresetId);
                            }}
                            className="h-7 rounded-[var(--r-sm)] border border-dashed bg-transparent px-2 text-[12px] opacity-85 hover:border-[var(--director-accent)] disabled:opacity-40"
                            style={{ borderColor: theme.node.stroke }}
                        >
                            <option value="">+ 多镜模板</option>
                            {MULTI_CUT_PRESETS.map((preset) => (
                                <option key={preset.id} value={preset.id}>
                                    {preset.label}
                                </option>
                            ))}
                        </select>
                        {spec.shots.length > 1 ? (
                            <label className="ml-1 inline-flex cursor-pointer items-center gap-1 text-[12px] opacity-85">
                                <input
                                    type="checkbox"
                                    disabled={readOnly}
                                    checked={exportSequence}
                                    onChange={(e) => setExportSequence(e.target.checked)}
                                    aria-label="导出连贯多镜头成片"
                                    className="accent-[var(--director-accent)]"
                                />
                                <span>连贯多镜导出</span>
                            </label>
                        ) : null}
                    </div>

                    {activeShot ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                            <select
                                aria-label="景别"
                                disabled={readOnly}
                                value={activeShot.shotSize}
                                onChange={(e) => updateShot({ shotSize: e.target.value })}
                                className="h-7 rounded-[var(--r-sm)] border bg-transparent px-2 text-[12px] disabled:opacity-50"
                                style={{ borderColor: theme.node.stroke }}
                            >
                                {SHOT_SIZES.map((s) => (
                                    <option key={s.id} value={s.id}>{s.label}</option>
                                ))}
                            </select>
                            <select
                                aria-label="角度"
                                disabled={readOnly}
                                value={activeShot.angle}
                                onChange={(e) => updateShot({ angle: e.target.value })}
                                className="h-7 rounded-[var(--r-sm)] border bg-transparent px-2 text-[12px] disabled:opacity-50"
                                style={{ borderColor: theme.node.stroke }}
                            >
                                {CAMERA_ANGLES.map((a) => (
                                    <option key={a.id} value={a.id}>{a.label}</option>
                                ))}
                            </select>
                            <select
                                aria-label="运镜"
                                disabled={readOnly}
                                value={activeShot.cameraMove}
                                onChange={(e) => updateShot({ cameraMove: e.target.value })}
                                className="h-7 rounded-[var(--r-sm)] border bg-transparent px-2 text-[12px] disabled:opacity-50"
                                style={{ borderColor: theme.node.stroke }}
                            >
                                {CAMERA_MOVES.map((m) => (
                                    <option key={m.id} value={m.id}>{m.label}</option>
                                ))}
                            </select>
                            <select
                                aria-label="焦段"
                                disabled={readOnly}
                                value={String(Math.round(activeShot.focalLengthMm || 35))}
                                onChange={(e) => updateShot({ focalLengthMm: Number(e.target.value) })}
                                className="h-7 rounded-[var(--r-sm)] border bg-transparent px-2 text-[12px] disabled:opacity-50"
                                style={{ borderColor: theme.node.stroke }}
                            >
                                {[24, 35, 50, 85].map((mm) => (
                                    <option key={mm} value={mm}>{mm}mm</option>
                                ))}
                            </select>
                        </div>
                    ) : null}
                </div>

                {/* Row 2: Cast + Selected Actor Controls */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 font-medium opacity-65">
                            <Users className="size-3.5" /> 角色
                        </span>
                        {compiled.cast.map((actor) => {
                            const active = selectedActor?.id === actor.id;
                            return (
                                <button
                                    key={actor.id}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => setSelectedActorId(actor.id)}
                                    className="inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px]"
                                    style={{
                                        borderColor: active ? "var(--director-accent)" : theme.node.stroke,
                                        background: active ? "color-mix(in srgb, var(--director-accent) 12%, transparent)" : "transparent",
                                    }}
                                >
                                    <span className="size-2 rounded-full" style={{ background: COLOR_TAG_HEX[actor.colorTag] || "#3b82f6" }} />
                                    <span>{actor.name}</span>
                                </button>
                            );
                        })}
                        <button
                            type="button"
                            disabled={readOnly}
                            onClick={addActor}
                            className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed px-2.5 text-[12px] hover:border-[var(--director-accent)] disabled:opacity-40"
                            style={{ borderColor: theme.node.stroke }}
                        >
                            <Plus className="size-3" /> 添加角色
                        </button>
                    </div>

                    {selectedActor ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                            <div className="flex items-center gap-1 rounded-[var(--r-sm)] border px-1.5 py-1" style={{ borderColor: theme.node.stroke }}>
                                {ACTOR_COLOR_ORDER.map((tag) => (
                                    <button
                                        key={tag}
                                        type="button"
                                        aria-pressed={selectedActor.colorTag === tag}
                                        disabled={readOnly}
                                        aria-label={`角色颜色 ${tag}`}
                                        onClick={() => updateSelectedActor({ colorTag: tag })}
                                        className="size-3.5 rounded-full transition-transform hover:scale-110 disabled:opacity-40"
                                        style={{
                                            background: COLOR_TAG_HEX[tag],
                                            outline: selectedActor.colorTag === tag ? "2px solid currentColor" : "none",
                                            outlineOffset: "1px",
                                        }}
                                    />
                                ))}
                            </div>
                            <select
                                aria-label="角色动作姿态"
                                disabled={readOnly}
                                value={selectedActor.pose || "stand"}
                                onChange={(e) => updateSelectedActor({ pose: e.target.value })}
                                className="h-7 rounded-[var(--r-sm)] border bg-transparent px-2 text-[12px] disabled:opacity-50"
                                style={{ borderColor: theme.node.stroke }}
                            >
                                {DIRECTOR_POSES.map((p) => (
                                    <option key={p.id} value={p.id}>{p.label}</option>
                                ))}
                            </select>
                            <select
                                aria-label="角色身形比例"
                                disabled={readOnly}
                                value={selectedActor.bodyPreset || "standard_male"}
                                onChange={(e) => updateSelectedActor({ bodyPreset: e.target.value })}
                                className="h-7 rounded-[var(--r-sm)] border bg-transparent px-2 text-[12px] disabled:opacity-50"
                                style={{ borderColor: theme.node.stroke }}
                            >
                                {BODY_PRESETS.map((b) => (
                                    <option key={b.id} value={b.id}>{b.label}</option>
                                ))}
                            </select>
                            <button
                                type="button"
                                aria-label="移除选中角色"
                                disabled={readOnly}
                                onClick={() => {
                                    if (readOnly) return;
                                    onChangeSpec({ ...spec, cast: spec.cast.filter((c) => c.id !== selectedActor.id) });
                                }}
                                className="grid size-7 place-items-center rounded-[var(--r-sm)] border text-red-500 hover:bg-red-500/10 disabled:opacity-40"
                                style={{ borderColor: theme.node.stroke }}
                            >
                                <Trash2 className="size-3.5" />
                            </button>
                        </div>
                    ) : null}
                </div>
            </div>
        </div>
    );
}
