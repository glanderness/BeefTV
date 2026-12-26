import type { SrtEntry } from "@/types/timeline";


export const DEFAULT_MAX_CHARS_PER_ENTRY = 35;
export const MIN_CHARS_PER_ENTRY = 20;
export const MAX_CHARS_PER_ENTRY_LIMIT = 60;
export const MIN_SEGMENT_DURATION_MS = 300;

const CJK_PUNCTUATION = "，。；！？、：";
const LATIN_PUNCTUATION = ",.;!?:";

/**
 * 在 text 中为 targetLen 附近找最佳断点。
 * 返回切分位置 cut（前段为 text.slice(0, cut)，后段为 text.slice(cut)）。
 * 优先级：中文标点 > 英文标点 > 空格 > 硬切 targetLen。
 * 在同一优先级内选最靠右的位置（靠近 targetLen）。
 */
export function findBestBreakPoint(text: string, targetLen: number): number {
    if (text.length <= targetLen) {
        return text.length;
    }

    const windowStart = Math.max(1, Math.floor(targetLen * 0.6));
    const windowEnd = targetLen;

    // 优先级 1：中文标点 — 从右向左扫描，最靠右优先
    for (let i = windowEnd - 1; i >= windowStart - 1; i -= 1) {
        if (CJK_PUNCTUATION.includes(text[i])) {
            return i + 1;
        }
    }

    // 优先级 2：英文标点
    for (let i = windowEnd - 1; i >= windowStart - 1; i -= 1) {
        if (LATIN_PUNCTUATION.includes(text[i])) {
            return i + 1;
        }
    }

    // 优先级 3：空格
    for (let i = windowEnd - 1; i >= windowStart - 1; i -= 1) {
        if (text[i] === " ") {
            return i + 1;
        }
    }

    // 硬切也不能切开一个表情或组合字符。
    if (typeof Intl.Segmenter === "function") {
        const boundary = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text).containing(targetLen);
        if (boundary) return boundary.index || boundary.segment.length;
    }
    return /[\uDC00-\uDFFF]/.test(text[targetLen]) ? (targetLen === 1 ? 2 : targetLen - 1) : targetLen;
}

/** 按字数分配时长，预留后续片段的时间，避免把末段挤成零时长。 */
export function splitLongEntry(entry: SrtEntry, maxChars: number, minimumMs = 1): SrtEntry[] {
    const duration = entry.endMs - entry.startMs;
    if (maxChars < 1 || entry.text.length <= maxChars || duration < 2 * minimumMs) return [entry];
    const parts: string[] = [];
    let rest = entry.text.trim();
    while (rest.length > maxChars && (parts.length + 2) * minimumMs <= duration) {
        const cut = findBestBreakPoint(rest, maxChars);
        if (cut <= 0 || cut >= rest.length) break;
        parts.push(rest.slice(0, cut).trimEnd());
        rest = rest.slice(cut).trimStart();
    }
    if (!parts.length) return [entry];
    parts.push(rest);
    const totalChars = parts.reduce((sum, text) => sum + text.length, 0);
    const minimum = Math.min(MIN_SEGMENT_DURATION_MS, Math.floor(duration / parts.length));
    let cursor = entry.startMs;
    let used = 0;
    return parts.map((text, index) => {
        used += text.length;
        const startMs = cursor;
        const target = entry.startMs + Math.round(duration * used / totalChars);
        const latest = entry.endMs - minimum * (parts.length - index - 1);
        cursor = Math.min(latest, Math.max(startMs + minimum, target));
        return { ...entry, text, startMs, endMs: cursor };
    });
}

/**
 * 遍历 entries，对每条超长的调用 splitLongEntry，最后重新编号 index 为 1..N。
 */
export function resegmentSrtEntries(entries: SrtEntry[], maxChars: number, minimumMs = 1): SrtEntry[] {
    const split: SrtEntry[] = [];
    for (const entry of entries) {
        split.push(...splitLongEntry(entry, maxChars, minimumMs));
    }
    return split.map((entry, idx) => ({ ...entry, index: idx + 1 }));
}
