import type { CloudSyncCanvasItem } from "@/services/api/cloud-sync";

export type CloudSyncProjectGroup = {
    folderId: string;
    folderName: string;
    canvases: CloudSyncCanvasItem[];
    localCanvasIds: string[];
    cloudCanvasIds: string[];
    pushableCanvasIds: string[];
    pullableCanvasIds: string[];
    latestUpdatedAtMs: number;
};

export type CloudSyncCanvasGrouping = {
    projectGroups: CloudSyncProjectGroup[];
    ungrouped: CloudSyncCanvasItem[];
};

const naturalCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

function parseTimestampMs(raw?: string): number {
    if (!raw) return 0;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
}

function latestItemUpdatedAtMs(item: CloudSyncCanvasItem): number {
    return Math.max(parseTimestampMs(item.localUpdatedAt), parseTimestampMs(item.cloudUpdatedAt));
}

function compareCanvasTitleNatural(a: CloudSyncCanvasItem, b: CloudSyncCanvasItem): number {
    const titleA = a.title?.trim() || "未命名画布";
    const titleB = b.title?.trim() || "未命名画布";
    const cmp = naturalCollator.compare(titleA, titleB);
    if (cmp !== 0) return cmp;
    return a.canvasId.localeCompare(b.canvasId);
}

function isPushableCanvas(item: CloudSyncCanvasItem): boolean {
    return item.localExists && (item.syncState === "local_only" || item.syncState === "ahead" || item.syncState === "diverged");
}

function isPullableCanvas(item: CloudSyncCanvasItem): boolean {
    return item.cloudExists && (item.syncState === "cloud_only" || item.syncState === "behind" || item.syncState === "diverged");
}

export function groupCloudSyncCanvases(items: CloudSyncCanvasItem[]): CloudSyncCanvasGrouping {
    type Bucket = {
        folderId: string;
        folderName: string;
        folderNameUpdatedAtMs: number;
        canvases: CloudSyncCanvasItem[];
        latestUpdatedAtMs: number;
    };

    const buckets = new Map<string, Bucket>();
    const ungrouped: CloudSyncCanvasItem[] = [];

    for (const item of items) {
        const folderId = item.folderId?.trim() || "";
        if (!folderId) {
            ungrouped.push(item);
            continue;
        }
        const updatedAtMs = latestItemUpdatedAtMs(item);
        const folderName = item.folderName?.trim() || "";
        let bucket = buckets.get(folderId);
        if (!bucket) {
            bucket = {
                folderId,
                folderName,
                folderNameUpdatedAtMs: folderName ? updatedAtMs : -1,
                canvases: [],
                latestUpdatedAtMs: updatedAtMs,
            };
            buckets.set(folderId, bucket);
        } else {
            if (updatedAtMs > bucket.latestUpdatedAtMs) {
                bucket.latestUpdatedAtMs = updatedAtMs;
            }
            if (folderName && (!bucket.folderName || updatedAtMs > bucket.folderNameUpdatedAtMs)) {
                bucket.folderName = folderName;
                bucket.folderNameUpdatedAtMs = updatedAtMs;
            }
        }
        bucket.canvases.push(item);
    }

    const projectGroups: CloudSyncProjectGroup[] = Array.from(buckets.values()).map((bucket) => {
        const canvases = [...bucket.canvases].sort(compareCanvasTitleNatural);
        return {
            folderId: bucket.folderId,
            folderName: bucket.folderName || "未命名项目",
            canvases,
            localCanvasIds: canvases.filter((item) => item.localExists).map((item) => item.canvasId),
            cloudCanvasIds: canvases.filter((item) => item.cloudExists).map((item) => item.canvasId),
            pushableCanvasIds: canvases.filter(isPushableCanvas).map((item) => item.canvasId),
            pullableCanvasIds: canvases.filter(isPullableCanvas).map((item) => item.canvasId),
            latestUpdatedAtMs: bucket.latestUpdatedAtMs,
        };
    });

    projectGroups.sort((a, b) => {
        if (b.latestUpdatedAtMs !== a.latestUpdatedAtMs) {
            return b.latestUpdatedAtMs - a.latestUpdatedAtMs;
        }
        const nameCmp = naturalCollator.compare(a.folderName, b.folderName);
        if (nameCmp !== 0) return nameCmp;
        return a.folderId.localeCompare(b.folderId);
    });

    ungrouped.sort((a, b) => {
        const diff = latestItemUpdatedAtMs(b) - latestItemUpdatedAtMs(a);
        if (diff !== 0) return diff;
        return compareCanvasTitleNatural(a, b);
    });

    return { projectGroups, ungrouped };
}
