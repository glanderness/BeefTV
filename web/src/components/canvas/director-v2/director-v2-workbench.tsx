import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Camera, Clapperboard, Cloud, Cpu, Eye, Pause, Play, Plus, RefreshCw, Sparkles, Trash2, Users, X } from "lucide-react";

import { buildShotPrompts, compileDirectorStage, templatePropsFor } from "@/lib/director-v2/compiler";
import type { DirectorViewMode } from "@/lib/director-v2/depth-scene";
import {
    BODY_PRESETS,
    CAMERA_ANGLES,
    CAMERA_MOVES,
    COLOR_TAG_HEX,
    DIRECTOR_POSES,
    SHOT_SIZES,
    STAGE_TEMPLATES,
} from "@/lib/director-v2/presets";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { resourceFileUrl } from "@/services/api/resources";
import type { DirectorShot, DirectorStageSpec, ReconstructionMode, StageProp, Vec3 } from "@/lib/director-v2/types";
import type { CanvasTheme } from "@/lib/canvas-theme";
import type { CameraViewMode, DirectorKeyframeThumbs } from "./director-v2-viewport";
import { DirectorV2CloudPanels } from "./director-v2-cloud-panels";
import { DirectorV2ShotPreview } from "./director-v2-shot-preview";
import type { CloudPrevisModelId } from "@/services/api/director-cloud";

const LazyViewport = lazy(() => import("./director-v2-viewport").then((m) => ({ default: m.DirectorV2Viewport })));

export type DirectorImageOption = {
    nodeId: string;
    title: string;
    resourceId?: string;
    url?: string;
};

type DirectorV2WorkbenchProps = {
    open: boolean;
    projectId?: string;
    spec: DirectorStageSpec;
    theme: CanvasTheme;
    imageOptions: DirectorImageOption[];
    reconstructing?: boolean;
    reconstructError?: string | null;
    exporting?: boolean;
    readOnly?: boolean;
    allowLocalEngine?: boolean;
    onClose: () => void;
    onChangeSpec: (next: DirectorStageSpec) => void;
    onAppendProp?: (prop: StageProp) => void;
    onReconstruct: (mode: ReconstructionMode, sourceNodeId?: string) => void;
    onExportDrafts: (sequence?: boolean) => void;
    onCreateCloudPrevisDraft?: (model: CloudPrevisModelId) => void;
    onAskAssistant?: () => void;
};

export function DirectorV2Workbench({
    open,
    projectId = "",
    spec,
    theme,
    imageOptions,
    reconstructing = false,
    reconstructError = null,
    exporting = false,
    readOnly = false,
    allowLocalEngine = !isWebWorkspaceMode(),
    onClose,
    onChangeSpec,
    onAppendProp,
    onReconstruct,
    onExportDrafts,
    onCreateCloudPrevisDraft,
    onAskAssistant,
}: DirectorV2WorkbenchProps) {
    const [cameraView, setCameraView] = useState<CameraViewMode>("camera");
    const [viewMode, setViewMode] = useState<DirectorViewMode>("scene_plus_clay");
    const [selectedActorId, setSelectedActorId] = useState<string | null>(spec.cast[0]?.id || null);
    const [playing, setPlaying] = useState(false);
    const [playheadSec, setPlayheadSec] = useState(0);
    const [keyframeThumbs, setKeyframeThumbs] = useState<DirectorKeyframeThumbs>({});
    const [exportSequence, setExportSequence] = useState(spec.shots.length > 1);

    const compiled = useMemo(() => compileDirectorStage(spec, spec.activeShotId), [spec]);
    const activeShot = spec.shots.find((s) => s.id === spec.activeShotId) || spec.shots[0];
    const prompts = useMemo(() => buildShotPrompts(spec, activeShot?.id), [spec, activeShot?.id]);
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
        if (!open) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.stopPropagation();
                onClose();
            }
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [open, onClose]);

    if (!open) return null;

    const updateShot = (patch: Partial<DirectorShot>) => {
        if (readOnly || !activeShot) return;
        onChangeSpec({
            ...spec,
            shots: spec.shots.map((s) => (s.id === activeShot.id ? { ...s, ...patch } : s)),
        });
    };

    const addActor = () => {
        if (readOnly) return;
        const idx = spec.cast.length;
        const id = `actor-${Date.now().toString(36).slice(-4)}`;
        const palette = Object.keys(COLOR_TAG_HEX);
        const offsetX = idx === 0 ? 0 : idx % 2 === 1 ? -0.9 : 0.9;
        const nextSpec: DirectorStageSpec = {
            ...spec,
            cast: [
                ...spec.cast,
                {
                    id,
                    name: `角色 ${idx + 1}`,
                    colorTag: palette[idx % palette.length],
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

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="3D 导演片场工作台"
            data-director-workbench="true"
            data-canvas-keyboard-scope="director-workbench"
            onKeyDown={(e) => e.stopPropagation()}
            className="fixed inset-0 z-[var(--z-toast)] flex flex-col p-3 md:p-4"
            style={{ background: theme.canvas.background, color: theme.node.text }}
        >
            {/* Top Toolbar */}
            <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-lg)] border px-3 py-2"
                style={{ background: theme.node.fill, borderColor: theme.node.stroke }}
            >
                <div className="flex flex-wrap items-center gap-2">
                    <Clapperboard className="size-4 text-[var(--director-accent)]" />
                    <input
                        value={spec.title}
                        disabled={readOnly}
                        onChange={(e) => onChangeSpec({ ...spec, title: e.target.value })}
                        aria-label="片场名称"
                        className="w-36 rounded-[var(--r-sm)] border bg-transparent px-2 py-1 text-[13px] font-semibold outline-none focus:border-[var(--director-accent)] disabled:opacity-50"
                        style={{ borderColor: theme.node.stroke }}
                    />
                    <div className="flex items-center gap-0.5 rounded-[var(--r-md)] border p-0.5 text-[11px]" style={{ borderColor: theme.node.stroke }}>
                        {(
                            [
                                ["capsule", "色块胶囊"],
                                ["mannequin", "高幅人形"],
                            ] as const
                        ).map(([styleId, label]) => {
                            const active = (spec.stage.actorStyle || "capsule") === styleId;
                            return (
                                <button
                                    key={styleId}
                                    type="button"
                                    disabled={readOnly}
                                    onClick={() =>
                                        onChangeSpec({ ...spec, stage: { ...spec.stage, actorStyle: styleId } })
                                    }
                                    className="inline-flex h-6 items-center rounded-[var(--r-sm)] px-2 font-medium transition-colors disabled:opacity-50"
                                    style={{
                                        background: active ? "var(--director-accent)" : "transparent",
                                        color: active ? "#ffffff" : theme.node.text,
                                    }}
                                >
                                    {label}
                                </button>
                            );
                        })}
                    </div>

                    <select
                        aria-label="内置片场模板"
                        disabled={readOnly}
                        value={spec.stage.templateId || "empty_studio"}
                        onChange={(e) => {
                            const tid = e.target.value;
                            onChangeSpec({
                                ...spec,
                                stage: { ...spec.stage, kind: "template", templateId: tid },
                                props: templatePropsFor(tid),
                            });
                        }}
                        className="h-7 rounded-[var(--r-sm)] border bg-transparent px-2 text-[12px]"
                        style={{ borderColor: theme.node.stroke }}
                    >
                        {STAGE_TEMPLATES.map((t) => (
                            <option key={t.id} value={t.id}>
                                {t.label}
                            </option>
                        ))}
                    </select>

                    {/* Engine Selector: Desktop Cloud/Local Switcher vs Hosted Web Cloud-only Badge */}
                    {allowLocalEngine ? (
                        <div className="flex items-center gap-1 rounded-[var(--r-md)] border p-0.5" style={{ borderColor: theme.node.stroke }}>
                            <button
                                type="button"
                                onClick={() =>
                                    onChangeSpec({ ...spec, stage: { ...spec.stage, reconstructionMode: "cloud" } })
                                }
                                className="inline-flex h-6 items-center gap-1 rounded-[var(--r-sm)] px-2 text-[11px] font-medium transition-colors"
                                style={{
                                    background: engineMode === "cloud" ? "var(--director-accent)" : "transparent",
                                    color: engineMode === "cloud" ? "#ffffff" : theme.node.text,
                                }}
                            >
                                <Cloud className="size-3" />
                                云端 3D 重建（推荐）
                            </button>
                            <button
                                type="button"
                                onClick={() =>
                                    onChangeSpec({ ...spec, stage: { ...spec.stage, reconstructionMode: "local" } })
                                }
                                className="inline-flex h-6 items-center gap-1 rounded-[var(--r-sm)] px-2 text-[11px] font-medium transition-colors"
                                style={{
                                    background: engineMode === "local" ? "var(--director-accent)" : "transparent",
                                    color: engineMode === "local" ? "#ffffff" : theme.node.text,
                                }}
                            >
                                <Cpu className="size-3" />
                                本地免费深度
                            </button>
                        </div>
                    ) : (
                        <span
                            data-testid="director-v2-web-cloud-badge"
                            className="inline-flex h-7 items-center gap-1 rounded-[var(--r-md)] border px-2.5 text-[11px] font-medium"
                            style={{ borderColor: theme.node.stroke, color: theme.node.text }}
                        >
                            <Cloud className="size-3 text-[var(--director-accent)]" />
                            云端 3D 重建
                        </span>
                    )}

                    {imageOptions.length > 0 ? (
                        <div className="flex items-center gap-1">
                            <select
                                aria-label="选择实景参考图"
                                value={spec.stage.sourceImageNodeId || ""}
                                onChange={(e) => {
                                    const img = imageOptions.find((o) => o.nodeId === e.target.value);
                                    onChangeSpec({
                                        ...spec,
                                        stage: {
                                            ...spec.stage,
                                            sourceImageNodeId: img?.nodeId,
                                            sourceImageTitle: img?.title,
                                        },
                                    });
                                }}
                                className="h-7 max-w-[140px] rounded-[var(--r-sm)] border bg-transparent px-2 text-[12px]"
                                style={{ borderColor: theme.node.stroke }}
                            >
                                <option value="">绑定参考图重建…</option>
                                {imageOptions.map((img) => (
                                    <option key={img.nodeId} value={img.nodeId}>
                                        {img.title || img.nodeId}
                                    </option>
                                ))}
                            </select>
                            <button
                                type="button"
                                disabled={readOnly || reconstructing || !spec.stage.sourceImageNodeId}
                                onClick={() => onReconstruct(engineMode, spec.stage.sourceImageNodeId)}
                                className="inline-flex h-7 items-center gap-1 rounded-[var(--r-sm)] border px-2 text-[12px] font-medium disabled:opacity-40"
                                style={{ borderColor: theme.node.stroke }}
                            >
                                <RefreshCw className={`size-3 ${reconstructing ? "animate-spin" : ""}`} />
                                <span>{reconstructing ? "重建中…" : "重建 3D"}</span>
                            </button>
                        </div>
                    ) : null}
                </div>

                <div className="flex items-center gap-2">
                    <div className="flex items-center gap-0.5 rounded-[var(--r-md)] border p-0.5 text-[11px]" style={{ borderColor: theme.node.stroke }}>
                        {(
                            [
                                ["camera", "摄影机视角"],
                                ["free", "自由环绕"],
                                ["topdown", "俯视棋盘"],
                            ] as const
                        ).map(([mode, label]) => (
                            <button
                                key={mode}
                                type="button"
                                onClick={() => setCameraView(mode)}
                                className="inline-flex h-6 items-center gap-1 rounded-[var(--r-sm)] px-2 transition-colors"
                                style={{
                                    background: cameraView === mode ? "var(--director-accent)" : "transparent",
                                    color: cameraView === mode ? "#ffffff" : theme.node.text,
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
                            className="inline-flex h-6 items-center gap-1 rounded-[var(--r-sm)] px-2"
                        >
                            <Eye className="size-3" />
                            <span>{viewMode === "scene_plus_clay" ? "实景+白模" : viewMode === "clay_only" ? "纯白模" : "深度图"}</span>
                        </button>
                    </div>

                    <button
                        type="button"
                        disabled={readOnly || exporting}
                        onClick={() => onExportDrafts(exportSequence)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-[var(--r-md)] px-3 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                        style={{ background: "var(--director-accent)" }}
                    >
                        <Sparkles className="size-3.5" />
                        <span>{readOnly ? "只读预览" : exporting ? "导出中…" : "导出精修首帧+视频草稿"}</span>
                    </button>
                    <button
                        type="button"
                        aria-label="关闭 3D 导演片场"
                        onClick={onClose}
                        className="grid size-8 place-items-center rounded-[var(--r-md)] border hover:bg-black/5 dark:hover:bg-white/5"
                        style={{ borderColor: theme.node.stroke }}
                    >
                        <X className="size-4" />
                    </button>
                </div>
            </div>

            {reconstructError ? (
                <div className="mt-2 flex items-center justify-between gap-2 rounded-[var(--r-md)] border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[12px]">
                    <div className="flex items-center gap-2">
                        <AlertTriangle className="size-4 shrink-0 text-amber-500" />
                        <span>{reconstructError}</span>
                    </div>
                    {allowLocalEngine && engineMode === "cloud" && spec.stage.sourceImageNodeId ? (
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

            {/* 3D Viewport */}
            <div className="relative my-2.5 min-h-[260px] flex-1 overflow-hidden rounded-[var(--r-lg)] border" style={{ borderColor: theme.node.stroke }}>
                <Suspense
                    fallback={
                        <div className="grid h-full w-full place-items-center text-[12px] opacity-75">正在加载轻量化 3D 导演视口…</div>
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

                {/* Compiled warnings & live two-step prompt hint */}
                {compiled.warnings.length > 0 ? (
                    <div className="pointer-events-none absolute top-3 left-3 flex flex-col gap-1">
                        {compiled.warnings.slice(0, 2).map((w, idx) => (
                            <span key={idx} className="rounded bg-black/70 px-2.5 py-1 text-[11px] text-amber-200">
                                {w.message}
                            </span>
                        ))}
                    </div>
                ) : null}

                {/* Playback Scrubber */}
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

            <DirectorV2CloudPanels
                projectId={projectId}
                spec={spec}
                theme={theme}
                imageOptions={imageOptions}
                exportSequence={exportSequence}
                readOnly={readOnly}
                onToggleExportSequence={setExportSequence}
                onChangeSpec={onChangeSpec}
                onAppendProp={onAppendProp}
                onCreateCloudPrevisDraft={onCreateCloudPrevisDraft}
            />

            {/* Bottom Compact Strip: Shot Controls + Cast & Pose */}
            <div
                className="flex flex-col gap-2 rounded-[var(--r-lg)] border px-3 py-2 text-[12px]"
                style={{ background: theme.node.fill, borderColor: theme.node.stroke }}
            >
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium opacity-70">机位与景别：</span>
                        {activeShot ? (
                            <>
                                <select aria-label="景别" value={activeShot.shotSize} onChange={(e) => updateShot({ shotSize: e.target.value })} className="h-7 rounded border bg-transparent px-1.5" style={{ borderColor: theme.node.stroke }}>
                                    {SHOT_SIZES.map((s) => (
                                        <option key={s.id} value={s.id}>{s.label}</option>
                                    ))}
                                </select>
                                <select aria-label="角度" value={activeShot.angle} onChange={(e) => updateShot({ angle: e.target.value })} className="h-7 rounded border bg-transparent px-1.5" style={{ borderColor: theme.node.stroke }}>
                                    {CAMERA_ANGLES.map((a) => (
                                        <option key={a.id} value={a.id}>{a.label}</option>
                                    ))}
                                </select>
                                <select aria-label="运镜" value={activeShot.cameraMove} onChange={(e) => updateShot({ cameraMove: e.target.value })} className="h-7 rounded border bg-transparent px-1.5" style={{ borderColor: theme.node.stroke }}>
                                    {CAMERA_MOVES.map((m) => (
                                        <option key={m.id} value={m.id}>{m.label}</option>
                                    ))}
                                </select>
                                <select aria-label="焦段" value={String(Math.round(activeShot.focalLengthMm || 35))} onChange={(e) => updateShot({ focalLengthMm: Number(e.target.value) })} className="h-7 rounded border bg-transparent px-1.5" style={{ borderColor: theme.node.stroke }}>
                                    {[24, 35, 50, 85].map((mm) => (
                                        <option key={mm} value={mm}>{mm}mm</option>
                                    ))}
                                </select>
                            </>
                        ) : null}
                    </div>
                    {onAskAssistant ? (
                        <button
                            type="button"
                            onClick={onAskAssistant}
                            className="inline-flex h-7 items-center gap-1 rounded-[var(--r-sm)] border px-2.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/5"
                            style={{ borderColor: theme.node.stroke }}
                        >
                            <Sparkles className="size-3 text-[var(--director-accent)]" />
                            <span>让助手帮我摆机位</span>
                        </button>
                    ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 font-medium opacity-70">
                            <Users className="size-3.5" /> 角色走位：
                        </span>
                        {compiled.cast.map((actor) => (
                            <button
                                key={actor.id}
                                type="button"
                                onClick={() => setSelectedActorId(actor.id)}
                                className="inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px]"
                                style={{
                                    borderColor: selectedActor?.id === actor.id ? "var(--director-accent)" : theme.node.stroke,
                                    background: selectedActor?.id === actor.id ? "color-mix(in srgb, var(--director-accent) 12%, transparent)" : "transparent",
                                }}
                            >
                                <span className="size-2 rounded-full" style={{ background: COLOR_TAG_HEX[actor.colorTag] || "#3b82f6" }} />
                                <span>{actor.name}</span>
                            </button>
                        ))}
                        <button
                            type="button"
                            disabled={readOnly}
                            onClick={addActor}
                            className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed px-2.5 text-[11px] hover:border-[var(--director-accent)] disabled:opacity-40"
                            style={{ borderColor: theme.node.stroke }}
                        >
                            <Plus className="size-3" /> 添加角色
                        </button>
                    </div>

                    {selectedActor ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                            <select aria-label="角色动作姿态" value={selectedActor.pose || "stand"} onChange={(e) => updateSelectedActor({ pose: e.target.value })} className="h-7 rounded border bg-transparent px-1.5" style={{ borderColor: theme.node.stroke }}>
                                {DIRECTOR_POSES.map((p) => (
                                    <option key={p.id} value={p.id}>{p.label}</option>
                                ))}
                            </select>
                            <select aria-label="角色身形比例" value={selectedActor.bodyPreset || "standard_male"} onChange={(e) => updateSelectedActor({ bodyPreset: e.target.value })} className="h-7 rounded border bg-transparent px-1.5" style={{ borderColor: theme.node.stroke }}>
                                {BODY_PRESETS.map((b) => (
                                    <option key={b.id} value={b.id}>{b.label}</option>
                                ))}
                            </select>
                            <button
                                type="button"
                                aria-label="移除选中角色"
                                disabled={readOnly}
                                onClick={() => onChangeSpec({ ...spec, cast: spec.cast.filter((c) => c.id !== selectedActor.id) })}
                                className="grid size-7 place-items-center rounded border text-red-500 hover:bg-red-500/10 disabled:opacity-40"
                                style={{ borderColor: theme.node.stroke }}
                            >
                                <Trash2 className="size-3.5" />
                            </button>
                        </div>
                    ) : null}
                </div>

                <div className="truncate text-[11px] opacity-65" title={prompts.heroFramePrompt}>
                    首帧提示词预览：{prompts.heroFramePrompt}
                </div>
            </div>
        </div>
    );
}
