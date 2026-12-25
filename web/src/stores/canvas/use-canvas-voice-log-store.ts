import { create } from "zustand";

export type VoiceLogRole = "user" | "assistant" | "system";
export type VoiceActionTag = "已派活" | "已插话" | "已聚焦" | "审片帧" | "已停止";

export type VoiceLogEntry = {
    id: string;
    role: VoiceLogRole;
    text: string;
    timestamp: number;
    actionTag?: VoiceActionTag;
};

const MAX_ENTRIES_PER_CANVAS = 40;
let logSeq = 0;

type VoiceLogState = {
    byCanvas: Record<string, VoiceLogEntry[]>;
    appendEntry: (canvasId: string, entry: Omit<VoiceLogEntry, "id" | "timestamp"> & { timestamp?: number }) => void;
    clearCanvasLog: (canvasId: string) => void;
};

const EMPTY_LOG: VoiceLogEntry[] = [];

export const useCanvasVoiceLogStore = create<VoiceLogState>((set) => ({
    byCanvas: {},
    appendEntry: (canvasId, entry) => {
        const key = canvasId.trim();
        const text = entry.text.trim();
        if (!key || !text) return;
        const item: VoiceLogEntry = {
            id: `vlog_${Date.now()}_${++logSeq}`,
            role: entry.role,
            text,
            timestamp: entry.timestamp ?? Date.now(),
            ...(entry.actionTag ? { actionTag: entry.actionTag } : {}),
        };
        set((state) => {
            const current = state.byCanvas[key] ?? EMPTY_LOG;
            const next = [...current, item].slice(-MAX_ENTRIES_PER_CANVAS);
            return { byCanvas: { ...state.byCanvas, [key]: next } };
        });
    },
    clearCanvasLog: (canvasId) => {
        const key = canvasId.trim();
        if (!key) return;
        set((state) => {
            if (!state.byCanvas[key]) return state;
            const copy = { ...state.byCanvas };
            delete copy[key];
            return { byCanvas: copy };
        });
    },
}));

export function selectCanvasVoiceLog(state: VoiceLogState, canvasId: string): VoiceLogEntry[] {
    return state.byCanvas[canvasId] ?? EMPTY_LOG;
}
