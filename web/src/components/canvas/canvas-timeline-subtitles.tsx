import { Popover } from "@/components/ui/base/popover";
import { useEffect, useMemo, useRef, useState } from "react";

import { ChevronDown, ChevronLeft, ChevronRight, Scissors, SlidersHorizontal } from "lucide-react";
import { SubtitleTimeInput } from "./subtitle-time-input";
import { MIN_CLIP_DURATION_MS } from "@/lib/timeline/timeline-view";
import {
    resolveTimelineSubtitleStyle, TIMELINE_SUBTITLE_POSITIONS, TIMELINE_SUBTITLE_PRESETS, TIMELINE_SUBTITLE_SCALES,
} from "@/lib/timeline/timeline-subtitle-presets";
import type { SubtitlePosition, TimelineClip, TimelineSubtitleOutputStyle, TimelineSubtitleScale } from "@/types/timeline";
import { SegmentedControl } from "@/components/ui/base/segmented-control";

type StyleProps = {
    style?: TimelineSubtitleOutputStyle;
    onChange: (patch: Partial<TimelineSubtitleOutputStyle>) => void;
};

export function TimelineSubtitleStyles({ style, onChange }: StyleProps) {
    const current = resolveTimelineSubtitleStyle(style);
    return (
        <div className="tl-caption-styles">
            <strong>全片字幕样式</strong>
            <div role="radiogroup" aria-label="字幕样式预设">
                {TIMELINE_SUBTITLE_PRESETS.map(item => (
                    <button key={item.id} type="button" role="radio" aria-checked={current.preset === item.id}
                        title={item.description} onClick={() => onChange({ preset: item.id })}>
                        <span aria-hidden="true" style={{
                            color: item.fillColor, background: item.boxFill ?? undefined,
                            textShadow: item.strokeFactor ? `0 0 2px ${item.strokeColor}, 0 0 3px ${item.strokeColor}` : undefined,
                        }}>字</span>
                        {item.label}
                    </button>
                ))}
            </div>
            <div>位置<SegmentedControl<SubtitlePosition> aria-label="字幕位置" size="sm" value={current.position}
                options={TIMELINE_SUBTITLE_POSITIONS.map(({ label, value }) => ({ label, value }))}
                onChange={position => onChange({ position })} /></div>
            <div>字号<SegmentedControl<TimelineSubtitleScale> aria-label="字幕字号" size="sm" value={current.scale}
                options={TIMELINE_SUBTITLE_SCALES.map(({ label, value }) => ({ label, value }))}
                onChange={scale => onChange({ scale })} /></div>
        </div>
    );
}

type EditorProps = StyleProps & {
    clip: TimelineClip;
    clips: TimelineClip[];
    focus: boolean;
    onFocused: () => void;
    onSelect: (clip: TimelineClip) => void;
    onUpdate: (id: string, patch: Partial<TimelineClip>) => void;
    onSplit: (id: string) => void;
    onEdit?: (nodeId: string) => void;
    onPreview: () => void;
};

export function TimelineSubtitleEditor({ clip, clips, focus, onFocused, onSelect, onUpdate, onSplit, onEdit, onPreview, style, onChange }: EditorProps) {
    const input = useRef<HTMLTextAreaElement>(null);
    const [open, setOpen] = useState(false);
    const styleButton = useRef<HTMLButtonElement>(null);
    const captions = useMemo(() => clips.filter(c => c.kind === "subtitle").sort((a, b) => a.startMs - b.startMs), [clips]);
    const index = captions.findIndex(c => c.id === clip.id);
    const end = clip.startMs + clip.durationMs;
    const preset = TIMELINE_SUBTITLE_PRESETS.find(item => item.id === style?.preset) ?? TIMELINE_SUBTITLE_PRESETS[0];

    useEffect(() => {
        if (!focus) return;
        input.current?.focus();
        input.current?.select();
        onFocused();
    }, [focus, onFocused, clip.id]);

    return (
        <section className="tl-caption-editor thin-scrollbar" aria-label="字幕编辑">
            <div className="tl-caption-header">
                <strong>字幕</strong>
                {captions.length > 1 && <>
                    <button type="button" aria-label="上一条字幕" disabled={index <= 0} onClick={() => onSelect(captions[index - 1])}><ChevronLeft size={15} /></button>
                    <span>{index + 1} / {captions.length}</span>
                    <button type="button" aria-label="下一条字幕" disabled={index >= captions.length - 1} onClick={() => onSelect(captions[index + 1])}><ChevronRight size={15} /></button>
                </>}
                <button type="button" aria-label="拆分为两条" title="按标点或播放头位置拆分为两条字幕"
                    disabled={clip.durationMs < MIN_CLIP_DURATION_MS * 2 || (clip.text ?? "").trim().length < 2}
                    onClick={() => onSplit(clip.id)}><Scissors size={14} />拆分</button>
                {onEdit && clip.nodeId && <button type="button" aria-label="精细编辑（SRT/高亮/样式）" title="精细编辑（SRT/高亮/样式）"
                    onClick={() => onEdit(clip.nodeId)}><SlidersHorizontal size={14} /></button>}
            </div>
            <textarea ref={input} rows={2} value={clip.text ?? ""} aria-label="字幕文字" placeholder="输入字幕文字"
                onFocus={onPreview} onChange={event => onUpdate(clip.id, { text: event.target.value })} />
            <div className="tl-caption-controls">
                <SubtitleTimeInput targetKey={clip.id + ":start"} value={clip.startMs / 1000} precision={2} step={0.1}
                    suffix="s" ariaLabel="字幕起点" className="tl-caption-time" onCommit={seconds => {
                        const startMs = Math.max(0, Math.round(seconds * 1000));
                        if (startMs === clip.startMs) return;
                        onUpdate(clip.id, end - startMs >= MIN_CLIP_DURATION_MS ? { startMs, durationMs: end - startMs } : { startMs });
                    }} />
                <span aria-hidden="true">→</span>
                <SubtitleTimeInput targetKey={clip.id + ":end"} value={end / 1000} precision={2} step={0.1}
                    suffix="s" ariaLabel="字幕终点" className="tl-caption-time" onCommit={seconds => {
                        const durationMs = Math.max(MIN_CLIP_DURATION_MS, Math.round(seconds * 1000) - clip.startMs);
                        if (durationMs !== clip.durationMs) onUpdate(clip.id, { durationMs });
                    }} />
                <Popover trigger="click" arrow={false} placement="bottomRight" open={open} onOpenChange={setOpen} destroyOnHidden
                    align={{ overflow: { shiftX: true, shiftY: true, adjustY: true } }}
                    content={<div className="tl-caption-options" data-canvas-keyboard-scope data-canvas-no-zoom
                        onKeyDown={e => {
                            if (e.key !== "Escape") return;
                            e.stopPropagation();
                            setOpen(false);
                            styleButton.current?.focus();
                        }}>
                        <TimelineSubtitleStyles style={style} onChange={onChange} />
                    </div>}>
                    <button type="button" ref={styleButton} aria-expanded={open} aria-label="字幕预设样式" title="全片字幕样式">
                        {preset.label}<ChevronDown size={14} />
                    </button>
                </Popover>
            </div>
        </section>
    );
}
