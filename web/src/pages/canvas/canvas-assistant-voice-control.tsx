import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Tooltip } from "antd";
import {
    AudioLines,
    Hand,
    MessageSquareText,
    Mic,
    MicOff,
    PenLine,
    PhoneOff,
    Trash2,
    X,
} from "lucide-react";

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
import "./canvas-voice-director-capsule.css";

const PHASE_LABEL: Record<VoiceDirectorPhase, string> = {
    idle: "实时语音导演",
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

const ORB_BAR_WEIGHTS = [0.55, 1, 0.8, 0.45] as const;
const VIEWPORT_MARGIN = 16;
const CAPSULE_TOOLTIP_STYLES = {
    root: { zIndex: 1150, pointerEvents: "none" as const },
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

const PTT_SHORTCUT_LABEL =
    typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || "")
        ? "⌥Space"
        : "Alt+Space";

function clampDragOffset(dx: number, dy: number, rect: DOMRect): { x: number; y: number } {
    if (typeof window === "undefined") return { x: dx, y: dy };
    const halfW = rect.width / 2;
    const isNarrow = window.innerWidth <= 560;
    const maxAbsX = Math.max(0, window.innerWidth / 2 - halfW - VIEWPORT_MARGIN);
    if (isNarrow) {
        const baseTop = 56;
        const maxUp = Math.max(0, baseTop - VIEWPORT_MARGIN);
        const maxDown = Math.max(0, window.innerHeight - baseTop - rect.height - VIEWPORT_MARGIN);
        return {
            x: Math.round(Math.max(-maxAbsX, Math.min(maxAbsX, dx))),
            y: Math.round(Math.max(-maxUp, Math.min(maxDown, dy))),
        };
    }
    const baseBottom = 76;
    const maxUp = Math.max(0, window.innerHeight - baseBottom - rect.height - VIEWPORT_MARGIN);
    const maxDown = Math.max(0, baseBottom - VIEWPORT_MARGIN);
    return {
        x: Math.round(Math.max(-maxAbsX, Math.min(maxAbsX, dx))),
        y: Math.round(Math.max(-maxUp, Math.min(maxDown, dy))),
    };
}

export function useCanvasAssistantVoiceDirector(source: VoiceBridgeSource): {
    composerButton: ReactNode;
    floatingCapsule: ReactNode;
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
    const [seenCount, setSeenCount] = useState(0);
    const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
    const [dragging, setDragging] = useState(false);

    const sessionRef = useRef<VoiceDirectorSession | null>(null);
    const startedAtRef = useRef<number | null>(null);
    const prevCanvasIdRef = useRef(source.canvasId);
    const pttHoldingRef = useRef(false);
    pttHoldingRef.current = pttHolding;
    const capsuleRef = useRef<HTMLDivElement | null>(null);
    const dragStateRef = useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        originX: number;
        originY: number;
        baseRect: DOMRect;
    } | null>(null);

    const entries = useCanvasVoiceLogStore((state) => selectCanvasVoiceLog(state, source.canvasId));
    const appendEntry = useCanvasVoiceLogStore((state) => state.appendEntry);
    const clearCanvasLog = useCanvasVoiceLogStore((state) => state.clearCanvasLog);

    const active = phase !== "idle" && phase !== "error";
    const hasUnread = !logOpen && entries.length > seenCount;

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
        if (logOpen) setSeenCount(entries.length);
    }, [entries.length, logOpen]);

    useEffect(() => {
        if (!active || !logOpen) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setLogOpen(false);
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [active, logOpen]);

    useEffect(() => {
        if (!active && !errorText) return;
        const onResize = () => {
            const el = capsuleRef.current;
            if (!el) return;
            const rect = el.getBoundingClientRect();
            setDragOffset((prev) => clampDragOffset(prev.x, prev.y, rect));
        };
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, [active, errorText]);

    useEffect(() => {
        if (!active) {
            startedAtRef.current = null;
            setElapsedMs(0);
            pttHoldingRef.current = false;
            setPttHolding(false);
            setLevel(0);
            return;
        }
        if (startedAtRef.current === null) startedAtRef.current = Date.now();
        const timer = setInterval(() => {
            if (startedAtRef.current !== null) setElapsedMs(Date.now() - startedAtRef.current);
        }, 1000);
        return () => clearInterval(timer);
    }, [active]);

    const stopSession = useCallback(() => {
        const s = sessionRef.current;
        sessionRef.current = null;
        s?.stop();
        setPhase("idle");
        setMuted(false);
        pttHoldingRef.current = false;
        setPttHolding(false);
        setLevel(0);
        setLogOpen(false);
        setDragOffset({ x: 0, y: 0 });
        setDragging(false);
        dragStateRef.current = null;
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
            setSeenCount(0);
            setDragOffset({ x: 0, y: 0 });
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
        setDragOffset({ x: 0, y: 0 });
        setSeenCount(entries.length);
        const targetCanvasId = source.canvasId;
        const session = new VoiceDirectorSession({
            initialInputMode: inputMode,
            onPhaseChange: (nextPhase) => {
                setPhase(nextPhase);
                if (nextPhase === "thinking" || nextPhase === "speaking" || nextPhase === "working") {
                    setErrorText("");
                }
            },
            onLevel: setLevel,
            onUsage: setUsage,
            onVisualSeen: setVisualLabel,
            onTranscript: (role, text) => {
                setErrorText("");
                setLastLine(text);
                appendEntry(targetCanvasId, { role, text });
            },
            onToolAction: (tag: VoiceActionTag, detail: string) => {
                appendEntry(targetCanvasId, { role: "system", text: detail, actionTag: tag });
            },
            onError: (msg) => {
                setErrorText(msg);
            },
            onClose: () => {
                if (sessionRef.current === session) {
                    sessionRef.current = null;
                    setPhase((prev) => (prev === "error" ? prev : "idle"));
                    setMuted(false);
                    pttHoldingRef.current = false;
                    setPttHolding(false);
                    setLevel(0);
                    setLogOpen(false);
                }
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
            if (sessionRef.current === session) {
                sessionRef.current = null;
            }
        });
    }, [appendEntry, entries.length, inputMode, source.canvasId, stopSession]);

    const switchInputMode = useCallback((mode: VoiceInputMode) => {
        setInputMode(mode);
        pttHoldingRef.current = false;
        setPttHolding(false);
        sessionRef.current?.setInputMode(mode);
    }, []);

    const toggleMute = useCallback(() => {
        setMuted((prev) => {
            const next = !prev;
            if (next) {
                pttHoldingRef.current = false;
                setPttHolding(false);
            }
            sessionRef.current?.setMuted(next);
            return next;
        });
    }, []);

    const handlePttDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
        event.stopPropagation();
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

    const handleCapsulePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest("button, a, input, textarea, select")) return;
        const el = capsuleRef.current;
        if (!el) return;
        dragStateRef.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            originX: dragOffset.x,
            originY: dragOffset.y,
            baseRect: el.getBoundingClientRect(),
        };
        el.setPointerCapture?.(event.pointerId);
        setDragging(true);
    }, [dragOffset.x, dragOffset.y]);

    const handleCapsulePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragStateRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        const next = clampDragOffset(
            drag.originX + (event.clientX - drag.startX),
            drag.originY + (event.clientY - drag.startY),
            drag.baseRect,
        );
        setDragOffset(next);
    }, []);

    const handleCapsulePointerEnd = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragStateRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        dragStateRef.current = null;
        setDragging(false);
    }, []);

    const dismissError = useCallback(() => {
        if (sessionRef.current) stopSession();
        setErrorText("");
        setPhase("idle");
        setDragOffset({ x: 0, y: 0 });
    }, [stopSession]);

    if (!allowed || !source.canvasId) {
        return { composerButton: null, floatingCapsule: null };
    }

    const composerButton = (
        <Tooltip title={active ? "结束实时语音导演" : "实时语音导演（内测）"} placement="top">
            <button
                type="button"
                data-testid="voice-director-trigger"
                className="canvas-assistant-voice-trigger"
                aria-label={active ? "结束语音导演" : "开启语音导演"}
                aria-pressed={active}
                data-active={active ? "true" : undefined}
                onClick={toggleSession}
            >
                <AudioLines size={16} aria-hidden="true" />
            </button>
        </Tooltip>
    );

    const showCapsule = active || Boolean(errorText);
    const pulsing = pttHolding || phase === "connecting" || phase === "thinking" || phase === "working";
    const statusHeadline = errorText
        ? errorText
        : pttHolding
            ? "正在听你说话…"
            : lastLine
                ? lastLine
                : inputMode === "ptt"
                    ? `${PTT_SHORTCUT_LABEL} 对话`
                    : PHASE_LABEL[phase];

    const orbBars = ORB_BAR_WEIGHTS.map((weight, idx) => {
        const heightPx = active && !muted
            ? Math.max(4, Math.min(16, Math.round(4 + level * weight * 12)))
            : 4;
        return (
            <span
                key={idx}
                className="voice-director-orb-bar"
                style={pulsing ? undefined : { height: `${heightPx}px` }}
            />
        );
    });

    const capsuleNode = showCapsule ? (
        <div className="app-user-overlays voice-director-capsule-layer" data-canvas-no-zoom>
            <div
                className="voice-director-capsule-anchor"
                style={{ transform: `translate(calc(-50% + ${dragOffset.x}px), ${dragOffset.y}px)` }}
            >
                {active && logOpen ? (
                    <div
                        className="voice-director-popover"
                        role="dialog"
                        aria-label="语音记录"
                    >
                        <div className="voice-director-popover-head">
                            <span>语音记录（{entries.length}）</span>
                            {entries.length > 0 ? (
                                <button
                                    type="button"
                                    className="voice-director-popover-clear"
                                    onClick={() => {
                                        clearCanvasLog(source.canvasId);
                                        setLastLine("");
                                    }}
                                >
                                    <Trash2 size={12} aria-hidden="true" />
                                    清空
                                </button>
                            ) : null}
                        </div>
                        <div className="voice-director-popover-list thin-scrollbar">
                            {entries.length === 0 ? (
                                <span className="voice-director-meta">开口说话后，字幕与画布动作会出现在这里。</span>
                            ) : (
                                entries.map((entry) => (
                                    <div key={entry.id} className="voice-director-popover-row">
                                        <span className="voice-director-popover-time">{formatClockTime(entry.timestamp)}</span>
                                        <span className="voice-director-popover-role">{ROLE_LABEL[entry.role]}</span>
                                        {entry.actionTag ? (
                                            <span className="voice-director-popover-tag">{entry.actionTag}</span>
                                        ) : null}
                                        <span className="voice-director-popover-text">{entry.text}</span>
                                        {source.onFillDraft ? (
                                            <Tooltip styles={CAPSULE_TOOLTIP_STYLES} title="追加到输入框，不会直接发送">
                                                <button
                                                    type="button"
                                                    className="voice-director-popover-fill"
                                                    aria-label="填入输入框"
                                                    onClick={() => source.onFillDraft?.(entry.text)}
                                                >
                                                    <PenLine size={11} aria-hidden="true" />
                                                    <span>填入</span>
                                                </button>
                                            </Tooltip>
                                        ) : null}
                                    </div>
                                ))
                            )}
                        </div>
                        {usage.turns > 0 ? (
                            <div className="voice-director-popover-foot">
                                内测用量：{usage.turns} 轮 · 输入 {usage.textInputTokens + usage.audioInputTokens + usage.videoInputTokens}（语音 {usage.audioInputTokens} / 画面 {usage.videoInputTokens}）· 输出 {usage.textOutputTokens + usage.audioOutputTokens} tokens
                            </div>
                        ) : null}
                    </div>
                ) : null}

                <div
                    ref={capsuleRef}
                    data-testid="voice-director-capsule"
                    data-state={errorText ? "error" : phase}
                    data-dragging={dragging ? "true" : undefined}
                    className="voice-director-capsule"
                    onPointerDown={handleCapsulePointerDown}
                    onPointerMove={handleCapsulePointerMove}
                    onPointerUp={handleCapsulePointerEnd}
                    onPointerCancel={handleCapsulePointerEnd}
                    onLostPointerCapture={handleCapsulePointerEnd}
                >
                    <span
                        className="voice-director-orb"
                        data-state={errorText ? "error" : phase}
                        data-pulse={active && !muted && pulsing ? "true" : undefined}
                        aria-hidden="true"
                    >
                        {orbBars}
                    </span>

                    <div className="voice-director-copy" role="status" aria-live="polite">
                        {active ? (
                            <button
                                type="button"
                                className="voice-director-caption voice-director-caption-btn"
                                title="点击展开语音记录"
                                onClick={() => setLogOpen((open) => !open)}
                            >
                                {statusHeadline}
                            </button>
                        ) : (
                            <span
                                className="voice-director-caption"
                                data-tone={errorText ? "error" : undefined}
                            >
                                {statusHeadline}
                            </span>
                        )}
                        {active ? (
                            <span className="voice-director-meta">{formatDurationClock(elapsedMs)}</span>
                        ) : null}
                        {active && visualLabel && !lastLine ? (
                            <span className="voice-director-seen" title={`已同步画面：${visualLabel}`}>
                                · {visualLabel}
                            </span>
                        ) : null}
                    </div>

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
                            className="voice-director-ptt-pill"
                        >
                            {pttHolding ? "松开发送" : "按住说话"}
                        </button>
                    ) : null}

                    {active ? (
                        <div className="voice-director-controls">
                            <Tooltip styles={CAPSULE_TOOLTIP_STYLES} title={muted ? "取消静音" : "静音"}>
                                <button
                                    type="button"
                                    className="voice-director-icon-btn"
                                    data-tone={muted ? "danger" : undefined}
                                    aria-label={muted ? "取消静音" : "静音"}
                                    aria-pressed={muted}
                                    onClick={toggleMute}
                                >
                                    {muted ? <MicOff size={14} aria-hidden="true" /> : <Mic size={14} aria-hidden="true" />}
                                </button>
                            </Tooltip>
                            <Tooltip styles={CAPSULE_TOOLTIP_STYLES} title={inputMode === "vad" ? `当前自由通话，点此切换按住说话（${PTT_SHORTCUT_LABEL}）` : "当前按住说话，点此切换自由通话"}>
                                <button
                                    type="button"
                                    className="voice-director-icon-btn"
                                    data-active={inputMode === "ptt" ? "true" : undefined}
                                    aria-label={inputMode === "vad" ? "切换到按住说话" : "切换到自由通话"}
                                    aria-pressed={inputMode === "ptt"}
                                    onClick={() => switchInputMode(inputMode === "vad" ? "ptt" : "vad")}
                                >
                                    <Hand size={14} aria-hidden="true" />
                                </button>
                            </Tooltip>
                            <Tooltip styles={CAPSULE_TOOLTIP_STYLES} title={logOpen ? "收起语音记录" : "语音记录"}>
                                <button
                                    type="button"
                                    className="voice-director-icon-btn"
                                    data-active={logOpen ? "true" : undefined}
                                    aria-label="语音记录"
                                    aria-expanded={logOpen}
                                    onClick={() => setLogOpen((open) => !open)}
                                >
                                    <MessageSquareText size={14} aria-hidden="true" />
                                    {hasUnread ? <span className="voice-director-unread-dot" aria-hidden="true" /> : null}
                                </button>
                            </Tooltip>
                            <Tooltip styles={CAPSULE_TOOLTIP_STYLES} title="挂断语音导演">
                                <button
                                    type="button"
                                    className="voice-director-hangup-btn"
                                    aria-label="挂断语音导演"
                                    onClick={stopSession}
                                >
                                    <PhoneOff size={14} aria-hidden="true" />
                                </button>
                            </Tooltip>
                        </div>
                    ) : (
                        <div className="voice-director-controls">
                            <button
                                type="button"
                                className="voice-director-retry-btn"
                                onClick={toggleSession}
                            >
                                重试
                            </button>
                            <button
                                type="button"
                                className="voice-director-icon-btn"
                                aria-label="关闭提示"
                                onClick={dismissError}
                            >
                                <X size={14} aria-hidden="true" />
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    ) : null;

    const floatingCapsule = capsuleNode && typeof document !== "undefined"
        ? createPortal(capsuleNode, document.body)
        : null;

    return { composerButton, floatingCapsule };
}
