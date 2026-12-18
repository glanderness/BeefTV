import { sampleCameraAtTime } from "@/lib/director-v2/compiler";
import type { CompiledShot } from "@/lib/director-v2/types";

type ThreeModule = typeof import("three");

export type CameraRigGizmo = {
    group: import("three").Group;
    frustumLine: import("three").LineSegments;
    dispose: () => void;
};

export function createCameraRigGizmo(THREE: ThreeModule, isLight: boolean): CameraRigGizmo {
    const group = new THREE.Group();
    group.name = "director_camera_gizmo";

    const lineColor = isLight ? 0x18181b : 0xf4f4f5;
    const bodyColor = isLight ? 0x27272a : 0xe4e4e7;

    const bodyGeo = new THREE.BoxGeometry(0.24, 0.16, 0.3);
    const bodyMat = new THREE.MeshStandardMaterial({
        color: bodyColor,
        roughness: 0.45,
        metalness: 0.25,
    });
    const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
    bodyMesh.position.z = 0.16;
    group.add(bodyMesh);

    const lensGeo = new THREE.CylinderGeometry(0.065, 0.075, 0.11, 16);
    lensGeo.rotateX(Math.PI / 2);
    const lensMesh = new THREE.Mesh(lensGeo, bodyMat);
    lensMesh.position.z = -0.02;
    group.add(lensMesh);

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
    group.add(frustumLine);

    const dispose = () => {
        bodyGeo.dispose();
        lensGeo.dispose();
        bodyMat.dispose();
        frustumGeo.dispose();
        frustumMat.dispose();
    };

    return { group, frustumLine, dispose };
}

export function updateCameraRigGizmo(
    gizmo: CameraRigGizmo,
    camera: import("three").PerspectiveCamera,
    isLight: boolean,
) {
    gizmo.group.position.copy(camera.position);
    gizmo.group.quaternion.copy(camera.quaternion);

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
    mat.color.setHex(isLight ? 0x18181b : 0xf4f4f5);
    mat.opacity = isLight ? 0.55 : 0.42;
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
