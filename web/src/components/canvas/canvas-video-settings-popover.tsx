import type { ReactNode } from "react";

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
    const ratioPart = taskConstraints?.ratioLabel || (sizeSupported ? videoSizeLabel(size) : "");
    const durationPart = taskConstraints?.durationLocked ? "随原视频时长" : videoSecondsLabel(config.videoSeconds, videoProfile);
    const followsSourceTogether = taskConstraints?.ratioLabel === "随原视频" && Boolean(taskConstraints?.durationLocked);
    const summary = [
        ...(resolutionText ? [hdrActive ? `${resolutionText} HDR` : resolutionText] : hdrActive ? ["HDR"] : []),
        ...(draftActive ? ["样片"] : []),
        ...(webSearchActive ? ["联网"] : []),
        ...(followsSourceTogether ? ["随原视频（比例与时长）"] : [...(ratioPart ? [ratioPart] : []), ...(durationPart ? [durationPart] : [])]),
        ...(activeScenePreset ? [activeScenePreset.shortLabel || activeScenePreset.label] : []),
        ...(count > 1 ? [`${count} 条`] : []),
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
