import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { useEffect, useState, type ReactNode } from "react";
import { Progress } from "@/components/ui/base/progress";
import { Select } from "@/components/ui/base/select";
import { Tooltip } from "@/components/ui/base/tooltip";
import { Archive, Check, CheckCircle2, ChevronDown, Clapperboard, Download, FolderOutput, Info, LoaderCircle, Plus, Trash2, X } from "lucide-react";
import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { l, useI18n } from "@/i18n";
import { isBeefTVUSDMode } from "@/services/api/beeftv-connection";
import { getWebMediaQuota, type CloudMediaQuota } from "@/services/api/web-edition";
import type { TimelineDraftTarget } from "@/services/api/timeline-draft";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import type { TimelineExportResultBarState } from "./use-timeline-export-actions";

export type TimelineInlineFeedback = {
    tone: "info" | "success" | "warning" | "error";
    text: string;
};

function msToSec(ms: number): number {
    return Math.round(ms / 10) / 100;
}

function secToMs(sec: number): number {
    return Math.round(sec * 1000);
}

import type { CanvasTheme } from "@/lib/canvas-theme";
import {
    clampClipTransitionIn,
    effectiveClipSpeed,
    findAdjacentVisualNeighbors,
    maxAllowedTransitionDurationMs,
    requiredSourceDurationMs,
} from "@/lib/timeline/timeline-canonical-plan";
import { MIN_CLIP_DURATION_MS, formatTimelineTime, getTimelineClipTitle } from "@/lib/timeline/timeline-view";
import { isOverlayClip } from "@/lib/timeline/timeline-overlay";
import type { CanvasNodeData } from "@/types/canvas";
import type { TimelineClip, TimelineClipFitMode, TimelineProject, TimelineTransitionType } from "@/types/timeline";
import { TimelineOverlayControls } from "./canvas-timeline-overlay-layer";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Button } from "@/components/ui/base/buttons";
import { InputNumber } from "@/components/ui/base/input";

const SPEED_PRESETS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;
const DEFAULT_TRANSITION_MS = 500;

export type CanvasTimelineInspectorProps = {
    canSave?: boolean;
    theme: CanvasTheme;
    exporting: boolean;
    exportPercent: number;
    exportDetail: string;
    finalizingExport: boolean;
    saving: boolean;
    autoSaveStatus?: "idle" | "saving" | "saved" | "error";
    autoSaveError?: string | null;
    onRetryAutoSave?: () => void;
    audioOnlyTimeline?: boolean;
    hasRenderableMedia: boolean;
    durationMs?: number;
    selectedCount?: number;
    inlineFeedback?: TimelineInlineFeedback | null;
    onDismissFeedback?: () => void;
    onDeleteSelected?: () => void;
    onClearSelection?: () => void;
    onAbortExport: () => void;
    onExport: () => void;
    exportResult?: TimelineExportResultBarState;
    onExportArchive?: () => void;
    onExportJianyingDraft?: () => void;
    onExportCapCutDraft?: () => void;
    draftTargets?: TimelineDraftTarget[];
    onMenuOpenChange?: (open: boolean) => void;
    outputSettings: ReactNode;
    onSave?: () => void;
};

export function CanvasTimelineInspector({
    theme,
    exporting,
    exportPercent,
    exportDetail,
    finalizingExport,
    saving,
    autoSaveStatus = "saved",
    autoSaveError,
    onRetryAutoSave,
    audioOnlyTimeline = false,
    hasRenderableMedia,
    durationMs,
    selectedCount = 0,
    inlineFeedback,
    onDismissFeedback,
    onDeleteSelected,
    onClearSelection,
    onAbortExport,
    onExport,
    exportResult,
    onExportArchive,
    onExportJianyingDraft,
    onExportCapCutDraft,
    draftTargets,
    onMenuOpenChange,
    outputSettings,
}: CanvasTimelineInspectorProps) {
    useI18n();
    const webMode = isWebWorkspaceMode();
    const beefAccount = useOptionalBeefTVConnection();
    const isUSD = isBeefTVUSDMode(beefAccount?.connection);
    const [cloudQuota, setCloudQuota] = useState<CloudMediaQuota | null>(null);
    useEffect(() => {
        if (!webMode) return;
        const controller = new AbortController();
        void getWebMediaQuota(controller.signal)
            .then((res) => {
                if (!controller.signal.aborted) setCloudQuota(res.quota);
            })
            .catch(() => {});
        return () => controller.abort();
    }, [webMode]);
    const renderMinutes =
        hasRenderableMedia && typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0
            ? Math.max(0.1, durationMs / 60_000)
            : 0;
    const renderMinutesText = renderMinutes > 0 ? renderMinutes.toFixed(1) : "";
    const remainingMinutes = cloudQuota?.included_minutes_remaining ?? 0;
    const hasOverage = remainingMinutes > 0 && renderMinutes > remainingMinutes;
    const cnyStandardRate = cloudQuota?.pricing?.compose_standard_cny_per_min ?? 0;
    const estimatedCny =
        !isUSD && remainingMinutes <= 0 && cnyStandardRate > 0 && renderMinutes > 0
            ? (renderMinutes * cnyStandardRate).toFixed(2)
            : "";
    const durationSuffix = renderMinutesText ? l(` · 当前约 ${renderMinutesText} 分钟`, ` · ~${renderMinutesText} min`) : "";
    const cloudFooterText = cloudQuota
        ? remainingMinutes > 0
            ? hasOverage
                ? l(
                    `本月赠送云端渲染剩余 ${remainingMinutes.toFixed(1)} 分钟${durationSuffix}（超出部分按余额计费）`,
                    `Included cloud render: ${remainingMinutes.toFixed(1)} min left${durationSuffix} (overage billed from balance)`,
                )
                : l(
                    `本月赠送云端渲染剩余 ${remainingMinutes.toFixed(1)} 分钟${durationSuffix}`,
                    `Included cloud render: ${remainingMinutes.toFixed(1)} min left${durationSuffix}`,
                )
            : estimatedCny
                ? l(
                    `云端渲染按余额计费 · 预计约 ¥${estimatedCny}（约 ${renderMinutesText} 分钟）`,
                    `Cloud render billed from balance · Est. ¥${estimatedCny} (~${renderMinutesText} min)`,
                )
                : l(
                    `云端渲染按余额计费${durationSuffix}`,
                    `Cloud render billed from balance${durationSuffix}`,
                )
        : "";
    const cloudBillingSummary =
        cloudQuota && remainingMinutes > 0
            ? hasOverage
                ? l(
                    `云端渲染${renderMinutesText ? `（约 ${renderMinutesText} 分钟）` : ""}，优先扣赠送分钟数，超出部分按余额计费`,
                    `Cloud render${renderMinutesText ? ` (~${renderMinutesText} min)` : ""} — uses included minutes first, then balance`,
                )
                : l(
                    `云端渲染${renderMinutesText ? `（约 ${renderMinutesText} 分钟）` : ""}，优先扣赠送分钟数`,
                    `Cloud render${renderMinutesText ? ` (~${renderMinutesText} min)` : ""} — uses included minutes first`,
                )
            : estimatedCny
                ? l(
                    `云端渲染（约 ${renderMinutesText} 分钟，预计约 ¥${estimatedCny}），按余额计费`,
                    `Cloud render (~${renderMinutesText} min, est. ¥${estimatedCny}) — billed from balance`,
                )
                : l(
                    `云端渲染${renderMinutesText ? `（约 ${renderMinutesText} 分钟）` : ""}，按余额计费`,
                    `Cloud render${renderMinutesText ? ` (~${renderMinutesText} min)` : ""} — billed from balance`,
                );
    const cloudExportTooltip = webMode ? l(`${cloudBillingSummary}；预览与保存免费`, `${cloudBillingSummary}. Preview & Save are free.`) : "";
    const exportVideoSubtitle = webMode ? cloudBillingSummary : l("渲染当前时间线并保存视频成片", "Render timeline and save MP4");
    const isMultiSelected = selectedCount > 1;
    const isDarkTheme = theme.mode === "dark";
    const exportDisabled = saving || !hasRenderableMedia;
    const hasSecondaryExport = Boolean(
        onExportArchive || (!webMode && (onExportJianyingDraft || onExportCapCutDraft)),
    );
    const exportMenuItems: NonNullable<MenuProps["items"]> = [
        {
            key: "export-video",
            icon: <Clapperboard className="size-3.5" />,
            disabled: exportDisabled || exporting,
            label: (
                <div className="flex flex-col py-0.5">
                    <span>{l("导出成片（MP4）", "Export video (MP4)")}</span>
                    <span className="text-xs text-[var(--user-ink-muted)]">{exportVideoSubtitle}</span>
                </div>
            ),
            onClick: onExport,
        },
        ...(!webMode && onExportJianyingDraft ? [{
            key: "export-jianying-draft",
            icon: <FolderOutput className="size-3.5" />,
            disabled: exportDisabled || exporting,
            label: (
                <div className="flex flex-col py-0.5">
                    <span>{l("导出剪映专业版草稿", "Export Jianying draft")}</span>
                    <span className="text-xs text-[var(--user-ink-muted)]">
                        {draftTargets?.find((t) => t.app === "jianying")?.draftRootOk === false
                            ? l("未检测到默认草稿目录，请先打开一次软件", "Draft folder not found — open the app once first")
                            : l("写入本机剪映草稿目录，保留分轨与字幕继续精剪", "Save to local Jianying drafts with tracks & captions")}
                    </span>
                </div>
            ),
            onClick: onExportJianyingDraft,
        }] : []),
        ...(!webMode && onExportCapCutDraft ? [{
            key: "export-capcut-draft",
            icon: <FolderOutput className="size-3.5" />,
            disabled: exportDisabled || exporting,
            label: (
                <div className="flex flex-col py-0.5">
                    <span>{l("导出 CapCut 草稿", "Export CapCut draft")}</span>
                    <span className="text-xs text-[var(--user-ink-muted)]">
                        {draftTargets?.find((t) => t.app === "capcut")?.draftRootOk === false
                            ? l("未检测到默认草稿目录，请先打开一次软件", "Draft folder not found — open the app once first")
                            : l("写入本机 CapCut 草稿目录，拷贝素材离线可用", "Save to local CapCut drafts for offline editing")}
                    </span>
                </div>
            ),
            onClick: onExportCapCutDraft,
        }] : []),
        ...(onExportArchive ? [{
            key: "export-archive",
            icon: <Archive className="size-3.5" />,
            disabled: exportDisabled || exporting,
            label: (
                <div className="flex flex-col py-0.5">
                    <span>{l("导出剪辑工程（FCPXML ZIP）", "Export project (FCPXML ZIP)")}</span>
                    <span className="text-xs text-[var(--user-ink-muted)]">{l("打包 FCPXML 工程、素材与字幕为 ZIP，可导入达芬奇 / FCP / PR", "Bundle FCPXML, media & captions for DaVinci / FCP / Premiere")}</span>
                </div>
            ),
            onClick: onExportArchive,
        }] : []),
    ];
    const exportButton = (
        <Button size="sm" variant="primary" icon={<Clapperboard className="size-3.5" />} loading={exporting} disabled={exportDisabled} onClick={onExport} className="timeline-export-main">
            {l("导出成片", "Export")}
        </Button>
    );

    return (
        <>
            {exporting ? (
                <div className="timeline-inspector flex items-center gap-3 text-xs" style={{ borderColor: theme.toolbar.border, background: theme.toolbar.panel }}>
                    <div className="min-w-0 flex-1">
                        <Progress percent={exportPercent} size="small" format={() => exportDetail} />
                    </div>
                    <Button size="sm" disabled={finalizingExport} onClick={onAbortExport}>
                        {l("取消导出", "Cancel export")}
                    </Button>
                </div>
            ) : exportResult?.result ? (
                <div
                    role="status"
                    data-timeline-export-result="true"
                    data-timeline-inline-feedback="success"
                    className="timeline-inspector flex flex-wrap items-center gap-2 text-xs leading-[18px]"
                    style={{ borderColor: theme.toolbar.border, background: theme.toolbar.panel }}
                >
                    <CheckCircle2 className="size-4 shrink-0 text-emerald-500" aria-hidden="true" />
                    <span className="font-medium" style={{ color: theme.node.text }}>{exportResult.result.summary}</span>
                    <span aria-hidden="true" style={{ color: theme.node.muted }}>·</span>
                    <span className="min-w-0 truncate" style={{ color: theme.node.muted }}>{exportResult.result.fileName}</span>
                    <div className="ml-auto flex flex-wrap items-center gap-1.5">
                        <Button size="sm" icon={<Download className="size-3.5" />} loading={exportResult.redownloading} onClick={exportResult.onRedownload}>
                            {l("重新下载", "Re-download")}
                        </Button>
                        {exportResult.canAddToCanvas ? (
                            <Button
                                size="sm"
                                icon={exportResult.result.addedToCanvas ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}
                                loading={exportResult.addingToCanvas}
                                disabled={exportResult.result.addedToCanvas}
                                onClick={exportResult.onAddToCanvas}
                            >
                                {exportResult.result.addedToCanvas ? l("已添加到画布", "Added to Canvas") : l("添加到画布", "Add to Canvas")}
                            </Button>
                        ) : null}
                        <button
                            type="button"
                            aria-label={l("关闭导出结果", "Dismiss export result")}
                            className="inline-flex size-7 items-center justify-center rounded-md opacity-70 transition hover:opacity-100"
                            style={{ color: theme.node.muted }}
                            onClick={exportResult.onDismiss}
                        >
                            <X className="size-3.5" />
                        </button>
                    </div>
                </div>
            ) : null}

            {isMultiSelected ? (
                <div className="timeline-inspector flex flex-wrap items-center gap-2 text-xs leading-[18px]" style={{ borderColor: theme.toolbar.border, background: theme.toolbar.panel }}>
                    <span className="font-medium tabular-nums" style={{ color: theme.accent.primary }}>
                        {l(`已选中 ${selectedCount} 个片段`, `${selectedCount} clips selected`)}
                    </span>
                    <span style={{ color: theme.node.muted }}>{l("拖动任意选中片段可整体平移，按 Delete / Backspace 批量删除", "Drag any selected clip to move together, or press Delete / Backspace")}</span>
                    <div className="ml-auto flex flex-wrap items-center gap-1.5">
                        {onDeleteSelected ? (
                            <Button size="sm" danger icon={<Trash2 className="size-3.5" />} onClick={onDeleteSelected}>
                                {l("批量删除", "Delete selected")}
                            </Button>
                        ) : null}
                        {onClearSelection ? (
                            <Button size="sm" onClick={onClearSelection}>
                                {l("取消选中", "Clear selection")}
                            </Button>
                        ) : null}
                    </div>
                </div>
            ) : null}

            <div className="media-editor-footer flex flex-wrap items-center gap-3">
                {webMode && cloudQuota ? (
                    <span
                        className="inline-flex cursor-help items-center gap-1 text-xs leading-[18px] tabular-nums"
                        style={{ color: theme.node.muted }}
                        title={l(
                            "预览与保存免费。云端合成、转码与转写优先使用每月赠送分钟数；超额部分按标准费率从余额扣除（AI 生成另计）。",
                            "Preview & Save are free. Cloud rendering, transcoding, and transcription use included monthly minutes first; any extra usage is billed from your balance. AI generation is billed separately.",
                        )}
                    >
                        {cloudFooterText}
                        <Info className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                    </span>
                ) : null}
                {inlineFeedback ? (
                    <div
                        role={inlineFeedback.tone === "error" || inlineFeedback.tone === "warning" ? "alert" : "status"}
                        data-timeline-inline-feedback={inlineFeedback.tone}
                        title={inlineFeedback.text}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs leading-[18px]"
                        style={{
                            borderColor: inlineFeedback.tone === "error"
                                ? (isDarkTheme ? "rgba(248, 113, 113, 0.45)" : "rgba(185, 28, 28, 0.35)")
                                : inlineFeedback.tone === "warning"
                                    ? (isDarkTheme ? "rgba(252, 211, 77, 0.4)" : "rgba(146, 64, 14, 0.3)")
                                    : theme.toolbar.border,
                            background: inlineFeedback.tone === "error"
                                ? (isDarkTheme ? "rgba(239, 68, 68, 0.16)" : "rgba(220, 38, 38, 0.08)")
                                : inlineFeedback.tone === "warning"
                                    ? theme.accent.warningSoft
                                    : theme.node.fill,
                            color: inlineFeedback.tone === "error"
                                ? (isDarkTheme ? "#fca5a5" : "#b91c1c")
                                : inlineFeedback.tone === "warning"
                                    ? theme.accent.warningText
                                    : theme.node.text,
                        }}
                    >
                        <span className="break-words">{inlineFeedback.text}</span>
                        {onDismissFeedback ? (
                            <button
                                type="button"
                                aria-label={l("关闭提示", "Dismiss")}
                                className="shrink-0 opacity-70 transition hover:opacity-100"
                                onClick={onDismissFeedback}
                            >
                                <X className="size-3" />
                            </button>
                        ) : null}
                    </div>
                ) : null}
                <div
                    role={autoSaveStatus === "error" ? "alert" : "status"}
                    data-timeline-autosave-status={autoSaveStatus}
                    className="inline-flex min-w-0 items-center gap-1.5 text-xs leading-[18px]"
                    style={{
                        color: autoSaveStatus === "error"
                            ? (isDarkTheme ? "#fca5a5" : "#b91c1c")
                            : theme.node.muted,
                    }}
                    title={autoSaveError || l("修改会自动保存，原画布素材保持不变", "Changes save automatically. Source media on the canvas stays unchanged.")}
                >
                    {autoSaveStatus === "saving" || saving ? (
                        <>
                            <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
                            <span>{l("正在自动保存…", "Auto-saving…")}</span>
                        </>
                    ) : autoSaveStatus === "error" ? (
                        <>
                            <span>{l("自动保存失败", "Auto-save failed")}</span>
                            {onRetryAutoSave ? (
                                <button
                                    type="button"
                                    className="underline underline-offset-2 transition hover:opacity-80"
                                    onClick={onRetryAutoSave}
                                >
                                    {l("重试", "Retry")}
                                </button>
                            ) : null}
                        </>
                    ) : (
                        <>
                            <Check className="size-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
                            <span>{l("已自动保存 · 原画布素材不变", "Auto-saved · Source media unchanged")}</span>
                        </>
                    )}
                </div>
                {audioOnlyTimeline ? (
                    <span
                        data-timeline-audio-only-hint="true"
                        className="text-xs leading-[18px]"
                        style={{ color: theme.node.muted }}
                    >
                        {l("当前仅含音频轨；单段音频裁剪可直接在画布音频节点点「裁剪/分段」", "Audio-only timeline. For single-clip trims, use Trim / Split directly on the audio node.")}
                    </span>
                ) : null}
                <div className="timeline-actions ml-auto flex items-center gap-2">
                    {outputSettings}
                    {hasSecondaryExport ? (
                        <div className="timeline-export-split">
                            {webMode ? (
                                <Tooltip title={cloudExportTooltip}>{exportButton}</Tooltip>
                            ) : exportButton}
                            <Dropdown
                                trigger={["click"]}
                                placement="topRight"
                                disabled={exportDisabled || exporting}
                                onOpenChange={onMenuOpenChange}
                                align={{ overflow: { shiftX: true, adjustY: true } }}
                                menu={{ items: exportMenuItems, style: { maxWidth: "calc(100vw - 32px)", maxHeight: "70dvh", overflowY: "auto", whiteSpace: "normal" } }}
                            >
                                <Button
                                    size="sm"
                                    variant="primary"
                                    className="timeline-export-caret"
                                    aria-label={l("更多导出方式", "More export options")}
                                    aria-haspopup="menu"
                                    title={l("更多导出方式：可导出剪映 / CapCut 草稿或通用 FCPXML 工程包", "More export options: Jianying / CapCut drafts or FCPXML project")}
                                    icon={<ChevronDown className="size-3.5" />}
                                    disabled={exportDisabled || exporting}
                                />
                            </Dropdown>
                        </div>
                    ) : webMode ? (
                        <Tooltip title={cloudExportTooltip}>{exportButton}</Tooltip>
                    ) : exportButton}
                </div>
            </div>
        </>
    );
}

export function TimelineMediaProperties({
    draft, nodes, theme, selectedMediaClip, onUpdateSelectedMediaNumbers,
    onPreviewSelectedMediaNumbers, onCommitMediaNumberGesture, onSnapAndCrossfade, onToggleOverlay,
}: {
    draft: TimelineProject;
    nodes: CanvasNodeData[];
    theme: CanvasTheme;
    selectedMediaClip: TimelineClip;
    onUpdateSelectedMediaNumbers: (patch: Partial<TimelineClip>) => void;
    onPreviewSelectedMediaNumbers: (patch: Partial<TimelineClip>) => void;
    onCommitMediaNumberGesture: () => void;
    onSnapAndCrossfade: (clipId: string) => void;
    onToggleOverlay?: (clipId: string) => void;
}) {
    const trackLabel = (trackId: string) => draft.tracks.find((track) => track.id === trackId)?.label || trackId;
    const isImageClip = selectedMediaClip.kind === "image";
    const isVisualClip = selectedMediaClip.kind === "video" || selectedMediaClip.kind === "image";
    const isOverlay = isOverlayClip(selectedMediaClip, draft.tracks);
    const supportsAudioControls = !isOverlay && (selectedMediaClip.kind === "video" || selectedMediaClip.kind === "audio");
    const effectiveSpeed = isImageClip ? 1 : effectiveClipSpeed(selectedMediaClip.speed);

    const selectedMediaRightEdgeMs = selectedMediaClip.startMs + selectedMediaClip.durationMs;
    const selectedMediaMinStartMs = selectedMediaClip.sourceStartMs
        ? Math.max(0, selectedMediaClip.startMs - Math.floor(selectedMediaClip.sourceStartMs / effectiveSpeed))
        : 0;
    const selectedMediaMaxStartMs = isImageClip ? 3_600_000 : Math.max(selectedMediaMinStartMs, selectedMediaRightEdgeMs - MIN_CLIP_DURATION_MS);
    const selectedMediaSourceDurationMs = isImageClip ? undefined : selectedMediaClip.sourceDurationMs;
    const selectedMediaMaxDurationMs = selectedMediaSourceDurationMs !== undefined
        ? Math.max(MIN_CLIP_DURATION_MS, Math.floor(Math.max(0, selectedMediaSourceDurationMs - (selectedMediaClip.sourceStartMs || 0)) / effectiveSpeed))
        : 3_600_000;
    const volumePercent = Math.round((selectedMediaClip.volume ?? 1) * 100);
    const fadeInMs = Math.max(0, Math.min(3000, Math.round(selectedMediaClip.fadeInMs ?? 0)));
    const fadeOutMs = Math.max(0, Math.min(3000, Math.round(selectedMediaClip.fadeOutMs ?? 0)));

    const speedOptions = (SPEED_PRESETS as readonly number[]).some((preset) => Math.abs(preset - effectiveSpeed) < 1e-6)
        ? SPEED_PRESETS.map((preset) => ({ value: preset, label: `${preset}x` }))
        : [...SPEED_PRESETS, effectiveSpeed]
            .slice()
            .sort((a, b) => a - b)
            .map((preset) => ({ value: preset, label: `${Number(preset.toFixed(2))}x` }));

    const adjacentPrevVisual = isVisualClip
        ? findAdjacentVisualNeighbors(draft.clips, draft.tracks, selectedMediaClip.id, draft.output?.fps ?? 30).prev
        : null;
    const precedingGapVisual = isVisualClip && !adjacentPrevVisual
        ? draft.clips
            .filter(
                (other) =>
                    other.id !== selectedMediaClip.id
                    && other.trackId === selectedMediaClip.trackId
                    && (other.kind === "video" || other.kind === "image")
                    && other.startMs + other.durationMs < selectedMediaClip.startMs,
            )
            .sort((a, b) => (b.startMs + b.durationMs) - (a.startMs + a.durationMs))[0] ?? null
        : null;
    const hasPrecedingGapVisual = Boolean(precedingGapVisual);
    const canCrossfadeAfterSnap = Boolean(
        precedingGapVisual
        && maxAllowedTransitionDurationMs("crossfade", selectedMediaClip.durationMs, precedingGapVisual) >= MIN_CLIP_DURATION_MS,
    );

    const transitionType: "none" | TimelineTransitionType = selectedMediaClip.transitionIn?.type ?? "none";
    const maxCrossfadeMs = isVisualClip
        ? maxAllowedTransitionDurationMs("crossfade", selectedMediaClip.durationMs, adjacentPrevVisual)
        : 0;
    const maxDipMs = isVisualClip
        ? maxAllowedTransitionDurationMs("dip_to_black", selectedMediaClip.durationMs, adjacentPrevVisual)
        : 0;
    const maxTransitionMs = transitionType === "crossfade"
        ? maxCrossfadeMs
        : transitionType === "dip_to_black"
            ? maxDipMs
            : 0;
    const minTransitionInputMs = Math.min(MIN_CLIP_DURATION_MS, Math.max(1, maxTransitionMs));
    const transitionDurationMs = maxTransitionMs > 0
        ? Math.max(1, Math.min(maxTransitionMs, Math.round(selectedMediaClip.transitionIn?.durationMs ?? DEFAULT_TRANSITION_MS)))
        : 0;

    const handleChangeDuration = (value: number | null) => {
        const nextDurationMs = Math.max(MIN_CLIP_DURATION_MS, Math.min(selectedMediaMaxDurationMs, value ?? selectedMediaClip.durationMs));
        const patch: Partial<TimelineClip> = { durationMs: nextDurationMs };
        if (selectedMediaClip.transitionIn) {
            patch.transitionIn = clampClipTransitionIn(selectedMediaClip.transitionIn, nextDurationMs, adjacentPrevVisual);
        }
        onUpdateSelectedMediaNumbers(patch);
    };

    const handleChangeSpeed = (nextSpeed: number) => {
        if (!selectedMediaClip || !Number.isFinite(nextSpeed) || nextSpeed <= 0) return;
        const sourceSpan = requiredSourceDurationMs(selectedMediaClip.durationMs, effectiveSpeed);
        const maxSpan = selectedMediaSourceDurationMs !== undefined
            ? Math.max(MIN_CLIP_DURATION_MS, selectedMediaSourceDurationMs - (selectedMediaClip.sourceStartMs || 0))
            : sourceSpan;
        const clampedSpan = Math.min(sourceSpan, maxSpan);
        const nextDurationMs = Math.max(MIN_CLIP_DURATION_MS, Math.round(clampedSpan / nextSpeed));
        const patch: Partial<TimelineClip> = {
            speed: Math.abs(nextSpeed - 1) < 1e-6 ? undefined : nextSpeed,
            durationMs: nextDurationMs,
        };
        if (selectedMediaClip.transitionIn) {
            patch.transitionIn = clampClipTransitionIn(selectedMediaClip.transitionIn, nextDurationMs, adjacentPrevVisual);
        }
        onUpdateSelectedMediaNumbers(patch);
    };

    const handleChangeTransitionType = (nextType: "none" | TimelineTransitionType) => {
        if (nextType === "none") {
            onUpdateSelectedMediaNumbers({ transitionIn: undefined });
            return;
        }
        const limit = maxAllowedTransitionDurationMs(nextType, selectedMediaClip.durationMs, adjacentPrevVisual);
        if (limit < 1) {
            onUpdateSelectedMediaNumbers({ transitionIn: undefined });
            return;
        }
        const nextDur = Math.max(1, Math.min(limit, selectedMediaClip.transitionIn?.durationMs ?? DEFAULT_TRANSITION_MS));
        onUpdateSelectedMediaNumbers({ transitionIn: { type: nextType, durationMs: nextDur } });
    };

    const title = getTimelineClipTitle(selectedMediaClip, nodes) || trackLabel(selectedMediaClip.trackId);
    const start = selectedMediaClip.sourceStartMs ?? 0;
    return (
        <section className="timeline-properties thin-scrollbar" aria-label={l("片段属性", "Clip properties")}>
            <div className="timeline-property-title">
                <strong className="truncate" title={title}>{title}</strong>
                {supportsAudioControls && (
                    <span>{l("素材", "Source")} {formatTimelineTime(start)}–{formatTimelineTime(start + requiredSourceDurationMs(selectedMediaClip.durationMs, effectiveSpeed))}</span>
                )}
            </div>
            <div className="timeline-property-grid">
                <span className="timeline-property">
                    <span className="font-medium" style={{ color: theme.node.muted }}>{l("起点", "Start")}</span>
                    <InputNumber
                        size="sm"
                        min={msToSec(selectedMediaMinStartMs)}
                        max={msToSec(selectedMediaMaxStartMs)}
                        step={0.1}
                        precision={2}
                        suffix="s"
                        aria-label={l("片段起点", "Clip start")}
                        className="w-[82px]"
                        value={msToSec(selectedMediaClip.startMs)}
                        onChange={(value) => {
                            const nextMs = value === null ? selectedMediaClip.startMs : secToMs(value);
                            onUpdateSelectedMediaNumbers({ startMs: Math.max(selectedMediaMinStartMs, Math.min(selectedMediaMaxStartMs, nextMs)) });
                        }}
                    />
                </span>
                <span className="timeline-property">
                    <span className="font-medium" style={{ color: theme.node.muted }}>{l("时长", "Duration")}</span>
                    <InputNumber
                        size="sm"
                        min={msToSec(MIN_CLIP_DURATION_MS)}
                        max={msToSec(selectedMediaMaxDurationMs)}
                        step={0.1}
                        precision={2}
                        suffix="s"
                        aria-label={l("片段时长", "Clip duration")}
                        className="w-[82px]"
                        value={msToSec(selectedMediaClip.durationMs)}
                        onChange={(value) => handleChangeDuration(value === null ? null : secToMs(value))}
                    />
                </span>
                {supportsAudioControls ? (
                    <>
                        <span className="timeline-property">
                            <span className="font-medium" style={{ color: theme.node.muted }}>{l("倍速", "Speed")}</span>
                            <Select
                                size="small"
                                aria-label={l("片段倍速", "Clip speed")}
                                className="w-[70px]"
                                value={effectiveSpeed}
                                options={speedOptions}
                                onChange={handleChangeSpeed}
                            />
                        </span>
                        <span className="timeline-property timeline-volume">
                            <span className="font-medium" style={{ color: theme.node.muted }}>{l("音量", "Volume")}</span>
                            <input
                                type="range"
                                min={0}
                                max={200}
                                step={5}
                                aria-label={l("片段音量滑块", "Clip volume slider")}
                                className="h-4 w-16 cursor-pointer accent-[var(--color-primary)]"
                                value={volumePercent}
                                onChange={(event) => onPreviewSelectedMediaNumbers({ volume: Math.max(0, Math.min(2, Number(event.target.value) / 100)) })}
                                onPointerUp={() => onCommitMediaNumberGesture()}
                                onKeyUp={() => onCommitMediaNumberGesture()}
                                onBlur={() => onCommitMediaNumberGesture()}
                            />
                            <InputNumber
                                size="sm"
                                min={0}
                                max={200}
                                step={5}
                                aria-label={l("片段音量", "Clip volume")}
                                suffix="%"
                                className="w-[84px]"
                                value={volumePercent}
                                onChange={(val) => onUpdateSelectedMediaNumbers({ volume: Math.max(0, Math.min(2, (val ?? 100) / 100)) })}
                            />
                        </span>
                        <span className="timeline-property">
                            <span className="font-medium" style={{ color: theme.node.muted }}>{l("淡入", "Fade in")}</span>
                            <InputNumber
                                size="sm"
                                min={0}
                                max={3}
                                step={0.1}
                                precision={2}
                                aria-label={l("淡入时长", "Fade in duration")}
                                suffix="s"
                                className="w-[76px]"
                                value={msToSec(fadeInMs)}
                                onChange={(val) => onUpdateSelectedMediaNumbers({ fadeInMs: Math.max(0, Math.min(3000, secToMs(val ?? 0))) })}
                            />
                        </span>
                        <span className="timeline-property">
                            <span className="font-medium" style={{ color: theme.node.muted }}>{l("淡出", "Fade out")}</span>
                            <InputNumber
                                size="sm"
                                min={0}
                                max={3}
                                step={0.1}
                                precision={2}
                                aria-label={l("淡出时长", "Fade out duration")}
                                suffix="s"
                                className="w-[76px]"
                                value={msToSec(fadeOutMs)}
                                onChange={(val) => onUpdateSelectedMediaNumbers({ fadeOutMs: Math.max(0, Math.min(3000, secToMs(val ?? 0))) })}
                            />
                        </span>
                    </>
                ) : null}
                {isVisualClip ? (
                    <>
                        <TimelineOverlayControls
                            clip={selectedMediaClip}
                            isOverlay={isOverlay}
                            theme={theme}
                            outW={draft.output?.width || 1280}
                            outH={draft.output?.height || 720}
                            onToggleOverlay={onToggleOverlay ? () => onToggleOverlay(selectedMediaClip.id) : undefined}
                            onUpdateOverlay={(overlay) => onUpdateSelectedMediaNumbers({ overlay })}
                        />
                        <span className="timeline-property timeline-fit-mode">
                            <span className="shrink-0 whitespace-nowrap font-medium" style={{ color: theme.node.muted }}>{l("画面填充", "Fit")}</span>
                            <SegmentedControl<TimelineClipFitMode>
                                size="sm"
                                aria-label={l("画面填充", "Fit mode")}
                                value={selectedMediaClip.fitMode === "cover" ? "cover" : "contain"}
                                options={[
                                    { value: "contain", label: l("适应（留黑边）", "Fit") },
                                    { value: "cover", label: l("铺满（裁切）", "Fill (crop)") },
                                ]}
                                onChange={(val) => onUpdateSelectedMediaNumbers({ fitMode: val === "cover" ? "cover" : undefined })}
                            />
                        </span>
                        {!isOverlay ? (
                        <span className="timeline-property timeline-transition">
                        <span className="font-medium" style={{ color: theme.node.muted }}>{l("入场转场", "Transition")}</span>
                        <Select
                            size="small"
                            aria-label={l("入场转场", "Transition in")}
                            className="w-[96px]"
                            value={transitionType}
                            options={[
                                { value: "none", label: l("无", "None") },
                                {
                                    value: "crossfade",
                                    label: maxCrossfadeMs < MIN_CLIP_DURATION_MS ? l("叠化（需衔接）", "Crossfade (snap)") : l("叠化", "Crossfade"),
                                    disabled: maxCrossfadeMs < MIN_CLIP_DURATION_MS,
                                },
                                { value: "dip_to_black", label: l("黑场过渡", "Fade to black"), disabled: maxDipMs < 1 },
                            ]}
                            onChange={handleChangeTransitionType}
                        />
                        {transitionType !== "none" && maxTransitionMs > 0 ? (
                            <InputNumber
                                size="sm"
                                min={msToSec(minTransitionInputMs)}
                                max={msToSec(maxTransitionMs)}
                                step={0.1}
                                precision={2}
                                aria-label={l("转场时长", "Transition duration")}
                                suffix="s"
                                className="w-[76px]"
                                value={msToSec(transitionDurationMs)}
                                onChange={(val) => {
                                    const nextDur = Math.max(minTransitionInputMs, Math.min(maxTransitionMs, val === null ? DEFAULT_TRANSITION_MS : secToMs(val)));
                                    onUpdateSelectedMediaNumbers({ transitionIn: { type: transitionType, durationMs: nextDur } });
                                }}
                            />
                        ) : hasPrecedingGapVisual ? (
                            <button
                                type="button"
                                className="rounded px-1.5 py-0.5 text-xs font-medium transition hover:opacity-85"
                                style={{ background: theme.accent.primarySoft, color: theme.accent.primary }}
                                onClick={() => onSnapAndCrossfade(selectedMediaClip.id)}
                            >
                                {canCrossfadeAfterSnap ? l("贴紧前段以启用叠化", "Snap & crossfade") : l("贴紧前一片段", "Snap to previous")}
                            </button>
                        ) : null}
                    </span>
                        ) : null}
                    </>
                ) : null}
            </div>
        </section>
    );
}
