import { useEffect, useMemo, useState } from "react";

const BAR_COUNT = 72;

function fallbackBars(seed: string): number[] {
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i += 1) {
        hash ^= seed.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    const bars: number[] = [];
    for (let i = 0; i < BAR_COUNT; i += 1) {
        const wave = 0.25 + 0.55 * Math.abs(Math.sin(i * 0.37 + (hash & 0xff) * 0.05));
        const pulse = 0.55 + 0.45 * Math.abs(Math.cos(i * 0.91 + ((hash >>> 8) & 0xff) * 0.03));
        bars.push(Math.max(0.14, Math.min(0.95, wave * pulse)));
    }
    return bars;
}

function extractWaveformPeaks(buffer: AudioBuffer, count: number): number[] {
    const channels = Math.max(1, buffer.numberOfChannels);
    const sampleCount = buffer.length;
    if (sampleCount <= 0) return Array.from({ length: count }, () => 0.18);
    const blockSize = Math.max(1, Math.floor(sampleCount / count));
    const peaks = new Array<number>(count).fill(0);
    let maxPeak = 0;
    for (let bar = 0; bar < count; bar += 1) {
        const start = bar * blockSize;
        const end = Math.min(sampleCount, start + blockSize);
        let sumSq = 0;
        let seen = 0;
        const stride = Math.max(1, Math.floor((end - start) / 128));
        for (let ch = 0; ch < channels; ch += 1) {
            const data = buffer.getChannelData(ch);
            for (let i = start; i < end; i += stride) {
                const value = data[i] || 0;
                sumSq += value * value;
                seen += 1;
            }
        }
        const rms = seen > 0 ? Math.sqrt(sumSq / seen) : 0;
        peaks[bar] = rms;
        if (rms > maxPeak) maxPeak = rms;
    }
    const norm = maxPeak > 0.001 ? maxPeak : 1;
    return peaks.map((value) => Math.max(0.12, Math.min(0.96, value / norm)));
}

export type CanvasAudioInlineWaveformProps = {
    audioUrl: string;
    durationMs: number;
    className?: string;
    /** Optional active selection range (0..100 percent) for brighter highlight bars. */
    highlightStartPercent?: number;
    highlightEndPercent?: number;
};

/**
 * Lightweight inline audio waveform strip for Canvas inline trim / split overlays.
 * Uses Web Audio API decodeAudioData when available, falling back smoothly to a
 * deterministic soft placeholder waveform so weak networks or headless tests stay clear.
 */
export function CanvasAudioInlineWaveform({
    audioUrl,
    durationMs,
    className = "",
    highlightStartPercent = 0,
    highlightEndPercent = 100,
}: CanvasAudioInlineWaveformProps) {
    const seed = useMemo(() => `${audioUrl}:${Math.round(durationMs / 1000)}`, [audioUrl, durationMs]);
    const [peaks, setPeaks] = useState<number[]>(() => fallbackBars(seed));

    useEffect(() => {
        setPeaks(fallbackBars(seed));
        if (!audioUrl || typeof window === "undefined") return;
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;

        const controller = new AbortController();
        let closed = false;
        let audioCtx: AudioContext | null = null;

        const decode = async () => {
            try {
                const response = await fetch(audioUrl, { signal: controller.signal });
                if (!response.ok || closed) return;
                const arrayBuffer = await response.arrayBuffer();
                if (closed || arrayBuffer.byteLength === 0) return;
                const ctx = new AudioCtx();
                audioCtx = ctx;
                const decoded = await ctx.decodeAudioData(arrayBuffer);
                if (!closed) {
                    setPeaks(extractWaveformPeaks(decoded, BAR_COUNT));
                }
            } catch {
                // Keep calm fallback bars when CORS/decoding is unavailable.
            } finally {
                if (audioCtx && audioCtx.state !== "closed") {
                    const closing = audioCtx;
                    audioCtx = null;
                    void closing.close().catch(() => undefined);
                }
            }
        };

        void decode();
        return () => {
            closed = true;
            controller.abort();
            if (audioCtx && audioCtx.state !== "closed") {
                void audioCtx.close().catch(() => undefined);
            }
        };
    }, [audioUrl, seed]);

    return (
        <div
            data-audio-trim-waveform="true"
            aria-hidden
            className={`flex size-full items-center justify-between gap-px px-1.5 ${className}`}
            style={{
                display: "flex",
                width: "100%",
                height: "100%",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 1,
                padding: "0 6px",
                background: "color-mix(in srgb, var(--editor-bg, #18181b) 88%, #2e1065 12%)",
            }}
        >
            {peaks.map((peak, index) => {
                const posPercent = ((index + 0.5) / peaks.length) * 100;
                const active = posPercent >= highlightStartPercent && posPercent <= highlightEndPercent;
                return (
                    <span
                        key={index}
                        className="min-w-0 flex-1 rounded-full transition-colors duration-100"
                        style={{
                            flex: "1 1 0%",
                            minWidth: 0,
                            borderRadius: 9999,
                            height: `${Math.round(peak * 78)}%`,
                            background: active ? "rgba(192, 132, 252, 0.9)" : "rgba(161, 161, 170, 0.32)",
                        }}
                    />
                );
            })}
        </div>
    );
}
