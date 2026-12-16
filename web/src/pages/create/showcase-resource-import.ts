import { resourceFileUrl, resourceStorageKey, type RemoteResource } from "@/services/api/resources";
import { importShowcaseMediaResource } from "@/services/api/showcase";
import type { CanvasNodeData } from "@/types/canvas";
import {
    resolveShowcaseSourceVideoUrl,
    shouldSeedShowcaseReferenceVideo,
    type CreateShowcaseCase,
    type ShowcaseStarterAsset,
} from "./create-showcase-cases";
import { buildShowcaseReferenceNode, buildShowcaseStarterAssetNode } from "./showcase-canvas-seed";

export type ShowcaseResourceImporter = (
    url: string,
    kind: "image" | "video" | "audio" | "file",
    meta?: { idempotencyKey?: string },
) => Promise<RemoteResource>;

function applyImportedResourceToNode(node: CanvasNodeData, resource: RemoteResource): CanvasNodeData {
    const storageKey = resourceStorageKey(resource.id);
    const content = resourceFileUrl(resource.id);
    const meta = node.metadata ?? {};
    return {
        ...node,
        metadata: {
            ...meta,
            content,
            storageKey,
            ...(!meta.videoPreview && typeof meta.previewContent === "string"
                ? { previewContent: content }
                : {}),
            ...(resource.mimeType ? { mimeType: resource.mimeType } : {}),
            ...(typeof resource.size === "number" && resource.size > 0 ? { bytes: resource.size } : {}),
            ...(typeof resource.width === "number" && resource.width > 0 ? { naturalWidth: resource.width } : {}),
            ...(typeof resource.height === "number" && resource.height > 0 ? { naturalHeight: resource.height } : {}),
            ...(typeof resource.durationMs === "number" && resource.durationMs > 0
                ? { duration: Number((resource.durationMs / 1000).toFixed(2)) }
                : {}),
            ...(meta.videoPreview
                ? {
                    videoPreview: {
                        ...meta.videoPreview,
                        sourceKey: storageKey,
                    },
                }
                : {}),
        },
    };
}

async function seedAndImportNode(
    url: string,
    kind: "image" | "video" | "audio",
    node: CanvasNodeData,
    idempotencyKey: string,
    importer: ShowcaseResourceImporter,
): Promise<CanvasNodeData> {
    if (!url || !/^https?:\/\//i.test(url)) {
        return node;
    }
    try {
        const resource = await importer(url, kind, { idempotencyKey });
        if (resource?.id) {
            return applyImportedResourceToNode(node, resource);
        }
    } catch {
        // 离线或远端拉取失败时不阻塞新建画布，回退使用原始 URL 展示。
    }
    return node;
}

/**
 * 仅对显式需要预置原片或起始参考素材的案例创建画布左侧节点，
 * 并通过 `/api/beeftv/showcase/import-media` 导入当前本地资源库，让 Agent 可直接检测、分离音轨或引用。
 */
export async function prepareShowcaseSeedNodes(
    item?: CreateShowcaseCase | null,
    importer: ShowcaseResourceImporter = importShowcaseMediaResource,
): Promise<CanvasNodeData[]> {
    if (!item) return [];
    const tasks: Array<Promise<CanvasNodeData>> = [];

    const seedReferenceVideo = shouldSeedShowcaseReferenceVideo(item);
    if (seedReferenceVideo) {
        const refUrl = resolveShowcaseSourceVideoUrl(item);
        const refNode = buildShowcaseReferenceNode(item);
        tasks.push(seedAndImportNode(refUrl, "video", refNode, `showcase-ref:${item.id}`, importer));
    }

    const starters: readonly ShowcaseStarterAsset[] = item.starterAssets ?? [];
    const starterSlotOffset = seedReferenceVideo ? 1 : 0;
    starters.forEach((asset, index) => {
        const node = buildShowcaseStarterAssetNode(item, asset, index, starterSlotOffset);
        tasks.push(
            seedAndImportNode(asset.url, asset.kind, node, `showcase-starter:${item.id}:${index}`, importer),
        );
    });

    if (tasks.length === 0) return [];
    return Promise.all(tasks);
}
