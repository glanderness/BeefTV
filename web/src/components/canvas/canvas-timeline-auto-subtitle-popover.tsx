import { Popover } from "@/components/ui/base/popover";
import { Captions, LoaderCircle, RefreshCw, X } from "lucide-react";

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
                <strong>自动识别字幕</strong>
                <button type="button" aria-label="关闭自动字幕" onClick={() => onOpenChange(false)}><X size={15} /></button>
            </div>
            <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                    <span className="font-medium" style={{ color: theme.node.text }}>识别范围</span>
                    <span className="tabular-nums" style={{ color: theme.node.muted }}>
                        {targetsCount > 0
                            ? (fromSelection ? `已选 ${targetsCount} 段音视频` : scope === "audio" ? `音频轨 ${targetsCount} 段` : scope === "video" ? `视频轨 ${targetsCount} 段` : `未静音 ${targetsCount} 段`)
                            : "无可识别音视频"}
                    </span>
                </div>
                {onScopeChange ? (
                    <SegmentedControl
                        size="sm"
                        block
                        aria-label="字幕识别范围"
                        disabled={running}
                        value={scope}
                        onChange={(value) => onScopeChange(value as AutoSubtitleScope)}
                        options={[
                            { label: "未静音", value: "all_unmuted" },
                            { label: "仅选中", value: "selected", disabled: !hasSelectedTargets },
                            { label: "仅音频", value: "audio", disabled: !hasAudioTargets },
                            { label: "仅视频", value: "video", disabled: !hasVideoTargets },
                        ]}
                    />
                ) : null}
                {hasOverlappingTargets ? (
                    <div className="text-[11px] leading-4" style={{ color: "var(--status-warning, #f59e0b)" }}>
                        当前范围包含时间重叠的音视频，建议切到「仅音频」或「仅选中」避免字幕重叠。
                    </div>
                ) : null}
                <div className="flex items-center gap-1.5">
                    <div className="min-w-0 flex-1">
                        <CanvasCatalogModelPicker
                            label="转写模型"
                            capability="audio"
                            preferenceKey="transcription"
                            value={model}
                            onChange={onModelChange}
                            disabled={running || loadingModels}
                            options={buildTranscriptionPickerOptions(models, localWhisperConfigured)}
                        />
                    </div>
                    <Button size="sm" variant="text" aria-label="刷新转写模型" title="刷新转写模型" icon={<RefreshCw size={14} />} loading={loadingModels} disabled={running} onClick={onRefreshModels} />
                </div>
                {modeHint && <span className="text-[12px] leading-[18px]" style={{ color: theme.node.muted }}>{modeHint}</span>}
                {!isWebWorkspaceMode() && localWhisperConfigured === false && !model ? (
                    <Button size="sm" variant="link" className="self-start h-auto px-0 text-[12px]" onClick={() => navigateToSettings({ section: "general" })}>
                        前往设置本地 Whisper 服务
                    </Button>
                ) : null}
            </div>
            <TimelineSubtitleStyles style={subtitleStyle} onChange={onChangeSubtitleStyle} />
            <div className="tl-auto-caption-actions">
                {status && <div role="status">{status}</div>}
                <div className="flex items-center gap-2">
                    <Button
                        className="flex-1"
                        variant="primary"
                        loading={running}
                        disabled={targetsCount === 0 || loadingModels || localWhisperMissing}
                        onClick={onRun}
                    >
                        {running ? "识别中…" : "开始识别字幕"}
                    </Button>
                    {running ? (
                        <Button size="sm" onClick={onCancel}>
                            取消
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
            <Button size="sm" className="timeline-edit-tool" aria-label="自动字幕" aria-expanded={open} aria-busy={running}
                icon={running ? <LoaderCircle size={14} className="motion-safe:animate-spin" /> : <Captions size={14} />}>
                <span className="timeline-tool-label">自动字幕</span>
            </Button>
        </Popover>
    );
}
