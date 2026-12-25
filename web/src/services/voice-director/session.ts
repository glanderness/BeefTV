import { createRealtimeVoiceToken, type RealtimeVoiceToken } from "@/services/api/realtime-voice";

export type VoiceDirectorPhase =
    | "idle"
    | "connecting"
    | "listening"
    | "thinking"
    | "speaking"
    | "working"
    | "error";

export type VoiceDirectorCallbacks = {
    onPhaseChange: (phase: VoiceDirectorPhase) => void;
    onTranscript?: (role: "user" | "assistant", text: string) => void;
    onError?: (message: string) => void;
    onClose?: () => void;
    onDispatch: (instruction: string) => Promise<{ accepted: boolean; summary?: string }>;
    onSteer: (instruction: string) => Promise<{ accepted: boolean; summary?: string }>;
    onCancelTask: () => Promise<{ cancelled: boolean }>;
    onGetCanvasBrief: () => { canvasId: string; title: string; nodeCount: number; summary: string };
};

const MAX_SESSION_MS = 30 * 60_000;
const SILENCE_TIMEOUT_MS = 3 * 60_000;
const INPUT_SAMPLE_RATE = 16_000;
const OUTPUT_SAMPLE_RATE = 24_000;

const VOICE_DIRECTOR_TOOLS = [
    {
        type: "function",
        name: "dispatch_to_agent",
        description: "把画布创建、修改、分镜、生图/生视频、审片等任务异步派给 BeefTV 内置助手，立刻返回 accepted=true/false。收到 accepted=true 后马上简短应一声。",
        parameters: {
            type: "object",
            properties: { instruction: { type: "string", description: "要派给后台助手的完整中文指令" } },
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
        description: "只读获取当前画布的轻量摘要（节点数、标题、概要）。",
        parameters: { type: "object", properties: {} },
    },
    {
        type: "function",
        name: "cancel_current_task",
        description: "用户要求停止或取消当前后台任务时调用。",
        parameters: { type: "object", properties: {} },
    },
] as const;

const SYSTEM_INSTRUCTIONS = [
    "你是 BeefTV 实时语音导演，说话简短自然、口语化。",
    "所有画布创建、修改、生图、生视频、审片任务，一律调用 dispatch_to_agent 异步派给后台内置助手。",
    "收到 accepted=true 后立刻用不超过10个字应一声（如「好，正在帮你处理。」）；若 accepted=false，如实告知原因，不要编造结果。",
    "用户补充或修改正在执行的任务时，调用 steer_agent。",
    "涉及扣费或重生成时，只提示用户「已在画布上弹出确认卡，点确认后开跑」，绝不能假装已扣费执行。",
    "收到 [后台助手进度] 消息时，用一句话自然播报给用户。",
].join("");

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

export function downsampleToPcm16(input: Float32Array, fromRate: number, toRate: number): Int16Array {
    if (fromRate === toRate) {
        const out = new Int16Array(input.length);
        for (let i = 0; i < input.length; i += 1) {
            const s = Math.max(-1, Math.min(1, input[i] ?? 0));
            out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
        return out;
    }
    const ratio = fromRate / toRate;
    const outLen = Math.max(1, Math.round(input.length / ratio));
    const out = new Int16Array(outLen);
    for (let i = 0; i < outLen; i += 1) {
        const start = Math.floor(i * ratio);
        const end = Math.min(input.length, Math.floor((i + 1) * ratio));
        let sum = 0;
        let count = 0;
        for (let j = start; j < end; j += 1) {
            sum += input[j] ?? 0;
            count += 1;
        }
        const s = Math.max(-1, Math.min(1, count > 0 ? sum / count : 0));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
}

export function pcm16ToBase64(pcm: Int16Array): string {
    const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    let binary = "";
    const step = 0x4000;
    for (let i = 0; i < bytes.length; i += step) {
        binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + step, bytes.length)));
    }
    return btoa(binary);
}

export function base64ToFloat32Pcm(b64: string): Float32Array<ArrayBuffer> {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const samples = Math.floor(bytes.byteLength / 2);
    const out = new Float32Array(new ArrayBuffer(samples * 4));
    for (let i = 0; i < samples; i += 1) {
        out[i] = view.getInt16(i * 2, true) / 0x8000;
    }
    return out;
}

type PruneEntry = { previousItemId: string | null; transcript: string };

export class VoiceDirectorSession {
    private ws: WebSocket | null = null;
    private stream: MediaStream | null = null;
    private inputCtx: AudioContext | null = null;
    private outputCtx: AudioContext | null = null;
    private processor: ScriptProcessorNode | null = null;
    private sourceNode: MediaStreamAudioSourceNode | null = null;
    private activeSources = new Set<AudioBufferSourceNode>();
    private nextPlayTime = 0;
    private muted = false;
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

    constructor(private readonly callbacks: VoiceDirectorCallbacks) {}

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
        this.setPhase("connecting");

        // Unlock AudioContexts synchronously inside the user click gesture (WKWebView/Safari).
        try {
            this.inputCtx = new AudioContext();
            this.outputCtx = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE });
            if (this.inputCtx.state === "suspended") void this.inputCtx.resume().catch(() => {});
            if (this.outputCtx.state === "suspended") void this.outputCtx.resume().catch(() => {});
        } catch {
            // Will retry inside startAudioPipeline if browser restricts creation here.
        }

        // Acquire microphone BEFORE minting the short-lived token so slow permission prompts never expire it.
        try {
            this.stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                    channelCount: 1,
                },
            });
        } catch {
            this.failAndStop("无法访问麦克风，请检查浏览器或系统权限");
            throw new Error("无法访问麦克风，请检查浏览器或系统权限");
        }

        if (this.closed) return;

        let tokenData: RealtimeVoiceToken;
        this.tokenAbort = new AbortController();
        try {
            tokenData = await createRealtimeVoiceToken(this.tokenAbort.signal);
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
        let ws: WebSocket;
        try {
            ws = new WebSocket(`${tokenData.ws_url}${sep}api_key=${encodeURIComponent(tokenData.token)}`);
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
    }

    injectProgress(summary: string) {
        const clean = summary.trim();
        if (!clean || this.closed || !this.sessionReady || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        this.pendingProgress.push(clean);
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
                content: [{ type: "input_text", text: `[后台助手进度] ${next}` }],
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
        if (!this.inputCtx) this.inputCtx = new AudioContext();
        if (!this.outputCtx) this.outputCtx = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE });
        if (this.inputCtx.state === "suspended") void this.inputCtx.resume().catch(() => {});
        if (this.outputCtx.state === "suspended") void this.outputCtx.resume().catch(() => {});
        this.nextPlayTime = 0;

        this.sourceNode = this.inputCtx.createMediaStreamSource(this.stream);
        this.processor = this.inputCtx.createScriptProcessor(4096, 1, 1);
        const fromRate = this.inputCtx.sampleRate;

        this.processor.onaudioprocess = (e) => {
            if (this.closed || !this.sessionReady || this.muted || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
            const channel = e.inputBuffer.getChannelData(0);
            const pcm16 = downsampleToPcm16(channel, fromRate, INPUT_SAMPLE_RATE);
            this.send({ type: "input_audio_buffer.append", audio: pcm16ToBase64(pcm16) });
        };

        this.sourceNode.connect(this.processor);
        this.processor.connect(this.inputCtx.destination);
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
                        turn_detection: { type: "server_vad" },
                        input_audio_format: "pcm16",
                        output_audio_format: "pcm24",
                        tools: VOICE_DIRECTOR_TOOLS,
                    },
                });
                break;

            case "session.updated":
                this.pendingSessionUpdateEventId = null;
                this.sessionReady = true;
                this.startAudioPipeline();
                this.setPhase("listening");
                break;

            case "input_audio_buffer.speech_started":
                this.touch();
                this.userSpeaking = true;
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
                this.setPhase("working");
                result = await this.callbacks.onDispatch(instruction);
            } else if (name === "steer_agent") {
                const instruction = String(params.instruction || "").trim();
                result = await this.callbacks.onSteer(instruction);
            } else if (name === "get_canvas_brief") {
                result = this.callbacks.onGetCanvasBrief();
            } else if (name === "cancel_current_task") {
                result = await this.callbacks.onCancelTask();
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
        if (this.processor) {
            this.processor.onaudioprocess = null;
            this.processor.disconnect();
        }
        this.sourceNode?.disconnect();
        this.processor = null;
        this.sourceNode = null;
        this.stream?.getTracks().forEach((t) => t.stop());
        this.stream = null;
        void this.inputCtx?.close().catch(() => {});
        void this.outputCtx?.close().catch(() => {});
        this.inputCtx = null;
        this.outputCtx = null;
    }

    stop(finalPhase: VoiceDirectorPhase = "idle") {
        if (this.closed) return;
        this.closed = true;
        this.starting = false;
        this.sessionReady = false;
        this.audioStarted = false;
        this.tokenAbort?.abort();
        this.tokenAbort = null;
        if (this.sessionTimer) clearTimeout(this.sessionTimer);
        if (this.silenceTimer) clearInterval(this.silenceTimer);
        this.sessionTimer = null;
        this.silenceTimer = null;
        this.pendingAudioPrune.clear();
        this.activeDeletes.clear();
        this.pendingProgress = [];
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
