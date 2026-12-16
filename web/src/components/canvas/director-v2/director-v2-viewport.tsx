import { useEffect, useMemo, useRef } from "react";

import { sampleActorAtTime, sampleCameraAtTime } from "@/lib/director-v2/compiler";
import { buildStageGroup, type DirectorViewMode } from "@/lib/director-v2/depth-scene";
import { applyActorFramePose, buildActorMannequinAsync } from "@/lib/director-v2/mannequin";
import type { CompiledStage, Vec3 } from "@/lib/director-v2/types";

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
    selectedActorId: string | null;
    readOnly?: boolean;
    sourceImageUrl?: string;
    depthMapUrl?: string;
    characterImageUrls?: Record<string, string>;
    onSelectActor: (actorId: string | null) => void;
    onMoveActor: (actorId: string, pos: Vec3) => void;
    onKeyframesCaptured?: (frames: DirectorKeyframeThumbs) => void;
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

export function DirectorV2Viewport({
    compiled,
    cameraView,
    viewMode,
    playheadSec,
    selectedActorId,
    readOnly = false,
    sourceImageUrl,
    depthMapUrl,
    characterImageUrls,
    onSelectActor,
    onMoveActor,
    onKeyframesCaptured,
}: DirectorV2ViewportProps) {
    const hostRef = useRef<HTMLDivElement>(null);
    const orbitRef = useRef({ theta: 0.55, phi: 1.15, radius: 6.5, target: [0, 1.0, 0] as Vec3 });
    const topZoomRef = useRef(12.5);
    const runtimeRef = useRef<{
        THREE?: typeof import("three");
        camera?: import("three").PerspectiveCamera;
        freeCam?: import("three").PerspectiveCamera;
        topCam?: import("three").PerspectiveCamera;
        camHelper?: import("three").CameraHelper;
        renderer?: import("three").WebGLRenderer;
        scene?: import("three").Scene;
        stageGroup?: import("three").Object3D;
        actorMeshes: Map<string, import("three").Object3D>;
        ready: boolean;
        applyAndRender?: () => void;
    }>({ actorMeshes: new Map(), ready: false });
    const dragRef = useRef<{ actorId: string | null; orbiting: boolean; lastX: number; lastY: number }>({
        actorId: null,
        orbiting: false,
        lastX: 0,
        lastY: 0,
    });

    const latestRef = useRef({
        compiled,
        cameraView,
        viewMode,
        playheadSec,
        selectedActorId,
        readOnly,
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
                sourceImageUrl: sourceImageUrl || "",
                depthMapUrl: depthMapUrl || "",
            }),
        [compiled.spec.stage, compiled.spec.props, viewMode, sourceImageUrl, depthMapUrl],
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

    // 1. Mount WebGLRenderer, cameras, lighting, ResizeObserver, and pointer handlers ONCE.
    // Keeping the renderer alive across spec/selection updates ensures actor dragging never drops pointer capture.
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
            hostRef.current.innerHTML = "";
            hostRef.current.appendChild(renderer.domElement);

            const scene = new THREE.Scene();
            scene.background = new THREE.Color(0x0b0f17);
            scene.add(new THREE.AmbientLight(0xffffff, 0.85));
            const key = new THREE.DirectionalLight(0xfff7ed, 1.35);
            key.position.set(4, 7, 5);
            scene.add(key);
            const rim = new THREE.DirectionalLight(0x93c5fd, 0.55);
            rim.position.set(-4, 4, -5);
            scene.add(rim);

            const camera = new THREE.PerspectiveCamera(latestRef.current.compiled.activeShot.fovDeg, width / height, 0.1, 150);
            const freeCam = new THREE.PerspectiveCamera(48, width / height, 0.1, 150);
            const topCam = new THREE.PerspectiveCamera(42, width / height, 0.1, 150);
            const camHelper = new THREE.CameraHelper(camera);
            scene.add(camHelper);

            const applySceneAtTime = (tSec: number) => {
                const { compiled: cur, cameraView: mode } = latestRef.current;
                const sample = sampleCameraAtTime(cur.activeShot, tSec);
                camera.fov = sample.fovDeg;
                camera.updateProjectionMatrix();
                camera.position.set(...sample.position);
                camera.lookAt(...sample.target);
                camera.rotation.z += (sample.rollDeg * Math.PI) / 180;
                camera.updateMatrixWorld(true);

                const { theta, phi, radius, target } = orbitRef.current;
                const sinPhi = Math.sin(phi);
                freeCam.position.set(
                    target[0] + radius * sinPhi * Math.sin(theta),
                    Math.max(0.25, target[1] + radius * Math.cos(phi)),
                    target[2] + radius * sinPhi * Math.cos(theta),
                );
                freeCam.lookAt(...target);

                topCam.position.set(0, topZoomRef.current, 0.01);
                topCam.lookAt(0, 0, 0);

                const activeViewCam = mode === "topdown" ? topCam : mode === "free" ? freeCam : camera;
                const badgeLookPos: [number, number, number] = [
                    activeViewCam.position.x,
                    activeViewCam.position.y,
                    activeViewCam.position.z,
                ];
                for (const actor of cur.cast) {
                    const mesh = runtimeRef.current.actorMeshes.get(actor.id);
                    if (mesh) {
                        applyActorFramePose(mesh, sampleActorAtTime(actor, tSec), badgeLookPos);
                        const isSel = actor.id === latestRef.current.selectedActorId;
                        mesh.scale.setScalar(isSel ? 1.03 : 1.0);
                    }
                }
            };

            const applyAndRender = () => {
                if (!renderer) return;
                applySceneAtTime(latestRef.current.playheadSec);
                const mode = latestRef.current.cameraView;
                const activeCam = mode === "topdown" ? topCam : mode === "free" ? freeCam : camera;
                camHelper.visible = mode !== "camera";
                if (camHelper.visible) camHelper.update();
                renderer.render(scene, activeCam);
            };

            runtimeRef.current = {
                THREE,
                camera,
                freeCam,
                topCam,
                camHelper,
                renderer,
                scene,
                actorMeshes: runtimeRef.current.actorMeshes,
                ready: true,
                applyAndRender,
            };

            const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
            const raycaster = new THREE.Raycaster();
            const pointer = new THREE.Vector2();
            const intersectPt = new THREE.Vector3();

            const getActiveCam = () => {
                const m = latestRef.current.cameraView;
                return m === "topdown" ? topCam : m === "free" ? freeCam : camera;
            };

            const toNdc = (ev: PointerEvent) => {
                const rect = renderer!.domElement.getBoundingClientRect();
                pointer.x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
                pointer.y = -((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
            };

            const onPointerDown = (ev: PointerEvent) => {
                if (ev.button === 2 || ev.button === 1) {
                    dragRef.current = { actorId: null, orbiting: true, lastX: ev.clientX, lastY: ev.clientY };
                    renderer?.domElement.setPointerCapture(ev.pointerId);
                    return;
                }
                toNdc(ev);
                raycaster.setFromCamera(pointer, getActiveCam());
                const hits = raycaster.intersectObjects([...runtimeRef.current.actorMeshes.values()], true);
                if (hits.length > 0) {
                    let obj: import("three").Object3D | null = hits[0].object;
                    while (obj && !obj.name.startsWith("actor:")) obj = obj.parent;
                    const hitId = obj?.name.startsWith("actor:") ? obj.name.slice(6) : null;
                    latestRef.current.onSelectActor(hitId);
                    if (!latestRef.current.readOnly && hitId) {
                        dragRef.current = { actorId: hitId, orbiting: false, lastX: ev.clientX, lastY: ev.clientY };
                        renderer?.domElement.setPointerCapture(ev.pointerId);
                    }
                } else {
                    const isFree = latestRef.current.cameraView === "free";
                    dragRef.current = { actorId: null, orbiting: isFree, lastX: ev.clientX, lastY: ev.clientY };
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
                    applyAndRender();
                    return;
                }
                if (!dragRef.current.actorId || latestRef.current.readOnly) return;
                toNdc(ev);
                raycaster.setFromCamera(pointer, getActiveCam());
                if (raycaster.ray.intersectPlane(groundPlane, intersectPt)) {
                    const clampedX = Math.max(-7, Math.min(7, +intersectPt.x.toFixed(2)));
                    const clampedZ = Math.max(-7, Math.min(7, +intersectPt.z.toFixed(2)));
                    latestRef.current.onMoveActor(dragRef.current.actorId, [clampedX, 0, clampedZ]);
                }
            };
            const onPointerUp = (ev: PointerEvent) => {
                if ((dragRef.current.actorId || dragRef.current.orbiting) && renderer?.domElement.hasPointerCapture(ev.pointerId)) {
                    renderer.domElement.releasePointerCapture(ev.pointerId);
                }
                dragRef.current.actorId = null;
                dragRef.current.orbiting = false;
            };
            const onWheel = (ev: WheelEvent) => {
                const mode = latestRef.current.cameraView;
                if (mode === "free") {
                    ev.preventDefault();
                    orbitRef.current.radius = Math.max(1.6, Math.min(20, orbitRef.current.radius + ev.deltaY * 0.008));
                    applyAndRender();
                } else if (mode === "topdown") {
                    ev.preventDefault();
                    topZoomRef.current = Math.max(4.5, Math.min(24, topZoomRef.current + ev.deltaY * 0.01));
                    applyAndRender();
                }
            };
            const onContextMenu = (ev: MouseEvent) => ev.preventDefault();

            const dom = renderer.domElement;
            dom.addEventListener("pointerdown", onPointerDown);
            dom.addEventListener("pointermove", onPointerMove);
            dom.addEventListener("pointerup", onPointerUp);
            dom.addEventListener("wheel", onWheel, { passive: false });
            dom.addEventListener("contextmenu", onContextMenu);
            cleanupListeners = () => {
                dom.removeEventListener("pointerdown", onPointerDown);
                dom.removeEventListener("pointermove", onPointerMove);
                dom.removeEventListener("pointerup", onPointerUp);
                dom.removeEventListener("wheel", onWheel);
                dom.removeEventListener("contextmenu", onContextMenu);
            };

            resizeObserver = new ResizeObserver(() => {
                if (!hostRef.current || !renderer) return;
                const nextW = Math.max(320, hostRef.current.clientWidth || 800);
                const nextH = Math.max(220, hostRef.current.clientHeight || 450);
                camera.aspect = nextW / nextH;
                camera.updateProjectionMatrix();
                freeCam.aspect = nextW / nextH;
                freeCam.updateProjectionMatrix();
                topCam.aspect = nextW / nextH;
                topCam.updateProjectionMatrix();
                renderer.setSize(nextW, nextH);
                applyAndRender();
            });
            resizeObserver.observe(hostRef.current);

            // Trigger initial population after mount
            void rebuildStageAndActors();
        });

        const rebuildStageAndActors = async () => {
            const rt = runtimeRef.current;
            if (disposed || !rt.ready || !rt.THREE || !rt.scene) return;
            const cur = latestRef.current;
            const stageGroup = await buildStageGroup(rt.THREE, cur.compiled.spec, {
                viewMode: cur.viewMode,
                sourceImageUrl: cur.sourceImageUrl,
                depthMapUrl: cur.depthMapUrl,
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
            rt.applyAndRender?.();
        };

        return () => {
            disposed = true;
            cleanupListeners?.();
            resizeObserver?.disconnect();
            const rt = runtimeRef.current;
            if (rt.stageGroup) disposeObjectSubtree(rt.stageGroup);
            for (const mesh of rt.actorMeshes.values()) disposeObjectSubtree(mesh);
            rt.actorMeshes.clear();
            rt.ready = false;
            renderer?.dispose();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 2. Rebuild stage/props only when stage topology, props, viewMode, or source/depth URLs change.
    useEffect(() => {
        const rt = runtimeRef.current;
        if (!rt.ready || !rt.THREE || !rt.scene) return;
        let cancelled = false;
        void buildStageGroup(rt.THREE, latestRef.current.compiled.spec, { viewMode, sourceImageUrl, depthMapUrl }).then((group) => {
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
            runtimeRef.current.applyAndRender?.();
        });
        return () => {
            cancelled = true;
        };
    }, [stageTopologyKey, viewMode, sourceImageUrl, depthMapUrl]);

    // 3. Rebuild actor meshes only when cast topology/style/pose changes (NOT on position drag or selection change).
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
            runtimeRef.current.applyAndRender?.();
        });
        return () => {
            cancelled = true;
        };
    }, [castTopologyKey, characterImageUrls]);

    // 4. Lightweight in-place update for drag transforms, selection highlight, camera mode, and playhead scrubbing.
    useEffect(() => {
        const rt = runtimeRef.current;
        if (!rt.ready || !rt.applyAndRender) return;
        rt.applyAndRender();

        // Capture lightweight Start/Mid/End thumbnails when not actively dragging an actor
        if (!dragRef.current.actorId && latestRef.current.onKeyframesCaptured && rt.renderer && rt.scene && rt.camera && rt.camHelper) {
            try {
                const thumbCanvas = document.createElement("canvas");
                thumbCanvas.width = 192;
                thumbCanvas.height = 108;
                const tctx = thumbCanvas.getContext("2d");
                if (tctx) {
                    const dur = compiled.activeShot.durationSec || 5;
                    const times: Array<[keyof DirectorKeyframeThumbs, number]> = [
                        ["start", 0],
                        ["mid", dur * 0.5],
                        ["end", dur],
                    ];
                    const thumbs: DirectorKeyframeThumbs = {};
                    const prevHelperVis = rt.camHelper.visible;
                    rt.camHelper.visible = false;
                    for (const [k, tSec] of times) {
                        const sample = sampleCameraAtTime(compiled.activeShot, tSec);
                        rt.camera.fov = sample.fovDeg;
                        rt.camera.updateProjectionMatrix();
                        rt.camera.position.set(...sample.position);
                        rt.camera.lookAt(...sample.target);
                        rt.camera.rotation.z += (sample.rollDeg * Math.PI) / 180;
                        for (const actor of compiled.cast) {
                            const mesh = rt.actorMeshes.get(actor.id);
                            if (mesh) applyActorFramePose(mesh, sampleActorAtTime(actor, tSec));
                        }
                        rt.renderer.render(rt.scene, rt.camera);
                        tctx.drawImage(rt.renderer.domElement, 0, 0, 192, 108);
                        thumbs[k] = thumbCanvas.toDataURL("image/jpeg", 0.72);
                    }
                    rt.camHelper.visible = prevHelperVis;
                    rt.applyAndRender();
                    latestRef.current.onKeyframesCaptured(thumbs);
                }
            } catch {
                // Best-effort thumbnails only
            }
        }
    }, [compiled, selectedActorId, playheadSec, cameraView]);

    return (
        <div
            ref={hostRef}
            data-testid="director-v2-viewport"
            className="h-full w-full cursor-grab active:cursor-grabbing"
        />
    );
}
