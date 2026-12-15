import { useEffect, useRef } from "react";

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
    sourceImageUrl?: string;
    depthMapUrl?: string;
    characterImageUrls?: Record<string, string>;
    onSelectActor: (actorId: string | null) => void;
    onMoveActor: (actorId: string, pos: Vec3) => void;
    onKeyframesCaptured?: (frames: DirectorKeyframeThumbs) => void;
};

export function DirectorV2Viewport({
    compiled,
    cameraView,
    viewMode,
    playheadSec,
    selectedActorId,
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
        camera?: import("three").PerspectiveCamera;
        freeCam?: import("three").PerspectiveCamera;
        topCam?: import("three").PerspectiveCamera;
        renderer?: import("three").WebGLRenderer;
        scene?: import("three").Scene;
        actorMeshes: Map<string, import("three").Object3D>;
        renderNow?: () => void;
    }>({ actorMeshes: new Map() });
    const dragRef = useRef<{ actorId: string | null; orbiting: boolean; lastX: number; lastY: number }>({
        actorId: null,
        orbiting: false,
        lastX: 0,
        lastY: 0,
    });
    const latestCallbacksRef = useRef({ onSelectActor, onMoveActor, onKeyframesCaptured, cameraView, playheadSec });
    latestCallbacksRef.current = { onSelectActor, onMoveActor, onKeyframesCaptured, cameraView, playheadSec };

    // Rebuild 3D stage + mannequins when compiled stage or viewMode changes
    useEffect(() => {
        const container = hostRef.current;
        if (!container) return;
        let disposed = false;
        let resizeObserver: ResizeObserver | null = null;
        let renderer: import("three").WebGLRenderer | undefined;

        void import("three").then(async (THREE) => {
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

            const stageGroup = await buildStageGroup(THREE, compiled.spec, { viewMode, sourceImageUrl, depthMapUrl });
            if (disposed) {
                renderer.dispose();
                return;
            }
            scene.add(stageGroup);

            const actorMeshes = new Map<string, import("three").Object3D>();
            const builtActors = await Promise.all(
                compiled.cast.map((actor) =>
                    buildActorMannequinAsync(THREE, actor, actor.id === selectedActorId, {
                        characterImageUrl: characterImageUrls?.[actor.id],
                        actorStyle: compiled.spec.stage.actorStyle,
                    }),
                ),
            );
            if (disposed) {
                renderer.dispose();
                return;
            }
            compiled.cast.forEach((actor, idx) => {
                const mesh = builtActors[idx];
                actorMeshes.set(actor.id, mesh);
                scene.add(mesh);
            });

            const camera = new THREE.PerspectiveCamera(compiled.activeShot.fovDeg, width / height, 0.1, 150);
            const freeCam = new THREE.PerspectiveCamera(48, width / height, 0.1, 150);
            const topCam = new THREE.PerspectiveCamera(42, width / height, 0.1, 150);

            const camHelper = new THREE.CameraHelper(camera);
            scene.add(camHelper);

            const applySceneAtTime = (tSec: number) => {
                const sample = sampleCameraAtTime(compiled.activeShot, tSec);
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

                const activeViewCam =
                    latestCallbacksRef.current.cameraView === "topdown"
                        ? topCam
                        : latestCallbacksRef.current.cameraView === "free"
                          ? freeCam
                          : camera;
                const badgeLookPos: [number, number, number] = [
                    activeViewCam.position.x,
                    activeViewCam.position.y,
                    activeViewCam.position.z,
                ];
                for (const actor of compiled.cast) {
                    const mesh = actorMeshes.get(actor.id);
                    if (mesh) {
                        applyActorFramePose(mesh, sampleActorAtTime(actor, tSec), badgeLookPos);
                    }
                }
            };

            const renderNow = () => {
                if (!renderer) return;
                const mode = latestCallbacksRef.current.cameraView;
                const activeCam = mode === "topdown" ? topCam : mode === "free" ? freeCam : camera;
                camHelper.visible = mode !== "camera";
                if (camHelper.visible) camHelper.update();
                renderer.render(scene, activeCam);
            };
            runtimeRef.current = { camera, freeCam, topCam, renderer, scene, actorMeshes, renderNow };

            // Capture Start / Mid / End 3 lightweight preview thumbnails via a single 2D scale canvas
            if (latestCallbacksRef.current.onKeyframesCaptured) {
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
                        camHelper.visible = false;
                        for (const [k, tSec] of times) {
                            applySceneAtTime(tSec);
                            renderer.render(scene, camera);
                            tctx.drawImage(renderer.domElement, 0, 0, 192, 108);
                            thumbs[k] = thumbCanvas.toDataURL("image/jpeg", 0.72);
                        }
                        if (!disposed) latestCallbacksRef.current.onKeyframesCaptured(thumbs);
                    }
                } catch {
                    // Thumbnail capture is best-effort only
                }
            }

            applySceneAtTime(latestCallbacksRef.current.playheadSec);
            renderNow();

            const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
            const raycaster = new THREE.Raycaster();
            const pointer = new THREE.Vector2();
            const intersectPt = new THREE.Vector3();

            const getActiveCam = () => {
                const m = latestCallbacksRef.current.cameraView;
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
                const activeCam = getActiveCam();
                raycaster.setFromCamera(pointer, activeCam);
                const hits = raycaster.intersectObjects([...actorMeshes.values()], true);
                if (hits.length > 0) {
                    let obj: import("three").Object3D | null = hits[0].object;
                    while (obj && !obj.name.startsWith("actor:")) obj = obj.parent;
                    const hitId = obj?.name.startsWith("actor:") ? obj.name.slice(6) : null;
                    dragRef.current = { actorId: hitId, orbiting: false, lastX: ev.clientX, lastY: ev.clientY };
                    latestCallbacksRef.current.onSelectActor(hitId);
                    renderer?.domElement.setPointerCapture(ev.pointerId);
                } else {
                    const isFree = latestCallbacksRef.current.cameraView === "free";
                    dragRef.current = { actorId: null, orbiting: isFree, lastX: ev.clientX, lastY: ev.clientY };
                    latestCallbacksRef.current.onSelectActor(null);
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
                    applySceneAtTime(latestCallbacksRef.current.playheadSec);
                    renderNow();
                    return;
                }
                if (!dragRef.current.actorId) return;
                toNdc(ev);
                raycaster.setFromCamera(pointer, getActiveCam());
                if (raycaster.ray.intersectPlane(groundPlane, intersectPt)) {
                    const clampedX = Math.max(-7, Math.min(7, +intersectPt.x.toFixed(2)));
                    const clampedZ = Math.max(-7, Math.min(7, +intersectPt.z.toFixed(2)));
                    latestCallbacksRef.current.onMoveActor(dragRef.current.actorId, [clampedX, 0, clampedZ]);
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
                const mode = latestCallbacksRef.current.cameraView;
                if (mode === "free") {
                    ev.preventDefault();
                    orbitRef.current.radius = Math.max(1.6, Math.min(20, orbitRef.current.radius + ev.deltaY * 0.008));
                    applySceneAtTime(latestCallbacksRef.current.playheadSec);
                    renderNow();
                } else if (mode === "topdown") {
                    ev.preventDefault();
                    topZoomRef.current = Math.max(4.5, Math.min(24, topZoomRef.current + ev.deltaY * 0.01));
                    applySceneAtTime(latestCallbacksRef.current.playheadSec);
                    renderNow();
                }
            };
            const onContextMenu = (ev: MouseEvent) => ev.preventDefault();

            const dom = renderer.domElement;
            dom.addEventListener("pointerdown", onPointerDown);
            dom.addEventListener("pointermove", onPointerMove);
            dom.addEventListener("pointerup", onPointerUp);
            dom.addEventListener("wheel", onWheel, { passive: false });
            dom.addEventListener("contextmenu", onContextMenu);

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
                renderNow();
            });
            resizeObserver.observe(hostRef.current);
        });

        return () => {
            disposed = true;
            resizeObserver?.disconnect();
            renderer?.dispose();
        };
    }, [compiled, viewMode, selectedActorId, sourceImageUrl, depthMapUrl, characterImageUrls]);

    // Lightweight playback update for camera trajectory + actor moveTo walk cycle
    useEffect(() => {
        const rt = runtimeRef.current;
        if (!rt.camera || !rt.freeCam || !rt.topCam || !rt.renderNow) return;
        const sample = sampleCameraAtTime(compiled.activeShot, playheadSec);
        rt.camera.fov = sample.fovDeg;
        rt.camera.updateProjectionMatrix();
        rt.camera.position.set(...sample.position);
        rt.camera.lookAt(...sample.target);
        rt.camera.rotation.z += (sample.rollDeg * Math.PI) / 180;
        rt.camera.updateMatrixWorld(true);

        const { theta, phi, radius, target } = orbitRef.current;
        const sinPhi = Math.sin(phi);
        rt.freeCam.position.set(
            target[0] + radius * sinPhi * Math.sin(theta),
            Math.max(0.25, target[1] + radius * Math.cos(phi)),
            target[2] + radius * sinPhi * Math.cos(theta),
        );
        rt.freeCam.lookAt(...target);
        rt.topCam.position.set(0, topZoomRef.current, 0.01);
        rt.topCam.lookAt(0, 0, 0);

        const activeCam = cameraView === "topdown" ? rt.topCam : cameraView === "free" ? rt.freeCam : rt.camera;
        const camArr: [number, number, number] = [activeCam.position.x, activeCam.position.y, activeCam.position.z];
        for (const actor of compiled.cast) {
            const mesh = rt.actorMeshes.get(actor.id);
            if (mesh) {
                applyActorFramePose(mesh, sampleActorAtTime(actor, playheadSec), camArr);
            }
        }
        rt.renderNow();
    }, [compiled, playheadSec, cameraView]);

    return (
        <div
            ref={hostRef}
            data-testid="director-v2-viewport"
            className="h-full w-full cursor-grab overflow-hidden rounded-[var(--r-lg)] bg-[#0b0f17] active:cursor-grabbing"
        />
    );
}
