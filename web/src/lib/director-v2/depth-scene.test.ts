import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";

import { normalizeGLBPropTransform } from "./depth-scene";

function buildBoxRoot(min: [number, number, number], max: [number, number, number], rootOffset?: [number, number, number]) {
    const w = max[0] - min[0];
    const h = max[1] - min[1];
    const d = max[2] - min[2];
    const geom = new THREE.BoxGeometry(w, h, d);
    geom.translate((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    const mesh = new THREE.Mesh(geom);
    const root = new THREE.Group();
    root.add(mesh);
    if (rootOffset) {
        root.position.set(...rootOffset);
    }
    return root;
}

function assertClose(actual: number, expected: number, eps = 1e-4) {
    assert.ok(Math.abs(actual - expected) <= eps, `expected ${actual} ≈ ${expected} (±${eps})`);
}

test("normalizeGLBPropTransform grounds and uniformly scales Seed3D 3.0 centered-origin low (~2m) and high (~0.98m) meshes identically", () => {
    const lowRoot = buildBoxRoot([-0.55, -1.0, -0.45], [0.55, 1.0, 0.45], [0.3, 0.8, -0.2]);
    normalizeGLBPropTransform(THREE, lowRoot, [1.2, 1.2, 1.2]);
    const lowBox = new THREE.Box3().setFromObject(lowRoot);
    const lowSize = new THREE.Vector3();
    const lowCenter = new THREE.Vector3();
    lowBox.getSize(lowSize);
    lowBox.getCenter(lowCenter);

    assertClose(lowBox.min.y, 0);
    assertClose(lowCenter.x, 0);
    assertClose(lowCenter.z, 0);
    assertClose(Math.max(lowSize.x, lowSize.y, lowSize.z), 1.2);

    const highRoot = buildBoxRoot([-0.27, -0.49, -0.22], [0.27, 0.49, 0.22]);
    normalizeGLBPropTransform(THREE, highRoot, [1.2, 1.2, 1.2]);
    const highBox = new THREE.Box3().setFromObject(highRoot);
    const highSize = new THREE.Vector3();
    const highCenter = new THREE.Vector3();
    highBox.getSize(highSize);
    highBox.getCenter(highCenter);

    assertClose(highBox.min.y, 0);
    assertClose(highCenter.x, 0);
    assertClose(highCenter.z, 0);
    assertClose(Math.max(highSize.x, highSize.y, highSize.z), 1.2);
    assertClose(highSize.y, lowSize.y, 1e-3);
});

test("normalizeGLBPropTransform grounds and normalizes bottom-grounded Hunyuan 3D 3.6 (~1.07m) meshes identically", () => {
    const hyRoot = buildBoxRoot([-0.3, 0, -0.25], [0.3, 1.07, 0.25]);
    normalizeGLBPropTransform(THREE, hyRoot, [1.2, 1.2, 1.2]);
    const hyBox = new THREE.Box3().setFromObject(hyRoot);
    const hySize = new THREE.Vector3();
    const hyCenter = new THREE.Vector3();
    hyBox.getSize(hySize);
    hyBox.getCenter(hyCenter);

    assertClose(hyBox.min.y, 0);
    assertClose(hyCenter.x, 0);
    assertClose(hyCenter.z, 0);
    assertClose(Math.max(hySize.x, hySize.y, hySize.z), 1.2);
});

test("normalizeGLBPropTransform safely handles empty groups, preserves non-uniform propScale, and is idempotent", () => {
    const emptyRoot = new THREE.Group();
    const emptyRes = normalizeGLBPropTransform(THREE, emptyRoot, [1.5, 1.5, 1.5]);
    assert.equal(emptyRes.scale, 1);
    assert.ok(Number.isFinite(emptyRoot.position.y));
    assertClose(emptyRoot.position.y, 0);

    // Non-uniform propScale preserves axis ratios and grounds min.y to 0.
    const cubeRoot = buildBoxRoot([-1, -1, -1], [1, 1, 1]);
    normalizeGLBPropTransform(THREE, cubeRoot, [2, 1, 0.5]);
    const scaledBox = new THREE.Box3().setFromObject(cubeRoot);
    const scaledSize = new THREE.Vector3();
    const scaledCenter = new THREE.Vector3();
    scaledBox.getSize(scaledSize);
    scaledBox.getCenter(scaledCenter);
    assertClose(scaledBox.min.y, 0);
    assertClose(scaledCenter.x, 0);
    assertClose(scaledCenter.z, 0);
    assertClose(scaledSize.x, 2);
    assertClose(scaledSize.y, 1);
    assertClose(scaledSize.z, 0.5);

    // Re-normalizing the same root is idempotent.
    normalizeGLBPropTransform(THREE, cubeRoot, [2, 1, 0.5]);
    const againBox = new THREE.Box3().setFromObject(cubeRoot);
    const againSize = new THREE.Vector3();
    againBox.getSize(againSize);
    assertClose(againBox.min.y, 0);
    assertClose(againSize.x, 2);
    assertClose(againSize.y, 1);
    assertClose(againSize.z, 0.5);

    // Invalid axes fall back to 1 safely.
    normalizeGLBPropTransform(THREE, cubeRoot, [0, Number.NaN, -1]);
    const fallbackBox = new THREE.Box3().setFromObject(cubeRoot);
    const fallbackSize = new THREE.Vector3();
    fallbackBox.getSize(fallbackSize);
    assertClose(fallbackBox.min.y, 0);
    assertClose(fallbackSize.x, 1);
    assertClose(fallbackSize.y, 1);
    assertClose(fallbackSize.z, 1);
});
