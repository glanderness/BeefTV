import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Mic, MicOff, PhoneOff, Radio } from "lucide-react";

import { useI18n } from "@/i18n";
import { fetchRealtimeVoiceStatus } from "@/services/api/realtime-voice";
import { VoiceDirectorSession, type VoiceDirectorPhase } from "@/services/voice-director/session";
import { Tooltip } from "@/components/ui/base/tooltip";

const PHASE_LABEL_KEY: Record<VoiceDirectorPhase,
    "canvas.voice.idle" | "canvas.voice.connecting" | "canvas.voice.listening" | "canvas.voice.thinking" | "canvas.voice.speaking" | "canvas.voice.working" | "canvas.voice.error"
> = {
    idle: "canvas.voice.idle",
    connecting: "canvas.voice.connecting",
    listening: "canvas.voice.listening",
    thinking: "canvas.voice.thinking",
    speaking: "canvas.voice.speaking",
    working: "canvas.voice.working",
    error: "canvas.voice.error",
};

type Options = {
    canvasId: string;
    canvasTitle: string;
    nodeCount: number;
    readOnly?: boolean;
    assistantBusy: boolean;
    lastTurnId?: string;
    lastTurnCancelled?: boolean;
    lastTurnError?: string;
    hasPendingProposal?: boolean;
    lastAssistantSummary: string;
    onDispatch: (instruction: string) => void;
    onSteer: (instruction: string) => void;
    onCancelTask: () => void;
};

export function useCanvasAssistantVoiceDirector(options: Options): {
    headerButton: ReactNode;
    statusStrip: ReactNode;
} {
    const { t, l } = useI18n();
    const [allowed, setAllowed] = useState(false);
    const [phase, setPhase] = useState<VoiceDirectorPhase>("idle");
    const [muted, setMuted] = useState(false);
    const [lastLine, setLastLine] = useState("");
    const [errorText, setErrorText] = useState("");
    const sessionRef = useRef<VoiceDirectorSession | null>(null);
    const optsRef = useRef(options);
    optsRef.current = options;
    const prevBusyRef = useRef(options.assistantBusy);
    const announcedTurnIdRef = useRef<string | null>(null);
    const prevCanvasIdRef = useRef(options.canvasId);

    useEffect(() => {
        if (!options.canvasId) return;
        const controller = new AbortController();
        fetchRealtimeVoiceStatus(controller.signal)
            .then((st) => setAllowed(Boolean(st?.enabled && st?.allowed)))
            .catch(() => setAllowed(false));
        return () => controller.abort();
    }, [options.canvasId]);

    const clearSession = useCallback(() => {
        sessionRef.current = null;
        setMuted(false);
    }, []);

    const stopSession = useCallback(() => {
        const s = sessionRef.current;
        sessionRef.current = null;
        s?.stop();
        setPhase("idle");
        setMuted(false);
    }, []);

    useEffect(() => {
        if (prevCanvasIdRef.current !== options.canvasId) {
            prevCanvasIdRef.current = options.canvasId;
            if (sessionRef.current) stopSession();
        }
    }, [options.canvasId, stopSession]);

    useEffect(() => () => {
        sessionRef.current?.stop();
        sessionRef.current = null;
    }, []);

    useEffect(() => {
        if (prevBusyRef.current && !options.assistantBusy && sessionRef.current) {
            const turnId = options.lastTurnId || null;
            if (turnId && announcedTurnIdRef.current === turnId) {
                prevBusyRef.current = options.assistantBusy;
                return;
            }
            if (turnId) announcedTurnIdRef.current = turnId;
            let summary = "";
            if (options.hasPendingProposal) {
                summary = l(
                    "已在画布上弹出确认卡，请提醒用户在画布点确认后再开跑。",
                    "A confirmation card appeared on the canvas — remind the user to approve it before running.",
                );
            } else if (options.lastTurnCancelled) {
                summary = l("刚才的任务已停止。", "The previous task was stopped.");
            } else if (options.lastTurnError) {
                summary = l(
                    `后台助手执行出错：${options.lastTurnError.slice(0, 120)}`,
                    `Agent encountered an error: ${options.lastTurnError.slice(0, 120)}`,
                );
            } else if (options.lastAssistantSummary.trim()) {
                summary = options.lastAssistantSummary.trim().slice(0, 240);
            }
            if (summary) sessionRef.current.injectProgress(summary);
        }
        prevBusyRef.current = options.assistantBusy;
    }, [
        l,
        options.assistantBusy,
        options.hasPendingProposal,
        options.lastAssistantSummary,
        options.lastTurnCancelled,
        options.lastTurnError,
        options.lastTurnId,
    ]);

    const toggleSession = useCallback(() => {
        if (sessionRef.current) {
            stopSession();
            return;
        }
        setErrorText("");
        setLastLine("");
        const session = new VoiceDirectorSession({
            onPhaseChange: setPhase,
            onTranscript: (role, text) => setLastLine(`${role === "user" ? l("你", "You") : l("导演", "Director")}: ${text}`),
            onError: (msg) => setErrorText(msg),
            onClose: () => {
                if (sessionRef.current === session) clearSession();
            },
            onDispatch: async (instruction) => {
                if (!instruction) return { accepted: false, summary: l("指令为空", "Empty instruction") };
                if (optsRef.current.readOnly) return { accepted: false, summary: l("当前是只读模式，不能执行修改操作", "Read-only mode; edits are disabled") };
                optsRef.current.onDispatch(instruction);
                return { accepted: true, summary: l("已派给内置助手", "Dispatched to Creative Agent") };
            },
            onSteer: async (instruction) => {
                if (!instruction) return { accepted: false, summary: l("补充内容为空", "Empty follow-up") };
                if (optsRef.current.readOnly) return { accepted: false, summary: l("当前是只读模式", "Read-only mode") };
                if (!optsRef.current.assistantBusy) {
                    optsRef.current.onDispatch(instruction);
                    return { accepted: true, summary: l("助手空闲，已作为新任务派发", "Agent was idle; started as a new task") };
                }
                optsRef.current.onSteer(instruction);
                return { accepted: true, summary: l("已插话传达给助手", "Sent steer update to agent") };
            },
            onCancelTask: async () => {
                optsRef.current.onCancelTask();
                return { cancelled: true };
            },
            onGetCanvasBrief: () => ({
                canvasId: optsRef.current.canvasId,
                title: optsRef.current.canvasTitle,
                nodeCount: optsRef.current.nodeCount,
                summary: l(
                    `当前画布「${optsRef.current.canvasTitle}」共 ${optsRef.current.nodeCount} 个节点，助手${optsRef.current.assistantBusy ? "正在执行" : "空闲"}。`,
                    `Canvas "${optsRef.current.canvasTitle}" has ${optsRef.current.nodeCount} nodes; agent is ${optsRef.current.assistantBusy ? "running" : "idle"}.`,
                ),
            }),
        });
        sessionRef.current = session;
        void session.start().catch(() => {
            if (sessionRef.current === session) clearSession();
        });
    }, [clearSession, l, stopSession]);

    const toggleMute = useCallback(() => {
        setMuted((prev) => {
            const next = !prev;
            sessionRef.current?.setMuted(next);
            return next;
        });
    }, []);

    if (!allowed || !options.canvasId) {
        return { headerButton: null, statusStrip: null };
    }

    const active = phase !== "idle" && phase !== "error";
    const phaseLabel = t(PHASE_LABEL_KEY[phase]);

    const headerButton = (
        <Tooltip title={active ? t("canvas.voice.clickHangup", { phase: phaseLabel }) : t("canvas.voice.betaTip")}>
            <button
                type="button"
                className="canvas-assistant-icon-btn"
                aria-label={active ? t("canvas.voice.stopAria") : t("canvas.voice.startAria")}
                aria-pressed={active}
                data-active={active ? "true" : undefined}
                onClick={toggleSession}
            >
                {active ? <Radio size={15} aria-hidden="true" /> : <Mic size={15} aria-hidden="true" />}
            </button>
        </Tooltip>
    );

    const statusStrip = active || errorText ? (
        <div className="flex items-start gap-2 border-b border-[var(--border)] bg-[var(--muted)]/50 px-3 py-1.5 text-xs">
            <div className="min-w-0 flex-1 flex items-start gap-2" role="status" aria-live="polite">
                <span className="shrink-0 font-medium text-[var(--foreground)]">{phaseLabel}</span>
                <span className={errorText ? "min-w-0 flex-1 break-words text-[var(--destructive)]" : "min-w-0 flex-1 truncate text-[var(--muted-foreground)]"}>
                    {errorText || lastLine || t("canvas.voice.hint")}
                </span>
            </div>
            {active ? (
                <div className="flex shrink-0 items-center gap-1">
                    <button
                        type="button"
                        className="rounded p-1 hover:bg-[var(--muted)]"
                        aria-label={muted ? t("canvas.voice.unmuteAria") : t("canvas.voice.muteAria")}
                        onClick={toggleMute}
                    >
                        {muted ? <MicOff size={13} aria-hidden="true" /> : <Mic size={13} aria-hidden="true" />}
                    </button>
                    <button
                        type="button"
                        className="rounded p-1 hover:bg-[var(--muted)]"
                        aria-label={t("canvas.voice.hangupAria")}
                        onClick={stopSession}
                    >
                        <PhoneOff size={13} aria-hidden="true" />
                    </button>
                </div>
            ) : null}
        </div>
    ) : null;

    return { headerButton, statusStrip };
}
