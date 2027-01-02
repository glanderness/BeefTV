// 时间线轨道管理（移植自 lingji-cut 的 timeline-tracks.ts，按本项目类型精简）。
// 默认三轨：视频轨、音频轨、字幕轨；提供轨道查询与规范化。

import type { TimelineProject, TimelineTrack } from "@/types/timeline";

export const DEFAULT_VIDEO_TRACK_ID = "video-1";
export const DEFAULT_AUDIO_TRACK_ID = "audio-1";
export const DEFAULT_SUBTITLE_TRACK_ID = "subtitle-1";

const DEFAULT_TRACK_LABEL_EN: Record<string, string> = {
    视频: "Video",
    音频: "Audio",
    字幕: "Subtitles",
    文字: "Text",
    图片: "Image",
    叠画: "Overlay",
};

const TRACK_ACRONYMS = new Set([
    "BGM", "SFX", "VO", "OST", "AI", "UI", "HD", "4K", "3D", "HUD", "FPS", "HDR", "LUT",
    "VFX", "SRT", "VTT", "ADR", "TV", "CG", "RGB",
]);

function trackKindPrefix(kind: TimelineTrack["kind"]): string {
    if (kind === "video") return "V";
    if (kind === "overlay") return "O";
    if (kind === "audio") return "A";
    if (kind === "image") return "I";
    if (kind === "text") return "T";
    return "S";
}

function toTitleCaseLabel(label: string): string {
    return label.replace(/[A-Za-z0-9]+/g, (word) => {
        const upper = word.toUpperCase();
        if (TRACK_ACRONYMS.has(upper)) return upper;
        return upper.charAt(0) + upper.slice(1).toLowerCase();
    });
}

/** Translate default Chinese track names (e.g. "音频 1") for English UI without mutating saved project data. */
export function localizeDefaultTrackLabel(label: string, en: boolean): string {
    if (!en) return label;
    const match = label.trim().match(/^(视频|音频|字幕|文字|图片|叠画)\s*(\d+)$/);
    if (!match) return label;
    return `${DEFAULT_TRACK_LABEL_EN[match[1]]} ${match[2]}`;
}

/** Format track badge code (e.g. "V1", "S1", "A1") and clean display name without mutating saved data. */
export function formatTimelineTrackDisplay(
    track: Pick<TimelineTrack, "kind" | "label">,
    kindIndex: number,
    en: boolean,
): { code: string; label: string } {
    const prefix = trackKindPrefix(track.kind);
    const index = Math.max(1, Math.trunc(kindIndex) || 1);
    const code = `${prefix}${index}`;
    const rawTrimmed = track.label.trim();
    const base = en ? localizeDefaultTrackLabel(rawTrimmed, true) : rawTrimmed;
    const stripped = base.replace(new RegExp(`^${prefix}\\d+\\s*[·•:\\-–—]\\s*`, "i"), "").trim();
    let label = stripped || base;

    const defaultNumbered = en
        ? label.match(/^(Video|Audio|Subtitles|Text|Image|Overlay)\s+(\d+)$/i)
        : label.match(/^(视频|音频|字幕|文字|图片|叠画)\s*(\d+)$/);
    if (defaultNumbered && Number(defaultNumbered[2]) === index) {
        label = defaultNumbered[1];
    }

    if (
        en &&
        /[A-Z]/.test(label) &&
        !/[a-z]/.test(label) &&
        !/[\u4e00-\u9fff]/.test(label) &&
        (/\s/.test(label) || label.length > 4)
    ) {
        label = toTitleCaseLabel(label);
    }
    return { code, label };
}

export function createDefaultTracks(): TimelineTrack[] {
    return [
        { id: DEFAULT_VIDEO_TRACK_ID, kind: "video", label: "视频 1", order: 0 },
        { id: DEFAULT_AUDIO_TRACK_ID, kind: "audio", label: "音频 1", order: 1 },
        { id: DEFAULT_SUBTITLE_TRACK_ID, kind: "subtitle", label: "字幕 1", order: 2 },
    ];
}

export function getVisualTracks(tracks: TimelineTrack[]): TimelineTrack[] {
    return tracks.filter((track) => track.kind === "video" || track.kind === "image" || track.kind === "text").sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export function getAudioTracks(tracks: TimelineTrack[]): TimelineTrack[] {
    return tracks.filter((track) => track.kind === "audio").sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export function getSubtitleTracks(tracks: TimelineTrack[]): TimelineTrack[] {
    return tracks.filter((track) => track.kind === "subtitle").sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export function getTracksByKind(tracks: TimelineTrack[], kind: TimelineTrack["kind"]): TimelineTrack[] {
    return tracks.filter((track) => track.kind === kind).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

/** 保留已有轨道身份，仅为缺少的类型补默认轨。 */
export function normalizeTimelineProject(timeline: Partial<TimelineProject> | null | undefined): TimelineProject {
    const rawTracks = Array.isArray(timeline?.tracks) ? timeline.tracks : [];
    const seen = new Set<string>();
    const deduped = rawTracks.filter((track) => {
        if (seen.has(track.id)) return false;
        seen.add(track.id);
        return true;
    });
    const baseTracks = createDefaultTracks();
    const names: Record<TimelineTrack["kind"], string> = { video: "视频", image: "图片", overlay: "叠画", audio: "音频", subtitle: "字幕", text: "文字" };
    const counts = new Map<string, number>();
    const tracks = deduped.map((track, index) => {
        const number = (counts.get(track.kind) ?? 0) + 1;
        counts.set(track.kind, number);
        return { ...track, label: track.label?.trim() || `${names[track.kind]} ${number}`, order: Number.isFinite(track.order) ? track.order : index };
    });
    for (const track of baseTracks) {
        if (!tracks.some((item) => item.kind === track.kind) && !seen.has(track.id)) {
            tracks.push({ ...track, order: Math.max(-1, ...tracks.map((item) => item.order)) + 1 });
        }
    }
    const clips = Array.isArray(timeline?.clips) ? timeline.clips : [];
    const durationMs = clips.reduce((max, clip) => Math.max(max, clip.startMs + clip.durationMs), 0);
    const dismissedNodeIds = Array.isArray(timeline?.dismissedNodeIds)
        ? Array.from(new Set(timeline.dismissedNodeIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)))
        : [];
    return {
        version: 2,
        tracks,
        clips,
        durationMs,
        updatedAt: timeline?.updatedAt,
        ...(dismissedNodeIds.length > 0 ? { dismissedNodeIds } : {}),
        ...(timeline?.output ? { output: { ...timeline.output } } : {}),
    };
}
