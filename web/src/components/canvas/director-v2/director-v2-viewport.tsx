import { useEffect, useMemo, useRef, useState } from "react";

import { sampleActorAtTime, sampleCameraAtTime } from "@/lib/director-v2/compiler";
import { buildStageGroup, type DirectorViewMode } from "@/lib/director-v2/depth-scene";
import { applyActorFramePose, buildActorMannequinAsync } from "@/lib/director-v2/mannequin";
import type { CompiledStage, Vec3 } from "@/lib/director-v2/types";
import {
    createCameraMotionPath,
    createCameraRigGizmo,
    updateCameraRigGizmo,
    type CameraRigGizmo,
} from "./director-v2-viewport-gizmo";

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
    onSelectActor: (actorId: string | null) => void;
    onMoveActor: (actorId: string, pos: Vec3) => void;
    onKeyframesCaptured?: (frames: DirectorKeyframeThumbs) => void;
};

type CameraPose = {
    pos: Vec3;
    target: Vec3;
    fov: number;
    rollDeg: number;
};

function disposeObjectSubtree(obj: import("three").Object3D | undefined) {
    if (!obj) return;
    obj.traverse((child) => {
        const mesh = child as import("three").Mesh;
        if (mesh.geometry && typeof mesh.geometry.dispose === "function") {
            mesh.geometry.dispose();
        }
        const mat = mesh.material;
        if (Array.isArray(mat)) {
            mat.forEach((m) => m?.dispose?.());
        } else if (mat && typeof mat.dispose === "function") {
            mat.dispose();
        }
    });
}

function shouldReduceMotion(): boolean {
    if (typeof window === "undefined") return true;
    if (document.documentElement.classList.contains("no-motion")) return true;
    return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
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
    onSelectActor,
    onMoveActor,
    onKeyframesCaptured,
}: DirectorV2ViewportProps) {
    const hostRef = useRef<HTMLDivElement>(null);
    const [hoveringActor, setHoveringActor] = useState(false);
    const [draggingActor, setDraggingActor] = useState(false);
    const hoveredActorIdRef = useRef<string | null>(null);
    // Elevated 3/4 director overview clears studio/alley/room walls (3.0–4.2m) and frames camera rig + motion path.
    const orbitRef = useRef({ theta: 0.56, phi: 0.86, radius: 9.4, target: [0, 0.8, 1.4] as Vec3 });
    const topZoomRef = useRef(12.5);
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

    const dragRef = useRef<{
        actorId: string | null;
        orbiting: boolean;
        lastX: number;
        lastY: number;
        planeY: number;
        offsetX: number;
        offsetZ: number;
        frozenPose: CameraPose | null;
    }>({
        actorId: null,
        orbiting: false,
        lastX: 0,
        lastY: 0,
        planeY: 0,
        offsetX: 0,
        offsetZ: 0,
        frozenPose: null,
    });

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
        onSelectActor,
        onMoveActor,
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
        onSelectActor,
        onMoveActor,
        onKeyframesCaptured,
    };

    const stageTopologyKey = useMemo(
        () =>
            JSON.stringify({
                stage: compiled.spec.stage,
                props: compiled.spec.props,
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
                end: compiled.activeShot.samples[compiled.activeShot.samples.length - 1]?.position,
                castMoves: compiled.cast.map((c) => c.moveTo?.position || null),
                themeMode,
            }),
        [compiled.activeShot, compiled.cast, themeMode],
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
                if (dragRef.current.actorId && dragRef.current.frozenPose && mode === "camera") {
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
                    return {
                        pos: [0, topZoomRef.current, 0.01],
                        target: [0, 0, 0],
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
                    applyActorFramePose(mesh, sampleActorAtTime(actor, tSec), badgeLookPos);
                    const isSel = actor.id === cur.selectedActorId;
                    const isDragged = actor.id === dragRef.current.actorId;
                    const isHovered = actor.id === hoveredActorIdRef.current;
                    mesh.scale.setScalar(isDragged ? 1.05 : isSel ? 1.03 : 1.0);
                    mesh.position.y = isDragged ? 0.03 : 0;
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
                camGizmo.group.visible = showGizmo;
                if (showGizmo) {
                    updateCameraRigGizmo(camGizmo, camera, cur.themeMode === "light");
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
                            if (mesh) applyActorFramePose(mesh, sampleActorAtTime(actor, tSec));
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

            const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
            const raycaster = new THREE.Raycaster();
            const pointer = new THREE.Vector2();
            const intersectPt = new THREE.Vector3();
            const segStart = new THREE.Vector3();
            const segEnd = new THREE.Vector3();
            const ptOnRay = new THREE.Vector3();
            const ptOnSeg = new THREE.Vector3();
            const camForward = new THREE.Vector3();
            const camRight = new THREE.Vector3();

            const toNdc = (ev: PointerEvent) => {
                const rect = renderer!.domElement.getBoundingClientRect();
                pointer.x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
                pointer.y = -((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
            };

            const hitActorAt = (ev: PointerEvent): { actorId: string; point: import("three").Vector3 } | null => {
                toNdc(ev);
                renderCam.updateMatrixWorld(true);
                raycaster.setFromCamera(pointer, renderCam);
                const hits = raycaster.intersectObjects([...runtimeRef.current.actorMeshes.values()], true);
                if (hits.length > 0) {
                    let obj: import("three").Object3D | null = hits[0].object;
                    while (obj && !obj.name.startsWith("actor:")) obj = obj.parent;
                    if (obj?.name.startsWith("actor:")) {
                        return { actorId: obj.name.slice(6), point: hits[0].point.clone() };
                    }
                }
                // Generous proximity fallback against each actor's vertical spine so slim silhouettes remain easy to grab.
                let bestId: string | null = null;
                let bestDistSq = 0.44 * 0.44;
                let bestPt: import("three").Vector3 | null = null;
                for (const actor of latestRef.current.compiled.cast) {
                    const mesh = runtimeRef.current.actorMeshes.get(actor.id);
                    const ax = mesh ? mesh.position.x : actor.position[0];
                    const az = mesh ? mesh.position.z : actor.position[2];
                    const h = actor.heightM || 1.72;
                    segStart.set(ax, 0, az);
                    segEnd.set(ax, h, az);
                    const distSq = raycaster.ray.distanceSqToSegment(segStart, segEnd, ptOnRay, ptOnSeg);
                    if (distSq < bestDistSq) {
                        bestDistSq = distSq;
                        bestId = actor.id;
                        bestPt = ptOnSeg.clone();
                    }
                }
                return bestId && bestPt ? { actorId: bestId, point: bestPt } : null;
            };

            const onPointerDown = (ev: PointerEvent) => {
                if (ev.button === 2 || ev.button === 1) {
                    dragRef.current = {
                        actorId: null,
                        orbiting: true,
                        lastX: ev.clientX,
                        lastY: ev.clientY,
                        planeY: 0,
                        offsetX: 0,
                        offsetZ: 0,
                        frozenPose: null,
                    };
                    renderer?.domElement.setPointerCapture(ev.pointerId);
                    return;
                }
                const hit = hitActorAt(ev);
                if (hit) {
                    ev.stopPropagation();
                    latestRef.current.onSelectActor(hit.actorId);
                    if (!latestRef.current.readOnly) {
                        const mesh = runtimeRef.current.actorMeshes.get(hit.actorId);
                        const actor = latestRef.current.compiled.cast.find((c) => c.id === hit.actorId);
                        const ax = mesh ? mesh.position.x : actor?.position[0] ?? hit.point.x;
                        const az = mesh ? mesh.position.z : actor?.position[2] ?? hit.point.z;
                        const frozenPose = transitionRef.current.current ? { ...transitionRef.current.current } : computeTargetPose();
                        dragRef.current = {
                            actorId: hit.actorId,
                            orbiting: false,
                            lastX: ev.clientX,
                            lastY: ev.clientY,
                            planeY: Math.max(0, hit.point.y),
                            offsetX: ax - hit.point.x,
                            offsetZ: az - hit.point.z,
                            frozenPose,
                        };
                        setDraggingActor(true);
                        renderer?.domElement.setPointerCapture(ev.pointerId);
                    }
                } else {
                    const isFree = latestRef.current.cameraView === "free";
                    dragRef.current = {
                        actorId: null,
                        orbiting: isFree,
                        lastX: ev.clientX,
                        lastY: ev.clientY,
                        planeY: 0,
                        offsetX: 0,
                        offsetZ: 0,
                        frozenPose: null,
                    };
                    latestRef.current.onSelectActor(null);
                    if (isFree) renderer?.domElement.setPointerCapture(ev.pointerId);
                }
            };

            const onPointerMove = (ev: PointerEvent) => {
                if (dragRef.current.orbiting) {
                    const dx = ev.clientX - dragRef.current.lastX;
                    const dy = ev.clientY - dragRef.current.lastY;
                    dragRef.current.lastX = ev.clientX;
                    dragRef.current.lastY = ev.clientY;
                    orbitRef.current.theta -= dx * 0.008;
                    orbitRef.current.phi = Math.max(0.25, Math.min(Math.PI * 0.48, orbitRef.current.phi - dy * 0.007));
                    applyAndRender({ animate: false });
                    return;
                }
                if (dragRef.current.actorId && !latestRef.current.readOnly) {
                    const actorId = dragRef.current.actorId;
                    const mesh = runtimeRef.current.actorMeshes.get(actorId);
                    const curActor = latestRef.current.compiled.cast.find((c) => c.id === actorId);
                    const curX = mesh ? mesh.position.x : curActor?.position[0] ?? 0;
                    const curZ = mesh ? mesh.position.z : curActor?.position[2] ?? 0;

                    toNdc(ev);
                    renderCam.updateMatrixWorld(true);
                    raycaster.setFromCamera(pointer, renderCam);
                    dragPlane.constant = -dragRef.current.planeY;

                    let rawX: number | null = null;
                    let rawZ: number | null = null;
                    if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
                        const distFromCam = intersectPt.distanceTo(renderCam.position);
                        if (distFromCam < 28) {
                            rawX = intersectPt.x + dragRef.current.offsetX;
                            rawZ = intersectPt.z + dragRef.current.offsetZ;
                        }
                    }
                    if (rawX === null || rawZ === null) {
                        // Screen-projected horizontal XZ fallback for low-angle upward rays that miss the horizontal plane.
                        const dx = ev.clientX - dragRef.current.lastX;
                        const dy = ev.clientY - dragRef.current.lastY;
                        renderCam.getWorldDirection(camForward);
                        camForward.y = 0;
                        if (camForward.lengthSq() < 1e-4) camForward.set(0, 0, -1);
                        else camForward.normalize();
                        camRight.set(-camForward.z, 0, camForward.x);
                        const camDist = Math.max(2.2, Math.hypot(renderCam.position.x - curX, renderCam.position.z - curZ));
                        const scale = camDist * 0.0022;
                        rawX = curX + (camRight.x * dx - camForward.x * dy) * scale;
                        rawZ = curZ + (camRight.z * dx - camForward.z * dy) * scale;
                    }
                    dragRef.current.lastX = ev.clientX;
                    dragRef.current.lastY = ev.clientY;
                    const clampedX = Math.max(-7, Math.min(7, +rawX.toFixed(2)));
                    const clampedZ = Math.max(-7, Math.min(7, +rawZ.toFixed(2)));
                    if (mesh) {
                        mesh.position.x = clampedX;
                        mesh.position.z = clampedZ;
                    }
                    if (dragRef.current.frozenPose) {
                        renderFrame(dragRef.current.frozenPose);
                    }
                    latestRef.current.onMoveActor(actorId, [clampedX, 0, clampedZ]);
                    return;
                }
                const hovered = hitActorAt(ev);
                const nextHoverId = hovered?.actorId ?? null;
                if (hoveredActorIdRef.current !== nextHoverId) {
                    hoveredActorIdRef.current = nextHoverId;
                    setHoveringActor(Boolean(nextHoverId));
                    applyAndRender({ animate: false });
                }
            };

            const onPointerUp = (ev: PointerEvent) => {
                const wasDraggingActor = Boolean(dragRef.current.actorId);
                if ((wasDraggingActor || dragRef.current.orbiting) && renderer?.domElement.hasPointerCapture(ev.pointerId)) {
                    renderer.domElement.releasePointerCapture(ev.pointerId);
                }
                dragRef.current.actorId = null;
                dragRef.current.orbiting = false;
                dragRef.current.frozenPose = null;
                if (wasDraggingActor) {
                    setDraggingActor(false);
                    applyAndRender({ animate: true });
                    captureKeyframes();
                } else {
                    applyAndRender({ animate: false });
                }
            };

            const onWheel = (ev: WheelEvent) => {
                const mode = latestRef.current.cameraView;
                if (mode === "free") {
                    ev.preventDefault();
                    orbitRef.current.radius = Math.max(1.6, Math.min(20, orbitRef.current.radius + ev.deltaY * 0.008));
                    applyAndRender({ animate: false });
                } else if (mode === "topdown") {
                    ev.preventDefault();
                    topZoomRef.current = Math.max(4.5, Math.min(24, topZoomRef.current + ev.deltaY * 0.01));
                    applyAndRender({ animate: false });
                }
            };
            const onContextMenu = (ev: MouseEvent) => ev.preventDefault();

            const dom = renderer.domElement;
            dom.addEventListener("pointerdown", onPointerDown);
            dom.addEventListener("pointermove", onPointerMove);
            dom.addEventListener("pointerup", onPointerUp);
            dom.addEventListener("pointercancel", onPointerUp);
            dom.addEventListener("wheel", onWheel, { passive: false });
            dom.addEventListener("contextmenu", onContextMenu);
            cleanupListeners = () => {
                dom.removeEventListener("pointerdown", onPointerDown);
                dom.removeEventListener("pointermove", onPointerMove);
                dom.removeEventListener("pointerup", onPointerUp);
                dom.removeEventListener("pointercancel", onPointerUp);
                dom.removeEventListener("wheel", onWheel);
                dom.removeEventListener("contextmenu", onContextMenu);
            };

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
            !dragRef.current.orbiting &&
            (viewChanged || shotChanged || syncedByAgent || discreteTimeJump),
        );
        rt.applyAndRender({ animate: shouldAnimate });
    }, [compiled, selectedActorId, playheadSec, cameraView, syncPulseNonce]);

    // 5. Capture Start/Mid/End thumbnails only when stage composition changes (not per-frame playback).
    useEffect(() => {
        const rt = runtimeRef.current;
        if (!rt.ready || dragRef.current.actorId) return;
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
