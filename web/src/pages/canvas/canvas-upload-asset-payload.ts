import type { InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import type { InsertableAsset } from "@/lib/canvas/asset-insert-payload";
import { entityAssetToInsertPayload } from "@/lib/entity-card";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { imageMetadata } from "@/lib/canvas/canvas-generation-task-sync";
import { mediaResultMetadata } from "@/lib/canvas/canvas-node-semantics";
import { fitNodeSize, MEDIA_NODE_MIN_SIZE, VIDEO_NODE_MAX_SIZE } from "@/lib/canvas/canvas-node-size";
import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { readImageMeta } from "@/lib/image-utils";
import { http } from "@/services/api/request";
import { resourceIdFromStorageKey } from "@/services/api/resources";
import { uploadImage } from "@/services/image-storage";
import { useAssetStore, type ImageAsset } from "@/stores/use-asset-store";
import { CanvasNodeType, type CanvasNodeData, type Position } from "@/types/canvas";

export const BATCH_UPLOAD_COLUMNS = 3;
export const BATCH_UPLOAD_COLUMN_GAP = 380;
export const BATCH_UPLOAD_ROW_GAP = 300;
export const BATCH_UPLOAD_NODE_GAP = 48;
const BATCH_IMAGE_NORMALIZED_WIDTH = 320;
const BATCH_IMAGE_MIN_HEIGHT = 120;
const BATCH_IMAGE_MAX_HEIGHT = 680;
const BATCH_LAYOUT_GAP = 40;

export function layoutUploadedBatchNodes(
    nodes: CanvasNodeData[],
    createdIds: string[],
    center: Position,
    options: { columns?: number; gap?: number } = {},
): CanvasNodeData[] {
    if (createdIds.length <= 1) return nodes;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const ordered = createdIds
        .map((id) => byId.get(id))
        .filter((node): node is CanvasNodeData => Boolean(node));
    if (ordered.length <= 1) return nodes;

    const columns = Math.max(1, options.columns ?? BATCH_UPLOAD_COLUMNS);
    const gap = Math.max(0, options.gap ?? BATCH_UPLOAD_NODE_GAP);
    const sizeOf = (node: CanvasNodeData) => ({
        width: node.width > 0 ? node.width : 360,
        height: node.height > 0 ? node.height : 240,
    });

    const rows: CanvasNodeData[][] = [];
    for (let i = 0; i < ordered.length; i += columns) {
        rows.push(ordered.slice(i, i + columns));
    }

    const rowHeights = rows.map((row) => Math.max(...row.map((node) => sizeOf(node).height)));
    const totalHeight = rowHeights.reduce((sum, h) => sum + h, 0) + (rows.length - 1) * gap;
    const nextPositions = new Map<string, Position>();
    let currentY = center.y - totalHeight / 2;

    rows.forEach((row, rowIndex) => {
        const rowHeight = rowHeights[rowIndex]!;
        const rowWidth = row.reduce((sum, node) => sum + sizeOf(node).width, 0) + (row.length - 1) * gap;
        let currentX = center.x - rowWidth / 2;
        for (const node of row) {
            const { width, height } = sizeOf(node);
            nextPositions.set(node.id, {
                x: Math.round(currentX),
                y: Math.round(currentY + (rowHeight - height) / 2),
            });
            currentX += width + gap;
        }
        currentY += rowHeight + gap;
    });

    return nodes.map((node) => {
        const pos = nextPositions.get(node.id);
        return pos ? { ...node, position: pos } : node;
    });
}

const NODE_STATUS_SUCCESS = "success" as const;

type BuildPayloadOptions = {
    uniformImageWidth?: number;
};

export function buildCanvasCharacterPayloadNode(
    payload: Extract<InsertAssetPayload, { kind: "character" }>,
    center: Position,
): CanvasNodeData {
    const width = 320;
    const height = 260;
    return {
        id: `character-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        type: CanvasNodeType.Text,
        title: payload.title,
        position: { x: center.x - width / 2, y: center.y - height / 2 },
        width,
        height,
        metadata: {
            workflowKind: "character",
            entityCategory: payload.entityCategory || "character",
            entityRepresentationCount: payload.representationCount,
            entityVersion: payload.entityVersion || 1,
            ...(payload.entityLocked ? { entityLocked: true } : {}),
            ...(payload.entityProjectExclusive ? { entityProjectExclusive: true } : {}),
            characterAssetId: payload.assetId,
            characterVersionId: payload.versionId,
            characterVersionPolicy: "current",
            characterName: payload.title,
            characterPrompt: payload.prompt,
            characterAliases: payload.aliases,
            characterDefinition: payload.definition,
            characterCoverUrl: payload.coverUrl,
            storageKey: payload.storageKey,
            characterVisualStatus: payload.visualStatus,
            characterVoiceStatus: payload.voiceStatus,
            characterVoiceName: payload.voiceName,
            characterVoiceProfile: payload.voiceProfile,
            characterVoiceInstructions: payload.voiceInstructions,
            status: NODE_STATUS_SUCCESS,
            fontSize: 14,
        },
    } satisfies CanvasNodeData;
}

const MENTION_ASSET_GAP_X = 48;
const MENTION_ASSET_GAP_Y = 28;
const MENTION_ASSET_PADDING = 24;

export function estimateMentionAssetNodeSize(asset: InsertableAsset): { width: number; height: number } {
    if (asset.kind === "entity") return { width: 320, height: 260 };
    if (asset.kind === "text") return { ...NODE_DEFAULT_SIZE[CanvasNodeType.Text] };
    if (asset.kind === "audio") return { ...NODE_DEFAULT_SIZE[CanvasNodeType.Audio] };
    if (asset.kind === "video") {
        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
        return fitNodeSize(asset.data.width || spec.width, asset.data.height || spec.height, VIDEO_NODE_MAX_SIZE.width, VIDEO_NODE_MAX_SIZE.height);
    }
    return fitNodeSize(asset.data.width || 512, asset.data.height || 512);
}

/** Find a collision-free top-left position to the left of `targetNode` for an auto-placed @ mention asset node. */
export function findMentionAssetNodePosition(
    targetNode: Pick<CanvasNodeData, "position" | "width" | "height">,
    size: { width: number; height: number },
    existingNodes: readonly Pick<CanvasNodeData, "position" | "width" | "height">[],
): Position {
    const x = Math.round(targetNode.position.x - size.width - MENTION_ASSET_GAP_X);
    let y = Math.round(targetNode.position.y);
    for (let attempt = 0; attempt < 60; attempt += 1) {
        const colliding = existingNodes.find((node) => {
            const nw = node.width > 0 ? node.width : 320;
            const nh = node.height > 0 ? node.height : 240;
            return (
                x - MENTION_ASSET_PADDING < node.position.x + nw &&
                x + size.width + MENTION_ASSET_PADDING > node.position.x &&
                y - MENTION_ASSET_PADDING < node.position.y + nh &&
                y + size.height + MENTION_ASSET_PADDING > node.position.y
            );
        });
        if (!colliding) break;
        const nh = colliding.height > 0 ? colliding.height : 240;
        y = Math.max(y + 40, Math.round(colliding.position.y + nh + MENTION_ASSET_GAP_Y));
    }
    return { x, y };
}

/** Synchronously materialize a personal-library asset as a ready-to-connect canvas node at `topLeft`. */
export function buildSyncCanvasAssetNode(asset: InsertableAsset, topLeft: Position): CanvasNodeData {
    const size = estimateMentionAssetNodeSize(asset);
    if (asset.kind === "entity") {
        const node = buildCanvasCharacterPayloadNode(entityAssetToInsertPayload(asset), {
            x: topLeft.x + size.width / 2,
            y: topLeft.y + size.height / 2,
        });
        return { ...node, position: topLeft };
    }
    if (asset.kind === "text") {
        const created = createCanvasNode(
            CanvasNodeType.Text,
            { x: topLeft.x + size.width / 2, y: topLeft.y + size.height / 2 },
            { content: asset.data.content, status: NODE_STATUS_SUCCESS, assetId: asset.id },
        );
        return {
            ...created,
            position: topLeft,
            title: asset.title.trim() || asset.data.content.slice(0, 32) || "Assistant Text",
        };
    }
    if (asset.kind === "audio") {
        return {
            id: `audio-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            type: CanvasNodeType.Audio,
            title: asset.title,
            position: topLeft,
            width: size.width,
            height: size.height,
            metadata: mediaResultMetadata("library", {
                content: asset.data.url,
                storageKey: asset.data.storageKey,
                durationMs: asset.data.durationMs,
                bytes: asset.data.bytes,
                mimeType: asset.data.mimeType || "audio/mpeg",
                assetId: asset.id,
                status: NODE_STATUS_SUCCESS,
            }),
        } satisfies CanvasNodeData;
    }
    if (asset.kind === "video") {
        return {
            id: `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            type: CanvasNodeType.Video,
            title: asset.title,
            position: topLeft,
            width: size.width,
            height: size.height,
            metadata: mediaResultMetadata("library", {
                content: asset.data.url,
                storageKey: asset.data.storageKey,
                status: NODE_STATUS_SUCCESS,
                naturalWidth: asset.data.width,
                naturalHeight: asset.data.height,
                durationMs: asset.data.durationMs,
                hasAudio: asset.data.hasAudio,
                bytes: asset.data.bytes,
                mimeType: asset.data.mimeType || "video/mp4",
                assetId: asset.id,
            }),
        } satisfies CanvasNodeData;
    }
    const width = asset.data.width || size.width;
    const height = asset.data.height || size.height;
    const metadata = asset.data.storageKey
        ? imageMetadata({
              url: asset.data.dataUrl,
              storageKey: asset.data.storageKey,
              width,
              height,
              bytes: asset.data.bytes || 0,
              mimeType: asset.data.mimeType || "image/png",
          })
        : {
              content: asset.data.dataUrl,
              status: NODE_STATUS_SUCCESS,
              naturalWidth: asset.data.width,
              naturalHeight: asset.data.height,
              bytes: asset.data.bytes,
              mimeType: asset.data.mimeType,
          };
    return {
        id: `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        type: CanvasNodeType.Image,
        title: asset.title.slice(0, 32) || "Generated Image",
        position: topLeft,
        width: size.width,
        height: size.height,
        metadata: mediaResultMetadata("library", {
            ...metadata,
            prompt: asset.title,
            assetId: asset.id,
        }),
    } satisfies CanvasNodeData;
}

type UploadObstacle = Pick<CanvasNodeData, "position" | "width" | "height">;

// Find the closest free edge along each axis. Stepping by the full grid width
// would move a wide batch several screens away even for a small obstruction.
function nearestBatchOrigin(center: Position, width: number, height: number, obstacles: UploadObstacle[]) {
    const x = center.x - width / 2;
    const y = center.y - height / 2;
    const horizontal: [number, number][] = [];
    const vertical: [number, number][] = [];
    for (const node of obstacles) {
        const left = node.position.x - width - BATCH_LAYOUT_GAP;
        const right = node.position.x + node.width + BATCH_LAYOUT_GAP;
        const top = node.position.y - height - BATCH_LAYOUT_GAP;
        const bottom = node.position.y + node.height + BATCH_LAYOUT_GAP;
        if (y > top && y < bottom) horizontal.push([left, right]);
        if (x > left && x < right) vertical.push([top, bottom]);
    }
    function nearest(value: number, ranges: [number, number][]) {
        let start = Infinity;
        let end = -Infinity;
        for (const [low, high] of ranges.sort((a, b) => a[0] - b[0])) {
            if (low >= end) {
                if (end > value) break;
                start = low;
            }
            end = Math.max(end, high);
        }
        if (value <= start || value >= end) return value;
        return value - start < end - value ? start : end;
    }
    const freeX = nearest(x, horizontal);
    const freeY = nearest(y, vertical);
    return Math.abs(freeX - x) < Math.abs(freeY - y) ? { x: freeX, y } : { x, y: freeY };
}

// Reserve the whole batch once. Unlike individual collision checks, this keeps
// files together even if the drop point is in the middle of a crowded canvas.
export function createPastedMediaLayout(
    center: Position,
    types: CanvasNodeType[],
    obstacles: UploadObstacle[],
) {
    const columns = types.length <= 3 ? types.length : Math.ceil(Math.sqrt(types.length));
    const gap = BATCH_LAYOUT_GAP;
    const sizes = types.map(type => type === CanvasNodeType.Text || type === CanvasNodeType.Audio
        ? NODE_DEFAULT_SIZE[type] : VIDEO_NODE_MAX_SIZE);
    const cellWidth = Math.max(...sizes.map(size => size.width));
    const cellHeight = Math.max(...sizes.map(size => size.height));
    const width = columns * (cellWidth + gap) - gap;
    const height = Math.ceil(types.length / columns) * (cellHeight + gap) - gap;
    const area = { position: nearestBatchOrigin(center, width, height, obstacles), width, height };
    const left = area.position.x;
    let top = area.position.y;
    const row: Pick<CanvasNodeData, "id" | "width" | "height">[] = [];

    function place(node: Pick<CanvasNodeData, "id" | "width" | "height">) {
        // Upload is sequential. A video's final dimensions replace its placeholder
        // in the current row before the next file is placed.
        if (row.at(-1)?.id === node.id) row.pop();
        if (row.length === columns) {
            top += Math.max(...row.map(item => item.height)) + gap;
            row.length = 0;
        }
        const x = row.reduce((x, item) => x + item.width + gap, left);
        const scale = Math.min(1, cellWidth / node.width, cellHeight / node.height);
        const minScale = Math.min(1, Math.max(MEDIA_NODE_MIN_SIZE.width / Math.max(node.width, 1), MEDIA_NODE_MIN_SIZE.height / Math.max(node.height, 1)));
        const clampedScale = Math.max(scale, Math.min(minScale, cellWidth / node.width, cellHeight / node.height));
        const size = { width: Math.min(cellWidth, Math.max(1, node.width * clampedScale)), height: Math.min(cellHeight, Math.max(1, node.height * clampedScale)) };
        row.push({ id: node.id, ...size });
        return { position: { x, y: top }, ...size };
    }
    return { area, place };
}

export async function buildCanvasAssetPayloadNode(payload: InsertAssetPayload, center: Position, options: BuildPayloadOptions = {}): Promise<CanvasNodeData> {
    if (payload.kind === "character") {
        return buildCanvasCharacterPayloadNode(payload, center);
    }
    if (payload.kind === "text") {
        return {
            ...createCanvasNode(CanvasNodeType.Text, center, {
                content: payload.content,
                status: NODE_STATUS_SUCCESS,
                assetId: payload.assetId,
            }),
            title: payload.content.slice(0, 32) || "Assistant Text",
        };
    }
    if (payload.kind === "audio") {
        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
        const id = `audio-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        return {
            id,
            type: CanvasNodeType.Audio,
            title: payload.title,
            position: { x: center.x - spec.width / 2, y: center.y - spec.height / 2 },
            width: spec.width,
            height: spec.height,
            metadata: mediaResultMetadata("library", {
                content: payload.url,
                storageKey: payload.storageKey,
                durationMs: payload.durationMs,
                bytes: payload.bytes,
                mimeType: payload.mimeType || "audio/mpeg",
                assetId: payload.assetId,
                ...(payload.providerAsset ? { providerAsset: payload.providerAsset } : {}),
                status: NODE_STATUS_SUCCESS,
            }),
        } satisfies CanvasNodeData;
    }
    if (payload.kind === "video") {
        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
        const size = fitNodeSize(payload.width || spec.width, payload.height || spec.height, VIDEO_NODE_MAX_SIZE.width, VIDEO_NODE_MAX_SIZE.height);
        const id = `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        return {
            id,
            type: CanvasNodeType.Video,
            title: payload.title,
            position: { x: center.x - size.width / 2, y: center.y - size.height / 2 },
            width: size.width,
            height: size.height,
            metadata: mediaResultMetadata("library", {
                content: payload.url,
                storageKey: payload.storageKey,
                status: NODE_STATUS_SUCCESS,
                naturalWidth: payload.width,
                naturalHeight: payload.height,
                durationMs: payload.durationMs,
                hasAudio: payload.hasAudio,
                bytes: payload.bytes,
                mimeType: payload.mimeType || "video/mp4",
                assetId: payload.assetId,
                ...(payload.providerAsset ? { providerAsset: payload.providerAsset } : {}),
            }),
        } satisfies CanvasNodeData;
    }
    const uploadedFreshResource = !payload.url && !payload.storageKey && !payload.providerAsset;
    const storedImage = payload.url || payload.providerAsset
        ? { url: payload.url || "", storageKey: undefined, width: payload.width || 512, height: payload.height || 512, bytes: payload.bytes || 0, mimeType: payload.mimeType || "image/png" }
        : payload.storageKey
            ? { url: payload.dataUrl, storageKey: payload.storageKey, width: payload.width || 1, height: payload.height || 1, bytes: payload.bytes || 0, mimeType: payload.mimeType || "image/png" }
            : await uploadImage(payload.dataUrl);
    const meta = !payload.storageKey && storedImage.url && (!payload.width || !payload.height)
        ? await readImageMeta(storedImage.url).catch(() => storedImage)
        : storedImage;
    let resolvedAssetId = payload.assetId;
    if (uploadedFreshResource && resourceIdFromStorageKey(storedImage.storageKey)) {
        const existingAsset = resolvedAssetId
            ? useAssetStore.getState().assets.find((item): item is ImageAsset => item.kind === "image" && item.id === resolvedAssetId)
            : undefined;
        if (existingAsset && resolvedAssetId) {
            await http.put(`/assets/${encodeURIComponent(resolvedAssetId)}`, {
                asset: {
                    ...existingAsset,
                    coverUrl: storedImage.url,
                    data: { ...existingAsset.data, dataUrl: storedImage.url, storageKey: storedImage.storageKey },
                    updatedAt: new Date().toISOString(),
                },
            });
            useAssetStore.getState().updateAsset(resolvedAssetId, {
                coverUrl: storedImage.url,
                data: { ...existingAsset.data, dataUrl: storedImage.url, storageKey: storedImage.storageKey },
            });
        } else {
            resolvedAssetId = undefined;
        }
    }
    const size = options.uniformImageWidth
        ? normalizeBatchImageNodeSize(meta.width, meta.height, options.uniformImageWidth)
        : fitNodeSize(meta.width, meta.height);
    const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const metadata = storedImage.storageKey
        ? imageMetadata({ ...storedImage, storageKey: storedImage.storageKey, width: meta.width, height: meta.height })
        : { content: storedImage.url, status: NODE_STATUS_SUCCESS, naturalWidth: meta.width, naturalHeight: meta.height, bytes: storedImage.bytes, mimeType: storedImage.mimeType };
    return {
        id,
        type: CanvasNodeType.Image,
        title: payload.title.slice(0, 32) || "Generated Image",
        position: { x: center.x - size.width / 2, y: center.y - size.height / 2 },
        width: size.width,
        height: size.height,
        metadata: mediaResultMetadata("library", {
            ...metadata,
            prompt: payload.title,
            assetId: resolvedAssetId,
            ...(options.uniformImageWidth ? { manualSize: true } : {}),
            ...(payload.providerAsset ? { providerAsset: payload.providerAsset } : {}),
        }),
    } satisfies CanvasNodeData;
}

function normalizeBatchImageNodeSize(naturalWidth: number, naturalHeight: number, targetWidth: number) {
    if (!naturalWidth || !naturalHeight || naturalWidth <= 0 || naturalHeight <= 0) {
        return { width: targetWidth, height: Math.round((targetWidth * 3) / 4) };
    }
    const aspect = naturalHeight / naturalWidth;
    // 批量插图始终锁定统一显示宽度（320px），高度按比例缩放并夹紧在 [120, 680]，
    // 既保证 9:16（320×569）、16:9（320×180）、2:3（320×480）及超宽全景图宽度完全一致，也不会超出 380px 列距导致重叠。
    const width = targetWidth;
    const height = Math.max(BATCH_IMAGE_MIN_HEIGHT, Math.min(BATCH_IMAGE_MAX_HEIGHT, Math.round(width * aspect)));
    return { width, height };
}

export async function buildCanvasAssetPayloadNodes(payloads: InsertAssetPayload[], origin: Position): Promise<CanvasNodeData[]> {
    const imageCount = payloads.filter((item) => item.kind === "image").length;
    const uniformImageWidth = imageCount >= 2 ? BATCH_IMAGE_NORMALIZED_WIDTH : undefined;
    const built = await Promise.all(
        payloads.map((payload, index) =>
            buildCanvasAssetPayloadNode(
                payload,
                {
                    x: origin.x + (index % BATCH_UPLOAD_COLUMNS) * BATCH_UPLOAD_COLUMN_GAP,
                    y: origin.y + Math.floor(index / BATCH_UPLOAD_COLUMNS) * BATCH_UPLOAD_ROW_GAP,
                },
                { uniformImageWidth },
            ),
        ),
    );
    if (!uniformImageWidth || built.length <= BATCH_UPLOAD_COLUMNS) return built;
    // Align rows without overlapping tall portrait images in batch inserts.
    let currentY = origin.y;
    for (let rowStart = 0; rowStart < built.length; rowStart += BATCH_UPLOAD_COLUMNS) {
        const rowNodes = built.slice(rowStart, rowStart + BATCH_UPLOAD_COLUMNS);
        const rowHeight = Math.max(...rowNodes.map((node) => node.height));
        rowNodes.forEach((node, colIndex) => {
            node.position = {
                x: origin.x + colIndex * BATCH_UPLOAD_COLUMN_GAP - node.width / 2,
                y: currentY - node.height / 2 + rowHeight / 2,
            };
        });
        currentY += rowHeight + BATCH_LAYOUT_GAP;
    }
    return built;
}
