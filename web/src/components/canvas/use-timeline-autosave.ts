import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import {
    collectTimelineSubtitleSyncNodeIds,
    extractNodeSubtitleEntriesFromTimeline,
} from "@/lib/timeline/timeline-build";
import { normalizeTimelineProject } from "@/lib/timeline/timeline-tracks";
import type { CanvasNodeData } from "@/types/canvas";
import type { SrtEntry, TimelineProject, TimelineSubtitleOutputStyle } from "@/types/timeline";

export type TimelineAutoSaveStatus = "idle" | "saving" | "saved" | "error";

export type UseTimelineAutosaveOptions = {
    open: boolean;
    draftHydrated: boolean;
    draft: TimelineProject;
    timeline: TimelineProject | null;
    nodes: CanvasNodeData[];
    isExportBusy: () => boolean;
    authoredSubtitleNodeIdsRef: MutableRefObject<Set<string>>;
    subtitleStyleEditedRef: MutableRefObject<boolean>;
    onSave: (timeline: TimelineProject) => void | Promise<void>;
    onSaveSubtitles: (
        nodeId: string,
        entries: SrtEntry[],
        subtitleStyle?: TimelineSubtitleOutputStyle,
        updatedAt?: string,
    ) => void;
    debounceMs?: number;
};

/**
 * Non-destructive silent autosave for CanvasTimelineDialog:
 * - Debounces edits (600ms) while editing without closing the dialog or firing noisy toasts.
 * - Tracks the pre-normalization snapshot signature to prevent infinite save loops when
 *   reconciled subtitle clips differ from the raw draft.
 * - Serializes in-flight saves with a session generation counter so close/reopen never leaks.
 * - Flushes active focused inputs (preserving macOS WKWebView unblurred caption inputs) on close.
 */
export function useTimelineAutosave({
    open,
    draftHydrated,
    draft,
    timeline,
    nodes,
    isExportBusy,
    authoredSubtitleNodeIdsRef,
    subtitleStyleEditedRef,
    onSave,
    onSaveSubtitles,
    debounceMs = 600,
}: UseTimelineAutosaveOptions) {
    const [status, setStatus] = useState<TimelineAutoSaveStatus>("idle");
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const draftRef = useRef(draft);
    draftRef.current = draft;
    const timelineRef = useRef(timeline);
    timelineRef.current = timeline;
    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;
    const onSaveRef = useRef(onSave);
    onSaveRef.current = onSave;
    const onSaveSubtitlesRef = useRef(onSaveSubtitles);
    onSaveSubtitlesRef.current = onSaveSubtitles;

    const timerRef = useRef<number | null>(null);
    const inFlightRef = useRef<Promise<boolean> | null>(null);
    const pendingQueuedRef = useRef(false);
    const lastSavedDraftSigRef = useRef<string>("");
    const sessionIdRef = useRef(0);
    const mountedRef = useRef(true);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            sessionIdRef.current += 1;
        };
    }, []);

    const clearTimer = useCallback(() => {
        if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    }, []);

    const serialize = useCallback((project: TimelineProject) => {
        return JSON.stringify({
            tracks: project.tracks,
            clips: project.clips,
            output: project.output ?? null,
            dismissedNodeIds: project.dismissedNodeIds ?? [],
        });
    }, []);

    // Reset baseline and invalidate any stale in-flight save when opening/closing sessions.
    useEffect(() => {
        sessionIdRef.current += 1;
        if (!open) {
            clearTimer();
            pendingQueuedRef.current = false;
            setStatus("idle");
            setErrorMessage(null);
            setSaving(false);
            return;
        }
        if (!draftHydrated) return;
        const base = timelineRef.current ? normalizeTimelineProject(timelineRef.current) : null;
        lastSavedDraftSigRef.current = base ? serialize(base) : serialize(draftRef.current);
        setStatus("saved");
        setErrorMessage(null);
    }, [open, draftHydrated, clearTimer, serialize]);

    const runSaveInternal = useCallback(async (snapshot: TimelineProject, attemptSig: string, sessionId: number): Promise<boolean> => {
        const currentTimeline = timelineRef.current;
        const currentNodes = nodesRef.current;
        const baseTimelineUpdatedMs = Date.parse(currentTimeline?.updatedAt || "") || 0;
        const clearedSubtitleNodeIds = new Set(
            currentNodes
                .filter((item) => {
                    if (authoredSubtitleNodeIdsRef.current.has(item.id)) return false;
                    if ((item.metadata?.subtitleEntries?.length ?? 0) > 0) return false;
                    const nodeUpdatedMs = Date.parse(item.metadata?.subtitleUpdatedAt || "") || 0;
                    return nodeUpdatedMs > 0 && nodeUpdatedMs > baseTimelineUpdatedMs;
                })
                .map((item) => item.id),
        );
        const savedAt = new Date().toISOString();
        const base = normalizeTimelineProject({ ...snapshot, updatedAt: savedAt });
        const reconciledClips = clearedSubtitleNodeIds.size
            ? base.clips.filter((clip) => !(clip.kind === "subtitle" && clearedSubtitleNodeIds.has(clip.nodeId)))
            : base.clips;
        const normalized = normalizeTimelineProject({ ...base, clips: reconciledClips, updatedAt: savedAt });

        if (mountedRef.current && sessionIdRef.current === sessionId) {
            setSaving(true);
            setStatus("saving");
            setErrorMessage(null);
        }
        try {
            await onSaveRef.current(normalized);
            if (sessionIdRef.current !== sessionId) return true;
            const subtitleNodeIds = collectTimelineSubtitleSyncNodeIds(normalized, currentTimeline, currentNodes);
            const timelineSubtitleStyle = normalized.output?.subtitleStyle;
            subtitleNodeIds.forEach((subNodeId) => {
                const targetNode = currentNodes.find((item) => item.id === subNodeId);
                const shouldSyncStyle = Boolean(
                    timelineSubtitleStyle && (subtitleStyleEditedRef.current || !targetNode?.metadata?.subtitleStyle),
                );
                onSaveSubtitlesRef.current(
                    subNodeId,
                    extractNodeSubtitleEntriesFromTimeline(normalized, subNodeId, currentNodes),
                    shouldSyncStyle ? timelineSubtitleStyle : undefined,
                    savedAt,
                );
            });
            // Record pre-normalization signature so reconciled diffs never re-trigger an infinite loop.
            lastSavedDraftSigRef.current = attemptSig;
            if (mountedRef.current && sessionIdRef.current === sessionId) {
                setStatus("saved");
                setErrorMessage(null);
            }
            return true;
        } catch (error) {
            if (mountedRef.current && sessionIdRef.current === sessionId) {
                setStatus("error");
                setErrorMessage(error instanceof Error ? error.message : "自动保存失败，请重试");
            }
            return false;
        } finally {
            if (mountedRef.current && sessionIdRef.current === sessionId) {
                setSaving(false);
            }
        }
    }, [authoredSubtitleNodeIdsRef, subtitleStyleEditedRef]);

    const persistLatest = useCallback(async (): Promise<boolean> => {
        clearTimer();
        const activeSession = sessionIdRef.current;
        while (inFlightRef.current) {
            pendingQueuedRef.current = true;
            const firstOk = await inFlightRef.current;
            if (sessionIdRef.current !== activeSession) return true;
            if (!firstOk) return false;
            if (!pendingQueuedRef.current && serialize(draftRef.current) === lastSavedDraftSigRef.current) {
                return true;
            }
        }
        const runLoop = async (): Promise<boolean> => {
            let ok = true;
            do {
                pendingQueuedRef.current = false;
                if (sessionIdRef.current !== activeSession) break;
                const snapshot = draftRef.current;
                const currentSig = serialize(snapshot);
                if (currentSig === lastSavedDraftSigRef.current) {
                    if (mountedRef.current && sessionIdRef.current === activeSession) {
                        setStatus("saved");
                        setErrorMessage(null);
                    }
                    break;
                }
                ok = await runSaveInternal(snapshot, currentSig, activeSession);
                if (!ok || sessionIdRef.current !== activeSession) break;
            } while (pendingQueuedRef.current || serialize(draftRef.current) !== lastSavedDraftSigRef.current);
            return ok;
        };
        const promise = runLoop().finally(() => {
            if (inFlightRef.current === promise) inFlightRef.current = null;
        });
        inFlightRef.current = promise;
        return promise;
    }, [clearTimer, runSaveInternal, serialize]);

    // Debounced silent autosave while dialog is open.
    useEffect(() => {
        if (!open || !draftHydrated || isExportBusy()) return;
        const currentSig = serialize(draft);
        if (currentSig === lastSavedDraftSigRef.current) return;
        clearTimer();
        timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            if (!isExportBusy()) {
                void persistLatest();
            }
        }, debounceMs);
        return clearTimer;
    }, [open, draftHydrated, draft, debounceMs, clearTimer, isExportBusy, persistLatest, serialize]);

    const flushBeforeClose = useCallback(async (): Promise<boolean> => {
        clearTimer();
        // Commit any active unblurred input (important on macOS WKWebView when clicking Back directly).
        if (typeof document !== "undefined") {
            const active = document.activeElement;
            if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
                active.blur();
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (serialize(draftRef.current) === lastSavedDraftSigRef.current && !inFlightRef.current) {
            return true;
        }
        return persistLatest();
    }, [clearTimer, persistLatest, serialize]);

    const retryAutoSave = useCallback(() => {
        void persistLatest();
    }, [persistLatest]);

    return {
        saving,
        autoSaveStatus: status,
        autoSaveError: errorMessage,
        retryAutoSave,
        flushBeforeClose,
        persistLatest,
    };
}
