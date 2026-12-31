import { Popover } from "@/components/ui/base/popover";
import { useEffect, useRef, useState } from "react";
import { Select } from "@/components/ui/base/select";
import { SlidersHorizontal, X } from "lucide-react";
import { l } from "@/i18n";
import type { TimelineProject, TimelineSubtitlePresetId } from "@/types/timeline";
import {
    TIMELINE_FPS_OPTIONS,
    TIMELINE_OUTPUT_PRESETS,
    applyOutputPreset,
    getOutputPresetKey,
    type TimelineOutputPresetKey,
} from "@/lib/timeline/timeline-output-presets";
import {
    TIMELINE_SUBTITLE_PRESETS,
    resolveTimelineSubtitleStyle,
} from "@/lib/timeline/timeline-subtitle-presets";
import type { TimelineCompanionExport } from "@/services/api/timeline-draft";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { Switch } from "@/components/ui/base/switch";

export function TimelineOutputSettings({ output, onUpdateOutput, companionExport, onChangeCompanionExport, exporting }: {
    companionExport: TimelineCompanionExport;
    onChangeCompanionExport: (next: TimelineCompanionExport) => void;
    exporting: boolean;
    output: TimelineProject["output"];
    onUpdateOutput: (next: TimelineProject["output"]) => void;
}) {
    const webMode = isWebWorkspaceMode();
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    // 轨道拖动会拦截按下事件，不能依赖弹层默认的外部点击关闭。
    useEffect(() => {
        if (!open) return;
        const editor = trigger.current?.closest<HTMLElement>(".canvas-timeline-dialog");
        const dismissOnTrack = (event: PointerEvent) => {
            if (event.target instanceof Element && event.target.closest(".timeline-editor-tracks")) setOpen(false);
        };
        // 画布可能在操作开关后清空焦点，此时 Esc 仍应只收起浮层。
        const dismissWithoutFocus = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || event.isComposing || event.target !== document.body) return;
            event.stopPropagation();
            setOpen(false);
            trigger.current?.focus({ preventScroll: true });
        };
        editor?.addEventListener("pointerdown", dismissOnTrack, true);
        window.addEventListener("keydown", dismissWithoutFocus, true);
        return () => {
            editor?.removeEventListener("pointerdown", dismissOnTrack, true);
            window.removeEventListener("keydown", dismissWithoutFocus, true);
        };
    }, [open]);

    const presetKey = getOutputPresetKey(output);
    const presetOptions = [
        ...TIMELINE_OUTPUT_PRESETS.map((item) => ({ value: item.key, label: item.label })),
        ...(presetKey === "custom" && output?.width && output?.height
            ? [{ value: "custom" as const, label: l(`自定义 (${output.width}×${output.height})`, `Custom (${output.width}×${output.height})`) }]
            : []),
    ];
    const currentFps = output?.fps ?? 30;
    const fpsOptions = TIMELINE_FPS_OPTIONS.includes(currentFps as (typeof TIMELINE_FPS_OPTIONS)[number])
        ? TIMELINE_FPS_OPTIONS.map((fps) => ({ value: fps, label: `${fps} fps` }))
        : [...TIMELINE_FPS_OPTIONS.map((fps) => ({ value: fps, label: `${fps} fps` })), { value: currentFps, label: `${currentFps} fps` }];
    const burnSubtitles = output?.burnSubtitles !== false;
    const normalizeLoudness = output?.normalizeLoudness === true;

    const close = () => {
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
    };
    const content = (
        <div ref={panel} tabIndex={-1} role="group" aria-label={l("输出参数", "Output settings")} className="timeline-output-settings thin-scrollbar"
            data-canvas-keyboard-scope data-canvas-no-zoom data-canvas-wheel-scroll
            onKeyDown={(event) => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing || event.defaultPrevented) return;
                event.stopPropagation();
                close();
            }}>
            <div>
                <strong>{l("输出设置", "Output settings")}</strong>
                <button type="button" aria-label={l("关闭输出设置", "Close output settings")} onClick={close}><X size={15} /></button>
            </div>
            <div>
                {l("画幅", "Aspect ratio")}
                <Select aria-label={l("输出画幅", "Output resolution")} value={presetKey} options={presetOptions}
                    onChange={(value: TimelineOutputPresetKey) => {
                        if (value !== "custom") onUpdateOutput(applyOutputPreset(output, value));
                    }} />
            </div>
            <div>
                {l("帧率", "Frame rate")}
                <Select aria-label={l("输出帧率", "Output frame rate")} value={currentFps} options={fpsOptions}
                    onChange={(fps: number) => onUpdateOutput({ ...output, fps })} />
            </div>
            {currentFps >= 60 && <p>{l("仅改变封装帧率，不会自动补帧", "Changes container FPS without frame interpolation")}</p>}
            {burnSubtitles && (
                <div>
                    {l("字幕样式", "Caption style")}
                    <Select aria-label={l("字幕样式", "Caption style")} value={resolveTimelineSubtitleStyle(output?.subtitleStyle).preset}
                        options={TIMELINE_SUBTITLE_PRESETS.map((item) => ({ value: item.id, label: item.label }))}
                        onChange={(preset: TimelineSubtitlePresetId) => onUpdateOutput({
                            ...output, subtitleStyle: { ...output?.subtitleStyle, preset },
                        })} />
                </div>
            )}
            <div>
                {l("响度均衡", "Normalize loudness")}
                <Switch size="sm" aria-label={l("响度均衡", "Normalize loudness")} checked={normalizeLoudness}
                    onChange={(checked) => onUpdateOutput({ ...output, normalizeLoudness: checked })} />
            </div>
            <div>
                {l("烧录字幕", "Burn-in captions")}
                <Switch size="sm" aria-label={l("烧录字幕", "Burn-in captions")} checked={burnSubtitles}
                    onChange={(checked) => onUpdateOutput({ ...output, burnSubtitles: checked })} />
            </div>
            <div title={l("保存 MP4 成片后，可顺手导出桌面草稿或通用工程包", "Optionally export a draft or project ZIP after saving MP4")}>
                {l("附带导出", "Also export")}
                <Select aria-label={l("附带导出", "Also export")} value={companionExport} disabled={exporting}
                    options={[
                        { value: "none", label: l("仅导出成片（MP4）", "MP4 only") },
                        ...(!webMode ? [
                            { value: "jianying" as const, label: l("附带导出剪映专业版草稿", "Also export Jianying draft") },
                            { value: "capcut" as const, label: l("附带导出 CapCut 草稿", "Also export CapCut draft") },
                        ] : []),
                        { value: "fcpxml", label: l("附带导出剪辑工程包（ZIP）", "Also export FCPXML ZIP") },
                    ]}
                    onChange={(value: TimelineCompanionExport) => onChangeCompanionExport(value)} />
            </div>
            <p>{l("只要草稿或工程包，可直接点「导出成片」右侧箭头选择", "For drafts or project ZIPs only, use the arrow beside Export.")}</p>
        </div>
    );
    return (
        <Popover trigger="click" placement="topRight" arrow={false} content={content} destroyOnHidden
            align={{ overflow: { shiftX: true, adjustY: true } }}
            open={open} onOpenChange={setOpen}
            afterOpenChange={(shown) => {
                if (shown && !panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
            }}>
            <button type="button" ref={trigger} aria-expanded={open} aria-label={l("输出设置", "Output settings")} title={l("输出设置", "Output settings")} className="timeline-output-trigger">
                <SlidersHorizontal size={15} /><span>{l("输出设置", "Output")}</span>
            </button>
        </Popover>
    );
}
