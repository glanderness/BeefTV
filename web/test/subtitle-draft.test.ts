import { expect, test } from "bun:test";
import { normalizeSubtitleDraft, reindexSubtitleDraft, splitSubtitleEntry } from "../src/lib/timeline/subtitle-draft";
import { parseSrt, serializeSrtEntries } from "../src/lib/timeline/srt-parser";
import { splitLongEntry } from "../src/lib/timeline/srt-resegment";
import { MIN_CLIP_DURATION_MS } from "../src/lib/timeline/timeline-view";

const row = { index: 1, startMs: 0, endMs: 1000, text: "你好" };
const highlight = { entryIndex: 1, sourceText: "你好", highlightText: "好", start: 1, end: 2 };

test("手动切分两字、标点及表情时只生成两条有效字幕", () => {
    for (const text of ["你好", "开始，下一句台词", "🙂好", "好👩‍💻"]) {
        const result = splitSubtitleEntry({ ...row, text })!;
        expect(result).toHaveLength(2);
        expect(result.map(part => part.text).join("")).toBe(text);
        expect(result[0].endMs).toBe(result[1].startMs);
        expect(result[1].endMs).toBe(row.endMs);
    }
    expect(splitSubtitleEntry({ ...row, text: "🙂" })).toBeNull();
    expect(splitSubtitleEntry({ ...row, endMs: 199 })).toBeNull();
});

test("短字幕自动切分不生成零时长或越界的片段", () => {
    for (const endMs of [100, 199, 200, 250, 400, 901, 2000]) {
        const text = "前".repeat(34) + "🙂" + "后".repeat(46);
        const parts = splitLongEntry({ ...row, endMs, text }, 35, MIN_CLIP_DURATION_MS);
        expect(parts.map(part => part.text).join("")).toBe(text);
        expect(parts[parts.length - 1].endMs).toBe(endMs);
        parts.forEach((part, index) => {
            expect(part.startMs).toBe(parts[index - 1]?.endMs ?? 0);
            expect(part.endMs - part.startMs).toBeGreaterThanOrEqual(MIN_CLIP_DURATION_MS);
            expect(part.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
        });
    }
});

test("保留其他空草稿，保存和导出时才过滤、排序和重编号", () => {
    const rows = [{ ...row, startMs: 1000, endMs: 2000 }, { ...row, index: 2, text: " " }, { ...row, index: 3, text: "第一句" }];
    expect(reindexSubtitleDraft(rows, []).entries).toHaveLength(3);
    const { entries, highlights } = normalizeSubtitleDraft(rows, [highlight]);
    expect(entries.map(entry => entry.text)).toEqual(["第一句", "你好"]);
    expect(highlights[0].entryIndex).toBe(2);
    expect(parseSrt(serializeSrtEntries(entries))).toEqual(entries);
});

test("重复台词分别保留高亮，删除后不把旧高亮转给其他台词", () => {
    const second = { ...row, index: 2 };
    const highlights = [highlight, { ...highlight, entryIndex: 2 }];
    expect(reindexSubtitleDraft([row, second], highlights).highlights).toEqual(highlights);
    expect(reindexSubtitleDraft([second], [highlight]).highlights).toEqual([]);
    const split = reindexSubtitleDraft([...splitSubtitleEntry(row)!, second], highlights);
    expect(split.highlights.map(item => item.entryIndex)).toEqual([2, 3]);
});
