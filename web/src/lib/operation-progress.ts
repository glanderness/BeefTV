import { l } from "@/i18n";
import { formatBytes } from "@/lib/image-utils";

export type OperationPhase = "preparing" | "transferring" | "processing" | "done" | "error";
export type CanvasOperationTarget = { projectId: string; nodeId: string; taskId?: string };
export type OperationProgress = {
    id: string;
    title: string;
    detail: string;
    phase: OperationPhase;
    loadedBytes?: number;
    totalBytes?: number;
    bytesPerSecond?: number;
    completedFiles?: number;
    totalFiles?: number;
    startedAt: number;
    updatedAt: number;
    target?: CanvasOperationTarget;
};

export function canvasNodeOperation(entries: Record<string, OperationProgress>, projectId: string | undefined, nodeId: string, taskId?: string) {
    return Object.values(entries).reverse().find(item => {
        if (!item.target || item.phase === "done" || item.phase === "error") return false;
        if (item.target.projectId !== projectId) return false;
        return item.target.taskId ? item.target.taskId === taskId && item.target.nodeId === nodeId : item.target.projectId === projectId && item.target.nodeId === nodeId;
    });
}

const finite = (value: number | undefined) => value !== undefined && Number.isFinite(value) && value >= 0;
export const progressBytes = (value: number) => formatBytes(Math.max(0, value)) || "0 B";

export function progressDuration(seconds: number) {
    const value = Math.max(0, Math.ceil(seconds));
    if (value < 60) return l(value + " 秒", value + "s");
    const minutes = Math.floor(value / 60);
    return minutes < 60
        ? l(minutes + " 分 " + value % 60 + " 秒", minutes + "m " + value % 60 + "s")
        : l(Math.floor(minutes / 60) + " 小时 " + minutes % 60 + " 分", Math.floor(minutes / 60) + "h " + minutes % 60 + "m");
}

export function operationProgressView(progress: OperationProgress, now = Date.now()) {
    const transferring = progress.phase === "transferring";
    const loaded = finite(progress.loadedBytes) ? progress.loadedBytes! : undefined;
    const known = finite(progress.totalBytes) && progress.totalBytes! > 0;
    const fresh = now - progress.updatedAt < 3000;
    const speed = transferring && fresh && finite(progress.bytesPerSecond) ? progress.bytesPerSecond! : 0;
    const size = loaded === undefined ? known ? l("文件大小 ", "Size ") + progressBytes(progress.totalBytes!) : "" : progressBytes(loaded) + (known ? " / " + progressBytes(progress.totalBytes!) : "");
    const remaining = known && loaded !== undefined && loaded < progress.totalBytes! && speed > 0 && now - progress.startedAt >= 1500
        ? l("预计剩余 ", "ETA ") + progressDuration((progress.totalBytes! - loaded) / speed) : "";
    const completed = Math.min(progress.completedFiles || 0, progress.totalFiles || 0);
    const count = finite(progress.totalFiles) && progress.totalFiles! > 0
        ? l(`${completed} / ${progress.totalFiles} 个文件`, `${completed} / ${progress.totalFiles} files`) : "";
    return {
        percent: progress.phase === "done" ? 100 : transferring && known && loaded !== undefined ? Math.min(100, Math.floor(loaded / progress.totalBytes! * 100)) : null,
        size,
        speed: speed > 0 ? progressBytes(speed) + "/s" : "",
        timing: remaining || (progress.phase !== "done" && progress.phase !== "error" ? l("已用 ", "Elapsed ") + progressDuration((now - progress.startedAt) / 1000) : ""),
        count,
    };
}

/** A restarted request resets the rate; idle time must never look like a live speed. */
export function createTransferSampler(now = Date.now()) {
    let previous = { loaded: 0, at: now };
    let lastMovement = now;
    let lastLoaded = 0;
    let speed = 0;
    return (loaded: number, total?: number, at = Date.now()) => {
        loaded = finite(loaded) ? loaded : 0;
        if (loaded !== lastLoaded) lastMovement = at;
        lastLoaded = loaded;
        if (loaded < previous.loaded) {
            speed = 0;
            previous = { loaded, at };
        } else if (at - previous.at >= 300) {
            const measured = (loaded - previous.loaded) * 1000 / (at - previous.at);
            speed = speed > 0 ? speed * 0.35 + measured * 0.65 : measured;
            previous = { loaded, at };
        }
        if (at - lastMovement >= 3000) speed = 0;
        return { loadedBytes: finite(total) && total! > 0 ? Math.min(loaded, total!) : loaded, totalBytes: finite(total) ? total : undefined, bytesPerSecond: speed, updatedAt: at };
    };
}

export function normalizeReferenceProgressLabel(label?: string) {
    const trimmed = label?.trim() || "";
    switch (trimmed) {
        case "":
        case "reference":
            return l("参考素材", "reference");
        case "reference_image":
            return l("参考图片", "reference image");
        case "reference_video":
            return l("参考视频", "reference video");
        case "reference_audio":
            return l("参考音频", "reference audio");
        case "first_frame":
            return l("首帧参考图", "first frame");
        case "last_frame":
            return l("尾帧参考图", "last frame");
        case "middle_frame":
            return l("中间帧参考图", "middle frame");
        case "mask":
            return l("局部蒙版", "mask");
        case "source":
            return l("源素材", "source");
        case "edit_source":
            return l("编辑源图", "edit source");
        default:
            return trimmed;
    }
}

export function formatReferenceUploadProgressDetail(phase: string | undefined, label?: string) {
    const prefix = phase === "transferring" ? l("正在上传", "Uploading") : phase === "processing" ? l("正在确认", "Confirming") : l("正在准备", "Preparing");
    const resolved = normalizeReferenceProgressLabel(label);
    return l(/^[A-Za-z0-9]/.test(resolved) ? `${prefix} ${resolved}` : `${prefix}${resolved}`, `${prefix} ${resolved}`);
}
