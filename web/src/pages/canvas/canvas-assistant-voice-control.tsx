import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Mic, MicOff, PhoneOff, Radio } from "lucide-react";

import { fetchRealtimeVoiceStatus } from "@/services/api/realtime-voice";
import { VoiceDirectorSession, type VoiceDirectorPhase } from "@/services/voice-director/session";
import { Tooltip } from "@/components/ui/base/tooltip";

const PHASE_LABEL: Record<VoiceDirectorPhase, string> = {
    idle: "语音导演",
    connecting: "连接中…",
    listening: "聆听中",
    thinking: "思考中…",
    speaking: "播报中",
    working: "助手执行中",
    error: "连接异常",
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
                summary = "已在画布上弹出确认卡，请提醒用户在画布点确认后再开跑。";
            } else if (options.lastTurnCancelled) {
                summary = "刚才的任务已停止。";
            } else if (options.lastTurnError) {
                summary = `后台助手执行出错：${options.lastTurnError.slice(0, 120)}`;
            } else if (options.lastAssistantSummary.trim()) {
                summary = options.lastAssistantSummary.trim().slice(0, 240);
            }
            if (summary) sessionRef.current.injectProgress(summary);
        }
        prevBusyRef.current = options.assistantBusy;
    }, [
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
            onTranscript: (role, text) => setLastLine(`${role === "user" ? "你" : "导演"}：${text}`),
            onError: (msg) => setErrorText(msg),
            onClose: () => {
                if (sessionRef.current === session) clearSession();
            },
            onDispatch: async (instruction) => {
                if (!instruction) return { accepted: false, summary: "指令为空" };
                if (optsRef.current.readOnly) return { accepted: false, summary: "当前是只读模式，不能执行修改操作" };
                optsRef.current.onDispatch(instruction);
                return { accepted: true, summary: "已派给内置助手" };
            },
            onSteer: async (instruction) => {
                if (!instruction) return { accepted: false, summary: "补充内容为空" };
                if (optsRef.current.readOnly) return { accepted: false, summary: "当前是只读模式" };
                if (!optsRef.current.assistantBusy) {
                    optsRef.current.onDispatch(instruction);
                    return { accepted: true, summary: "助手空闲，已作为新任务派发" };
                }
                optsRef.current.onSteer(instruction);
                return { accepted: true, summary: "已插话传达给助手" };
            },
            onCancelTask: async () => {
                optsRef.current.onCancelTask();
                return { cancelled: true };
            },
            onGetCanvasBrief: () => ({
                canvasId: optsRef.current.canvasId,
                title: optsRef.current.canvasTitle,
                nodeCount: optsRef.current.nodeCount,
                summary: `当前画布「${optsRef.current.canvasTitle}」共 ${optsRef.current.nodeCount} 个节点，助手${optsRef.current.assistantBusy ? "正在执行" : "空闲"}。`,
            }),
        });
        sessionRef.current = session;
        void session.start().catch(() => {
            if (sessionRef.current === session) clearSession();
        });
    }, [clearSession, stopSession]);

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

    const statusStrip = active || errorText ? (
        <div className="flex items-start gap-2 border-b border-[var(--border)] bg-[var(--muted)]/50 px-3 py-1.5 text-xs">
            <div className="min-w-0 flex-1 flex items-start gap-2" role="status" aria-live="polite">
                <span className="shrink-0 font-medium text-[var(--foreground)]">{PHASE_LABEL[phase]}</span>
                <span className={errorText ? "min-w-0 flex-1 break-words text-[var(--destructive)]" : "min-w-0 flex-1 truncate text-[var(--muted-foreground)]"}>
                    {errorText || lastLine || "说话即可派活给内置助手，可随时插话"}
                </span>
            </div>
            {active ? (
                <div className="flex shrink-0 items-center gap-1">
                    <button
                        type="button"
                        className="rounded p-1 hover:bg-[var(--muted)]"
                        aria-label={muted ? "取消静音" : "静音"}
                        onClick={toggleMute}
                    >
                        {muted ? <MicOff size={13} aria-hidden="true" /> : <Mic size={13} aria-hidden="true" />}
                    </button>
                    <button
                        type="button"
                        className="rounded p-1 hover:bg-[var(--muted)]"
                        aria-label="挂断语音导演"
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
