import {
    DIRECTOR_MAX_DURATION_SEC,
    compileDirectorSequence,
    compileDirectorStage,
    sampleActorAtTime,
    sampleCameraAtSequenceTime,
} from "@/lib/director-v2/compiler";
import { buildStageGroup, type DirectorViewMode } from "@/lib/director-v2/depth-scene";
import { applyActorFramePose, buildActorMannequinAsync } from "@/lib/director-v2/mannequin";
import type { DirectorRenderCommandPayload, DirectorStageSpec } from "@/lib/director-v2/types";
import { http } from "@/services/api/request";

export type RenderedDirectorExportAssets = {
    firstFrameBlob?: Blob;
    firstFramePngBase64: string;
    endFrameBlob?: Blob;
    endFramePngBase64?: string;
    clayVideoBlob?: Blob;
    clayVideoBase64?: string;
    clayVideoMime?: string;
    width: number;
    height: number;
    durationSec: number;
};

async function uploadRenderResult(
    canvasId: string,
    requestId: string,
    body: {
        error?: string;
        inspectPngBase64?: string;
        firstFramePngBase64?: string;
        endFramePngBase64?: string;
        clayVideoBase64?: string;
        clayVideoMime?: string;
        width?: number;
        height?: number;
        durationSec?: number;
    },
) {
    await http.post(`/canvas-projects/${encodeURIComponent(canvasId)}/director/render-result/${encodeURIComponent(requestId)}`, body, { timeout: 90_000 });
}

function blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const out = typeof reader.result === "string" ? reader.result : "";
            resolve(out);
        };
        reader.onerror = () => reject(reader.error || new Error("读取渲染结果失败"));
        reader.readAsDataURL(blob);
    });
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType = "image/png", quality?: number): Promise<Blob | undefined> {
    return new Promise((resolve) => {
        if (typeof canvas.toBlob !== "function") {
            resolve(undefined);
            return;
        }
        canvas.toBlob((blob) => resolve(blob || undefined), mimeType, quality);
    });
}

export type DirectorOffscreenRenderPurpose = "inspect" | "export";

export type DirectorOffscreenStageOptions = {
    viewMode: DirectorViewMode;
    includeDepthMesh: boolean;
    backgroundHex: number;
};

export function resolveDirectorOffscreenStageOptions(
    spec: DirectorStageSpec,
    sourceImageUrl?: string,
    depthMapUrl?: string,
    purpose: DirectorOffscreenRenderPurpose = "inspect",
): DirectorOffscreenStageOptions {
    // Exported 3D previs passes (first frame / clay video fed into downstream AI video models)
    // always render clean matte clay without the single-view textured depth mesh so disocclusion
    // voids, torn foreground shards, or RGB texture bleed never leak into generated footage.
    // Spatial metric FOV, actor blocking, camera choreography, and GLB props remain intact,
    // while interactive 3D viewport & inspect contact sheets keep the reconstructed photo mesh.
    if (purpose === "export") {
        return {
            viewMode: "clay_only",
            includeDepthMesh: false,
            backgroundHex: 0xd6dde6,
        };
    }
    const hasDepth =
        Boolean(depthMapUrl?.trim()) && (spec.stage.kind === "metric_3d" || spec.stage.kind === "depth_mesh");
    if (hasDepth) {
        const hasSource = Boolean(sourceImageUrl?.trim());
        return {
            viewMode: hasSource ? "scene_plus_clay" : "clay_only",
            includeDepthMesh: true,
            backgroundHex: hasSource ? 0x111827 : 0xd6dde6,
        };
    }
    return {
        viewMode: "clay_only",
        includeDepthMesh: false,
        backgroundHex: 0xd6dde6,
    };
}

export type DirectorFrameCapturePlan = {
    captureFps: number;
    totalFrames: number;
    effectiveFps: number;
    durationSec: number;
};

export const DIRECTOR_MAX_ENCODE_FRAMES = 600;

export function resolveDirectorFrameCapturePlan(
    durationSec: number,
    measuredFrameMs?: number,
): DirectorFrameCapturePlan {
    const safeDur = Math.min(
        DIRECTOR_MAX_DURATION_SEC,
        Math.max(1, Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 5),
    );
    const captureFps = safeDur <= 20 ? 12 : 10;
    let totalFrames = Math.max(2, Math.min(DIRECTOR_MAX_ENCODE_FRAMES, Math.round(safeDur * captureFps)));
    if (typeof measuredFrameMs === "number" && Number.isFinite(measuredFrameMs) && measuredFrameMs > 0) {
        // Keep offscreen frame capture safely inside the viewport render timeout even with high-poly GLB props on slow GPUs.
        const targetRenderBudgetMs = Math.min(35_000, Math.max(15_000, safeDur * 900));
        const maxFramesBySpeed = Math.max(2, Math.floor(targetRenderBudgetMs / measuredFrameMs));
        if (maxFramesBySpeed < totalFrames) {
            totalFrames = maxFramesBySpeed;
        }
    }
    return {
        captureFps,
        totalFrames,
        effectiveFps: totalFrames / safeDur,
        durationSec: safeDur,
    };
}

function disposeThreeObject(root?: import("three").Object3D) {
    if (!root) return;
    root.traverse((obj) => {
        const mesh = obj as import("three").Mesh;
        if (mesh.geometry && typeof mesh.geometry.dispose === "function") {
            mesh.geometry.dispose();
        }
        const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
        for (const mat of mats) {
            const stdMat = mat as import("three").MeshStandardMaterial;
            if (stdMat.map && typeof stdMat.map.dispose === "function") {
                stdMat.map.dispose();
            }
            if (typeof mat.dispose === "function") {
                mat.dispose();
            }
        }
    });
}

async function isValidMP4Blob(blob: Blob): Promise<boolean> {
    if (!blob || blob.size < 32) return false;
    try {
        const header = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
        return header.length >= 8 && header[4] === 0x66 && header[5] === 0x74 && header[6] === 0x79 && header[7] === 0x70;
    } catch {
        return false;
    }
}

async function encodeDirectorFramesViaBackend(
    canvasId: string,
    frames: Blob[],
    fps: number,
    durationSec: number,
): Promise<Blob | undefined> {
    if (!canvasId || frames.length < 2) return undefined;
    const formData = new FormData();
    formData.append("fps", fps.toFixed(4));
    formData.append("durationSec", durationSec.toFixed(2));
    frames.forEach((blob, idx) => {
        formData.append("frames", blob, `frame_${String(idx + 1).padStart(5, "0")}.jpg`);
    });
    const response = await http.raw<Blob>({
        method: "post",
        url: `/canvas-projects/${encodeURIComponent(canvasId)}/director/encode-video`,
        data: formData,
        responseType: "blob",
        timeout: 120_000,
    });
    const contentType = String(response.headers?.["content-type"] || response.headers?.["Content-Type"] || "").toLowerCase();
    const out = response.data instanceof Blob ? response.data : new Blob([response.data], { type: contentType || "video/mp4" });
    if (contentType && !contentType.includes("video/mp4") && !contentType.includes("application/octet-stream")) {
        return undefined;
    }
    if (!(await isValidMP4Blob(out))) {
        return undefined;
    }
    return out;
}

export const DIRECTOR_CLAY_MIME_CANDIDATES = [
    "video/mp4;codecs=avc1.42E01F",
    "video/mp4;codecs=avc1.42E01E",
    "video/mp4;codecs=avc1",
    "video/mp4",
    "video/webm;codecs=vp8",
    "video/webm",
] as const;

export function listSupportedDirectorClayMimeTypes(
    isTypeSupported?: (mime: string) => boolean,
): string[] {
    if (typeof isTypeSupported !== "function") {
        return ["video/webm"];
    }
    return DIRECTOR_CLAY_MIME_CANDIDATES.filter((candidate) => isTypeSupported(candidate));
}

export function selectDirectorClayMimeType(isTypeSupported?: (mime: string) => boolean): string | undefined {
    return listSupportedDirectorClayMimeTypes(isTypeSupported)[0];
}

export function normalizeDirectorClayContainerMime(rawMime?: string): string {
    const base = (rawMime || "").split(";", 1)[0].trim().toLowerCase();
    return base || "video/webm";
}

export function resolveDirectorClayRecordFps(requestedFps?: number): number {
    if (typeof requestedFps === "number" && Number.isFinite(requestedFps) && requestedFps >= 30 && requestedFps <= 60) {
        return Math.round(requestedFps);
    }
    return 30;
}

export async function renderDirectorExportAssets(options: {
    canvasId?: string;
    spec: DirectorStageSpec;
    shotId?: string;
    sequence?: boolean;
    sourceImageUrl?: string;
    depthMapUrl?: string;
    includeVideo?: boolean;
    durationSec?: number;
    fps?: number;
}): Promise<RenderedDirectorExportAssets> {
    const { canvasId, spec, shotId, sequence, sourceImageUrl, depthMapUrl, includeVideo = true } = options;
    const width = 960;
    const height = 540;
    const THREE = await import("three");
    const useSequence = Boolean(sequence || shotId === "all");
    const compiled = useSequence ? compileDirectorSequence(spec) : compileDirectorStage(spec, shotId);
    const stageOpts = resolveDirectorOffscreenStageOptions(compiled.spec, sourceImageUrl, depthMapUrl, "export");

    const offscreenCanvas = document.createElement("canvas");
    offscreenCanvas.width = width;
    offscreenCanvas.height = height;
    const renderer = new THREE.WebGLRenderer({ canvas: offscreenCanvas, antialias: true, preserveDrawingBuffer: true });
    let disposeScene: import("three").Scene | undefined;
    try {
        renderer.setPixelRatio(1);
        renderer.setSize(width, height, false);

        const scene = new THREE.Scene();
        disposeScene = scene;
        scene.background = new THREE.Color(stageOpts.backgroundHex);
        scene.add(new THREE.HemisphereLight(0xffffff, 0x94a3b8, 1.05));
        const key = new THREE.DirectionalLight(0xfffbeb, 1.35);
        key.position.set(10, 18, 12);
        scene.add(key);
        const rim = new THREE.DirectionalLight(0xcbd5e1, 0.45);
        rim.position.set(-8, 10, -8);
        scene.add(rim);

        // Export clean matte clay (no single-view depth mesh, no floor grid/UI cues) so torn shards/wireframes never leak into AI video inputs.
        const stageGroup = await buildStageGroup(THREE, compiled.spec, {
            viewMode: stageOpts.viewMode,
            sourceImageUrl,
            depthMapUrl,
            includeDepthMesh: stageOpts.includeDepthMesh,
            hideGrid: true,
        });
        scene.add(stageGroup);

        const actorMeshes = new Map<string, import("three").Object3D>();
        const builtActors = await Promise.all(
            compiled.cast.map((actor) =>
                buildActorMannequinAsync(THREE, actor, false, {
                    hideBadges: true,
                    hideFloorCue: true,
                    actorStyle: compiled.spec.stage.actorStyle,
                }),
            ),
        );
        compiled.cast.forEach((actor, idx) => {
            const mesh = builtActors[idx];
            actorMeshes.set(actor.id, mesh);
            scene.add(mesh);
        });

        const cam = new THREE.PerspectiveCamera(compiled.activeShot.fovDeg, width / height, 0.1, 150);
        const occluderWalls: Array<{ obj: import("three").Object3D; box: import("three").Box3 }> = [];
        stageGroup.updateMatrixWorld(true);
        stageGroup.traverse((child) => {
            if (child.userData?.cullWhenBlockingCamera) {
                const box = new THREE.Box3().setFromObject(child);
                if (!box.isEmpty()) occluderWalls.push({ obj: child, box });
            }
        });
        const camPosV = new THREE.Vector3();
        const camTgtV = new THREE.Vector3();
        const rayDirV = new THREE.Vector3();
        const hitV = new THREE.Vector3();
        const ray = new THREE.Ray();
        const expandedBox = new THREE.Box3();
        const renderAt = (tSec: number) => {
            const sample = sampleCameraAtSequenceTime(compiled, tSec);
            cam.fov = sample.fovDeg;
            cam.updateProjectionMatrix();
            cam.position.set(...sample.position);
            cam.lookAt(...sample.target);
            cam.rotation.z += (sample.rollDeg * Math.PI) / 180;
            if (occluderWalls.length > 0) {
                camPosV.set(...sample.position);
                camTgtV.set(...sample.target);
                rayDirV.subVectors(camTgtV, camPosV);
                const camToTargetDist = rayDirV.length();
                if (camToTargetDist > 0.1) rayDirV.divideScalar(camToTargetDist);
                ray.set(camPosV, rayDirV);
                for (const wall of occluderWalls) {
                    expandedBox.copy(wall.box).expandByScalar(0.45);
                    let blocks = expandedBox.containsPoint(camPosV);
                    if (!blocks && camToTargetDist > 0.6) {
                        const hit = ray.intersectBox(wall.box, hitV);
                        if (hit && hit.distanceTo(camPosV) < camToTargetDist - 0.4) {
                            blocks = true;
                        }
                    }
                    wall.obj.visible = !blocks;
                }
            }
            for (const actor of compiled.cast) {
                const mesh = actorMeshes.get(actor.id);
                if (mesh) applyActorFramePose(mesh, sampleActorAtTime(actor, tSec, compiled.cast));
            }
            renderer.render(scene, cam);
        };

        renderAt(0);
        const firstFramePngBase64 = offscreenCanvas.toDataURL("image/png");
        const firstFrameBlob = await canvasToBlob(offscreenCanvas, "image/png");

        const shotSpec = compiled.spec.shots.find((s) => s.id === compiled.activeShot.shotId) || compiled.spec.shots[0];
        const rawDur =
            options.durationSec && options.durationSec > 0
                ? options.durationSec
                : useSequence
                  ? compiled.totalDurationSec || compiled.activeShot.durationSec || 5
                  : compiled.activeShot.durationSec || 5;
        const durationSec = Math.min(DIRECTOR_MAX_DURATION_SEC, Math.max(1, rawDur));
        const recordFps = resolveDirectorClayRecordFps(options.fps);
        const hasMotion = Boolean(
            useSequence ||
            (shotSpec?.cameraMove && shotSpec.cameraMove !== "static") ||
            (shotSpec?.cameraKeyframes && shotSpec.cameraKeyframes.length >= 2) ||
            compiled.cast.some((c) => Boolean(c.moveTo) || Boolean(c.waypoints?.length)),
        );

        let endFramePngBase64: string | undefined;
        let endFrameBlob: Blob | undefined;
        if (hasMotion) {
            renderAt(durationSec);
            endFramePngBase64 = offscreenCanvas.toDataURL("image/png");
            endFrameBlob = await canvasToBlob(offscreenCanvas, "image/png");
        }

        let clayVideoBlob: Blob | undefined;
        let clayVideoBase64: string | undefined;
        let clayVideoMime: string | undefined;
        if (includeVideo && canvasId && typeof offscreenCanvas.toBlob === "function") {
            try {
                // Deterministic frame stepping + backend FFmpeg encoding avoids WKWebView/background-tab MediaRecorder truncation.
                // Measure frame 0 render + JPEG encode cost first so heavy GLB props adapt frame count instead of timing out.
                const maxPayloadBytes = 56 * 1024 * 1024;
                let jpegQuality = durationSec > 20 ? 0.74 : 0.80;
                const probeStart = typeof performance !== "undefined" ? performance.now() : Date.now();
                renderAt(0);
                const firstJpeg = await canvasToBlob(offscreenCanvas, "image/jpeg", jpegQuality);
                const probeMs = Math.max(1, (typeof performance !== "undefined" ? performance.now() : Date.now()) - probeStart);
                const plan = resolveDirectorFrameCapturePlan(durationSec, probeMs);
                const frames: Blob[] = [];
                let totalBytes = 0;
                if (firstJpeg && firstJpeg.size > 0) {
                    frames.push(firstJpeg);
                    totalBytes += firstJpeg.size;
                }
                for (let i = 1; i < plan.totalFrames && frames.length > 0; i++) {
                    renderAt((i / Math.max(1, plan.totalFrames - 1)) * plan.durationSec);
                    const frameBlob = await canvasToBlob(offscreenCanvas, "image/jpeg", jpegQuality);
                    if (!frameBlob || frameBlob.size === 0) {
                        frames.length = 0;
                        break;
                    }
                    totalBytes += frameBlob.size;
                    if (totalBytes > maxPayloadBytes) {
                        frames.length = 0;
                        break;
                    }
                    if (jpegQuality > 0.62 && (totalBytes / (i + 1)) * plan.totalFrames > 46 * 1024 * 1024) {
                        jpegQuality = 0.62;
                    }
                    frames.push(frameBlob);
                }
                if (frames.length >= 2) {
                    const encoded = await encodeDirectorFramesViaBackend(
                        canvasId,
                        frames,
                        plan.effectiveFps,
                        plan.durationSec,
                    );
                    if (encoded && encoded.size > 0) {
                        clayVideoBlob = encoded;
                        clayVideoBase64 = await blobToBase64(encoded);
                        clayVideoMime = "video/mp4";
                    }
                }
            } catch (encodeErr) {
                console.warn("3D 导演片场确定性 FFmpeg 编码不可用，回退至 MediaRecorder：", encodeErr);
            }
        }
        if (
            includeVideo &&
            !clayVideoBlob &&
            typeof MediaRecorder !== "undefined" &&
            typeof offscreenCanvas.captureStream === "function"
        ) {
            const supportedMimes = listSupportedDirectorClayMimeTypes(
                typeof MediaRecorder.isTypeSupported === "function"
                    ? (candidate) => MediaRecorder.isTypeSupported(candidate)
                    : undefined,
            );
            const totalFrames = Math.round(durationSec * recordFps);
            const frameDelay = 1000 / recordFps;
            for (const mimeType of supportedMimes) {
                let stream: MediaStream | undefined;
                try {
                    stream = offscreenCanvas.captureStream(recordFps);
                    const recorder = new MediaRecorder(stream, { mimeType });
                    const chunks: Blob[] = [];
                    let recorderFailed = false;
                    recorder.ondataavailable = (ev) => {
                        if (ev.data.size > 0) chunks.push(ev.data);
                    };
                    const done = new Promise<void>((resolve) => {
                        recorder.onstop = () => resolve();
                        recorder.onerror = () => {
                            recorderFailed = true;
                            resolve();
                        };
                    });
                    recorder.start();
                    const startMs = performance.now();
                    for (let i = 0; i < totalFrames; i++) {
                        if (recorderFailed) break;
                        renderAt((i / Math.max(1, totalFrames - 1)) * durationSec);
                        const targetMs = startMs + (i + 1) * frameDelay;
                        const remainingMs = targetMs - performance.now();
                        if (remainingMs > 1) {
                            await new Promise((r) => setTimeout(r, remainingMs));
                        } else if (i % 6 === 0) {
                            await new Promise((r) => setTimeout(r, 0));
                        }
                    }
                    if (recorder.state !== "inactive") {
                        recorder.stop();
                    }
                    await done;
                    if (!recorderFailed) {
                        const containerMime = normalizeDirectorClayContainerMime(recorder.mimeType || mimeType);
                        const blob = new Blob(chunks, { type: containerMime });
                        if (blob.size > 0) {
                            clayVideoBlob = blob;
                            clayVideoBase64 = await blobToBase64(blob);
                            clayVideoMime = containerMime;
                            break;
                        }
                    }
                } catch {
                    // Try the next supported codec candidate (e.g. generic MP4 or WebM fallback).
                } finally {
                    stream?.getTracks().forEach((track) => track.stop());
                }
            }
        }

        return {
            firstFrameBlob,
            firstFramePngBase64,
            endFrameBlob,
            endFramePngBase64,
            clayVideoBlob,
            clayVideoBase64,
            clayVideoMime,
            width,
            height,
            durationSec,
        };
    } finally {
        disposeThreeObject(disposeScene);
        renderer.dispose();
        renderer.forceContextLoss?.();
    }
}

export async function runOffscreenDirectorRender(payload: DirectorRenderCommandPayload): Promise<void> {
    const { canvasId, requestId, kind, spec, shotId, sequence, sourceImageUrl, depthMapUrl } = payload;
    const width = 1280;
    const height = 720;
    let renderer: import("three").WebGLRenderer | undefined;
    let inspectScene: import("three").Scene | undefined;

    try {
        if (kind === "export_pack") {
            const assets = await renderDirectorExportAssets({
                canvasId,
                spec,
                shotId,
                sequence,
                sourceImageUrl,
                depthMapUrl,
                includeVideo: true,
                durationSec: payload.durationSec,
                fps: payload.fps,
            });
            await uploadRenderResult(canvasId, requestId, {
                firstFramePngBase64: assets.firstFramePngBase64,
                endFramePngBase64: assets.endFramePngBase64,
                clayVideoBase64: assets.clayVideoBase64,
                clayVideoMime: assets.clayVideoMime,
                width: assets.width,
                height: assets.height,
                durationSec: assets.durationSec,
            });
            return;
        }

        const THREE = await import("three");
        const compiled = compileDirectorStage(spec, shotId);
        const inspectStageOpts = resolveDirectorOffscreenStageOptions(compiled.spec, sourceImageUrl, depthMapUrl, "inspect");

        const offscreenCanvas = document.createElement("canvas");
        offscreenCanvas.width = width;
        offscreenCanvas.height = height;
        renderer = new THREE.WebGLRenderer({ canvas: offscreenCanvas, antialias: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(1);
        renderer.setSize(width, height, false);

        const scene = new THREE.Scene();
        inspectScene = scene;
        scene.background = new THREE.Color(inspectStageOpts.backgroundHex);
        scene.add(new THREE.HemisphereLight(0xffffff, 0x94a3b8, 1.05));
        const key = new THREE.DirectionalLight(0xfffbeb, 1.35);
        key.position.set(10, 18, 12);
        scene.add(key);
        const rim = new THREE.DirectionalLight(0xcbd5e1, 0.45);
        rim.position.set(-8, 10, -8);
        scene.add(rim);

        const stageGroup = await buildStageGroup(THREE, compiled.spec, {
            viewMode: inspectStageOpts.viewMode,
            sourceImageUrl,
            depthMapUrl,
            includeDepthMesh: inspectStageOpts.includeDepthMesh,
        });
        scene.add(stageGroup);
        const builtInspectActors = await Promise.all(
            compiled.cast.map((actor) =>
                buildActorMannequinAsync(THREE, actor, false, {
                    hideBadges: true,
                    actorStyle: compiled.spec.stage.actorStyle,
                }),
            ),
        );
        compiled.cast.forEach((actor, idx) => {
            const mesh = builtInspectActors[idx];
            applyActorFramePose(mesh, sampleActorAtTime(actor, 0, compiled.cast));
            scene.add(mesh);
        });

        const cam = new THREE.PerspectiveCamera(compiled.activeShot.fovDeg, width / height, 0.1, 150);
        const tileW = 640;
        const tileH = 360;
        renderer.setSize(tileW, tileH, false);
        cam.aspect = tileW / tileH;
        cam.updateProjectionMatrix();

        const sheet = document.createElement("canvas");
        sheet.width = width;
        sheet.height = height;
        const ctx2d = sheet.getContext("2d");
        if (!ctx2d) throw new Error("2D 画布不可用");

        const s0 = compiled.activeShot.startCam;
        const angles: Array<{ pos: [number, number, number]; target: [number, number, number]; dx: number; dy: number }> = [
            { pos: s0.position, target: s0.target, dx: 0, dy: 0 },
            { pos: [0, 11.5, 0.01], target: [0, 0, 0], dx: tileW, dy: 0 },
            { pos: [5.5, 2.2, 3.2], target: s0.target, dx: 0, dy: tileH },
            { pos: [-5.5, 2.8, 5.0], target: [0, 0.8, 0], dx: tileW, dy: tileH },
        ];
        for (const view of angles) {
            cam.position.set(...view.pos);
            cam.lookAt(...view.target);
            renderer.render(scene, cam);
            ctx2d.drawImage(offscreenCanvas, view.dx, view.dy);
        }
        const inspectPngBase64 = sheet.toDataURL("image/png");
        await uploadRenderResult(canvasId, requestId, { inspectPngBase64, width, height });
    } catch (error) {
        await uploadRenderResult(canvasId, requestId, {
            error: error instanceof Error ? error.message : String(error),
        }).catch(() => undefined);
    } finally {
        disposeThreeObject(inspectScene);
        renderer?.dispose();
        renderer?.forceContextLoss?.();
    }
}
