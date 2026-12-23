import { useEffect, useState } from "react";

import { onStorageNamespaceChange } from "@/lib/user-scope";
import { resolveServerVideoPosterUrl } from "@/services/canvas-video-preview";
import type { CanvasNodeData } from "@/types/canvas";
import type { TimelineClip } from "@/types/timeline";

const FILMSTRIP_TILE_TARGET_WIDTH = 68;
const MAX_FILMSTRIP_TILES = 8;
const MAX_SAMPLED_FRAMES = 5;
const MAX_CACHE_ENTRIES = 60;
const MAX_CONCURRENT_DECODERS = 2;
const SEEK_TIMEOUT_MS = 4000;

const frameCache = new Map<string, string[]>();
const failedUrls = new Set<string>();
let activeDecoders = 0;
const decoderQueue: Array<() => void> = [];

onStorageNamespaceChange(() => {
    frameCache.clear();
    failedUrls.clear();
});

function abortError() {
    return new DOMException("aborted", "AbortError");
}

function acquireDecoderSlot(signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(abortError());
    if (activeDecoders < MAX_CONCURRENT_DECODERS) {
        activeDecoders += 1;
        return Promise.resolve(releaseDecoderSlot);
    }
    return new Promise((resolve, reject) => {
        const grant = () => {
            signal.removeEventListener("abort", onAbort);
            resolve(releaseDecoderSlot);
        };
        const onAbort = () => {
            const idx = decoderQueue.indexOf(grant);
            if (idx >= 0) decoderQueue.splice(idx, 1);
            reject(abortError());
        };
        signal.addEventListener("abort", onAbort, { once: true });
        decoderQueue.push(grant);
    });
}

function releaseDecoderSlot() {
    const next = decoderQueue.shift();
    if (next) next();
    else activeDecoders = Math.max(0, activeDecoders - 1);
}

function isImageUrl(url: string): boolean {
    if (!url) return false;
    if (/^data:image\//i.test(url)) return true;
    const clean = url.split("?")[0].split("#")[0];
    return /\.(?:jpe?g|png|webp|gif|avif|bmp)$/i.test(clean);
}

function isVideoUrl(url: string): boolean {
    if (!url) return false;
    if (/^data:video\//i.test(url)) return true;
    const clean = url.split("?")[0].split("#")[0];
    return /\.(?:mp4|webm|mov|m4v|mkv|ogv)$/i.test(clean);
}

function readCachedFrames(key: string): string[] | undefined {
    const frames = frameCache.get(key);
    if (!frames) return undefined;
    // LRU touch
    frameCache.delete(key);
    frameCache.set(key, frames);
    return frames;
}

function rememberFrames(key: string, frames: string[]) {
    if (frameCache.has(key)) frameCache.delete(key);
    while (frameCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = frameCache.keys().next().value;
        if (oldest) frameCache.delete(oldest);
        else break;
    }
    frameCache.set(key, frames);
}

function resolveImmediatePoster(clip: TimelineClip, node?: CanvasNodeData): string {
    const direct = clip.directMedia?.content || "";
    const meta = node?.metadata;
    if (clip.kind === "image") {
        const candidate = direct || meta?.content || "";
        return isImageUrl(candidate) || candidate.startsWith("/") ? candidate : "";
    }
    if (clip.kind === "video") {
        const serverPoster = node ? resolveServerVideoPosterUrl(node) : "";
        if (serverPoster) return serverPoster;
        if (typeof meta?.content === "string" && isImageUrl(meta.content)) return meta.content;
        if (isImageUrl(direct)) return direct;
    }
    return "";
}

function resolvePlayableVideoUrl(clip: TimelineClip, node?: CanvasNodeData): string {
    const direct = clip.directMedia?.content || "";
    if (isVideoUrl(direct)) return direct;
    const content = node?.metadata?.content || "";
    if (content && isVideoUrl(content)) return content;
    return "";
}

function waitForEvent(
    target: EventTarget,
    resolveEvent: string,
    rejectEvent: string,
    signal: AbortSignal,
    timeoutMs: number,
): Promise<void> {
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
        const timer = window.setTimeout(() => {
            cleanup();
            reject(new Error("video decode timeout"));
        }, timeoutMs);
        const onResolve = () => {
            cleanup();
            resolve();
        };
        const onReject = () => {
            cleanup();
            reject(new Error("video decode unavailable"));
        };
        const onAbort = () => {
            cleanup();
            reject(abortError());
        };
        const cleanup = () => {
            window.clearTimeout(timer);
            target.removeEventListener(resolveEvent, onResolve);
            target.removeEventListener(rejectEvent, onReject);
            signal.removeEventListener("abort", onAbort);
        };
        target.addEventListener(resolveEvent, onResolve, { once: true });
        target.addEventListener(rejectEvent, onReject, { once: true });
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

async function sampleVideoFrames(
    videoUrl: string,
    startMs: number,
    durationMs: number,
    frameCount: number,
    signal: AbortSignal,
): Promise<string[]> {
    const release = await acquireDecoderSlot(signal);
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";

    try {
        video.src = videoUrl;
        await waitForEvent(video, "loadedmetadata", "error", signal, SEEK_TIMEOUT_MS);
        if (signal.aborted || !video.videoWidth || !video.videoHeight) return [];

        const totalSec = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Math.max(0.5, durationMs / 1000);
        const startSec = Math.min(Math.max(0, startMs / 1000), Math.max(0, totalSec - 0.05));
        const spanSec = Math.min(Math.max(0.2, durationMs / 1000), Math.max(0.1, totalSec - startSec));

        const canvas = document.createElement("canvas");
        const targetH = 64;
        const targetW = Math.max(48, Math.round((video.videoWidth / video.videoHeight) * targetH));
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (!ctx) return [];

        const frames: string[] = [];
        for (let i = 0; i < frameCount; i++) {
            if (signal.aborted) break;
            const ratio = frameCount === 1 ? 0 : i / (frameCount - 1);
            const timeSec = Math.min(totalSec - 0.02, Math.max(0, startSec + spanSec * ratio));
            const seekPromise = waitForEvent(video, "seeked", "error", signal, SEEK_TIMEOUT_MS);
            video.currentTime = timeSec;
            await seekPromise;
            try {
                ctx.drawImage(video, 0, 0, targetW, targetH);
                frames.push(canvas.toDataURL("image/jpeg", 0.68));
            } catch {
                // 跨域受限无法抽帧时静默退回封面或占位底色。
                return [];
            }
        }
        return frames;
    } finally {
        video.pause();
        video.removeAttribute("src");
        video.load();
        release();
    }
}

/**
 * 时间线视频与图片片段的平铺胶片缩略图条，底部附暗渐变确保标题与角标清晰可读。
 * 仅在缩略图真正加载成功时通过 onVisualReadyChange(true) 通知外层切换白字与选中描边。
 */
export function TimelineClipFilmstrip({
    clip,
    node,
    width,
    onVisualReadyChange,
}: {
    clip: TimelineClip;
    node?: CanvasNodeData;
    width: number;
    onVisualReadyChange?: (ready: boolean) => void;
}) {
    const posterUrl = resolveImmediatePoster(clip, node);
    const usablePoster = posterUrl && !failedUrls.has(posterUrl) ? posterUrl : "";
    const videoUrl = clip.kind === "video" ? resolvePlayableVideoUrl(clip, node) : "";
    const tileCount = Math.max(1, Math.min(MAX_FILMSTRIP_TILES, Math.ceil(width / FILMSTRIP_TILE_TARGET_WIDTH)));
    const cacheKey = videoUrl && !failedUrls.has(videoUrl) ? `${videoUrl}|${clip.sourceStartMs ?? 0}|${clip.durationMs}` : "";
    const [sampled, setSampled] = useState<{ key: string; frames: string[] } | null>(null);
    const [brokenSrcs, setBrokenSrcs] = useState<ReadonlySet<string>>(() => new Set());
    const [loadedSrc, setLoadedSrc] = useState<string>("");

    useEffect(() => {
        if (!cacheKey || typeof document === "undefined") return;
        const cached = readCachedFrames(cacheKey);
        if (cached) {
            setSampled({ key: cacheKey, frames: cached });
            return;
        }
        const controller = new AbortController();
        sampleVideoFrames(videoUrl, clip.sourceStartMs ?? 0, clip.durationMs, MAX_SAMPLED_FRAMES, controller.signal)
            .then((frames) => {
                if (controller.signal.aborted) return;
                if (!frames.length) {
                    failedUrls.add(videoUrl);
                    return;
                }
                rememberFrames(cacheKey, frames);
                setSampled({ key: cacheKey, frames });
            })
            .catch(() => {
                if (!controller.signal.aborted) failedUrls.add(videoUrl);
            });
        return () => controller.abort();
    }, [cacheKey, clip.durationMs, clip.sourceStartMs, videoUrl]);

    const activeFrames = (sampled && sampled.key === cacheKey && sampled.frames.length
        ? sampled.frames
        : usablePoster
          ? [usablePoster]
          : []).filter((src) => !brokenSrcs.has(src));

    const firstSrc = activeFrames[0] || "";
    const isVisualReady = Boolean(firstSrc && loadedSrc === firstSrc);

    useEffect(() => {
        onVisualReadyChange?.(isVisualReady);
    }, [isVisualReady, onVisualReadyChange]);

    if (!activeFrames.length) return null;

    return (
        <div
            aria-hidden="true"
            data-timeline-clip-filmstrip
            className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]"
            style={{ opacity: isVisualReady ? 1 : 0 }}
        >
            <div className="flex h-full w-full">
                {Array.from({ length: tileCount }).map((_, index) => {
                    const src = activeFrames[Math.min(activeFrames.length - 1, Math.floor((index / tileCount) * activeFrames.length))];
                    return (
                        <img
                            key={index}
                            src={src}
                            alt=""
                            draggable={false}
                            loading="lazy"
                            onLoad={index === 0 ? () => setLoadedSrc(src) : undefined}
                            onError={() => {
                                failedUrls.add(src);
                                setBrokenSrcs((prev) => {
                                    if (prev.has(src)) return prev;
                                    const next = new Set(prev);
                                    next.add(src);
                                    return next;
                                });
                            }}
                            className="h-full min-w-0 flex-1 object-cover object-[50%_30%] opacity-90"
                        />
                    );
                })}
            </div>
            <div
                className="absolute inset-0"
                style={{
                    background: "linear-gradient(to top, rgba(0, 0, 0, 0.80) 0%, rgba(0, 0, 0, 0.34) 55%, rgba(0, 0, 0, 0.16) 100%)",
                }}
            />
        </div>
    );
}
