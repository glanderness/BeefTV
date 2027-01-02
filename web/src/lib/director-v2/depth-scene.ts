import {
    getResourceBlob,
    isResourceUrl,
    ownedResourceIdFromMediaRef,
    renderableMediaUrl,
    resourceFileUrl,
    resourceStorageKey,
} from "@/services/api/resources";
import type { DirectorStageSpec, StageProp } from "./types";

type ThreeModule = typeof import("three");

export type DirectorViewMode = "scene_plus_clay" | "clay_only" | "depth_view";

export type DecodedDepthField = {
    width: number;
    height: number;
    depthM: Float32Array;
    skyMask: Uint8Array;
};

export function decodeDA3MetricRGBA16(rgba: Uint8ClampedArray, width: number, height: number, minM = 0.2, maxM = 80.0): DecodedDepthField {
    const count = width * height;
    const depthM = new Float32Array(count);
    const skyMask = new Uint8Array(count);
    const logSpan = Math.log(Math.max(1.01, maxM / Math.max(0.05, minM)));
    for (let i = 0; i < count; i++) {
        const off = i * 4;
        const q = (rgba[off] << 8) | rgba[off + 1];
        depthM[i] = minM * Math.exp((q / 65535) * logSpan);
        skyMask[i] = rgba[off + 2] >= 128 ? 1 : 0;
    }
    return { width, height, depthM, skyMask };
}

export function decodeGrayDepth8(rgba: Uint8ClampedArray, width: number, height: number): DecodedDepthField {
    const count = width * height;
    const depthM = new Float32Array(count);
    const skyMask = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
        // local depth captures near=255, far=0
        const gray = rgba[i * 4];
        const tFar = 1 - gray / 255;
        depthM[i] = 1.6 + tFar * 18.0;
        skyMask[i] = gray <= 8 ? 1 : 0;
    }
    return { width, height, depthM, skyMask };
}

async function fetchProtectedBlobUrl(rawUrl: string): Promise<{ url: string; revoke?: () => void }> {
    const trimmed = rawUrl?.trim() || "";
    if (!trimmed || trimmed.startsWith("blob:") || trimmed.startsWith("data:")) {
        return { url: trimmed };
    }
    const resolved = renderableMediaUrl(trimmed) || trimmed;
    if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
        const resourceId = ownedResourceIdFromMediaRef(undefined, trimmed);
        if (resourceId) {
            try {
                const blob = await getResourceBlob(resourceStorageKey(resourceId));
                if (blob && blob.size > 0) {
                    const objUrl = URL.createObjectURL(blob);
                    return { url: objUrl, revoke: () => URL.revokeObjectURL(objUrl) };
                }
            } catch {
                // Fall through to credentialed fetch / direct URL fallback
            }
        }
        if (typeof fetch === "function" && (isResourceUrl(trimmed) || trimmed.startsWith("/api/resources/"))) {
            try {
                const resp = await fetch(trimmed, { credentials: "same-origin" });
                if (resp.ok) {
                    const blob = await resp.blob();
                    const objUrl = URL.createObjectURL(blob);
                    return { url: objUrl, revoke: () => URL.revokeObjectURL(objUrl) };
                }
            } catch {
                // Fall back to direct URL if fetch fails
            }
        }
    }
    return { url: resolved };
}

export async function loadImagePixels(url: string, maxSide = 280): Promise<{ rgba: Uint8ClampedArray; width: number; height: number } | null> {
    if (!url) return null;
    const loaded = await fetchProtectedBlobUrl(url);
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        const cleanup = () => {
            loaded.revoke?.();
        };
        img.onload = () => {
            try {
                const scale = Math.max(img.naturalWidth, img.naturalHeight) > maxSide
                    ? maxSide / Math.max(img.naturalWidth, img.naturalHeight)
                    : 1;
                const w = Math.max(2, Math.round(img.naturalWidth * scale));
                const h = Math.max(2, Math.round(img.naturalHeight * scale));
                const canvas = document.createElement("canvas");
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext("2d");
                if (!ctx) {
                    resolve(null);
                    return;
                }
                ctx.drawImage(img, 0, 0, w, h);
                resolve({ rgba: ctx.getImageData(0, 0, w, h).data, width: w, height: h });
            } finally {
                cleanup();
            }
        };
        img.onerror = () => {
            cleanup();
            resolve(null);
        };
        img.src = loaded.url;
    });
}

function propColorHex(prop: StageProp): number | null {
    if (prop.color) {
        const parsed = Number.parseInt(prop.color.replace(/^#/, ""), 16);
        if (Number.isFinite(parsed)) return parsed;
    }
    switch (prop.preset) {
        case "road":
            return 0x4b5563;
        case "crosswalk":
        case "road_dash":
            return 0xf1f5f9;
        case "building":
            return 0xb8c2ce;
        case "car":
            return 0xfacc15;
        case "tree":
            return 0x4ade80;
        case "streetlight":
            return 0xfef08a;
        default:
            return null;
    }
}

function buildPropGeometry(THREE: ThreeModule, prop: StageProp, sx: number, sy: number, sz: number): import("three").BufferGeometry {
    switch (prop.shape) {
        case "cylinder":
            return new THREE.CylinderGeometry(sx * 0.5, sx * 0.5, sy, 20);
        case "sphere": {
            const g = new THREE.SphereGeometry(0.5, 20, 14);
            g.scale(sx, sy, sz);
            return g;
        }
        case "cone":
            return new THREE.ConeGeometry(sx * 0.5, sy, 20);
        case "plane": {
            const g = new THREE.PlaneGeometry(sx, sz);
            g.rotateX(-Math.PI / 2);
            return g;
        }
        default:
            return new THREE.BoxGeometry(sx, sy, sz);
    }
}

function buildPropMesh(THREE: ThreeModule, prop: StageProp, fallbackMat: import("three").Material, enableShadows = false) {
    const [sx, sy, sz] = prop.scale && prop.scale[0] > 0 ? prop.scale : [1, 1, 1];
    const geo = buildPropGeometry(THREE, prop, sx, sy, sz);
    const hex = propColorHex(prop);
    const mat = hex !== null || (prop.opacity !== undefined && prop.opacity < 1)
        ? new THREE.MeshStandardMaterial({
              color: hex ?? 0x64748b,
              roughness: prop.preset === "road" ? 0.95 : 0.82,
              metalness: prop.preset === "car" ? 0.22 : 0.03,
              transparent: prop.opacity !== undefined && prop.opacity < 1,
              opacity: prop.opacity ?? 1,
          })
        : fallbackMat;
    const mesh = new THREE.Mesh(geo, mat);
    const yBase = Math.max(0, prop.position[1]);
    mesh.position.set(prop.position[0], prop.shape === "plane" ? yBase + 0.01 : yBase + sy * 0.5, prop.position[2]);
    mesh.rotation.y = ((prop.rotationY || 0) * Math.PI) / 180;
    mesh.name = `prop:${prop.id}`;
    if (enableShadows) {
        mesh.castShadow = prop.shape !== "plane" && prop.preset !== "road" && prop.preset !== "crosswalk";
        mesh.receiveShadow = true;
    }
    return mesh;
}

/**
 * Normalizes any imported 3D GLB prop (e.g. centered-origin Seed3D 3.0 with
 * tier-dependent scale ~0.98m–2.0m, or bottom-grounded Hunyuan 3D 3.6 ~1.07m)
 * so its largest dimension matches targetMax, X/Z are centered at 0, and its
 * lowest point sits flush on y = 0 regardless of initial scene root transforms.
 */
export function normalizeGLBPropTransform(
    THREE: ThreeModule,
    root: import("three").Object3D,
    propScale?: [number, number, number],
): { scale: number; size: import("three").Vector3 } {
    root.position.set(0, 0, 0);
    root.scale.set(1, 1, 1);
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const size = new THREE.Vector3();
    if (box.isEmpty() || !Number.isFinite(box.min.y)) {
        return { scale: 1, size };
    }
    box.getSize(size);
    const center = new THREE.Vector3();
    box.getCenter(center);
    const maxDim = Math.max(size.x, size.y, size.z, 1e-4);
    const sx = propScale && Number.isFinite(propScale[0]) && propScale[0] > 0 ? propScale[0] : 1;
    const sy = propScale && Number.isFinite(propScale[1]) && propScale[1] > 0 ? propScale[1] : 1;
    const sz = propScale && Number.isFinite(propScale[2]) && propScale[2] > 0 ? propScale[2] : 1;
    const base = 1 / maxDim;
    const scaleX = base * sx;
    const scaleY = base * sy;
    const scaleZ = base * sz;
    root.scale.set(scaleX, scaleY, scaleZ);
    root.position.set(-center.x * scaleX, -box.min.y * scaleY, -center.z * scaleZ);
    root.updateMatrixWorld(true);
    return { scale: Math.max(scaleX, scaleY, scaleZ), size };
}

async function loadGLBPropGroup(THREE: ThreeModule, prop: StageProp, enableShadows = false): Promise<import("three").Object3D | null> {
    if (!prop.glbResourceId) return null;
    let revoke: (() => void) | undefined;
    try {
        const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
        const loader = new GLTFLoader();
        const loaded = await fetchProtectedBlobUrl(resourceFileUrl(prop.glbResourceId));
        revoke = loaded.revoke;
        const gltf = await loader.loadAsync(loaded.url);
        const root = gltf.scene || gltf.scenes?.[0];
        if (!root) return null;
        normalizeGLBPropTransform(THREE, root, [1, 1, 1]);
        const holder = new THREE.Group();
        holder.add(root);
        const sx = prop.scale && Number.isFinite(prop.scale[0]) && prop.scale[0] > 0 ? prop.scale[0] : 1;
        const sy = prop.scale && Number.isFinite(prop.scale[1]) && prop.scale[1] > 0 ? prop.scale[1] : 1;
        const sz = prop.scale && Number.isFinite(prop.scale[2]) && prop.scale[2] > 0 ? prop.scale[2] : 1;
        holder.scale.set(sx, sy, sz);
        holder.position.set(prop.position[0], Math.max(0, prop.position[1]), prop.position[2]);
        holder.rotation.y = ((prop.rotationY || 0) * Math.PI) / 180;
        holder.name = `prop:${prop.id}`;
        holder.userData.isGlbPropHolder = true;
        if (enableShadows) {
            holder.traverse((child) => {
                const mesh = child as import("three").Mesh;
                if (mesh.isMesh) {
                    mesh.castShadow = true;
                    mesh.receiveShadow = true;
                }
            });
        }
        return holder;
    } catch {
        return null;
    } finally {
        revoke?.();
    }
}

/**
 * Builds edge-culled, silhouette-eroded, island-filtered triangle indices from a
 * decoded depth field (MoGe / GEN3C-style flying-pixel removal) so single-view
 * reconstructed meshes stay clean around sharp depth discontinuities.
 */
export function buildCleanDepthMeshIndices(
    field: DecodedDepthField,
    options?: { maxEdgeRatio?: number; minComponentFraction?: number },
): number[] {
    const { width: w, height: h, depthM, skyMask } = field;
    if (!(w >= 2 && h >= 2) || depthM.length < w * h || skyMask.length < w * h) return [];
    const maxEdgeRatio = options?.maxEdgeRatio ?? 1.06;
    const minComponentFraction = options?.minComponentFraction ?? 0.008;
    const isInvalidDepth = (v: number) => !Number.isFinite(v) || v <= 0.05;
    const qW = w - 1;
    const qH = h - 1;
    const qCount = qW * qH;

    // 1. Mark vertices adjacent to sky, invalid depth, or sharp depth discontinuities (1-ring silhouette erosion).
    const boundaryMask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const idx = y * w + x;
            const d = depthM[idx];
            if (skyMask[idx] || isInvalidDepth(d)) {
                boundaryMask[idx] = 1;
                continue;
            }
            let isBoundary = false;
            if (x > 0) {
                const n = idx - 1;
                const dn = depthM[n];
                if (skyMask[n] || isInvalidDepth(dn) || Math.max(d, dn) / Math.max(0.1, Math.min(d, dn)) >= maxEdgeRatio) {
                    isBoundary = true;
                }
            }
            if (!isBoundary && x + 1 < w) {
                const n = idx + 1;
                const dn = depthM[n];
                if (skyMask[n] || isInvalidDepth(dn) || Math.max(d, dn) / Math.max(0.1, Math.min(d, dn)) >= maxEdgeRatio) {
                    isBoundary = true;
                }
            }
            if (!isBoundary && y > 0) {
                const n = idx - w;
                const dn = depthM[n];
                if (skyMask[n] || isInvalidDepth(dn) || Math.max(d, dn) / Math.max(0.1, Math.min(d, dn)) >= maxEdgeRatio) {
                    isBoundary = true;
                }
            }
            if (!isBoundary && y + 1 < h) {
                const n = idx + w;
                const dn = depthM[n];
                if (skyMask[n] || isInvalidDepth(dn) || Math.max(d, dn) / Math.max(0.1, Math.min(d, dn)) >= maxEdgeRatio) {
                    isBoundary = true;
                }
            }
            if (isBoundary) boundaryMask[idx] = 1;
        }
    }

    // 2. Build eroded quad mask (with fallback to raw edge-ratio mask if erosion leaves too little on tiny grids).
    const rawQuad = new Uint8Array(qCount);
    const validQuad = new Uint8Array(qCount);
    let rawCount = 0;
    let erodedCount = 0;
    for (let y = 0; y < qH; y++) {
        for (let x = 0; x < qW; x++) {
            const a = y * w + x;
            const b = a + 1;
            const c = a + w;
            const d = c + 1;
            if (skyMask[a] + skyMask[b] + skyMask[c] + skyMask[d] > 0) continue;
            const da = depthM[a];
            const db = depthM[b];
            const dc = depthM[c];
            const dd = depthM[d];
            if (isInvalidDepth(da) || isInvalidDepth(db) || isInvalidDepth(dc) || isInvalidDepth(dd)) continue;
            const maxD = Math.max(da, db, dc, dd);
            const minD = Math.max(0.1, Math.min(da, db, dc, dd));
            if (maxD / minD >= maxEdgeRatio) continue;
            const qi = y * qW + x;
            rawQuad[qi] = 1;
            rawCount += 1;
            if (boundaryMask[a] + boundaryMask[b] + boundaryMask[c] + boundaryMask[d] === 0) {
                validQuad[qi] = 1;
                erodedCount += 1;
            }
        }
    }

    const activeQuad = rawCount > 0 && erodedCount >= Math.max(1, Math.floor(rawCount * 0.1)) ? validQuad : rawQuad;
    const totalActive = activeQuad === validQuad ? erodedCount : rawCount;

    // 3. Cull tiny detached floating-pixel islands via 4-neighbor BFS while preserving at least the largest surface.
    if (totalActive >= 64 && minComponentFraction > 0) {
        const minIslandQuads = Math.max(8, Math.floor(totalActive * minComponentFraction));
        const visited = new Uint8Array(qCount);
        const queue = new Int32Array(qCount);
        let keptAny = false;
        let largestStart = -1;
        let largestLen = 0;
        let largestCells: Int32Array | null = null;
        for (let start = 0; start < qCount; start++) {
            if (!activeQuad[start] || visited[start]) continue;
            let qHead = 0;
            let qTail = 0;
            visited[start] = 1;
            queue[qTail++] = start;
            while (qHead < qTail) {
                const cur = queue[qHead++];
                const cx = cur % qW;
                const cy = (cur - cx) / qW;
                if (cx > 0) {
                    const nb = cur - 1;
                    if (activeQuad[nb] && !visited[nb]) {
                        visited[nb] = 1;
                        queue[qTail++] = nb;
                    }
                }
                if (cx + 1 < qW) {
                    const nb = cur + 1;
                    if (activeQuad[nb] && !visited[nb]) {
                        visited[nb] = 1;
                        queue[qTail++] = nb;
                    }
                }
                if (cy > 0) {
                    const nb = cur - qW;
                    if (activeQuad[nb] && !visited[nb]) {
                        visited[nb] = 1;
                        queue[qTail++] = nb;
                    }
                }
                if (cy + 1 < qH) {
                    const nb = cur + qW;
                    if (activeQuad[nb] && !visited[nb]) {
                        visited[nb] = 1;
                        queue[qTail++] = nb;
                    }
                }
            }
            if (qTail < minIslandQuads) {
                if (qTail > largestLen) {
                    largestLen = qTail;
                    largestStart = start;
                    largestCells = queue.slice(0, qTail);
                }
                for (let i = 0; i < qTail; i++) {
                    activeQuad[queue[i]] = 0;
                }
            } else {
                keptAny = true;
            }
        }
        if (!keptAny && largestStart >= 0 && largestCells) {
            for (let i = 0; i < largestCells.length; i++) {
                activeQuad[largestCells[i]] = 1;
            }
        }
    }

    const indices: number[] = [];
    for (let y = 0; y < qH; y++) {
        for (let x = 0; x < qW; x++) {
            if (!activeQuad[y * qW + x]) continue;
            const a = y * w + x;
            const b = a + 1;
            const c = a + w;
            const d = c + 1;
            indices.push(a, c, b, b, c, d);
        }
    }
    return indices;
}

export function buildDepthMeshObject(
    THREE: ThreeModule,
    field: DecodedDepthField,
    fovDeg: number,
    viewMode: DirectorViewMode,
    colorTexture?: import("three").Texture | null,
) {
    const { width: w, height: h, depthM, skyMask } = field;
    const fovRad = ((fovDeg > 10 && fovDeg < 130 ? fovDeg : 55) * Math.PI) / 180;
    const fy = (h * 0.5) / Math.tan(fovRad * 0.5);
    const fx = fy;
    const cx = w * 0.5;
    const cy = h * 0.5;

    // Anchor reconstructed environment cleanly behind mid-ground cast (using robust p20 foreground depth)
    const samples: number[] = [];
    for (let y = 0; y < h; y += 4) {
        for (let x = 0; x < w; x += 4) {
            const idx = y * w + x;
            const d = depthM[idx];
            if (!skyMask[idx] && Number.isFinite(d) && d > 0.25) {
                samples.push(d);
            }
        }
    }
    samples.sort((a, b) => a - b);
    const p20 = samples.length > 0 ? samples[Math.floor(samples.length * 0.2)] : 4.0;
    const stageOffsetZ = Math.min(14, Math.max(0.4, p20)) - 2.4;

    const positions = new Float32Array(w * h * 3);
    const uvs = new Float32Array(w * h * 2);
    const colors = new Float32Array(w * h * 3);
    const tmpColor = new THREE.Color();

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const idx = y * w + x;
            const rawDepth = Number.isFinite(depthM[idx]) ? depthM[idx] : 4.0;
            const zCam = Math.min(45, Math.max(0.25, rawDepth));
            const px = ((x - cx) / fx) * zCam;
            const py = -((y - cy) / fy) * zCam + 1.45;
            const pz = -zCam + stageOffsetZ;
            positions[idx * 3] = px;
            positions[idx * 3 + 1] = py;
            positions[idx * 3 + 2] = pz;
            uvs[idx * 2] = x / Math.max(1, w - 1);
            uvs[idx * 2 + 1] = 1 - y / Math.max(1, h - 1);

            const tDepth = Math.min(1, Math.max(0, Math.log(zCam / 0.4) / Math.log(40 / 0.4)));
            if (skyMask[idx]) {
                tmpColor.setRGB(0.22, 0.45, 0.78);
            } else {
                tmpColor.setHSL(0.06 + tDepth * 0.58, 0.82, 0.58 - tDepth * 0.22);
            }
            colors[idx * 3] = tmpColor.r;
            colors[idx * 3 + 1] = tmpColor.g;
            colors[idx * 3 + 2] = tmpColor.b;
        }
    }

    const indices = buildCleanDepthMeshIndices(field);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    let mat: import("three").Material;
    if (viewMode === "scene_plus_clay" && colorTexture) {
        mat = new THREE.MeshBasicMaterial({ map: colorTexture, side: THREE.FrontSide });
    } else if (viewMode === "depth_view") {
        mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.FrontSide });
    } else {
        mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.85, side: THREE.FrontSide });
    }
    const mesh = new THREE.Mesh(geometry, mat);
    mesh.name = "reconstructed_stage_mesh";
    return mesh;
}

export async function buildStageGroup(
    THREE: ThreeModule,
    spec: DirectorStageSpec,
    options: {
        viewMode: DirectorViewMode;
        sourceImageUrl?: string;
        depthMapUrl?: string;
        includeDepthMesh?: boolean;
        hideGrid?: boolean;
        themeMode?: "dark" | "light";
        enableShadows?: boolean;
    },
) {
    const useDepthMesh =
        Boolean(options.depthMapUrl) &&
        (options.includeDepthMesh === true || (options.includeDepthMesh !== false && options.viewMode !== "clay_only"));
    const group = new THREE.Group();
    const enableShadows = Boolean(options.enableShadows);
    const isLight = options.themeMode === "light";
    const hasWideScene = spec.stage.templateId === "city_crosswalk" || spec.props.some((p) => (p.scale?.[0] || 0) > 16 || (p.scale?.[2] || 0) > 16);
    const gridSize = useDepthMesh ? 18 : hasWideScene ? 56 : 24;
    if (!options.hideGrid) {
        const gridColorCenter = enableShadows ? (isLight ? 0x9ca3af : 0x4b4b55) : useDepthMesh ? 0x475569 : 0x64748b;
        const gridColorSub = enableShadows ? (isLight ? 0xc6cbd3 : 0x2a2a31) : useDepthMesh ? 0x1e293b : 0x334155;
        const grid = new THREE.GridHelper(
            gridSize,
            gridSize,
            gridColorCenter,
            gridColorSub,
        );
        grid.position.y = 0.002;
        group.add(grid);
    }

    const floorGeo = new THREE.PlaneGeometry(gridSize, gridSize);
    const floorColor = useDepthMesh
        ? isLight && enableShadows
            ? 0xd6dbe2
            : 0x111113
        : options.viewMode === "clay_only"
          ? enableShadows
              ? isLight
                  ? 0xd6dbe2
                  : 0x27272b
              : 0x9aa4b2
          : enableShadows
            ? isLight
                ? 0xdfe2e7
                : 0x1c1c21
            : 0x1e293b;
    const floorMat = new THREE.MeshStandardMaterial({
        color: floorColor,
        roughness: 0.94,
        metalness: 0.02,
        transparent: true,
        opacity: useDepthMesh ? 0.25 : 0.98,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = enableShadows;
    group.add(floor);

    const propMat = new THREE.MeshStandardMaterial({
        color: enableShadows ? (isLight ? 0x94a3b8 : 0x63636e) : 0x64748b,
        roughness: 0.8,
        metalness: 0.03,
    });
    for (const prop of spec.props) {
        if (useDepthMesh && prop.preset === "wall") continue;
        if (prop.glbResourceId) {
            const loaded = await loadGLBPropGroup(THREE, prop, enableShadows);
            if (loaded) {
                group.add(loaded);
                continue;
            }
        }
        const propMesh = buildPropMesh(THREE, prop, propMat, enableShadows);
        if (prop.preset === "wall" || prop.preset === "building") {
            propMesh.userData.cullWhenBlockingCamera = true;
        }
        group.add(propMesh);
    }

    if (!useDepthMesh && spec.props.length === 0) {
        // Subtle matte perimeter massing gives video models crisp dolly parallax without torn depth-mesh shards.
        const guideMat = new THREE.MeshStandardMaterial({
            color: enableShadows ? (isLight ? 0xcbd1d9 : 0x27272b) : 0x283548,
            roughness: 0.9,
            metalness: 0.02,
        });
        const perimeterBlocks: Array<{ pos: [number, number, number]; scale: [number, number, number] }> = [
            { pos: [-5.2, 0, -4.5], scale: [1.4, 3.4, 1.8] },
            { pos: [-5.2, 0, -8.5], scale: [1.4, 3.8, 1.8] },
            { pos: [5.2, 0, -4.5], scale: [1.4, 3.4, 1.8] },
            { pos: [5.2, 0, -8.5], scale: [1.4, 3.8, 1.8] },
        ];
        perimeterBlocks.forEach((blk, idx) => {
            const mesh = buildPropMesh(
                THREE,
                {
                    id: `studio_corridor_${idx}`,
                    name: `Studio Corridor ${idx + 1}`,
                    preset: "wall",
                    position: blk.pos,
                    scale: blk.scale,
                },
                guideMat,
                enableShadows,
            );
            mesh.userData.cullWhenBlockingCamera = true;
            group.add(mesh);
        });
    }

    if (useDepthMesh && options.depthMapUrl) {
        const depthPixels = await loadImagePixels(options.depthMapUrl, 224);
        if (depthPixels) {
            const field = spec.stage.depthEncoding === "relative_gray8_v1"
                ? decodeGrayDepth8(depthPixels.rgba, depthPixels.width, depthPixels.height)
                : decodeDA3MetricRGBA16(
                      depthPixels.rgba,
                      depthPixels.width,
                      depthPixels.height,
                      spec.stage.minDepthM || 0.2,
                      spec.stage.maxDepthM || 80.0,
                  );

            let texture: import("three").Texture | null = null;
            if (options.viewMode === "scene_plus_clay" && options.sourceImageUrl) {
                const loadedTex = await fetchProtectedBlobUrl(options.sourceImageUrl);
                if (loadedTex.url) {
                    texture = await new Promise((resolve) => {
                        let settled = false;
                        const finish = (tex: import("three").Texture | null) => {
                            if (settled) return;
                            settled = true;
                            loadedTex.revoke?.();
                            resolve(tex);
                        };
                        try {
                            const loader = new THREE.TextureLoader();
                            loader.setCrossOrigin("anonymous");
                            loader.load(
                                loadedTex.url,
                                (tex) => {
                                    if ("SRGBColorSpace" in THREE) {
                                        tex.colorSpace = THREE.SRGBColorSpace;
                                    }
                                    finish(tex);
                                },
                                undefined,
                                () => finish(null),
                            );
                        } catch {
                            finish(null);
                        }
                    });
                }
            }
            group.add(buildDepthMeshObject(THREE, field, spec.stage.fovDeg || 55, options.viewMode, texture));
        }
    }

    return group;
}
