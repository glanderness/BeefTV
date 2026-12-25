import { useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "antd";

import { useCanvasAssistantVoiceDirector } from "@/pages/canvas/canvas-assistant-voice-control";
import { useSyncVideoViewerPlayback } from "@/stores/canvas/use-canvas-playback-store";
import { useCanvasVoiceLogStore } from "@/stores/canvas/use-canvas-voice-log-store";
import type { AssistantGenerationProposal, AssistantPendingApproval } from "@/services/api/agent-assistant";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

// Smallest valid 1x1 JPEG data URL so visual snapshot capture works offline without CORS taint.
const SAMPLE_JPEG =
    "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

type AdmissionBehavior = "accept" | "silent" | "throw";

type FakeWsRecord = {
    url: string;
    sent: Array<Record<string, any>>;
    instance: FakeWs;
};

class FakeWs extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    url: string;
    sent: Array<Record<string, any>> = [];
    closed = false;

    constructor(url: string) {
        super();
        this.url = url;
        wsRecords.push({ url, sent: this.sent, instance: this });
        setTimeout(() => {
            if (this.closed) return;
            this.dispatchEvent(new Event("open"));
            setTimeout(() => {
                if (this.closed) return;
                this.emitServer({ type: "session.created", session: { id: "s-e2e" } });
            }, 5);
        }, 5);
    }

    send(raw: string) {
        const parsed = JSON.parse(raw) as Record<string, any>;
        this.sent.push(parsed);
        if (parsed.type === "session.update" && !(this as any)._sessionAcked) {
            (this as any)._sessionAcked = true;
            setTimeout(() => {
                if (!this.closed) this.emitServer({ type: "session.updated", session: { id: "s-e2e" } });
            }, 5);
        } else if (parsed.type === "session.update") {
            setTimeout(() => {
                if (!this.closed) this.emitServer({ type: "session.updated", session: { id: "s-e2e" } });
            }, 5);
        }
    }

    emitServer(ev: Record<string, any>) {
        this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(ev) }));
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        this.readyState = 3;
        this.dispatchEvent(new CloseEvent("close"));
    }
}

const wsRecords: FakeWsRecord[] = [];
const micTrackStops: number[] = [];
let denyMic = false;
let micPendingResolver: (() => void) | null = null;
let micDelayPending = false;
let admissionBehavior: AdmissionBehavior = "accept";
let sendCalls: Array<{ text: string; selectedNodeIds: string[] }> = [];
let focusedCalls: string[][] = [];
let stopCalls = 0;

Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
        getUserMedia: () => new Promise((resolve, reject) => {
            const makeStream = () => {
                const track = {
                    kind: "audio",
                    enabled: true,
                    stop: () => { micTrackStops.push(Date.now()); },
                };
                return {
                    getTracks: () => [track],
                    getAudioTracks: () => [track],
                };
            };
            if (denyMic) {
                reject(new Error("Permission denied"));
                return;
            }
            if (micDelayPending) {
                micPendingResolver = () => resolve(makeStream());
                return;
            }
            resolve(makeStream());
        }),
    },
});

(window as any).AudioContext = undefined;
(window as any).WebSocket = FakeWs;

const INITIAL_NODES: CanvasNodeData[] = [
    {
        id: "n1",
        type: CanvasNodeType.Image,
        title: "雨夜街角",
        position: { x: 0, y: 0 },
        width: 240,
        height: 150,
        metadata: { previewContent: SAMPLE_JPEG, prompt: "赛博朋克雨夜" },
    },
    {
        id: "n2",
        type: CanvasNodeType.Image,
        title: "霓虹回眸",
        position: { x: 280, y: 0 },
        width: 240,
        height: 150,
        metadata: { previewContent: SAMPLE_JPEG, prompt: "女主回眸特写" },
    },
    {
        id: "n3",
        type: CanvasNodeType.Video,
        title: "追逐镜头",
        position: { x: 560, y: 0 },
        width: 240,
        height: 150,
        metadata: { previewContent: SAMPLE_JPEG, prompt: "手持跟拍冲刺" },
    },
];

function VideoViewerOverlay({ onPauseRef }: { onPauseRef: React.MutableRefObject<(() => void) | null> }) {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const [timeMs, setTimeMs] = useState(3400);
    onPauseRef.current = () => { videoRef.current?.pause(); };

    useSyncVideoViewerPlayback({
        nodeId: "n3",
        title: "追逐镜头",
        currentTimeMs: timeMs,
        durationMs: 12000,
        subtitleText: "别回头，快跑！",
        onPause: () => { videoRef.current?.pause(); },
    });

    return (
        <div className="media-viewer-video-frame" style={{ position: "fixed", inset: 40, zIndex: 500, background: "var(--card)", borderRadius: 12 }}>
            <video
                ref={videoRef}
                data-testid="review-video"
                width={320}
                height={180}
                muted
                onTimeUpdate={(e) => setTimeMs(Math.round(e.currentTarget.currentTime * 1000))}
            />
        </div>
    );
}

function Harness() {
    const [canvasId, setCanvasId] = useState("c-1");
    const [sidebarOpen, setSidebarOpen] = useState(true);
    const [readOnly, setReadOnly] = useState(false);
    const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>(["n1"]);
    const [videoOpen, setVideoOpen] = useState(false);
    const [modalOpen, setModalOpen] = useState(false);
    const [streaming, setStreaming] = useState(false);
    const [canSupplement, setCanSupplement] = useState(false);
    const [pendingApprovals, setPendingApprovals] = useState<AssistantPendingApproval[]>([]);
    const [turns, setTurns] = useState<any[]>([]);
    const [draft, setDraft] = useState("初始草稿");
    const [handledProposals] = useState(() => new Set<string>());
    const pauseRef = useRef<(() => void) | null>(null);

    const assistant = useMemo(() => ({
        canvasId,
        status: { available: true },
        historyLoaded: true,
        historyError: null,
        streaming,
        sessionBusy: false,
        compacting: false,
        awaitingReceipt: false,
        canSupplement,
        supplementBusy: false,
        lifecycleNotice: null,
        plan: null,
        pendingApprovals,
        handledProposals,
        turns,
        send: async (
            text: string,
            nodeIds: string[],
            _refs?: any[],
            input?: { onAdmission?: (res: { accepted: boolean; mode: "new" | "steer"; reason?: string }) => void },
        ) => {
            sendCalls.push({ text, selectedNodeIds: nodeIds });
            if (admissionBehavior === "throw") {
                throw new Error("模拟网络失败");
            }
            if (admissionBehavior === "silent") {
                return;
            }
            input?.onAdmission?.({ accepted: true, mode: streaming ? "steer" : "new" });
        },
        stop: async () => { stopCalls += 1; },
    }), [canSupplement, canvasId, handledProposals, pendingApprovals, streaming, turns]);

    const voice = useCanvasAssistantVoiceDirector({
        canvasId,
        canvasTitle: canvasId === "c-1" ? "测试画布一" : "测试画布二",
        nodes: INITIAL_NODES,
        selectedNodeIds,
        readOnly,
        assistant,
        onLocateNodes: (ids) => { focusedCalls.push(ids); },
        onFillDraft: (text) => setDraft((prev) => `${prev}${prev ? "\n" : ""}${text}`),
    });

    const api = {
        getWsRecords: () => wsRecords.map((r) => ({ url: r.url, sent: r.sent })),
        latestWs: () => wsRecords.at(-1)?.instance ?? null,
        emitServer: (ev: Record<string, any>) => wsRecords.at(-1)?.instance.emitServer(ev),
        getMicStops: () => micTrackStops.length,
        getSendCalls: () => sendCalls,
        getFocusedCalls: () => focusedCalls,
        getStopCalls: () => stopCalls,
        getLogEntries: (id = canvasId) => useCanvasVoiceLogStore.getState().byCanvas[id] ?? [],
        setDenyMic: (v: boolean) => { denyMic = v; },
        setMicDelayPending: (v: boolean) => { micDelayPending = v; },
        resolvePendingMic: () => { micPendingResolver?.(); micPendingResolver = null; },
        setAdmissionBehavior: (b: AdmissionBehavior) => { admissionBehavior = b; },
        setReadOnly: (v: boolean) => setReadOnly(v),
        setSelectedNodeIds: (ids: string[]) => setSelectedNodeIds(ids),
        setSidebarOpen: (v: boolean) => setSidebarOpen(v),
        setCanvasId: (id: string) => setCanvasId(id),
        setVideoOpen: (v: boolean) => setVideoOpen(v),
        setModalOpen: (v: boolean) => setModalOpen(v),
        setStreaming: (v: boolean, supplement = false) => {
            setStreaming(v);
            setCanSupplement(supplement);
        },
        setPendingApprovals: (items: AssistantPendingApproval[]) => setPendingApprovals(items),
        pushProposalTurn: (proposal: AssistantGenerationProposal) => {
            setTurns([{ turnId: "t1", reply: "已生成提案", proposals: [{ ...proposal, status: "pending" }] }]);
        },
        resetCounters: () => {
            wsRecords.length = 0;
            micTrackStops.length = 0;
            sendCalls = [];
            focusedCalls = [];
            stopCalls = 0;
            denyMic = false;
            micDelayPending = false;
            micPendingResolver = null;
            admissionBehavior = "accept";
        },
        mockVideoPlaying: (playing: boolean, currentTimeSec = 3.4) => {
            const el = document.querySelector<HTMLVideoElement>('[data-testid="review-video"]') as any;
            if (!el) return false;
            el.__mockPaused = !playing;
            el.__mockTime = currentTimeSec;
            Object.defineProperty(el, "paused", { configurable: true, get: () => Boolean(el.__mockPaused) });
            Object.defineProperty(el, "ended", { configurable: true, get: () => false });
            Object.defineProperty(el, "currentTime", { configurable: true, get: () => el.__mockTime });
            el.pause = () => { el.__mockPaused = true; };
            return true;
        },
        isVideoMockPaused: () => {
            const el = document.querySelector<HTMLVideoElement>('[data-testid="review-video"]') as any;
            return el ? Boolean(el.paused) : null;
        },
    };
    (window as any).__voiceTest = api;

    return (
        <App>
            <div className="app-user-workspace" style={{ display: "flex", width: "100vw", height: "100vh", overflow: "hidden" }}>
                <div style={{ flex: 1, position: "relative" }}>
                    <div data-testid="canvas-stage">画布 {canvasId}</div>
                    {videoOpen ? <VideoViewerOverlay onPauseRef={pauseRef} /> : null}
                    {modalOpen ? (
                        <div className="ant-modal-wrap" style={{ position: "fixed", inset: 0, zIndex: 1000, background: "transparent" }} />
                    ) : null}
                </div>
                {sidebarOpen ? (
                    <aside className="canvas-assistant-sidebar" style={{ width: 348, display: "flex", flexDirection: "column", borderLeft: "1px solid var(--user-border)" }}>
                        <header className="canvas-assistant-header" style={{ height: 48, padding: "0 12px", display: "flex", alignItems: "center" }}>
                            <span>BeefTV Agent</span>
                        </header>
                        <div style={{ flex: 1 }} />
                        <div style={{ padding: 12 }}>
                            <textarea
                                data-testid="draft-input"
                                value={draft}
                                onChange={(e) => setDraft(e.target.value)}
                                rows={2}
                                style={{ width: "100%" }}
                            />
                            <div className="canvas-assistant-composer-actions" style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 6 }}>
                                {voice.composerButton}
                                <button type="button" aria-label="发送">发送</button>
                            </div>
                        </div>
                    </aside>
                ) : null}
                {voice.floatingCapsule}
            </div>
        </App>
    );
}

createRoot(document.getElementById("root")!).render(<Harness />);
