import {
    DIRECTOR_MAX_DURATION_SEC,
    compileDirectorSequence,
    compileDirectorStage,
    sampleActorAtTime,
    sampleCameraAtSequenceTime,
} from "@/lib/director-v2/compiler";
import { buildStageGroup } from "@/lib/director-v2/depth-scene";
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

function canvasToBlob(canvas: HTMLCanvasElement, mimeType = "image/png"): Promise<Blob | undefined> {
    return new Promise((resolve) => {
        if (typeof canvas.toBlob !== "function") {
            resolve(undefined);
            return;
        }
        canvas.toBlob((blob) => resolve(blob || undefined), mimeType);
    });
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
    spec: DirectorStageSpec;
    shotId?: string;
    sequence?: boolean;
    sourceImageUrl?: string;
    depthMapUrl?: string;
    includeVideo?: boolean;
    durationSec?: number;
    fps?: number;
}): Promise<RenderedDirectorExportAssets> {
    const { spec, shotId, sequence, sourceImageUrl, depthMapUrl, includeVideo = true } = options;
    const width = 960;
    const height = 540;
    const THREE = await import("three");
    const useSequence = Boolean(sequence || shotId === "all");
    const compiled = useSequence ? compileDirectorSequence(spec) : compileDirectorStage(spec, shotId);

    const offscreenCanvas = document.createElement("canvas");
    offscreenCanvas.width = width;
    offscreenCanvas.height = height;
    const renderer = new THREE.WebGLRenderer({ canvas: offscreenCanvas, antialias: true, preserveDrawingBuffer: true });
    try {
        renderer.setPixelRatio(1);
        renderer.setSize(width, height, false);

        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0xd6dde6);
        scene.add(new THREE.HemisphereLight(0xffffff, 0x94a3b8, 1.05));
        const key = new THREE.DirectionalLight(0xfffbeb, 1.35);
        key.position.set(10, 18, 12);
        scene.add(key);
        const rim = new THREE.DirectionalLight(0xcbd5e1, 0.45);
        rim.position.set(-8, 10, -8);
        scene.add(rim);

        // Export pure clay geometry without floor grid or UI cues so AI video models never leak wireframe lines.
        const stageGroup = await buildStageGroup(THREE, compiled.spec, {
            viewMode: "clay_only",
            sourceImageUrl,
            depthMapUrl,
            includeDepthMesh: false,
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
        const renderAt = (tSec: number) => {
            const sample = sampleCameraAtSequenceTime(compiled, tSec);
            cam.fov = sample.fovDeg;
            cam.updateProjectionMatrix();
            cam.position.set(...sample.position);
            cam.lookAt(...sample.target);
            cam.rotation.z += (sample.rollDeg * Math.PI) / 180;
            for (const actor of compiled.cast) {
                const mesh = actorMeshes.get(actor.id);
                if (mesh) applyActorFramePose(mesh, sampleActorAtTime(actor, tSec));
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
            compiled.cast.some((c) => Boolean(c.moveTo)),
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
        if (includeVideo && typeof MediaRecorder !== "undefined" && typeof offscreenCanvas.captureStream === "function") {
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
        renderer.dispose();
    }
}

export async function runOffscreenDirectorRender(payload: DirectorRenderCommandPayload): Promise<void> {
    const { canvasId, requestId, kind, spec, shotId, sequence, sourceImageUrl, depthMapUrl } = payload;
    const width = 1280;
    const height = 720;
    let renderer: import("three").WebGLRenderer | undefined;

    try {
        if (kind === "export_pack") {
            const assets = await renderDirectorExportAssets({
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

        const offscreenCanvas = document.createElement("canvas");
        offscreenCanvas.width = width;
        offscreenCanvas.height = height;
        renderer = new THREE.WebGLRenderer({ canvas: offscreenCanvas, antialias: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(1);
        renderer.setSize(width, height, false);

        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0xd6dde6);
        scene.add(new THREE.HemisphereLight(0xffffff, 0x94a3b8, 1.05));
        const key = new THREE.DirectionalLight(0xfffbeb, 1.35);
        key.position.set(10, 18, 12);
        scene.add(key);
        const rim = new THREE.DirectionalLight(0xcbd5e1, 0.45);
        rim.position.set(-8, 10, -8);
        scene.add(rim);

        // Export pure clay geometry + floor grid so culled DA3 depth shards never leak into AI video inputs.
        const stageGroup = await buildStageGroup(THREE, compiled.spec, {
            viewMode: "clay_only",
            sourceImageUrl,
            depthMapUrl,
            includeDepthMesh: false,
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
            applyActorFramePose(mesh, sampleActorAtTime(actor, 0));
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
        renderer?.dispose();
    }
}
