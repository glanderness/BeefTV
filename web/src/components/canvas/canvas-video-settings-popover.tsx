import type { ReactNode } from "react";

import { useI18n } from "@/i18n";
import { VideoSettingsPanel, videoResolutionLabel, videoSecondsLabel, videoSizeLabel } from "@/components/video-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { modelCapabilityConfigFor, resolveVideoDynamicRange, resolveVideoRatioValue, resolveVideoResolutionValue, resolveVideoScenePreset, standaloneVideoRatioOperation } from "@/lib/model-capabilities";
import { useRuntimeProtocolCatalogVersion } from "@/lib/model-protocols";
import { isVideoResolutionMatch, normalizeVideoGenerationCount } from "@/lib/video-generation-options";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import type { AiConfig } from "@/stores/use-config-store";
import type { VideoSettingsConstraints } from "@/lib/video-settings-constraints";

import { CanvasGenerationSettingsPopover, type CanvasSettingsPlacement } from "./canvas-generation-settings-portal";

type CanvasVideoSettingsPopoverProps = {
    children?: ReactNode;
    taskConstraints?: VideoSettingsConstraints;
    hasReferenceMedia?: boolean;
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    buttonClassName?: string;
    placement?: CanvasSettingsPlacement;
    summaryOverride?: string;
};

export function CanvasVideoSettingsPopover({ config, onConfigChange, buttonClassName, placement = "topLeft", summaryOverride, taskConstraints, hasReferenceMedia = false, children }: CanvasVideoSettingsPopoverProps) {
    const { l } = useI18n();
    useRuntimeProtocolCatalogVersion();
    const theme = canvasThemes[useActiveTheme()];
    const capabilityConfig = modelCapabilityConfigFor(config, config.model);
    const videoProfile = capabilityConfig.video;
    const resolutionSupported = Boolean(videoProfile?.resolutions.length);
    const sizeSupported = Boolean(videoProfile?.ratios.length);
    const resolution = videoProfile ? resolveVideoResolutionValue(videoProfile, config.vquality) : "";
    const allowFourKRatios = !taskConstraints?.disallowFourKRatios && !taskConstraints?.ratioLabel;
    const ratioOperation = standaloneVideoRatioOperation(hasReferenceMedia, Boolean(taskConstraints?.ratioLabel));
    const size = videoProfile ? resolveVideoRatioValue(videoProfile, config.size, { resolution, allowFourKRatios, operation: ratioOperation }) : "";
    const hdrActive = resolveVideoDynamicRange(videoProfile, resolution, config.videoDynamicRange) === "hdr";
    const draftActive = Boolean(videoProfile?.draft?.supported && config.videoDraft === "true" && (!resolution || isVideoResolutionMatch(resolution, "480p")));
    const webSearchActive = Boolean(videoProfile?.webSearch?.supported && config.videoWebSearch === "true" && !hasReferenceMedia);
    const scenePresetId = resolveVideoScenePreset(videoProfile, config.videoScenePreset);
    const activeScenePreset = scenePresetId !== "none" ? videoProfile?.scenePresets?.find((item) => item.id === scenePresetId) : undefined;
    const count = normalizeVideoGenerationCount(config.count);
    const resolutionText = resolutionSupported ? videoResolutionLabel(resolution) : "";
    const rawRatioLabel = taskConstraints?.ratioLabel;
    const normalizedRatioLabel = rawRatioLabel === "随原视频" ? l("随原视频", "Match source") : rawRatioLabel === "随首帧" ? l("随首帧", "Match start frame") : rawRatioLabel;
    const ratioPart = normalizedRatioLabel || (sizeSupported ? videoSizeLabel(size) : "");
    const durationPart = taskConstraints?.durationLocked ? l("随原视频时长", "Match source") : videoSecondsLabel(config.videoSeconds, videoProfile);
    const followsSourceTogether = (rawRatioLabel === "随原视频" || rawRatioLabel === "Match source") && Boolean(taskConstraints?.durationLocked);
    const summary = [
        ...(resolutionText ? [hdrActive ? `${resolutionText} HDR` : resolutionText] : hdrActive ? ["HDR"] : []),
        ...(draftActive ? [l("样片", "Draft")] : []),
        ...(webSearchActive ? [l("联网", "Web")] : []),
        ...(followsSourceTogether ? [l("随原视频（比例与时长）", "Match source (ratio & duration)")] : [...(ratioPart ? [ratioPart] : []), ...(durationPart ? [durationPart] : [])]),
        ...(activeScenePreset ? [activeScenePreset.shortLabel || activeScenePreset.label] : []),
        ...(count > 1 ? [l(`${count} 条`, `${count} clips`)] : []),
    ].join(" · ");
    const displaySummary = summaryOverride || summary;

    return (
        <CanvasGenerationSettingsPopover
            summary={displaySummary}
            theme={theme}
            placement={placement}
            buttonClassName={buttonClassName}
            triggerMaxWidth={240}
            panelClassName="canvas-video-settings-popover generation-settings-typography"
            nestedPopupSelector=".canvas-h3-option-popup"
        >
            <VideoSettingsPanel config={config} onConfigChange={onConfigChange} theme={theme} showTitle={false} className="space-y-3" taskConstraints={taskConstraints} hasReferenceMedia={hasReferenceMedia} />
            {children ? <div className="mt-3">{children}</div> : null}
        </CanvasGenerationSettingsPopover>
    );
}
