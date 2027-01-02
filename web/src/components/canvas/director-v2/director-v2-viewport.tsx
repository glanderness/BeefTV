import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

import { sampleActorAtTime, sampleCameraAtTime } from "@/lib/director-v2/compiler";
import { buildStageGroup, type DirectorViewMode } from "@/lib/director-v2/depth-scene";
import { applyActorFramePose, buildActorMannequinAsync } from "@/lib/director-v2/mannequin";
import type { CameraOverride, CompiledStage, StageProp, Vec3 } from "@/lib/director-v2/types";
import {
    createCameraMotionPath,
    createCameraRigGizmo,
    disposeObjectSubtree,
    updateCameraRigGizmo,
    type CameraRigGizmo,
} from "./director-v2-viewport-gizmo";
import {
    bindDirectorViewportInteraction,
    createInitialDragState,
    type CameraPose,
} from "./director-v2-viewport-interaction";

export type CameraViewMode = "camera" | "free" | "topdown";

export type DirectorKeyframeThumbs = {
    start?: string;
    mid?: string;
    end?: string;
};

type DirectorV2ViewportProps = {
    compiled: CompiledStage;
    cameraView: CameraViewMode;
    viewMode: DirectorViewMode;
    playheadSec: number;
    playing?: boolean;
    selectedActorId: string | null;
    readOnly?: boolean;
    themeMode?: "dark" | "light";
    syncPulseNonce?: number;
    sourceImageUrl?: string;
    depthMapUrl?: string;
    characterImageUrls?: Record<string, string>;
    pipCanvasRef?: RefObject<HTMLCanvasElement | null>;
    onSelectActor: (actorId: string | null) => void;
    onMoveActor: (actorId: string, pos: Vec3) => void;
    onSelectProp?: (propId: string | null) => void;
    onMoveProp?: (propId: string, pos: Vec3) => void;
    onOverrideCamera?: (override: CameraOverride) => void;
    onKeyframesCaptured?: (frames: DirectorKeyframeThumbs) => void;
};

function shouldReduceMotion(): boolean {
    if (typeof window === "undefined") return true;
    if (document.documentElement.classList.contains("no-motion")) return true;
    return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

/**
 * Syncs custom GLB prop position/scale/rotation (degrees -> radians) in place without reloading the GLB.
 * Skips fallback primitive boxes (which lack userData.isGlbPropHolder) to prevent double-scaling or ground clipping.
 */
export function syncCustomPropTransforms(
    stageGroup: import("three").Object3D | undefined,
    props: readonly StageProp[],
): boolean {
    if (!stageGroup) return false;
    let changed = false;
    for (const prop of props) {
        if (!prop.glbResourceId) continue;
        const holder = stageGroup.getObjectByName(`prop:${prop.id}`);
        if (!holder || !holder.userData?.isGlbPropHolder) continue;
        const sx = prop.scale?.[0] ?? 1;
        const sy = prop.scale?.[1] ?? 1;
        const sz = prop.scale?.[2] ?? 1;
        holder.position.set(prop.position[0], Math.max(0, prop.position[1]), prop.position[2]);
        holder.scale.set(Math.max(0.1, sx), Math.max(0.1, sy), Math.max(0.1, sz));
        holder.rotation.y = ((prop.rotationY || 0) * Math.PI) / 180;
        changed = true;
    }
    return changed;
}

export function DirectorV2Viewport({
    compiled,
    cameraView,
    viewMode,
    playheadSec,
    playing = false,
    selectedActorId,
    readOnly = false,
    themeMode = "dark",
    syncPulseNonce = 0,
    sourceImageUrl,
    depthMapUrl,
    characterImageUrls,
    pipCanvasRef,
    onSelectActor,
    onMoveActor,
    onSelectProp,
    onMoveProp,
    onOverrideCamera,
    onKeyframesCaptured,
}: DirectorV2ViewportProps) {
    const hostRef = useRef<HTMLDivElement>(null);
    const [hoveringActor, setHoveringActor] = useState(false);
    const [draggingActor, setDraggingActor] = useState(false);
    const hoveredActorIdRef = useRef<string | null>(null);
    const hoveredGizmoRef = useRef<"camera_body" | "camera_target" | null>(null);
    // Elevated 3/4 director overview clears studio/alley/room walls (3.0–4.2m) and frames camera rig + motion path.
    const orbitRef = useRef({ theta: 0.56, phi: 0.86, radius: 9.4, target: [0, 0.8, 1.4] as Vec3 });
    const topZoomRef = useRef(15.0);
    const transitionRef = useRef<{
        raf: number;
        current: CameraPose | null;
        prevCameraView: CameraViewMode;
        prevShotId: string;
        prevSyncNonce: number;
        prevPlayhead: number;
    }>({
        raf: 0,
        current: null,
        prevCameraView: cameraView,
        prevShotId: compiled.activeShot.shotId,
        prevSyncNonce: syncPulseNonce,
        prevPlayhead: playheadSec,
    });

    const runtimeRef = useRef<{
        THREE?: typeof import("three");
        camera?: import("three").PerspectiveCamera;
        renderCam?: import("three").PerspectiveCamera;
        camGizmo?: CameraRigGizmo;
        motionPath?: { group: import("three").Group; dispose: () => void };
        renderer?: import("three").WebGLRenderer;
        scene?: import("three").Scene;
        stageGroup?: import("three").Object3D;
        actorMeshes: Map<string, import("three").Object3D>;
        ready: boolean;
        applyAndRender?: (options?: { animate?: boolean }) => void;
        captureKeyframes?: () => void;
    }>({ actorMeshes: new Map(), ready: false });

    const dragRef = useRef(createInitialDragState());

    const latestRef = useRef({
        compiled,
        cameraView,
        viewMode,
        playheadSec,
        selectedActorId,
        readOnly,
        themeMode,
        syncPulseNonce,
        sourceImageUrl,
        depthMapUrl,
        characterImageUrls,
        pipCanvasRef,
        onSelectActor,
        onMoveActor,
        onSelectProp,
        onMoveProp,
        onOverrideCamera,
        onKeyframesCaptured,
    });
    latestRef.current = {
        compiled,
        cameraView,
        viewMode,
        playheadSec,
        selectedActorId,
        readOnly,
        themeMode,
        syncPulseNonce,
        sourceImageUrl,
        depthMapUrl,
        characterImageUrls,
        pipCanvasRef,
        onSelectActor,
        onMoveActor,
        onSelectProp,
        onMoveProp,
        onOverrideCamera,
        onKeyframesCaptured,
    };

    const stageTopologyKey = useMemo(
        () =>
            JSON.stringify({
                stage: compiled.spec.stage,
                props: compiled.spec.props.map((p) =>
                    p.glbResourceId ? { id: p.id, preset: p.preset, glbResourceId: p.glbResourceId, shape: p.shape } : p,
                ),
                viewMode,
                themeMode,
                sourceImageUrl: sourceImageUrl || "",
                depthMapUrl: depthMapUrl || "",
            }),
        [compiled.spec.stage, compiled.spec.props, viewMode, themeMode, sourceImageUrl, depthMapUrl],
    );

    const castTopologyKey = useMemo(
        () =>
            JSON.stringify({
                actorStyle: compiled.spec.stage.actorStyle || "capsule",
                cast: compiled.cast.map((c) => ({
                    id: c.id,
                    name: c.name,
                    colorTag: c.colorTag,
                    bodyPreset: c.bodyPreset,
                    heightM: c.heightM,
                    pose: c.pose,
                    img: characterImageUrls?.[c.id] || "",
                })),
            }),
        [compiled.spec.stage.actorStyle, compiled.cast, characterImageUrls],
    );

    const shotPathKey = useMemo(
        () =>
            JSON.stringify({
                shotId: compiled.activeShot.shotId,
                durationSec: compiled.activeShot.durationSec,
                start: compiled.activeShot.samples[0]?.position,
                mid: compiled.activeShot.midCam?.position,
                end: compiled.activeShot.samples[compiled.activeShot.samples.length - 1]?.position,
                keyframes: compiled.spec.shots.find((s) => s.id === compiled.activeShot.shotId)?.cameraKeyframes || null,
                castMoves: compiled.cast.map((c) => ({ m: c.moveTo || null, w: c.waypoints || null })),
                themeMode,
            }),
        [compiled.activeShot, compiled.spec.shots, compiled.cast, themeMode],
    );

    // 1. Mount WebGLRenderer, studio lighting, shadows, cameras, ResizeObserver, and pointer handlers ONCE.
    useEffect(() => {
        const container = hostRef.current;
        if (!container) return;
        let disposed = false;
        let resizeObserver: ResizeObserver | null = null;
        let renderer: import("three").WebGLRenderer | undefined;
        let cleanupListeners: (() => void) | undefined;

        void import("three").then((THREE) => {
            if (disposed || !hostRef.current) return;
            const width = Math.max(320, hostRef.current.clientWidth || 800);
            const height = Math.max(220, hostRef.current.clientHeight || 450);

            renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            renderer.setSize(width, height);
            renderer.shadowMap.enabled = true;
            renderer.shadowMap.type = THREE.PCFSoftShadowMap;
            renderer.toneMapping = THREE.ACESFilmicToneMapping;
            renderer.toneMappingExposure = 1.04;
            hostRef.current.innerHTML = "";
            hostRef.current.appendChild(renderer.domElement);

            const scene = new THREE.Scene();
            const isLight = latestRef.current.themeMode === "light";
            const bgHex = isLight ? 0xeaecef : 0x111113;
            scene.background = new THREE.Color(bgHex);
            scene.fog = new THREE.FogExp2(bgHex, isLight ? 0.024 : 0.022);

            const hemi = new THREE.HemisphereLight(isLight ? 0xffffff : 0xf4f4f5, isLight ? 0xcfd4dc : 0x27272d, isLight ? 1.15 : 1.12);
            scene.add(hemi);

            const key = new THREE.DirectionalLight(0xfffaf2, 1.38);
            key.position.set(5, 9, 6);
            key.castShadow = true;
            key.shadow.mapSize.set(1024, 1024);
            key.shadow.bias = -0.0005;
            key.shadow.normalBias = 0.02;
            key.shadow.radius = 3;
            key.shadow.camera.near = 0.5;
            key.shadow.camera.far = 36;
            key.shadow.camera.left = -11;
            key.shadow.camera.right = 11;
            key.shadow.camera.top = 11;
            key.shadow.camera.bottom = -11;
            scene.add(key);

            const rim = new THREE.DirectionalLight(0xe4e4e7, 0.72);
            rim.position.set(-5, 5, -6);
            scene.add(rim);

            const camera = new THREE.PerspectiveCamera(latestRef.current.compiled.activeShot.fovDeg, width / height, 0.1, 150);
            const renderCam = new THREE.PerspectiveCamera(latestRef.current.compiled.activeShot.fovDeg, width / height, 0.1, 150);
            const camGizmo = createCameraRigGizmo(THREE, isLight);
            scene.add(camGizmo.group);

            const computeTargetPose = (): CameraPose => {
                const { compiled: cur, cameraView: mode, playheadSec: tSec } = latestRef.current;
                if ((dragRef.current.actorId || dragRef.current.propId) && dragRef.current.frozenPose && mode === "camera") {
                    return dragRef.current.frozenPose;
                }
                if (dragRef.current.cameraDrag && dragRef.current.frozenPose && mode === "topdown") {
                    return dragRef.current.frozenPose;
                }
                if (mode === "free") {
                    const { theta, phi, radius, target } = orbitRef.current;
                    const sinPhi = Math.sin(phi);
                    return {
                        pos: [
                            target[0] + radius * sinPhi * Math.sin(theta),
                            Math.max(0.25, target[1] + radius * Math.cos(phi)),
                            target[2] + radius * sinPhi * Math.cos(theta),
                        ],
                        target: [...target] as Vec3,
                        fov: 46,
                        rollDeg: 0,
                    };
                }
                if (mode === "topdown") {
                    const sample = sampleCameraAtTime(cur.activeShot, tSec);
                    const midX = (sample.position[0] + sample.target[0]) * 0.5;
                    const midZ = (sample.position[2] + sample.target[2]) * 0.5 + 0.9;
                    return {
                        pos: [midX, topZoomRef.current, midZ + 0.01],
                        target: [midX, 0, midZ],
                        fov: 42,
                        rollDeg: 0,
                    };
                }
                const sample = sampleCameraAtTime(cur.activeShot, tSec);
                return {
                    pos: [...sample.position] as Vec3,
                    target: [...sample.target] as Vec3,
                    fov: sample.fovDeg,
                    rollDeg: sample.rollDeg,
                };
            };

            const applyActorsAtTime = (tSec: number, badgeLookPos: [number, number, number]) => {
                const cur = latestRef.current;
                for (const actor of cur.compiled.cast) {
                    const mesh = runtimeRef.current.actorMeshes.get(actor.id);
                    if (!mesh) continue;
                    applyActorFramePose(mesh, sampleActorAtTime(actor, tSec, cur.compiled.cast), badgeLookPos);
                    const isSel = actor.id === cur.selectedActorId;
                    const isDragged = actor.id === dragRef.current.actorId;
                    const isHovered = actor.id === hoveredActorIdRef.current;
                    mesh.scale.setScalar(isDragged ? 1.05 : isSel ? 1.03 : 1.0);
                    if (isDragged) mesh.position.y = Math.max(0.03, mesh.position.y + 0.03);
                    const ring = mesh.getObjectByName("actor_floor_ring") as import("three").Mesh | undefined;
                    const halo = mesh.getObjectByName("actor_floor_halo") as import("three").Mesh | undefined;
                    if (ring && ring.material && "opacity" in ring.material) {
                        (ring.material as import("three").MeshBasicMaterial).opacity = isSel || isDragged ? 0.95 : isHovered ? 0.78 : 0.42;
                    }
                    if (halo && halo.material && "opacity" in halo.material) {
                        (halo.material as import("three").MeshBasicMaterial).opacity = isSel || isDragged ? 0.24 : isHovered ? 0.14 : 0;
                    }
                }
            };

            const renderFrame = (pose: CameraPose) => {
                if (!renderer) return;
                const cur = latestRef.current;
                const shotSample = sampleCameraAtTime(cur.compiled.activeShot, cur.playheadSec);
                camera.fov = shotSample.fovDeg;
                camera.updateProjectionMatrix();
                camera.position.set(...shotSample.position);
                camera.lookAt(...shotSample.target);
                camera.rotation.z += (shotSample.rollDeg * Math.PI) / 180;
                camera.updateMatrixWorld(true);

                if (Math.abs(renderCam.fov - pose.fov) > 0.01) {
                    renderCam.fov = pose.fov;
                    renderCam.updateProjectionMatrix();
                }
                renderCam.position.set(...pose.pos);
                renderCam.lookAt(...pose.target);
                renderCam.rotation.z += (pose.rollDeg * Math.PI) / 180;

                const showGizmo = cur.cameraView !== "camera";
                const pipCanvas = showGizmo ? cur.pipCanvasRef?.current : null;
                if (pipCanvas) {
                    const pctx = pipCanvas.getContext("2d");
                    if (pctx) {
                        camGizmo.group.visible = false;
                        if (runtimeRef.current.motionPath) runtimeRef.current.motionPath.group.visible = false;
                        applyActorsAtTime(cur.playheadSec, shotSample.position);
                        renderer.render(scene, camera);
                        pctx.drawImage(renderer.domElement, 0, 0, pipCanvas.width, pipCanvas.height);
                    }
                }

                camGizmo.group.visible = showGizmo;
                if (showGizmo) {
                    const activeGizmo = dragRef.current.cameraDrag || hoveredGizmoRef.current;
                    updateCameraRigGizmo(camGizmo, camera, shotSample.target, cur.themeMode === "light", {
                        body: activeGizmo === "camera_body",
                        target: activeGizmo === "camera_target",
                    });
                }
                if (runtimeRef.current.motionPath) {
                    runtimeRef.current.motionPath.group.visible = showGizmo;
                }

                applyActorsAtTime(cur.playheadSec, pose.pos);
                renderer.render(scene, renderCam);
            };

            const applyAndRender = (options?: { animate?: boolean }) => {
                if (!renderer) return;
                const target = computeTargetPose();
                const tr = transitionRef.current;
                if (tr.raf) {
                    cancelAnimationFrame(tr.raf);
                    tr.raf = 0;
                }

                if (!options?.animate || !tr.current || shouldReduceMotion()) {
                    tr.current = target;
                    renderFrame(target);
                    return;
                }

                let lastTs = performance.now();
                const step = (now: number) => {
                    if (disposed) return;
                    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
                    lastTs = now;
                    const alpha = 1 - Math.exp(-dt * 14);
                    const goal = computeTargetPose();
                    const prev = tr.current || goal;

                    const next: CameraPose = {
                        pos: [
                            prev.pos[0] + (goal.pos[0] - prev.pos[0]) * alpha,
                            prev.pos[1] + (goal.pos[1] - prev.pos[1]) * alpha,
                            prev.pos[2] + (goal.pos[2] - prev.pos[2]) * alpha,
                        ],
                        target: [
                            prev.target[0] + (goal.target[0] - prev.target[0]) * alpha,
                            prev.target[1] + (goal.target[1] - prev.target[1]) * alpha,
                            prev.target[2] + (goal.target[2] - prev.target[2]) * alpha,
                        ],
                        fov: prev.fov + (goal.fov - prev.fov) * alpha,
                        rollDeg: prev.rollDeg + (goal.rollDeg - prev.rollDeg) * alpha,
                    };
                    tr.current = next;
                    renderFrame(next);

                    const posErr =
                        Math.hypot(goal.pos[0] - next.pos[0], goal.pos[1] - next.pos[1], goal.pos[2] - next.pos[2]) +
                        Math.hypot(goal.target[0] - next.target[0], goal.target[1] - next.target[1], goal.target[2] - next.target[2]);
                    if (posErr < 0.002 && Math.abs(goal.fov - next.fov) < 0.02) {
                        tr.current = goal;
                        tr.raf = 0;
                        renderFrame(goal);
                        return;
                    }
                    tr.raf = requestAnimationFrame(step);
                };
                tr.raf = requestAnimationFrame(step);
            };

            const captureKeyframes = () => {
                const cur = latestRef.current;
                if (!renderer || !cur.onKeyframesCaptured) return;
                try {
                    const thumbCanvas = document.createElement("canvas");
                    thumbCanvas.width = 192;
                    thumbCanvas.height = 108;
                    const tctx = thumbCanvas.getContext("2d");
                    if (!tctx) return;

                    const dur = cur.compiled.activeShot.durationSec || 5;
                    const times: Array<[keyof DirectorKeyframeThumbs, number]> = [
                        ["start", 0],
                        ["mid", dur * 0.5],
                        ["end", dur],
                    ];
                    const thumbs: DirectorKeyframeThumbs = {};
                    const prevGizmoVis = camGizmo.group.visible;
                    const prevPathVis = runtimeRef.current.motionPath?.group.visible ?? false;
                    camGizmo.group.visible = false;
                    if (runtimeRef.current.motionPath) runtimeRef.current.motionPath.group.visible = false;

                    for (const [k, tSec] of times) {
                        const sample = sampleCameraAtTime(cur.compiled.activeShot, tSec);
                        camera.fov = sample.fovDeg;
                        camera.updateProjectionMatrix();
                        camera.position.set(...sample.position);
                        camera.lookAt(...sample.target);
                        camera.rotation.z += (sample.rollDeg * Math.PI) / 180;
                        for (const actor of cur.compiled.cast) {
                            const mesh = runtimeRef.current.actorMeshes.get(actor.id);
                            if (mesh) applyActorFramePose(mesh, sampleActorAtTime(actor, tSec, cur.compiled.cast));
                        }
                        renderer.render(scene, camera);
                        tctx.drawImage(renderer.domElement, 0, 0, 192, 108);
                        thumbs[k] = thumbCanvas.toDataURL("image/jpeg", 0.72);
                    }

                    camGizmo.group.visible = prevGizmoVis;
                    if (runtimeRef.current.motionPath) runtimeRef.current.motionPath.group.visible = prevPathVis;
                    renderFrame(transitionRef.current.current || computeTargetPose());
                    cur.onKeyframesCaptured(thumbs);
                } catch {
                    // Best-effort thumbnails only
                }
            };

            runtimeRef.current = {
                THREE,
                camera,
                renderCam,
                camGizmo,
                renderer,
                scene,
                actorMeshes: runtimeRef.current.actorMeshes,
                ready: true,
                applyAndRender,
                captureKeyframes,
            };

            cleanupListeners = bindDirectorViewportInteraction({
                THREE,
                dom: renderer.domElement,
                renderCam,
                camGizmo,
                actorMeshes: runtimeRef.current.actorMeshes,
                getStageGroup: () => runtimeRef.current.stageGroup,
                dragRef,
                hoveredActorIdRef,
                hoveredGizmoRef,
                orbitRef,
                topZoomRef,
                transitionRef,
                latestRef,
                computeTargetPose,
                renderFrame,
                applyAndRender,
                captureKeyframes,
                setHoveringActor,
                setDraggingActor,
            });

            resizeObserver = new ResizeObserver(() => {
                if (!hostRef.current || !renderer) return;
                const nextW = Math.max(320, hostRef.current.clientWidth || 800);
                const nextH = Math.max(220, hostRef.current.clientHeight || 450);
                camera.aspect = nextW / nextH;
                camera.updateProjectionMatrix();
                renderCam.aspect = nextW / nextH;
                renderCam.updateProjectionMatrix();
                renderer.setSize(nextW, nextH);
                applyAndRender({ animate: false });
            });
            resizeObserver.observe(hostRef.current);

            void rebuildInitialScene();
        });

        const rebuildInitialScene = async () => {
            const rt = runtimeRef.current;
            if (disposed || !rt.ready || !rt.THREE || !rt.scene) return;
            const cur = latestRef.current;
            const stageGroup = await buildStageGroup(rt.THREE, cur.compiled.spec, {
                viewMode: cur.viewMode,
                sourceImageUrl: cur.sourceImageUrl,
                depthMapUrl: cur.depthMapUrl,
                themeMode: cur.themeMode,
                enableShadows: true,
            });
            if (disposed || !rt.scene) {
                disposeObjectSubtree(stageGroup);
                return;
            }
            if (rt.stageGroup) {
                rt.scene.remove(rt.stageGroup);
                disposeObjectSubtree(rt.stageGroup);
            }
            rt.stageGroup = stageGroup;
            rt.scene.add(stageGroup);
            syncCustomPropTransforms(stageGroup, latestRef.current.compiled.spec.props);

            if (rt.motionPath) {
                rt.scene.remove(rt.motionPath.group);
                rt.motionPath.dispose();
            }
            const path = createCameraMotionPath(rt.THREE, cur.compiled.activeShot, cur.themeMode === "light");
            rt.motionPath = path;
            rt.scene.add(path.group);

            const built = await Promise.all(
                cur.compiled.cast.map((actor) =>
                    buildActorMannequinAsync(rt.THREE!, actor, actor.id === cur.selectedActorId, {
                        characterImageUrl: cur.characterImageUrls?.[actor.id],
                        actorStyle: cur.compiled.spec.stage.actorStyle,
                    }),
                ),
            );
            if (disposed || !rt.scene) {
                built.forEach(disposeObjectSubtree);
                return;
            }
            for (const old of rt.actorMeshes.values()) {
                rt.scene.remove(old);
                disposeObjectSubtree(old);
            }
            rt.actorMeshes.clear();
            latestRef.current.compiled.cast.forEach((actor, idx) => {
                const mesh = built[idx];
                rt.actorMeshes.set(actor.id, mesh);
                rt.scene!.add(mesh);
            });
            rt.applyAndRender?.({ animate: false });
            rt.captureKeyframes?.();
        };

        return () => {
            disposed = true;
            if (transitionRef.current.raf) cancelAnimationFrame(transitionRef.current.raf);
            cleanupListeners?.();
            resizeObserver?.disconnect();
            const rt = runtimeRef.current;
            if (rt.stageGroup) disposeObjectSubtree(rt.stageGroup);
            if (rt.motionPath) rt.motionPath.dispose();
            if (rt.camGizmo) rt.camGizmo.dispose();
            for (const mesh of rt.actorMeshes.values()) disposeObjectSubtree(mesh);
            rt.actorMeshes.clear();
            rt.ready = false;
            renderer?.dispose();
        };
    }, []);

    // 2. Rebuild stage/props and studio background/fog when stage topology or themeMode changes.
    useEffect(() => {
        const rt = runtimeRef.current;
        if (!rt.ready || !rt.THREE || !rt.scene) return;
        let cancelled = false;
        const isLight = themeMode === "light";
        const bgHex = isLight ? 0xeaecef : 0x111113;
        rt.scene.background = new rt.THREE.Color(bgHex);
        rt.scene.fog = new rt.THREE.FogExp2(bgHex, isLight ? 0.024 : 0.022);

        void buildStageGroup(rt.THREE, latestRef.current.compiled.spec, {
            viewMode,
            sourceImageUrl,
            depthMapUrl,
            themeMode,
            enableShadows: true,
        }).then((group) => {
            if (cancelled || !runtimeRef.current.scene) {
                disposeObjectSubtree(group);
                return;
            }
            if (runtimeRef.current.stageGroup) {
                runtimeRef.current.scene.remove(runtimeRef.current.stageGroup);
                disposeObjectSubtree(runtimeRef.current.stageGroup);
            }
            runtimeRef.current.stageGroup = group;
            runtimeRef.current.scene.add(group);
            syncCustomPropTransforms(group, latestRef.current.compiled.spec.props);
            runtimeRef.current.applyAndRender?.({ animate: false });
            runtimeRef.current.captureKeyframes?.();
        });
        return () => {
            cancelled = true;
        };
    }, [stageTopologyKey, viewMode, themeMode, sourceImageUrl, depthMapUrl]);

    // 2b. Rebuild camera motion trajectory arc when active shot path or theme changes.
    useEffect(() => {
        const rt = runtimeRef.current;
        if (!rt.ready || !rt.THREE || !rt.scene) return;
        if (rt.motionPath) {
            rt.scene.remove(rt.motionPath.group);
            rt.motionPath.dispose();
        }
        const nextPath = createCameraMotionPath(rt.THREE, latestRef.current.compiled.activeShot, themeMode === "light");
        rt.motionPath = nextPath;
        rt.scene.add(nextPath.group);
        rt.applyAndRender?.({ animate: false });
    }, [shotPathKey, themeMode]);

    // 2c. Fast in-place transform sync for custom GLB props (no GLB reload during drag or stepper edits).
    useEffect(() => {
        const rt = runtimeRef.current;
        if (!rt.ready || !rt.stageGroup) return;
        if (syncCustomPropTransforms(rt.stageGroup, compiled.spec.props)) {
            rt.applyAndRender?.({ animate: false });
        }
    }, [compiled.spec.props]);

    // 3. Rebuild actor meshes when cast topology/style/pose changes.
    useEffect(() => {
        const rt = runtimeRef.current;
        if (!rt.ready || !rt.THREE || !rt.scene) return;
        let cancelled = false;
        const snapshotCast = latestRef.current.compiled.cast;
        const actorStyle = latestRef.current.compiled.spec.stage.actorStyle;
        void Promise.all(
            snapshotCast.map((actor) =>
                buildActorMannequinAsync(rt.THREE!, actor, false, {
                    characterImageUrl: characterImageUrls?.[actor.id],
                    actorStyle,
                }),
            ),
        ).then((built) => {
            if (cancelled || !runtimeRef.current.scene) {
                built.forEach(disposeObjectSubtree);
                return;
            }
            for (const old of runtimeRef.current.actorMeshes.values()) {
                runtimeRef.current.scene.remove(old);
                disposeObjectSubtree(old);
            }
            runtimeRef.current.actorMeshes.clear();
            snapshotCast.forEach((actor, idx) => {
                const mesh = built[idx];
                runtimeRef.current.actorMeshes.set(actor.id, mesh);
                runtimeRef.current.scene!.add(mesh);
            });
            runtimeRef.current.applyAndRender?.({ animate: false });
            runtimeRef.current.captureKeyframes?.();
        });
        return () => {
            cancelled = true;
        };
    }, [castTopologyKey, characterImageUrls]);

    // 4. Update pose, selection ring, and spring-damped camera transitions without blocking playback.
    useEffect(() => {
        const rt = runtimeRef.current;
        if (!rt.ready || !rt.applyAndRender) return;

        const tr = transitionRef.current;
        const viewChanged = tr.prevCameraView !== cameraView;
        const shotChanged = tr.prevShotId !== compiled.activeShot.shotId;
        const syncedByAgent = tr.prevSyncNonce !== syncPulseNonce;
        const discreteTimeJump = !playing && Math.abs(tr.prevPlayhead - playheadSec) > 0.45 && cameraView === "camera";
        tr.prevCameraView = cameraView;
        tr.prevShotId = compiled.activeShot.shotId;
        tr.prevSyncNonce = syncPulseNonce;
        tr.prevPlayhead = playheadSec;

        const shouldAnimate = Boolean(
            !dragRef.current.actorId &&
            !dragRef.current.propId &&
            !dragRef.current.cameraDrag &&
            !dragRef.current.orbiting &&
            (viewChanged || (!playing && shotChanged) || syncedByAgent || discreteTimeJump),
        );
        rt.applyAndRender({ animate: shouldAnimate });
    }, [compiled, selectedActorId, playheadSec, cameraView, syncPulseNonce]);

    // 5. Capture Start/Mid/End thumbnails only when stage composition changes (not per-frame playback).
    useEffect(() => {
        const rt = runtimeRef.current;
        if (!rt.ready || dragRef.current.actorId || dragRef.current.propId || dragRef.current.cameraDrag) return;
        rt.captureKeyframes?.();
    }, [compiled, viewMode, themeMode]);

    const cursorClass = draggingActor
        ? "cursor-grabbing"
        : hoveringActor
          ? "cursor-grab"
          : cameraView === "free"
            ? "cursor-grab active:cursor-grabbing"
            : "cursor-default";

    return <div ref={hostRef} data-testid="director-v2-viewport" className={`h-full w-full select-none ${cursorClass}`} />;
}
