export type SceneCutFrameSample = {
    timeMs: number;
    meanLuma: number;
    lumaHist: Float32Array;
};

export type DetectSceneCutsOptions = {
    durationMs?: number;
    minShotMs?: number;
    maxShots?: number;
    diffThreshold?: number;
};

const LUMA_BINS = 16;

function computeLumaHistogramAndMean(pixels: Uint8ClampedArray): { meanLuma: number; lumaHist: Float32Array } {
    const lumaHist = new Float32Array(LUMA_BINS);
    const totalPixels = Math.max(1, Math.floor(pixels.length / 4));
    let lumaSum = 0;
    for (let i = 0; i < pixels.length; i += 4) {
        const luma = (0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]) / 255;
        lumaSum += luma;
        const bin = Math.min(LUMA_BINS - 1, Math.max(0, Math.floor(luma * LUMA_BINS)));
        lumaHist[bin] += 1 / totalPixels;
    }
    return {
        meanLuma: lumaSum / totalPixels,
        lumaHist,
    };
}

function l1HistogramDiff(a: Float32Array, b: Float32Array): number {
    const len = Math.min(a.length, b.length);
    let sum = 0;
    for (let i = 0; i < len; i += 1) {
        sum += Math.abs(a[i] - b[i]);
    }
    return sum * 0.5;
}

export function detectCutsFromFrameSamples(
    samples: ReadonlyArray<SceneCutFrameSample>,
    options?: DetectSceneCutsOptions,
): number[] {
    if (samples.length < 2) return [];
    const minShotMs = Math.max(300, options?.minShotMs ?? 800);
    const maxCuts = Math.max(1, (options?.maxShots ?? 12) - 1);
    const durationMs = options?.durationMs ?? samples[samples.length - 1].timeMs;

    const deltas: Array<{ timeMs: number; score: number }> = [];
    for (let i = 1; i < samples.length; i += 1) {
        const prev = samples[i - 1];
        const curr = samples[i];
        const histDiff = l1HistogramDiff(prev.lumaHist, curr.lumaHist);
        const meanDiff = Math.abs(prev.meanLuma - curr.meanLuma);
        deltas.push({
            timeMs: Math.round(curr.timeMs),
            score: 0.75 * histDiff + 0.25 * meanDiff,
        });
    }

    const sortedScores = [...deltas].map((item) => item.score).sort((a, b) => a - b);
    const median = sortedScores[Math.floor(sortedScores.length / 2)] || 0;
    const baseThreshold = options?.diffThreshold ?? 0.26;
    const threshold = deltas.length >= 12 ? Math.max(baseThreshold, median * 2.3 + 0.1) : baseThreshold;

    const candidates: Array<{ timeMs: number; score: number }> = [];
    for (let i = 0; i < deltas.length; i += 1) {
        const curr = deltas[i];
        if (curr.score < threshold) continue;
        if (curr.timeMs < minShotMs || (durationMs > 0 && durationMs - curr.timeMs < minShotMs)) continue;
        const prevScore = i > 0 ? deltas[i - 1].score : -1;
        const nextScore = i + 1 < deltas.length ? deltas[i + 1].score : -1;
        if (curr.score >= prevScore && curr.score >= nextScore) {
            candidates.push(curr);
        }
    }

    // Greedily pick strongest peaks while keeping minimum spacing between cuts.
    const ranked = [...candidates].sort((a, b) => b.score - a.score);
    const chosen: number[] = [];
    for (const candidate of ranked) {
        if (chosen.some((existing) => Math.abs(existing - candidate.timeMs) < minShotMs)) {
            continue;
        }
        chosen.push(candidate.timeMs);
        if (chosen.length >= maxCuts) break;
    }

    return chosen.sort((a, b) => a - b);
}

function waitForMediaEvent(target: EventTarget, eventName: string, errorEvent: string, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason || new DOMException("Aborted", "AbortError"));
            return;
        }
        const cleanup = () => {
            target.removeEventListener(eventName, onOk);
            target.removeEventListener(errorEvent, onErr);
            signal?.removeEventListener("abort", onAbort);
        };
        const onOk = () => { cleanup(); resolve(); };
        const onErr = () => { cleanup(); reject(new Error("浏览器解码视频失败，无法检测镜头切点")); };
        const onAbort = () => { cleanup(); reject(signal?.reason || new DOMException("Aborted", "AbortError")); };
        target.addEventListener(eventName, onOk, { once: true });
        target.addEventListener(errorEvent, onErr, { once: true });
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

export async function detectVideoSceneCutsInBrowser(
    videoUrl: string,
    options?: DetectSceneCutsOptions & { signal?: AbortSignal },
): Promise<number[]> {
    if (typeof document === "undefined") {
        throw new Error("当前环境不支持浏览器视频切点检测");
    }
    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = videoUrl;

    try {
        await waitForMediaEvent(video, "loadeddata", "error", options?.signal);
        const durationMs = Math.round((Number.isFinite(video.duration) && video.duration > 0 ? video.duration * 1000 : options?.durationMs) || 0);
        if (durationMs < 1_600) {
            return [];
        }

        const stepMs = Math.max(350, Math.floor(durationMs / 150));
        const sampleTimes: number[] = [];
        for (let t = 0; t <= durationMs - 200; t += stepMs) {
            sampleTimes.push(t);
        }

        const canvas = document.createElement("canvas");
        canvas.width = 48;
        canvas.height = 27;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
            throw new Error("无法创建浏览器图像分析上下文");
        }

        const samples: SceneCutFrameSample[] = [];
        for (const timeMs of sampleTimes) {
            options?.signal?.throwIfAborted();
            video.currentTime = timeMs / 1000;
            await waitForMediaEvent(video, "seeked", "error", options?.signal);
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            let data: Uint8ClampedArray;
            try {
                data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            } catch (error) {
                if (error instanceof DOMException) {
                    throw new Error("当前视频地址不支持浏览器切点分析，请改用「视频裁剪」手动分段");
                }
                throw error;
            }
            const stats = computeLumaHistogramAndMean(data);
            samples.push({ timeMs, ...stats });
        }

        return detectCutsFromFrameSamples(samples, { ...options, durationMs });
    } finally {
        video.pause();
        video.removeAttribute("src");
        video.load();
    }
}
