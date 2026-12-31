import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { Captions, ChevronDown, Image as ImageIcon, Loader2, MessageSquarePlus, Music2, Pause, Play, StepBack, StepForward, Type, Upload, Video } from "lucide-react";
import { l } from "@/i18n";

import { resolveEffectiveOutputOptions } from "@/lib/timeline/timeline-output-presets";
import { canvasThemes } from "@/lib/canvas-theme";
import { acquireCanvasVideoSource } from "@/services/canvas-video-source";
import { resolveImageUrl } from "@/services/image-storage";
import { cacheResourceImagePreviewObjectUrl } from "@/services/resource-blob-cache";
import { findAdjacentVisualNeighbors, resolvePreviewCrossfade } from "@/lib/timeline/timeline-canonical-plan";
import { resolveActiveOverlayClips } from "@/lib/timeline/timeline-overlay";
import { formatTimelineTime, getTimelineClipTitle, getTimelinePreviewMediaSource, getTimelinePreviewPlaceholder, resolveActiveVisualClip } from "@/lib/timeline/timeline-view";
import { rasterizeTimelineSubtitle } from "@/lib/timeline/timeline-subtitle-image";
import { useTimelinePreviewPlayback } from "@/hooks/use-timeline-preview-playback";
import type { TimelineClip, TimelineOverlayLayout, TimelineProject, TimelineTrack } from "@/types/timeline";
import type { CanvasNodeData } from "@/types/canvas";

import { TimelineOverlayPreviewLayer } from "./canvas-timeline-overlay-layer";
import { TimelineResizeHandle } from "./canvas-timeline-resize";

type CanvasTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

type CanvasTimelinePreviewProps = {
    toolbar?: ReactNode;
    clips: TimelineClip[];
    tracks?: TimelineTrack[];
    output?: TimelineProject["output"];
    nodes: CanvasNodeData[];
    playheadMs: number;
    seekSeq?: number;
    playing: boolean;
    theme: CanvasTheme;
    onTogglePlay: () => void;
    onRequestPause: () => void;
    onPlayheadChange: (ms: number) => void;
    properties?: ReactNode;
    subtitleEditor?: ReactNode;
    onTriggerUpload?: () => void;
    onUploadFiles?: (files: FileList) => void;
    onSeek?: (ms: number) => void;
    onStepFrame?: (direction: -1 | 1) => void;
    onSelectClip?: (clipId: string) => void;
    selectedIds?: ReadonlySet<string>;
    onRequestRegionComment?: () => void;
    onUpdateClipOverlay?: (clipId: string, next: TimelineOverlayLayout) => void;
};

const EMPTY_TRACKS: TimelineTrack[] = [];
const clipIcons = { video: Video, audio: Music2, subtitle: Captions, text: Type, image: ImageIcon };

type TimelinePreviewMediaProps = {
    clip: TimelineClip;
    nodes: CanvasNodeData[];
    videoRef: RefObject<HTMLVideoElement | null>;
    opacity: number;
    mediaOpacity: number;
    outgoing: boolean;
    syncVideo: (forceSeek?: boolean) => void;
    onSourceError: (clip: TimelineClip, outgoing: boolean, hasSource: boolean) => void;
};

function TimelinePreviewMedia({ clip, nodes, videoRef, opacity, mediaOpacity, outgoing, syncVideo, onSourceError }: TimelinePreviewMediaProps) {
    const { storageKey, fallback } = getTimelinePreviewMediaSource(clip, nodes);
    const hasSource = Boolean(storageKey || fallback);
    const key = JSON.stringify([clip.kind, storageKey, fallback]);
    const [resolved, setResolved] = useState<{ key: string; url: string; usedPreview?: boolean }>();
    const [loadedUrl, setLoadedUrl] = useState("");
    const fallbackAttemptedRef = useRef<string>("");
    const sourceContext = useRef({ clip, outgoing, onSourceError });
    sourceContext.current = { clip, outgoing, onSourceError };

    useEffect(() => {
        const controller = new AbortController();
        let release: (() => void) | undefined;
        const fail = () => {
            if (controller.signal.aborted) return;
            setResolved({ key, url: "" });
            const context = sourceContext.current;
            context.onSourceError(context.clip, context.outgoing, hasSource);
        };
        if (!hasSource) {
            fail();
        } else if (clip.kind === "video") {
            void acquireCanvasVideoSource(storageKey, fallback, controller.signal).then((source) => {
                if (controller.signal.aborted) { source.release(); return; }
                release = source.release;
                setResolved({ key, url: source.url });
            }).catch(fail);
        } else {
            const loadImage = async () => {
                if (storageKey) {
                    const previewUrl = await cacheResourceImagePreviewObjectUrl(storageKey, 1024).catch(() => "");
                    if (controller.signal.aborted) return;
                    if (previewUrl) {
                        setResolved({ key, url: previewUrl, usedPreview: true });
                        return;
                    }
                }
                const fullUrl = await resolveImageUrl(storageKey, fallback);
                if (controller.signal.aborted) return;
                if (fullUrl) setResolved({ key, url: fullUrl, usedPreview: false });
                else fail();
            };
            void loadImage().catch(fail);
        }
        return () => { controller.abort(); release?.(); };
    }, [clip.kind, fallback, hasSource, key, storageKey]);

    const current = resolved?.key === key ? resolved : undefined;
    const url = current?.url || "";
    const imageLoaded = Boolean(url && loadedUrl === url);
    const fitClass = clip.fitMode === "cover" ? "object-cover" : "object-contain";
    const handleImageError = () => {
        if (current?.usedPreview && fallbackAttemptedRef.current !== key) {
            fallbackAttemptedRef.current = key;
            void resolveImageUrl(storageKey, fallback)
                .then((fullUrl) => {
                    if (fullUrl) setResolved({ key, url: fullUrl, usedPreview: false });
                    else {
                        setResolved({ key, url: "" });
                        sourceContext.current.onSourceError(sourceContext.current.clip, sourceContext.current.outgoing, hasSource);
                    }
                })
                .catch(() => {
                    setResolved({ key, url: "" });
                    sourceContext.current.onSourceError(sourceContext.current.clip, sourceContext.current.outgoing, hasSource);
                });
            return;
        }
        sourceContext.current.onSourceError(sourceContext.current.clip, sourceContext.current.outgoing, hasSource);
    };
    return (
        <div className="absolute inset-0 grid place-items-center bg-black" style={{ opacity }}>
            {url && clip.kind === "video" ? (
                <video
                    key={key}
                    ref={videoRef}
                    className={`block h-full w-full ${fitClass}`}
                    style={{ opacity: mediaOpacity }}
                    src={url}
                    playsInline
                    preload="auto"
                    onLoadedMetadata={() => syncVideo(true)}
                    onCanPlay={() => syncVideo(false)}
                    onError={() => syncVideo(false)}
                />
            ) : url ? (
                <>
                    {!imageLoaded && !outgoing ? (
                        <div className="pointer-events-none absolute inset-0 grid place-items-center">
                            <Loader2 className="size-5 animate-spin text-white/60" aria-hidden="true" />
                        </div>
                    ) : null}
                    <img
                        ref={(el) => {
                            if (el && el.complete && el.naturalWidth > 0 && loadedUrl !== url) {
                                setLoadedUrl(url);
                            }
                        }}
                        className={`block h-full w-full ${fitClass} transition-opacity duration-150`}
                        style={{ opacity: imageLoaded ? mediaOpacity : 0 }}
                        src={url}
                        alt={outgoing ? "" : clip.title || "图片片段"}
                        data-timeline-image-preview
                        onLoad={() => setLoadedUrl(url)}
                        onError={handleImageError}
                    />
                </>
            ) : !outgoing ? (
                <div className="self-end px-4 pb-3 text-center text-xs text-white/70">
                    {getTimelinePreviewPlaceholder({ hasClip: true, hasSource, hasVideoUrl: false, failed: resolved?.key === key })}
                </div>
            ) : null}
        </div>
    );
}

/**
 * 时间线弹窗的所见即所得预览：显示播放头所在视频或图片片段，并叠加当前字幕。
 * 同一时钟同步视频、静帧与独立音轨；右侧保留片段列表与选中素材的属性。
 */
export function CanvasTimelinePreview({
    toolbar,
    clips,
    tracks = EMPTY_TRACKS,
    output,
    nodes,
    playheadMs,
    seekSeq,
    playing,
    theme,
    onTogglePlay,
    onRequestPause,
    onPlayheadChange,
    properties,
    subtitleEditor,
    onTriggerUpload,
    onUploadFiles,
    onSeek,
    onStepFrame,
    onSelectClip,
    selectedIds,
    onRequestRegionComment,
    onUpdateClipOverlay,
}: CanvasTimelinePreviewProps) {
    const previewRef = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    // 选中后属性区会占用列表空间，只在列表内滚动，避免带动整个编辑器。
    useLayoutEffect(() => {
        const list = listRef.current;
        if (selectedIds?.size !== 1 || !list) return;
        const reveal = () => {
            const selected = list.querySelector<HTMLElement>('button[aria-pressed="true"]');
            if (!selected) return;
            const row = selected.getBoundingClientRect();
            const box = list.getBoundingClientRect();
            if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom;
            else if (row.top < box.top) list.scrollTop += row.top - box.top;
            if (row.right > box.right) list.scrollLeft += row.right - box.right;
            else if (row.left < box.left) list.scrollLeft += row.left - box.left;
        };
        reveal();
        const observer = new ResizeObserver(reveal);
        observer.observe(list);
        return () => observer.disconnect();
    }, [selectedIds]);
    const [playerWidth, setPlayerWidth] = useState<number | null>(null);
    const [mobilePropertiesOpen, setMobilePropertiesOpen] = useState(false);
    const [dragOver, setDragOver] = useState(false);
    const orderedClips = useMemo(() => [...clips]
        .sort((a, b) => a.startMs - b.startMs)
        .map(clip => ({ clip, title: clip.text || getTimelineClipTitle(clip, nodes) })), [clips, nodes]);
    const endMs = useMemo(() => clips.reduce((end, clip) => Math.max(end, clip.startMs + clip.durationMs), 0), [clips]);
    const videoRef = useRef<HTMLVideoElement>(null);
    const outgoingVideoRef = useRef<HTMLVideoElement>(null);
    const [playbackError, setPlaybackError] = useState("");
    const [subtitleImage, setSubtitleImage] = useState<{ key: string; url?: string; error?: string } | null>(null);
    // 复用统一输出规格解析：显式预设直接透传，「自适应首素材」时按首个可见素材尺寸预览，缺省回退 1920×1080。
    const effectiveOutput = useMemo(
        () => resolveEffectiveOutputOptions({ version: 2, tracks, clips, durationMs: 0, output }, nodes),
        [clips, nodes, output, tracks],
    );
    const outputWidth = effectiveOutput.width || 1920;
    const outputHeight = effectiveOutput.height || 1080;
    const activeVisualClip = useMemo(
        () => resolveActiveVisualClip(clips, tracks, playheadMs),
        [clips, playheadMs, tracks],
    );
    const activeOverlayClips = useMemo(
        () => resolveActiveOverlayClips(clips, tracks, playheadMs),
        [clips, playheadMs, tracks],
    );
    const activeOverlaySummary = useMemo(
        () => activeOverlayClips.map((ov) => `${getTimelineClipTitle(ov, nodes)}(${ov.id})`).join("、"),
        [activeOverlayClips, nodes],
    );
    const crossfade = resolvePreviewCrossfade(activeVisualClip, clips, tracks, playheadMs, effectiveOutput.fps);
    const outgoingClip = crossfade?.outgoing;
    const visualOpacity = useMemo(() => {
        if (!activeVisualClip) return 1;
        const { prev, next } = findAdjacentVisualNeighbors(clips, tracks, activeVisualClip.id, effectiveOutput.fps || 30);
        let opacity = 1;
        const localMs = Math.max(0, playheadMs - activeVisualClip.startMs);
        if (activeVisualClip.transitionIn?.type === "dip_to_black") {
            const d = activeVisualClip.transitionIn.durationMs;
            const fadeInMs = prev ? d - Math.floor(d / 2) : d;
            if (fadeInMs > 0 && localMs < fadeInMs) {
                opacity = Math.min(opacity, localMs / fadeInMs);
            }
        }
        if (next?.transitionIn?.type === "dip_to_black") {
            const fadeOutMs = Math.floor(next.transitionIn.durationMs / 2);
            const remainingMs = activeVisualClip.durationMs - localMs;
            if (fadeOutMs > 0 && remainingMs < fadeOutMs) {
                opacity = Math.min(opacity, Math.max(0, remainingMs / fadeOutMs));
            }
        }
        return Math.max(0, Math.min(1, opacity));
    }, [activeVisualClip, clips, effectiveOutput.fps, playheadMs, tracks]);
    const visibleTracks = useMemo(() => new Map(tracks.map(track => [track.id, track.visible !== false])), [tracks]);
    const activeSubtitleClip = useMemo(
        () => clips.find((clip) => clip.kind === "subtitle" && visibleTracks.get(clip.trackId) !== false && playheadMs >= clip.startMs && playheadMs < clip.startMs + clip.durationMs && Boolean(clip.text?.trim())) || null,
        [clips, playheadMs, visibleTracks],
    );
    const subtitleText = output?.burnSubtitles === false ? "" : activeSubtitleClip?.text || "";
    const subtitleId = activeSubtitleClip?.id;
    // 同一句的文字或样式变化时保留上一帧，切换到其他字幕时立即隐藏。
    useEffect(() => {
        if (!subtitleText || !subtitleId) {
            setSubtitleImage(null);
            return;
        }
        let cancelled = false;
        void rasterizeTimelineSubtitle(subtitleText, outputWidth, outputHeight, output?.subtitleStyle).then(bytes => {
            if (cancelled) return;
            const url = URL.createObjectURL(new Blob([new Uint8Array(bytes).buffer], { type: "image/png" }));
            setSubtitleImage({ key: subtitleId, url });
        }).catch((error: unknown) => {
            if (!cancelled) setSubtitleImage({ key: subtitleId, error: error instanceof Error ? error.message : l("字幕预览失败", "Caption preview failed") });
        });
        return () => { cancelled = true; };
    }, [subtitleText, subtitleId, outputWidth, outputHeight, output?.subtitleStyle]);
    useEffect(() => {
        const url = subtitleImage?.url;
        return () => { if (url) URL.revokeObjectURL(url); };
    }, [subtitleImage?.url]);

    const currentSubtitleImage = subtitleText && subtitleImage?.key === subtitleId ? subtitleImage : null;
    const { syncVideoMetadata, markVideoSourceFailed } = useTimelinePreviewPlayback({
        clips,
        tracks,
        nodes,
        playheadMs,
        seekSeq,
        playing,
        videoRef,
        activeVideoClipId: activeVisualClip?.kind === "video" ? activeVisualClip.id : null,
        outgoingVideoRef,
        outgoingVideoClipId: outgoingClip?.kind === "video" ? outgoingClip.id : null,
        fps: effectiveOutput.fps,
        onPlayheadChange,
        onRequestPause,
        onPlaybackError: setPlaybackError,
    });

    useEffect(() => setPlaybackError(""), [activeVisualClip?.id]);

    const handleSourceError: TimelinePreviewMediaProps["onSourceError"] = (clip, outgoing, hasSource) => {
        if (clip.kind === "video") markVideoSourceFailed(clip.id);
        if (outgoing || !hasSource) return;
        if (clip.kind === "video") {
            setPlaybackError(l("视频预览未能载入，请重新打开剪辑后重试。", "Video preview failed to load. Reopen the timeline and try again."));
            onRequestPause();
        } else {
            setPlaybackError(l("图片预览未能载入，请检查原素材。", "Image preview failed to load. Check the source asset."));
        }
    };

    const previewDisplay = useMemo(() => {
        const ratio = outputWidth / outputHeight;
        const inverse = outputHeight / outputWidth;
        return {
            width: `min(100cqw, calc(100cqh * ${ratio}))`,
            height: `min(100cqh, calc(100cqw * ${inverse}))`,
        };
    }, [outputWidth, outputHeight]);

    const hasClips = clips.length > 0;

    return (
        <div ref={previewRef} className="canvas-timeline-preview"
            style={playerWidth === null ? undefined : { "--tl-player-width": `clamp(300px, ${playerWidth}px, calc(100% - 244px))` } as CSSProperties}>
            {toolbar ? (
                <TimelineResizeHandle className="timeline-preview-divider" axis="horizontal" label={l("调整预览与片段列表宽度", "Resize preview and clip list")}
                    measure={() => {
                        const player = previewRef.current?.querySelector<HTMLElement>(".timeline-player");
                        const review = previewRef.current?.querySelector<HTMLElement>(".timeline-review");
                        if (!player || !review) return null;
                        const value = player.offsetWidth;
                        return { value, min: 300, max: Math.max(300, value + review.offsetWidth - 220) };
                    }}
                    onResize={setPlayerWidth}
                />
            ) : null}
            <div className="timeline-player">
                <div className="canvas-timeline-preview-monitor relative grid place-items-center overflow-hidden"
                    style={{ containerType: "size", height: "var(--tl-monitor-height, 240px)" }} data-canvas-no-zoom>
                    {hasClips ? (
                        <>
                            {activeVisualClip || activeOverlayClips.length > 0 || subtitleText ? (
                                <div
                                    className="relative bg-black"
                                    data-timeline-output-frame
                                    data-timeline-playhead-ms={Math.round(playheadMs)}
                                    data-timeline-active-clip-id={activeVisualClip?.id || ""}
                                    data-timeline-active-clip-node-id={activeVisualClip?.nodeId || ""}
                                    data-timeline-active-clip-title={activeVisualClip ? getTimelineClipTitle(activeVisualClip, nodes) : ""}
                                    data-timeline-active-overlays={activeOverlaySummary}
                                    data-timeline-active-subtitle-text={subtitleText}
                                    style={previewDisplay}
                                >
                                    {[outgoingClip, activeVisualClip].map((clip, index) => clip && (
                                        <TimelinePreviewMedia
                                            key={clip.id}
                                            clip={clip}
                                            nodes={nodes}
                                            videoRef={index === 0 ? outgoingVideoRef : videoRef}
                                            opacity={index === 0 ? 1 : crossfade?.progress ?? 1}
                                            mediaOpacity={index === 0 ? 1 : visualOpacity}
                                            outgoing={index === 0}
                                            syncVideo={syncVideoMetadata}
                                            onSourceError={handleSourceError}
                                        />
                                    ))}
                                    <TimelineOverlayPreviewLayer
                                        overlays={activeOverlayClips}
                                        nodes={nodes}
                                        playheadMs={playheadMs}
                                        playing={playing}
                                        outW={outputWidth}
                                        outH={outputHeight}
                                        selectedIds={selectedIds}
                                        onSelectClip={onSelectClip}
                                        onUpdateClipOverlay={onUpdateClipOverlay}
                                    />
                                    {currentSubtitleImage?.url ? <img className="pointer-events-none absolute inset-0 z-[8] h-full w-full" src={currentSubtitleImage.url} alt="" data-timeline-subtitle-preview /> : null}
                                </div>
                            ) : (
                                <div className="self-end px-4 pb-3 text-center text-xs text-white/70">
                                    {getTimelinePreviewPlaceholder({ hasClip: false, hasSource: false, hasVideoUrl: false, failed: false })}
                                </div>
                            )}
                            <button
                                type="button"
                                data-caption-active={Boolean(subtitleText)} className="timeline-play absolute inset-0 z-10 grid place-items-center" data-playing={playing}
                                aria-label={playing ? l("暂停预览", "Pause preview") : l("播放预览", "Play preview")}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    setPlaybackError("");
                                    onTogglePlay();
                                }}
                            >
                                <span className="grid size-11 place-items-center rounded-full bg-black/45 text-white backdrop-blur transition hover:scale-105 hover:bg-black/65">
                                    {playing ? <Pause className="size-4 fill-current" /> : <Play className="size-4 fill-current" />}
                                </span>
                            </button>
                        </>
                    ) : (
                        <button type="button" className="timeline-upload" data-timeline-empty-state data-drag-over={dragOver}
                            aria-label={l("上传本地素材", "Upload local media")} onClick={onTriggerUpload}
                            onDragOver={(event) => {
                                if (!event.dataTransfer.types.includes("Files")) return;
                                event.preventDefault();
                                setDragOver(true);
                            }}
                            onDragLeave={(event) => {
                                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
                            }}
                            onDrop={(event) => {
                                event.preventDefault();
                                setDragOver(false);
                                if (event.dataTransfer.files.length) onUploadFiles?.(event.dataTransfer.files);
                            }}>
                            <Upload size={22} strokeWidth={1.6} />
                            <strong>{dragOver ? l("松开上传", "Drop to upload") : l("上传", "Upload")}</strong>
                        </button>
                    )}
                </div>
                {hasClips && onSeek && (
                    <div className="timeline-transport">
                        <button type="button" className="timeline-icon" aria-label={l("上一帧", "Previous frame")} title={l("上一帧", "Previous frame")} disabled={!onStepFrame || playheadMs <= 0} onClick={() => onStepFrame?.(-1)}>
                            <StepBack size={15} />
                        </button>
                        <button type="button" className="timeline-icon" aria-label={l("下一帧", "Next frame")} title={l("下一帧", "Next frame")} disabled={!onStepFrame || playheadMs >= endMs} onClick={() => onStepFrame?.(1)}>
                            <StepForward size={15} />
                        </button>
                        <input aria-label={l("预览进度", "Preview scrubber")} type="range" min={0} max={endMs} value={Math.min(playheadMs, endMs)}
                            aria-valuetext={formatTimelineTime(playheadMs)}
                            onKeyDown={(event) => {
                                if (!onStepFrame || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
                                event.preventDefault();
                                onStepFrame(event.key === "ArrowLeft" ? -1 : 1);
                            }}
                            onChange={(event) => onSeek(event.target.valueAsNumber)} />
                        <span>{formatTimelineTime(playheadMs)} / {formatTimelineTime(endMs)}</span>
                        {onRequestRegionComment ? (
                            <button
                                type="button"
                                data-testid="timeline-region-comment-btn"
                                className="timeline-output-trigger ml-2 inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
                                title={l("暂停并框选画面添加修改评论（⌘⇧L）", "Pause and select a frame region to comment (⌘⇧L)")}
                                aria-label={l("框选画面评论", "Comment on frame region")}
                                onClick={() => {
                                    onRequestPause();
                                    onRequestRegionComment();
                                }}
                            >
                                <MessageSquarePlus size={13} />
                                <span>{l("框选评论", "Comment")}</span>
                            </button>
                        ) : null}
                    </div>
                )}
            </div>
            {toolbar}
            <div className="timeline-review" data-properties-open={mobilePropertiesOpen}>
                <div className="timeline-list-heading">
                    <strong>{l("片段列表", "Clips")}</strong>
                    {properties && (
                        <button type="button" className="timeline-properties-trigger timeline-output-trigger"
                            aria-expanded={mobilePropertiesOpen} onClick={() => setMobilePropertiesOpen(value => !value)}>
                            {l("片段属性", "Properties")}<ChevronDown size={14} />
                        </button>
                    )}
                </div>
                <section className="timeline-index" aria-label={l("片段列表", "Clips")}>
                    <div className="thin-scrollbar" ref={listRef}>
                        {orderedClips.map(({ clip, title }) => {
                            const Icon = clipIcons[clip.kind];
                            const active = visibleTracks.get(clip.trackId) !== false && playheadMs >= clip.startMs && playheadMs < clip.startMs + clip.durationMs;
                            return (
                                <button key={clip.id} type="button" aria-current={active ? "time" : undefined}
                                    aria-pressed={selectedIds?.has(clip.id)} title={title}
                                    onClick={() => {
                                        onSeek?.(clip.startMs);
                                        onSelectClip?.(clip.id);
                                    }}>
                                    <Icon size={15} />
                                    <span className="truncate">{title || l("空字幕", "Empty caption")}</span>
                                    <span>{formatTimelineTime(clip.startMs)}</span>
                                </button>
                            );
                        })}
                    </div>
                </section>
                {properties}
                {subtitleEditor}
                {currentSubtitleImage?.error ? (
                    <div role="alert" className="text-xs break-words" style={{ color: theme.mode === "dark" ? "#fca5a5" : "#b91c1c" }}>
                        {currentSubtitleImage.error}
                    </div>
                ) : null}
                {playbackError ? (
                    <div role="alert" className="text-xs break-words" style={{ color: theme.mode === "dark" ? "#fca5a5" : "#b91c1c" }}>
                        {playbackError}
                    </div>
                ) : null}
            </div>
        </div>
    );
}
