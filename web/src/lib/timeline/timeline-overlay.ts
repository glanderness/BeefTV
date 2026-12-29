import type { CSSProperties } from "react";

import type { TimelineClip, TimelineOverlayLayout, TimelineOverlayShape, TimelineProject, TimelineTrack } from "@/types/timeline";
import { DEFAULT_VIDEO_TRACK_ID } from "./timeline-tracks";

export const DEFAULT_OVERLAY_TRACK_ID = "overlay-1";

export type OverlayPresetId = "pip-circle-bl" | "card-top-right" | "card-center" | "full-foreground";

export const OVERLAY_PRESETS: ReadonlyArray<{
    id: OverlayPresetId;
    label: string;
    layout: TimelineOverlayLayout;
}> = [
    {
        id: "pip-circle-bl",
        label: "圆形画中画",
        layout: { x: 0.04, y: 0.68, width: 0.16, height: 0.28, shape: "circle", opacity: 1, borderWidth: 4, borderColor: "#FFFFFF" },
    },
    {
        id: "card-top-right",
        label: "右上角卡片",
        layout: { x: 0.56, y: 0.12, width: 0.38, height: 0.44, shape: "rounded", opacity: 0.96, borderWidth: 0 },
    },
    {
        id: "card-center",
        label: "居中浮层",
        layout: { x: 0.22, y: 0.20, width: 0.56, height: 0.56, shape: "rounded", opacity: 0.96, borderWidth: 0 },
    },
    {
        id: "full-foreground",
        label: "全屏前景",
        layout: { x: 0, y: 0, width: 1, height: 1, shape: "rect", opacity: 1, borderWidth: 0 },
    },
];

export function defaultOverlayLayoutForClip(kind: TimelineClip["kind"]): TimelineOverlayLayout {
    if (kind === "video") {
        return { ...OVERLAY_PRESETS[0]!.layout };
    }
    return { ...OVERLAY_PRESETS[1]!.layout };
}

export function isOverlayTrack(track: TimelineTrack | undefined): boolean {
    return track?.kind === "overlay";
}

export function isOverlayClip(clip: TimelineClip, tracks: readonly TimelineTrack[]): boolean {
    if (clip.kind !== "video" && clip.kind !== "image") return false;
    if (clip.overlay) return true;
    return tracks.some((t) => t.id === clip.trackId && t.kind === "overlay");
}

export function normalizeOverlayLayout(raw: TimelineOverlayLayout | undefined, kind: TimelineClip["kind"] = "image"): TimelineOverlayLayout {
    const base = defaultOverlayLayoutForClip(kind);
    const merged: TimelineOverlayLayout = raw ? { ...base, ...raw } : base;
    const width = Math.max(0.04, Math.min(1, Number.isFinite(merged.width) ? merged.width : base.width));
    const height = Math.max(0.04, Math.min(1, Number.isFinite(merged.height) ? merged.height : base.height));
    const x = Math.max(0, Math.min(1 - width, Number.isFinite(merged.x) ? merged.x : base.x));
    const y = Math.max(0, Math.min(1 - height, Number.isFinite(merged.y) ? merged.y : base.y));
    const shape: TimelineOverlayShape = merged.shape === "circle" || merged.shape === "rounded" ? merged.shape : "rect";
    const opacity = Math.max(0.05, Math.min(1, Number.isFinite(merged.opacity) ? (merged.opacity as number) : 1));
    const rawBorderWidth = raw ? (raw.borderWidth ?? 0) : (base.borderWidth ?? 0);
    const borderWidth = Math.max(0, Math.min(24, Math.round(Number.isFinite(rawBorderWidth) ? rawBorderWidth : 0)));
    const borderColor = merged.borderColor?.trim() || "#FFFFFF";
    return {
        x: Number(x.toFixed(4)),
        y: Number(y.toFixed(4)),
        width: Number(width.toFixed(4)),
        height: Number(height.toFixed(4)),
        shape,
        opacity: Number(opacity.toFixed(2)),
        borderWidth,
        ...(borderWidth > 0 ? { borderColor } : {}),
    };
}

/**
 * Returns all visible overlay clips active at `timeMs`, ordered bottom-to-top so
 * DOM paint order matches FFmpeg `overlay` filter stacking order.
 */
export function resolveActiveOverlayClips(
    clips: readonly TimelineClip[],
    tracks: readonly TimelineTrack[],
    timeMs: number,
): TimelineClip[] {
    const trackMap = new Map(tracks.map((track) => [track.id, track]));
    return clips
        .filter((clip) => {
            if (clip.kind !== "video" && clip.kind !== "image") return false;
            const track = trackMap.get(clip.trackId);
            if (track?.visible === false) return false;
            if (track?.kind !== "overlay" && !clip.overlay) return false;
            return timeMs >= clip.startMs && timeMs < clip.startMs + clip.durationMs;
        })
        .sort((a, b) => {
            const orderA = trackMap.get(a.trackId)?.order ?? 0;
            const orderB = trackMap.get(b.trackId)?.order ?? 0;
            if (orderA !== orderB) return orderA - orderB;
            if (a.startMs !== b.startMs) return a.startMs - b.startMs;
            return a.id.localeCompare(b.id);
        });
}

/**
 * Computes exact CSS overlay frame geometry matching backend `editing.OverlayPixelBox`.
 */
export function computeOverlayPreviewStyle(
    layout: TimelineOverlayLayout,
    outW: number,
    outH: number,
    fadeMultiplier = 1,
): CSSProperties {
    const safeW = Math.max(1, outW);
    const safeH = Math.max(1, outH);
    const isCircle = layout.shape === "circle";
    let wPct = layout.width * 100;
    let hPct = layout.height * 100;
    if (isCircle) {
        const dPx = Math.min(layout.width * safeW, layout.height * safeH);
        wPct = (dPx / safeW) * 100;
        hPct = (dPx / safeH) * 100;
    }
    const leftPct = Math.max(0, Math.min(100 - wPct, layout.x * 100));
    const topPct = Math.max(0, Math.min(100 - hPct, layout.y * 100));
    const opacity = Math.max(0, Math.min(1, (layout.opacity ?? 1) * fadeMultiplier));
    const borderRadius = isCircle ? "50%" : layout.shape === "rounded" ? "12px" : "0px";
    const borderWidth = isCircle && layout.borderWidth && layout.borderWidth > 0
        ? Math.max(1, Math.round((layout.borderWidth / Math.max(360, safeH)) * 240))
        : 0;
    return {
        position: "absolute",
        left: `${leftPct.toFixed(3)}%`,
        top: `${topPct.toFixed(3)}%`,
        width: `${wPct.toFixed(3)}%`,
        height: `${hPct.toFixed(3)}%`,
        borderRadius,
        opacity,
        overflow: "hidden",
        ...(borderWidth > 0 ? { border: `${borderWidth}px solid ${layout.borderColor || "#FFFFFF"}`, boxShadow: "0 4px 16px rgba(0,0,0,0.45)" } : {}),
    };
}

/**
 * Toggles a media clip between the foreground `overlay` track (PiP / sticker / card)
 * and the main visual track (`video-1`), creating `overlay-1` on demand.
 */
export function toggleClipOverlayInProject(project: TimelineProject, clipId: string): TimelineProject {
    const target = project.clips.find((c) => c.id === clipId);
    if (!target || (target.kind !== "video" && target.kind !== "image")) return project;
    const currentlyOverlay = isOverlayClip(target, project.tracks);

    if (currentlyOverlay) {
        const mainTrack = project.tracks.find((t) => t.kind === "video") || project.tracks.find((t) => t.id === DEFAULT_VIDEO_TRACK_ID);
        if (!mainTrack) return project;
        const nextClips = project.clips.map((c) => {
            if (c.id !== clipId) return c;
            const { overlay: _removed, ...rest } = c;
            return { ...rest, trackId: mainTrack.id };
        });
        return { ...project, clips: nextClips };
    }

    let tracks = project.tracks;
    const clipEnd = target.startMs + target.durationMs;
    const existingOverlayTracks = tracks.filter((t) => t.kind === "overlay").sort((a, b) => a.order - b.order);
    let overlayTrack = existingOverlayTracks.find((track) => (
        !project.clips.some((c) => c.id !== clipId && c.trackId === track.id && c.startMs < clipEnd && c.startMs + c.durationMs > target.startMs)
    ));
    if (!overlayTrack) {
        const minOrder = tracks.reduce((min, t) => Math.min(min, t.order), 0);
        const nextIndex = existingOverlayTracks.length + 1;
        const nextId = nextIndex === 1 ? DEFAULT_OVERLAY_TRACK_ID : `overlay-${nextIndex}`;
        overlayTrack = { id: nextId, kind: "overlay", label: `叠画 ${nextIndex}`, order: minOrder - 1 };
        tracks = [overlayTrack, ...tracks];
    }
    const defaultLayout = defaultOverlayLayoutForClip(target.kind);
    const nextClips = project.clips.map((c) => {
        if (c.id !== clipId) return c;
        const { transitionIn: _removedTrans, ...rest } = c;
        return {
            ...rest,
            trackId: overlayTrack!.id,
            volume: 0,
            overlay: normalizeOverlayLayout(c.overlay || defaultLayout, c.kind),
        };
    });
    return { ...project, tracks, clips: nextClips };
}

