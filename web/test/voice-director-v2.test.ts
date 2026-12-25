import { describe, expect, it } from "bun:test";

import {
    VoiceDirectorSession,
    base64ToFloat32Pcm,
    createSilencePcm16Base64,
} from "../src/services/voice-director/session";
import { accumulateVoiceUsage, emptyVoiceUsage, formatDurationClock } from "../src/services/voice-director/usage";
import { buildVoiceCanvasBrief, formatTimecodeMs } from "../src/services/voice-director/visual-context";
import {
    evaluateVoiceDispatchReadiness,
    formatApprovalForVoice,
    formatProposalForVoice,
    resolveVoiceFocusNodeIds,
    sendWithVoiceAdmission,
} from "../src/pages/canvas/use-canvas-voice-bridge";
import {
    getActiveVoicePlaybackBrief,
    pauseActiveVoicePlayback,
    useCanvasPlaybackStore,
} from "../src/stores/canvas/use-canvas-playback-store";
import type { CanvasNodeData } from "../src/types/canvas";

class MockWebSocket {
    static OPEN = 1;
    readyState = 1;
    sent: Array<Record<string, any>> = [];
    private listeners = new Map<string, Array<(ev: any) => void>>();

    constructor(public url: string) {}

    addEventListener(type: string, fn: (ev: any) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
    }

    send(data: string) {
        this.sent.push(JSON.parse(data));
    }

    close() {
        this.readyState = 3;
        this.emit("close", {});
    }

    emit(type: string, payload: any) {
        for (const fn of this.listeners.get(type) ?? []) {
            fn(payload);
        }
    }

    emitServer(ev: Record<string, any>) {
        this.emit("message", { data: JSON.stringify(ev) });
    }
}

function makeNode(id: string, title: string, type: CanvasNodeData["type"], metadata?: CanvasNodeData["metadata"]): CanvasNodeData {
    return {
        id,
        title,
        type,
        position: { x: 0, y: 0 },
        width: 300,
        height: 200,
        metadata,
    };
}

describe("voice-director v2 helpers", () => {
    it("creates PCM16 silence base64 of the requested duration", () => {
        const b64 = createSilencePcm16Base64(100, 16_000);
        const samples = base64ToFloat32Pcm(b64);
        expect(samples.length).toBe(1600);
        expect(samples[0]).toBe(0);
        expect(samples[1599]).toBe(0);
    });

    it("accumulates multi-turn usage including audio and video tokens", () => {
        let usage = emptyVoiceUsage();
        usage = accumulateVoiceUsage(usage, {
            total_tokens: 806,
            input_tokens_details: { text_tokens: 718, audio_tokens: 7, video_tokens: 64 },
            output_tokens_details: { text_tokens: 3, audio_tokens: 14 },
        });
        usage = accumulateVoiceUsage(usage, {
            total_tokens: 400,
            input_tokens_details: { text_tokens: 300, image_tokens: 50 },
            output_tokens_details: { text_tokens: 20, audio_tokens: 30 },
        });
        expect(usage.turns).toBe(2);
        expect(usage.textInputTokens).toBe(1018);
        expect(usage.audioInputTokens).toBe(7);
        expect(usage.videoInputTokens).toBe(114);
        expect(usage.textOutputTokens).toBe(23);
        expect(usage.audioOutputTokens).toBe(44);
        expect(usage.totalTokens).toBe(1206);
        expect(formatDurationClock(65_400)).toBe("01:05");
        expect(formatTimecodeMs(8_400)).toBe("00:08.4");
    });

    it("builds structured canvas brief with selected nodes first and caps outline at 24", () => {
        const nodes = Array.from({ length: 30 }, (_, i) =>
            makeNode(`n_${i}`, `镜头 ${i + 1}`, i % 2 === 0 ? "image" : "video", {
                prompt: `提示词内容 ${i + 1}`,
                model: "seedance-2.5",
                durationMs: 5000,
            }),
        );
        const brief = buildVoiceCanvasBrief({
            canvasId: "c1",
            title: "霓虹雨夜",
            nodes,
            selectedNodeIds: ["n_27", "n_28"],
            assistantBusy: false,
            readOnly: false,
            playback: {
                source: "timeline",
                nodeId: "tl_1",
                title: "成片",
                currentTimeMs: 4200,
                durationMs: 15000,
                formattedTime: "00:04.2",
                playing: false,
                activeClipNodeId: "n_27",
                activeClipTitle: "镜头 28",
                subtitleText: "别回头",
            },
            pendingApprovalSummary: "视频生成 1 镜，预计 ¥1.60",
        });
        expect(brief.selectedNodes.map((n) => n.id)).toEqual(["n_27", "n_28"]);
        expect(brief.selectedNodes[0]?.durationSec).toBe(5);
        expect(brief.outline.length).toBe(24);
        expect(brief.outline[0]?.id).toBe("n_27");
        expect(brief.playback?.subtitleText).toBe("别回头");
        expect(brief.pendingApprovalSummary).toContain("¥1.60");
    });

    it("resolves focus node queries by exact id, exact title, or fuzzy title", () => {
        const nodes = [
            makeNode("a1", "开场全景", "image"),
            makeNode("b2", "第 2 镜 · 特写", "video"),
            makeNode("c3", "结尾定格", "image"),
        ];
        expect(resolveVoiceFocusNodeIds(nodes, ["a1", "第 2 镜 · 特写", "定格"])).toEqual(["a1", "b2", "c3"]);
        expect(resolveVoiceFocusNodeIds(nodes, ["不存在"])).toEqual([]);
    });

    it("formats approval cards and proposals for concise spoken summaries", () => {
        const approvalText = formatApprovalForVoice({
            proposalId: "ap-1",
            canvasId: "c1",
            kind: "video",
            kinds: ["video"],
            estimatedCny: 1.6,
            targets: [{ nodeId: "n1", title: "镜头1", kind: "video", modelKey: "m", prompt: "", parameters: {}, referenceNodeIds: [] }, { nodeId: "n2", title: "镜头2", kind: "video", modelKey: "m", prompt: "", parameters: {}, referenceNodeIds: [] }],
        });
        expect(approvalText).toContain("视频生成");
        expect(approvalText).toContain("2 项");
        expect(approvalText).toContain("¥1.60");

        const proposalText = formatProposalForVoice({
            proposalId: "gp-1",
            kind: "image",
            nodeIds: ["n1", "n2", "n3"],
            model: "seedream-5.5",
            modelKey: "seedream-5.5",
            estimate: { amount: 0.36, priced: 3, unknown: 0, text: "约 ¥0.36" },
        });
        expect(proposalText).toContain("图片生成");
        expect(proposalText).toContain("3 镜");
        expect(proposalText).toContain("¥0.36");
    });

    it("enforces truthful dispatch readiness instead of faking accepted=true", () => {
        const base = {
            canvasId: "c1",
            readOnly: false,
            assistant: {
                status: { available: true },
                historyLoaded: true,
                historyError: null,
                streaming: false,
                sessionBusy: false,
                compacting: false,
                awaitingReceipt: false,
                canSupplement: false,
                supplementBusy: false,
            },
        };
        expect(evaluateVoiceDispatchReadiness(base, false).ok).toBe(true);
        expect(evaluateVoiceDispatchReadiness({ ...base, readOnly: true }, false).ok).toBe(false);
        expect(evaluateVoiceDispatchReadiness({ ...base, assistant: { ...base.assistant, historyLoaded: false } }, false).ok).toBe(false);
        expect(evaluateVoiceDispatchReadiness({ ...base, assistant: { ...base.assistant, status: { available: false, reason: "model_not_configured" } } }, false).ok).toBe(false);
        expect(evaluateVoiceDispatchReadiness({ ...base, assistant: { ...base.assistant, streaming: true, canSupplement: false } }, false).ok).toBe(false);
        expect(evaluateVoiceDispatchReadiness({ ...base, assistant: { ...base.assistant, streaming: true, canSupplement: true } }, true)).toEqual({ ok: true, mode: "steer" });
    });
});

describe("VoiceDirectorSession v2 protocol behaviors", () => {
    it("supports live PTT toggle, silent-primed visual injection, dedupe, new tools, and usage reporting", async () => {
        const origNav = globalThis.navigator;
        const origAudioContext = (globalThis as any).AudioContext;
        const callOrder: string[] = [];
        let createdWs: MockWebSocket | null = null;
        let lastUsage = emptyVoiceUsage();
        const focusedArgs: string[][] = [];
        const visualLabels: string[] = [];
        const toolActions: string[] = [];

        Object.defineProperty(globalThis, "navigator", {
            configurable: true,
            value: {
                mediaDevices: {
                    getUserMedia: async () => {
                        callOrder.push("mic");
                        return { getTracks: () => [{ stop() {} }] };
                    },
                },
            },
        });
        (globalThis as any).AudioContext = undefined;

        try {
            const session = new VoiceDirectorSession({
                initialInputMode: "vad",
                onPhaseChange: () => {},
                onUsage: (u) => { lastUsage = u; },
                onVisualSeen: (label) => { visualLabels.push(label); },
                onToolAction: (tag) => { toolActions.push(tag); },
                onDispatch: async () => ({ accepted: true, summary: "ok" }),
                onSteer: async () => ({ accepted: true, summary: "ok" }),
                onCancelTask: async () => ({ cancelled: true }),
                onFocusNodes: (ids) => {
                    focusedArgs.push(ids);
                    return { focused: true, count: ids.length, summary: `已聚焦 ${ids.join("、")}` };
                },
                onCaptureReviewPoint: async (pause) => ({
                    ok: true,
                    summary: pause ? "已暂停并抓取 00:04.2" : "已抓取 00:04.2",
                    visual: { base64Jpeg: "AAAA", label: "00:04.2", fingerprint: "vid:1:2" },
                }),
                onGetCanvasBrief: () => ({
                    canvasId: "c1",
                    title: "测试画布",
                    nodeCount: 2,
                    assistantBusy: false,
                    readOnly: false,
                    selectedNodes: [],
                    outline: [],
                    playback: null,
                }),
                tokenProvider: async () => {
                    callOrder.push("token");
                    return {
                        token: "st-test-ephemeral",
                        expires_at: Math.floor(Date.now() / 1000) + 180,
                        expires_in_seconds: 180,
                        model: "qwen3.8-omni-flash-realtime",
                        ws_url: "wss://example.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime",
                    };
                },
                webSocketFactory: (url) => {
                    createdWs = new MockWebSocket(url);
                    return createdWs as unknown as WebSocket;
                },
            });

            await session.start();
            expect(callOrder).toEqual(["mic", "token"]);
            expect(createdWs).not.toBeNull();
            const ws = createdWs!;
            ws.emit("open", {});
            ws.emitServer({ type: "session.created", session: { id: "s1" } });

            const initUpdate = ws.sent.find((e) => e.type === "session.update");
            expect(initUpdate?.session?.tools?.length).toBe(6);

            ws.emitServer({ type: "session.updated", session: { id: "s1" } });

            // In VAD mode while silent, visual snapshot must be queued and flushed only on speech_started.
            const sent1 = session.sendVisualSnapshot({
                base64Jpeg: "JVBERg==",
                label: "第 1 镜",
                fingerprint: "node:1:abc",
                contextNote: "第 1 镜缩略图",
            });
            expect(sent1).toBe(true);
            expect(ws.sent.filter((e) => e.type === "input_image_buffer.append").length).toBe(0);
            ws.emitServer({ type: "input_audio_buffer.speech_started" });
            const sentDup = session.sendVisualSnapshot({
                base64Jpeg: "JVBERg==",
                label: "第 1 镜",
                fingerprint: "node:1:abc",
            });
            expect(sentDup).toBe(false);
            const typesAfterVisual = ws.sent.map((e) => e.type);
            const silenceIdx = typesAfterVisual.indexOf("input_audio_buffer.append");
            const imgIdx = typesAfterVisual.indexOf("input_image_buffer.append");
            expect(silenceIdx).toBeGreaterThan(-1);
            expect(imgIdx).toBeGreaterThan(silenceIdx);
            expect(visualLabels).toContain("第 1 镜");

            // Live PTT toggle without reconnecting
            session.setInputMode("ptt");
            const pttUpdate = [...ws.sent].reverse().find((e) => e.type === "session.update");
            expect(pttUpdate?.session?.turn_detection).toBeNull();
            expect(ws.sent.some((e) => e.type === "input_audio_buffer.clear")).toBe(true);

            // Short tap (<150ms) clears buffer instead of committing empty turn
            const commitsBefore = ws.sent.filter((e) => e.type === "input_audio_buffer.commit").length;
            session.beginPushToTalk();
            session.endPushToTalk();
            expect(ws.sent.filter((e) => e.type === "input_audio_buffer.commit").length).toBe(commitsBefore);

            // Focus node and capture review point tools
            ws.emitServer({
                type: "response.function_call_arguments.done",
                call_id: "call_focus",
                name: "focus_canvas_node",
                arguments: JSON.stringify({ node_ids: ["镜头 2"] }),
            });
            ws.emitServer({
                type: "response.function_call_arguments.done",
                call_id: "call_review",
                name: "capture_review_point",
                arguments: JSON.stringify({ pause: true }),
            });
            await new Promise((r) => setTimeout(r, 10));
            expect(focusedArgs).toEqual([["镜头 2"]]);
            expect(toolActions).toContain("已聚焦");
            expect(toolActions).toContain("审片帧");

            // Usage accumulation from response.done
            ws.emitServer({
                type: "response.done",
                response: {
                    id: "r1",
                    usage: {
                        total_tokens: 520,
                        input_tokens_details: { text_tokens: 400, audio_tokens: 20, video_tokens: 64 },
                        output_tokens_details: { text_tokens: 10, audio_tokens: 26 },
                    },
                },
            });
            expect(lastUsage.turns).toBe(1);
            expect(lastUsage.videoInputTokens).toBe(64);
            expect(lastUsage.totalTokens).toBe(520);

            session.stop();
        } finally {
            Object.defineProperty(globalThis, "navigator", { configurable: true, value: origNav });
            (globalThis as any).AudioContext = origAudioContext;
        }
    });

    it("stops leaked mic tracks if stop() is called while getUserMedia is pending", async () => {
        const origNav = globalThis.navigator;
        const origAudioContext = (globalThis as any).AudioContext;
        let trackStopped = false;
        let resolveMic!: (stream: any) => void;
        let tokenCalled = false;

        Object.defineProperty(globalThis, "navigator", {
            configurable: true,
            value: {
                mediaDevices: {
                    getUserMedia: () => new Promise((resolve) => { resolveMic = resolve; }),
                },
            },
        });
        (globalThis as any).AudioContext = undefined;

        try {
            const session = new VoiceDirectorSession({
                onPhaseChange: () => {},
                onDispatch: async () => ({ accepted: false }),
                onSteer: async () => ({ accepted: false }),
                onCancelTask: async () => ({ cancelled: false }),
                onFocusNodes: () => ({ focused: false, count: 0, summary: "" }),
                onCaptureReviewPoint: async () => ({ ok: false, summary: "" }),
                onGetCanvasBrief: () => ({
                    canvasId: "c1", title: "t", nodeCount: 0, assistantBusy: false, readOnly: false,
                    selectedNodes: [], outline: [], playback: null,
                }),
                tokenProvider: async () => {
                    tokenCalled = true;
                    throw new Error("should not fetch token after stop");
                },
            });

            const startPromise = session.start();
            session.stop();
            resolveMic({ getTracks: () => [{ stop: () => { trackStopped = true; } }] });
            await startPromise;
            expect(trackStopped).toBe(true);
            expect(tokenCalled).toBe(false);
        } finally {
            Object.defineProperty(globalThis, "navigator", { configurable: true, value: origNav });
            (globalThis as any).AudioContext = origAudioContext;
        }
    });

    it("does not enter working phase when onDispatch returns accepted=false", async () => {
        const origNav = globalThis.navigator;
        const origAudioContext = (globalThis as any).AudioContext;
        const phases: string[] = [];
        let createdWs: MockWebSocket | null = null;

        Object.defineProperty(globalThis, "navigator", {
            configurable: true,
            value: {
                mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
            },
        });
        (globalThis as any).AudioContext = undefined;

        try {
            const session = new VoiceDirectorSession({
                onPhaseChange: (p) => { phases.push(p); },
                onDispatch: async () => ({ accepted: false, summary: "助手正忙" }),
                onSteer: async () => ({ accepted: false }),
                onCancelTask: async () => ({ cancelled: false }),
                onFocusNodes: () => ({ focused: false, count: 0, summary: "" }),
                onCaptureReviewPoint: async () => ({ ok: false, summary: "" }),
                onGetCanvasBrief: () => ({
                    canvasId: "c1", title: "t", nodeCount: 0, assistantBusy: false, readOnly: false,
                    selectedNodes: [], outline: [], playback: null,
                }),
                tokenProvider: async () => ({
                    token: "st-test",
                    expires_at: Math.floor(Date.now() / 1000) + 180,
                    expires_in_seconds: 180,
                    model: "qwen3.8-omni-flash-realtime",
                    ws_url: "wss://example.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime",
                }),
                webSocketFactory: (url) => {
                    createdWs = new MockWebSocket(url);
                    return createdWs as unknown as WebSocket;
                },
            });

            await session.start();
            const ws = createdWs!;
            ws.emit("open", {});
            ws.emitServer({ type: "session.created", session: { id: "s1" } });
            ws.emitServer({ type: "session.updated", session: { id: "s1" } });
            ws.emitServer({
                type: "response.function_call_arguments.done",
                call_id: "call_rej",
                name: "dispatch_to_agent",
                arguments: JSON.stringify({ instruction: "改一下第 1 镜" }),
            });
            await new Promise((r) => setTimeout(r, 10));
            expect(phases).not.toContain("working");
            const outEvent = ws.sent.find((e) => e.type === "conversation.item.create" && e.item?.call_id === "call_rej");
            expect(JSON.parse(outEvent?.item?.output || "{}")).toEqual({ accepted: false, summary: "助手正忙" });
            session.stop();
        } finally {
            Object.defineProperty(globalThis, "navigator", { configurable: true, value: origNav });
            (globalThis as any).AudioContext = origAudioContext;
        }
    });
});

describe("Voice director admission & playback regressions", () => {
    it("resolves sendWithVoiceAdmission truthfully for accept, silent return, and rejection", async () => {
        const silent = await sendWithVoiceAdmission(async () => {}, "hi", [], "new");
        expect(silent.accepted).toBe(false);

        const rejected = await sendWithVoiceAdmission(async () => {
            throw new Error("网络断开");
        }, "hi", [], "new");
        expect(rejected.accepted).toBe(false);
        expect(rejected.reason).toBe("网络断开");

        const accepted = await sendWithVoiceAdmission(async (_t, _n, _r, input) => {
            input?.onAdmission?.({ accepted: true, mode: "steer" });
            await new Promise((r) => setTimeout(r, 20));
        }, "补充一句", [], "steer");
        expect(accepted).toEqual({ accepted: true, mode: "steer" });
    });

    it("reads live .media-viewer-video-frame video state and pauses it", () => {
        const origDoc = globalThis.document;
        let paused = false;
        const fakeVideo = {
            get paused() { return paused; },
            ended: false,
            currentTime: 3.45,
            pause() { paused = true; },
        };
        const queries: string[] = [];
        Object.defineProperty(globalThis, "document", {
            configurable: true,
            value: {
                querySelector: (selector: string) => {
                    queries.push(selector);
                    return selector === ".media-viewer-video-frame video" ? fakeVideo : null;
                },
            },
        });

        try {
            useCanvasPlaybackStore.getState().setActivePlayback({
                source: "video-viewer",
                nodeId: "n1",
                title: "镜头 1",
                currentTimeMs: 1000,
                durationMs: 10000,
                formattedTime: "00:01.0",
                playing: false,
                activeClipNodeId: "n1",
                activeClipTitle: "镜头 1",
                updatedAt: Date.now(),
            });

            const live = getActiveVoicePlaybackBrief();
            expect(live?.playing).toBe(true);
            expect(live?.formattedTime).toBe("00:03.5");
            expect(queries).toContain(".media-viewer-video-frame video");

            const afterPause = pauseActiveVoicePlayback();
            expect(paused).toBe(true);
            expect(afterPause?.playing).toBe(false);
        } finally {
            useCanvasPlaybackStore.getState().clearActivePlayback("video-viewer");
            Object.defineProperty(globalThis, "document", { configurable: true, value: origDoc });
        }
    });
});
