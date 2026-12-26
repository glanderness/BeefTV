import type { SrtEntry, SubtitleHighlight } from "@/types/timeline";
import { findBestBreakPoint } from "./srt-resegment";
import { remapHighlightsAfterResegment } from "./subtitle-highlights";
import { MIN_CLIP_DURATION_MS } from "./timeline-view";

// 切分后的片段仍携带原条目编号。先按来源匹配，再重新编号，避免相同台词串用高亮。
export function reindexSubtitleDraft(rows: SrtEntry[], highlights: SubtitleHighlight[]) {
    const bySource = new Map<number, SrtEntry[]>();
    const entries = rows.map((row, i) => {
        const next = { ...row, index: i + 1 };
        const group = bySource.get(row.index);
        if (group) group.push(next);
        else bySource.set(row.index, [next]);
        return next;
    });
    const remapped = highlights.flatMap(highlight =>
        remapHighlightsAfterResegment([highlight], bySource.get(highlight.entryIndex) ?? []).remapped,
    );
    return { entries, highlights: remapped };
}

export function normalizeSubtitleDraft(rows: SrtEntry[], highlights: SubtitleHighlight[] = []) {
    const sorted = rows.filter(row => row.text.trim()).map(row => {
        const startMs = Math.max(0, Math.round(row.startMs));
        const endMs = Math.max(startMs + MIN_CLIP_DURATION_MS, Math.round(row.endMs));
        return { ...row, startMs, endMs };
    }).sort((a, b) => a.startMs - b.startMs || a.index - b.index);
    return reindexSubtitleDraft(sorted, highlights);
}

// 手动切分只生成两条，不套用自动切分的字数上限。
export function splitSubtitleEntry(entry: SrtEntry): SrtEntry[] | null {
    const duration = entry.endMs - entry.startMs;
    const text = entry.text.trim();
    if (duration < 2 * MIN_CLIP_DURATION_MS || text.length < 2) return null;
    const cut = findBestBreakPoint(text, Math.ceil(text.length / 2));
    const left = text.slice(0, cut).trimEnd();
    const right = text.slice(cut).trimStart();
    if (!left || !right) return null;
    const offset = Math.round(duration * left.length / (left.length + right.length));
    const time = entry.startMs + Math.max(MIN_CLIP_DURATION_MS, Math.min(duration - MIN_CLIP_DURATION_MS, offset));
    return [{ ...entry, text: left, endMs: time }, { ...entry, text: right, startMs: time }];
}
