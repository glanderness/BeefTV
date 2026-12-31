import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { Tooltip } from "@/components/ui/base/tooltip";
import {
    ArrowLeftToLine,
    AudioWaveform,
    MessageSquarePlus,
    FoldHorizontal,
    Eye,
    EyeOff,
    FolderOpen,
    Image as ImageIcon,
    Library,
    Lock,
    Magnet,
    Maximize2,
    Music2,
    Plus,
    Redo2,
    Scissors,
    Trash2,
    Undo2,
    Upload,
    Video,
    Volume2,
    VolumeX,
    ZoomIn,
    ZoomOut,
} from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";

import { TimelineClipFilmstrip } from "./canvas-timeline-clip-filmstrip";
import { TimelineResizeHandle } from "./canvas-timeline-resize";
import { CanvasTimelineRuler } from "./canvas-timeline-ruler";
import type { TimelineClipDragGuide } from "./use-timeline-clip-drag";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { formatTimelineTrackDisplay } from "@/lib/timeline/timeline-tracks";
import { formatTimelineTime, getTimelineClipTitle } from "@/lib/timeline/timeline-view";
import type { CanvasNodeData } from "@/types/canvas";
import type { TimelineClip, TimelineProject, TimelineTrack } from "@/types/timeline";
import { Button } from "@/components/ui/base/buttons";
import { l, useI18n } from "@/i18n";

export { CanvasTimelineInspector } from "./canvas-timeline-inspector";

const TRACK_ROW_HEIGHT = 38;
const MEDIA_TRACK_ROW_HEIGHT = 50;
function trackRowHeight(track: TimelineTrack) {
    return track.kind === "video" || track.kind === "image" || track.kind === "overlay" ? MEDIA_TRACK_ROW_HEIGHT : TRACK_ROW_HEIGHT;
}
export const TIMELINE_UPLOAD_ACCEPT = ".mp4,.mov,.m4v,.mkv,.webm,.avi,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus,.png,.jpg,.jpeg,.webp";

function nodeMenuIcon(type: CanvasNodeData["type"]) {
    if (type === "video") return <Video className="size-3.5 shrink-0" />;
    if (type === "image") return <ImageIcon className="size-3.5 shrink-0" />;
    return <Music2 className="size-3.5 shrink-0" />;
}

function TrackTool({ label, icon, pressed, onClick, hint }: {
    label: string;
    icon: ReactNode;
    pressed?: boolean;
    onClick: () => void;
    hint?: string;
}) {
    return (
        <Tooltip title={hint} delay={750} placement="bottom">
            <button type="button" className="timeline-edit-tool" aria-label={label} aria-pressed={pressed} onClick={onClick}>
                {icon}
                <span className="timeline-tool-label">{label}</span>
            </button>
        </Tooltip>
    );
}

type CanvasTimelineToolbarProps = {
    theme: CanvasTheme;
    playheadMs: number;
    onResetPlayhead?: () => void;
    canUndo: boolean;
    canRedo: boolean;
    onUndo: () => void;
    onRedo: () => void;
    snapEnabled: boolean;
    onToggleSnap: () => void;
    rippleEnabled: boolean;
    onToggleRipple: () => void;
    onCloseGaps: () => void;
    onAlignSourceBeats?: () => void;
    onZoomOut: () => void;
    onZoomIn: () => void;
    onFitZoom: () => void;
    addableNodes: CanvasNodeData[];
    onMenuOpenChange: (shown: boolean) => void;
    onAddNodeToTimeline: (node: CanvasNodeData) => void;
    onOpenAssetLibrary?: () => void;
    onOpenProjectAssets?: () => void;
    onUploadFiles: (files: FileList | null) => void;
    hasClips: boolean;
    onSplitClipAtPlayhead: () => void;
    selectedCount: number;
    onDeleteSelectedClip: () => void;
    onAddManualSubtitle?: () => void;
    autoSubtitleTrigger?: ReactNode;
    uploadInputRef: RefObject<HTMLInputElement | null>;
};

export function CanvasTimelineToolbar({
    theme,
    playheadMs,
    onResetPlayhead,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    snapEnabled,
    onToggleSnap,
    rippleEnabled,
    onToggleRipple,
    onCloseGaps,
    onAlignSourceBeats,
    onZoomOut,
    onZoomIn,
    onFitZoom,
    addableNodes,
    onMenuOpenChange,
    onAddNodeToTimeline,
    onOpenAssetLibrary,
    onOpenProjectAssets,
    onUploadFiles,
    hasClips,
    onSplitClipAtPlayhead,
    selectedCount,
    onDeleteSelectedClip,
    onAddManualSubtitle,
    autoSubtitleTrigger,
    uploadInputRef,
}: CanvasTimelineToolbarProps) {
    const countSuffix = addableNodes.length ? ` (${addableNodes.length})` : "";
    const addLabel = l(`添加素材${countSuffix}`, `Add media${countSuffix}`);
    const deleteLabel = selectedCount > 1 ? l(`删除 (${selectedCount})`, `Delete (${selectedCount})`) : l("删除片段", "Delete clip");

    const addMenuItems: NonNullable<MenuProps["items"]> = [
        ...(addableNodes.length
            ? [
                  {
                      key: "canvas-group",
                      type: "group" as const,
                      label: l(`画布上的素材（${addableNodes.length}）`, `Canvas media (${addableNodes.length})`),
                      children: addableNodes.map((item) => ({
                          key: `node-${item.id}`,
                          label: (
                              <span className="inline-flex max-w-56 items-center gap-2 truncate">
                                  {nodeMenuIcon(item.type)}
                                  {item.title || l("未命名素材", "Untitled media")}
                              </span>
                          ),
                          onClick: () => onAddNodeToTimeline(item),
                      })),
                  },
                  { type: "divider" as const, key: "canvas-divider" },
              ]
            : []),
        { key: "upload", label: l("上传本地文件", "Upload local file"), icon: <Upload className="size-3.5" />, onClick: () => uploadInputRef.current?.click() },
        ...(onOpenAssetLibrary ? [{ key: "library", label: l("从素材库选择", "Choose from Asset Library"), icon: <Library className="size-3.5" />, onClick: () => onOpenAssetLibrary() }] : []),
        ...(onOpenProjectAssets ? [{ key: "assets", label: l("从项目资产选择", "Choose from Project Assets"), icon: <FolderOpen className="size-3.5" />, onClick: () => onOpenProjectAssets() }] : []),
    ];

    return (
        <div className="canvas-timeline-toolbar media-editor-toolbar"
            style={{ "--tl-count-width": `${countSuffix.length}ch` } as CSSProperties}>
            <button
                type="button"
                title={l("回到时间线起点", "Jump to start")}
                aria-label={l(`当前播放头 ${formatTimelineTime(playheadMs)}，点击回到起点`, `Playhead at ${formatTimelineTime(playheadMs)}. Click to jump to start.`)}
                onClick={onResetPlayhead}
                className="timeline-time min-w-[78px] rounded-md px-2 py-1 text-center text-xs font-medium tabular-nums transition hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                style={{ borderColor: theme.toolbar.border, background: theme.node.fill, color: theme.accent.primary }}
            >
                {formatTimelineTime(playheadMs)}
            </button>
            <Tooltip title={l("撤销（⌘/Ctrl + Z）", "Undo (⌘/Ctrl + Z)")}>
                <Button size="sm" aria-label={l("撤销", "Undo")} disabled={!canUndo} icon={<Undo2 className="size-3.5" />} onClick={onUndo} />
            </Tooltip>
            <Tooltip title={l("重做（⇧ + ⌘/Ctrl + Z）", "Redo (⇧ + ⌘/Ctrl + Z)")}>
                <Button size="sm" aria-label={l("重做", "Redo")} disabled={!canRedo} icon={<Redo2 className="size-3.5" />} onClick={onRedo} />
            </Tooltip>
            <span aria-hidden="true" className="timeline-toolbar-divider" />
            <Dropdown trigger={["click"]} placement="bottomLeft" classNames={{ root: "timeline-media-popup" }} onOpenChange={onMenuOpenChange}
                align={{ overflow: { shiftX: true, adjustY: true } }}
                menu={{ items: addMenuItems, style: { maxHeight: "min(440px, 100dvh - 160px)", overflowY: "auto" } }}>
                <Button data-timeline-media-menu className="timeline-edit-tool" aria-label={addLabel} size="sm" icon={<Plus size={14} />}>
                    <span className="timeline-tool-label">{addLabel}</span>
                </Button>
            </Dropdown>
            <input
                ref={uploadInputRef}
                type="file"
                accept={TIMELINE_UPLOAD_ACCEPT}
                multiple
                className="hidden"
                onChange={(event) => {
                    onUploadFiles(event.target.files);
                    event.target.value = "";
                }}
            />
            <Tooltip delay={750} title={l("在播放头处分割（Ctrl / ⌘ + B）", "Split at playhead (Ctrl / ⌘ + B)")}>
                <Button size="sm" className="timeline-edit-tool" aria-label={l("分割", "Split")} icon={<Scissors size={14} />} disabled={!hasClips} onClick={onSplitClipAtPlayhead}>
                    <span className="timeline-tool-label">{l("分割", "Split")}</span>
                </Button>
            </Tooltip>
            {onAddManualSubtitle ? (
                <Tooltip delay={750} title={l("也可双击字幕轨添加", "Or double-click the subtitle track")}>
                    <Button size="sm" className="timeline-edit-tool" aria-label={l("添加字幕", "Add caption")} icon={<MessageSquarePlus size={14} />} onClick={onAddManualSubtitle}>
                        <span className="timeline-tool-label">{l("添加字幕", "Add caption")}</span>
                    </Button>
                </Tooltip>
            ) : null}
            {autoSubtitleTrigger}
            <Tooltip delay={750} title={l("删除选中片段（Delete / Backspace）", "Delete selected clip (Delete / Backspace)")}>
                <Button size="sm" variant="text" className="timeline-edit-tool" aria-label={deleteLabel} danger icon={<Trash2 size={14} />} disabled={selectedCount === 0} onClick={onDeleteSelectedClip}>
                    <span className="timeline-tool-label">{deleteLabel}</span>
                </Button>
            </Tooltip>
            <div role="group" aria-label={l("轨道工具", "Track tools")} className="timeline-track-tools">
                <TrackTool label={l("吸附", "Snap")} icon={<Magnet size={15} />} pressed={snapEnabled} onClick={onToggleSnap}
                    hint={snapEnabled ? l("关闭边缘吸附", "Disable edge snapping") : l("开启边缘吸附", "Enable edge snapping")} />
                <TrackTool label={l("自动左移", "Ripple edit")} icon={<ArrowLeftToLine size={15} />} pressed={rippleEnabled} onClick={onToggleRipple}
                    hint={rippleEnabled ? l("删除或缩短片段后，同轨后续片段自动左移", "Close gaps automatically when deleting or trimming") : l("自动左移已关闭，将保留空隙", "Ripple edit off — gaps are kept")} />
                <TrackTool label={l("收紧空隙", "Close gaps")} icon={<FoldHorizontal size={15} />} onClick={onCloseGaps} hint={l("收紧视频和音频片段间的空隙", "Close gaps between video and audio clips")} />
                {onAlignSourceBeats ? (
                    <TrackTool label={l("卡拍衔接", "Align beats")} icon={<AudioWaveform size={15} />} onClick={onAlignSourceBeats} hint={l("按原片单镜时长裁剪片段并加 0.1 秒接缝声音淡化", "Trim to source beats with 0.1s seam audio fade")} />
                ) : null}
                <i aria-hidden="true" />
                <TrackTool label={l("缩小时间线", "Zoom out")} icon={<ZoomOut size={16} />} onClick={onZoomOut} />
                <TrackTool label={l("放大时间线", "Zoom in")} icon={<ZoomIn size={16} />} onClick={onZoomIn} />
                <TrackTool label={l("适应", "Fit")} icon={<Maximize2 size={15} />} onClick={onFitZoom} hint={l("缩放至全部片段", "Zoom to fit all clips")} />
            </div>
        </div>
    );
}

type CanvasTimelineTrackAreaProps = {
    draft: TimelineProject;
    nodes?: CanvasNodeData[];
    theme: CanvasTheme;
    pxPerMs: number;
    durationMs: number;
    playheadMs: number;
    playing?: boolean;
    trackWidth: number;
    selectedClipIds: ReadonlySet<string>;
    dragGuide?: TimelineClipDragGuide | null;
    trackAreaRef: RefObject<HTMLDivElement | null>;
    scrollRef: RefObject<HTMLDivElement | null>;
    onSeek: (ms: number) => void;
    onSelectClips: (clipIds: string[], primaryId: string | null) => void;
    onClipPointerDown: (event: ReactPointerEvent<HTMLDivElement>, clipId: string, mode: "move" | "trim-start" | "trim-end") => void;
    onClipPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onClipPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onToggleTrackMute: (trackId: string) => void;
    onToggleTrackVisibility: (trackId: string) => void;
    onAddManualSubtitle?: (atMs?: number) => void;
    onUploadFiles: (files: FileList | null) => void;
    onViewportWidth: (width: number) => void;
};

export function CanvasTimelineTrackArea({
    draft,
    nodes = [],
    theme,
    pxPerMs,
    durationMs,
    playheadMs,
    playing = false,
    trackWidth,
    selectedClipIds,
    dragGuide = null,
    trackAreaRef,
    scrollRef,
    onSeek,
    onSelectClips,
    onClipPointerDown,
    onClipPointerMove,
    onClipPointerUp,
    onToggleTrackMute,
    onToggleTrackVisibility,
    onAddManualSubtitle,
    onUploadFiles,
    onViewportWidth,
}: CanvasTimelineTrackAreaProps) {
    const [dragOver, setDragOver] = useState(false);
    const [marqueeRect, setMarqueeRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
    const marqueeStartRef = useRef<{ pointerId: number; clientX: number; clientY: number; contentX: number; contentY: number; active: boolean } | null>(null);
    const labelsRef = useRef<HTMLDivElement>(null);
    const [labelsWidth, setLabelsWidth] = useState<number | null>(null);
    // 弹窗通过 Portal 延迟挂载，等滚动容器就绪后再测量。
    useEffect(() => {
        const container = trackAreaRef.current;
        if (!container) return;
        const measure = () => {
            const { clientWidth, offsetHeight, clientHeight } = container;
            if (clientWidth) onViewportWidth(clientWidth);
            if (labelsRef.current) labelsRef.current.style.paddingBottom = `${offsetHeight - clientHeight}px`;
        };
        measure();
        let measurementFrame = 0;
        const observer = new ResizeObserver(() => {
            cancelAnimationFrame(measurementFrame);
            measurementFrame = requestAnimationFrame(measure);
        });
        observer.observe(container);
        return () => {
            observer.disconnect();
            cancelAnimationFrame(measurementFrame);
        };
    }, [trackAreaRef, onViewportWidth]);

    // 播放中当播放头接近或超出当前水平视口边界时自动跟随滚动，避免用户看不到移动中的光标线。
    useEffect(() => {
        if (!playing) return;
        const container = trackAreaRef.current;
        if (!container || container.clientWidth <= 0) return;
        const x = Math.round(playheadMs * pxPerMs);
        const viewLeft = container.scrollLeft;
        const viewRight = viewLeft + container.clientWidth;
        const margin = Math.min(80, Math.round(container.clientWidth * 0.15));
        if (x > viewRight - margin || x < viewLeft) {
            container.scrollLeft = Math.max(0, x - Math.round(container.clientWidth * 0.25));
        }
    }, [playing, playheadMs, pxPerMs, trackAreaRef]);

    const handleBackgroundPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest("[data-timeline-clip-id], [data-timeline-ruler], button")) return;
        const container = scrollRef.current;
        if (!container) return;
        const rect = container.getBoundingClientRect();
        marqueeStartRef.current = {
            pointerId: event.pointerId,
            clientX: event.clientX,
            clientY: event.clientY,
            contentX: event.clientX - rect.left,
            contentY: event.clientY - rect.top,
            active: false,
        };
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // 合成指针环境不支持捕获时忽略
        }
    };

    const handleBackgroundPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        const start = marqueeStartRef.current;
        const container = scrollRef.current;
        if (!start || start.pointerId !== event.pointerId || !container) return;
        const dx = event.clientX - start.clientX;
        const dy = event.clientY - start.clientY;
        if (!start.active && Math.hypot(dx, dy) < 5) return;
        start.active = true;
        const rect = container.getBoundingClientRect();
        const currentX = event.clientX - rect.left;
        const currentY = event.clientY - rect.top;
        setMarqueeRect({
            left: Math.min(start.contentX, currentX),
            top: Math.min(start.contentY, currentY),
            width: Math.abs(currentX - start.contentX),
            height: Math.abs(currentY - start.contentY),
        });
        const selLeft = Math.min(start.clientX, event.clientX);
        const selRight = Math.max(start.clientX, event.clientX);
        const selTop = Math.min(start.clientY, event.clientY);
        const selBottom = Math.max(start.clientY, event.clientY);
        const hitIds: string[] = [];
        container.querySelectorAll<HTMLElement>("[data-timeline-clip-id]").forEach((el) => {
            const box = el.getBoundingClientRect();
            if (box.right >= selLeft && box.left <= selRight && box.bottom >= selTop && box.top <= selBottom) {
                const id = el.dataset.timelineClipId;
                if (id) hitIds.push(id);
            }
        });
        onSelectClips(hitIds, hitIds[hitIds.length - 1] ?? null);
    };

    const handleBackgroundPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
        const start = marqueeStartRef.current;
        if (!start || start.pointerId !== event.pointerId) return;
        marqueeStartRef.current = null;
        if (!start.active) {
            if (selectedClipIds.size > 0) {
                onSelectClips([], null);
            }
            const clickedMs = Math.min(Math.max(0, durationMs), Math.max(0, Math.round(start.contentX / Math.max(pxPerMs, 1e-6))));
            onSeek(clickedMs);
        }
        setMarqueeRect(null);
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
            try {
                event.currentTarget.releasePointerCapture(event.pointerId);
            } catch {
                // 指针已释放时忽略
            }
        }
    };

    const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
        if (!event.dataTransfer?.types?.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        if (!dragOver) setDragOver(true);
    };

    const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDragOver(false);
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDragOver(false);
        if (event.dataTransfer.files?.length) {
            onUploadFiles(event.dataTransfer.files);
        }
    };

    const renderTrackRow = (track: TimelineTrack) => {
        const clips = draft.clips.filter((clip) => clip.trackId === track.id).sort((a, b) => a.startMs - b.startMs);
        const hidden = track.visible === false;
        const isSubtitleTrack = track.kind === "subtitle";
        const rowHeight = trackRowHeight(track);
        const isDragTrack = dragGuide?.trackId === track.id;
        const insertLineX = isDragTrack && dragGuide.insertLineMs !== null
            ? Math.round(dragGuide.insertLineMs * pxPerMs)
            : null;
        return (
            <div
                key={track.id}
                data-timeline-track-row={track.id}
                data-track-hidden={hidden ? "true" : "false"}
                data-track-muted={track.muted ? "true" : "false"}
                className={`relative border-b transition-opacity ${hidden ? "opacity-40" : ""}`}
                style={{ height: rowHeight, borderColor: theme.timeline.trackBorder, background: theme.timeline.trackFill }}
                onDoubleClick={isSubtitleTrack && onAddManualSubtitle ? (event) => {
                    const target = event.target as HTMLElement | null;
                    if (target?.closest("[data-timeline-clip-id]")) return;
                    const rect = event.currentTarget.getBoundingClientRect();
                    const clickedMs = Math.max(0, Math.round((event.clientX - rect.left) / Math.max(pxPerMs, 1e-6)));
                    onAddManualSubtitle(clickedMs);
                } : undefined}
            >
                {isSubtitleTrack && clips.length === 0 && onAddManualSubtitle ? (
                    <div className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-xs" style={{ color: theme.node.muted }}>
                        {l("双击添加字幕", "Double-click to add caption")}
                    </div>
                ) : null}
                {track.kind === "audio" && clips.length === 0 && draft.clips.some((item) => item.kind === "video" && !draft.tracks.find((tr) => tr.id === item.trackId)?.muted) ? (
                    <div className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-xs" style={{ color: theme.node.muted }}>
                        {l("视频片段自带原声（可拖入独立配乐/音效）", "Video clips include embedded audio (drop music/SFX here)")}
                    </div>
                ) : null}
                {clips.map((clip) => (
                    <TimelineClipItem
                        key={clip.id}
                        clip={clip}
                        sourceNode={nodes.find((item) => item.id === clip.nodeId)}
                        nodes={nodes}
                        pxPerMs={pxPerMs}
                        isSelected={selectedClipIds.has(clip.id)}
                        isDraggedClip={dragGuide?.clipId === clip.id}
                        isDragTrack={isDragTrack}
                        theme={theme}
                        onClipPointerDown={onClipPointerDown}
                        onClipPointerMove={onClipPointerMove}
                        onClipPointerUp={onClipPointerUp}
                    />
                ))}
                {insertLineX !== null ? (
                    <div
                        data-timeline-insert-indicator
                        className="pointer-events-none absolute inset-y-0 z-30"
                        style={{ left: Math.max(0, insertLineX - 1), width: 2, background: theme.accent.primary }}
                    >
                        <span
                            className="absolute -left-[4px] top-0 size-2.5 rotate-45 rounded-[2px]"
                            style={{ background: theme.accent.primary }}
                        />
                        <span
                            className="absolute -left-[4px] bottom-0 size-2.5 rotate-45 rounded-[2px]"
                            style={{ background: theme.accent.primary }}
                        />
                    </div>
                ) : null}
                <div data-timeline-playhead className="pointer-events-none absolute inset-y-0 z-10" style={{ left: Math.round(playheadMs * pxPerMs), width: 2, background: theme.timeline.playhead }} />
            </div>
        );
    };

    const { isEn } = useI18n();
    const sortedTracks = draft.tracks.slice().sort((a, b) => a.order - b.order);
    const trackKindCounts = new Map<TimelineTrack["kind"], number>();
    return (
        <div
            data-drag-over={dragOver}
            className="timeline-editor-tracks relative flex shrink-0"
            style={labelsWidth === null ? undefined : { "--tl-labels-width": `${labelsWidth}px` } as CSSProperties}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
        >
            <div ref={labelsRef} onScroll={(event) => {
                const area = trackAreaRef.current;
                if (area && area.scrollTop !== event.currentTarget.scrollTop) area.scrollTop = event.currentTarget.scrollTop;
            }} className="timeline-track-labels flex shrink-0 flex-col overflow-hidden border-r" style={{ borderColor: theme.toolbar.border, background: theme.toolbar.panel }}>
                <div className="flex shrink-0 items-center border-b px-3 text-xs" style={{ height: 38, color: theme.node.muted, borderColor: theme.toolbar.border }}>{l("轨道", "Tracks")}</div>
                {sortedTracks.map((track) => {
                    const kindIndex = (trackKindCounts.get(track.kind) ?? 0) + 1;
                    trackKindCounts.set(track.kind, kindIndex);
                    const hidden = track.visible === false;
                    const muted = Boolean(track.muted);
                    const canMute = track.kind === "video" || track.kind === "audio";
                    const canToggleVisibility = track.kind !== "audio" || hidden;
                    const isSubTrack = track.kind === "subtitle";
                    const { code: trackCode, label: displayLabel } = formatTimelineTrackDisplay(track, kindIndex, isEn);
                    const accessibleLabel = `${trackCode} ${displayLabel}`;
                    return (
                        <div key={track.id} className="flex items-center gap-1 border-b px-1.5 sm:gap-1.5 sm:px-2.5" style={{ height: trackRowHeight(track), borderColor: theme.toolbar.border }}>
                            <span className="timeline-kind grid shrink-0 place-items-center rounded-md leading-none" style={{ background: theme.accent.primarySoft, color: theme.accent.primary }}>
                                {trackCode}
                            </span>
                            <span title={accessibleLabel} className={`min-w-0 flex-1 truncate text-xs leading-[18px] ${hidden ? "opacity-45" : ""}`}>{displayLabel}</span>
                            {isSubTrack && onAddManualSubtitle ? (
                                <button
                                    type="button"
                                    data-track-add-subtitle={track.id}
                                    aria-label={l("在当前播放头添加字幕", "Add caption at playhead")}
                                    title={l("在当前播放头添加字幕", "Add caption at playhead")}
                                    onClick={() => onAddManualSubtitle()}
                                    className="grid size-6 shrink-0 place-items-center rounded transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                                    style={{ color: theme.accent.primary, background: theme.accent.primarySoft }}
                                >
                                    <Plus className="size-3.5" />
                                </button>
                            ) : null}
                            {canMute ? (
                                <button
                                    type="button"
                                    data-track-mute-toggle={track.id}
                                    aria-label={muted ? l(`取消静音 ${accessibleLabel}`, `Unmute ${accessibleLabel}`) : l(`静音轨道 ${accessibleLabel}`, `Mute ${accessibleLabel}`)}
                                    aria-pressed={muted}
                                    title={muted ? l("取消静音", "Unmute") : l("静音轨道", "Mute")}
                                    onClick={() => onToggleTrackMute(track.id)}
                                    className="grid size-6 shrink-0 place-items-center rounded transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                                    style={{
                                        color: muted ? theme.accent.primary : theme.node.muted,
                                        background: muted ? theme.accent.primarySoft : "transparent",
                                    }}
                                >
                                    {muted ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
                                </button>
                            ) : null}
                            {canToggleVisibility ? (
                                <button
                                    type="button"
                                    data-track-visibility-toggle={track.id}
                                    aria-label={hidden ? l(`显示轨道 ${accessibleLabel}`, `Show ${accessibleLabel}`) : l(`隐藏轨道 ${accessibleLabel}`, `Hide ${accessibleLabel}`)}
                                    aria-pressed={hidden}
                                    title={hidden ? l("显示轨道", "Show track") : l("隐藏轨道", "Hide track")}
                                    onClick={() => onToggleTrackVisibility(track.id)}
                                    className="grid size-6 shrink-0 place-items-center rounded transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                                    style={{
                                        color: hidden ? theme.accent.primary : theme.node.muted,
                                        background: hidden ? theme.accent.primarySoft : "transparent",
                                    }}
                                >
                                    {hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                                </button>
                            ) : null}
                            {track.locked ? <Lock className="size-3 shrink-0 opacity-60" role="img" aria-label={l("轨道已锁定", "Track locked")} /> : null}
                        </div>
                    );
                })}
            </div>

            <TimelineResizeHandle className="timeline-labels-divider" axis="horizontal" label={l("调整轨道栏宽度", "Resize track labels")}
                measure={() => {
                    const width = labelsRef.current?.offsetWidth;
                    const tracks = trackAreaRef.current?.offsetWidth;
                    if (!width || !tracks) return null;
                    return { value: width, min: 148, max: Math.max(148, Math.floor(Math.min(288, width + tracks - 260))) };
                }}
                onResize={setLabelsWidth}
            />

            <div ref={trackAreaRef} onScroll={(event) => {
                if (labelsRef.current) labelsRef.current.scrollTop = event.currentTarget.scrollTop;
            }} className="thin-scrollbar relative min-w-0 flex-1 overflow-auto" data-canvas-no-zoom>
                <div
                    ref={scrollRef}
                    style={{ width: trackWidth, minWidth: "100%" }}
                    className="relative min-h-full select-none"
                    onPointerDown={handleBackgroundPointerDown}
                    onPointerMove={handleBackgroundPointerMove}
                    onPointerUp={handleBackgroundPointerUp}
                    onPointerCancel={handleBackgroundPointerUp}
                >
                    <CanvasTimelineRuler pxPerMs={pxPerMs} durationMs={durationMs} playheadMs={playheadMs} width={trackWidth} theme={theme} scrollContainerRef={trackAreaRef} onSeek={onSeek} />
                    {sortedTracks.map((track) => renderTrackRow(track))}
                    {marqueeRect ? (
                        <div
                            data-timeline-marquee
                            className="pointer-events-none absolute z-20 rounded-sm border"
                            style={{
                                left: marqueeRect.left,
                                top: marqueeRect.top,
                                width: marqueeRect.width,
                                height: marqueeRect.height,
                                borderColor: theme.accent.primary,
                                background: theme.accent.primarySoft,
                            }}
                        />
                    ) : null}
                </div>
            </div>
        </div>
    );
}

function TimelineClipItem({
    clip,
    sourceNode,
    nodes,
    pxPerMs,
    isSelected,
    isDraggedClip,
    isDragTrack,
    theme,
    onClipPointerDown,
    onClipPointerMove,
    onClipPointerUp,
}: {
    clip: TimelineClip;
    sourceNode?: CanvasNodeData;
    nodes: CanvasNodeData[];
    pxPerMs: number;
    isSelected: boolean;
    isDraggedClip: boolean;
    isDragTrack: boolean;
    theme: CanvasTheme;
    onClipPointerDown: (event: ReactPointerEvent<HTMLDivElement>, clipId: string, mode: "move" | "trim-start" | "trim-end") => void;
    onClipPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onClipPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
}) {
    const [hasVisual, setHasVisual] = useState(false);
    const left = Math.round(clip.startMs * pxPerMs);
    const width = Math.max(8, Math.round(clip.durationMs * pxPerMs));
    const isCompactClip = width < 130;
    const isSubtitle = clip.kind === "subtitle";
    const isMedia = clip.kind === "video" || clip.kind === "image";
    const clipFill = isSubtitle ? theme.timeline.clipSubtitle : clip.kind === "audio" ? theme.timeline.clipAudio : theme.timeline.clipVideo;
    const hasSpeed = Boolean(clip.speed && Math.abs(clip.speed - 1) > 1e-6);
    const clipTitle = getTimelineClipTitle(clip, nodes);
    const badgeDetails = [
        clip.transitionIn ? (clip.transitionIn.type === "crossfade" ? l("叠化", "Crossfade") : l("黑场", "Fade")) : "",
        hasSpeed ? `${Number((clip.speed ?? 1).toFixed(2))}x` : "",
    ].filter(Boolean).join(" · ");
    const showFilmstripStyle = isMedia && hasVisual;

    return (
        <div
            data-timeline-clip-id={clip.id}
            data-timeline-clip-kind={clip.kind}
            data-selected={isSelected}
            data-dragging={isDraggedClip ? "true" : undefined}
            data-timeline-clip-node-id={clip.nodeId}
            className={`absolute top-1 flex h-[calc(100%-8px)] cursor-grab touch-none select-none overflow-hidden rounded-md border text-xs leading-none active:cursor-grabbing ${showFilmstripStyle ? "items-end pb-2" : "items-center"} ${isDraggedClip ? "z-20 shadow-lg" : isDragTrack ? "transition-[left] duration-100 ease-out" : ""}`}
            style={{
                left,
                width,
                background: showFilmstripStyle ? clipFill : isSelected ? theme.accent.primary : clipFill,
                borderColor: isSelected ? theme.timeline.clipSelectedBorder : theme.timeline.trackBorder,
                boxShadow: showFilmstripStyle && isSelected
                    ? `inset 0 0 0 1.5px ${theme.timeline.clipSelectedBorder}, 0 0 0 1px ${theme.accent.onPrimary}`
                    : undefined,
                color: showFilmstripStyle ? "#ffffff" : isSelected ? theme.accent.onPrimary : theme.node.text,
                opacity: isDraggedClip ? 0.92 : 1,
            }}
            onPointerDown={(event) => onClipPointerDown(event, clip.id, "move")}
            onPointerMove={onClipPointerMove}
            onPointerUp={onClipPointerUp}
            onPointerCancel={onClipPointerUp}
            onClick={(event) => event.stopPropagation()}
            title={`${clipTitle}${badgeDetails ? `（${badgeDetails}）` : ""} · ${formatTimelineTime(clip.startMs)}~${formatTimelineTime(clip.startMs + clip.durationMs)}`}
        >
            {isMedia ? (
                <TimelineClipFilmstrip
                    clip={clip}
                    node={sourceNode}
                    width={width}
                    onVisualReadyChange={setHasVisual}
                />
            ) : null}
            {!isSubtitle ? (
                <div
                    className={`absolute bottom-0 left-0 top-0 z-10 flex w-2 cursor-ew-resize touch-none items-center justify-center transition-opacity ${isSelected ? "opacity-75 hover:opacity-100" : "opacity-0 hover:opacity-100"}`}
                    style={{ background: theme.timeline.handle }}
                    onPointerDown={(event) => onClipPointerDown(event, clip.id, "trim-start")}
                >
                    <span className="h-3.5 w-0.5 rounded-full bg-current opacity-60" />
                </div>
            ) : null}
            <span className={`pointer-events-none relative z-[1] flex min-w-0 flex-1 items-center gap-1 overflow-hidden ${isCompactClip ? "px-2" : "px-2.5"}`}>
                {clip.overlay ? (
                    <span
                        data-timeline-clip-overlay={clip.overlay.shape || "rect"}
                        className="shrink-0 rounded px-1 py-0.5 text-[11px] font-medium leading-none"
                        style={{
                            background: showFilmstripStyle ? "rgba(14,165,233,0.75)" : "color-mix(in srgb, currentColor 16%, transparent)",
                            color: showFilmstripStyle ? "#ffffff" : "inherit",
                        }}
                    >
                        {clip.overlay.shape === "circle" ? l("画中画", "PiP") : l("叠画", "Overlay")}
                    </span>
                ) : null}
                {clip.transitionIn ? (
                    <span
                        data-timeline-clip-transition={clip.transitionIn.type}
                        className="shrink-0 rounded px-1 py-0.5 text-[11px] font-medium leading-none"
                        style={{
                            background: showFilmstripStyle ? "rgba(0,0,0,0.52)" : "color-mix(in srgb, currentColor 14%, transparent)",
                            border: showFilmstripStyle ? "1px solid rgba(255,255,255,0.32)" : "1px solid color-mix(in srgb, currentColor 24%, transparent)",
                            color: "inherit",
                        }}
                    >
                        {isCompactClip ? (clip.transitionIn.type === "crossfade" ? l("叠", "X") : l("黑", "F")) : (clip.transitionIn.type === "crossfade" ? l("叠化", "Crossfade") : l("黑场", "Fade"))}
                    </span>
                ) : null}
                {clip.kind === "image" && !showFilmstripStyle ? <ImageIcon className="size-3 shrink-0 opacity-75" aria-hidden="true" /> : null}
                <span className={`min-w-0 flex-1 truncate ${showFilmstripStyle ? "font-medium" : ""}`}>{clipTitle}</span>
                {hasSpeed ? (
                    <span
                        data-timeline-clip-speed
                        className="shrink-0 rounded px-1 py-0.5 text-[11px] font-medium tabular-nums leading-none"
                        style={{
                            background: showFilmstripStyle ? "rgba(0,0,0,0.52)" : "color-mix(in srgb, currentColor 14%, transparent)",
                            border: showFilmstripStyle ? "1px solid rgba(255,255,255,0.32)" : "1px solid color-mix(in srgb, currentColor 24%, transparent)",
                            color: "inherit",
                        }}
                    >
                        {Number((clip.speed ?? 1).toFixed(2))}x
                    </span>
                ) : null}
            </span>
            {!isSubtitle ? (
                <div
                    className={`absolute bottom-0 right-0 top-0 z-10 flex w-2 cursor-ew-resize touch-none items-center justify-center transition-opacity ${isSelected ? "opacity-75 hover:opacity-100" : "opacity-0 hover:opacity-100"}`}
                    style={{ background: theme.timeline.handle }}
                    onPointerDown={(event) => onClipPointerDown(event, clip.id, "trim-end")}
                >
                    <span className="h-3.5 w-0.5 rounded-full bg-current opacity-60" />
                </div>
            ) : null}
        </div>
    );
}
