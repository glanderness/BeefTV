import { buildLibTVVideoPreviewUrl } from "@/lib/canvas/libtv-import";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { parseVideoBoolean } from "@/lib/video-generation-options";
import { ownedResourceStorageKey } from "@/services/api/resources";

export function inferVideoHasAudio(metadata: CanvasNodeData["metadata"]): boolean | undefined {
    if (metadata?.directorClayDraft === true || (metadata?.workflowKind === "reference_video" && metadata?.assetTags?.includes("导演台白膜"))) return false;
    if (typeof metadata?.hasAudio === "boolean") return metadata.hasAudio;
    return parseVideoBoolean(metadata?.generateAudio);
}

/**
 * Returns an image source that is safe to mount for a passive video preview.
 * The original video URL is deliberately never returned: callers must fall
 * back to a video icon instead of creating a decoder outside the active node.
 */
export function canvasNodeVideoPreviewUrl(node: CanvasNodeData) {
    if (node.type !== CanvasNodeType.Video) return "";
    const content = node.metadata?.content || "";
    const generatedPreview = node.metadata?.videoPreview?.content || "";
    if (generatedPreview && generatedPreview !== content) return generatedPreview;
    const explicitPreview = node.metadata?.previewContent || "";
    if (explicitPreview && explicitPreview !== content) return explicitPreview;
    return buildLibTVVideoPreviewUrl(content);
}

export function canvasNodeVideoPreviewStorageKey(node: CanvasNodeData) {
    if (node.type !== CanvasNodeType.Video) return "";
    const content = node.metadata?.content || "";
    const generatedPreview = node.metadata?.videoPreview?.content || "";
    if (generatedPreview && generatedPreview !== content) {
        return ownedResourceStorageKey(node.metadata?.videoPreview?.storageKey, generatedPreview);
    }
    return ownedResourceStorageKey(undefined, canvasNodeVideoPreviewUrl(node));
}

export function canvasVideoAssetPreviewUrl(videoUrl: string, coverUrl?: string) {
    const explicitCover = coverUrl?.trim() || "";
    if (explicitCover && explicitCover !== videoUrl) return explicitCover;
    return buildLibTVVideoPreviewUrl(videoUrl);
}
