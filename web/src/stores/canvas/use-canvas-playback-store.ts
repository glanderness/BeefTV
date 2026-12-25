import { useEffect, useRef } from "react";
import { create } from "zustand";

import { formatTimecodeMs, type VoicePlaybackBrief } from "@/services/voice-director/visual-context";
import type { CanvasNodeData } from "@/types/canvas";
import type { TimelineClip, TimelineProject } from "@/types/timeline";

export type VoicePlaybackState = VoicePlaybackBrief & {
    pause?: () => void;
    updatedAt: number;
};

type PlaybackStoreState = {
    active: VoicePlaybackState | null;
    setActivePlayback: (next: VoicePlaybackState) => void;
    clearActivePlayback: (source: "video-viewer" | "timeline") => void;
};

export const useCanvasPlaybackStore = create<PlaybackStoreState>((set) => ({
    active: null,
    setActivePlayback: (next) => set({ active: next }),
    clearActivePlayback: (source) => set((state) => (state.active?.source === source ? { active: null } : state)),
}));

function findVideoViewerElement(): HTMLVideoElement | null {
    if (typeof document === "undefined") return null;
    return document.querySelector<HTMLVideoElement>(".media-viewer-video-frame video");
}

function isVideoElementPlaying(el: HTMLVideoElement | null): boolean {
    return Boolean(el && !el.paused && !el.ended);
}

export function getActiveVoicePlaybackBrief(): VoicePlaybackBrief | null {
    const active = useCanvasPlaybackStore.getState().active;
    if (!active) return null;
    const { pause: _pause, updatedAt: _updatedAt, ...brief } = active;
    if (active.source === "video-viewer") {
        const el = findVideoViewerElement();
        if (el) {
            const currentTimeMs = Number.isFinite(el.currentTime)
                ? Math.max(0, Math.round(el.currentTime * 1000))
                : brief.currentTimeMs;
            return {
                ...brief,
                currentTimeMs,
                formattedTime: formatTimecodeMs(currentTimeMs),
                playing: isVideoElementPlaying(el),
            };
        }
    }
    return brief;
}

export function pauseActiveVoicePlayback(): VoicePlaybackBrief | null {
    const active = useCanvasPlaybackStore.getState().active;
    if (!active) return null;
    if (active.source === "video-viewer") {
        const el = findVideoViewerElement();
        if (isVideoElementPlaying(el) || active.playing) {
            try {
                if (active.pause) active.pause();
                else el?.pause();
            } catch { /* ignore */ }
        }
        const { pause: _pause, updatedAt: _updatedAt, ...brief } = active;
        if (el && Number.isFinite(el.currentTime)) {
            const currentTimeMs = Math.max(0, Math.round(el.currentTime * 1000));
            return {
                ...brief,
                currentTimeMs,
                formattedTime: formatTimecodeMs(currentTimeMs),
                playing: false,
            };
        }
        return { ...brief, playing: false };
    }
    if (active.playing && active.pause) {
        try { active.pause(); } catch { /* ignore */ }
    }
    const { pause: _pause, updatedAt: _updatedAt, ...brief } = active;
    return { ...brief, playing: false };
}

function findMediaClipInclusive(
    clips: readonly TimelineClip[],
    playheadMs: number,
    preferredIds: ReadonlySet<string>,
): TimelineClip | null {
    const inRange = clips.filter(
        (clip) =>
            (clip.kind === "video" || clip.kind === "image" || clip.kind === "audio") &&
            playheadMs >= clip.startMs &&
            playheadMs < clip.startMs + clip.durationMs,
    );
    if (!inRange.length) return null;
    const preferred = inRange.find((clip) => preferredIds.has(clip.id));
    if (preferred) return preferred;
    return inRange.find((clip) => clip.kind === "video" || clip.kind === "image") ?? inRange[0] ?? null;
}

function findSubtitleTextAtPlayhead(clips: readonly TimelineClip[], playheadMs: number): string {
    const sub = clips.find(
        (clip) => clip.kind === "subtitle" && playheadMs >= clip.startMs && playheadMs < clip.startMs + clip.durationMs,
    );
    return typeof sub?.text === "string" ? sub.text.trim() : "";
}

export function useSyncVideoViewerPlayback(input: {
    nodeId: string;
    title: string;
    currentTimeMs: number;
    durationMs: number;
    subtitleText?: string;
    onPause?: () => void;
}) {
    const pauseRef = useRef(input.onPause);
    pauseRef.current = input.onPause;

    useEffect(() => {
        const pauseFallback = () => {
            if (pauseRef.current) {
                pauseRef.current();
                return;
            }
            findVideoViewerElement()?.pause();
        };
        const playing = isVideoElementPlaying(findVideoViewerElement());
        useCanvasPlaybackStore.getState().setActivePlayback({
            source: "video-viewer",
            nodeId: input.nodeId,
            title: input.title,
            currentTimeMs: input.currentTimeMs,
            durationMs: input.durationMs,
            formattedTime: formatTimecodeMs(input.currentTimeMs),
            playing,
            activeClipNodeId: input.nodeId,
            activeClipTitle: input.title,
            ...(input.subtitleText ? { subtitleText: input.subtitleText } : {}),
            pause: pauseFallback,
            updatedAt: Date.now(),
        });
    }, [input.currentTimeMs, input.durationMs, input.nodeId, input.subtitleText, input.title]);

    useEffect(() => () => {
        useCanvasPlaybackStore.getState().clearActivePlayback("video-viewer");
    }, []);
}

export function useSyncTimelinePlayback(input: {
    open: boolean;
    nodeId: string | null;
    nodeTitle: string;
    playheadMs: number;
    durationMs: number;
    playing: boolean;
    draft: TimelineProject;
    nodes: readonly CanvasNodeData[];
    selectedClipIds: readonly string[];
    onPause: () => void;
}) {
    const pauseRef = useRef(input.onPause);
    pauseRef.current = input.onPause;

    useEffect(() => {
        if (!input.open) {
            useCanvasPlaybackStore.getState().clearActivePlayback("timeline");
            return;
        }
        const preferred = new Set(input.selectedClipIds);
        const clip = findMediaClipInclusive(input.draft.clips, input.playheadMs, preferred);
        const clipNode = clip?.nodeId ? input.nodes.find((n) => n.id === clip.nodeId) : undefined;
        const subtitleText = findSubtitleTextAtPlayhead(input.draft.clips, input.playheadMs);
        useCanvasPlaybackStore.getState().setActivePlayback({
            source: "timeline",
            nodeId: input.nodeId,
            title: input.nodeTitle || "时间线",
            currentTimeMs: input.playheadMs,
            durationMs: input.durationMs,
            formattedTime: formatTimecodeMs(input.playheadMs),
            playing: input.playing,
            activeClipNodeId: clip?.nodeId ?? null,
            activeClipTitle: clipNode?.title || clip?.title || undefined,
            ...(subtitleText ? { subtitleText } : {}),
            pause: () => pauseRef.current(),
            updatedAt: Date.now(),
        });
    }, [input.draft.clips, input.durationMs, input.nodeId, input.nodeTitle, input.nodes, input.open, input.playheadMs, input.playing, input.selectedClipIds]);

    useEffect(() => () => {
        useCanvasPlaybackStore.getState().clearActivePlayback("timeline");
    }, []);
}
