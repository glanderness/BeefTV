import type { CanvasTimelineDialogProps } from "./canvas-timeline-dialog-types";
import "./canvas-media-editors.css";
import "./canvas-timeline.css";
import "./canvas-timeline-subtitles.css";
import { TimelineSubtitleEditor } from "./canvas-timeline-subtitles";
import { AppModal } from "@/components/ui/product/app-modal";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { l } from "@/i18n";

import { canvasThemes } from "@/lib/canvas-theme";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import {
    appendNodeClipToTimeline,
    buildTimelineFromNodes,
    collectTimelineSubtitleSyncNodeIds,
    extractNodeSubtitleEntriesFromTimeline,
    isNodeInTimeline,
    resolvePlacementStartMsFrom,
    resolveTargetTrackFrom,
    syncTimelineSubtitleClips,
    timelineHasNonSubtitleEdits,
} from "@/lib/timeline/timeline-build";
import { clampClipTransitionIn, effectiveClipSpeed, findAdjacentVisualNeighbors } from "@/lib/timeline/timeline-canonical-plan";
import {
    MANUAL_SUBTITLE_NODE_ID,
    alignTimelineToSourceBeats,
    applyMediaClipNumberPatch,
    closeTrackGaps,
    deleteClipsFromProject,
    findActiveClipAtPlayhead,
    insertManualSubtitleClip,
    resolveFrameStepMs,
    rippleTrimClipEnd,
    rippleTrimClipStart,
    snapVisualClipAndCrossfade,
} from "@/lib/timeline/timeline-ripple";
import { normalizeTimelineProject } from "@/lib/timeline/timeline-tracks";
import { toggleClipOverlayInProject } from "@/lib/timeline/timeline-overlay";
import { MIN_CLIP_DURATION_MS, getFitTimelineZoom, getTimelineTrackWidth, resolveNodeTimelineClipTitle, splitSubtitleClip, zoomIn, zoomOut } from "@/lib/timeline/timeline-view";
import { getVisibleMediaClips } from "@/lib/timeline/timeline-to-ffmpeg";
import type { CanvasNodeData } from "@/types/canvas";
import type { TimelineClip, TimelineDirectMedia, TimelineProject, TimelineSubtitleOutputStyle } from "@/types/timeline";
import type { PluginTimelineContext } from "@/lib/plugins/plugin-types";

import { CanvasTimelineAutoSubtitlePopover } from "./canvas-timeline-auto-subtitle-popover";
import { CanvasTimelineHeader } from "./canvas-timeline-header";
import { TimelineOutputSettings } from "./canvas-timeline-output";
import { CanvasTimelineInspector, TimelineMediaProperties, type TimelineInlineFeedback } from "./canvas-timeline-inspector";
import { CanvasTimelineHeaderActions } from "./canvas-timeline-plugin-slots";
import { CanvasTimelineWorkspace } from "./canvas-timeline-resize";
import { CanvasTimelinePreview } from "./canvas-timeline-preview";
import { CanvasTimelineToolbar, CanvasTimelineTrackArea } from "./canvas-timeline-tracks";
import { useTimelineAutoSubtitle } from "./use-timeline-auto-subtitle";
import { useTimelineClipDrag } from "./use-timeline-clip-drag";
import { useTimelineDraftHistory } from "./use-timeline-draft-history";
import { useTimelineExportActions } from "./use-timeline-export-actions";
import { useTimelineKeyboard, useTimelineMenuFocus } from "./use-timeline-keyboard";
import { useFeedback } from "@/components/ui/product/feedback";
import { usePendingTimelineNodes } from "@/components/canvas/use-pending-timeline-nodes";

const BASE_PX_PER_SECOND = 96;
const DEFAULT_IMAGE_CLIP_DURATION_MS = 3_000;

export type { ExternalTimelineSeekRequest } from "./canvas-timeline-dialog-types";

export async function runTimelineDialogSaveAttempt(save: () => Promise<void>, close: () => void) {
    try {
        await save();
        close();
        return undefined;
    } catch (error) {
        return error;
    }
}

export function CanvasTimelineDialog({
    projectId, node = null, open, nodes, timeline,
    externalSeekRequest = null, onConsumeExternalSeek,
    pendingNodesRequest = null, onConsumePendingNodes,
    onClose, onOpenSubtitleDialog, onSave, onSaveSubtitles,
    onOpenAssetLibrary, onOpenProjectAssets, onUploadLocalFiles, onAddExportedVideo,
    addNodeToTimelineRef, addMediaToTimelineRef, onRequestAgentEdit, onRequestRegionComment,
}: CanvasTimelineDialogProps) {
    const { message: appMessage, modal } = useFeedback();
    const [showShortcuts, setShowShortcuts] = useState(false);
    const [activeMenu, setActiveMenu] = useState<"media" | "export" | null>(null);
    const [exportMenuOpen, setExportMenuOpen] = useState(false);
    const menuOpen = activeMenu !== null || exportMenuOpen;
    useEffect(() => {
        setActiveMenu(null);
        setExportMenuOpen(false);
        setShowShortcuts(false);
    }, [open]);
    useEffect(() => {
        if (!showShortcuts) return;
        // Chromium 会把原生撤销转发到之前编辑的字幕框，即使焦点已移到说明弹窗。
        const preventNativeHistory = (event: KeyboardEvent) => {
            if ((event.metaKey || event.ctrlKey) && ["z", "y"].includes(event.key.toLowerCase())) {
                event.preventDefault();
            }
        };
        window.addEventListener("keydown", preventNativeHistory, true);
        return () => window.removeEventListener("keydown", preventNativeHistory, true);
    }, [showShortcuts]);
    const [inlineFeedback, setInlineFeedback] = useState<TimelineInlineFeedback | null>(null);
    const feedbackTimerRef = useRef<number | null>(null);
    const showFeedback = useCallback((tone: TimelineInlineFeedback["tone"], text: string) => {
        if (feedbackTimerRef.current !== null) {
            window.clearTimeout(feedbackTimerRef.current);
            feedbackTimerRef.current = null;
        }
        setInlineFeedback({ tone, text });
        if (tone === "info" || tone === "success") {
            feedbackTimerRef.current = window.setTimeout(() => {
                setInlineFeedback(null);
                feedbackTimerRef.current = null;
            }, 3800);
        }
    }, []);
    const dismissFeedback = useCallback(() => {
        if (feedbackTimerRef.current !== null) {
            window.clearTimeout(feedbackTimerRef.current);
            feedbackTimerRef.current = null;
        }
        setInlineFeedback(null);
    }, []);
    useEffect(() => dismissFeedback, [dismissFeedback]);
    const message = useMemo(() => ({
        info: (text: string) => { showFeedback("info", text); appMessage.info(text); },
        success: (text: string) => { showFeedback("success", text); appMessage.success(text); },
        warning: (text: string) => { showFeedback("warning", text); appMessage.warning(text); },
        error: (text: string) => { showFeedback("error", text); appMessage.error(text); },
    }), [appMessage, showFeedback]);
    const [autoFocusSubtitleClipId, setAutoFocusSubtitleClipId] = useState<string | null>(null);
    const theme = canvasThemes[useActiveTheme()];
    const {
        draft,
        canUndo, hasUnsavedChanges,
        canRedo,
        resetDraft,
        commitDraft,
        replaceDraft,
        recordSnapshot,
        undo,
        redo,
    } = useTimelineDraftHistory(() => buildTimelineFromNodes([]), open && !menuOpen && !showShortcuts);

    const [playheadMs, setPlayheadMs] = useState(0);
    const [seekSeq, setSeekSeq] = useState(0);
    const seekPlayheadTo = useCallback((ms: number) => {
        setPlayheadMs(ms);
        setSeekSeq((seq) => seq + 1);
    }, []);
    const [zoomLevel, setZoomLevel] = useState(1);
    const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
    const [primaryClipId, setPrimaryClipId] = useState<string | null>(null);
    const [snapEnabled, setSnapEnabled] = useState(true);
    const [rippleEnabled, setRippleEnabled] = useState(true);
    const [previewPlaying, setPreviewPlaying] = useState(false);
    const authoredSubtitleNodeIdsRef = useRef<Set<string>>(new Set());
    const subtitleStyleEditedRef = useRef(false);
    const selectedClipId = primaryClipId;
    const selectedClipIdSet = useMemo(() => new Set(selectedClipIds), [selectedClipIds]);
    const selectClips = useCallback((ids: string[], primary: string | null) => {
        const unique = Array.from(new Set(ids));
        const nextPrimary = primary && unique.includes(primary) ? primary : (unique[unique.length - 1] ?? null);
        setSelectedClipIds(unique);
        setPrimaryClipId(nextPrimary);
        setAutoFocusSubtitleClipId((current) => (current && current === nextPrimary ? current : null));
    }, []);
    const [saving, setSaving] = useState(false);
    const gestureSnapshotRef = useRef<TimelineProject | null>(null);
    const defaultBaseTitle = node?.title?.trim() || l("成片", "final-cut");
    const {
        exporting, finalizingExport, exportPercent, exportDetail,
        isExportBusy, isFinalizingExport, abortExport, handleExport,
        handleExportArchive, handleExportDraft, companionExport, setCompanionExport,
        draftTargets, exportResult,
    } = useTimelineExportActions({
        open, projectId, draft, nodes, defaultBaseTitle, message,
        onAddExportedVideo, onExportReady: dismissFeedback,
    });
    const scrollRef = useRef<HTMLDivElement>(null);
    const trackAreaRef = useRef<HTMLDivElement>(null);
    const uploadInputRef = useRef<HTMLInputElement>(null);
    useTimelineMenuFocus(open && menuOpen ? activeMenu : null, trackAreaRef);
    const initializedRef = useRef(false);
    const [draftHydrated, setDraftHydrated] = useState(false);

    useEffect(() => {
        if (!open) {
            initializedRef.current = false;
            authoredSubtitleNodeIdsRef.current.clear();
            subtitleStyleEditedRef.current = false;
            setDraftHydrated(false);
            setAutoFocusSubtitleClipId(null);
            dismissFeedback();
            return;
        }
        if (initializedRef.current) return;
        initializedRef.current = true;
        authoredSubtitleNodeIdsRef.current.clear();
        subtitleStyleEditedRef.current = false;
        // 从单个节点首次进入剪辑时，只加入该节点，避免带入无关素材。
        const base = timeline
            ? normalizeTimelineProject(timeline)
            : buildTimelineFromNodes(node ? [] : nodes);
        const synced = timeline ? syncTimelineSubtitleClips(base, nodes) : base;
        const appended = node ? appendNodeClipToTimeline(synced, node) : null;
        const next = appended ? appended.timeline : synced;
        resetDraft(synced);
        if (appended) commitDraft(() => next);
        setZoomLevel(1);
        setPreviewPlaying(false);
        const triggerClip = node?.id
            ? next.clips.find((clip) => clip.nodeId === node.id && clip.kind !== "subtitle")
            : null;
        if (triggerClip) {
            seekPlayheadTo(triggerClip.startMs);
            selectClips([triggerClip.id], triggerClip.id);
        } else {
            seekPlayheadTo(0);
            selectClips([], null);
        }
        setDraftHydrated(true);
    }, [open, node?.id, nodes, timeline, resetDraft, commitDraft, seekPlayheadTo, selectClips]);

    const pxPerMs = (BASE_PX_PER_SECOND / 1_000) * zoomLevel;
    const durationMs = Math.max(1_000, draft.durationMs);
    const [viewportWidth, setViewportWidth] = useState(900);
    const trackWidth = useMemo(() => getTimelineTrackWidth(durationMs, zoomLevel, viewportWidth), [durationMs, zoomLevel, viewportWidth]);
    const clampPlayheadMs = useCallback((ms: number) => Math.min(durationMs, Math.max(0, Math.round(ms))), [durationMs]);

    useEffect(() => {
        if (!draftHydrated) return;
        if (playheadMs > durationMs) setPlayheadMs(durationMs);
        else if (playheadMs < 0) setPlayheadMs(0);
    }, [draftHydrated, durationMs, playheadMs]);

    const lastExternalSeekSeqRef = useRef<number>(0);
    useEffect(() => {
        if (!open || !draftHydrated || !externalSeekRequest || externalSeekRequest.seq === lastExternalSeekSeqRef.current) return;
        lastExternalSeekSeqRef.current = externalSeekRequest.seq;
        seekPlayheadTo(clampPlayheadMs(externalSeekRequest.timeMs));
        if (typeof externalSeekRequest.play === "boolean") {
            setPreviewPlaying(externalSeekRequest.play);
        }
        onConsumeExternalSeek?.(externalSeekRequest.seq);
    }, [open, draftHydrated, externalSeekRequest, clampPlayheadMs, onConsumeExternalSeek, seekPlayheadTo]);

    const updateClip = (clipId: string, patch: Partial<TimelineClip>, transient = false) => {
        const apply = transient ? replaceDraft : commitDraft;
        apply((current) => {
            const target = current.clips.find((clip) => clip.id === clipId);
            if (target?.kind === "subtitle" && target.nodeId) {
                authoredSubtitleNodeIdsRef.current.add(target.nodeId);
            }
            return {
                ...current,
                clips: current.clips.map((clip) => (clip.id === clipId ? { ...clip, ...patch } : clip)),
            };
        });
    };

    const updateSelectedMediaNumbers = (patch: Partial<TimelineClip>) => {
        if (!selectedClipId) return;
        gestureSnapshotRef.current = null;
        if (patch.durationMs === undefined && patch.startMs === undefined && patch.transitionIn === undefined) {
            updateClip(selectedClipId, patch, false);
            return;
        }
        commitDraft((current) => applyMediaClipNumberPatch(current, selectedClipId, patch, { ripple: rippleEnabled }));
    };

    const clearAutoFocusSubtitle = useCallback(() => setAutoFocusSubtitleClipId(null), []);

    const handleSnapAndCrossfade = useCallback((clipId: string) => {
        const previewNext = snapVisualClipAndCrossfade(draft, clipId, { ripple: rippleEnabled });
        const enabledCrossfade = previewNext.clips.find((clip) => clip.id === clipId)?.transitionIn?.type === "crossfade";
        commitDraft((current) => snapVisualClipAndCrossfade(current, clipId, { ripple: rippleEnabled }));
        message.success(enabledCrossfade ? "已贴紧前一片段并启用叠化转场" : "已贴紧前一片段（片段过短，暂无法启用叠化）");
    }, [commitDraft, draft, message, rippleEnabled]);

    const addManualSubtitleClip = useCallback((atMs?: number) => {
        const targetStart = Math.max(0, Math.round(atMs ?? playheadMs));
        const clipId = `sub-manual-${Date.now()}`;
        const { startMs: placedStartMs } = insertManualSubtitleClip(draft, targetStart, clipId);
        commitDraft((current) => insertManualSubtitleClip(current, targetStart, clipId).project);
        authoredSubtitleNodeIdsRef.current.add(MANUAL_SUBTITLE_NODE_ID);
        selectClips([clipId], clipId);
        setAutoFocusSubtitleClipId(clipId);
        seekPlayheadTo(Math.max(0, placedStartMs));
        setPreviewPlaying(false);
    }, [commitDraft, draft, playheadMs, seekPlayheadTo, selectClips]);

    const previewSelectedMediaNumbers = (patch: Partial<TimelineClip>) => {
        if (!selectedClipId) return;
        if (!gestureSnapshotRef.current) gestureSnapshotRef.current = draft;
        updateClip(selectedClipId, patch, true);
    };

    const commitMediaNumberGesture = () => {
        if (gestureSnapshotRef.current) {
            recordSnapshot(gestureSnapshotRef.current);
            gestureSnapshotRef.current = null;
        }
    };

    const toggleTrackMute = (trackId: string) => {
        commitDraft((current) => ({
            ...current,
            tracks: current.tracks.map((track) => (track.id === trackId ? { ...track, muted: !track.muted } : track)),
        }));
    };

    const toggleTrackVisibility = (trackId: string) => {
        commitDraft((current) => ({
            ...current,
            tracks: current.tracks.map((track) => (track.id === trackId ? { ...track, visible: track.visible === false ? true : false } : track)),
        }));
    };

    const updateOutputOptions = (nextOutput: TimelineProject["output"]) => {
        if (JSON.stringify(nextOutput?.subtitleStyle ?? null) !== JSON.stringify(draft.output?.subtitleStyle ?? null)) {
            subtitleStyleEditedRef.current = true;
        }
        commitDraft((current) => ({
            ...current,
            output: nextOutput,
        }));
    };

    const updateSubtitleStyle = useCallback((patch: Partial<TimelineSubtitleOutputStyle>) => {
        subtitleStyleEditedRef.current = true;
        commitDraft((current) => ({
            ...current,
            output: {
                ...(current.output || {}),
                burnSubtitles: true,
                subtitleStyle: { ...(current.output?.subtitleStyle || {}), ...patch },
            },
        }));
    }, [commitDraft]);

    const { dragGuide, handleClipPointerDown, handleClipPointerMove, handleClipPointerUp } = useTimelineClipDrag({
        open,
        draft,
        playheadMs,
        pxPerMs,
        snapEnabled,
        rippleEnabled,
        selectedClipIds,
        primaryClipId,
        trackAreaRef,
        onSelectClips: selectClips,
        replaceDraft,
        recordSnapshot,
    });

    const deleteSelectedClip = useCallback(() => {
        if (!selectedClipIds.length) {
            message.info(l("请先点击选中一个片段", "Select a clip first"));
            return;
        }
        const targets = selectedClipIds.slice();
        draft.clips.forEach((clip) => {
            if (clip.kind === "subtitle" && clip.nodeId && targets.includes(clip.id)) {
                authoredSubtitleNodeIdsRef.current.add(clip.nodeId);
            }
        });
        commitDraft((current) => deleteClipsFromProject(current, targets, { ripple: rippleEnabled }));
        selectClips([], null);
    }, [commitDraft, draft.clips, message, rippleEnabled, selectClips, selectedClipIds]);

    const handleCloseGaps = useCallback(() => {
        const next = closeTrackGaps(draft);
        if (next === draft) {
            message.info(l("当前轨道暂无多余空隙", "No gaps to close"));
            return;
        }
        commitDraft((current) => closeTrackGaps(current));
        message.success(l("已收紧轨道空隙", "Closed track gaps"));
    }, [commitDraft, draft, message]);

    const handleAlignSourceBeats = useCallback(() => {
        const res = alignTimelineToSourceBeats(draft, nodes);
        if (!res.trimmedCount && !res.fadedCount && !res.closedGaps) {
            message.info(l("片段已贴合原片拍点且已加接缝淡化", "Clips already aligned with seam fades"));
            return;
        }
        commitDraft((current) => alignTimelineToSourceBeats(current, nodes).project);
        const parts = [
            res.trimmedCount ? l(`裁剪 ${res.trimmedCount} 个片段`, `trimmed ${res.trimmedCount} clip(s)`) : "",
            res.fadedCount ? l(`为 ${res.fadedCount} 处片段加上 0.1 秒接缝声音淡化`, `added 0.1s seam fades to ${res.fadedCount} clip(s)`) : "",
            res.closedGaps ? l("收紧空隙", "closed gaps") : "",
        ].filter(Boolean);
        message.success(l(`已按原片拍点${parts.join("、")}`, `Aligned to source beats: ${parts.join(", ")}`));
    }, [commitDraft, draft, message, nodes]);

    const trimLeftAtPlayhead = useCallback(() => {
        const clip = findActiveClipAtPlayhead(draft.clips, playheadMs, selectedClipIds);
        if (!clip) {
            message.info(l("请先将播放头移动到片段内部再向左裁剪（Q）", "Move playhead inside a clip to trim start (Q)"));
            return;
        }
        const outcome = rippleTrimClipStart(draft, clip.id, playheadMs, { ripple: rippleEnabled });
        if (!outcome.ok) {
            message.warning(l("裁剪点太靠近片段边缘", "Trim point is too close to the clip edge"));
            return;
        }
        commitDraft(() => outcome.project);
        seekPlayheadTo(clampPlayheadMs(outcome.nextPlayheadMs));
        selectClips([clip.id], clip.id);
    }, [clampPlayheadMs, commitDraft, draft, message, playheadMs, rippleEnabled, seekPlayheadTo, selectClips, selectedClipIds]);

    const trimRightAtPlayhead = useCallback(() => {
        const clip = findActiveClipAtPlayhead(draft.clips, playheadMs, selectedClipIds);
        if (!clip) {
            message.info(l("请先将播放头移动到片段内部再向右裁剪（W）", "Move playhead inside a clip to trim end (W)"));
            return;
        }
        const outcome = rippleTrimClipEnd(draft, clip.id, playheadMs, { ripple: rippleEnabled });
        if (!outcome.ok) {
            message.warning(l("裁剪点太靠近片段边缘", "Trim point is too close to the clip edge"));
            return;
        }
        commitDraft(() => outcome.project);
        seekPlayheadTo(clampPlayheadMs(outcome.nextPlayheadMs));
        selectClips([clip.id], clip.id);
    }, [clampPlayheadMs, commitDraft, draft, message, playheadMs, rippleEnabled, seekPlayheadTo, selectClips, selectedClipIds]);

    const stepPlayheadFrame = useCallback((direction: -1 | 1, largeStep: boolean) => {
        setPreviewPlaying(false);
        const stepMs = largeStep ? 1_000 : resolveFrameStepMs(draft.output?.fps);
        setPlayheadMs((current) => clampPlayheadMs(current + direction * stepMs));
        setSeekSeq((seq) => seq + 1);
    }, [clampPlayheadMs, draft.output?.fps]);

    const handleWheelZoom = useCallback((direction: "in" | "out", anchorClientX: number) => {
        const container = trackAreaRef.current;
        const rect = container?.getBoundingClientRect();
        const offsetX = rect ? Math.max(0, anchorClientX - rect.left) : 0;
        const oldScrollLeft = container?.scrollLeft ?? 0;
        const oldPxPerMs = (BASE_PX_PER_SECOND / 1_000) * zoomLevel;
        const anchorMs = (oldScrollLeft + offsetX) / Math.max(oldPxPerMs, 1e-6);
        const nextZoom = direction === "in" ? zoomIn(zoomLevel) : zoomOut(zoomLevel);
        if (nextZoom === zoomLevel) return;
        setZoomLevel(nextZoom);
        if (container) {
            const nextPxPerMs = (BASE_PX_PER_SECOND / 1_000) * nextZoom;
            requestAnimationFrame(() => {
                container.scrollLeft = Math.max(0, Math.round(anchorMs * nextPxPerMs - offsetX));
            });
        }
    }, [zoomLevel]);

    const [autoOpen, setAutoOpen] = useState(false);
    const autoOpenRef = useRef(false);
    const showAuto = (shown: boolean) => { autoOpenRef.current = shown; setAutoOpen(shown); };
    useEffect(() => { if (!open) showAuto(false); }, [open]);
    const autoSubtitle = useTimelineAutoSubtitle({
        open,
        projectId,
        draft,
        nodes,
        selectedClipIds,
        commitDraft,
        onMarkSubtitleNodesAuthored: (nodeIds) => {
            nodeIds.forEach((id) => authoredSubtitleNodeIdsRef.current.add(id));
        },
        onDone: (count, first, skipped) => {
            message.success(l(`已生成 ${count} 条字幕${skipped}`, `Generated ${count} caption(s)${skipped}`));
            if (!autoOpenRef.current) return;
            showAuto(false);
            selectClips([first.id], first.id);
            setPreviewPlaying(false);
            seekPlayheadTo(first.startMs);
            setAutoFocusSubtitleClipId(first.id);
        },
    });

    const addNodeToTimeline = (targetNode: CanvasNodeData) => {
        const kind = targetNode.type === "video" ? "video" : targetNode.type === "audio" ? "audio" : targetNode.type === "image" ? "image" : null;
        if (!kind) return;
        const targetTrack = resolveTargetTrackFrom(draft.tracks, kind);
        if (!targetTrack || targetTrack.locked) {
            message.warning(kind === "audio" ? l("音频轨已锁定或不存在", "Audio track is locked or missing") : l("画面轨已锁定或不存在", "Video track is locked or missing"));
            return;
        }
        const fallbackDuration = kind === "image" ? DEFAULT_IMAGE_CLIP_DURATION_MS : 4_000;
        const clipDurationMs = targetNode.metadata?.durationMs && targetNode.metadata.durationMs > 0 ? Math.round(targetNode.metadata.durationMs) : fallbackDuration;
        const clipId = `clip-${targetNode.id}-${Date.now()}`;
        const clipTitle = resolveNodeTimelineClipTitle(targetNode);
        commitDraft((current) => {
            const track = resolveTargetTrackFrom(current.tracks, kind);
            if (!track || track.locked) return current;
            const startMs = resolvePlacementStartMsFrom(current.clips, track.id, clipDurationMs, playheadMs);
            const clip: TimelineClip = {
                id: clipId,
                kind,
                nodeId: targetNode.id,
                trackId: track.id,
                startMs,
                durationMs: clipDurationMs,
                title: clipTitle,
                ...(kind === "image" ? {} : { sourceStartMs: 0, sourceDurationMs: clipDurationMs, volume: 1, fadeInMs: 0, fadeOutMs: 0 }),
            };
            return { ...current, clips: [...current.clips, clip] };
        });
        selectClips([clipId], clipId);
        message.success(l(`已添加「${clipTitle}」到时间线`, `Added "${clipTitle}" to timeline`));
    };

    useEffect(() => {
        if (!addNodeToTimelineRef) return;
        addNodeToTimelineRef.current = addNodeToTimeline;
        return () => { addNodeToTimelineRef.current = null; };
    }, [addNodeToTimeline, addNodeToTimelineRef]);

    usePendingTimelineNodes({ open, draftHydrated, projectId, nodes, draft, pendingNodesRequest, onConsumePendingNodes, commitDraft, message });

    const addDirectMediasToTimeline = (medias: TimelineDirectMedia[]) => {
        if (!medias.length) return;
        const supported: Array<{ media: TimelineDirectMedia; kind: "video" | "audio" | "image" }> = [];
        for (const media of medias) {
            const kind = media.kind === "video" ? "video" : media.kind === "audio" ? "audio" : media.kind === "image" ? "image" : null;
            if (!kind) {
                message.info(l("文本素材暂不支持直接入轨", "Text items cannot be added to tracks directly"));
                continue;
            }
            const targetTrack = resolveTargetTrackFrom(draft.tracks, kind);
            if (!targetTrack || targetTrack.locked) {
                message.warning(kind === "audio" ? l("音频轨已锁定或不存在", "Audio track is locked or missing") : l("画面轨已锁定或不存在", "Video track is locked or missing"));
                continue;
            }
            supported.push({ media, kind });
        }
        if (!supported.length) return;
        const now = Date.now();
        const lastItem = supported[supported.length - 1];
        const lastClipId = `clip-media-${lastItem.media.id}-${now}-${supported.length - 1}`;
        const lastTitle = lastItem.media.title || (lastItem.kind === "video" ? l("视频片段", "Video clip") : lastItem.kind === "image" ? l("图片片段", "Image clip") : l("音频片段", "Audio clip"));
        commitDraft((current) => {
            const nextClips = [...current.clips];
            let added = 0;
            supported.forEach(({ media, kind }, index) => {
                const track = resolveTargetTrackFrom(current.tracks, kind);
                if (!track || track.locked) return;
                const fallbackDuration = kind === "image" ? DEFAULT_IMAGE_CLIP_DURATION_MS : 4_000;
                const clipDurationMs = media.durationMs && media.durationMs > 0 ? Math.round(media.durationMs) : fallbackDuration;
                const startMs = resolvePlacementStartMsFrom(nextClips, track.id, clipDurationMs, playheadMs);
                const clipId = `clip-media-${media.id}-${now}-${index}`;
                const clipTitle = media.title || (kind === "video" ? l("视频片段", "Video clip") : kind === "image" ? l("图片片段", "Image clip") : l("音频片段", "Audio clip"));
                nextClips.push({
                    id: clipId,
                    kind,
                    nodeId: `timeline-media-${media.id}-${now}-${index}`,
                    trackId: track.id,
                    startMs,
                    durationMs: clipDurationMs,
                    title: clipTitle,
                    directMedia: media,
                    ...(kind === "image" ? {} : { sourceStartMs: 0, sourceDurationMs: clipDurationMs, volume: 1, fadeInMs: 0, fadeOutMs: 0 }),
                });
                added += 1;
            });
            return added > 0 ? { ...current, clips: nextClips } : current;
        });
        selectClips([lastClipId], lastClipId);
        if (supported.length === 1 && lastTitle) message.success(l(`已添加「${lastTitle}」到时间线`, `Added "${lastTitle}" to timeline`));
        else if (supported.length > 1) message.success(l(`已添加 ${supported.length} 个素材到时间线`, `Added ${supported.length} items to timeline`));
    };

    const addDirectMediaToTimeline = (media: TimelineDirectMedia) => addDirectMediasToTimeline([media]);

    useEffect(() => {
        if (!addMediaToTimelineRef) return;
        addMediaToTimelineRef.current = addDirectMediaToTimeline;
        return () => { addMediaToTimelineRef.current = null; };
    }, [addDirectMediaToTimeline, addMediaToTimelineRef]);

    const splitClipAtPlayhead = useCallback(() => {
        const clip = findActiveClipAtPlayhead(draft.clips, playheadMs, selectedClipIds);
        if (!clip) {
            message.info(l("请先将播放头移动到片段内部，再执行分割", "Move playhead inside a clip to split"));
            return;
        }
        const cutMs = playheadMs - clip.startMs;
        if (cutMs < MIN_CLIP_DURATION_MS || clip.durationMs - cutMs < MIN_CLIP_DURATION_MS) {
            message.warning(l("分割点太靠近片段边缘", "Split point is too close to the clip edge"));
            return;
        }
        const speed = clip.kind === "image" ? 1 : effectiveClipSpeed(clip.speed);
        const leftDurationMs = Math.round(cutMs);
        const prevNeighbor = clip.transitionIn
            ? findAdjacentVisualNeighbors(draft.clips, draft.tracks, clip.id, draft.output?.fps ?? 30).prev
            : null;
        const left: TimelineClip = {
            ...clip,
            id: `${clip.id}-left-${Date.now()}`,
            durationMs: leftDurationMs,
            transitionIn: clampClipTransitionIn(clip.transitionIn, leftDurationMs, prevNeighbor),
        };
        const right: TimelineClip = {
            ...clip,
            id: `${clip.id}-right-${Date.now()}`,
            startMs: playheadMs,
            durationMs: Math.round(clip.durationMs - cutMs),
            transitionIn: undefined,
            ...(clip.kind === "image" ? {} : { sourceStartMs: (clip.sourceStartMs || 0) + Math.round(cutMs * speed) }),
        };
        commitDraft((current) => ({ ...current, clips: [...current.clips.filter((item) => item.id !== clip.id), left, right] }));
        selectClips([left.id], left.id);
        message.success(l("已在播放头处分割片段", "Split clip at playhead"));
    }, [commitDraft, draft.clips, draft.output?.fps, draft.tracks, message, playheadMs, selectClips, selectedClipIds]);

    const handleSplitSubtitleClip = useCallback((clipId: string) => {
        const target = draft.clips.find((item) => item.id === clipId && item.kind === "subtitle");
        if (!target) return;
        const pair = splitSubtitleClip(target, { playheadMs });
        if (!pair) {
            message.warning(l("当前字幕过短，无法继续拆分", "Caption is too short to split"));
            return;
        }
        const [left, right] = pair;
        if (target.nodeId) authoredSubtitleNodeIdsRef.current.add(target.nodeId);
        commitDraft((current) => ({
            ...current,
            clips: current.clips.flatMap((item) => (item.id === clipId ? [left, right] : [item])),
        }));
        selectClips([left.id], left.id);
        message.success(l("已拆分为两条字幕", "Split caption into two"));
    }, [commitDraft, draft.clips, message, playheadMs, selectClips]);

    const seekPreview = (ms: number) => {
        setPreviewPlaying(false);
        seekPlayheadTo(clampPlayheadMs(ms));
        const area = trackAreaRef.current;
        if (!area) return;
        const x = Math.round(ms * pxPerMs);
        if (x < area.scrollLeft || x >= area.scrollLeft + area.clientWidth) {
            area.scrollLeft = Math.max(0, x - area.clientWidth / 4);
        }
    };
    const togglePreview = () => {
        if (draft.clips.length) setPreviewPlaying((value) => !value);
    };

    useTimelineKeyboard({
        open: open && !menuOpen && !showShortcuts,
        trackAreaRef,
        onTogglePlay: togglePreview,
        onDeleteSelected: deleteSelectedClip,
        onSplitAtPlayhead: splitClipAtPlayhead,
        onTrimLeftAtPlayhead: trimLeftAtPlayhead,
        onTrimRightAtPlayhead: trimRightAtPlayhead,
        onStepFrame: stepPlayheadFrame,
        onSelectAll: () => {
            const ids = draft.clips.map((clip) => clip.id);
            selectClips(ids, ids[ids.length - 1] ?? null);
        },
        onWheelZoom: handleWheelZoom,
    });

    const handleLocalUpload = async (files: FileList | null) => {
        const list = files ? Array.from(files) : [];
        if (!list.length) return;
        try {
            const medias = await onUploadLocalFiles(list);
            addDirectMediasToTimeline(medias);
        } catch (error) {
            message.error(error instanceof Error ? error.message : l("素材导入失败，请重试", "Failed to import media. Please try again."));
        }
    };

    const requestClose = (exit: () => void = onClose) => {
        if (saving || isFinalizingExport()) return;
        const leave = () => {
            abortExport();
            exit();
        };
        if (!hasUnsavedChanges() && !isExportBusy()) return leave();
        modal.confirm({
            title: isExportBusy()
                ? l("离开将取消导出，未保存的修改也会丢失", "Leaving will cancel the export and discard unsaved changes.")
                : l("放弃未保存的剪辑修改？", "Discard unsaved timeline changes?"),
            okText: l("放弃并离开", "Discard & leave"),
            cancelText: l("继续剪辑", "Keep editing"),
            focusable: { autoFocusButton: "cancel" },
            okButtonProps: { danger: true }, onOk: leave,
        });
    };

    const handleSave = async () => {
        if (saving || isExportBusy()) return;
        const baseTimelineUpdatedMs = Date.parse(timeline?.updatedAt || "") || 0;
        const clearedSubtitleNodeIds = new Set(
            nodes
                .filter((item) => {
                    if (authoredSubtitleNodeIdsRef.current.has(item.id)) return false;
                    if ((item.metadata?.subtitleEntries?.length ?? 0) > 0) return false;
                    const nodeUpdatedMs = Date.parse(item.metadata?.subtitleUpdatedAt || "") || 0;
                    return nodeUpdatedMs > 0 && nodeUpdatedMs > baseTimelineUpdatedMs;
                })
                .map((item) => item.id),
        );
        const savedAt = new Date().toISOString();
        const base = normalizeTimelineProject({ ...draft, updatedAt: savedAt });
        const reconciledClips = clearedSubtitleNodeIds.size
            ? base.clips.filter((clip) => !(clip.kind === "subtitle" && clearedSubtitleNodeIds.has(clip.nodeId)))
            : base.clips;
        const normalized = normalizeTimelineProject({ ...base, clips: reconciledClips, updatedAt: savedAt });
        setSaving(true);
        const error = await runTimelineDialogSaveAttempt(async () => {
            await onSave(normalized);
            const subtitleNodeIds = collectTimelineSubtitleSyncNodeIds(normalized, timeline, nodes);
            const timelineSubtitleStyle = normalized.output?.subtitleStyle;
            subtitleNodeIds.forEach((subNodeId) => {
                const targetNode = nodes.find((item) => item.id === subNodeId);
                const shouldSyncStyle = Boolean(
                    timelineSubtitleStyle && (subtitleStyleEditedRef.current || !targetNode?.metadata?.subtitleStyle),
                );
                onSaveSubtitles(
                    subNodeId,
                    extractNodeSubtitleEntriesFromTimeline(normalized, subNodeId, nodes),
                    shouldSyncStyle ? timelineSubtitleStyle : undefined,
                    savedAt,
                );
            });
            const hasMediaEdits = timelineHasNonSubtitleEdits(normalized, nodes);
            if (hasMediaEdits && subtitleNodeIds.length > 0) {
                message.success(l("时间线已保存，字幕已同步到画布视频节点，原素材保持不变", "Timeline saved and captions synced to video nodes. Source media unchanged."));
            } else if (hasMediaEdits) {
                message.success(l("时间线已保存，原画布素材保持不变", "Timeline saved. Source media unchanged."));
            } else if (subtitleNodeIds.length > 0) {
                message.success(l("时间线已保存，字幕已同步到画布视频节点", "Timeline saved and captions synced to video nodes."));
            } else {
                message.success(l("时间线已保存", "Timeline saved"));
            }
        }, onClose);
        if (error) message.error(error instanceof Error ? error.message : l("时间线保存失败，请重试", "Failed to save timeline. Please try again."));
        setSaving(false);
    };

    const addableNodes = nodes.filter((item) => (item.type === "video" || item.type === "audio" || item.type === "image") && Boolean(item.metadata?.content || item.metadata?.storageKey) && !isNodeInTimeline(item.id, draft));
    const selectedSubtitleClip = selectedClipId ? draft.clips.find((clip) => clip.id === selectedClipId && clip.kind === "subtitle") || null : null;
    const selectedMediaClip = selectedClipId ? draft.clips.find((clip) => clip.id === selectedClipId && (clip.kind === "video" || clip.kind === "audio" || clip.kind === "image")) || null : null;
    const hasRenderableMedia = getVisibleMediaClips(draft).length > 0;
    const hasSubtitleTargetNode = Boolean(selectedSubtitleClip?.nodeId && nodes.some((item) => item.id === selectedSubtitleClip.nodeId));

    const resetPlayheadToStart = useCallback(() => {
        setPreviewPlaying(false);
        seekPlayheadTo(0);
        if (trackAreaRef.current) trackAreaRef.current.scrollLeft = 0;
    }, [seekPlayheadTo]);

    const pluginTimelineContext = useMemo<PluginTimelineContext>(() => ({
        projectId: projectId ?? "",
        projectTitle: node?.title || undefined,
        timeline: draft,
        nodes,
        selectedClipIds,
        playheadMs,
        commitTimeline: (next) => {
            const normalized = normalizeTimelineProject(next);
            normalized.clips.forEach((clip) => {
                if (clip.kind === "subtitle" && clip.nodeId) {
                    authoredSubtitleNodeIdsRef.current.add(clip.nodeId);
                }
            });
            commitDraft(() => normalized);
        },
    }), [commitDraft, draft, node?.title, nodes, playheadMs, projectId, selectedClipIds]);

    const title = (
        <CanvasTimelineHeader
            saving={saving}
            finalizingExport={finalizingExport}
            onClose={() => requestClose()}
            onRequestAgentEdit={onRequestAgentEdit ? prompt => requestClose(() => {
                onClose();
                onRequestAgentEdit(prompt);
            }) : undefined}
        >
            <CanvasTimelineHeaderActions
                context={pluginTimelineContext}
                showShortcuts={showShortcuts}
                onShowShortcuts={setShowShortcuts}
                onMenuOpenChange={(shown) => setActiveMenu(shown ? "export" : null)}
                exporting={exporting}
            />
        </CanvasTimelineHeader>
    );

    const previewToolbar = (
        <CanvasTimelineToolbar
            theme={theme}
            playheadMs={playheadMs}
            onResetPlayhead={resetPlayheadToStart}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={undo}
            onRedo={redo}
            snapEnabled={snapEnabled}
            onToggleSnap={() => setSnapEnabled((value) => !value)}
            rippleEnabled={rippleEnabled}
            onToggleRipple={() => setRippleEnabled((value) => !value)}
            onCloseGaps={handleCloseGaps}
            onAlignSourceBeats={handleAlignSourceBeats}
            onZoomOut={() => setZoomLevel((value) => zoomOut(value))}
            onZoomIn={() => setZoomLevel((value) => zoomIn(value))}
            onFitZoom={() => setZoomLevel(getFitTimelineZoom(durationMs, viewportWidth))}
            addableNodes={addableNodes}
            onMenuOpenChange={(shown) => setActiveMenu(shown ? "media" : null)}
            onAddNodeToTimeline={addNodeToTimeline}
            onOpenAssetLibrary={onOpenAssetLibrary}
            onOpenProjectAssets={onOpenProjectAssets}
            onUploadFiles={(files) => void handleLocalUpload(files)}
            hasClips={draft.clips.length > 0}
            onSplitClipAtPlayhead={splitClipAtPlayhead}
            selectedCount={selectedClipIds.length}
            onDeleteSelectedClip={deleteSelectedClip}
            onAddManualSubtitle={() => addManualSubtitleClip()}
            autoSubtitleTrigger={
                <CanvasTimelineAutoSubtitlePopover
                    theme={theme}
                    models={autoSubtitle.models} model={autoSubtitle.model}
                    onModelChange={autoSubtitle.setModel}
                    localWhisperConfigured={autoSubtitle.localWhisperConfigured}
                    loadingModels={autoSubtitle.loadingModels}
                    onRefreshModels={() => void autoSubtitle.refreshModels()}
                    open={autoOpen} onOpenChange={showAuto} onOpen={autoSubtitle.ensureModelsLoaded}
                    running={autoSubtitle.running} status={autoSubtitle.status} errorDetail={autoSubtitle.errorDetail}
                    targetsCount={autoSubtitle.targetsCount}
                    fromSelection={autoSubtitle.fromSelection}
                    scope={autoSubtitle.scope} onScopeChange={autoSubtitle.setScope}
                    hasSelectedTargets={autoSubtitle.hasSelectedTargets}
                    hasAudioTargets={autoSubtitle.hasAudioTargets}
                    hasVideoTargets={autoSubtitle.hasVideoTargets}
                    hasOverlappingTargets={autoSubtitle.hasOverlappingTargets}
                    onRun={() => void autoSubtitle.run()} onCancel={autoSubtitle.cancel}
                    subtitleStyle={draft.output?.subtitleStyle}
                    onChangeSubtitleStyle={updateSubtitleStyle}
                />
            }
            uploadInputRef={uploadInputRef}
        />
    );

    return (
        <AppModal
            className="canvas-timeline-dialog"
            keyboard={!menuOpen && !showShortcuts}
            classNames={{ body: "text-sm" }}
            style={{
                "--editor-bg": theme.node.panel,
                "--editor-panel": theme.node.fill,
                "--editor-line": theme.toolbar.border,
                "--editor-text": theme.node.text,
                "--editor-muted": theme.node.muted,
                "--editor-button-bg": theme.node.fill,
                "--editor-button-line": theme.toolbar.border,
            } as CSSProperties}
            styles={{
                container: { height: "min(820px, calc(100dvh - 24px))", display: "flex", flexDirection: "column" },
                header: { flexShrink: 0 },
                body: { minHeight: 0, flex: "1 1 0px", display: "flex", flexDirection: "column", overflow: "hidden", color: theme.node.text },
            }}
            title={title}
            open={open}
            centered
            closable={false}
            footer={null}
            width="min(1360px, calc(100vw - 24px))"
            destroyOnHidden
            onCancel={() => requestClose()}
            flush
            stageDocked
        >
            <div
                data-canvas-keyboard-scope
                data-agent-quote-source={`多轨时间线 · ${node?.title || "时间线"}`}
                data-agent-quote-kind="timeline"
                data-agent-quote-node-id={node?.id || ""}
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
                <CanvasTimelineWorkspace preview={(
                    <CanvasTimelinePreview
                        toolbar={previewToolbar}
                        clips={draft.clips}
                        tracks={draft.tracks}
                        output={draft.output}
                        nodes={nodes}
                        playheadMs={playheadMs}
                        seekSeq={seekSeq}
                        playing={previewPlaying}
                        theme={theme}
                        onTogglePlay={togglePreview}
                        onTriggerUpload={() => uploadInputRef.current?.click()}
                        onUploadFiles={(files) => void handleLocalUpload(files)}
                        onStepFrame={(direction) => stepPlayheadFrame(direction, false)}
                        onSeek={seekPreview}
                        onRequestPause={() => setPreviewPlaying(false)}
                        onPlayheadChange={(ms) => setPlayheadMs(clampPlayheadMs(ms))}
                        onRequestRegionComment={onRequestRegionComment}
                        onUpdateClipOverlay={(clipId, overlay) => updateClip(clipId, { overlay })}
                        subtitleEditor={selectedSubtitleClip && selectedClipIds.length === 1 && (
                            <TimelineSubtitleEditor clip={selectedSubtitleClip} clips={draft.clips} style={draft.output?.subtitleStyle}
                                focus={autoFocusSubtitleClipId === selectedSubtitleClip.id} onFocused={clearAutoFocusSubtitle}
                                onEdit={hasSubtitleTargetNode && onOpenSubtitleDialog ? id => requestClose(() => onOpenSubtitleDialog(id)) : undefined}
                                onUpdate={updateClip} onSplit={handleSplitSubtitleClip} onChange={updateSubtitleStyle}
                                onSelect={clip => { selectClips([clip.id], clip.id); seekPreview(clip.startMs); }}
                                onPreview={() => {
                                    setPreviewPlaying(false);
                                    const { startMs, durationMs } = selectedSubtitleClip;
                                    if (playheadMs < startMs || playheadMs >= startMs + durationMs) seekPreview(startMs);
                                }} />
                        )}
                        properties={selectedMediaClip && selectedClipIds.length === 1 && (
                            <TimelineMediaProperties key={selectedMediaClip.id} draft={draft} nodes={nodes} theme={theme}
                                selectedMediaClip={selectedMediaClip} onUpdateSelectedMediaNumbers={updateSelectedMediaNumbers}
                                onPreviewSelectedMediaNumbers={previewSelectedMediaNumbers} onCommitMediaNumberGesture={commitMediaNumberGesture}
                                onSnapAndCrossfade={handleSnapAndCrossfade} onToggleOverlay={(id) => commitDraft((c) => toggleClipOverlayInProject(c, id))}
                            />
                        )}
                        selectedIds={selectedClipIdSet}
                        onSelectClip={(clipId) => selectClips([clipId], clipId)}
                    />
                )}>
                    <CanvasTimelineTrackArea
                        draft={draft}
                        nodes={nodes}
                        theme={theme}
                        pxPerMs={pxPerMs}
                        durationMs={durationMs}
                        playheadMs={playheadMs}
                        playing={previewPlaying}
                        trackWidth={trackWidth}
                        selectedClipIds={selectedClipIdSet}
                        dragGuide={dragGuide}
                        trackAreaRef={trackAreaRef}
                        scrollRef={scrollRef}
                        onSeek={(ms) => {
                            setPreviewPlaying(false);
                            seekPlayheadTo(clampPlayheadMs(ms));
                        }}
                        onSelectClips={selectClips}
                        onClipPointerDown={handleClipPointerDown}
                        onClipPointerMove={handleClipPointerMove}
                        onClipPointerUp={handleClipPointerUp}
                        onToggleTrackMute={toggleTrackMute}
                        onToggleTrackVisibility={toggleTrackVisibility}
                        onAddManualSubtitle={(atMs) => addManualSubtitleClip(atMs)}
                        onUploadFiles={(files) => void handleLocalUpload(files)}
                        onViewportWidth={setViewportWidth}
                    />
                </CanvasTimelineWorkspace>

                <CanvasTimelineInspector
                    canSave={draft.clips.length > 0 || Boolean(timeline?.clips.length)}
                    theme={theme} saving={saving} hasRenderableMedia={hasRenderableMedia} durationMs={durationMs}
                    exporting={exporting} exportPercent={exportPercent} exportDetail={exportDetail} finalizingExport={finalizingExport}
                    selectedCount={selectedClipIds.length} inlineFeedback={inlineFeedback} onDismissFeedback={dismissFeedback}
                    onDeleteSelected={deleteSelectedClip}
                    onClearSelection={() => selectClips([], null)}
                    onAbortExport={abortExport}
                    onExport={() => void handleExport()}
                    exportResult={exportResult}
                    onExportArchive={() => void handleExportArchive()}
                    onExportJianyingDraft={() => void handleExportDraft("jianying")}
                    onExportCapCutDraft={() => void handleExportDraft("capcut")}
                    draftTargets={draftTargets}
                    onMenuOpenChange={setExportMenuOpen}
                    outputSettings={(
                        <TimelineOutputSettings output={draft.output} onUpdateOutput={updateOutputOptions}
                            companionExport={companionExport} onChangeCompanionExport={setCompanionExport} exporting={exporting} />
                    )}
                    onSave={() => void handleSave()}
                />
            </div>
        </AppModal>
    );
}
