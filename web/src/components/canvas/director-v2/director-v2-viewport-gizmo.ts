import { sampleCameraAtTime } from "@/lib/director-v2/compiler";
import type { CompiledShot, Vec3 } from "@/lib/director-v2/types";

type ThreeModule = typeof import("three");

export type CameraRigGizmo = {
    group: import("three").Group;
    bodyHandle: import("three").Mesh;
    bodyRing: import("three").Mesh;
    targetGroup: import("three").Group;
    targetHandle: import("three").Mesh;
    sightLine: import("three").Line;
    frustumLine: import("three").LineSegments;
    dispose: () => void;
};

export function disposeObjectSubtree(obj: import("three").Object3D | undefined) {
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

export function createCameraRigGizmo(THREE: ThreeModule, isLight: boolean): CameraRigGizmo {
    const group = new THREE.Group();
    group.name = "director_camera_gizmo";

    const lineColor = isLight ? 0x18181b : 0xf4f4f5;
    const bodyColor = isLight ? 0x2563eb : 0x60a5fa;
    const targetColor = isLight ? 0xd97706 : 0xfbbf24;

    const rigNode = new THREE.Group();
    rigNode.name = "director_camera_rig_node";
    group.add(rigNode);

    const bodyGeo = new THREE.BoxGeometry(0.28, 0.18, 0.34);
    const bodyMat = new THREE.MeshStandardMaterial({
        color: bodyColor,
        roughness: 0.35,
        metalness: 0.2,
    });
    const bodyHandle = new THREE.Mesh(bodyGeo, bodyMat);
    bodyHandle.name = "director_camera_handle";
    bodyHandle.position.z = 0.16;
    rigNode.add(bodyHandle);

    const lensGeo = new THREE.CylinderGeometry(0.07, 0.085, 0.12, 16);
    lensGeo.rotateX(Math.PI / 2);
    const lensMesh = new THREE.Mesh(lensGeo, bodyMat);
    lensMesh.name = "director_camera_handle";
    lensMesh.position.z = -0.02;
    rigNode.add(lensMesh);

    const bodyRingGeo = new THREE.RingGeometry(0.28, 0.36, 28);
    bodyRingGeo.rotateX(-Math.PI / 2);
    const bodyRingMat = new THREE.MeshBasicMaterial({
        color: bodyColor,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
    });
    const bodyRing = new THREE.Mesh(bodyRingGeo, bodyRingMat);
    bodyRing.name = "director_camera_handle";
    bodyRing.position.set(0, -0.08, 0.12);
    rigNode.add(bodyRing);

    // 8 line segments: 4 rays from origin + 4 far frame edges
    const positions = new Float32Array(8 * 2 * 3);
    const frustumGeo = new THREE.BufferGeometry();
    frustumGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const frustumMat = new THREE.LineBasicMaterial({
        color: lineColor,
        transparent: true,
        opacity: isLight ? 0.55 : 0.42,
    });
    const frustumLine = new THREE.LineSegments(frustumGeo, frustumMat);
    rigNode.add(frustumLine);

    // Draggable camera aim target reticle (placed in world space inside group)
    const targetGroup = new THREE.Group();
    targetGroup.name = "director_camera_target_group";
    const targetGeo = new THREE.SphereGeometry(0.14, 14, 14);
    const targetMat = new THREE.MeshBasicMaterial({
        color: targetColor,
        transparent: true,
        opacity: 0.92,
    });
    const targetHandle = new THREE.Mesh(targetGeo, targetMat);
    targetHandle.name = "director_camera_target_handle";
    targetGroup.add(targetHandle);

    const targetRingGeo = new THREE.RingGeometry(0.2, 0.27, 24);
    targetRingGeo.rotateX(-Math.PI / 2);
    const targetRingMat = new THREE.MeshBasicMaterial({
        color: targetColor,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
    });
    const targetRing = new THREE.Mesh(targetRingGeo, targetRingMat);
    targetRing.name = "director_camera_target_handle";
    targetGroup.add(targetRing);
    group.add(targetGroup);

    const sightPositions = new Float32Array(2 * 3);
    const sightGeo = new THREE.BufferGeometry();
    sightGeo.setAttribute("position", new THREE.BufferAttribute(sightPositions, 3));
    const sightMat = new THREE.LineBasicMaterial({
        color: targetColor,
        transparent: true,
        opacity: 0.45,
    });
    const sightLine = new THREE.Line(sightGeo, sightMat);
    group.add(sightLine);

    const dispose = () => {
        bodyGeo.dispose();
        lensGeo.dispose();
        bodyMat.dispose();
        bodyRingGeo.dispose();
        bodyRingMat.dispose();
        frustumGeo.dispose();
        frustumMat.dispose();
        targetGeo.dispose();
        targetMat.dispose();
        targetRingGeo.dispose();
        targetRingMat.dispose();
        sightGeo.dispose();
        sightMat.dispose();
    };

    return { group, bodyHandle, bodyRing, targetGroup, targetHandle, sightLine, frustumLine, dispose };
}

export function updateCameraRigGizmo(
    gizmo: CameraRigGizmo,
    camera: import("three").PerspectiveCamera,
    targetPos: Vec3,
    isLight: boolean,
    highlight?: { body?: boolean; target?: boolean },
) {
    const rigNode = gizmo.group.getObjectByName("director_camera_rig_node");
    if (rigNode) {
        rigNode.position.copy(camera.position);
        rigNode.quaternion.copy(camera.quaternion);
    }

    const depth = 1.65;
    const halfH = Math.tan(((camera.fov * Math.PI) / 180) * 0.5) * depth;
    const halfW = halfH * Math.max(0.5, camera.aspect || 16 / 9);
    const attr = gizmo.frustumLine.geometry.getAttribute("position") as import("three").BufferAttribute;
    const arr = attr.array as Float32Array;

    const corners: Array<[number, number, number]> = [
        [-halfW, halfH, -depth],
        [halfW, halfH, -depth],
        [halfW, -halfH, -depth],
        [-halfW, -halfH, -depth],
    ];

    let ptr = 0;
    const writeSeg = (a: [number, number, number], b: [number, number, number]) => {
        arr[ptr++] = a[0];
        arr[ptr++] = a[1];
        arr[ptr++] = a[2];
        arr[ptr++] = b[0];
        arr[ptr++] = b[1];
        arr[ptr++] = b[2];
    };

    for (let i = 0; i < 4; i++) {
        writeSeg([0, 0, 0], corners[i]);
    }
    for (let i = 0; i < 4; i++) {
        writeSeg(corners[i], corners[(i + 1) % 4]);
    }
    attr.needsUpdate = true;

    const mat = gizmo.frustumLine.material as import("three").LineBasicMaterial;
    mat.color.setHex(highlight?.body ? 0x60a5fa : isLight ? 0x18181b : 0xf4f4f5);
    mat.opacity = highlight?.body ? 0.85 : isLight ? 0.55 : 0.42;

    const bodyRingMat = gizmo.bodyRing.material as import("three").MeshBasicMaterial;
    bodyRingMat.opacity = highlight?.body ? 0.95 : 0.52;
    gizmo.bodyRing.scale.setScalar(highlight?.body ? 1.2 : 1.0);

    gizmo.targetGroup.position.set(targetPos[0], targetPos[1], targetPos[2]);
    gizmo.targetGroup.scale.setScalar(highlight?.target ? 1.28 : 1.0);

    const sightAttr = gizmo.sightLine.geometry.getAttribute("position") as import("three").BufferAttribute;
    const sArr = sightAttr.array as Float32Array;
    sArr[0] = camera.position.x;
    sArr[1] = camera.position.y;
    sArr[2] = camera.position.z;
    sArr[3] = targetPos[0];
    sArr[4] = targetPos[1];
    sArr[5] = targetPos[2];
    sightAttr.needsUpdate = true;
}

let scratchCamCenter: import("three").Vector3 | null = null;
let scratchTargetCenter: import("three").Vector3 | null = null;

export function hitCameraGizmoByRay(
    raycaster: import("three").Raycaster,
    gizmo: CameraRigGizmo,
    camPos: Vec3,
    targetPos: Vec3,
    THREE: ThreeModule,
): "camera_body" | "camera_target" | null {
    if (!gizmo.group.visible) return null;
    if (!scratchCamCenter) scratchCamCenter = new THREE.Vector3();
    if (!scratchTargetCenter) scratchTargetCenter = new THREE.Vector3();
    scratchCamCenter.set(camPos[0], camPos[1], camPos[2]);
    scratchTargetCenter.set(targetPos[0], targetPos[1], targetPos[2]);
    const camDistSq = raycaster.ray.distanceSqToPoint(scratchCamCenter);
    const targetDistSq = raycaster.ray.distanceSqToPoint(scratchTargetCenter);
    const hitCam = camDistSq <= 0.65 * 0.65;
    const hitTarget = targetDistSq <= 0.5 * 0.5;
    if (hitCam && hitTarget) {
        return camDistSq <= targetDistSq ? "camera_body" : "camera_target";
    }
    if (hitCam) return "camera_body";
    if (hitTarget) return "camera_target";
    return null;
}

export function createCameraMotionPath(
    THREE: ThreeModule,
    shot: CompiledShot,
    isLight: boolean,
): { group: import("three").Group; dispose: () => void } {
    const group = new THREE.Group();
    group.name = "director_camera_motion_path";

    const dur = Math.max(1, shot.durationSec || 5);
    const steps = 24;
    const pts: import("three").Vector3[] = [];
    for (let i = 0; i <= steps; i++) {
        const t = (i / steps) * dur;
        const sample = sampleCameraAtTime(shot, t);
        pts.push(new THREE.Vector3(...sample.position));
    }

    const start = pts[0];
    const end = pts[pts.length - 1];
    let totalLen = 0;
    for (let i = 1; i < pts.length; i++) {
        totalLen += pts[i].distanceTo(pts[i - 1]);
    }
    if (totalLen < 0.08) {
        return { group, dispose: () => {} };
    }

    const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const lineMat = new THREE.LineBasicMaterial({
        color: isLight ? 0x3f3f46 : 0xe4e4e7,
        transparent: true,
        opacity: isLight ? 0.52 : 0.38,
    });
    const line = new THREE.Line(lineGeo, lineMat);
    group.add(line);

    const startGeo = new THREE.SphereGeometry(0.055, 10, 10);
    const startMat = new THREE.MeshBasicMaterial({ color: 0x34d399 });
    const startDot = new THREE.Mesh(startGeo, startMat);
    startDot.position.copy(start);
    group.add(startDot);

    const endGeo = new THREE.SphereGeometry(0.055, 10, 10);
    const endMat = new THREE.MeshBasicMaterial({ color: isLight ? 0x18181b : 0xfafafa });
    const endDot = new THREE.Mesh(endGeo, endMat);
    endDot.position.copy(end);
    group.add(endDot);

    const dispose = () => {
        lineGeo.dispose();
        lineMat.dispose();
        startGeo.dispose();
        startMat.dispose();
        endGeo.dispose();
        endMat.dispose();
    };

    return { group, dispose };
}
