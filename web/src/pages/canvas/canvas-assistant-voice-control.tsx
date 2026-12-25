import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Tooltip } from "antd";
import { ChevronDown, ChevronUp, CornerDownLeft, Eye, Mic, MicOff, PhoneOff, Radio, Trash2 } from "lucide-react";

import { fetchRealtimeVoiceStatus } from "@/services/api/realtime-voice";
import {
    VoiceDirectorSession,
    type VoiceActionTag,
    type VoiceDirectorPhase,
    type VoiceInputMode,
    type VoiceUsageSummary,
} from "@/services/voice-director/session";
import { emptyVoiceUsage, formatDurationClock } from "@/services/voice-director/usage";
import { selectCanvasVoiceLog, useCanvasVoiceLogStore } from "@/stores/canvas/use-canvas-voice-log-store";
import { useCanvasVoiceBridge, type VoiceBridgeSource } from "./use-canvas-voice-bridge";

const PHASE_LABEL: Record<VoiceDirectorPhase, string> = {
    idle: "语音导演",
    connecting: "连接中…",
    listening: "聆听中",
    thinking: "思考中…",
    speaking: "播报中",
    working: "执行中",
    error: "连接异常",
};

const ROLE_LABEL: Record<"user" | "assistant" | "system", string> = {
    user: "你",
    assistant: "导演",
    system: "动作",
};

function isEditableShortcutTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (target.isContentEditable) return true;
    const role = target.getAttribute("role");
    return role === "textbox" || role === "combobox" || Boolean(target.closest("[contenteditable='true'], [role='textbox']"));
}

function formatClockTime(timestamp: number): string {
    const d = new Date(timestamp);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function useCanvasAssistantVoiceDirector(source: VoiceBridgeSource): {
    headerButton: ReactNode;
    statusStrip: ReactNode;
} {
    const [allowed, setAllowed] = useState(false);
    const [phase, setPhase] = useState<VoiceDirectorPhase>("idle");
    const [muted, setMuted] = useState(false);
    const [inputMode, setInputMode] = useState<VoiceInputMode>("vad");
    const [pttHolding, setPttHolding] = useState(false);
    const [level, setLevel] = useState(0);
    const [visualLabel, setVisualLabel] = useState("");
    const [usage, setUsage] = useState<VoiceUsageSummary>(emptyVoiceUsage);
    const [elapsedMs, setElapsedMs] = useState(0);
    const [lastLine, setLastLine] = useState("");
    const [errorText, setErrorText] = useState("");
    const [logOpen, setLogOpen] = useState(false);
    const sessionRef = useRef<VoiceDirectorSession | null>(null);
    const startedAtRef = useRef<number | null>(null);
    const prevCanvasIdRef = useRef(source.canvasId);
    const pttHoldingRef = useRef(false);
    pttHoldingRef.current = pttHolding;

    const entries = useCanvasVoiceLogStore((state) => selectCanvasVoiceLog(state, source.canvasId));
    const appendEntry = useCanvasVoiceLogStore((state) => state.appendEntry);
    const clearCanvasLog = useCanvasVoiceLogStore((state) => state.clearCanvasLog);

    const active = phase !== "idle" && phase !== "error";

    const bridge = useCanvasVoiceBridge(source, {
        active,
        onInjectProgress: (text, tag) => sessionRef.current?.injectProgress(text, tag),
        onPushVisual: (snapshot) => { sessionRef.current?.sendVisualSnapshot(snapshot); },
    });
    const bridgeRef = useRef(bridge);
    bridgeRef.current = bridge;

    useEffect(() => {
        if (!source.canvasId) return;
        const controller = new AbortController();
        fetchRealtimeVoiceStatus(controller.signal)
            .then((st) => setAllowed(Boolean(st?.enabled && st?.allowed)))
            .catch(() => setAllowed(false));
        return () => controller.abort();
    }, [source.canvasId]);

    useEffect(() => {
        if (!active) {
            startedAtRef.current = null;
            setElapsedMs(0);
            setPttHolding(false);
            setLevel(0);
            return;
        }
        if (startedAtRef.current === null) startedAtRef.current = Date.now();
        const timer = setInterval(() => {
            if (startedAtRef.current !== null) setElapsedMs(Date.now() - startedAtRef.current);
        }, 1_000);
        return () => clearInterval(timer);
    }, [active]);

    const clearSession = useCallback(() => {
        sessionRef.current = null;
        setMuted(false);
        setPttHolding(false);
        setLevel(0);
    }, []);

    const stopSession = useCallback(() => {
        const s = sessionRef.current;
        sessionRef.current = null;
        s?.stop();
        setPhase("idle");
        setMuted(false);
        setPttHolding(false);
        setLevel(0);
    }, []);

    useEffect(() => {
        if (prevCanvasIdRef.current !== source.canvasId) {
            prevCanvasIdRef.current = source.canvasId;
            if (sessionRef.current) stopSession();
            setErrorText("");
            setLastLine("");
            setVisualLabel("");
            setUsage(emptyVoiceUsage());
            setLogOpen(false);
        }
    }, [source.canvasId, stopSession]);

    useEffect(() => () => {
        sessionRef.current?.stop();
        sessionRef.current = null;
    }, []);

    // Global Alt+Space push-to-talk shortcut while active in PTT mode (never steals editable focus).
    useEffect(() => {
        if (!active || inputMode !== "ptt") return;
        const releaseHold = () => {
            if (!pttHoldingRef.current) return;
            pttHoldingRef.current = false;
            setPttHolding(false);
            sessionRef.current?.endPushToTalk();
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.repeat || !event.altKey || event.code !== "Space") return;
            if (isEditableShortcutTarget(event.target)) return;
            event.preventDefault();
            if (!muted && sessionRef.current?.beginPushToTalk()) {
                pttHoldingRef.current = true;
                setPttHolding(true);
            }
        };
        const handleKeyUp = (event: KeyboardEvent) => {
            if (event.code !== "Space" && event.key !== "Alt") return;
            releaseHold();
        };
        const handleVisibilityChange = () => {
            if (document.hidden) releaseHold();
        };
        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", releaseHold);
        document.addEventListener("visibilitychange", handleVisibilityChange);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", releaseHold);
            document.removeEventListener("visibilitychange", handleVisibilityChange);
        };
    }, [active, inputMode, muted]);

    const toggleSession = useCallback(() => {
        if (sessionRef.current) {
            stopSession();
            return;
        }
        setErrorText("");
        setLastLine("");
        setVisualLabel("");
        setUsage(emptyVoiceUsage());
        const targetCanvasId = source.canvasId;
        const session = new VoiceDirectorSession({
            initialInputMode: inputMode,
            onPhaseChange: setPhase,
            onLevel: setLevel,
            onUsage: setUsage,
            onVisualSeen: setVisualLabel,
            onTranscript: (role, text) => {
                setLastLine(`${role === "user" ? "你" : "导演"}：${text}`);
                appendEntry(targetCanvasId, { role, text });
            },
            onToolAction: (tag: VoiceActionTag, detail: string) => {
                appendEntry(targetCanvasId, { role: "system", text: detail, actionTag: tag });
            },
            onError: (msg) => setErrorText(msg),
            onClose: () => {
                if (sessionRef.current === session) clearSession();
            },
            onDispatch: (instruction, targetNodeIds) => bridgeRef.current.dispatch(instruction, targetNodeIds),
            onSteer: (instruction) => bridgeRef.current.steer(instruction),
            onCancelTask: () => bridgeRef.current.cancelTask(),
            onFocusNodes: (nodeIds) => bridgeRef.current.focusNodes(nodeIds),
            onCaptureReviewPoint: (pause) => bridgeRef.current.captureReviewPoint(pause),
            onRequestVisualSnapshot: () => bridgeRef.current.requestVisualSnapshot(),
            onGetCanvasBrief: () => bridgeRef.current.buildBrief(),
        });
        sessionRef.current = session;
        void session.start().catch(() => {
            if (sessionRef.current === session) clearSession();
        });
    }, [appendEntry, clearSession, inputMode, source.canvasId, stopSession]);

    const switchInputMode = useCallback((next: VoiceInputMode) => {
        setInputMode(next);
        setPttHolding(false);
        sessionRef.current?.setInputMode(next);
    }, []);

    const toggleMute = useCallback(() => {
        setMuted((prev) => {
            const next = !prev;
            sessionRef.current?.setMuted(next);
            return next;
        });
    }, []);

    const handlePttDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
        if (muted || !sessionRef.current?.beginPushToTalk()) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        pttHoldingRef.current = true;
        setPttHolding(true);
    }, [muted]);

    const handlePttUp = useCallback(() => {
        if (!pttHoldingRef.current) return;
        pttHoldingRef.current = false;
        setPttHolding(false);
        sessionRef.current?.endPushToTalk();
    }, []);

    if (!allowed || !source.canvasId) {
        return { headerButton: null, statusStrip: null };
    }

    const headerButton = (
        <Tooltip title={active ? `${PHASE_LABEL[phase]}（点击挂断）` : "实时语音导演（内测）"}>
            <button
                type="button"
                className="canvas-assistant-icon-btn"
                aria-label={active ? "结束语音导演" : "开启语音导演"}
                aria-pressed={active}
                data-active={active ? "true" : undefined}
                onClick={toggleSession}
            >
                {active ? <Radio size={15} aria-hidden="true" /> : <Mic size={15} aria-hidden="true" />}
            </button>
        </Tooltip>
    );

    const showStrip = active || Boolean(errorText) || entries.length > 0;
    const bars = [0.45, 1, 0.65].map((weight, idx) => {
        const pct = active && !muted ? Math.max(22, Math.min(100, Math.round(level * weight * 100))) : 22;
        return (
            <span
                key={idx}
                className="w-0.5 rounded-full bg-[var(--ui-ink)] transition-[height] duration-75 motion-reduce:transition-none"
                style={{ height: `${Math.round((pct / 100) * 12)}px` }}
            />
        );
    });

    const statusStrip = showStrip ? (
        <div
            data-testid="voice-director-strip"
            className="flex flex-col border-b border-[var(--user-border)] bg-[var(--user-surface-muted)] text-[length:var(--fs-caption)] text-[var(--user-ink)]"
        >
            <div className="flex items-center gap-2 px-3 py-1.5">
                <div className="flex min-w-0 flex-1 items-center gap-2" role="status" aria-live="polite">
                    <span className="inline-flex h-3 items-end gap-0.5" aria-hidden="true">{bars}</span>
                    <span className="shrink-0 font-medium text-[var(--user-ink)]">{PHASE_LABEL[phase]}</span>
                    {active ? (
                        <span className="shrink-0 font-mono text-[var(--user-ink-muted)] tabular-nums">
                            {formatDurationClock(elapsedMs)}
                        </span>
                    ) : null}
                </div>

                {active ? (
                    <div className="flex shrink-0 items-center gap-1">
                        <div className="flex items-center rounded-[var(--r-md)] border border-[var(--user-border)] bg-[var(--user-surface)] p-0.5">
                            <button
                                type="button"
                                aria-pressed={inputMode === "vad"}
                                data-active={inputMode === "vad" ? "true" : undefined}
                                onClick={() => switchInputMode("vad")}
                                className={inputMode === "vad"
                                    ? "rounded-[var(--r-sm)] bg-[var(--ui-ink)] px-1.5 py-0.5 text-[length:var(--fs-caption)] font-medium text-[var(--ui-inverse)]"
                                    : "rounded-[var(--r-sm)] px-1.5 py-0.5 text-[length:var(--fs-caption)] text-[var(--user-ink-muted)] hover:text-[var(--user-ink)]"}
                            >
                                自由通话
                            </button>
                            <button
                                type="button"
                                aria-pressed={inputMode === "ptt"}
                                data-active={inputMode === "ptt" ? "true" : undefined}
                                onClick={() => switchInputMode("ptt")}
                                className={inputMode === "ptt"
                                    ? "rounded-[var(--r-sm)] bg-[var(--ui-ink)] px-1.5 py-0.5 text-[length:var(--fs-caption)] font-medium text-[var(--ui-inverse)]"
                                    : "rounded-[var(--r-sm)] px-1.5 py-0.5 text-[length:var(--fs-caption)] text-[var(--user-ink-muted)] hover:text-[var(--user-ink)]"}
                            >
                                按住说话
                            </button>
                        </div>
                        <button
                            type="button"
                            className="rounded-[var(--r-md)] p-1 text-[var(--user-ink-muted)] hover:bg-[var(--user-surface-hover)] hover:text-[var(--user-ink)]"
                            aria-label={muted ? "取消静音" : "静音"}
                            aria-pressed={muted}
                            onClick={toggleMute}
                        >
                            {muted ? <MicOff size={13} aria-hidden="true" /> : <Mic size={13} aria-hidden="true" />}
                        </button>
                        <button
                            type="button"
                            className="rounded-[var(--r-md)] p-1 text-[var(--user-ink-muted)] hover:bg-[var(--user-surface-hover)] hover:text-[var(--user-ink)]"
                            aria-label="挂断语音导演"
                            onClick={stopSession}
                        >
                            <PhoneOff size={13} aria-hidden="true" />
                        </button>
                    </div>
                ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2 px-3 pb-1.5">
                {visualLabel ? (
                    <span
                        title={`当前视觉上下文：${visualLabel}`}
                        className="inline-flex max-w-[160px] shrink-0 items-center gap-1 rounded-[var(--r-sm)] border border-[var(--user-border)] bg-[var(--user-surface)] px-1.5 py-0.5 text-[length:var(--fs-caption)] text-[var(--user-ink-muted)]"
                    >
                        <Eye size={12} aria-hidden="true" className="shrink-0" />
                        <span className="truncate">已看：{visualLabel}</span>
                    </span>
                ) : null}

                {active && inputMode === "ptt" ? (
                    <button
                        type="button"
                        data-testid="voice-director-ptt-btn"
                        aria-pressed={pttHolding}
                        data-active={pttHolding ? "true" : undefined}
                        disabled={muted}
                        onPointerDown={handlePttDown}
                        onPointerUp={handlePttUp}
                        onPointerCancel={handlePttUp}
                        onLostPointerCapture={handlePttUp}
                        className={pttHolding
                            ? "shrink-0 select-none rounded-[var(--r-md)] bg-[var(--ui-ink)] px-2.5 py-0.5 text-[length:var(--fs-caption)] font-medium text-[var(--ui-inverse)]"
                            : "shrink-0 select-none rounded-[var(--r-md)] border border-[var(--user-border)] bg-[var(--user-surface)] px-2.5 py-0.5 text-[length:var(--fs-caption)] font-medium text-[var(--user-ink)] hover:bg-[var(--user-surface-hover)] disabled:opacity-50"}
                    >
                        {pttHolding ? "松开发送" : "按住说话 (⌥Space)"}
                    </button>
                ) : null}

                <span
                    className={errorText
                        ? "min-w-0 flex-1 break-words text-[var(--destructive)]"
                        : "min-w-0 flex-1 truncate text-[var(--user-ink-muted)]"}
                    title={!errorText ? lastLine : undefined}
                >
                    {errorText || lastLine || (inputMode === "ptt" ? (pttHolding ? "正在收音…" : "") : "开口即派活，可随时插话")}
                </span>

                {entries.length > 0 || usage.turns > 0 ? (
                    <button
                        type="button"
                        aria-expanded={logOpen}
                        onClick={() => setLogOpen((open) => !open)}
                        className="inline-flex shrink-0 items-center gap-0.5 rounded-[var(--r-sm)] px-1.5 py-0.5 text-[length:var(--fs-caption)] text-[var(--user-ink-muted)] hover:bg-[var(--user-surface-hover)] hover:text-[var(--user-ink)]"
                    >
                        <span className="tabular-nums">记录 ({entries.length})</span>
                        {logOpen ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                    </button>
                ) : null}
            </div>

            {logOpen ? (
                <div
                    data-testid="voice-director-log-panel"
                    className="flex max-h-52 flex-col gap-1.5 overflow-y-auto border-t border-[var(--user-border)] bg-[var(--user-surface)] px-3 py-2"
                >
                    <div className="flex items-center justify-between gap-2 text-[length:var(--fs-caption)] text-[var(--user-ink-muted)]">
                        <span className="min-w-0 truncate tabular-nums">
                            {usage.turns > 0
                                ? `${usage.turns} 轮 · 输入 ${usage.textInputTokens + usage.audioInputTokens + usage.videoInputTokens}（音 ${usage.audioInputTokens} / 图 ${usage.videoInputTokens}）· 输出 ${usage.textOutputTokens + usage.audioOutputTokens} tokens`
                                : "暂未产生对话统计"}
                        </span>
                        {entries.length > 0 ? (
                            <button
                                type="button"
                                className="inline-flex shrink-0 items-center gap-1 rounded-[var(--r-sm)] px-1.5 py-0.5 hover:bg-[var(--user-surface-hover)] hover:text-[var(--user-ink)]"
                                onClick={() => clearCanvasLog(source.canvasId)}
                            >
                                <Trash2 size={12} aria-hidden="true" />
                                清空
                            </button>
                        ) : null}
                    </div>
                    {entries.map((entry) => (
                        <div key={entry.id} className="flex items-start gap-2 text-[length:var(--fs-caption)] leading-5">
                            <span className="shrink-0 font-mono text-[var(--user-ink-soft)] tabular-nums">{formatClockTime(entry.timestamp)}</span>
                            <span className="shrink-0 font-medium text-[var(--user-ink)]">{ROLE_LABEL[entry.role]}</span>
                            {entry.actionTag ? (
                                <span className="shrink-0 rounded-[var(--r-sm)] border border-[var(--user-border)] bg-[var(--user-surface-muted)] px-1 text-[var(--user-ink-muted)]">
                                    {entry.actionTag}
                                </span>
                            ) : null}
                            <span className="min-w-0 flex-1 break-words text-[var(--user-ink-muted)]">{entry.text}</span>
                            {source.onFillDraft && entry.role !== "assistant" ? (
                                <button
                                    type="button"
                                    title="填入输入框"
                                    aria-label="填入输入框"
                                    onClick={() => source.onFillDraft?.(entry.text)}
                                    className="shrink-0 rounded-[var(--r-sm)] p-0.5 text-[var(--user-ink-soft)] hover:bg-[var(--user-surface-hover)] hover:text-[var(--user-ink)]"
                                >
                                    <CornerDownLeft size={12} aria-hidden="true" />
                                </button>
                            ) : null}
                        </div>
                    ))}
                </div>
            ) : null}
        </div>
    ) : null;

    return { headerButton, statusStrip };
}
