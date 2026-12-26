import type { DesktopRuntimeBinding, DesktopStorageUsage, DesktopAutoDownloadSettings, DepthComponentState, ReferenceStorageConfig } from "@/services/desktop-runtime";
import type { StorageCleanupPreview, StorageCleanupCategoryKey } from "@/services/api/storage-cleanup";

// Local Vite only. The flag is scoped to this page load, never persisted or
// attached to window.go. Reload without the flag to return to the real backend.
export function storagePreviewMode(url: URL) {
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return null;
    const mode = url.searchParams.get("desktopPreview");
    return mode === "1" || mode === "unavailable" ? mode : null;
}

export function createStoragePreview(mode: "1" | "unavailable") {
    const gb = 1024 ** 3;
    let usage: DesktopStorageUsage = { dataDir: "/Demo/BeefTV", usedBytes: 7 * gb, freeBytes: 360 * gb };
    const defaultDirectory = "/Demo/Downloads/BeefTV";
    const defaults = { directory: defaultDirectory, defaultDirectory, available: true };
    let downloads: DesktopAutoDownloadSettings = { ...defaults, available: mode !== "unavailable" };
    const emptyReference: ReferenceStorageConfig = {
        enabled: false, endpoint: "", bucket: "", region: "auto", accessKeyId: "", publicBaseURL: "", hasSecret: false,
    };
    let reference: ReferenceStorageConfig = { ...emptyReference };
    const ready = mode === "1";
    let depth: DepthComponentState = {
        status: ready ? "ready" : "not_installed", variant: "cpu", dataDir: "/Demo/Components",
        downloadBytes: gb, downloadedBytes: ready ? gb : 0, requiredBytes: 2 * gb, freeBytes: usage.freeBytes,
    };
    const binding: DesktopRuntimeBinding = {
        StorageSettings: async () => usage,
        ChooseStorageDirectory: async () => usage.dataDir === "/Demo/BeefTV" ? "/Demo/NewWorkspace" : "/Demo/BeefTV",
        MigrateStorage: async (dataDir) => {
            usage = { ...usage, dataDir, previousDir: usage.dataDir, previousBytes: usage.usedBytes };
            return usage;
        },
        CleanupPreviousStorage: async () => {
            usage = { ...usage, previousDir: undefined, previousBytes: undefined };
            return usage;
        },
        AutoDownloadSettings: async () => downloads,
        ChooseAutoDownloadDirectory: async () => {
            const directory = "/Demo/Exports";
            downloads = { ...defaults, directory, customDirectory: directory };
            return downloads;
        },
        ResetAutoDownloadDirectory: async () => {
            downloads = defaults;
            return downloads;
        },
        OpenAutoDownloadDirectory: async () => {},
        ReferenceStorageSettings: async () => reference,
        SaveReferenceStorage: async ({ secretAccessKey, ...config }) => {
            if (
                !config.enabled &&
                !config.endpoint.trim() &&
                !config.bucket.trim() &&
                !config.accessKeyId.trim() &&
                !config.publicBaseURL.trim() &&
                !secretAccessKey.trim()
            ) {
                reference = { ...emptyReference };
                return reference;
            }
            reference = { ...config, hasSecret: Boolean(secretAccessKey || reference.hasSecret) };
            return reference;
        },
        ClearReferenceStorage: async () => {
            reference = { ...emptyReference };
            return reference;
        },
        TestReferenceStorage: async () => {},
        DepthComponentStatus: async () => {
            if (depth.status === "downloading") {
                const downloadedBytes = Math.min(depth.downloadBytes, depth.downloadedBytes + gb / 4);
                depth = { ...depth, downloadedBytes, status: downloadedBytes === gb ? "ready" : "downloading" };
            }
            return depth;
        },
        DownloadDepthComponents: async () => {
            depth = { ...depth, status: "downloading" };
            return depth;
        },
        PauseDepthComponentDownload: async () => {
            depth = { ...depth, status: "paused" };
            return depth;
        },
    };
    let categories: StorageCleanupPreview["categories"] = [
        { key: "regenerable_caches", label: "可重建缓存", description: "预览和缩略图缓存", fileCount: 12, bytes: gb / 4, defaultSelected: true },
        { key: "stale_exports", label: "旧版工程包", description: "已过期的导出文件", fileCount: 2, bytes: gb / 8, defaultSelected: false },
    ];
    const scan = async (): Promise<StorageCleanupPreview> => ({
        totalWorkspaceBytes: usage.usedBytes, diskFreeBytes: usage.freeBytes,
        reclaimableBytes: categories.reduce((sum, item) => sum + item.bytes, 0),
        activeTransferBlocked: false, protectionWindowMinutes: 30, autoGcWindowHours: 24,
        scannedAt: new Date().toISOString(), categories,
    });
    const clean = async (keys: StorageCleanupCategoryKey[]) => {
        const selected = categories.filter(item => keys.includes(item.key));
        const freedBytes = selected.reduce((sum, item) => sum + item.bytes, 0);
        const removedFiles = selected.reduce((sum, item) => sum + item.fileCount, 0);
        categories = categories.map(item => keys.includes(item.key) ? { ...item, bytes: 0, fileCount: 0 } : item);
        usage = { ...usage, usedBytes: usage.usedBytes - freedBytes, freeBytes: usage.freeBytes + freedBytes };
        return { freedBytes, removedFiles, skippedFiles: 0, remaining: await scan() };
    };
    return { binding, scan, clean };
}
