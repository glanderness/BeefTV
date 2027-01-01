import { l } from "@/i18n";
import { resolveConnectedExplicitVideoFrames } from "./canvas/video-reference-mode";
import { isVideoReferenceMode, modelCapabilityConfigFor, videoLocksFrameRatio, videoOperationAllowsFourKRatios, videoReferencesForOperation, videoSupportsMiddleFrame, videoSupportsTaskTypeConstraints } from "./model-capabilities";
import { resolveVideoOperation } from "./model-selection";
import { seedanceSettingsConstraints, type SeedanceSettingsConstraints } from "./seedance-task-constraints";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

export type VideoSettingsConstraints = SeedanceSettingsConstraints & {
    ratioHelp?: string;
    disallowFourKRatios?: boolean;
};

export function videoSettingsConstraints(
    config: AiConfig,
    input: { imageCount?: number; videoCount?: number; audioCount?: number; characterCount?: number },
    metadata?: Pick<CanvasNodeMetadata, "videoEditOperation" | "videoStartFrameNodeId" | "videoEndFrameNodeId" | "videoMiddleFrameNodeId">,
): VideoSettingsConstraints {
    const imageCount = input.imageCount || 0;
    const videoCount = input.videoCount || 0;
    const audioCount = input.audioCount || 0;
    const first = metadata?.videoStartFrameNodeId;
    const last = metadata?.videoEndFrameNodeId;
    const hasExplicitFrame = Boolean(first || last || metadata?.videoMiddleFrameNodeId);
    const videoProfile = modelCapabilityConfigFor(config, config.model).video;
    if (!videoSupportsTaskTypeConstraints(videoProfile) && videoLocksFrameRatio(videoProfile)) {
        // Canvas submission resolves the operation before building the provider payload.
        const counts = { textCount: 0, imageCount, videoCount, audioCount, characterCount: 0 };
        const resolvedOperation = resolveVideoOperation(counts, metadata?.videoEditOperation, videoProfile, { hasExplicitFrame });
        const referenceMode = isVideoReferenceMode(videoProfile, counts, { ...metadata, videoEditOperation: resolvedOperation });
        if (referenceMode) return {};
        if (input.characterCount) {
            // A card can expand into several views and change the submission mode.
            const supportsReferenceVideo = Boolean(videoProfile?.operations.includes("reference_to_video"));
            const ratioHelp = first || last
                ? videoSupportsMiddleFrame(videoProfile)
                    ? l(
                        "首尾帧生成不能混用角色参考图；多素材参考生成可组合关键帧与角色参考图，使用所选比例。",
                        "Start/end frame mode cannot be mixed with character references; multi-asset reference mode can combine keyframes and character references using the selected ratio.",
                    )
                    : l(
                        "角色卡带参考图时，不能与指定的首尾帧同时使用。请移除角色卡，或取消首尾帧指定后再生成。",
                        "Character cards with reference images cannot be used together with pinned start/end frames. Remove the character card or unpin the frames first.",
                    )
                : !supportsReferenceVideo
                    ? l(
                        "角色卡带参考图时，视频比例由参考图决定；所选比例只在没有参考图时生效。",
                        "When a character card has reference images, the video ratio follows the reference image; the selected ratio only applies when no reference image is attached.",
                    )
                    : l(
                        "首尾帧生成时，比例随实际参考图；多素材参考生成使用所选比例。",
                        "Start/end frame mode follows the reference image ratio; multi-asset reference mode uses the selected ratio.",
                    );
            return { ratioHelp };
        }
        if (!imageCount) return {};
        const frame = last && !first ? l("尾帧", "end frame") : l("首帧", "start frame");
        const hasFourKRatios = Boolean(videoProfile?.controls?.fourKRatios?.length);
        return {
            ratioLabel: l(`随${frame}图片`, `Match ${frame}`),
            ratioHelp: l(
                `视频比例由${frame}图片决定。需要其他比例时，请先裁切或扩图，再生成视频。`,
                `Video ratio follows the ${frame} image. Crop or outpaint it first if you need another ratio.`,
            ),
            ...(hasFourKRatios ? { disallowFourKRatios: true } : {}),
        };
    }
    const counts = { textCount: 0, imageCount, videoCount, audioCount, characterCount: input.characterCount || 0 };
    const resolvedOperation = resolveVideoOperation(counts, metadata?.videoEditOperation, videoProfile, { hasExplicitFrame });
    const isFrameOperation = resolvedOperation === "image_to_video";
    const disallowFourKRatios = Boolean(videoProfile?.controls?.fourKRatios?.length) && !videoOperationAllowsFourKRatios(resolvedOperation);
    const lastFrameOnly = isFrameOperation && Boolean(last && !first);
    const constrained = seedanceSettingsConstraints(
        videoProfile,
        imageCount,
        videoCount,
        audioCount,
        resolvedOperation,
        isFrameOperation && Boolean(first || last),
    );
    if (constrained.ratioLabel === "随首帧") {
        const frame = lastFrameOnly ? l("尾帧", "end frame") : l("首帧", "start frame");
        const ratioLabel = l(`随${frame}`, `Match ${frame}`);
        if (videoProfile?.operations.includes("reference_to_video")) {
            const frameRefs = videoReferencesForOperation(videoProfile, "image_to_video");
            const modeLabel = lastFrameOnly
                ? l("尾帧", "end-frame")
                : Math.min(2, frameRefs.maxImages) >= 2
                  ? l("首尾帧", "start/end-frame")
                  : l("首帧", "start-frame");
            return {
                ...constrained,
                ratioLabel,
                ratioHelp: l(
                    `当前为${modeLabel}模式，比例由${frame}图片决定。如需自选比例，请切换为上方「全能参考」模式。`,
                    `Currently in ${modeLabel} mode; ratio follows the ${frame} image. Switch to Omni Reference above to pick a custom ratio.`,
                ),
                ...(disallowFourKRatios ? { disallowFourKRatios: true } : {}),
            };
        }
        return { ...constrained, ratioLabel, ...(disallowFourKRatios ? { disallowFourKRatios: true } : {}) };
    }
    if (constrained.ratioLabel === "随原视频") {
        return {
            ...constrained,
            ratioLabel: l("随原视频", "Match source"),
            ...(disallowFourKRatios ? { disallowFourKRatios: true } : {}),
        };
    }
    return disallowFourKRatios ? { ...constrained, disallowFourKRatios: true } : constrained;
}

/**
 * Resolves video settings constraints for a canvas node using the same effective
 * operation and connected frame filtering as the reference mode switcher and
 * generation executor, so default reference mode does not lock ratio to first frame.
 */
export function resolveCanvasVideoSettingsConstraints({
    config,
    node,
    input,
    preferredOperation,
    connectedImageNodeIds,
}: {
    config: AiConfig;
    node: Pick<CanvasNodeData, "metadata">;
    input?: { imageCount?: number; videoCount?: number; audioCount?: number; characterCount?: number };
    preferredOperation?: string;
    connectedImageNodeIds?: ReadonlySet<string> | readonly string[];
}): VideoSettingsConstraints {
    const metadata = node.metadata;
    const connectedFrames = resolveConnectedExplicitVideoFrames(metadata, connectedImageNodeIds);
    return videoSettingsConstraints(
        config,
        {
            imageCount: input?.imageCount,
            characterCount: input?.characterCount,
            videoCount: input?.videoCount,
            audioCount: input?.audioCount,
        },
        {
            videoEditOperation: (preferredOperation as CanvasNodeMetadata["videoEditOperation"]) ?? metadata?.videoEditOperation,
            ...connectedFrames,
        },
    );
}
