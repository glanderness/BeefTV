import React, { useMemo } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";
import { STORYBOARD_HEADER_HEIGHT, STORYBOARD_ROW_HEIGHT, storyboardTableHeight } from "@/lib/canvas/canvas-storyboard-layout";
import { batchReferenceHandleY } from "@/lib/canvas/canvas-batch-table";
import type { CanvasConnection, CanvasDisplayConnection, CanvasNodeData, ConnectionHandle, Position } from "@/types/canvas";
import { canvasNodeDragGeometry, type CanvasNodeDragPreview } from "@/lib/canvas/canvas-live-viewport";
import "./canvas-connections.css";

export const ConnectionPath = React.memo(function ConnectionPath({
    connection,
    from,
    to,
    fromScrollTop = 0,
    toScrollTop = 0,
    viewportScale = 1,
    active,
    spotlight = false,
    visualMode = "full",
    hideVisual = false,
    onSelect,
    onContextMenu,
}: {
    connection: CanvasConnection;
    from: CanvasNodeData;
    to: CanvasNodeData;
    fromScrollTop?: number;
    toScrollTop?: number;
    viewportScale?: number;
    active: boolean;
    spotlight?: boolean;
    visualMode?: "full" | "hover-only";
    hideVisual?: boolean;
    onSelect: (connectionId: string) => void;
    onContextMenu?: (event: ReactMouseEvent<SVGPathElement>, connectionId: string) => void;
}) {
    const theme = canvasThemes[useActiveTheme()];
    const { pathD, startX, startY, endX, endY } = useMemo(
        () => canvasConnectionPath(connection, from, to, fromScrollTop, toScrollTop),
        [connection, from, to, fromScrollTop, toScrollTop],
    );
    // Avoid `vector-effect="non-scaling-stroke"` inside the GPU-transformed world layer:
    // Chromium invalidates cached paint across the transformed layer when non-scaling
    // strokes are present. Scale strokes in world coordinates from committed zoom instead.
    const invScale = 1 / Math.max(viewportScale, 0.05);
    const emphasized = active && !spotlight;
    // The public read-only LibTV overview uses hairline, low-contrast graph
    // wires at 10% zoom. Keep the fixture's wires visually faithful without
    // changing the normal interactive connection treatment.
    const denseReadonlyWire = connection.id.startsWith("libtv-dense-");
    // Hover-only paths stay mounted so crossing a wire never rebuilds SVG
    // filters/gradients or invalidates the live-drag geometry.
    const showVisual = !hideVisual;
    const showEmphasis = !hideVisual && emphasized && !denseReadonlyWire;
    const gradientId = `canvas-flow-${connection.id.replace(/[^a-zA-Z0-9_-]/g, "")}`;

    return (
        <g
            data-canvas-connection-id={connection.id}
            data-connection-visual-mode={visualMode}
            data-connection-active={active ? "true" : undefined}
            data-connection-spotlight={spotlight ? "true" : undefined}
            data-connection-dense={denseReadonlyWire ? "true" : undefined}
            style={{
                "--connection-hover-color": theme.accent.primary,
                "--connection-hover-width": `${2.8 * invScale}px`,
                "--connection-flow-offset": String(-44 * invScale),
                "--connection-comet-offset": String(-134 * invScale),
            } as React.CSSProperties}
        >
            {showEmphasis ? <defs>
                <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1={startX} y1={startY} x2={endX} y2={endY}>
                    <stop offset="0%" stopColor={theme.node.muted} stopOpacity={0.18} />
                    <stop offset="48%" stopColor={theme.accent.primary} stopOpacity={0.58} />
                    <stop offset="100%" stopColor={theme.accent.primary} stopOpacity={0.34} />
                </linearGradient>
                {/* 流光头部的软化渐变：两端透明、中间亮，避免短划线看起来是硬色块 */}
                <linearGradient id={`${gradientId}-comet`} x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor={theme.accent.primary} stopOpacity={0} />
                    <stop offset="45%" stopColor={theme.accent.primary} stopOpacity={0.95} />
                    <stop offset="100%" stopColor={theme.accent.primary} stopOpacity={0} />
                </linearGradient>
            </defs> : null}
            {/* 纯矢量半透明外晕：不使用 SVG/CSS blur filter，避免大画布缩放时分配数百 MB GPU 模糊纹理。 */}
            {showEmphasis ? <path
                d={pathD}
                stroke={theme.accent.primary}
                strokeWidth={7 * invScale}
                strokeOpacity={0.14}
                fill="none"
                strokeLinecap="round"
                style={{ pointerEvents: "none" }}
            /> : null}
            <path
                data-connection-id={connection.id}
                data-connection-active={active ? "true" : "false"}
                d={pathD}
                stroke="transparent"
                strokeWidth={16 * invScale}
                fill="none"
                style={{ cursor: "pointer", pointerEvents: "stroke" }}
                onClick={(event) => {
                    event.stopPropagation();
                    onSelect(connection.id);
                }}
                onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onContextMenu?.(event, connection.id);
                }}
            />
            {showVisual ? <path
                d={pathD}
                stroke={theme.node.muted}
                strokeWidth={(denseReadonlyWire ? 0.75 : emphasized ? 5 : 2.5) * invScale}
                strokeOpacity={denseReadonlyWire ? 0.12 : emphasized ? 0.18 : 0.1}
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={denseReadonlyWire ? `${2 * invScale} ${12 * invScale}` : undefined}
                style={{ pointerEvents: "none" }}
            /> : null}
            {/* 主线 */}
            {showVisual ? <path
                className="canvas-connection-line"
                d={pathD}
                stroke={spotlight || emphasized ? theme.accent.primary : theme.node.muted}
                strokeWidth={(denseReadonlyWire ? 0.75 : spotlight ? 1.8 : emphasized ? 2.8 : 1.5) * invScale}
                strokeOpacity={denseReadonlyWire ? 0.16 : spotlight ? 0.52 : emphasized ? 0.95 : 0.62}
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={denseReadonlyWire ? `${2 * invScale} ${12 * invScale}` : undefined}
                style={{ pointerEvents: "none" }}
            /> : null}
            {showVisual ? <>
                <circle cx={startX} cy={startY} r={(denseReadonlyWire ? 0.35 : spotlight ? 2.5 : emphasized ? 3.5 : 2) * invScale} fill={spotlight || emphasized ? theme.accent.primary : theme.node.muted} fillOpacity={denseReadonlyWire ? 0.12 : spotlight ? 0.56 : emphasized ? 0.9 : 0.56} style={{ pointerEvents: "none" }} />
                <circle cx={endX} cy={endY} r={(denseReadonlyWire ? 0.35 : spotlight ? 2.5 : emphasized ? 3.5 : 2) * invScale} fill={spotlight || emphasized ? theme.accent.primary : theme.node.muted} fillOpacity={denseReadonlyWire ? 0.12 : spotlight ? 0.56 : emphasized ? 0.9 : 0.56} style={{ pointerEvents: "none" }} />
            </> : null}
            {showVisual && emphasized ? <path
                className="canvas-connection-flow"
                d={pathD}
                stroke={`url(#${gradientId})`}
                strokeWidth={2.2 * invScale}
                strokeOpacity="0.84"
                strokeDasharray={`${18 * invScale} ${26 * invScale}`}
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ pointerEvents: "none" }}
            /> : null}
            {/* 流光：一小段高亮沿路径跑。周期与虚线流动刻意不同（2.1s vs 1.25s），
                两者错拍才像有光在走；同频会锁成一条整体平移的虚线。 */}
            {showEmphasis ? <path
                className="canvas-connection-comet"
                d={pathD}
                stroke={`url(#${gradientId}-comet)`}
                strokeWidth={2.6 * invScale}
                strokeDasharray={`${16 * invScale} ${118 * invScale}`}
                fill="none"
                strokeLinecap="round"
                style={{ pointerEvents: "none" }}
            /> : null}
        </g>
    );
});

export type CanvasConnectionCurve = {
    startX: number;
    startY: number;
    cp1X: number;
    cp1Y: number;
    cp2X: number;
    cp2Y: number;
    endX: number;
    endY: number;
    customPathD?: string;
};

export function canvasConnectionCurve(
    connection: CanvasConnection,
    from: CanvasNodeData,
    to: CanvasNodeData,
    fromScrollTop = 0,
    toScrollTop = 0,
): CanvasConnectionCurve {
    if (connection.pathD) {
        const startX = from.position.x + from.width;
        const startY = from.position.y + from.height / 2;
        const endX = to.position.x;
        const endY = to.position.y + to.height / 2;
        return { startX, startY, cp1X: startX, cp1Y: startY, cp2X: endX, cp2Y: endY, endX, endY, customPathD: connection.pathD };
    }
    const startX = from.position.x + from.width;
    const startY = connectionHandleY(from, connection.fromHandleId, fromScrollTop);
    const endX = to.position.x;
    const endY = connectionHandleY(to, connection.toHandleId, toScrollTop);
    const dx = Math.abs(endX - startX);
    const curvature = Math.max(dx * 0.5, 50);
    return { startX, startY, cp1X: startX + curvature, cp1Y: startY, cp2X: endX - curvature, cp2Y: endY, endX, endY };
}

export function canvasConnectionPath(connection: CanvasConnection, from: CanvasNodeData, to: CanvasNodeData, fromScrollTop = 0, toScrollTop = 0) {
    const curve = canvasConnectionCurve(connection, from, to, fromScrollTop, toScrollTop);
    if (curve.customPathD) {
        return { pathD: curve.customPathD, startX: curve.startX, startY: curve.startY, endX: curve.endX, endY: curve.endY };
    }
    return {
        pathD: `M ${curve.startX} ${curve.startY} C ${curve.cp1X} ${curve.cp1Y}, ${curve.cp2X} ${curve.cp2Y}, ${curve.endX} ${curve.endY}`,
        startX: curve.startX,
        startY: curve.startY,
        endX: curve.endX,
        endY: curve.endY,
    };
}

function pointToSegmentDistanceSq(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
    const abx = bx - ax;
    const aby = by - ay;
    const lenSq = abx * abx + aby * aby;
    if (lenSq <= 1e-6) {
        const dx = px - ax;
        const dy = py - ay;
        return dx * dx + dy * dy;
    }
    const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
    const dx = px - (ax + abx * t);
    const dy = py - (ay + aby * t);
    return dx * dx + dy * dy;
}

/**
 * Pure-math cubic bezier hit test for Canvas 2D connections with fast AABB rejection.
 * Iterates from topmost to bottommost rendered edge and returns the first hit within tolerance.
 */
export function hitTestCanvasConnection(
    worldX: number,
    worldY: number,
    connections: readonly CanvasDisplayConnection[],
    toleranceWorld: number,
    scriptScrollTopById: Record<string, number> = {},
    dragPreview: CanvasNodeDragPreview | null = null,
): CanvasDisplayConnection | null {
    const maxDistSq = toleranceWorld * toleranceWorld;
    for (let index = connections.length - 1; index >= 0; index -= 1) {
        const item = connections[index];
        if (item.connection.pathD) continue;
        const movedFrom = dragPreview ? canvasNodeDragGeometry(item.from, dragPreview) : item.from;
        const movedTo = dragPreview ? canvasNodeDragGeometry(item.to, dragPreview) : item.to;
        const curve = canvasConnectionCurve(
            item.connection,
            movedFrom,
            movedTo,
            scriptScrollTopById[item.from.id] || 0,
            scriptScrollTopById[item.to.id] || 0,
        );
        const minX = Math.min(curve.startX, curve.cp1X, curve.cp2X, curve.endX) - toleranceWorld;
        const maxX = Math.max(curve.startX, curve.cp1X, curve.cp2X, curve.endX) + toleranceWorld;
        if (worldX < minX || worldX > maxX) continue;
        const minY = Math.min(curve.startY, curve.cp1Y, curve.cp2Y, curve.endY) - toleranceWorld;
        const maxY = Math.max(curve.startY, curve.cp1Y, curve.cp2Y, curve.endY) + toleranceWorld;
        if (worldY < minY || worldY > maxY) continue;

        const controlLen =
            Math.hypot(curve.cp1X - curve.startX, curve.cp1Y - curve.startY) +
            Math.hypot(curve.cp2X - curve.cp1X, curve.cp2Y - curve.cp1Y) +
            Math.hypot(curve.endX - curve.cp2X, curve.endY - curve.cp2Y);
        const steps = Math.min(48, Math.max(16, Math.ceil(controlLen / 80)));
        let prevX = curve.startX;
        let prevY = curve.startY;
        for (let step = 1; step <= steps; step += 1) {
            const t = step / steps;
            const mt = 1 - t;
            const mt2 = mt * mt;
            const t2 = t * t;
            const nextX = mt2 * mt * curve.startX + 3 * mt2 * t * curve.cp1X + 3 * mt * t2 * curve.cp2X + t2 * t * curve.endX;
            const nextY = mt2 * mt * curve.startY + 3 * mt2 * t * curve.cp1Y + 3 * mt * t2 * curve.cp2Y + t2 * t * curve.endY;
            if (pointToSegmentDistanceSq(worldX, worldY, prevX, prevY, nextX, nextY) <= maxDistSq) {
                return item;
            }
            prevX = nextX;
            prevY = nextY;
        }
    }
    return null;
}

export function activeConnectionPath(node: CanvasNodeData | undefined, handle: ConnectionHandle, mouseWorld: Position, target?: CanvasNodeData, nodeScrollTop = 0) {
    if (!node) return "";
    const startX = handle.handleType === "source" ? node.position.x + node.width : mouseWorld.x;
    const startY = handle.handleType === "source" ? connectionHandleY(node, handle.handleId, nodeScrollTop) : mouseWorld.y;
    const endX = handle.handleType === "source" ? mouseWorld.x : node.position.x;
    const endY = handle.handleType === "source" ? mouseWorld.y : connectionHandleY(node, handle.handleId, nodeScrollTop);
    const snappedStartX = handle.handleType === "target" && target ? target.position.x + target.width : startX;
    const snappedStartY = handle.handleType === "target" && target ? connectionHandleY(target) : startY;
    const snappedEndX = handle.handleType === "source" && target ? target.position.x : endX;
    const snappedEndY = handle.handleType === "source" && target ? connectionHandleY(target) : endY;
    const distance = Math.abs(snappedEndX - snappedStartX);
    return `M ${snappedStartX} ${snappedStartY} C ${snappedStartX + distance * 0.5} ${snappedStartY}, ${snappedEndX - distance * 0.5} ${snappedEndY}, ${snappedEndX} ${snappedEndY}`;
}

/**
 * 连线在节点上的接入 Y。
 *
 * 单端口的一侧（左右各一个出入口，除分镜脚本外都是）**永远取边的正中**：
 * 之前按鼠标落点比例取 Y，多条线接同一个端口就会沿着边散开，视觉上像节点有很多端口。
 * 真正的多端口只存在于分镜脚本的 `row:` 句柄；普通节点始终连接到边缘
 * 垂直中心，避免同一个节点因鼠标落点产生漂移的“伪端口”。
 */
export function connectionHandleY(node: CanvasNodeData, handleId?: string, scrollTop = 0) {
    const batchY = batchReferenceHandleY(node, handleId);
    if (batchY !== undefined) return batchY;
    if (handleId === "storyboard:context") return node.position.y + node.height - (node.metadata?.storyboardComposerHeight || 104) / 2;
    if (!handleId?.startsWith("row:")) return node.position.y + node.height / 2;
    const rowId = handleId.slice(4);
    const index = (node.metadata?.storyboard?.rows || []).findIndex((row) => row.id === rowId);
    if (index < 0) return node.position.y + node.height / 2;
    const tableHeight = storyboardTableHeight(node.height, node.metadata?.storyboardComposerHeight);
    const localY = Math.min(Math.max(index * STORYBOARD_ROW_HEIGHT + STORYBOARD_ROW_HEIGHT / 2 - scrollTop, 4), tableHeight - 4);
    return node.position.y + STORYBOARD_HEADER_HEIGHT + localY;
}
