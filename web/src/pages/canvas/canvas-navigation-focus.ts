import { isNodeHiddenByCollapsedFrame } from "@/lib/canvas/canvas-frame";
import { isHiddenBatchChild } from "@/lib/canvas/canvas-project-domain";
import { getCanvasNodesBounds, type CanvasViewportSize } from "@/lib/canvas/canvas-viewport";
import type { CanvasNodeData, ViewportTransform } from "@/types/canvas";
import type { AssistantComposerRequest } from "./canvas-assistant-director-actions";
import type { LaunchpadComposerRect } from "./launchpad-canvas-morph";

export type CanvasNavigationState = {
    openAssistant?: boolean;
    fromLaunchpad?: boolean;
    autoFollow?: boolean;
    focusNodeIds?: string[];
    launchpadSubmission?: Omit<AssistantComposerRequest, "id">;
    handoffSourceRect?: LaunchpadComposerRect;
};

function parseLaunchpadRect(raw: unknown): LaunchpadComposerRect | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const r = raw as Record<string, unknown>;
    const left = Number(r.left);
    const top = Number(r.top);
    const width = Number(r.width);
    const height = Number(r.height);
    if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return undefined;
    const borderRadius = Number(r.borderRadius);
    return {
        left,
        top,
        width,
        height,
        ...(Number.isFinite(borderRadius) && borderRadius > 0 ? { borderRadius } : {}),
    };
}

export function parseCanvasNavigationState(raw: unknown): CanvasNavigationState {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const record = raw as Record<string, unknown>;
    const focusNodeIds = Array.isArray(record.focusNodeIds)
        ? record.focusNodeIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        : undefined;
    const rawSub = record.launchpadSubmission;
    const launchpadSubmission =
        rawSub && typeof rawSub === "object" && !Array.isArray(rawSub)
            ? (rawSub as Omit<AssistantComposerRequest, "id">)
            : undefined;
    const handoffSourceRect = parseLaunchpadRect(record.handoffSourceRect);
    return {
        openAssistant: record.openAssistant === true,
        fromLaunchpad: record.fromLaunchpad === true,
        autoFollow: record.autoFollow === true,
        ...(focusNodeIds?.length ? { focusNodeIds } : {}),
        ...(launchpadSubmission ? { launchpadSubmission } : {}),
        ...(handoffSourceRect ? { handoffSourceRect } : {}),
    };
}

/**
 * 判断打开画布时是否应该自动 fitCanvasContent：
 * - 用户如果手动保存过非默认平移动作（x !== 0 || y !== 0 || k !== 1），尊重其原视口不跳；
 * - 若仍为初始默认视口（未设置或 {0,0,1}）或明确从 Launchpad 承接进入且存在节点，则按真实可用视口自动居中对齐全部内容。
 */
export function shouldAutoFitCanvasOnOpen(options: {
    savedViewport?: ViewportTransform | null;
    nodes: readonly CanvasNodeData[];
    viewportSize: CanvasViewportSize;
    fromLaunchpad?: boolean;
}): boolean {
    const visible = options.nodes.filter(
        (node) => !isHiddenBatchChild(node, options.nodes as CanvasNodeData[]) && !isNodeHiddenByCollapsedFrame(node, options.nodes as CanvasNodeData[]),
    );
    if (!visible.length) return false;
    const bounds = getCanvasNodesBounds(visible);
    if (!bounds) return false;
    const saved = options.savedViewport;
    const isDefaultSavedViewport = !saved || (Math.abs(saved.x) < 1e-6 && Math.abs(saved.y) < 1e-6 && Math.abs(saved.k - 1) < 1e-6);
    if (options.fromLaunchpad) return true;
    if (!isDefaultSavedViewport) return false;
    const { width, height } = options.viewportSize;
    if (width <= 0 || height <= 0) return false;
    // 默认 centered 视口会以 {x: width/2, y: height/2, k: 1} 定位；若节点越出可视安全区则自动缩放到居中全览。
    const cx = width / 2;
    const cy = height / 2;
    const margin = 32;
    return (
        bounds.left + cx < margin
        || bounds.right + cx > width - margin
        || bounds.top + cy < margin
        || bounds.bottom + cy > height - margin
    );
}
