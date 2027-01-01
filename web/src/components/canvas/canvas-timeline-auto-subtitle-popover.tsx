import { Popover } from "@/components/ui/base/popover";
import { Captions, LoaderCircle, RefreshCw, X } from "lucide-react";
import { l } from "@/i18n";

import { CanvasCatalogModelPicker } from "@/components/canvas/canvas-catalog-model-picker";
import { navigateToSettings } from "@/lib/settings-navigation";
import type { CanvasTheme } from "@/lib/canvas-theme";
import {
    buildTranscriptionPickerOptions,
    describeTranscriptionMode,
} from "@/lib/timeline/transcription-model-selection";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { TimelineSubtitleStyles } from "./canvas-timeline-subtitles";
import type { AutoSubtitleScope } from "./use-timeline-auto-subtitle";
import type { TimelineSubtitleOutputStyle } from "@/types/timeline";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Button } from "@/components/ui/base/buttons";

type AutoSubtitlePopoverProps = {
    theme: CanvasTheme;
    models: Array<{ value: string; label: string }>;
    model: string;
    onModelChange: (model: string) => void;
    localWhisperConfigured: boolean | null;
    loadingModels: boolean;
    onRefreshModels: () => void;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onOpen?: () => void;
    running: boolean;
    status: string;
    errorDetail?: string;
    targetsCount: number;
    fromSelection: boolean;
    scope?: AutoSubtitleScope;
    onScopeChange?: (scope: AutoSubtitleScope) => void;
    hasSelectedTargets?: boolean;
    hasAudioTargets?: boolean;
    hasVideoTargets?: boolean;
    hasOverlappingTargets?: boolean;
    onRun: () => void;
    onCancel: () => void;
    subtitleStyle?: TimelineSubtitleOutputStyle;
    onChangeSubtitleStyle: (patch: Partial<TimelineSubtitleOutputStyle>) => void;
};

export function CanvasTimelineAutoSubtitlePopover({
    theme,
    models,
    model,
    onModelChange,
    localWhisperConfigured,
    loadingModels,
    onRefreshModels,
    open, onOpenChange, onOpen,
    running,
    status,
    errorDetail,
    targetsCount,
    fromSelection,
    scope = "all_unmuted",
    onScopeChange,
    hasSelectedTargets = false,
    hasAudioTargets = true,
    hasVideoTargets = true,
    hasOverlappingTargets = false,
    onRun,
    onCancel,
    subtitleStyle,
    onChangeSubtitleStyle,
}: AutoSubtitlePopoverProps) {

    const localWhisperMissing = !model && (isWebWorkspaceMode() || localWhisperConfigured === false);

    const modeHint = describeTranscriptionMode({ model, modelsCount: models.length, localWhisperConfigured, surface: "timeline" });
    const content = (
        <div
            data-canvas-no-zoom
            className="tl-auto-caption thin-scrollbar" data-canvas-keyboard-scope data-canvas-wheel-scroll
            style={{ color: theme.node.text, background: theme.node.panel }}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <div className="tl-auto-caption-title">
                <strong>{l("自动识别字幕", "Auto-captions")}</strong>
                <button type="button" aria-label={l("关闭自动字幕", "Close auto-captions")} onClick={() => onOpenChange(false)}><X size={15} /></button>
            </div>
            <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                    <span className="font-medium" style={{ color: theme.node.text }}>{l("识别范围", "Scope")}</span>
                    <span className="tabular-nums" style={{ color: theme.node.muted }}>
                        {targetsCount > 0
                            ? (fromSelection
                                ? l(`已选 ${targetsCount} 段音视频`, `${targetsCount} selected`)
                                : scope === "audio"
                                    ? l(`音频轨 ${targetsCount} 段`, `${targetsCount} audio clip${targetsCount === 1 ? "" : "s"}`)
                                    : scope === "video"
                                        ? l(`视频轨 ${targetsCount} 段`, `${targetsCount} video clip${targetsCount === 1 ? "" : "s"}`)
                                        : l(`未静音 ${targetsCount} 段`, `${targetsCount} unmuted`))
                            : l("无可识别音视频", "No eligible clips")}
                    </span>
                </div>
                {onScopeChange ? (
                    <SegmentedControl
                        size="sm"
                        block
                        aria-label={l("字幕识别范围", "Caption scope")}
                        disabled={running}
                        value={scope}
                        onChange={(value) => onScopeChange(value as AutoSubtitleScope)}
                        options={[
                            { label: l("未静音", "Unmuted"), value: "all_unmuted" },
                            { label: l("仅选中", "Selected"), value: "selected", disabled: !hasSelectedTargets },
                            { label: l("仅音频", "Audio"), value: "audio", disabled: !hasAudioTargets },
                            { label: l("仅视频", "Video"), value: "video", disabled: !hasVideoTargets },
                        ]}
                    />
                ) : null}
                {hasOverlappingTargets ? (
                    <div className="text-[11px] leading-4" style={{ color: "var(--status-warning, #f59e0b)" }}>
                        {l("当前范围包含时间重叠的音视频，建议切到「仅音频」或「仅选中」避免字幕重叠。", "Overlapping audio and video clips detected. Switch to Audio or Selected to avoid duplicate captions.")}
                    </div>
                ) : null}
                <div className="flex items-center gap-1.5">
                    <div className="min-w-0 flex-1">
                        <CanvasCatalogModelPicker
                            label={l("转写模型", "Transcription model")}
                            capability="audio"
                            preferenceKey="transcription"
                            value={model}
                            onChange={onModelChange}
                            disabled={running || loadingModels}
                            options={buildTranscriptionPickerOptions(models, localWhisperConfigured)}
                        />
                    </div>
                    <Button size="sm" variant="text" aria-label={l("刷新转写模型", "Refresh models")} title={l("刷新转写模型", "Refresh models")} icon={<RefreshCw size={14} />} loading={loadingModels} disabled={running} onClick={onRefreshModels} />
                </div>
                {modeHint && <span className="text-[12px] leading-[18px]" style={{ color: theme.node.muted }}>{modeHint}</span>}
                {!isWebWorkspaceMode() && localWhisperConfigured === false && !model ? (
                    <Button size="sm" variant="link" className="self-start h-auto px-0 text-[12px]" onClick={() => navigateToSettings({ section: "general" })}>
                        {l("前往设置本地 Whisper 服务", "Configure local Whisper")}
                    </Button>
                ) : null}
            </div>
            <TimelineSubtitleStyles style={subtitleStyle} onChange={onChangeSubtitleStyle} />
            <div className="tl-auto-caption-actions">
                {status && (
                    <div role="status" className="flex flex-col gap-1">
                        <span>{status}</span>
                        {errorDetail ? (
                            <details className="text-[11px] leading-4" style={{ color: theme.node.muted }}>
                                <summary className="cursor-pointer select-none font-medium" style={{ color: theme.node.text }}>
                                    {l("查看详情", "Details")}
                                </summary>
                                <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-words rounded border px-2 py-1 font-mono text-[10.5px]" style={{ borderColor: theme.toolbar.border, background: theme.node.fill }}>
                                    {errorDetail}
                                </pre>
                            </details>
                        ) : null}
                    </div>
                )}
                <div className="flex items-center gap-2">
                    <Button
                        className="flex-1"
                        variant="primary"
                        loading={running}
                        disabled={targetsCount === 0 || loadingModels || localWhisperMissing}
                        onClick={onRun}
                    >
                        {running ? l("识别中…", "Transcribing…") : l("开始识别字幕", "Generate captions")}
                    </Button>
                    {running ? (
                        <Button size="sm" onClick={onCancel}>
                            {l("取消", "Cancel")}
                        </Button>
                    ) : null}
                </div>
            </div>
        </div>
    );

    return (
        <Popover
            trigger="click" open={open} arrow={false} destroyOnHidden
            placement="right"
            align={{ offset: [0, 0], overflow: { shiftX: true, shiftY: true, adjustX: true } }}
            zIndex={1120}
            styles={{
                container: {
                    padding: 0, overflow: "hidden",
                    background: theme.node.panel,
                    border: `1px solid ${theme.toolbar.border}`,
                    boxShadow: theme.node.hoverShadow,
                },
            }}
            content={content}
            onOpenChange={(nextOpen) => { onOpenChange(nextOpen); if (nextOpen) onOpen?.(); }}
        >
            <Button size="sm" className="timeline-edit-tool" aria-label={l("自动字幕", "Auto-captions")} aria-expanded={open} aria-busy={running}
                icon={running ? <LoaderCircle size={14} className="motion-safe:animate-spin" /> : <Captions size={14} />}>
                <span className="timeline-tool-label">{l("自动字幕", "Auto-captions")}</span>
            </Button>
        </Popover>
    );
}
