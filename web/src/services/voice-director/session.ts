import { createRealtimeVoiceToken, type RealtimeVoiceToken } from "@/services/api/realtime-voice";
import {
    OUTPUT_SAMPLE_RATE,
    VoiceAudioCapturer,
    base64ToFloat32Pcm,
    createSilencePcm16Base64,
    downsampleToPcm16,
    pcm16ToBase64,
} from "./audio-capture";
import { accumulateVoiceUsage, emptyVoiceUsage, type VoiceUsageSummary } from "./usage";
import type { VoiceCanvasBrief, VoicePlaybackBrief, VoiceVisualSnapshot } from "./visual-context";

export { base64ToFloat32Pcm, createSilencePcm16Base64, downsampleToPcm16, pcm16ToBase64 };
export type { VoiceCanvasBrief, VoicePlaybackBrief, VoiceUsageSummary, VoiceVisualSnapshot };

export type VoiceDirectorPhase =
    | "idle"
    | "connecting"
    | "listening"
    | "thinking"
    | "speaking"
    | "working"
    | "error";

export type VoiceInputMode = "vad" | "ptt";

export type VoiceActionTag = "已派活" | "已插话" | "已聚焦" | "审片帧" | "已停止";

export type VoiceDirectorCallbacks = {
    onPhaseChange: (phase: VoiceDirectorPhase) => void;
    onTranscript?: (role: "user" | "assistant", text: string) => void;
    onError?: (message: string) => void;
    onClose?: () => void;
    onLevel?: (level: number) => void;
    onUsage?: (usage: VoiceUsageSummary) => void;
    onVisualSeen?: (label: string) => void;
    onToolAction?: (tag: VoiceActionTag, detail: string) => void;
    onDispatch: (instruction: string, targetNodeIds?: string[]) => Promise<{ accepted: boolean; summary?: string }>;
    onSteer: (instruction: string) => Promise<{ accepted: boolean; summary?: string }>;
    onCancelTask: () => Promise<{ cancelled: boolean; summary?: string }>;
    onFocusNodes: (nodeIds: string[]) => { focused: boolean; count: number; summary: string };
    onCaptureReviewPoint: (pause: boolean) => Promise<{
        ok: boolean;
        summary: string;
        playback?: VoicePlaybackBrief;
        visual?: VoiceVisualSnapshot | null;
    }>;
    onRequestVisualSnapshot?: () => Promise<VoiceVisualSnapshot | null>;
    onGetCanvasBrief: () => VoiceCanvasBrief;
    initialInputMode?: VoiceInputMode;
    /** Optional overrides for isolated unit tests. */
    tokenProvider?: (signal?: AbortSignal) => Promise<RealtimeVoiceToken>;
    webSocketFactory?: (url: string) => WebSocket;
};

const MAX_SESSION_MS = 30 * 60_000;
const SILENCE_TIMEOUT_MS = 3 * 60_000;
const PTT_MIN_HOLD_MS = 150;

const VOICE_DIRECTOR_TOOLS = [
    {
        type: "function",
        name: "dispatch_to_agent",
        description: "把画布创建、修改、分镜、生图、生视频、审片任务异步派给 BeefTV 后台内置助手。若用户明确提到某些节点，填入 target_node_ids。收到 accepted=true 后马上简短应一声；accepted=false 时如实说明原因。",
        parameters: {
            type: "object",
            properties: {
                instruction: { type: "string", description: "要派给后台助手的完整中文指令" },
                target_node_ids: {
                    type: "array",
                    items: { type: "string" },
                    description: "可选，目标节点 ID 列表",
                },
            },
            required: ["instruction"],
        },
    },
    {
        type: "function",
        name: "steer_agent",
        description: "当后台助手正在执行时，把用户的补充要求或纠偏立刻插话传给它。",
        parameters: {
            type: "object",
            properties: { instruction: { type: "string", description: "补充要求或修正指令" } },
            required: ["instruction"],
        },
    },
    {
        type: "function",
        name: "get_canvas_brief",
        description: "读取当前画布摘要（选中节点及提示词片段、节点目录、当前播放状态与待确认摘要），并同步最新选中节点画面。",
        parameters: { type: "object", properties: {} },
    },
    {
        type: "function",
        name: "focus_canvas_node",
        description: "把画布平滑居中并高亮指定节点（可传节点 ID 或标题）。用户或你提到某个具体镜头/节点时顺手调用。",
        parameters: {
            type: "object",
            properties: {
                node_ids: {
                    type: "array",
                    items: { type: "string" },
                    description: "要聚焦高亮的节点 ID 或标题列表",
                },
            },
            required: ["node_ids"],
        },
    },
    {
        type: "function",
        name: "capture_review_point",
        description: "当用户审片说「停在这 / 刚才那段 / 这个画面穿帮」时调用。默认自动暂停播放器、抓取当前画面帧并读取精确时间码、所属镜头节点与字幕。",
        parameters: {
            type: "object",
            properties: {
                pause: { type: "boolean", description: "是否暂停播放，默认 true" },
            },
        },
    },
    {
        type: "function",
        name: "cancel_current_task",
        description: "用户要求停止或取消当前后台任务时调用。",
        parameters: { type: "object", properties: {} },
    },
] as const;

const SYSTEM_INSTRUCTIONS = [
    "你是 BeefTV 执行副导演，坐在用户旁边一起看画布和监视器。说话简短自然、口语化，每句尽量不超过 20 字。",
    "绝不要把长脚本、完整提示词或参数清单念出来；细节已经落在右侧对话和画布里，你只说结论、风险和要用户拍板的事。",
    "用户说「这个 / 这一镜 / 这里」时，先调用 get_canvas_brief 看选中节点和画布目录，不要反问用户节点编号。画面内容以实际看到的图像为准，不要仅凭节点标题猜测。",
    "用户审片说「停 / 就改这 / 刚才转身穿帮」时，先调用 capture_review_point 抓帧定位时间码和对应镜头节点，再点评或派活。",
    "提到具体镜头或节点时，顺手调用 focus_canvas_node 把画布聚焦到它。",
    "所有画布创建、修改、生图、生视频、审片重跑任务一律调用 dispatch_to_agent 异步派给后台助手，收到 accepted=true 立刻简短应一声（如「好，正在改第 3 镜」）；accepted=false 时如实转述原因。",
    "后台正在执行且用户插话补充时，调用 steer_agent。",
    "收到 [后台确认卡] 时，用一句大白话念出「待确认/准备执行」的操作类型、数量和预估金额（涉及费用时提醒尚未扣费），请用户在画布点确认后再开跑，绝不能说「已生成」或假装已经执行。",
    "收到 [后台助手进度] 时，用一句话简短播报关键进展。",
].join("");

function turnDetectionConfig(mode: VoiceInputMode) {
    return mode === "vad"
        ? { type: "server_vad", threshold: 0.55, silence_duration_ms: 850 }
        : null;
}

export function isValidRealtimeWsUrl(raw: string): boolean {
    try {
        const parsed = new URL(raw);
        if (parsed.protocol === "wss:") return true;
        if (parsed.protocol === "ws:") {
            const host = parsed.hostname.toLowerCase();
            return host === "localhost" || host === "127.0.0.1" || host === "::1";
        }
        return false;
    } catch {
        return false;
    }
}

type PruneEntry = { previousItemId: string | null; transcript: string };

export class VoiceDirectorSession {
    private ws: WebSocket | null = null;
    private stream: MediaStream | null = null;
    private inputCtx: AudioContext | null = null;
    private outputCtx: AudioContext | null = null;
    private capturer = new VoiceAudioCapturer();
    private activeSources = new Set<AudioBufferSourceNode>();
    private nextPlayTime = 0;
    private muted = false;
    private inputMode: VoiceInputMode;
    private pttPressed = false;
    private pttStartedAt = 0;
    private pttAudioSent = false;
    private hasAppendedAudio = false;
    private lastVisualFingerprint = "";
    private pendingVisualSnapshot: VoiceVisualSnapshot | null = null;
    private usage: VoiceUsageSummary = emptyVoiceUsage();
    private closed = false;
    private starting = false;
    private sessionReady = false;
    private audioStarted = false;
    private seq = 0;
    private phase: VoiceDirectorPhase = "idle";
    private lastActivityAt = Date.now();
    private sessionTimer: ReturnType<typeof setTimeout> | null = null;
    private silenceTimer: ReturnType<typeof setInterval> | null = null;
    private tokenAbort: AbortController | null = null;
    private inFlightToolCalls = 0;
    private toolOutputsReady = 0;
    private pendingProgress: string[] = [];
    private userSpeaking = false;
    private responseActive = false;
    private activeResponseId: string | null = null;
    private cancelledResponseIds = new Set<string>();
    private pendingSessionUpdateEventId: string | null = null;

    // Phase 0 verified audio-to-text pruning state
    private createdItemIds: string[] = [];
    private replacedIdMap = new Map<string, string>();
    private pendingAudioPrune = new Map<string, PruneEntry>();
    private activeDeletes = new Map<string, { entry: PruneEntry; eventId: string }>();
    private awaitingReplacementFor: string | null = null;
    private lastCommittedUserItemId: string | null = null;

    constructor(private readonly callbacks: VoiceDirectorCallbacks) {
        this.inputMode = callbacks.initialInputMode ?? "vad";
    }

    private setPhase(next: VoiceDirectorPhase) {
        if (this.phase === next) return;
        this.phase = next;
        this.callbacks.onPhaseChange(next);
    }

    private touch() {
        this.lastActivityAt = Date.now();
    }

    private send(event: Record<string, unknown>): string | null {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return null;
        const eventId = `vd_${++this.seq}`;
        this.ws.send(JSON.stringify({ event_id: eventId, ...event }));
        return eventId;
    }

    private cancelActiveResponse() {
        this.stopPlayback();
        if (this.activeResponseId) {
            this.cancelledResponseIds.add(this.activeResponseId);
            if (this.cancelledResponseIds.size > 50) {
                const oldest = this.cancelledResponseIds.values().next().value;
                if (oldest) this.cancelledResponseIds.delete(oldest);
            }
        }
        if (this.responseActive) {
            this.send({ type: "response.cancel" });
            this.responseActive = false;
        }
    }

    private resolvePreviousItemId(rawPrev: string | null, selfId: string): string | null {
        let cur = rawPrev;
        const seen = new Set<string>();
        while (cur && cur !== selfId && !seen.has(cur)) {
            seen.add(cur);
            const mapped = this.replacedIdMap.get(cur);
            if (!mapped) return cur;
            cur = mapped;
        }
        return null;
    }

    private failAndStop(message: string) {
        this.callbacks.onError?.(message);
        this.stop("error");
    }

    async start(): Promise<void> {
        if (this.ws || this.starting) return;
        this.starting = true;
        this.closed = false;
        this.sessionReady = false;
        this.audioStarted = false;
        this.hasAppendedAudio = false;
        this.lastVisualFingerprint = "";
        this.pendingVisualSnapshot = null;
        this.usage = emptyVoiceUsage();
        this.callbacks.onUsage?.(this.usage);
        this.setPhase("connecting");

        try {
            if (typeof AudioContext !== "undefined") {
                this.inputCtx = new AudioContext();
                this.outputCtx = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE });
                if (this.inputCtx.state === "suspended") void this.inputCtx.resume().catch(() => {});
                if (this.outputCtx.state === "suspended") void this.outputCtx.resume().catch(() => {});
            }
        } catch {
            // Retry inside startAudioPipeline if browser restricts creation here.
        }

        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                    channelCount: 1,
                },
            });
            if (this.closed) {
                stream.getTracks().forEach((track) => track.stop());
                return;
            }
            this.stream = stream;
        } catch {
            this.failAndStop("无法访问麦克风，请点地址栏图标允许麦克风，或到系统设置 → 隐私与安全性 → 麦克风开启权限");
            throw new Error("无法访问麦克风，请点地址栏图标允许麦克风，或到系统设置 → 隐私与安全性 → 麦克风开启权限");
        }

        if (this.closed) return;

        let tokenData: RealtimeVoiceToken;
        this.tokenAbort = new AbortController();
        const fetchToken = this.callbacks.tokenProvider ?? createRealtimeVoiceToken;
        try {
            tokenData = await fetchToken(this.tokenAbort.signal);
        } catch (err) {
            if (this.closed) return;
            const msg = err instanceof Error ? err.message : "获取语音会话凭证失败";
            this.failAndStop(msg);
            throw err;
        } finally {
            this.tokenAbort = null;
        }

        if (this.closed) return;

        if (!isValidRealtimeWsUrl(tokenData.ws_url)) {
            this.failAndStop("实时语音服务地址无效");
            throw new Error("实时语音服务地址无效");
        }
        if (tokenData.expires_at && tokenData.expires_at * 1000 <= Date.now() + 5_000) {
            this.failAndStop("语音会话凭证已过期，请重试");
            throw new Error("语音会话凭证已过期，请重试");
        }

        const sep = tokenData.ws_url.includes("?") ? "&" : "?";
        const url = `${tokenData.ws_url}${sep}api_key=${encodeURIComponent(tokenData.token)}`;
        let ws: WebSocket;
        try {
            ws = this.callbacks.webSocketFactory ? this.callbacks.webSocketFactory(url) : new WebSocket(url);
        } catch {
            this.failAndStop("无法建立实时语音连接");
            throw new Error("无法建立实时语音连接");
        }
        this.ws = ws;
        this.starting = false;

        ws.addEventListener("open", () => {
            if (this.closed) {
                try { ws.close(1000, "aborted_during_open"); } catch { /* ignore */ }
                return;
            }
            this.touch();
            this.setupTimers();
        });

        ws.addEventListener("message", (event) => {
            if (this.closed) return;
            try {
                const ev = JSON.parse(String(event.data)) as Record<string, any>;
                this.handleServerEvent(ev);
            } catch {
                // Ignore malformed frame
            }
        });

        ws.addEventListener("error", () => {
            if (this.closed) return;
            this.failAndStop("实时语音连接异常");
        });

        ws.addEventListener("close", () => {
            if (!this.closed) {
                this.stop("idle");
            }
        });
    }

    setMuted(muted: boolean) {
        this.muted = muted;
        if (muted && this.pttPressed) {
            this.endPushToTalk();
        }
    }

    setInputMode(mode: VoiceInputMode) {
        if (this.inputMode === mode) return;
        this.inputMode = mode;
        this.pttPressed = false;
        this.pttAudioSent = false;
        if (mode === "ptt") {
            this.pendingVisualSnapshot = null;
        }
        if (!this.closed && this.sessionReady && this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.send({
                type: "session.update",
                session: { turn_detection: turnDetectionConfig(mode) },
            });
            if (mode === "ptt") {
                this.send({ type: "input_audio_buffer.clear" });
            }
            this.touch();
        }
    }

    beginPushToTalk(): boolean {
        if (this.closed || !this.sessionReady || this.inputMode !== "ptt" || this.muted || this.pttPressed) return false;
        if (this.inputCtx?.state === "suspended") void this.inputCtx.resume().catch(() => {});
        if (this.outputCtx?.state === "suspended") void this.outputCtx.resume().catch(() => {});
        this.cancelActiveResponse();
        this.pttPressed = true;
        this.pttStartedAt = Date.now();
        this.pttAudioSent = false;
        this.userSpeaking = true;
        this.touch();
        this.setPhase("listening");
        if (this.callbacks.onRequestVisualSnapshot) {
            void this.callbacks.onRequestVisualSnapshot().then((snapshot) => {
                if (snapshot && this.pttPressed && !this.closed) this.sendVisualSnapshot(snapshot);
            }).catch(() => {});
        }
        return true;
    }

    endPushToTalk() {
        if (!this.pttPressed) return;
        const heldMs = Date.now() - this.pttStartedAt;
        const sentAudio = this.pttAudioSent;
        this.pttPressed = false;
        this.pttAudioSent = false;
        this.userSpeaking = false;
        if (this.closed || !this.sessionReady || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        if (heldMs >= PTT_MIN_HOLD_MS && sentAudio) {
            this.touch();
            this.send({ type: "input_audio_buffer.commit" });
            this.triggerResponseCreate();
            this.setPhase("thinking");
        } else {
            this.send({ type: "input_audio_buffer.clear" });
            this.setPhase("listening");
        }
    }

    sendVisualSnapshot(snapshot: VoiceVisualSnapshot, force = false): boolean {
        if (this.closed || !this.sessionReady || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
        if (!snapshot.base64Jpeg) return false;
        if (!force && snapshot.fingerprint && snapshot.fingerprint === this.lastVisualFingerprint) return false;

        // Live-verified on qwen3.8-omni-flash-realtime: in server_vad mode, images appended
        // while silent before speech_started are dropped (video_tokens=0). Queue them and flush
        // right after speech_started (or immediately in PTT / active speech).
        if (this.inputMode === "vad" && !this.userSpeaking) {
            this.pendingVisualSnapshot = snapshot;
            return true;
        }

        return this.flushVisualSnapshotNow(snapshot, force);
    }

    private flushVisualSnapshotNow(snapshot: VoiceVisualSnapshot, force = false): boolean {
        if (this.closed || !this.sessionReady || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
        if (!snapshot.base64Jpeg) return false;
        if (!force && snapshot.fingerprint && snapshot.fingerprint === this.lastVisualFingerprint) return false;

        // Bailian requires at least one input_audio_buffer.append before input_image_buffer.append.
        if (!this.hasAppendedAudio) {
            this.send({ type: "input_audio_buffer.append", audio: createSilencePcm16Base64(100) });
            this.hasAppendedAudio = true;
        }
        this.send({ type: "input_image_buffer.append", image: snapshot.base64Jpeg });
        this.lastVisualFingerprint = snapshot.fingerprint;
        this.pendingVisualSnapshot = null;
        if (snapshot.contextNote?.trim()) {
            this.send({
                type: "conversation.item.create",
                item: {
                    type: "message",
                    role: "user",
                    content: [{ type: "input_text", text: `[画布视图] ${snapshot.contextNote.trim()}` }],
                },
            });
        }
        this.callbacks.onVisualSeen?.(snapshot.label);
        return true;
    }

    injectProgress(summary: string, tag: "后台助手进度" | "后台确认卡" = "后台助手进度") {
        const clean = summary.trim();
        if (!clean || this.closed || !this.sessionReady || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        this.pendingProgress.push(`[${tag}] ${clean}`);
        this.flushProgressIfIdle();
    }

    private triggerResponseCreate() {
        this.responseActive = true;
        this.send({ type: "response.create" });
    }

    private maybeContinueAfterTools() {
        if (!this.responseActive && this.inFlightToolCalls === 0 && this.toolOutputsReady > 0) {
            this.toolOutputsReady = 0;
            this.triggerResponseCreate();
            return true;
        }
        return false;
    }

    private flushProgressIfIdle() {
        if (!this.sessionReady || this.userSpeaking || this.responseActive || this.inFlightToolCalls > 0 || this.toolOutputsReady > 0) return;
        const next = this.pendingProgress.shift();
        if (!next) return;
        this.touch();
        this.send({
            type: "conversation.item.create",
            item: {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text: next }],
            },
        });
        this.triggerResponseCreate();
    }

    private setupTimers() {
        this.sessionTimer = setTimeout(() => {
            this.failAndStop("单次语音导演已满 30 分钟，已自动结束以控制费用");
        }, MAX_SESSION_MS);
        this.silenceTimer = setInterval(() => {
            if (Date.now() - this.lastActivityAt > SILENCE_TIMEOUT_MS) {
                this.failAndStop("长时间未检测到语音，已自动断开");
            }
        }, 15_000);
    }

    private startAudioPipeline() {
        if (!this.stream || this.audioStarted || this.closed) return;
        this.audioStarted = true;
        if (!this.inputCtx && typeof AudioContext !== "undefined") this.inputCtx = new AudioContext();
        if (!this.outputCtx && typeof AudioContext !== "undefined") this.outputCtx = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE });
        if (this.inputCtx?.state === "suspended") void this.inputCtx.resume().catch(() => {});
        if (this.outputCtx?.state === "suspended") void this.outputCtx.resume().catch(() => {});
        this.nextPlayTime = 0;
        if (!this.inputCtx) return;

        void this.capturer.start(this.stream, this.inputCtx, {
            onLevel: (level) => {
                if (this.closed) return;
                const effective = this.muted || (this.inputMode === "ptt" && !this.pttPressed) ? 0 : level;
                this.callbacks.onLevel?.(effective);
            },
            onPcm16Base64: (audio) => {
                if (this.closed || !this.sessionReady || this.muted || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
                if (this.inputMode === "ptt" && !this.pttPressed) return;
                this.hasAppendedAudio = true;
                if (this.inputMode === "ptt") this.pttAudioSent = true;
                this.send({ type: "input_audio_buffer.append", audio });
            },
        }).catch((err) => {
            if (!this.closed) {
                this.failAndStop(err instanceof Error ? err.message : "麦克风采集初始化失败");
            }
        });
    }

    private stopPlayback() {
        for (const src of this.activeSources) {
            try { src.stop(); } catch { /* already stopped */ }
        }
        this.activeSources.clear();
        this.nextPlayTime = 0;
    }

    private playDelta(b64: string) {
        if (!this.outputCtx || this.closed) return;
        if (this.outputCtx.state === "suspended") {
            void this.outputCtx.resume().catch(() => {});
        }
        const samples = base64ToFloat32Pcm(b64);
        if (samples.length === 0) return;
        const buf = this.outputCtx.createBuffer(1, samples.length, OUTPUT_SAMPLE_RATE);
        buf.copyToChannel(samples, 0);
        const src = this.outputCtx.createBufferSource();
        src.buffer = buf;
        src.connect(this.outputCtx.destination);
        const now = this.outputCtx.currentTime;
        const startAt = Math.max(now, this.nextPlayTime);
        src.start(startAt);
        this.nextPlayTime = startAt + buf.duration;
        this.activeSources.add(src);
        src.onended = () => {
            this.activeSources.delete(src);
            if (this.activeSources.size === 0 && !this.responseActive && !this.closed) {
                this.setPhase("listening");
            }
        };
    }

    private isCancelledResponse(ev: Record<string, any>): boolean {
        const rid = typeof ev.response_id === "string" ? ev.response_id : "";
        return Boolean(rid && this.cancelledResponseIds.has(rid));
    }

    private handleServerEvent(ev: Record<string, any>) {
        switch (ev.type) {
            case "session.created":
                this.pendingSessionUpdateEventId = this.send({
                    type: "session.update",
                    session: {
                        output_modalities: ["text", "audio"],
                        voice: "Tina",
                        instructions: SYSTEM_INSTRUCTIONS,
                        turn_detection: turnDetectionConfig(this.inputMode),
                        input_audio_format: "pcm16",
                        output_audio_format: "pcm24",
                        tools: VOICE_DIRECTOR_TOOLS,
                    },
                });
                break;

            case "session.updated": {
                const firstReady = !this.sessionReady;
                this.pendingSessionUpdateEventId = null;
                this.sessionReady = true;
                if (firstReady) {
                    this.startAudioPipeline();
                    this.setPhase("listening");
                    if (this.callbacks.onRequestVisualSnapshot) {
                        void this.callbacks.onRequestVisualSnapshot().then((snapshot) => {
                            if (snapshot) this.sendVisualSnapshot(snapshot);
                        }).catch(() => {});
                    }
                }
                break;
            }

            case "input_audio_buffer.speech_started":
                this.touch();
                this.userSpeaking = true;
                this.cancelActiveResponse();
                if (this.pendingVisualSnapshot) {
                    const queued = this.pendingVisualSnapshot;
                    this.flushVisualSnapshotNow(queued, true);
                } else if (this.callbacks.onRequestVisualSnapshot) {
                    void this.callbacks.onRequestVisualSnapshot().then((snapshot) => {
                        if (snapshot && this.userSpeaking) this.flushVisualSnapshotNow(snapshot);
                    }).catch(() => {});
                }
                this.setPhase("listening");
                break;

            case "input_audio_buffer.speech_stopped":
                this.userSpeaking = false;
                this.setPhase("thinking");
                break;

            case "input_audio_buffer.committed": {
                const itemId = typeof ev.item_id === "string" ? ev.item_id : null;
                if (itemId) {
                    this.lastCommittedUserItemId = itemId;
                    const candidatePrev = typeof ev.previous_item_id === "string"
                        ? ev.previous_item_id
                        : [...this.createdItemIds].reverse().find((id) => id !== itemId) ?? null;
                    const prev = this.resolvePreviousItemId(candidatePrev, itemId);
                    const existing = this.pendingAudioPrune.get(itemId);
                    this.pendingAudioPrune.set(itemId, {
                        previousItemId: prev ?? existing?.previousItemId ?? null,
                        transcript: existing?.transcript ?? "",
                    });
                }
                break;
            }

            case "conversation.item.created": {
                const id = typeof ev.item?.id === "string" ? ev.item.id : "";
                if (id) {
                    if (this.awaitingReplacementFor) {
                        this.replacedIdMap.set(this.awaitingReplacementFor, id);
                        this.awaitingReplacementFor = null;
                    }
                    this.createdItemIds.push(id);
                    if (this.createdItemIds.length > 200) this.createdItemIds.shift();
                }
                break;
            }

            case "conversation.item.input_audio_transcription.completed": {
                this.touch();
                const transcript = String(ev.transcript || "").trim();
                const itemId = typeof ev.item_id === "string" ? ev.item_id : this.lastCommittedUserItemId;
                if (transcript) this.callbacks.onTranscript?.("user", transcript);
                if (itemId && transcript) {
                    const existing = this.pendingAudioPrune.get(itemId);
                    this.pendingAudioPrune.set(itemId, {
                        previousItemId: existing?.previousItemId ?? null,
                        transcript,
                    });
                    if (!this.responseActive && this.inFlightToolCalls === 0) {
                        this.pruneCompletedUserAudio();
                    }
                }
                break;
            }

            case "conversation.item.input_audio_transcription.failed": {
                const itemId = typeof ev.item_id === "string" ? ev.item_id : "";
                if (itemId) this.pendingAudioPrune.delete(itemId);
                break;
            }

            case "response.created":
                this.responseActive = true;
                this.activeResponseId = typeof ev.response?.id === "string" ? ev.response.id : null;
                this.setPhase("thinking");
                break;

            case "response.audio.delta":
                if (this.isCancelledResponse(ev)) return;
                if (typeof ev.delta === "string") {
                    this.setPhase("speaking");
                    this.playDelta(ev.delta);
                }
                break;

            case "response.audio_transcript.done":
                if (this.isCancelledResponse(ev)) return;
                if (typeof ev.transcript === "string" && ev.transcript.trim()) {
                    this.callbacks.onTranscript?.("assistant", ev.transcript.trim());
                }
                break;

            case "response.function_call_arguments.done":
                if (this.isCancelledResponse(ev)) return;
                void this.handleToolCall(ev.call_id, ev.name, ev.arguments);
                break;

            case "response.done": {
                const doneId = typeof ev.response?.id === "string" ? ev.response.id : "";
                if (doneId && this.activeResponseId === doneId) {
                    this.activeResponseId = null;
                }
                this.responseActive = false;
                if (ev.response?.usage) {
                    this.usage = accumulateVoiceUsage(this.usage, ev.response.usage);
                    this.callbacks.onUsage?.(this.usage);
                }
                if (!this.maybeContinueAfterTools() && this.inFlightToolCalls === 0) {
                    this.pruneCompletedUserAudio();
                    if (this.activeSources.size === 0) this.setPhase("listening");
                    this.flushProgressIfIdle();
                }
                break;
            }

            case "conversation.item.deleted": {
                const deletedId = typeof ev.item_id === "string" ? ev.item_id : "";
                const pending = this.activeDeletes.get(deletedId);
                if (pending) {
                    this.activeDeletes.delete(deletedId);
                    const safePrev = this.resolvePreviousItemId(pending.entry.previousItemId, deletedId);
                    this.awaitingReplacementFor = deletedId;
                    this.send({
                        type: "conversation.item.create",
                        ...(safePrev ? { previous_item_id: safePrev } : {}),
                        item: {
                            type: "message",
                            role: "user",
                            content: [{ type: "input_text", text: pending.entry.transcript }],
                        },
                    });
                }
                break;
            }

            case "error": {
                const errEventId = typeof ev.event_id === "string" ? ev.event_id : "";
                const matchedDelete = errEventId
                    ? [...this.activeDeletes.entries()].find(([, v]) => v.eventId === errEventId)
                    : undefined;
                if (matchedDelete) {
                    this.activeDeletes.delete(matchedDelete[0]);
                    return;
                }
                const msg = typeof ev.error?.message === "string" ? ev.error.message : "实时语音服务返回异常";
                if (!this.sessionReady || (this.pendingSessionUpdateEventId && errEventId === this.pendingSessionUpdateEventId)) {
                    this.failAndStop(msg);
                    return;
                }
                this.callbacks.onError?.(msg);
                break;
            }

            default:
                break;
        }
    }

    private pruneCompletedUserAudio() {
        for (const [itemId, entry] of this.pendingAudioPrune.entries()) {
            if (!entry.transcript) continue;
            this.pendingAudioPrune.delete(itemId);
            const eventId = this.send({ type: "conversation.item.delete", item_id: itemId });
            if (eventId) {
                this.activeDeletes.set(itemId, { entry, eventId });
            }
        }
    }

    private async handleToolCall(callId: string, name: string, rawArgs: string) {
        this.touch();
        this.inFlightToolCalls += 1;
        let params: Record<string, unknown> = {};
        try { params = JSON.parse(rawArgs || "{}") as Record<string, unknown>; } catch { params = {}; }

        let result: Record<string, unknown>;
        try {
            if (name === "dispatch_to_agent") {
                const instruction = String(params.instruction || "").trim();
                const targetNodeIds = Array.isArray(params.target_node_ids)
                    ? params.target_node_ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
                    : undefined;
                result = await this.callbacks.onDispatch(instruction, targetNodeIds);
                if (result.accepted) {
                    this.setPhase("working");
                    this.callbacks.onToolAction?.("已派活", instruction);
                }
            } else if (name === "steer_agent") {
                const instruction = String(params.instruction || "").trim();
                result = await this.callbacks.onSteer(instruction);
                if (result.accepted) this.callbacks.onToolAction?.("已插话", instruction);
            } else if (name === "get_canvas_brief") {
                const brief = this.callbacks.onGetCanvasBrief();
                if (this.callbacks.onRequestVisualSnapshot) {
                    const snapshot = await this.callbacks.onRequestVisualSnapshot().catch(() => null);
                    if (snapshot) this.sendVisualSnapshot(snapshot);
                }
                result = brief;
            } else if (name === "focus_canvas_node") {
                const rawIds = Array.isArray(params.node_ids)
                    ? params.node_ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
                    : [];
                result = this.callbacks.onFocusNodes(rawIds);
                if (result.focused) this.callbacks.onToolAction?.("已聚焦", String(result.summary || rawIds.join("、")));
            } else if (name === "capture_review_point") {
                const pause = params.pause !== false;
                const captured = await this.callbacks.onCaptureReviewPoint(pause);
                if (captured.visual) {
                    this.sendVisualSnapshot(captured.visual, true);
                }
                if (captured.ok) this.callbacks.onToolAction?.("审片帧", captured.summary);
                result = {
                    ok: captured.ok,
                    summary: captured.summary,
                    ...(captured.playback ? { playback: captured.playback } : {}),
                    visualAttached: Boolean(captured.visual),
                };
            } else if (name === "cancel_current_task") {
                result = await this.callbacks.onCancelTask();
                if (result.cancelled) this.callbacks.onToolAction?.("已停止", "已停止当前后台任务");
            } else {
                result = { ok: false, error: `unknown_tool:${name}` };
            }
        } catch (err) {
            result = { ok: false, error: err instanceof Error ? err.message : "tool_failed" };
        } finally {
            this.inFlightToolCalls = Math.max(0, this.inFlightToolCalls - 1);
        }

        if (this.closed) return;
        this.send({
            type: "conversation.item.create",
            item: {
                type: "function_call_output",
                call_id: callId,
                output: JSON.stringify(result),
            },
        });
        this.toolOutputsReady += 1;
        this.maybeContinueAfterTools();
    }

    private stopMedia() {
        this.stopPlayback();
        this.capturer.stop();
        this.stream?.getTracks().forEach((t) => t.stop());
        this.stream = null;
        void this.inputCtx?.close().catch(() => {});
        void this.outputCtx?.close().catch(() => {});
        this.inputCtx = null;
        this.outputCtx = null;
        this.callbacks.onLevel?.(0);
    }

    stop(finalPhase: VoiceDirectorPhase = "idle") {
        if (this.closed) return;
        this.closed = true;
        this.starting = false;
        this.sessionReady = false;
        this.audioStarted = false;
        this.pttPressed = false;
        this.pttAudioSent = false;
        this.tokenAbort?.abort();
        this.tokenAbort = null;
        if (this.sessionTimer) clearTimeout(this.sessionTimer);
        if (this.silenceTimer) clearInterval(this.silenceTimer);
        this.sessionTimer = null;
        this.silenceTimer = null;
        this.pendingAudioPrune.clear();
        this.activeDeletes.clear();
        this.pendingProgress = [];
        this.pendingVisualSnapshot = null;
        this.inFlightToolCalls = 0;
        this.toolOutputsReady = 0;
        this.activeResponseId = null;
        this.stopMedia();
        try { this.ws?.close(1000, "session_ended"); } catch { /* ignore */ }
        this.ws = null;
        this.setPhase(finalPhase);
        this.callbacks.onClose?.();
    }
}
