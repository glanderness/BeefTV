import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";

import { compileDirectorStage } from "@/lib/director-v2/compiler";
import { buildStageFromPrompt } from "@/lib/director-v2/prompt-stage";
import type { DirectorViewMode } from "@/lib/director-v2/depth-scene";
import { useInteractiveTourStore } from "@/components/canvas/interactive-tour/tour-store";
import { ACTOR_COLOR_ORDER, templateLabel } from "@/lib/director-v2/presets";
import { hasHigherOverlay } from "@/lib/canvas/canvas-keyboard-scope";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { resourceFileUrl } from "@/services/api/resources";
import type { CameraOverride, DirectorShot, DirectorStageSpec, ReconstructionMode, StageProp, Vec3 } from "@/lib/director-v2/types";
import type { CanvasTheme } from "@/lib/canvas-theme";
import {
    applyMultiCutPreset,
    type CloudPrevisModelId,
    type MultiCutPresetId,
} from "@/services/api/director-cloud";
import type { CameraViewMode, DirectorKeyframeThumbs } from "./director-v2-viewport";
import {
    DirectorV2CloudPopover,
    DirectorV2ScenePopover,
    useDirectorCloudProp,
} from "./director-v2-cloud-panels";
import { DirectorV2TopHud } from "./director-v2-top-hud";
import { DirectorV2ExportPopover } from "./director-v2-export-popover";
import { DirectorV2StatusChips, DirectorV2ViewfinderHud } from "./director-v2-viewfinder-hud";
import { DirectorV2ShotPreview } from "./director-v2-shot-preview";
import { DirectorV2PipViewfinder } from "./director-v2-pip-viewfinder";
import { DirectorV2QuickPromptBar } from "./director-v2-empty-guide";
import { DirectorV2BottomDock } from "./director-v2-bottom-dock";
import { DirectorV2ShotInspector } from "./director-v2-shot-inspector";
import { DirectorV2ActorBar } from "./director-v2-actor-bar";
import {
    computeShotStartSec,
    resolveDirectorEscapeAction,
    resolveSequenceShotAtTime,
    specSyncSignature,
    syncExportSequenceForShotCount,
    type DirectorWorkbenchPopover,
} from "./director-v2-workbench-helpers";
import "./director-v2-workbench.css";

export {
    resolveDirectorEscapeAction,
    resolveSequenceShotAtTime,
    syncExportSequenceForShotCount,
    type DirectorWorkbenchPopover,
};

const LazyViewport = lazy(() => import("./director-v2-viewport").then((m) => ({ default: m.DirectorV2Viewport })));

export type DirectorImageOption = {
    nodeId: string;
    title: string;
    resourceId?: string;
    url?: string;
};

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
    onClose: () => void;
    onChangeSpec: (next: DirectorStageSpec) => void;
    onAppendProp?: (prop: StageProp) => void;
    onUploadReferenceImage?: (file: File) => Promise<DirectorImageOption | null>;
    onReconstruct: (mode: ReconstructionMode, sourceNodeId?: string) => void;
    onExportDrafts: (sequence?: boolean) => void;
    onAskAssistant?: (prompt: string) => void;
    onCreateCloudPrevisDraft?: (model: CloudPrevisModelId) => void;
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
    onClose,
    onChangeSpec,
    onAppendProp,
    onUploadReferenceImage,
    onReconstruct,
    onExportDrafts,
    onAskAssistant,
    onCreateCloudPrevisDraft,
}: DirectorV2WorkbenchProps) {
    const [cameraView, setCameraView] = useState<CameraViewMode>("camera");
    const [viewMode, setViewMode] = useState<DirectorViewMode>("scene_plus_clay");
    const [selectedActorId, setSelectedActorId] = useState<string | null>(null);
    const [selectedPropId, setSelectedPropId] = useState<string | null>(null);
    const [readOnlyShotId, setReadOnlyShotId] = useState<string | null>(null);
    const [playbackShotId, setPlaybackShotId] = useState<string | null>(null);
    const [playing, setPlaying] = useState(false);
    const [playAllShots, setPlayAllShots] = useState(spec.shots.length > 1);
    const [playheadSec, setPlayheadSec] = useState(0);
    const [sequenceTimeSec, setSequenceTimeSec] = useState(0);
    const [keyframeThumbs, setKeyframeThumbs] = useState<DirectorKeyframeThumbs>({});
    const [exportSequence, setExportSequence] = useState(spec.shots.length > 1);
    const [openPopover, setOpenPopover] = useState<DirectorWorkbenchPopover>(null);
    const [promptBarDismissed, setPromptBarDismissed] = useState(false);
    const [promptStageSummary, setPromptStageSummary] = useState<string | null>(null);
    const [previsModel, setPrevisModel] = useState<CloudPrevisModelId>("wand-vega-previs-1.0-flash");
    const activeTourId = useInteractiveTourStore((s) => s.activeTour?.id ?? null);
    const activeTourStepIndex = useInteractiveTourStore((s) => s.stepIndex);
    const [syncPulseNonce, setSyncPulseNonce] = useState(0);
    const [agentSyncedNotice, setAgentSyncedNotice] = useState(false);

    const rootRef = useRef<HTMLDivElement | null>(null);
    const topHudHostRef = useRef<HTMLDivElement | null>(null);
    const bottomDockHostRef = useRef<HTMLDivElement | null>(null);
    const sceneTriggerRef = useRef<HTMLButtonElement | null>(null);
    const cloudTriggerRef = useRef<HTMLButtonElement | null>(null);
    const exportTriggerRef = useRef<HTMLButtonElement | null>(null);
    const pipCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const prevShotCountRef = useRef(spec.shots.length);
    const recentLocalSigsRef = useRef<Set<string>>(new Set([specSyncSignature(spec)]));
    const wasPipelineBusyRef = useRef<boolean>(reconstructing || exporting);
    const sequenceTimeRef = useRef(sequenceTimeSec);
    sequenceTimeRef.current = sequenceTimeSec;
    const shotsRef = useRef(spec.shots);
    shotsRef.current = spec.shots;
    const specRef = useRef(spec);
    specRef.current = spec;
    const totalDurationRef = useRef(0);

    const recordLocalSig = (sig: string) => {
        const set = recentLocalSigsRef.current;
        if (set.has(sig)) return;
        set.add(sig);
        if (set.size > 32) {
            const oldest = set.values().next().value;
            if (oldest !== undefined) set.delete(oldest);
        }
    };

    const emitLocalChange = (next: DirectorStageSpec) => {
        recordLocalSig(specSyncSignature(next));
        onChangeSpec(next);
    };

    const handleAppendProp = onAppendProp
        ? (prop: StageProp) => {
              recordLocalSig(specSyncSignature({ ...spec, props: [...spec.props, prop] }));
              onAppendProp(prop);
          }
        : undefined;

    const cloudProp = useDirectorCloudProp({
        projectId,
        spec,
        imageOptions,
        readOnly,
        onChangeSpec: emitLocalChange,
        onAppendProp: handleAppendProp,
        onSelectProp: setSelectedPropId,
    });

    const isSequencePlayback = playAllShots && spec.shots.length > 1;
    const baseShotId = readOnly && readOnlyShotId && spec.shots.some((s) => s.id === readOnlyShotId)
        ? readOnlyShotId
        : spec.activeShotId;
    const effectiveActiveShotId =
        isSequencePlayback && playbackShotId && spec.shots.some((s) => s.id === playbackShotId)
            ? playbackShotId
            : baseShotId;

    const compiled = useMemo(() => compileDirectorStage(spec, effectiveActiveShotId), [spec, effectiveActiveShotId]);
    const activeShot = spec.shots.find((s) => s.id === effectiveActiveShotId) || spec.shots[0];
    const engineMode: ReconstructionMode = allowLocalEngine && spec.stage.reconstructionMode === "local" ? "local" : "cloud";
    const totalDurationSec = useMemo(
        () => spec.shots.reduce((acc, s) => acc + Math.max(1, s.durationSec || 5), 0),
        [spec.shots],
    );
    totalDurationRef.current = totalDurationSec;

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
    const selectedActor =
        compiled.cast.find((c) => c.id === selectedActorId) ||
        compiled.cast.find((c) => c.id === activeShot?.subjectId) ||
        compiled.cast[0] ||
        null;
    const customProps = useMemo(() => spec.props.filter((p) => Boolean(p.glbResourceId)), [spec.props]);

    // When the 3D interactive tour reaches Step 3 (camera view & dragging), switch to "free" so the blue camera rig & PiP are visible immediately.
    useEffect(() => {
        if (activeTourId === "director_3d" && activeTourStepIndex === 2 && cameraView === "camera") {
            setCameraView("free");
        }
    }, [activeTourId, activeTourStepIndex, cameraView]);

    // Detect external spec edits (e.g. side-by-side Agent updates) and animate camera + show subtle sync chip.
    useEffect(() => {
        const serialized = specSyncSignature(spec);
        const busyNow = reconstructing || exporting;
        if (busyNow || wasPipelineBusyRef.current) {
            recordLocalSig(serialized);
            wasPipelineBusyRef.current = busyNow;
            return;
        }
        if (recentLocalSigsRef.current.has(serialized)) return;
        recordLocalSig(serialized);
        setSyncPulseNonce((n) => n + 1);
        setAgentSyncedNotice(true);
        const timer = window.setTimeout(() => setAgentSyncedNotice(false), 2400);
        return () => window.clearTimeout(timer);
    }, [spec, reconstructing, exporting]);

    useEffect(() => {
        if (selectedActorId && !spec.cast.some((c) => c.id === selectedActorId)) {
            setSelectedActorId(null);
        }
    }, [spec.cast, selectedActorId]);

    useEffect(() => {
        if (selectedPropId && !spec.props.some((p) => p.id === selectedPropId)) {
            setSelectedPropId(null);
        }
    }, [spec.props, selectedPropId]);

    useEffect(() => {
        const prevCount = prevShotCountRef.current;
        const nextCount = spec.shots.length;
        if (prevCount !== nextCount) {
            prevShotCountRef.current = nextCount;
            setExportSequence((current) => syncExportSequenceForShotCount(current, prevCount, nextCount));
            setPlayAllShots((current) => syncExportSequenceForShotCount(current, prevCount, nextCount));
        }
    }, [spec.shots.length]);

    useEffect(() => {
        if (!activeShot) return;
        if (isSequencePlayback) {
            if (sequenceTimeRef.current > totalDurationSec) {
                const clamped = Math.max(0, totalDurationSec);
                const resolved = resolveSequenceShotAtTime(spec.shots, clamped);
                sequenceTimeRef.current = clamped;
                setSequenceTimeSec(clamped);
                setPlaybackShotId(resolved.shotId);
                setPlayheadSec(resolved.localTimeSec);
            }
            return;
        }
        setPlayheadSec((prev) => (prev > activeShot.durationSec ? 0 : prev));
    }, [activeShot?.id, activeShot?.durationSec, isSequencePlayback, totalDurationSec, spec.shots]);

    useEffect(() => {
        if (!playing) return;
        let raf = 0;
        let last = performance.now();
        if (isSequencePlayback) {
            const step = (now: number) => {
                const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
                last = now;
                const total = Math.max(1, totalDurationRef.current);
                let seqCursor = sequenceTimeRef.current + dt;
                if (seqCursor >= total) seqCursor = 0;
                sequenceTimeRef.current = seqCursor;
                const resolved = resolveSequenceShotAtTime(shotsRef.current, seqCursor);
                setSequenceTimeSec(seqCursor);
                setPlaybackShotId((prev) => (prev === resolved.shotId ? prev : resolved.shotId));
                setPlayheadSec(resolved.localTimeSec);
                raf = requestAnimationFrame(step);
            };
            raf = requestAnimationFrame(step);
            return () => cancelAnimationFrame(raf);
        }
        const singleDur = Math.max(1, activeShot?.durationSec || 5);
        const step = (now: number) => {
            const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
            last = now;
            setPlayheadSec((prev) => {
                const next = prev + dt;
                return next >= singleDur ? 0 : next;
            });
            raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
        return () => cancelAnimationFrame(raf);
    }, [playing, isSequencePlayback, isSequencePlayback ? "" : activeShot?.id, isSequencePlayback ? 0 : activeShot?.durationSec]);

    useEffect(() => {
        if (!openPopover) return;
        const onPointerDown = (e: PointerEvent) => {
            const target = e.target as Node | null;
            if (!target) return;
            if (topHudHostRef.current?.contains(target) || bottomDockHostRef.current?.contains(target)) {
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
            const activeEl = document.activeElement as HTMLElement | null;
            const focusOutsideWorkbench = Boolean(activeEl && activeEl !== document.body && !rootRef.current?.contains(activeEl));
            if (e.key === " " && !focusOutsideWorkbench && !openPopover && !e.isComposing) {
                const tag = activeEl?.tagName?.toLowerCase();
                if (tag !== "input" && tag !== "textarea" && tag !== "button" && activeEl?.getAttribute("role") !== "slider") {
                    e.preventDefault();
                    e.stopPropagation();
                    setPlaying((p) => !p);
                    return;
                }
            }
            if (e.key !== "Escape") return;
            const action = resolveDirectorEscapeAction({
                defaultPrevented: e.defaultPrevented,
                isComposing: e.isComposing || e.keyCode === 229,
                hasHigherOverlay:
                    hasHigherOverlay() ||
                    Boolean(document.querySelector('[data-testid="interactive-tour-overlay"]')),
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
        emitLocalChange({
            ...spec,
            shots: spec.shots.map((s) => (s.id === activeShot.id ? { ...s, ...patch } : s)),
        });
    };

    const handleOverrideCamera = (override: CameraOverride) => {
        if (readOnly || !activeShot) return;
        updateShot({ cameraOverride: override });
    };

    const handleApplyPreset = (presetId: MultiCutPresetId) => {
        if (readOnly) return;
        setPlaying(false);
        setPlaybackShotId(null);
        setPlayheadSec(0);
        setSequenceTimeSec(0);
        emitLocalChange(applyMultiCutPreset(spec, presetId));
        if (!exportSequence) setExportSequence(true);
        setPlayAllShots(true);
    };

    const handleAddShot = () => {
        if (readOnly) return;
        const idx = spec.shots.length + 1;
        const newId = `shot-${Date.now().toString(36).slice(-4)}`;
        const nextShot: DirectorShot = {
            ...(activeShot || {
                durationSec: 4,
                fps: 24,
                shotSize: "medium",
                angle: "eye_level",
                focalLengthMm: 35,
                cameraMove: "dolly_in",
            }),
            id: newId,
            name: `镜 ${idx}`,
            exported: undefined,
            cameraOverride: undefined,
        };
        setPlaying(false);
        setPlaybackShotId(newId);
        setPlayheadSec(0);
        setSequenceTimeSec(totalDurationSec);
        emitLocalChange({
            ...spec,
            activeShotId: newId,
            shots: [...spec.shots, nextShot],
        });
        setOpenPopover("shot");
    };

    const handleRemoveActiveShot = () => {
        if (readOnly || spec.shots.length <= 1 || !activeShot) return;
        const nextShots = spec.shots.filter((s) => s.id !== activeShot.id);
        setPlaying(false);
        setPlaybackShotId(null);
        setPlayheadSec(0);
        setSequenceTimeSec(0);
        emitLocalChange({
            ...spec,
            activeShotId: nextShots[0]?.id || "shot-1",
            shots: nextShots,
        });
    };

    const addActor = () => {
        if (readOnly) return;
        setPromptBarDismissed(true);
        const idx = spec.cast.length;
        const id = `actor-${Date.now().toString(36).slice(-4)}`;
        const offsetX = idx === 0 ? -0.45 : idx === 1 ? 0.65 : idx % 2 === 0 ? -1.2 : 1.2;
        const offsetZ = idx < 2 ? -0.6 : -1.1;
        const shouldAutoFull =
            idx === 0 &&
            spec.shots.length === 1 &&
            activeShot?.shotSize === "medium" &&
            activeShot?.cameraMove === "static";
        const nextSpec: DirectorStageSpec = {
            ...spec,
            shots: shouldAutoFull
                ? spec.shots.map((s) => (s.id === activeShot.id ? { ...s, shotSize: "full" } : s))
                : spec.shots,
            cast: [
                ...spec.cast,
                {
                    id,
                    name: `角色 ${idx + 1}`,
                    colorTag: ACTOR_COLOR_ORDER[idx % ACTOR_COLOR_ORDER.length],
                    bodyPreset: "standard_male",
                    position: [offsetX, 0, offsetZ],
                    facing: "camera",
                    pose: "stand",
                },
            ],
        };
        setSelectedActorId(id);
        setOpenPopover("actor");
        emitLocalChange(nextSpec);
    };

    const updateActorById = (actorId: string, patch: Partial<DirectorStageSpec["cast"][number]>) => {
        if (readOnly) return;
        const latest = specRef.current;
        if (!latest.cast.some((c) => c.id === actorId)) return;
        const needsMannequin =
            Boolean(patch.pose && patch.pose !== "stand") && (latest.stage.actorStyle || "capsule") !== "mannequin";
        emitLocalChange({
            ...latest,
            stage: needsMannequin ? { ...latest.stage, actorStyle: "mannequin" } : latest.stage,
            cast: latest.cast.map((c) => (c.id === actorId ? { ...c, ...patch } : c)),
        });
    };

    const updateSelectedActor = (patch: Partial<DirectorStageSpec["cast"][number]>) => {
        if (readOnly || !selectedActor) return;
        updateActorById(selectedActor.id, patch);
    };

    const moveActor = (actorId: string, pos: Vec3) => {
        if (readOnly) return;
        emitLocalChange({
            ...spec,
            cast: spec.cast.map((c) => (c.id === actorId ? { ...c, position: [pos[0], 0, pos[2]] } : c)),
        });
    };

    const updateProp = (propId: string, patch: Partial<StageProp>) => {
        if (readOnly) return;
        emitLocalChange({
            ...spec,
            props: spec.props.map((p) => (p.id === propId ? { ...p, ...patch } : p)),
        });
    };

    const moveProp = (propId: string, pos: Vec3) => {
        if (readOnly) return;
        emitLocalChange({
            ...spec,
            props: spec.props.map((p) => (p.id === propId ? { ...p, position: [pos[0], pos[1], pos[2]] } : p)),
        });
    };

    const handleScrub = (timeSec: number) => {
        setPlaying(false);
        if (isSequencePlayback) {
            const resolved = resolveSequenceShotAtTime(spec.shots, timeSec);
            sequenceTimeRef.current = timeSec;
            setSequenceTimeSec(timeSec);
            setPlaybackShotId(resolved.shotId);
            setPlayheadSec(resolved.localTimeSec);
            if (!readOnly && resolved.shotId && resolved.shotId !== spec.activeShotId) {
                emitLocalChange({ ...spec, activeShotId: resolved.shotId });
            }
            return;
        }
        setPlayheadSec(timeSec);
        if (activeShot) {
            const nextSeq = computeShotStartSec(spec.shots, activeShot.id) + timeSec;
            sequenceTimeRef.current = nextSeq;
            setSequenceTimeSec(nextSeq);
        }
    };

    const handleSelectShot = (shotId: string) => {
        setPlaying(false);
        const startSec = computeShotStartSec(spec.shots, shotId);
        sequenceTimeRef.current = startSec;
        setPlaybackShotId(shotId);
        setPlayheadSec(0);
        setSequenceTimeSec(startSec);
        if (readOnly) {
            setReadOnlyShotId(shotId);
            return;
        }
        emitLocalChange({ ...spec, activeShotId: shotId });
    };

    const sceneTriggerLabel =
        spec.stage.kind === "metric_3d"
            ? engineMode === "local"
                ? "本地 3D 空间"
                : "单图 3D 空间"
            : templateLabel(spec.stage.templateId);
    const sourceImgOption = spec.stage.sourceImageNodeId
        ? imageOptions.find((i) => i.nodeId === spec.stage.sourceImageNodeId)
        : undefined;
    const resolvedSourceImageUrl = sourceImgOption?.resourceId
        ? resourceFileUrl(sourceImgOption.resourceId)
        : sourceImgOption?.url;

    const isEmptyStage =
        spec.cast.length === 0 &&
        customProps.length === 0 &&
        spec.stage.kind === "template" &&
        (spec.stage.templateId || "empty_studio") === "empty_studio";

    const showQuickPromptBar =
        !readOnly &&
        (!promptBarDismissed || activeTourId === "director_3d") &&
        openPopover !== "shot" &&
        openPopover !== "actor";

    const handleApplyPromptStage = (promptText: string) => {
        if (readOnly) return;
        const built = buildStageFromPrompt(promptText, spec);
        setPromptStageSummary(built.summary);
        setSelectedActorId(built.spec.cast[0]?.id || null);
        setPlayAllShots(built.spec.shots.length > 1);
        setPlayheadSec(0);
        sequenceTimeRef.current = 0;
        setSequenceTimeSec(0);
        setPlaybackShotId(built.spec.shots[0]?.id || null);
        setPlaying(true);
        emitLocalChange(built.spec);
    };

    const handleStartDirectorTour = () => {
        setPromptBarDismissed(false);
        setOpenPopover(null);
        useInteractiveTourStore.getState().startTour("director_3d", "user");
    };

    return (
        <div
            ref={rootRef}
            role="region"
            aria-label="3D 导演台工作台"
            data-director-workbench="true"
            data-director-theme={theme.mode}
            data-canvas-keyboard-scope="director-workbench"
            data-agent-quote-source={`3D 导演台「${spec.title || "3D 导演片场"}」`}
            data-agent-quote-kind="director"
            data-agent-quote-node-id={nodeId}
            onKeyDown={(e) => e.stopPropagation()}
            className="director-stage-shell absolute inset-0 z-[var(--z-popover)] overflow-hidden"
            style={{ background: theme.mode === "light" ? "#eaecef" : "#111113", color: "var(--director-hud-text)" }}
        >
            {/* Full-bleed Studio 3D Stage */}
            <div className="absolute inset-0">
                <Suspense
                    fallback={
                        <div className="grid h-full w-full place-items-center text-[12px]" style={{ color: "var(--director-hud-muted)" }}>
                            正在加载 3D 导演视口…
                        </div>
                    }
                >
                    <LazyViewport
                        compiled={compiled}
                        cameraView={cameraView}
                        viewMode={viewMode}
                        playheadSec={playheadSec}
                        playing={playing}
                        selectedActorId={selectedActorId}
                        readOnly={readOnly}
                        themeMode={theme.mode}
                        syncPulseNonce={syncPulseNonce}
                        sourceImageUrl={resolvedSourceImageUrl}
                        depthMapUrl={depthMapUrl}
                        characterImageUrls={characterImageUrls}
                        pipCanvasRef={pipCanvasRef}
                        onSelectActor={(id) => {
                            setSelectedActorId(id);
                            if (id) setOpenPopover("actor");
                            else if (openPopover === "actor") setOpenPopover(null);
                        }}
                        onMoveActor={moveActor}
                        onSelectProp={(id) => {
                            setSelectedPropId(id);
                            if (id) setOpenPopover("cloud");
                        }}
                        onMoveProp={moveProp}
                        onOverrideCamera={handleOverrideCamera}
                        onKeyframesCaptured={setKeyframeThumbs}
                    />
                </Suspense>
            </div>

            {/* Cinema Viewfinder Reticles & Minimal Telemetry */}
            <DirectorV2ViewfinderHud
                cameraView={cameraView}
                activeShot={activeShot}
                playheadSec={playheadSec}
                hideBottomTelemetry={openPopover === "shot" || openPopover === "actor" || showQuickPromptBar}
            />

            {/* Top Floating Glass Bar, Anchored Dropdown Popovers & Non-Overlapping Sub-Row */}
            <div
                ref={topHudHostRef}
                className="director-top-hud-host pointer-events-none absolute top-3 z-[var(--z-popover)] flex flex-col gap-2"
                style={{ right: "calc(12px + var(--workspace-right-toggle-reserve, 0px))" }}
            >
                <div className="pointer-events-auto relative">
                    <DirectorV2TopHud
                        title={spec.title}
                        sceneTriggerLabel={sceneTriggerLabel}
                        cameraView={cameraView}
                        viewMode={viewMode}
                        hasReconstructedScene={
                            spec.stage.kind === "metric_3d" || Boolean(resolvedSourceImageUrl || depthMapUrl)
                        }
                        openPopover={openPopover}
                        readOnly={readOnly}
                        exporting={exporting}
                        generatingProp={cloudProp.generatingProp || cloudProp.uploadingGlb}
                        customPropCount={customProps.length}
                        sceneTriggerRef={sceneTriggerRef}
                        cloudTriggerRef={cloudTriggerRef}
                        exportTriggerRef={exportTriggerRef}
                        onChangeTitle={(title) => {
                            if (!readOnly) emitLocalChange({ ...spec, title });
                        }}
                        onCameraViewChange={setCameraView}
                        onCycleViewMode={() =>
                            setViewMode(
                                viewMode === "scene_plus_clay" ? "clay_only" : viewMode === "clay_only" ? "depth_view" : "scene_plus_clay",
                            )
                        }
                        onTogglePopover={(name) => setOpenPopover(openPopover === name ? null : name)}
                        onStartTour={readOnly ? undefined : handleStartDirectorTour}
                        onClose={onClose}
                    />

                    {openPopover === "scene" ? (
                        <DirectorV2ScenePopover
                            spec={spec}
                            theme={theme}
                            imageOptions={imageOptions}
                            allowLocalEngine={allowLocalEngine}
                            engineMode={engineMode}
                            reconstructing={reconstructing}
                            readOnly={readOnly}
                            onChangeSpec={emitLocalChange}
                            onReconstruct={onReconstruct}
                            onUploadReferenceImage={onUploadReferenceImage}
                        />
                    ) : null}

                    {openPopover === "cloud" ? (
                        <DirectorV2CloudPopover
                            theme={theme}
                            imageOptions={imageOptions}
                            customProps={customProps}
                            selectedPropId={selectedPropId}
                            readOnly={readOnly}
                            propController={cloudProp}
                            onUploadReferenceImage={onUploadReferenceImage}
                            onSelectProp={setSelectedPropId}
                            onUpdateProp={updateProp}
                            onRemoveProp={(propId) => {
                                if (readOnly) return;
                                emitLocalChange({ ...spec, props: spec.props.filter((p) => p.id !== propId) });
                            }}
                        />
                    ) : null}

                    {openPopover === "export" ? (
                        <DirectorV2ExportPopover
                            shotCount={spec.shots.length}
                            totalDurationSec={totalDurationSec}
                            exportSequence={exportSequence}
                            exporting={exporting}
                            readOnly={readOnly}
                            previsModel={previsModel}
                            onChangePrevisModel={setPrevisModel}
                            onToggleExportSequence={setExportSequence}
                            onExportLocalDrafts={() => {
                                setOpenPopover(null);
                                onExportDrafts(exportSequence);
                            }}
                            onCreateCloudPrevisDraft={
                                onCreateCloudPrevisDraft
                                    ? (model) => {
                                          setOpenPopover(null);
                                          onCreateCloudPrevisDraft(model);
                                      }
                                    : undefined
                            }
                        />
                    ) : null}

                    {reconstructError ? (
                        <div className="director-glass-pill mt-2 flex items-center justify-between gap-2 rounded-xl border border-amber-500/40 px-3 py-1.5 text-[12px]">
                            <div className="flex items-center gap-2">
                                <AlertTriangle className="size-4 shrink-0 text-amber-500" />
                                <span>{reconstructError}</span>
                            </div>
                            {!readOnly && allowLocalEngine && engineMode === "cloud" && spec.stage.sourceImageNodeId ? (
                                <button
                                    type="button"
                                    onClick={() => {
                                        emitLocalChange({ ...spec, stage: { ...spec.stage, reconstructionMode: "local" } });
                                        onReconstruct("local", spec.stage.sourceImageNodeId);
                                    }}
                                    className="director-btn-spring shrink-0 rounded-full bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white"
                                >
                                    一键改用本地免费深度
                                </button>
                            ) : null}
                        </div>
                    ) : null}
                </div>

                {/* Sub-Row Below Top HUD: Warnings/Sync Chip (Left) + Live PiP / Start-Mid-End Filmstrip (Right) */}
                <div className="pointer-events-none flex items-start justify-between gap-2 px-1">
                    <div className="min-w-0 flex-1">
                        <DirectorV2StatusChips warnings={compiled.warnings} agentSyncedNotice={agentSyncedNotice} />
                    </div>
                    <div className="flex flex-col items-end gap-2">
                        {cameraView !== "camera" ? (
                            <DirectorV2PipViewfinder
                                canvasRef={pipCanvasRef}
                                hasCameraOverride={Boolean(activeShot?.cameraOverride)}
                                readOnly={readOnly}
                                onReturnToCamera={() => setCameraView("camera")}
                                onResetCameraOverride={() => updateShot({ cameraOverride: undefined })}
                            />
                        ) : null}
                        {activeShot ? (
                            <DirectorV2ShotPreview
                                thumbs={keyframeThumbs}
                                playheadSec={playheadSec}
                                durationSec={activeShot.durationSec}
                                onJumpToTime={(t) => {
                                    setPlaying(false);
                                    setPlayheadSec(t);
                                    setSequenceTimeSec(computeShotStartSec(spec.shots, activeShot.id) + t);
                                }}
                            />
                        ) : null}
                    </div>
                </div>
            </div>

            {/* Bottom Floating Glass Dock & Contextual Drawers */}
            <div
                ref={bottomDockHostRef}
                className="pointer-events-none absolute inset-x-3 bottom-3 z-[4] flex flex-col items-center"
            >
                <div className="pointer-events-auto flex w-full flex-col items-center">
                    {openPopover === "shot" && activeShot ? (
                        <DirectorV2ShotInspector
                            shot={activeShot}
                            shotCount={spec.shots.length}
                            readOnly={readOnly}
                            onUpdateShot={updateShot}
                            onApplyPreset={handleApplyPreset}
                            onRemoveShot={handleRemoveActiveShot}
                            onClose={() => setOpenPopover(null)}
                        />
                    ) : null}

                    {openPopover === "actor" ? (
                        <DirectorV2ActorBar
                            cast={compiled.cast}
                            selectedActor={selectedActor}
                            actorStyle={spec.stage.actorStyle || "capsule"}
                            imageOptions={imageOptions}
                            readOnly={readOnly}
                            onSelectActor={setSelectedActorId}
                            onAddActor={addActor}
                            onChangeActorStyle={(style) => {
                                if (!readOnly) emitLocalChange({ ...spec, stage: { ...spec.stage, actorStyle: style } });
                            }}
                            onUpdateSelectedActor={updateSelectedActor}
                            onUpdateActorById={updateActorById}
                            onRemoveSelectedActor={() => {
                                if (readOnly || !selectedActor) return;
                                emitLocalChange({ ...spec, cast: spec.cast.filter((c) => c.id !== selectedActor.id) });
                            }}
                            onUploadReferenceImage={onUploadReferenceImage}
                            onClose={() => setOpenPopover(null)}
                        />
                    ) : null}

                    {showQuickPromptBar ? (
                        <DirectorV2QuickPromptBar
                            isEmptyStage={isEmptyStage}
                            readOnly={readOnly}
                            lastSummary={promptStageSummary}
                            onApplyPrompt={handleApplyPromptStage}
                            onAskAssistant={onAskAssistant}
                            onStartInteractiveTour={handleStartDirectorTour}
                            onDismiss={() => setPromptBarDismissed(true)}
                        />
                    ) : null}

                    <DirectorV2BottomDock
                        shots={spec.shots}
                        activeShotId={effectiveActiveShotId || activeShot?.id || ""}
                        activeShot={activeShot}
                        cast={compiled.cast}
                        playheadSec={playheadSec}
                        sequenceTimeSec={sequenceTimeSec}
                        totalDurationSec={totalDurationSec}
                        playAllShots={playAllShots}
                        playing={playing}
                        readOnly={readOnly}
                        shotInspectorOpen={openPopover === "shot"}
                        actorBarOpen={openPopover === "actor"}
                        onTogglePlay={() => setPlaying((p) => !p)}
                        onTogglePlayAllShots={() => {
                            setPlaying(false);
                            const nextAll = !playAllShots;
                            setPlayAllShots(nextAll);
                            if (activeShot) {
                                const nextSeq = computeShotStartSec(spec.shots, activeShot.id) + playheadSec;
                                sequenceTimeRef.current = nextSeq;
                                setSequenceTimeSec(nextSeq);
                                if (!nextAll && !readOnly && activeShot.id !== spec.activeShotId) {
                                    emitLocalChange({ ...spec, activeShotId: activeShot.id });
                                } else if (!nextAll && readOnly) {
                                    setReadOnlyShotId(activeShot.id);
                                }
                            }
                        }}
                        onScrub={handleScrub}
                        onSelectShot={handleSelectShot}
                        onToggleShotInspector={() => setOpenPopover(openPopover === "shot" ? null : "shot")}
                        onAddShot={handleAddShot}
                        onToggleActorBar={() => setOpenPopover(openPopover === "actor" ? null : "actor")}
                    />
                </div>
            </div>
        </div>
    );
}
