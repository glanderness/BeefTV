import { sampleCameraAtTime } from "@/lib/director-v2/compiler";
import type { CameraOverride, CompiledStage, Vec3 } from "@/lib/director-v2/types";
import { hitCameraGizmoByRay, type CameraRigGizmo } from "./director-v2-viewport-gizmo";

export type CameraPose = {
    pos: Vec3;
    target: Vec3;
    fov: number;
    rollDeg: number;
};

export type ViewportDragState = {
    actorId: string | null;
    propId: string | null;
    cameraDrag: "camera_body" | "camera_target" | null;
    orbiting: boolean;
    lastX: number;
    lastY: number;
    planeY: number;
    offsetX: number;
    offsetZ: number;
    frozenPose: CameraPose | null;
    camSnapshot: { basePos: Vec3; baseTarget: Vec3; moveDeltaPos: Vec3; moveDeltaTarget: Vec3 } | null;
};

export function createInitialDragState(): ViewportDragState {
    return {
        actorId: null,
        propId: null,
        cameraDrag: null,
        orbiting: false,
        lastX: 0,
        lastY: 0,
        planeY: 0,
        offsetX: 0,
        offsetZ: 0,
        frozenPose: null,
        camSnapshot: null,
    };
}

type BindViewportInteractionParams = {
    THREE: typeof import("three");
    dom: HTMLCanvasElement;
    renderCam: import("three").PerspectiveCamera;
    camGizmo: CameraRigGizmo;
    actorMeshes: Map<string, import("three").Object3D>;
    getStageGroup?: () => import("three").Object3D | undefined;
    dragRef: { current: ViewportDragState };
    hoveredActorIdRef: { current: string | null };
    hoveredGizmoRef: { current: "camera_body" | "camera_target" | null };
    orbitRef: { current: { theta: number; phi: number; radius: number; target: Vec3 } };
    topZoomRef: { current: number };
    transitionRef: { current: { current: CameraPose | null } };
    latestRef: {
        current: {
            compiled: CompiledStage;
            cameraView: "camera" | "free" | "topdown";
            playheadSec: number;
            readOnly: boolean;
            onSelectActor: (actorId: string | null) => void;
            onMoveActor: (actorId: string, pos: Vec3) => void;
            onSelectProp?: (propId: string | null) => void;
            onMoveProp?: (propId: string, pos: Vec3) => void;
            onOverrideCamera?: (override: CameraOverride) => void;
        };
    };
    computeTargetPose: () => CameraPose;
    renderFrame: (pose: CameraPose) => void;
    applyAndRender: (options?: { animate?: boolean }) => void;
    captureKeyframes: () => void;
    setHoveringActor: (hovering: boolean) => void;
    setDraggingActor: (dragging: boolean) => void;
};

/**
 * Attaches pointer, drag, orbit, and wheel listeners for the 3D Director Stage viewport:
 * - Actor XZ drag (all views)
 * - Direct camera body & target reticle drag (环绕 / 俯视 views)
 * - Free-view orbit & topdown zoom
 */
export function bindDirectorViewportInteraction(params: BindViewportInteractionParams): () => void {
    const {
        THREE,
        dom,
        renderCam,
        camGizmo,
        actorMeshes,
        getStageGroup,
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
    } = params;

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
        const rect = dom.getBoundingClientRect();
        pointer.x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
        pointer.y = -((ev.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    };

    const hitActorAt = (ev: PointerEvent): { actorId: string; point: import("three").Vector3 } | null => {
        toNdc(ev);
        renderCam.updateMatrixWorld(true);
        raycaster.setFromCamera(pointer, renderCam);
        const hits = raycaster.intersectObjects([...actorMeshes.values()], true);
        if (hits.length > 0) {
            let obj: import("three").Object3D | null = hits[0].object;
            while (obj && !obj.name.startsWith("actor:")) obj = obj.parent;
            if (obj?.name.startsWith("actor:")) {
                return { actorId: obj.name.slice(6), point: hits[0].point.clone() };
            }
        }
        let bestId: string | null = null;
        let bestDistSq = 0.44 * 0.44;
        let bestPt: import("three").Vector3 | null = null;
        for (const actor of latestRef.current.compiled.cast) {
            const mesh = actorMeshes.get(actor.id);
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

    const hitCustomPropAt = (ev: PointerEvent): { propId: string; obj: import("three").Object3D; point: import("three").Vector3 } | null => {
        const stageGroup = getStageGroup?.();
        if (!stageGroup) return null;
        const propRoots: import("three").Object3D[] = [];
        const propRootIds = new Map<import("three").Object3D, string>();
        for (const p of latestRef.current.compiled.spec.props) {
            if (!p.glbResourceId) continue;
            const obj = stageGroup.getObjectByName(`prop:${p.id}`);
            if (obj) {
                propRoots.push(obj);
                propRootIds.set(obj, p.id);
            }
        }
        if (propRoots.length === 0) return null;
        toNdc(ev);
        renderCam.updateMatrixWorld(true);
        raycaster.setFromCamera(pointer, renderCam);
        const hits = raycaster.intersectObjects(propRoots, true);
        if (hits.length === 0) return null;
        let obj: import("three").Object3D | null = hits[0].object;
        while (obj && !propRootIds.has(obj)) obj = obj.parent;
        const propId = obj ? propRootIds.get(obj) : undefined;
        if (obj && propId) {
            return { propId, obj, point: hits[0].point.clone() };
        }
        return null;
    };

    const onPointerDown = (ev: PointerEvent) => {
        if (ev.button === 2 || ev.button === 1) {
            dragRef.current = {
                ...createInitialDragState(),
                orbiting: true,
                lastX: ev.clientX,
                lastY: ev.clientY,
            };
            dom.setPointerCapture(ev.pointerId);
            return;
        }
        if (latestRef.current.cameraView !== "camera" && !latestRef.current.readOnly && latestRef.current.onOverrideCamera) {
            toNdc(ev);
            renderCam.updateMatrixWorld(true);
            raycaster.setFromCamera(pointer, renderCam);
            const activeShot = latestRef.current.compiled.activeShot;
            const shotSample = sampleCameraAtTime(activeShot, latestRef.current.playheadSec);
            const baseSample = sampleCameraAtTime(activeShot, 0);
            const gizmoHit = hitCameraGizmoByRay(raycaster, camGizmo, shotSample.position, shotSample.target, THREE);
            if (gizmoHit) {
                ev.stopPropagation();
                const anchor = gizmoHit === "camera_body" ? shotSample.position : shotSample.target;
                dragPlane.constant = -anchor[1];
                let offsetX = 0;
                let offsetZ = 0;
                if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
                    offsetX = anchor[0] - intersectPt.x;
                    offsetZ = anchor[2] - intersectPt.z;
                }
                const frozenPose = transitionRef.current.current ? { ...transitionRef.current.current } : computeTargetPose();
                dragRef.current = {
                    ...createInitialDragState(),
                    cameraDrag: gizmoHit,
                    lastX: ev.clientX,
                    lastY: ev.clientY,
                    planeY: anchor[1],
                    offsetX,
                    offsetZ,
                    frozenPose,
                    camSnapshot: {
                        basePos: [...baseSample.position] as Vec3,
                        baseTarget: [...baseSample.target] as Vec3,
                        moveDeltaPos: [
                            shotSample.position[0] - baseSample.position[0],
                            shotSample.position[1] - baseSample.position[1],
                            shotSample.position[2] - baseSample.position[2],
                        ],
                        moveDeltaTarget: [
                            shotSample.target[0] - baseSample.target[0],
                            shotSample.target[1] - baseSample.target[1],
                            shotSample.target[2] - baseSample.target[2],
                        ],
                    },
                };
                setDraggingActor(true);
                dom.setPointerCapture(ev.pointerId);
                return;
            }
        }
        const hit = hitActorAt(ev);
        if (hit) {
            ev.stopPropagation();
            latestRef.current.onSelectActor(hit.actorId);
            if (!latestRef.current.readOnly) {
                const mesh = actorMeshes.get(hit.actorId);
                const actor = latestRef.current.compiled.cast.find((c) => c.id === hit.actorId);
                const ax = mesh ? mesh.position.x : actor?.position[0] ?? hit.point.x;
                const az = mesh ? mesh.position.z : actor?.position[2] ?? hit.point.z;
                const frozenPose = transitionRef.current.current ? { ...transitionRef.current.current } : computeTargetPose();
                dragRef.current = {
                    ...createInitialDragState(),
                    actorId: hit.actorId,
                    lastX: ev.clientX,
                    lastY: ev.clientY,
                    planeY: Math.max(0, hit.point.y),
                    offsetX: ax - hit.point.x,
                    offsetZ: az - hit.point.z,
                    frozenPose,
                };
                setDraggingActor(true);
                dom.setPointerCapture(ev.pointerId);
            }
        } else {
            const propHit = hitCustomPropAt(ev);
            if (propHit && latestRef.current.onMoveProp) {
                ev.stopPropagation();
                latestRef.current.onSelectActor(null);
                latestRef.current.onSelectProp?.(propHit.propId);
                if (!latestRef.current.readOnly) {
                    const frozenPose = transitionRef.current.current ? { ...transitionRef.current.current } : computeTargetPose();
                    dragRef.current = {
                        ...createInitialDragState(),
                        propId: propHit.propId,
                        lastX: ev.clientX,
                        lastY: ev.clientY,
                        planeY: Math.max(0, propHit.point.y),
                        offsetX: propHit.obj.position.x - propHit.point.x,
                        offsetZ: propHit.obj.position.z - propHit.point.z,
                        frozenPose,
                    };
                    setDraggingActor(true);
                    dom.setPointerCapture(ev.pointerId);
                }
                return;
            }
            const isFree = latestRef.current.cameraView === "free";
            dragRef.current = {
                ...createInitialDragState(),
                orbiting: isFree,
                lastX: ev.clientX,
                lastY: ev.clientY,
            };
            latestRef.current.onSelectActor(null);
            if (isFree) dom.setPointerCapture(ev.pointerId);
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
        if (dragRef.current.cameraDrag && dragRef.current.camSnapshot && !latestRef.current.readOnly && latestRef.current.onOverrideCamera) {
            toNdc(ev);
            renderCam.updateMatrixWorld(true);
            raycaster.setFromCamera(pointer, renderCam);
            dragPlane.constant = -dragRef.current.planeY;
            if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
                const snap = dragRef.current.camSnapshot;
                const worldX = intersectPt.x + dragRef.current.offsetX;
                const worldZ = intersectPt.z + dragRef.current.offsetZ;
                const nextOverride: CameraOverride =
                    dragRef.current.cameraDrag === "camera_body"
                        ? {
                              position: [
                                  Math.max(-12, Math.min(12, +(worldX - snap.moveDeltaPos[0]).toFixed(2))),
                                  snap.basePos[1],
                                  Math.max(-12, Math.min(12, +(worldZ - snap.moveDeltaPos[2]).toFixed(2))),
                              ],
                              target: [...snap.baseTarget] as Vec3,
                          }
                        : {
                              position: [...snap.basePos] as Vec3,
                              target: [
                                  Math.max(-12, Math.min(12, +(worldX - snap.moveDeltaTarget[0]).toFixed(2))),
                                  snap.baseTarget[1],
                                  Math.max(-12, Math.min(12, +(worldZ - snap.moveDeltaTarget[2]).toFixed(2))),
                              ],
                          };
                dragRef.current.camSnapshot = {
                    ...snap,
                    basePos: nextOverride.position,
                    baseTarget: nextOverride.target,
                };
                latestRef.current.onOverrideCamera(nextOverride);
            }
            return;
        }
        if (dragRef.current.propId && !latestRef.current.readOnly && latestRef.current.onMoveProp) {
            const propId = dragRef.current.propId;
            const propObj = getStageGroup?.()?.getObjectByName(`prop:${propId}`);
            const curProp = latestRef.current.compiled.spec.props.find((p) => p.id === propId);
            const curX = propObj ? propObj.position.x : curProp?.position[0] ?? 0;
            const curY = curProp?.position[1] ?? 0;
            const curZ = propObj ? propObj.position.z : curProp?.position[2] ?? 0;

            toNdc(ev);
            renderCam.updateMatrixWorld(true);
            raycaster.setFromCamera(pointer, renderCam);
            dragPlane.constant = -dragRef.current.planeY;

            let rawX: number | null = null;
            let rawZ: number | null = null;
            if (raycaster.ray.intersectPlane(dragPlane, intersectPt) && intersectPt.distanceTo(renderCam.position) < 28) {
                rawX = intersectPt.x + dragRef.current.offsetX;
                rawZ = intersectPt.z + dragRef.current.offsetZ;
            }
            if (rawX === null || rawZ === null) {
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
            const clampedX = Math.max(-10, Math.min(10, +rawX.toFixed(2)));
            const clampedZ = Math.max(-10, Math.min(10, +rawZ.toFixed(2)));
            if (propObj) {
                propObj.position.x = clampedX;
                propObj.position.z = clampedZ;
            }
            if (dragRef.current.frozenPose) renderFrame(dragRef.current.frozenPose);
            latestRef.current.onMoveProp(propId, [clampedX, curY, clampedZ]);
            return;
        }
        if (dragRef.current.actorId && !latestRef.current.readOnly) {
            const actorId = dragRef.current.actorId;
            const mesh = actorMeshes.get(actorId);
            const curActor = latestRef.current.compiled.cast.find((c) => c.id === actorId);
            const curX = mesh ? mesh.position.x : curActor?.position[0] ?? 0;
            const curZ = mesh ? mesh.position.z : curActor?.position[2] ?? 0;

            toNdc(ev);
            renderCam.updateMatrixWorld(true);
            raycaster.setFromCamera(pointer, renderCam);
            dragPlane.constant = -dragRef.current.planeY;

            let rawX: number | null = null;
            let rawZ: number | null = null;
            if (raycaster.ray.intersectPlane(dragPlane, intersectPt) && intersectPt.distanceTo(renderCam.position) < 28) {
                rawX = intersectPt.x + dragRef.current.offsetX;
                rawZ = intersectPt.z + dragRef.current.offsetZ;
            }
            if (rawX === null || rawZ === null) {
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
            if (dragRef.current.frozenPose) renderFrame(dragRef.current.frozenPose);
            latestRef.current.onMoveActor(actorId, [clampedX, 0, clampedZ]);
            return;
        }
        if (latestRef.current.cameraView !== "camera" && !latestRef.current.readOnly && latestRef.current.onOverrideCamera) {
            toNdc(ev);
            renderCam.updateMatrixWorld(true);
            raycaster.setFromCamera(pointer, renderCam);
            const shotSample = sampleCameraAtTime(latestRef.current.compiled.activeShot, latestRef.current.playheadSec);
            const nextGizmo = hitCameraGizmoByRay(raycaster, camGizmo, shotSample.position, shotSample.target, THREE);
            if (hoveredGizmoRef.current !== nextGizmo) {
                hoveredGizmoRef.current = nextGizmo;
                if (nextGizmo) {
                    hoveredActorIdRef.current = null;
                    setHoveringActor(true);
                    applyAndRender({ animate: false });
                    return;
                }
            } else if (nextGizmo) {
                return;
            }
        } else if (hoveredGizmoRef.current) {
            hoveredGizmoRef.current = null;
        }
        const hovered = hitActorAt(ev);
        const nextHoverId = hovered?.actorId ?? null;
        const hoveringProp = !nextHoverId && !latestRef.current.readOnly && Boolean(latestRef.current.onMoveProp && hitCustomPropAt(ev));
        if (hoveredActorIdRef.current !== nextHoverId) {
            hoveredActorIdRef.current = nextHoverId;
            setHoveringActor(Boolean(nextHoverId || hoveringProp || hoveredGizmoRef.current));
            applyAndRender({ animate: false });
        } else if (!nextHoverId && !hoveredGizmoRef.current) {
            setHoveringActor(hoveringProp);
        }
    };

    const onPointerUp = (ev: PointerEvent) => {
        const wasDraggingActor = Boolean(dragRef.current.actorId);
        const wasDraggingProp = Boolean(dragRef.current.propId);
        const wasDraggingCam = Boolean(dragRef.current.cameraDrag);
        if ((wasDraggingActor || wasDraggingProp || wasDraggingCam || dragRef.current.orbiting) && dom.hasPointerCapture(ev.pointerId)) {
            dom.releasePointerCapture(ev.pointerId);
        }
        dragRef.current = createInitialDragState();
        if (wasDraggingActor || wasDraggingProp || wasDraggingCam) {
            setDraggingActor(false);
            applyAndRender({ animate: wasDraggingActor });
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

    dom.addEventListener("pointerdown", onPointerDown);
    dom.addEventListener("pointermove", onPointerMove);
    dom.addEventListener("pointerup", onPointerUp);
    dom.addEventListener("pointercancel", onPointerUp);
    dom.addEventListener("wheel", onWheel, { passive: false });
    dom.addEventListener("contextmenu", onContextMenu);
    return () => {
        dom.removeEventListener("pointerdown", onPointerDown);
        dom.removeEventListener("pointermove", onPointerMove);
        dom.removeEventListener("pointerup", onPointerUp);
        dom.removeEventListener("pointercancel", onPointerUp);
        dom.removeEventListener("wheel", onWheel);
        dom.removeEventListener("contextmenu", onContextMenu);
    };
}
